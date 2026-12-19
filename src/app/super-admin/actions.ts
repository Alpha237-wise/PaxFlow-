"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { deleteAccount, type DeleteAccountResult } from "@/lib/account-deletion";
import { expectedTargetConfirmation } from "@/lib/account-deletion-shared";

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
