// Synchronisation en arrière-plan — docs/cahier-des-charges.md §16.7,
// §21 step 13. Retry-based (event/interval triggered), no Background Sync
// API: it doesn't exist on iOS Safari at all, and the project owner
// confirmed (2026-08-20) building it wouldn't be worth it for a mostly
// single-device-at-a-time app — retry-on-focus/online/interval is the
// primary mechanism here, not a fallback.
//
// Scope: crossings/passengers are push-only (local -> Supabase); merging
// remote history is §21 step 14's job. known_people/known_crew are both
// pushed and pulled, since cross-device memory sharing is this feature's
// whole point (§4.5/§16.7) — conflicts resolve by last_used_at.
//
// Each push function is written out concretely rather than as one generic
// helper: Dexie's EntityTable<T, "id"> types don't unify cleanly across
// tables with a shared generic (the "id" primary-key inference varies per
// row shape), and fighting that adds more risk than four short, obviously
// correct functions.
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "./supabase/client";
import { getDb } from "./db";
import { toLocalVessel, toLocalProfile, type LocalProfile } from "./db/schema";
import { DEFAULT_MANIFEST_INK, type ManifestInk } from "./manifest-ink";
import type { Theme } from "./theme";
import { pullManifestTemplate } from "./manifest-template";
import type { Database } from "./supabase/database.types";
import {
  ID_CHUNK_SIZE,
  PAGE_SIZE,
  applyKeyset,
  chunk,
  fetchAllPages,
  getCursor,
  newestServerTs,
  saveCursor,
  sinceFromCursor,
} from "./sync-pull";

// sync_status/sync_error are local-only bookkeeping — Supabase's schema
// has neither column, so both must be stripped before upserting.
function withoutSyncFields<T extends { sync_status: unknown; sync_error: unknown }>(
  row: T,
): Omit<T, "sync_status" | "sync_error"> {
  const { sync_status, sync_error, ...rest } = row;
  void sync_status;
  void sync_error;
  // server_updated_at is stamped by the database (incremental-sync cursor);
  // rows pulled from it carry the value, and it must never be sent back.
  delete (rest as { server_updated_at?: unknown }).server_updated_at;
  return rest;
}

// Postgrest errors carry more than .message (code/details/hint) — fold in
// the code when present since it's the fastest way to recognize a known
// failure at a glance (e.g. 42501 = RLS/permission denied) without having
// to go re-read the full object.
function formatSyncError(error: { message: string; code?: string }): string {
  return error.code ? `${error.message} (${error.code})` : error.message;
}

// Checked once at the top of every runSync() before any push/pull is
// attempted. Distinguishes three situations that look identical from a
// single failed request but call for different responses:
// - "ok": session is valid (or was refreshed just now) — proceed normally.
// - "offline": couldn't even reach the server to check/refresh — not an
//   auth problem, just no network right now; leave everything as-is for
//   the next trigger, exactly like today's per-request network catches.
// - "needs_reauth": the server was reached and explicitly rejected the
//   refresh (or there's no session at all) — no amount of retrying will
//   fix this without the user logging in again.
// A session sitting on an expired access token after a long offline
// stretch (this app's whole reason for existing — an AB at sea) used to
// surface as an opaque per-row "Sync error" on every pending row, with no
// way to tell that from a genuine data problem (field report 2026-09-10).
// Explicitly refreshing here first — rather than trusting each push/pull's
// own supabase-js client instance to notice and refresh on its own —
// means every push/pull below reliably sees an already-fresh session
// (a newly-constructed browser client reads the just-refreshed session
// straight from the shared cookie storage @supabase/ssr uses, since that
// storage, not any one client instance, is the actual source of truth).
export async function ensureFreshSession(
  supabase: SupabaseClient,
): Promise<"ok" | "offline" | "needs_reauth"> {
  let session;
  try {
    const { data } = await supabase.auth.getSession();
    session = data.session;
  } catch {
    return "offline";
  }
  if (!session) return "needs_reauth";

  const expiresAtMs = (session.expires_at ?? 0) * 1000;
  const expiringSoon = expiresAtMs - Date.now() < 60_000;
  if (!expiringSoon) return "ok";

  try {
    const { data, error } = await supabase.auth.refreshSession();
    if (error || !data.session) return "needs_reauth";
    return "ok";
  } catch {
    return "offline";
  }
}

