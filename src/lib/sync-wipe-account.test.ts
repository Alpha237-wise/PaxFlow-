import "fake-indexeddb/auto";
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://localhost:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, PaxFlowDB } from "./db";
import { wipeLocalAccountData } from "./sync";

const now = "2026-12-19T10:00:00Z";
const crossing = (id: string, by: string) => ({
  id, vessel_id: null, created_by: by, status: "draft" as const, crossing_date: "2026-12-19",
  time_of_departure: null, time_of_arrival: null, port_of_origin: null, destination: null,
  vessel_name_override: null, captain_on_board: null, mechanic: null, ab_name: null,
  marine_hostess: null, total_guests: null, expires_at: "2027-01-01T00:00:00Z",
  created_at: now, updated_at: now, sync_status: "synced" as const, sync_error: null,
});
const passenger = (id: string, crossingId: string, seat: number) => ({
  id, crossing_id: crossingId, seat_number: seat, name: "P" + id, company_id_number: null,
  department: null, company_name: null, classification_computed: "TM" as const,
  classification_final: "TM" as const, classification_overridden: false,
  created_at: now, updated_at: now, sync_status: "synced" as const, sync_error: null,
});

describe("wipeLocalAccountData — what a deleted account leaves on the device", () => {
  beforeEach(async () => {
    const db = new PaxFlowDB();
    await db.delete();
    db.close();
    const d = getDb();
    await d.crossings.bulkPut([crossing("c-mine", "me"), crossing("c-other", "other")]);
    await d.passengers.bulkPut([passenger("p1", "c-mine", 1), passenger("p2", "c-mine", 2), passenger("p3", "c-other", 1)]);
    await d.known_people.bulkPut([
      { id: "k-mine", owner_id: "me", name: "A", company_id_number: null, department: null, company_name: null, last_used_at: now, created_at: now, sync_status: "synced", sync_error: null },
      { id: "k-other", owner_id: "other", name: "B", company_id_number: null, department: null, company_name: null, last_used_at: now, created_at: now, sync_status: "synced", sync_error: null },
    ]);
    await d.known_crew.bulkPut([{ id: "w-mine", owner_id: "me", role: "captain", name: "C", last_used_at: now, created_at: now, sync_status: "synced", sync_error: null }]);
    await d.profiles.bulkPut([
      { id: "me", full_name: "Me", role: "user", manifest_ink: "navy" },
      { id: "other", full_name: "Other", role: "user", manifest_ink: "navy" },
    ]);
    await d.sync_cursors.bulkPut([
      { id: "me:crossings", cursor: now, updated_at: now },
      { id: "other:crossings", cursor: now, updated_at: now },
    ]);
    await d.pending_deletes.bulkPut([
      { id: "c-mine", table_name: "crossings", created_at: now },
      { id: "c-other", table_name: "crossings", created_at: now },
    ]);
    await d.vessels.put({ id: "v1", name: "BIRD 1", total_seats: 51, status: "active", seat_layout_ref: "51-seats" });
  });

  it("removes that account's crossings, passengers, memory, profile and cursors", async () => {
    await wipeLocalAccountData("me");
    const d = getDb();
    expect((await d.crossings.toArray()).map((c) => c.id)).toEqual(["c-other"]);
    expect((await d.passengers.toArray()).map((p) => p.id)).toEqual(["p3"]);
    expect((await d.known_people.toArray()).map((k) => k.id)).toEqual(["k-other"]);
    expect(await d.known_crew.count()).toBe(0);
    expect((await d.profiles.toArray()).map((p) => p.id)).toEqual(["other"]);
    expect((await d.sync_cursors.toArray()).map((c) => c.id)).toEqual(["other:crossings"]);
  });

  it("leaves another account that used the same device, and the shared reference data, untouched", async () => {
    await wipeLocalAccountData("me");
    const d = getDb();
    expect(await d.vessels.count()).toBe(1);
    expect((await d.pending_deletes.toArray()).map((p) => p.id)).toEqual(["c-other"]);
  });
});
