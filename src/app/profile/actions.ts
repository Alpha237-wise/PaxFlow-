"use server";

import { createClient } from "@/lib/supabase/server";
import { deleteAccount, type DeleteAccountResult } from "@/lib/account-deletion";
import { SELF_DELETE_WORD } from "@/lib/account-deletion-shared";

// Deletes the CALLER's own account. Who the caller is comes from the
// server-verified session (getUser asks Supabase, it doesn't just read the
// cookie) — never from an id sent by the browser — and the typed word is
// checked here, not only on the screen.
export async function deleteOwnAccount(confirmation: string): Promise<DeleteAccountResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "You are not signed in." };
  if (confirmation !== SELF_DELETE_WORD) {
    return { ok: false, error: `Type ${SELF_DELETE_WORD} exactly to confirm.` };
  }

  const result = await deleteAccount(user.id, user.id);
  if (result.ok) {
    // The account is gone but its token is still a valid-looking cookie until
    // it expires: drop it so no screen keeps treating the browser as signed in.
    await supabase.auth.signOut({ scope: "local" });
  }
  return result;
}