async function setNeedsReauth(value: boolean): Promise<void> {
  await getDb().sync_meta.put({
    id: "status",
    needs_reauth: value,
    updated_at: new Date().toISOString(),
  });
}

// Rows per bulk request. A full 45-seat manifest used to cost 1 + 45 sequential
// requests (~10 s of network on a typical link, measured 2026-12); it is now 2.
// Capped so one request body stays small enough for a weak connection to
// finish — and so one bad row can't take down an unbounded number of good ones.
const PUSH_BATCH_SIZE = 100;

type PushError = { message: string; code?: string };

// supabase-js reports a dropped connection as a returned { error } whose
// message is the fetch failure ("TypeError: Failed to fetch"), not as a throw.
const TRANSPORT_ERROR = /failed to fetch|networkerror|load failed|network request failed/i;
function isTransportError(error: PushError): boolean {
  return TRANSPORT_ERROR.test(error.message);
}

// Pushes `rows` in bulk upserts. If a bulk request is REJECTED (e.g. one row
// violates a constraint, which fails the whole statement), it falls back to
// one row per request for that batch only, so the good rows still sync and
// only the offending row is marked "error" — the same per-row outcome the old
// one-request-per-row loop gave. A TRANSPORT failure (connection dropped) is not
// a verdict on the row at all: it skips that fallback (every single retry would
// fail the same way) and leaves the rows "pending" so the next cycle retries
// them. Before 2026-12-18 they were marked "error", which is never retried —
// everything created offline and synced while the link was down stayed stuck
// on the device for good.
// `mark` writes the outcome back to the local table; it is passed in rather
// than shared because Dexie's table types don't unify across our four tables
// (see the file header).
async function pushInBatches<Row extends { id: string; sync_status: unknown; sync_error: unknown }>(
  rows: Row[],
  send: (payloads: Omit<Row, "sync_status" | "sync_error">[]) => PromiseLike<{ error: PushError | null }>,
  mark: (ids: string[], error: PushError | null) => Promise<unknown>,
): Promise<void> {
  for (const part of chunk(rows, PUSH_BATCH_SIZE)) {
    try {
      const { error } = await send(part.map(withoutSyncFields));
      if (!error) {
        await mark(part.map((r) => r.id), null);
      } else if (isTransportError(error)) {
        // leave "pending"
      } else if (part.length === 1) {
        await mark(part.map((r) => r.id), error);
      } else {
        for (const row of part) {
          const single = await send([withoutSyncFields(row)]);
          if (single.error && isTransportError(single.error)) return; // link dropped mid-way
          await mark([row.id], single.error);
        }
      }
    } catch {
      // Network unreachable — leave "pending", the next trigger retries it.
    }
  }
}

const pushOutcome = (error: PushError | null) => ({
  sync_status: error ? ("error" as const) : ("synced" as const),
  sync_error: error ? formatSyncError(error) : null,
});

// Rows stranded in "error" by a dropped connection under the old behaviour
// (sync_error is the fetch failure, not a server verdict): put them back to
// "pending" so they finally get pushed. Genuine rejections (RLS, constraint
// violations) stay "error" — retrying those every minute would help nobody.
export async function requeueTransportErrors(): Promise<void> {
  const db = getDb();
  const reset = { sync_status: "pending" as const, sync_error: null };
  for (const table of [db.crossings, db.passengers, db.known_people, db.known_crew]) {
    const stuck = await table.where("sync_status").equals("error").toArray();
    const ids = stuck.filter((r) => r.sync_error && TRANSPORT_ERROR.test(r.sync_error)).map((r) => r.id);
    if (ids.length === 0) continue;
    // Typed per table by Dexie; the update is identical for all four.
    await (table as unknown as { bulkUpdate: (u: { key: string; changes: typeof reset }[]) => Promise<number> })
      .bulkUpdate(ids.map((key) => ({ key, changes: reset })));
  }
}

async function pushCrossings(): Promise<void> {
  const db = getDb();
  const supabase = createClient();
  const pending = await db.crossings.where("sync_status").equals("pending").toArray();
  await pushInBatches(
    pending,
    (payloads) => supabase.from("crossings").upsert(payloads),
    (ids, error) =>
      db.crossings.bulkUpdate(ids.map((key) => ({ key, changes: pushOutcome(error) }))),
  );
}

