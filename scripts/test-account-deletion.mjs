// Account deletion — database-level check (supabase/migrations/20261219100000_account_deletion.sql).
//
// Exercises delete_account() against the real project with disposable accounts
// (admin API, like scripts/test-data-isolation.mjs), then removes anything it
// created. Checks:
//   - a deleted account takes its auth user, profile, crossings, passengers and
//     smart memory with it, and ONLY those: another account is untouched;
//   - the audit trail is KEPT: entries the account wrote stay, author detached
//     (actor_id NULL); one `account.delete` entry is written first, holding
//     counts and the role but NO name / e-mail; no per-row data.delete noise;
//   - when someone else performs the deletion, that actor is recorded;
//   - deleting an unknown account fails cleanly and changes nothing;
//   - the function is not callable by a signed-in user (service role only).
//
// The "last Super Admin" rule is NOT exercised here (it would need the real
// Super Admin as the target): it is checked by a SQL block that always rolls
// back — see the note printed at the end.
//
// Run with: node --env-file=.env.local scripts/test-account-deletion.mjs
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !anonKey || !serviceKey) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}
const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

const results = [];
function check(label, condition, detail) {
  results.push({ label, pass: !!condition });
  console.log(`${condition ? "PASS" : "FAIL"} — ${label}${detail ? ` (${detail})` : ""}`);
}

const stamp = Date.now();
const created = [];
async function makeAccount(tag, fullName) {
  const email = `delete-test-${tag}-${stamp}@paxflow.invalid`;
  const password = "Delete-Test-1!";
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: fullName } });
  if (error) throw new Error(`createUser ${tag}: ${error.message}`);
  created.push(data.user.id);
  return { id: data.user.id, email, password, fullName };
}
async function signedIn(acct) {
  const c = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email: acct.email, password: acct.password });
  if (error) throw new Error(`signIn: ${error.message}`);
  return c;
}
const count = async (table, col, id) => (await admin.from(table).select("*", { count: "exact", head: true }).eq(col, id)).count;
const uuid = () => crypto.randomUUID();

// A realistic account: crossings + passengers created THROUGH the app's own
// client (so the audit triggers record them with this account as the author),
// plus smart memory.
async function populate(acct, { crossings, passengersEach, people, crew }) {
  const c = await signedIn(acct);
  const ids = [];
  for (let i = 0; i < crossings; i++) {
    const id = uuid();
    const r = await c.from("crossings").insert({ id, created_by: acct.id, crossing_date: "2026-12-19", port_of_origin: "A", destination: "B" });
    if (r.error) throw new Error("crossing insert: " + r.error.message);
    ids.push(id);
    for (let s = 1; s <= passengersEach; s++) {
      const p = await c.from("passengers").insert({ id: uuid(), crossing_id: id, seat_number: s, name: `Pax ${acct.fullName} ${s}`, classification_computed: "TM", classification_final: "TM" });
      if (p.error) throw new Error("passenger insert: " + p.error.message);
    }
  }
  const kp = await c.from("known_people").insert(Array.from({ length: people }, (_, i) => ({ owner_id: acct.id, name: `Known ${acct.fullName} ${i}`, last_used_at: new Date().toISOString() })));
  if (kp.error) throw new Error("known_people: " + kp.error.message);
  const kc = await c.from("known_crew").insert(Array.from({ length: crew }, (_, i) => ({ owner_id: acct.id, role: "captain", name: `Capt ${acct.fullName} ${i}`, last_used_at: new Date().toISOString() })));
  if (kc.error) throw new Error("known_crew: " + kc.error.message);
  return { client: c, crossingIds: ids };
}
const auditBy = async (id) => (await admin.from("audit_log").select("id, action").eq("actor_id", id)).data ?? [];

async function cleanup() {
  // The very function under test does the clean-up: one summary audit entry per
  // account instead of one author-less row per deleted crossing/person. Already
  // deleted accounts are refused (account_not_found), which is fine here.
  for (const id of created) {
    await admin.rpc("delete_account", { p_target: id, p_actor: id });
    await admin.auth.admin.deleteUser(id); // belt and braces for a half-created account
  }
}

