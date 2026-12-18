import "fake-indexeddb/auto";
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://localhost:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, PaxFlowDB } from "./db";

// ---------------------------------------------------------------------------
// A small in-memory stand-in for Supabase/PostgREST that behaves like the real
// thing where it matters here: it CAPS every response at `maxRows` (1,000 on
// Supabase, silently), orders/filters the way sync.ts asks, stamps
// server_updated_at on write, and records every request so the tests can count
// them and the rows each one returned.
// ---------------------------------------------------------------------------
type Row = Record<string, unknown> & { id: string };
const server = {
  tables: {} as Record<string, Row[]>,
  maxRows: 1000,
  clock: Date.parse("2026-12-18T10:00:00.000Z"),
  log: [] as { table: string; op: string; rows: number; payloadKeys?: string[] }[],
  failPage: null as null | { table: string; call: number },
  pageCalls: {} as Record<string, number>,
  rejectDuplicateSeats: true,
  transportDown: false,
};
// One write per minute of server time, like a real history (not 1,600 writes in
// one second): the incremental pull deliberately re-reads the last couple of
// minutes before its cursor, so only a handful of rows can fall in that window.
const stamp = () => new Date((server.clock += 60_000)).toISOString();
const OVERLAP_ROWS = 4; // upper bound on rows an idle cycle may re-read

function insertRow(table: string, row: Row) {
  const rows = (server.tables[table] ??= []);
  const i = rows.findIndex((r) => r.id === row.id);
  const stamped = { ...row, server_updated_at: stamp() };
  if (i >= 0) rows[i] = { ...rows[i], ...stamped };
  else rows.push(stamped);
}

function builder(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let limit = Infinity;
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
    in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), q),
    gt: (c: string, v: string) => (filters.push((r) => Date.parse(r[c] as string) > Date.parse(v)), q),
    or: (expr: string) => {
      const m = /server_updated_at\.gt\.(.+),and\(server_updated_at\.eq\.(.+),id\.gt\.(.+)\)/.exec(expr)!;
      filters.push((r) => {
        const t = Date.parse(r.server_updated_at as string);
        return t > Date.parse(m[1]) || (t === Date.parse(m[2]) && r.id > m[3]);
      });
      return q;
    },
    order: () => q,
    limit: (n: number) => ((limit = n), q),
    single: async () => ({ data: (server.tables[table] ?? [])[0] ?? null, error: null }),
    maybeSingle: async () => ({ data: null, error: null }),
    upsert: async (payload: Row | Row[]) => {
      const rows = Array.isArray(payload) ? payload : [payload];
      server.log.push({ table, op: "upsert", rows: rows.length, payloadKeys: Object.keys(rows[0] ?? {}) });
      if (server.transportDown) return { error: { message: "TypeError: Failed to fetch" } };
      if (table === "passengers" && server.rejectDuplicateSeats) {
        const seen = new Set<string>();
        for (const r of rows) {
          const key = `${r.crossing_id}:${r.seat_number}`;
          const clash = (server.tables.passengers ?? []).some(
            (p) => p.id !== r.id && p.crossing_id === r.crossing_id && p.seat_number === r.seat_number,
          );
          if (seen.has(key) || clash) return { error: { message: "duplicate key value violates unique constraint", code: "23505" } };
          seen.add(key);
        }
      }
      for (const r of rows) insertRow(table, r);
      return { error: null };
    },
    then(resolve: (v: unknown) => unknown) {
      const calls = (server.pageCalls[table] = (server.pageCalls[table] ?? 0) + 1);
      if (server.failPage && server.failPage.table === table && server.failPage.call === calls) {
        server.log.push({ table, op: "select-failed", rows: 0 });
        return resolve({ data: null, error: { message: "boom" } });
      }
      let rows = (server.tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      rows = [...rows].sort(
        (a, b) =>
          Date.parse((a.server_updated_at as string) ?? "1970-01-01T00:00:00Z") -
            Date.parse((b.server_updated_at as string) ?? "1970-01-01T00:00:00Z") || (a.id < b.id ? -1 : 1),
      );
      rows = rows.slice(0, Math.min(limit, server.maxRows));
      server.log.push({ table, op: "select", rows: rows.length });
      return resolve({ data: rows, error: null });
    },
  };
  return q;
}

vi.mock("./supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { expires_at: Date.now() / 1000 + 3600 } } }) },
    from: (table: string) => builder(table),
    storage: { from: () => ({ download: async () => ({ data: null, error: { message: "n/a" } }) }) },
  }),
}));

import { runSync } from "./sync";

const USER = "user-1";
const rowsReturned = (table: string) =>
  server.log.filter((l) => l.table === table && l.op === "select").reduce((n, l) => n + l.rows, 0);
const selects = (table: string) => server.log.filter((l) => l.table === table && l.op === "select").length;

