// Paging + incremental-cursor helpers for sync.ts's pulls (2026-12-18).
//
// Two problems this exists to solve, both found by the 2026-12 audit:
//
// 1. SILENT TRUNCATION. Supabase/PostgREST caps every response at `max_rows`
//    (1,000 by default) with no error and no warning: a user with 1,600
//    passengers got 1,000 back and looked fully synced. Every pull that can
//    return more than a page therefore goes through fetchAllPages(), which
//    keeps asking for the next page until one comes back short.
//
// 2. FULL RE-DOWNLOAD EVERY CYCLE (~570 KB for a 14-day history, every 60 s
//    and on every screen). Each pull now remembers, per user and table, the
//    newest `server_updated_at` it has applied (see
//    supabase/migrations/20261218100000_sync_cursor_server_updated_at.sql for
//    why that column and not the client-set `updated_at`) and next time asks
//    only for rows newer than that.
//
// Paging is KEYSET, not offset: pages are ordered by (server_updated_at, id)
// and each one starts strictly after the last row of the previous page. With
// offsets, a row updated on another device between two page requests moves to
// the end of the ordering and shifts everything after it by one — the row
// sitting on the page boundary would be skipped, silently, which is the very
// failure this is meant to remove.
import { getDb } from "./db";

// Deliberately below Supabase's default `max_rows` (1,000): a short page is how
// the loop recognises "that was the last one", which is only safe while the
// server's cap is >= this number. Half the default leaves headroom if the
// project's cap is ever lowered.
export const PAGE_SIZE = 500;

// The first pull after a cursor moves re-reads this much history before it. A
// write is stamped (clock_timestamp) before its transaction commits, so a row
// can become visible slightly AFTER a pull that already moved past its stamp;
// that one re-read picks it up. Re-applying a row is idempotent (last-write-
// wins by updated_at). It happens ONCE per cursor value (see `settled`): doing
// it on every cycle would re-download the latest burst of changes — e.g. a
// whole 45-seat manifest pushed at once — every minute until something newer
// arrived.
export const CURSOR_OVERLAP_MS = 2 * 60 * 1000;

// Ids per `.in(...)` filter. Ids go in the request URL (~40 bytes each), and
// URL length limits (proxies, CDNs) are far below a 14-day history's id list.
export const ID_CHUNK_SIZE = 100;

export interface Keyset {
  ts: string;
  id: string;
}

export interface PageResult<T> {
  data: T[] | null;
  error: { message: string } | null;
}

interface PagedRow {
  id: string;
  server_updated_at: string;
}

// Fetches EVERY page. `fetchPage(after)` must return rows ordered by
// (server_updated_at, id) ascending, starting strictly after `after` (or from
// the beginning when null), at most PAGE_SIZE of them. Returns null if ANY page
// failed: a partial list must never be applied as if complete, and the caller
// must not advance its cursor.
export async function fetchAllPages<T extends PagedRow>(
  fetchPage: (after: Keyset | null) => PromiseLike<PageResult<T>>,
): Promise<T[] | null> {
  const all: T[] = [];
  let after: Keyset | null = null;
  for (;;) {
    const { data, error } = await fetchPage(after);
    if (error || !data) return null;
    all.push(...data);
    if (data.length < PAGE_SIZE) return all;
    const last: T = data[data.length - 1];
    after = { ts: last.server_updated_at, id: last.id };
  }
}

// The keyset condition for one page request. `since` (incremental pulls) only
// matters for the first page; once `after` is set it already implies it.
export function applyKeyset<B extends { gt(column: string, value: string): B; or(filters: string): B }>(
  query: B,
  since: string | null,
  after: Keyset | null,
): B {
  if (after) {
    return query.or(
      `server_updated_at.gt.${after.ts},and(server_updated_at.eq.${after.ts},id.gt.${after.id})`,
    );
  }
  if (since) return query.gt("server_updated_at", since);
  return query;
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// --- cursors (Dexie `sync_cursors`) ---------------------------------------

const cursorKey = (userId: string, table: string) => `${userId}:${table}`;

export interface StoredCursor {
  cursor: string;
  settled: boolean;
}

export async function getCursor(userId: string, table: string): Promise<StoredCursor | null> {
  const row = await getDb().sync_cursors.get(cursorKey(userId, table));
  return row ? { cursor: row.cursor, settled: row.settled === true } : null;
}

// Call after a pull that fully succeeded. `next` is what newestServerTs()
// returned: the same string as the old cursor when nothing newer arrived — that
// pull has then re-read the overlap window, so the cursor is "settled".
export async function saveCursor(
  userId: string,
  table: string,
  previous: StoredCursor | null,
  next: string | null,
): Promise<void> {
  if (!next) return;
  await getDb().sync_cursors.put({
    id: cursorKey(userId, table),
    cursor: next,
    settled: previous !== null && next === previous.cursor,
    updated_at: new Date().toISOString(),
  });
}

// What to filter on: null (= pull everything) when this user/table has never
// completed a pull; the exact cursor once its overlap has been re-read; the
// cursor minus the overlap window right after it moved.
export function sinceFromCursor(stored: StoredCursor | null): string | null {
  if (!stored) return null;
  const ms = Date.parse(stored.cursor);
  if (Number.isNaN(ms)) return null;
  return stored.settled ? stored.cursor : new Date(ms - CURSOR_OVERLAP_MS).toISOString();
}

// The newest server_updated_at among `rows` and `previous` — never moves the
// cursor backwards (a pull that re-read the overlap window or fetched an old
// crossing's passengers in full can contain only older rows).
export function newestServerTs(rows: { server_updated_at: string }[], previous: StoredCursor | null): string | null {
  let best = previous?.cursor ?? null;
  for (const r of rows) {
    if (best === null || Date.parse(r.server_updated_at) > Date.parse(best)) best = r.server_updated_at;
    else if (Date.parse(r.server_updated_at) === Date.parse(best) && r.server_updated_at > best) best = r.server_updated_at;
  }
  return best;
}