async function pushPassengers(): Promise<void> {
  const db = getDb();
  const supabase = createClient();
  const pending = await db.passengers.where("sync_status").equals("pending").toArray();
  await pushInBatches(
    pending,
    (payloads) => supabase.from("passengers").upsert(payloads),
    (ids, error) =>
      db.passengers.bulkUpdate(ids.map((key) => ({ key, changes: pushOutcome(error) }))),
  );
}

async function pushKnownPeople(): Promise<void> {
  const db = getDb();
  const supabase = createClient();
  const pending = await db.known_people.where("sync_status").equals("pending").toArray();
  await pushInBatches(
    pending,
    (payloads) => supabase.from("known_people").upsert(payloads),
    (ids, error) =>
      db.known_people.bulkUpdate(ids.map((key) => ({ key, changes: pushOutcome(error) }))),
  );
}

async function pushKnownCrew(): Promise<void> {
  const db = getDb();
  const supabase = createClient();
  const pending = await db.known_crew.where("sync_status").equals("pending").toArray();
  await pushInBatches(
    pending,
    (payloads) => supabase.from("known_crew").upsert(payloads),
    (ids, error) =>
      db.known_crew.bulkUpdate(ids.map((key) => ({ key, changes: pushOutcome(error) }))),
  );
}

// Reference data (read-only for regular users) — but unlike known_people/
// known_crew this had NO independent pull path before: it was only ever
// seeded into Dexie via the initialVessels prop the "/" Server Component
// happened to pass down on a successful load. If that load's cache never
// landed (first-ever visit with a flaky connection, or the service worker
// hadn't captured "/" yet), vessels stayed empty in IndexedDB forever and
// the BIRD chooser — the very first step of the workflow — had nothing to
// show offline. Confirmed as a real bug 2026-08-20; this closes the gap
// the same way known_people/known_crew already work.
async function pullVessels(): Promise<void> {
  const db = getDb();
  const supabase = createClient();
  try {
    const { data, error } = await supabase
      .from("vessels")
      .select("id, name, total_seats, status, seat_layout_ref");
    if (error || !data) return;
    await db.vessels.bulkPut(data.map(toLocalVessel));
  } catch {
    // Network unreachable.
  }
}

// Same pattern/reasoning as pullVessels — Home's page.tsx used to fetch
// this server-side on every load instead of relying on this cache (see
// LocalProfile's docstring in schema.ts). Read-mostly: the only field the
// client writes back is manifest_ink (see setManifestInk/pushProfileInk).
export async function pullProfile(userId: string): Promise<void> {
  const db = getDb();
  const supabase = createClient();
  try {
    const { data, error } = await supabase
      .from("profiles")
      .select("id, full_name, role, manifest_ink, theme")
      .eq("id", userId)
      .single();
    if (error || !data) return;
    const row = toLocalProfile(data);
    // A colour picked on this device but not pushed yet wins over whatever
    // the server still has — otherwise a sync cycle landing between the tap
    // and the push would silently revert the AB's choice.
    const local = await db.profiles.get(userId);
    if (local?.manifest_ink_pending) {
      row.manifest_ink = local.manifest_ink;
      row.manifest_ink_pending = true;
    }
    // Same for the interface theme.
    if (local?.theme_pending) {
      row.theme = local.theme;
      row.theme_pending = true;
    }
    await db.profiles.put(row);
  } catch {
    // Network unreachable.
  }
}

// Manifest writing colour (§9.7): local first (works offline, takes effect on
// the very next manifest render), pushed to profiles.manifest_ink in the
// background. `fallback` seeds the local profile row when this device hasn't
// pulled it yet, so a choice is never lost for lack of a cached row.
export async function setManifestInk(
  userId: string,
  ink: ManifestInk,
  fallback?: { full_name: string | null; role: LocalProfile["role"] },
): Promise<void> {
  const db = getDb();
  const local = await db.profiles.get(userId);
  if (local) {
    await db.profiles.update(userId, { manifest_ink: ink, manifest_ink_pending: true });
  } else {
    await db.profiles.put({
      id: userId,
      full_name: fallback?.full_name ?? null,
      role: fallback?.role ?? "user",
      manifest_ink: ink,
      manifest_ink_pending: true,
    });
  }
}

