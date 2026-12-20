import { beforeEach, describe, expect, it, vi } from "vitest";

// The Super Admin "reset someone's password" action, and the new-password screen's
// action that lifts the obligation. What matters: who may do it, what is checked on
// the SERVER, the ORDER of the operations (audit first), and that the password is
// never written anywhere but the response to the Super Admin.
const calls: string[] = [];
const state = {
  user: { id: "me", app_metadata: {} } as { id: string; app_metadata: Record<string, unknown> } | null,
  myRole: "super_admin" as string | null,
  target: { profile: { full_name: "Sarah Connor", role: "user" } as { full_name: string | null; role: string } | null, email: "sarah@x.test" },
  auditInsertError: null as { message: string } | null,
  updateError: null as { message: string } | null,
  audit: [] as Record<string, unknown>[],
  updates: [] as { id: string; attrs: Record<string, unknown> }[],
  userUpdate: vi.fn(async (attrs: { password: string }) => {
    void attrs;
    return { error: null } as { error: { message: string } | null };
  }),
  signOut: vi.fn(async () => ({})),
  signIn: { data: { user: { app_metadata: {} } }, error: null } as { data: { user: { app_metadata: Record<string, unknown> } | null }; error: { message: string } | null },
};

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user } }),
      updateUser: state.userUpdate,
      signOut: state.signOut,
      signInWithPassword: async () => state.signIn,
    },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: state.myRole ? { role: state.myRole } : null }) }) }) }),
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.target.profile }) }) }),
      insert: async (row: Record<string, unknown>) => {
        if (table === "audit_log") {
          calls.push("audit:" + row.action);
          if (state.auditInsertError && row.action === "password.reset") return { error: state.auditInsertError };
          state.audit.push(row);
        }
        return { error: null };
      },
    }),
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: state.target.profile ? { email: state.target.email } : null } }),
        updateUserById: async (id: string, attrs: Record<string, unknown>) => {
          calls.push("updateUserById");
          state.updates.push({ id, attrs });
          return { error: state.updateError };
        },
      },
    },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
class Redirected extends Error {}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Redirected(to), { to });
  },
}));

import { resetUserPassword } from "./super-admin/actions";
import { updatePassword } from "./auth/reset-password/actions";
import { signIn } from "./login/actions";

beforeEach(() => {
  calls.length = 0;
  state.user = { id: "me", app_metadata: {} };
  state.myRole = "super_admin";
  state.target = { profile: { full_name: "Sarah Connor", role: "user" }, email: "sarah@x.test" };
  state.auditInsertError = null;
  state.updateError = null;
  state.audit = [];
  state.updates = [];
  state.userUpdate.mockClear();
  state.userUpdate.mockImplementation(async () => ({ error: null }));
  state.signOut.mockClear();
  state.signIn = { data: { user: { app_metadata: {} } }, error: null };
});

