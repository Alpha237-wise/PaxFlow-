// Server-only: uses the service-role client. Never import from a client file.
import { createAdminClient } from "@/lib/supabase/admin";

export type DeleteAccountResult = { ok: true } | { ok: false; error: string };

// Runs the database function that does the whole deletion in ONE transaction
// (audit entry first, then data, then the account — see
// supabase/migrations/20261219100000_account_deletion.sql). The "last Super
// Admin" rule lives in that function too, so it holds even if a future caller
// forgets to check.
export async function deleteAccount(targetId: string, actorId: string): Promise<DeleteAccountResult> {
  const { error } = await createAdminClient().rpc("delete_account", {
    p_target: targetId,
    p_actor: actorId,
  });
  if (!error) return { ok: true };

  if (/last_super_admin/.test(error.message)) {
    return {
      ok: false,
      error:
        "This is the last Super Admin account. Make another account a Super Admin first — the app can't be left without one.",
    };
  }
  if (/account_not_found/.test(error.message)) {
    return { ok: false, error: "That account no longer exists." };
  }
  console.error("[delete_account] failed:", error.message);
  return { ok: false, error: "The account could not be deleted. Nothing was changed — please try again." };
}