// Interface theme (2026-12-19): identical pattern to the writing colour above —
// written locally first (it applies at once, offline or not), pushed to
// profiles.theme in the background while theme_pending is set.
export async function setTheme(
  userId: string,
  theme: Theme,
  fallback?: { full_name: string | null; role: LocalProfile["role"] },
): Promise<void> {
  const db = getDb();
  const local = await db.profiles.get(userId);
  if (local) {
    await db.profiles.update(userId, { theme, theme_pending: true });
  } else {
    await db.profiles.put({
      id: userId,
      full_name: fallback?.full_name ?? null,
      role: fallback?.role ?? "user",
      manifest_ink: DEFAULT_MANIFEST_INK,
      theme,
      theme_pending: true,
    });
  }
}

export async function pushProfileTheme(userId: string): Promise<void> {
  const db = getDb();
  const local = await db.profiles.get(userId);
  if (!local?.theme_pending) return;
  const sent = local.theme;
  try {
    const { error } = await createClient().from("profiles").update({ theme: sent }).eq("id", userId);
    if (error) return; // stays pending, retried next cycle
    const now = await db.profiles.get(userId);
    if (now && now.theme === sent) {
      await db.profiles.update(userId, { theme_pending: false });
    }
  } catch {
    // Network unreachable — stays pending.
  }
}

export async function pushProfileInk(userId: string): Promise<void> {
  const db = getDb();
  const local = await db.profiles.get(userId);
  if (!local?.manifest_ink_pending) return;
  const sent = local.manifest_ink;
  try {
    const { error } = await createClient()
      .from("profiles")
      .update({ manifest_ink: sent })
      .eq("id", userId);
    if (error) return; // stays pending, retried next cycle
    // Only clear the flag if the AB didn't pick another colour while this
    // request was in flight.
    const now = await db.profiles.get(userId);
    if (now && now.manifest_ink === sent) {
      await db.profiles.update(userId, { manifest_ink_pending: false });
    }
  } catch {
    // Network unreachable — stays pending.
  }
}

// Returns the ids of crossings that were not on this device before this pull
// (pullPassengers must fetch ALL of their passengers, whatever its own cursor).
async function pullCrossings(userId: string): Promise<Set<string>> {
  const db = getDb();
  const supabase = createClient();
  const newIds = new Set<string>();
  try {
    const cursor = await getCursor(userId, "crossings");
    const since = sinceFromCursor(cursor);
    // Explicitly scoped to this user's own crossings, not whatever RLS
    // additionally allows an admin/super_admin to SELECT — "my history"
    // must only ever cache locally what's actually mine (§13.2).
    const data = await fetchAllPages((after) =>
      applyKeyset(supabase.from("crossings").select("*").eq("created_by", userId), since, after)
        .order("server_updated_at")
        .order("id")
        .limit(PAGE_SIZE),
    );
    if (!data) return newIds;

    const pendingDeleteIds = new Set(
      (await db.pending_deletes.where("table_name").equals("crossings").toArray()).map(
        (d) => d.id,
      ),
    );

    for (const r of data) {
      // Don't resurrect a row the AB just deleted locally but that hasn't
      // been removed server-side yet (still offline, or this pull raced
      // ahead of processPendingDeletes this same sync cycle).
      if (pendingDeleteIds.has(r.id)) continue;
      const local = await db.crossings.get(r.id);
      if (!local) newIds.add(r.id);
      if (!local || new Date(r.updated_at) > new Date(local.updated_at)) {
        await db.crossings.put({
          ...r,
          status: r.status as "draft" | "finalized",
          sync_status: "synced",
          sync_error: null,
        });
      }
    }

    await saveCursor(userId, "crossings", cursor, newestServerTs(data, cursor));
  } catch {
    // Network unreachable.
  }
  return newIds;
}