function seedServer({ crossings, perCrossing, known }: { crossings: number; perCrossing: number; known: number }) {
  for (let c = 0; c < crossings; c++) {
    const id = `c-${String(c).padStart(3, "0")}`;
    insertRow("crossings", {
      id, vessel_id: null, created_by: USER, status: "draft", crossing_date: "2026-12-17",
      time_of_departure: null, time_of_arrival: null, port_of_origin: null, destination: null,
      vessel_name_override: null, captain_on_board: null, mechanic: null, ab_name: null,
      marine_hostess: null, total_guests: null, expires_at: "2027-01-01T00:00:00Z",
      created_at: "2026-12-17T00:00:00Z", updated_at: "2026-12-17T00:00:00Z",
    });
    for (let s = 1; s <= perCrossing; s++) insertPassenger(id, s);
  }
  for (let k = 0; k < known; k++) {
    insertRow("known_people", {
      id: `k-${String(k).padStart(4, "0")}`, owner_id: USER, name: `Known ${k}`,
      company_id_number: String(k), department: "ENG", company_name: null,
      last_used_at: "2026-12-17T00:00:00Z", created_at: "2026-12-17T00:00:00Z",
    });
  }
}
function insertPassenger(crossingId: string, seat: number, name = `P ${crossingId}-${seat}`) {
  insertRow("passengers", {
    id: `p-${crossingId}-${seat}`, crossing_id: crossingId, seat_number: seat, name,
    company_id_number: "1", department: "ENG", company_name: null,
    classification_computed: "TM", classification_final: "TM", classification_overridden: false,
    created_at: "2026-12-17T00:00:00Z", updated_at: "2026-12-17T00:00:00Z",
  });
}

beforeEach(async () => {
  const db = new PaxFlowDB();
  await db.delete();
  db.close();
  server.tables = {};
  server.maxRows = 1000;
  server.log = [];
  server.failPage = null;
  server.pageCalls = {};
  server.transportDown = false;
  server.clock = Date.parse("2026-12-18T10:00:00.000Z");
});

describe("pulls are paged — nothing is silently cut off at the server's row cap", () => {
  it("brings back ALL 1,600 passengers and 1,200 remembered people, not the first 1,000", async () => {
    seedServer({ crossings: 40, perCrossing: 40, known: 1200 });
    expect(server.tables.passengers).toHaveLength(1600);

    await runSync(USER);

    expect(await getDb().passengers.count()).toBe(1600);
    expect(await getDb().known_people.count()).toBe(1200);
    expect(await getDb().crossings.count()).toBe(40);
  });

  it("is still complete if the server's cap is lower than the usual 1,000", async () => {
    server.maxRows = 500;
    seedServer({ crossings: 20, perCrossing: 40, known: 10 });
    await runSync(USER);
    expect(await getDb().passengers.count()).toBe(800);
  });

  it("applies nothing and keeps the old cursor if a page fails part-way, then recovers", async () => {
    seedServer({ crossings: 40, perCrossing: 40, known: 0 });
    // passengers: 40 crossings = 1 id chunk of 40, 1,600 rows = 4 pages at 500 -> fail the 3rd
    server.failPage = { table: "passengers", call: 3 };
    await runSync(USER);
    expect(await getDb().passengers.count()).toBe(0);
    expect(await getDb().sync_cursors.get(`${USER}:passengers`)).toBeUndefined();

    server.failPage = null;
    await runSync(USER);
    expect(await getDb().passengers.count()).toBe(1600);
  });
});