describe("resetUserPassword — who may, and what is checked on the server", () => {
  it("refuses when nobody is signed in", async () => {
    state.user = null;
    expect(await resetUserPassword("t1", "Sarah Connor")).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it("refuses an ordinary user, an admin, or an unknown role — only a Super Admin may", async () => {
    for (const role of ["user", "admin", null]) {
      state.myRole = role;
      expect(await resetUserPassword("t1", "Sarah Connor")).toMatchObject({ ok: false });
    }
    expect(calls).toEqual([]);
  });

  it("refuses to reset your own password from this screen", async () => {
    expect(await resetUserPassword("me", "anything")).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it("refuses another Super Admin's account (one Super Admin could otherwise take over another's)", async () => {
    state.target = { profile: { full_name: "Other Boss", role: "super_admin" }, email: "boss@x.test" };
    const r = await resetUserPassword("t1", "Other Boss");
    expect(r.ok === false && r.error).toMatch(/Super Admin/);
    expect(calls).toEqual([]);
  });

  it("refuses a wrong or empty confirmation — the expected name is recomputed from the database", async () => {
    for (const wrong of ["", "sarah connor", "Sarah", "Bob Bystander"]) {
      const r = await resetUserPassword("t1", wrong);
      expect(r.ok).toBe(false);
      expect(r.ok === false && r.error).toContain("Sarah Connor");
    }
    expect(calls).toEqual([]);
  });

  it("an account that no longer exists is reported, not attempted", async () => {
    state.target = { profile: null, email: "" };
    expect(await resetUserPassword("t1", "x")).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });
});

describe("resetUserPassword — what it does", () => {
  it("writes the audit entry BEFORE touching the password, then returns the temporary password once", async () => {
    const r = await resetUserPassword("t1", "  Sarah Connor ");
    expect(r.ok).toBe(true);
    expect(calls).toEqual(["audit:password.reset", "updateUserById"]);
    expect(r.ok && r.password).toMatch(/^[A-Za-z0-9]{16}$/);
  });

  it("sets that password AND flags the account 'must change password' (app_metadata, service role only)", async () => {
    const r = await resetUserPassword("t1", "Sarah Connor");
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].id).toBe("t1");
    expect(state.updates[0].attrs).toEqual({ password: r.ok ? r.password : "?", app_metadata: { must_change_password: true } });
  });

  it("the audit entry says who (the caller), which account, never the password", async () => {
    const r = await resetUserPassword("t1", "Sarah Connor");
    expect(state.audit).toHaveLength(1);
    expect(state.audit[0]).toMatchObject({ actor_id: "me", action: "password.reset", target_table: "profiles", target_id: "t1" });
    const serialised = JSON.stringify(state.audit);
    expect(serialised).not.toContain(r.ok ? r.password : "never");
    expect(serialised).not.toMatch(/password"?:/i);
    expect(serialised).not.toMatch(/Sarah|sarah@/); // no name or e-mail either
  });

  it("no audit entry written -> no reset (a reset nobody can trace is refused)", async () => {
    state.auditInsertError = { message: "db down" };
    const r = await resetUserPassword("t1", "Sarah Connor");
    expect(r.ok).toBe(false);
    expect(calls).not.toContain("updateUserById");
    expect(r.ok === false && r.error).not.toMatch(/db down/); // no internals on screen
  });

  it("if the password update fails: no password is returned, and the failure is recorded", async () => {
    state.updateError = { message: "boom internal" };
    const r = await resetUserPassword("t1", "Sarah Connor");
    expect(r.ok).toBe(false);
    expect(r).not.toHaveProperty("password");
    expect(calls).toEqual(["audit:password.reset", "updateUserById", "audit:password.reset_failed"]);
    expect(r.ok === false && r.error).not.toMatch(/boom/);
  });

  it("each reset produces a different temporary password", async () => {
    const a = await resetUserPassword("t1", "Sarah Connor");
    const b = await resetUserPassword("t1", "Sarah Connor");
    expect(a.ok && b.ok && a.password !== b.password).toBe(true);
  });
});

describe("updatePassword (the new-password screen) and the 'must change' flag", () => {
  const submit = async (pw: string) => {
    const fd = new FormData();
    fd.set("password", pw);
    try {
      await updatePassword(fd);
    } catch (e) {
      return (e as { to?: string }).to ?? String(e);
    }
    return "no redirect";
  };

  it("for a flagged account, choosing a new password lifts the obligation (service role) and signs out", async () => {
    state.user = { id: "u1", app_metadata: { must_change_password: true } };
    const to = await submit("MyOwnNewPass1");
    expect(to).toMatch(/^\/login\?message=Password%20updated/);
    expect(state.updates).toEqual([{ id: "u1", attrs: { app_metadata: { must_change_password: false } } }]);
    expect(state.signOut).toHaveBeenCalled();
  });

  it("for an ordinary reset (not flagged) nothing about the flag is touched", async () => {
    state.user = { id: "u1", app_metadata: {} };
    await submit("MyOwnNewPass1");
    expect(state.updates).toEqual([]);
  });

  it("if the new password is rejected (e.g. same as the temporary one) the flag stays and the error is shown", async () => {
    state.user = { id: "u1", app_metadata: { must_change_password: true } };
    state.userUpdate.mockImplementation(async () => ({ error: { message: "New password should be different from the old password." } }));
    const to = await submit("TempPass1234");
    expect(to).toMatch(/^\/auth\/reset-password\?error=New%20password%20should%20be%20different/);
    expect(state.updates).toEqual([]);
    expect(state.signOut).not.toHaveBeenCalled();
  });
});

describe("signIn: where the browser goes next", () => {
  const go = async () => {
    const fd = new FormData();
    fd.set("email", "a@x.test");
    fd.set("password", "whatever");
    try {
      await signIn(fd);
    } catch (e) {
      return (e as { to?: string }).to;
    }
    return undefined;
  };

  it("a flagged account goes STRAIGHT to the new-password screen, under its own address", async () => {
    state.signIn = { data: { user: { app_metadata: { must_change_password: true } } }, error: null };
    expect(await go()).toBe("/auth/reset-password");
  });
  it("an ordinary account goes to Home", async () => {
    expect(await go()).toBe("/");
  });
  it("a refused sign-in goes back to the sign-in screen with the reason", async () => {
    state.signIn = { data: { user: null }, error: { message: "Invalid login credentials" } };
    expect(await go()).toMatch(/^\/login\?error=Invalid/);
  });
});