// Passengers are read through THEIR crossings' ids, never unfiltered: for an
// admin RLS would also let an unfiltered SELECT return everyone's passengers.
//
// A crossing needs a FULL fetch of its passengers (not "changed since the
// cursor") when its passengers can't be covered by the cursor: it arrived on
// this device in this very pull, or nothing of it is stored locally yet (a
// previous attempt failed half way). First-ever pull (no cursor): everything.
async function pullPassengers(
  userId: string,
  crossingIds: string[],
  newCrossingIds: Set<string>,
): Promise<void> {
  if (crossingIds.length === 0) return;
  const db = getDb();
  const supabase = createClient();
  try {
    const cursor = await getCursor(userId, "passengers");
    const since = sinceFromCursor(cursor);

    const withLocalPassengers = new Set(
      (await db.passengers.orderBy("crossing_id").uniqueKeys()) as string[],
    );
    const fullIds = cursor
      ? crossingIds.filter((id) => newCrossingIds.has(id) || !withLocalPassengers.has(id))
      : crossingIds;
    const fullSet = new Set(fullIds);
    const incrementalIds = cursor ? crossingIds.filter((id) => !fullSet.has(id)) : [];

    const data: Awaited<ReturnType<typeof fetchPassengerPages>> = [];
    for (const [ids, sinceFor] of [
      [fullIds, null],
      [incrementalIds, since],
    ] as const) {
      for (const part of chunk(ids, ID_CHUNK_SIZE)) {
        const rows = await fetchPassengerPages(supabase, part, sinceFor);
        if (!rows) return; // incomplete: apply nothing, keep the old cursor
        data.push(...rows);
      }
    }

    for (const r of data) {
      const local = await db.passengers.get(r.id);
      if (!local || new Date(r.updated_at) > new Date(local.updated_at)) {
        await db.passengers.put({
          ...r,
          classification_computed: r.classification_computed as "TM" | "CC",
          classification_final: r.classification_final as "TM" | "CC",
          sync_status: "synced",
          sync_error: null,
        });
      }
    }

    await saveCursor(userId, "passengers", cursor, newestServerTs(data, cursor));
  } catch {
    // Network unreachable.
  }
}

function fetchPassengerPages(supabase: SupabaseClient<Database>, crossingIds: string[], since: string | null) {
  return fetchAllPages((after) =>
    applyKeyset(supabase.from("passengers").select("*").in("crossing_id", crossingIds), since, after)
      .order("server_updated_at")
      .order("id")
      .limit(PAGE_SIZE),
  );
}

// Mirrors the server-side purge (14-day retention, §15.1) locally, so a device's own
// history view honestly reflects the retention window even between syncs.
// The server-side pg_cron job is the actual source of truth for deletion;
// this just keeps the local cache from drifting out of sync with it.
export async function purgeExpiredLocal(): Promise<void> {
  const db = getDb();
  const now = new Date().toISOString();
  const expired = await db.crossings.where("expires_at").below(now).toArray();
  for (const c of expired) {
    await db.passengers.where("crossing_id").equals(c.id).delete();
    await db.crossings.delete(c.id);
  }
}

async function pullKnownPeople(userId: string): Promise<void> {
  const db = getDb();
  const supabase = createClient();
  try {
    const cursor = await getCursor(userId, "known_people");
    const since = sinceFromCursor(cursor);
    const data = await fetchAllPages((after) =>
      applyKeyset(supabase.from("known_people").select("*").eq("owner_id", userId), since, after)
        .order("server_updated_at")
        .order("id")
        .limit(PAGE_SIZE),
    );
    if (!data) return;

    const pendingDeleteIds = new Set(
      (
        await db.pending_deletes.where("table_name").equals("known_people").toArray()
      ).map((d) => d.id),
    );

    for (const r of data) {
      if (pendingDeleteIds.has(r.id)) continue;
      const local = await db.known_people.get(r.id);
      if (!local || new Date(r.last_used_at) > new Date(local.last_used_at)) {
        await db.known_people.put({ ...r, sync_status: "synced", sync_error: null });
      }
    }

    await saveCursor(userId, "known_people", cursor, newestServerTs(data, cursor));
  } catch {
    // Network unreachable.
  }
}

async function pullKnownCrew(userId: string): Promise<void> {
  const db = getDb();
  const supabase = createClient();
  try {
    const cursor = await getCursor(userId, "known_crew");
    const since = sinceFromCursor(cursor);
    const data = await fetchAllPages((after) =>
      applyKeyset(supabase.from("known_crew").select("*").eq("owner_id", userId), since, after)
        .order("server_updated_at")
        .order("id")
        .limit(PAGE_SIZE),
    );
    if (!data) return;

    const pendingDeleteIds = new Set(
      (
        await db.pending_deletes.where("table_name").equals("known_crew").toArray()
      ).map((d) => d.id),
    );

    for (const r of data) {
      if (pendingDeleteIds.has(r.id)) continue;
      const local = await db.known_crew.get(r.id);
      if (!local || new Date(r.last_used_at) > new Date(local.last_used_at)) {
        await db.known_crew.put({
          ...r,
          role: r.role as "captain" | "mechanic" | "ab" | "marine_hostess",
          sync_status: "synced",
          sync_error: null,
        });
      }
    }

    await saveCursor(userId, "known_crew", cursor, newestServerTs(data, cursor));
  } catch {
    // Network unreachable.
  }
}