try {
  console.log("--- Provisioning disposable accounts ---");
  const alice = await makeAccount("alice", "Alice Deletable");
  const bob = await makeAccount("bob", "Bob Bystander");
  const carla = await makeAccount("carla", "Carla Deletable");
  const dan = await makeAccount("dan", "Dan Actor");
  const aliceData = await populate(alice, { crossings: 2, passengersEach: 3, people: 4, crew: 2 });
  await populate(bob, { crossings: 1, passengersEach: 2, people: 3, crew: 1 });
  const carlaData = await populate(carla, { crossings: 1, passengersEach: 2, people: 2, crew: 1 });
  void carlaData;

  const aliceAuditBefore = await auditBy(alice.id);
  check("Alice's own activity was recorded in the audit log under her name", aliceAuditBefore.length >= 2, `${aliceAuditBefore.length} entries`);
  const bobBefore = { crossings: await count("crossings", "created_by", bob.id), people: await count("known_people", "owner_id", bob.id) };
  const auditDeleteNoiseBefore = (await admin.from("audit_log").select("id", { count: "exact", head: true }).eq("action", "data.delete").gte("created_at", new Date(stamp - 1000).toISOString())).count;

  console.log("\n--- The function is service-role only ---");
  const asAlice = await signedIn(alice);
  const denied = await asAlice.rpc("delete_account", { p_target: bob.id, p_actor: alice.id });
  check("a signed-in user cannot call delete_account() directly (even on someone else)", !!denied.error, denied.error?.message);
  check("...and Bob was not touched by that attempt", (await count("crossings", "created_by", bob.id)) === bobBefore.crossings);
  const anon = createClient(url, anonKey, { auth: { persistSession: false } });
  const deniedAnon = await anon.rpc("delete_account", { p_target: bob.id, p_actor: bob.id });
  check("nor can an anonymous visitor", !!deniedAnon.error, deniedAnon.error?.message);

  console.log("\n--- Alice deletes her own account ---");
  const r1 = await admin.rpc("delete_account", { p_target: alice.id, p_actor: alice.id });
  check("the deletion succeeds", !r1.error, r1.error?.message);
  check("it reports what it removed (2 crossings, 6 passengers, 4 people, 2 crew)", r1.data?.crossings === 2 && r1.data?.passengers === 6 && r1.data?.known_people === 4 && r1.data?.known_crew === 2, JSON.stringify(r1.data));
  const gone = await admin.auth.admin.getUserById(alice.id);
  check("her sign-in (auth user) is gone", !gone.data?.user);
  check("her profile is gone", (await count("profiles", "id", alice.id)) === 0);
  check("her crossings are gone", (await count("crossings", "created_by", alice.id)) === 0);
  check("her passengers are gone", ((await admin.from("passengers").select("id", { count: "exact", head: true }).in("crossing_id", aliceData.crossingIds)).count) === 0);
  check("her memorized people and crew are gone", (await count("known_people", "owner_id", alice.id)) === 0 && (await count("known_crew", "owner_id", alice.id)) === 0);
  check("she can no longer sign in", !!(await createClient(url, anonKey, { auth: { persistSession: false } }).auth.signInWithPassword({ email: alice.email, password: alice.password })).error);

  const bobAfter = { crossings: await count("crossings", "created_by", bob.id), people: await count("known_people", "owner_id", bob.id) };
  check("Bob (another account) lost nothing", bobAfter.crossings === bobBefore.crossings && bobAfter.people === bobBefore.people, JSON.stringify(bobAfter));
  check("Bob can still sign in", !(await createClient(url, anonKey, { auth: { persistSession: false } }).auth.signInWithPassword({ email: bob.email, password: bob.password })).error);

  console.log("\n--- The audit trail is kept, author detached ---");
  const stillThere = (await admin.from("audit_log").select("id").in("id", aliceAuditBefore.map((a) => a.id))).data ?? [];
  check("every entry Alice had written is still in the audit log", stillThere.length === aliceAuditBefore.length, `${stillThere.length}/${aliceAuditBefore.length}`);
  const detached = (await admin.from("audit_log").select("actor_id").in("id", aliceAuditBefore.map((a) => a.id))).data ?? [];
  check("...with their author detached (actor_id is NULL), not deleted", detached.every((r) => r.actor_id === null));
  const entry = (await admin.from("audit_log").select("*").eq("action", "account.delete").eq("target_id", alice.id)).data ?? [];
  check("exactly one account.delete entry exists for her", entry.length === 1);
  check("it records the counts and her role, as a self-deletion", entry[0]?.metadata?.self === true && entry[0]?.metadata?.crossings === 2 && entry[0]?.metadata?.passengers === 6 && entry[0]?.metadata?.target_role === "user", JSON.stringify(entry[0]?.metadata));
  check("it carries no name and no e-mail", !/Alice|alice|@/.test(JSON.stringify(entry[0]?.metadata ?? {})) && !/Alice|@/.test(JSON.stringify(entry[0])));
  const noiseAfter = (await admin.from("audit_log").select("id", { count: "exact", head: true }).eq("action", "data.delete").gte("created_at", new Date(stamp - 1000).toISOString())).count;
  check("no per-row data.delete entries were produced by the deletion (one summary entry instead)", noiseAfter === auditDeleteNoiseBefore, `${auditDeleteNoiseBefore} -> ${noiseAfter}`);

  console.log("\n--- Dan (an administrator) deletes Carla's account ---");
  const r2 = await admin.rpc("delete_account", { p_target: carla.id, p_actor: dan.id });
  check("the deletion succeeds", !r2.error, r2.error?.message);
  const e2 = (await admin.from("audit_log").select("*").eq("action", "account.delete").eq("target_id", carla.id)).data ?? [];
  check("the audit entry records WHO performed it (Dan) and that it was not a self-deletion", e2.length === 1 && e2[0].actor_id === dan.id && e2[0].metadata?.self === false);
  check("Carla's data is gone, Dan's account is intact", (await count("crossings", "created_by", carla.id)) === 0 && (await count("profiles", "id", dan.id)) === 1);

  console.log("\n--- Edge cases ---");
  const r3 = await admin.rpc("delete_account", { p_target: uuid(), p_actor: dan.id });
  check("an unknown account is refused cleanly", !!r3.error && /account_not_found/.test(r3.error.message), r3.error?.message);
  const rAgain = await admin.rpc("delete_account", { p_target: alice.id, p_actor: dan.id });
  check("deleting an already-deleted account is refused, not duplicated in the audit log", !!rAgain.error && ((await admin.from("audit_log").select("id", { count: "exact", head: true }).eq("action", "account.delete").eq("target_id", alice.id)).count === 1));
  check("a deleted account's data can't be recreated by a stale write (no profile -> no crossing)", (await admin.from("crossings").insert({ id: uuid(), created_by: alice.id, crossing_date: "2026-12-19" })).error !== null);
} catch (e) {
  console.error("TEST ABORTED:", e.message);
  results.push({ label: "script completed", pass: false });
} finally {
  await cleanup();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
console.log("(The 'last Super Admin' rule is verified separately by a SQL block that always rolls back; see the report.)");
process.exit(failed.length ? 1 : 0);