describe("incremental pulls — only what changed is downloaded", () => {
  it("an idle second cycle downloads (almost) nothing instead of the whole history", async () => {
    seedServer({ crossings: 40, perCrossing: 40, known: 600 });
    await runSync(USER);
    const firstCycle = rowsReturned("passengers") + rowsReturned("known_people") + rowsReturned("crossings");
    expect(firstCycle).toBe(1600 + 600 + 40);

    server.log = [];
    await runSync(USER);
    // 2,240 rows the first time; the second cycle only re-reads the overlap window once...
    expect(rowsReturned("passengers")).toBeLessThanOrEqual(OVERLAP_ROWS);
    expect(rowsReturned("known_people")).toBeLessThanOrEqual(OVERLAP_ROWS);
    expect(rowsReturned("crossings")).toBeLessThanOrEqual(OVERLAP_ROWS);

    // ...and from then on an idle cycle downloads NOTHING.
    server.log = [];
    await runSync(USER);
    await runSync(USER);
    expect(rowsReturned("passengers")).toBe(0);
    expect(rowsReturned("known_people")).toBe(0);
    expect(rowsReturned("crossings")).toBe(0);
  });

  it("a burst of changes (a whole manifest pushed at once) is re-read once, not every cycle", async () => {
    seedServer({ crossings: 1, perCrossing: 1, known: 0 });
    await runSync(USER);
    await runSync(USER);
    server.clock += 10 * 60 * 1000;
    const burstStamp = stamp();
    for (let s = 2; s <= 46; s++) { insertPassenger("c-000", s); server.tables.passengers.at(-1)!.server_updated_at = burstStamp; }

    server.log = [];
    await runSync(USER); // receives the 45
    expect(rowsReturned("passengers")).toBe(45);
    server.log = [];
    await runSync(USER); // overlap re-read, once
    expect(rowsReturned("passengers")).toBe(45);
    server.log = [];
    await runSync(USER);
    await runSync(USER);
    expect(rowsReturned("passengers")).toBe(0);
  });

  it("picks up a passenger edited on another device and nothing else", async () => {
    seedServer({ crossings: 5, perCrossing: 10, known: 5 });
    await runSync(USER);

    server.clock += 10 * 60 * 1000; // well past the cursor overlap window
    insertPassenger("c-002", 4, "Edited Elsewhere");
    server.log = [];
    await runSync(USER);

    expect(rowsReturned("passengers")).toBeLessThanOrEqual(1 + OVERLAP_ROWS);
    expect(rowsReturned("passengers")).toBeGreaterThanOrEqual(1);
    expect((await getDb().passengers.get("p-c-002-4"))?.name).toBe("P c-002-4"); // same updated_at -> LWW keeps local
  });

  it("applies a newer edit (updated_at later) from another device", async () => {
    seedServer({ crossings: 2, perCrossing: 3, known: 0 });
    await runSync(USER);
    server.clock += 10 * 60 * 1000;
    insertRow("passengers", { ...server.tables.passengers.find((p) => p.id === "p-c-001-2")!, name: "Renamed", updated_at: "2026-12-18T12:00:00Z" });
    server.log = [];
    await runSync(USER);
    expect((await getDb().passengers.get("p-c-001-2"))?.name).toBe("Renamed");
    expect(rowsReturned("passengers")).toBeLessThanOrEqual(1 + OVERLAP_ROWS);
  });

  it("a crossing created on another device arrives WITH all its passengers, even ones stamped before the cursor", async () => {
    seedServer({ crossings: 2, perCrossing: 5, known: 0 });
    await runSync(USER);

    server.clock += 10 * 60 * 1000;
    // other device: crossing pushed now, but its passengers were stamped earlier than this device's passenger cursor
    const old = Object.assign({}, { v: stamp() });
    insertRow("crossings", { ...server.tables.crossings[0], id: "c-new" });
    for (let s = 1; s <= 6; s++) insertPassenger("c-new", s);
    for (const p of server.tables.passengers.filter((p) => p.crossing_id === "c-new")) p.server_updated_at = "2026-12-18T09:00:00.000Z";
    void old;

    await runSync(USER);
    expect((await getDb().passengers.where("crossing_id").equals("c-new").count())).toBe(6);
  });

  it("re-reads a small overlap window, so a row stamped just before the cursor is not lost", async () => {
    seedServer({ crossings: 1, perCrossing: 2, known: 0 });
    await runSync(USER);
    const cursor = (await getDb().sync_cursors.get(`${USER}:passengers`))!.cursor;

    // committed late: stamped 30 s BEFORE the cursor the device already holds
    insertPassenger("c-000", 3);
    server.tables.passengers.find((p) => p.id === "p-c-000-3")!.server_updated_at = new Date(Date.parse(cursor) - 30_000).toISOString();
    await runSync(USER);
    expect(await getDb().passengers.get("p-c-000-3")).toBeDefined();
  });

  it("cursors are per user: a different account on the same device starts from a full pull", async () => {
    seedServer({ crossings: 3, perCrossing: 3, known: 0 });
    await runSync(USER);
    expect(await getDb().sync_cursors.get(`${USER}:crossings`)).toBeDefined();
    expect(await getDb().sync_cursors.get("someone-else:crossings")).toBeUndefined();
  });

  it("one request per table when nothing is large (no per-row requests on the pull side)", async () => {
    seedServer({ crossings: 3, perCrossing: 5, known: 4 });
    await runSync(USER);
    expect(selects("crossings")).toBe(1);
    expect(selects("passengers")).toBe(1);
    expect(selects("known_people")).toBe(1);
  });
});