// Consumes the local delete queue (see LocalPendingDelete's docstring in
// db/schema.ts). Best-effort: leaves an entry queued if still offline, the
// next sync trigger retries it.
export async function processPendingDeletes(): Promise<void> {
  const db = getDb();
  const supabase = createClient();
  const queued = await db.pending_deletes.toArray();
  for (const entry of queued) {
    try {
      const { error } = await supabase
        .from(entry.table_name)
        .delete()
        .eq("id", entry.id);
      if (!error) {
        await db.pending_deletes.delete(entry.id);
      }
    } catch {
      // Still offline — leave it queued.
    }
  }
}

// Deletes one crossing (History screen's per-row "Delete", §11 screen 11).
// Removes it locally immediately, queues the server-side delete, and makes
// one best-effort attempt right away in case the AB is online.
export async function deleteCrossing(crossingId: string): Promise<void> {
  const db = getDb();
  await db.passengers.where("crossing_id").equals(crossingId).delete();
  await db.crossings.delete(crossingId);
  await db.pending_deletes.put({
    id: crossingId,
    table_name: "crossings",
    created_at: new Date().toISOString(),
  });
  void processPendingDeletes();
}

// "Vider mon historique" (profile screen): every crossing/passenger this
// user owns, nothing else — known_people/known_crew are explicitly left
// alone (§4.7 — memory reset is a separate, stronger action).
export async function clearMyHistory(userId: string): Promise<void> {
  const db = getDb();
  const myCrossingIds = (
    await db.crossings.where("created_by").equals(userId).toArray()
  ).map((c) => c.id);

  for (const id of myCrossingIds) {
    await db.passengers.where("crossing_id").equals(id).delete();
  }
  await db.crossings.where("created_by").equals(userId).delete();

  const now = new Date().toISOString();
  await db.pending_deletes.bulkPut(
    myCrossingIds.map((id) => ({
      id,
      table_name: "crossings" as const,
      created_at: now,
    })),
  );
  void processPendingDeletes();
}

// After the account itself has been deleted on the server (Profile -> "Delete my
// account"): remove everything this device still holds that belonged to it —
// crossings, passengers, memory, cached profile, sync cursors, and any queued
// deletes for those rows. Local only: the server side is already gone, so
// nothing is queued. Other accounts that used the same device are untouched
// (every table is filtered by owner), and the shared reference data (vessels,
// manifest forms) stays.
export async function wipeLocalAccountData(userId: string): Promise<void> {
  const db = getDb();
  await db.transaction(
    "rw",
    [db.crossings, db.passengers, db.known_people, db.known_crew, db.profiles, db.sync_cursors, db.pending_deletes],
    async () => {
      const crossingIds = (await db.crossings.where("created_by").equals(userId).primaryKeys()) as string[];
      const peopleIds = (await db.known_people.where("owner_id").equals(userId).primaryKeys()) as string[];
      const crewIds = (await db.known_crew.where("owner_id").equals(userId).primaryKeys()) as string[];
      for (const id of crossingIds) await db.passengers.where("crossing_id").equals(id).delete();
      await db.crossings.where("created_by").equals(userId).delete();
      await db.known_people.where("owner_id").equals(userId).delete();
      await db.known_crew.where("owner_id").equals(userId).delete();
      await db.profiles.delete(userId);
      await db.sync_cursors.where("id").startsWith(`${userId}:`).delete();
      await db.pending_deletes.bulkDelete([...crossingIds, ...peopleIds, ...crewIds]);
    },
  );
}

