// "Must change password at next sign-in" (2026-12-20).
//
// A Super Admin can reset another user's password (Super Admin screen). The
// account is then flagged, and until its owner has chosen a password of their
// own the only screens they can reach are the "set a new password" one and
// sign-out. The flag lives in the account's `app_metadata`, not in a column the
// user could edit: Supabase lets only the service role write app_metadata, so a
// user cannot clear it for themselves (a normal profile column would be
// writable through the user's own update policy). It travels in the session the
// server already verifies on every request (proxy.ts), so enforcing it costs no
// extra database call.
//
// No server-only imports here: the proxy and the screens both use it.

export const FORCED_CHANGE_FLAG = "must_change_password";

export function mustChangePassword(user: { app_metadata?: Record<string, unknown> | null } | null | undefined): boolean {
  return user?.app_metadata?.[FORCED_CHANGE_FLAG] === true;
}

// While flagged, these (and only these) paths stay reachable: the new-password
// screen and its actions, the sign-in / sign-out screens, the auth callback, and
// the static files every page needs. Everything else is redirected to the
// new-password screen by proxy.ts.
export const FORCED_CHANGE_SCREEN = "/auth/reset-password";

export function forcedChangeAllowsPath(pathname: string): boolean {
  return (
    pathname === "/login" ||
    pathname === "/auth" ||
    pathname.startsWith("/auth/") ||
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/icons/") ||
    pathname === "/sw.js" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/favicon.ico"
  );
}
