"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { deleteAccount, type DeleteAccountResult } from "@/lib/account-deletion";
import { expectedTargetConfirmation } from "@/lib/account-deletion-shared";
import { FORCED_CHANGE_FLAG } from "@/lib/forced-password-change";
import { generateTemporaryPassword } from "@/lib/temporary-password";

// The role and vessel-status actions rely on the caller's own super_admin
// session + RLS (profiles_update_super_admin / vessels_all_super_admin) rather
// than the service role — no elevated write access needed here, only the
// read-only user-listing on the page itself needs that (§21 step 15).

export async function updateUserRole(formData: FormData) {
  const userId = String(formData.get("userId"));
  const role = String(formData.get("role"));

  const supabase = await createClient();
  await supabase.from("profiles").update({ role }).eq("id", userId);

  revalidatePath("/super-admin");
}

export async function updateVesselStatus(formData: FormData) {
  const vesselId = String(formData.get("vesselId"));
  const status = String(formData.get("status"));

  const supabase = await createClient();
  await supabase.from("vessels").update({ status }).eq("id", vesselId);

  revalidatePath("/super-admin");
}

// Deletes ANOTHER user's account. Only a Super Admin may; the expected
// confirmation (the target's name, or e-mail if it has none) is recomputed here
// from the database, so a tampered request can't confirm the wrong account.
export async function deleteUserAccount(
  targetId: string,
  confirmation: string,
): Promise<DeleteAccountResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "You are not signed in." };

  const { data: me } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (me?.role !== "super_admin") {
    return { ok: false, error: "Only a Super Admin can delete another account." };
  }
  if (targetId === user.id) {
    return { ok: false, error: "To delete your own account, use your Profile screen." };
  }

  const admin = createAdminClient();
  const [{ data: profile }, { data: authUser }] = await Promise.all([
    admin.from("profiles").select("full_name").eq("id", targetId).maybeSingle(),
    admin.auth.admin.getUserById(targetId),
  ]);
  if (!profile || !authUser?.user) return { ok: false, error: "That account no longer exists." };

  const expected = expectedTargetConfirmation(profile.full_name, authUser.user.email ?? null);
  if (!expected || confirmation.trim() !== expected) {
    return { ok: false, error: `Type ${expected} exactly to confirm.` };
  }

  const result = await deleteAccount(targetId, user.id);
  if (result.ok) revalidatePath("/super-admin");
  return result;
}

export type ResetPasswordResult = { ok: true; password: string } | { ok: false; error: string };

// Resets ANOTHER user's password and hands the Super Admin a one-time temporary
// one (2026-12-20). No e-mail involved. What happens, in this order:
//  1. who is asking and what they target are checked HERE, on the server: a
//     verified session, role super_admin, not themselves, not another Super
//     Admin, and the account's name typed correctly (recomputed from the DB);
//  2. the attempt is written to audit_log FIRST (who, which account — never the
//     password), so there is a record even if the next step fails;
//  3. the password is replaced and the account is flagged "must change password"
//     in app_metadata (service role only). Changing a password through the admin
//     API also ends every session the account has open — verified, see the report;
//  4. the temporary password is returned once, to this caller, and is stored
//     nowhere: the Super Admin cannot choose it, and it cannot be shown again.
export async function resetUserPassword(
  targetId: string,
  confirmation: string,
): Promise<ResetPasswordResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "You are not signed in." };

  const { data: me } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (me?.role !== "super_admin") {
    return { ok: false, error: "Only a Super Admin can reset another account's password." };
  }
  if (targetId === user.id) {
    return { ok: false, error: "You can't reset your own password from this screen." };
  }

  const admin = createAdminClient();
  const [{ data: profile }, { data: authUser }] = await Promise.all([
    admin.from("profiles").select("full_name, role").eq("id", targetId).maybeSingle(),
    admin.auth.admin.getUserById(targetId),
  ]);
  if (!profile || !authUser?.user) return { ok: false, error: "That account no longer exists." };
  if (profile.role === "super_admin") {
    return {
      ok: false,
      error: "A Super Admin's password can't be reset from here: it would let one Super Admin take over another's account.",
    };
  }

  const expected = expectedTargetConfirmation(profile.full_name, authUser.user.email ?? null);
  if (!expected || confirmation.trim() !== expected) {
    return { ok: false, error: `Type ${expected} exactly to confirm.` };
  }

  const entry = { actor_id: user.id, target_table: "profiles", target_id: targetId };
  const { error: auditError } = await admin
    .from("audit_log")
    .insert({ ...entry, action: "password.reset", metadata: { target_role: profile.role } });
  if (auditError) {
    // Not recorded -> not done. A reset nobody can trace is worse than no reset.
    console.error("[password reset] audit entry failed:", auditError.message);
    return { ok: false, error: "The reset could not be recorded, so it was not done. Nothing was changed — please try again." };
  }

  const password = generateTemporaryPassword();
  const { error } = await admin.auth.admin.updateUserById(targetId, {
    password,
    app_metadata: { [FORCED_CHANGE_FLAG]: true },
  });
  if (error) {
    console.error("[password reset] update failed:", error.message);
    await admin.from("audit_log").insert({ ...entry, action: "password.reset_failed", metadata: { target_role: profile.role } });
    return { ok: false, error: "The password could not be reset. Nothing was changed — please try again." };
  }

  return { ok: true, password };
}
