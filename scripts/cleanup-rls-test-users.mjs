// One-off cleanup for leftover rls-test-* accounts from earlier
// scripts/test-rls.mjs runs that aborted before their own cleanup ran.
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

let page = 1;
const toDelete = [];
for (;;) {
  const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
  if (error) throw error;
  toDelete.push(...data.users.filter((u) => u.email?.endsWith("@paxflow.invalid")));
  if (data.users.length < 200) break;
  page++;
}

console.log(`Found ${toDelete.length} leftover test users.`);
const ids = toDelete.map((u) => u.id);

if (ids.length > 0) {
  await admin.from("passengers").delete().in(
    "crossing_id",
    (await admin.from("crossings").select("id").in("created_by", ids)).data?.map((c) => c.id) ?? [],
  );
  await admin.from("crossings").delete().in("created_by", ids);
  await admin.from("known_people").delete().in("owner_id", ids);
  await admin.from("known_crew").delete().in("owner_id", ids);
  // audit_log.actor_id has no ON DELETE cascade/set-null — any of these
  // accounts that ever did something audited (e.g. crossing.create) would
  // otherwise make deleteUser() below fail outright, leaving it behind for
  // yet another run of this script to find (confirmed by an actual
  // leftover test-data-isolation.mjs left, 2026-09-10).
  // (audit_log is deliberately NOT touched: since 20261219100000 its actor_id is
  // ON DELETE SET NULL, so deleting the accounts below keeps the trail.)
}

for (const user of toDelete) {
  const { error } = await admin.auth.admin.deleteUser(user.id);
  console.log(`${error ? "FAILED" : "deleted"} ${user.email}`);
}
