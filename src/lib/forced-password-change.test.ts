import { describe, expect, it } from "vitest";
import { generateTemporaryPassword, TEMPORARY_PASSWORD_LENGTH } from "./temporary-password";
import { forcedChangeAllowsPath, mustChangePassword } from "./forced-password-change";

describe("mustChangePassword (the flag lives in app_metadata)", () => {
  it("is true only for an explicit true", () => {
    expect(mustChangePassword({ app_metadata: { must_change_password: true } })).toBe(true);
  });
  it("is false for everything else: absent, false, other truthy-looking values, no user", () => {
    for (const u of [
      { app_metadata: {} },
      { app_metadata: { must_change_password: false } },
      { app_metadata: { must_change_password: "true" } },
      { app_metadata: { must_change_password: 1 } },
      { app_metadata: null },
      {},
      null,
      undefined,
    ]) {
      expect(mustChangePassword(u as never)).toBe(false);
    }
  });
  it("is NOT read from user_metadata, which the user can edit themselves", () => {
    expect(mustChangePassword({ app_metadata: {}, user_metadata: { must_change_password: true } } as never)).toBe(false);
  });
});

describe("while flagged, which paths stay reachable", () => {
  it("the new-password screen, sign-in/out, the auth callback and the static files every page needs", () => {
    for (const p of ["/auth/reset-password", "/auth/callback", "/login", "/_next/static/chunks/a.js", "/icons/icon-192.png", "/sw.js", "/manifest.webmanifest", "/favicon.ico"]) {
      expect(forcedChangeAllowsPath(p), p).toBe(true);
    }
  });
  it("every other screen is blocked (they are redirected to the new-password screen)", () => {
    for (const p of ["/", "/history", "/profile", "/crossings/new", "/crossings/8952bda3-5c7b-441e-b555-27379427bd6f", "/admin", "/super-admin"]) {
      expect(forcedChangeAllowsPath(p), p).toBe(false);
    }
  });
  it("is not fooled by look-alike prefixes", () => {
    for (const p of ["/authentic", "/login-evil", "/_nextx/a", "/icons", "/sw.js.map"]) expect(forcedChangeAllowsPath(p), p).toBe(false);
  });
});

describe("temporary password", () => {
  it("is 16 characters with no look-alikes (0 O 1 l I) so it can be read out or typed without mistakes", () => {
    for (let i = 0; i < 500; i++) {
      const p = generateTemporaryPassword();
      expect(p).toHaveLength(TEMPORARY_PASSWORD_LENGTH);
      expect(p).toMatch(/^[A-HJ-NP-Za-km-z2-9]+$/);
    }
  });
  it("always has a lowercase letter, an uppercase letter and a digit", () => {
    for (let i = 0; i < 500; i++) {
      const p = generateTemporaryPassword();
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[0-9]/);
    }
  });
  it("is different every time", () => {
    expect(new Set(Array.from({ length: 2000 }, () => generateTemporaryPassword())).size).toBe(2000);
  });
});
