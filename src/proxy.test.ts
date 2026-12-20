import { beforeEach, describe, expect, it, vi } from "vitest";

// proxy.ts is where "must change password" is enforced for every request.
const state = { user: null as { app_metadata?: Record<string, unknown> } | null, throws: false };
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        if (state.throws) throw new TypeError("Failed to fetch");
        return { data: { user: state.user } };
      },
    },
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://localhost:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";

const call = (path: string) => proxy(new NextRequest(new URL(path, "https://paxflow.test")));
const location = (r: Response) => r.headers.get("location");

beforeEach(() => {
  state.user = null;
  state.throws = false;
});

describe("proxy: forced password change", () => {
  it("a flagged account asking for any ordinary screen is sent to the new-password screen", async () => {
    state.user = { app_metadata: { must_change_password: true } };
    for (const p of ["/", "/history", "/profile", "/crossings/new?vessel=x", "/super-admin"]) {
      const r = await call(p);
      expect(r.status, p).toBe(307);
      expect(location(r), p).toBe("https://paxflow.test/auth/reset-password");
    }
  });

  it("...but can still reach the new-password screen, sign-in and the static files", async () => {
    state.user = { app_metadata: { must_change_password: true } };
    for (const p of ["/auth/reset-password", "/login", "/auth/callback?code=x", "/_next/static/chunks/a.js", "/sw.js", "/icons/icon-192.png"]) {
      const r = await call(p);
      expect(location(r), p).toBeNull();
    }
  });

  it("an ordinary account is never redirected", async () => {
    state.user = { app_metadata: {} };
    expect(location(await call("/"))).toBeNull();
    expect(location(await call("/history"))).toBeNull();
  });

  it("a flag that was cleared (false) no longer blocks anything", async () => {
    state.user = { app_metadata: { must_change_password: false } };
    expect(location(await call("/"))).toBeNull();
  });

  it("nobody signed in: nothing changes (the pages' own checks send them to /login)", async () => {
    state.user = null;
    expect(location(await call("/"))).toBeNull();
  });

  it("offline / server unreachable: the request goes through untouched, as before (offline-first)", async () => {
    state.throws = true;
    const r = await call("/crossings/new?vessel=x");
    expect(location(r)).toBeNull();
    expect(r.status).toBe(200);
  });
});