describe("pushes are bulk — a full manifest is a handful of requests, not one per passenger", () => {
  async function addLocal(crossingId: string, seats: number) {
    const now = "2026-12-18T09:00:00Z";
    const db = getDb();
    await db.crossings.put({
      id: crossingId, vessel_id: null, created_by: USER, status: "draft", crossing_date: "2026-12-18",
      time_of_departure: null, time_of_arrival: null, port_of_origin: null, destination: null,
      vessel_name_override: null, captain_on_board: null, mechanic: null, ab_name: null,
      marine_hostess: null, total_guests: null, expires_at: "2027-01-01T00:00:00Z",
      created_at: now, updated_at: now, sync_status: "pending", sync_error: null,
    });
    await db.passengers.bulkPut(
      Array.from({ length: seats }, (_, i) => ({
        id: `lp-${crossingId}-${i + 1}`, crossing_id: crossingId, seat_number: i + 1, name: `Local ${i + 1}`,
        company_id_number: "1", department: "ENG", company_name: null,
        classification_computed: "TM" as const, classification_final: "TM" as const, classification_overridden: false,
        created_at: now, updated_at: now, sync_status: "pending" as const, sync_error: null,
      })),
    );
  }
  const upserts = (table: string) => server.log.filter((l) => l.table === table && l.op === "upsert");

  it("45 passengers + their crossing = 2 requests (was 46)", async () => {
    await addLocal("c-local", 45);
    await runSync(USER);
    expect(upserts("crossings")).toHaveLength(1);
    expect(upserts("passengers")).toHaveLength(1);
    expect(upserts("passengers")[0].rows).toBe(45);
    expect(server.tables.passengers).toHaveLength(45);
    expect((await getDb().passengers.where("sync_status").equals("synced").count())).toBe(45);
    expect((await getDb().crossings.get("c-local"))?.sync_status).toBe("synced");
  });

  it("splits big pushes into bounded requests", async () => {
    await addLocal("c-local", 250);
    await runSync(USER);
    expect(upserts("passengers").map((u) => u.rows)).toEqual([100, 100, 50]);
  });

  it("never sends the database-owned server_updated_at or the local sync bookkeeping", async () => {
    await addLocal("c-local", 3);
    await runSync(USER);
    const keys = upserts("passengers")[0].payloadKeys!;
    expect(keys).not.toContain("server_updated_at");
    expect(keys).not.toContain("sync_status");
    expect(keys).not.toContain("sync_error");
  });

  it("a rejected row only fails itself: the rest of its batch still syncs", async () => {
    // a different crossing's passenger already holds seat 2 of c-local on the server -> unique violation
    insertRow("passengers", { id: "someone-else", crossing_id: "c-local", seat_number: 2, name: "X", company_id_number: null, department: null, company_name: null, classification_computed: "TM", classification_final: "TM", classification_overridden: false, created_at: "x", updated_at: "x" });
    await addLocal("c-local", 5);
    await runSync(USER);

    const db = getDb();
    expect((await db.passengers.get("lp-c-local-2"))?.sync_status).toBe("error");
    expect((await db.passengers.get("lp-c-local-2"))?.sync_error).toContain("23505");
    for (const seat of [1, 3, 4, 5]) expect((await db.passengers.get(`lp-c-local-${seat}`))?.sync_status).toBe("synced");
    // 1 rejected bulk + 5 single retries, not an unbounded storm
    expect(upserts("passengers").length).toBe(6);
  });

  it("a dropped connection leaves rows PENDING (retried next cycle), at one request per batch — not one per row", async () => {
    server.transportDown = true;
    await addLocal("c-local", 45);
    await runSync(USER);
    expect(upserts("passengers")).toHaveLength(1);
    expect(upserts("crossings")).toHaveLength(1);
    expect(await getDb().passengers.where("sync_status").equals("pending").count()).toBe(45);
    expect((await getDb().crossings.get("c-local"))?.sync_status).toBe("pending");

    // the link comes back: everything goes through, nothing stayed stuck
    server.transportDown = false;
    server.log = [];
    await runSync(USER);
    expect(server.tables.passengers).toHaveLength(45);
    expect(await getDb().passengers.where("sync_status").equals("synced").count()).toBe(45);
    expect((await getDb().crossings.get("c-local"))?.sync_status).toBe("synced");
  });

  it("rows already stranded in 'error' by an earlier dropped connection are re-queued and finally pushed", async () => {
    await addLocal("c-local", 3);
    await getDb().crossings.update("c-local", { sync_status: "error", sync_error: "TypeError: Failed to fetch" });
    await getDb().passengers.where("crossing_id").equals("c-local").modify({ sync_status: "error", sync_error: "TypeError: Failed to fetch" });
    await runSync(USER);
    expect((await getDb().crossings.get("c-local"))?.sync_status).toBe("synced");
    expect(await getDb().passengers.where("sync_status").equals("synced").count()).toBe(3);
  });

  it("but a genuine server rejection stays 'error' — it is not retried forever", async () => {
    await addLocal("c-local", 1);
    await getDb().passengers.where("crossing_id").equals("c-local").modify({ sync_status: "error", sync_error: "new row violates row-level security policy (42501)" });
    await runSync(USER);
    expect(await getDb().passengers.where("crossing_id").equals("c-local").first().then((p) => p?.sync_status)).toBe("error");
  });
});
