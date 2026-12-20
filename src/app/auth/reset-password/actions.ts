"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { FORCED_CHANGE_FLAG, mustChangePassword } from "@/lib/forced-password-change";

export async function updatePassword(formData: FormData) {
  const password = String(formData.get("password") ?? "");

  const supabase = await createClient();
  // Server-verified identity (not just the cookie): this decides whether the
  // "must change password" flag gets cleared below.
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const wasForced = mustChangePassword(user);

  const { error } = await supabase.auth.updateUser({ password });

  if (error) {
    redirect(`/auth/reset-password?error=${encodeURIComponent(error.message)}`);
  }

  // The owner has now chosen their own password: lift the obligation. Only the
  // service role can write app_metadata, so this can't be done (or undone) from
  // the browser. If it fails the flag simply stays and they are asked again at
  // their next sign-in — safe, never the other way round.
  if (wasForced && user) {
    const { error: clearError } = await createAdminClient().auth.admin.updateUserById(user.id, {
      app_metadata: { [FORCED_CHANGE_FLAG]: false },
    });
    if (clearError) console.error("[forced password change] could not clear the flag:", clearError.message);
  }

  // Sign out of the one-off recovery session so the AB does a normal
  // sign-in with the new password, rather than staying implicitly logged
  // in through the reset link.
  await supabase.auth.signOut();

  redirect(
    `/login?message=${encodeURIComponent("Password updated. Sign in with your new password.")}`,
  );
}
