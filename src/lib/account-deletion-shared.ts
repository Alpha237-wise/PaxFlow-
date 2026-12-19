// Shared by the screens that ask for the confirmation and the server actions
// that check it. No server-only imports here: this file ships to the browser.

// What an AB types to delete their OWN account. The check is repeated on the
// server — the screen only disables a button.
export const SELF_DELETE_WORD = "SUPPRIMER";

// What a Super Admin must type to delete SOMEONE ELSE's account: that
// account's name (or its e-mail when it has no name), so a mis-click on the
// wrong row can't be confirmed by reflex — you have to read whose account it
// is. Same function on the screen (to tell the admin what to type) and on the
// server (to check it), so the two can't drift apart.
export function expectedTargetConfirmation(fullName: string | null, email: string | null): string {
  return fullName?.trim() || email?.trim() || "";
}