// Full reset (§4.7): everything "Vider mon historique" does, plus wipes
// the memory (known_people/known_crew) too. The two stay implemented as
// separate functions on purpose — this one is strictly a superset, never
// call it as a silent side effect of the lighter action.
export async function resetAllMyData(userId: string): Promise<void> {
  await clearMyHistory(userId);

  const db = getDb();
  const knownPeopleIds = (
    await db.known_people.where("owner_id").equals(userId).toArray()
  ).map((k) => k.id);
  const knownCrewIds = (
    await db.known_crew.where("owner_id").equals(userId).toArray()
  ).map((k) => k.id);

  await db.known_people.where("owner_id").equals(userId).delete();
  await db.known_crew.where("owner_id").equals(userId).delete();

  const now = new Date().toISOString();
  await db.pending_deletes.bulkPut([
    ...knownPeopleIds.map((id) => ({
      id,
      table_name: "known_people" as const,
      created_at: now,
    })),
    ...knownCrewIds.map((id) => ({
      id,
      table_name: "known_crew" as const,
      created_at: now,
    })),
  ]);
  void processPendingDeletes();
}

// One step's exception must never take down the rest of the cycle — a bug
// isolated to, say, known_people (see the sync_status index fix in
// db/index.ts's v5, and its docstring for exactly how bad the alternative
// is) used to silently abort every step after it in the chain below,
// forever, on every single sync trigger. Logged rather than swallowed
// outright so a real regression is still visible in the console instead of
// going fully silent again.
async function runStep(name: string, step: () => Promise<void>): Promise<void> {
  try {
    await step();
  } catch (error) {
    console.error(`[sync] ${name} failed, continuing with the rest of this cycle:`, error);
  }
}

export async function runSync(userId: string): Promise<void> {
  // Checked first, before any push/pull: an expired session left
  // unrefreshed after a long offline stretch must not be allowed to
  // masquerade as a per-row data error on every pending crossing (see
  // ensureFreshSession's docstring). "offline" and "needs_reauth" both
  // skip the rest of this cycle — pushing/pulling with a session already
  // known to be bad would just produce a wall of misleading permission
  // errors instead of one clear, correctly-labeled state.
  const sessionState = await ensureFreshSession(createClient());
  await setNeedsReauth(sessionState === "needs_reauth");
  if (sessionState !== "ok") return;

  // Process queued deletes before any pull, so a delete that just went
  // through server-side isn't briefly re-pulled by the checks below (they
  // also guard against it independently, but this ordering avoids relying
  // on that alone).
  await runStep("processPendingDeletes", processPendingDeletes);

  // Vessels first and on its own: the BIRD chooser is the first screen of
  // the whole workflow, so this cache matters more than anything else
  // here being fully up to date yet.
  await runStep("pullVessels", pullVessels);

  // Same reasoning as vessels: Home's greeting/nav needs this on the very
  // first render, not after the push/pull cycle below.
  await runStep("pullProfile", () => pullProfile(userId));

  // Same reasoning as vessels: the manifest template is reference data
  // every crossing needs to export, so cache it early rather than after
  // the push/pull cycle below.
  await runStep("pullManifestTemplate", pullManifestTemplate);

  // Crossings before passengers: passengers.crossing_id is a foreign key,
  // the parent row must exist server-side first.
  await runStep("requeueTransportErrors", requeueTransportErrors);
  await runStep("pushCrossings", pushCrossings);
  await runStep("pushPassengers", pushPassengers);
  await runStep("pushProfileInk", () => pushProfileInk(userId));
  await runStep("pushProfileTheme", () => pushProfileTheme(userId));
  await runStep("pushKnownPeople", pushKnownPeople);
  await runStep("pushKnownCrew", pushKnownCrew);

  // Pull remote crossings/passengers for "historique personnel (local +
  // distant fusionnés)" — §21 step 14. Re-read local crossing ids after
  // pulling so passengers are fetched for the full merged set, not just
  // whatever was newly pulled this round.
  let newCrossingIds = new Set<string>();
  await runStep("pullCrossings", async () => {
    newCrossingIds = await pullCrossings(userId);
  });
  const myCrossingIds = (
    await getDb().crossings.where("created_by").equals(userId).toArray()
  ).map((c) => c.id);
  await runStep("pullPassengers", () => pullPassengers(userId, myCrossingIds, newCrossingIds));

  await runStep("pullKnownPeople", () => pullKnownPeople(userId));
  await runStep("pullKnownCrew", () => pullKnownCrew(userId));

  await runStep("purgeExpiredLocal", purgeExpiredLocal);
}
