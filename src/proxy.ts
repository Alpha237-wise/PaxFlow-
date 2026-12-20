import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type { Database } from "@/lib/supabase/database.types";
import {
  FORCED_CHANGE_SCREEN,
  forcedChangeAllowsPath,
  mustChangePassword,
} from "@/lib/forced-password-change";

// Refreshes the Supabase auth session cookie on every request so a signed-in
// AB stays logged in. See docs/cahier-des-charges.md §16.7 — this only runs
// when the app is online; the app itself must keep working from a cached
// session when it can't reach the network at all.
//
// It is also where "must change password" is enforced (2026-12-20): an account
// whose password was reset by a Super Admin can't reach any screen but the
// new-password one until it has chosen its own password. The verified user
// object this already fetches carries the flag, so it costs nothing extra.
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (mustChangePassword(user) && !forcedChangeAllowsPath(request.nextUrl.pathname)) {
      const redirect = NextResponse.redirect(new URL(FORCED_CHANGE_SCREEN, request.url));
      // keep any refreshed session cookies the call above produced
      response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
      return redirect;
    }
  } catch {
    // Network unreachable (offline at sea, §16.7) — fall through with
    // whatever session cookie already exists rather than blocking navigation.
  }

  return response;
}

export const proxyConfig = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
