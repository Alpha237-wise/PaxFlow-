import { beforeEach, describe, expect, it, vi } from "vitest";

// The two server actions that delete an account. What matters here is who is
// allowed to do it and what is checked ON THE SERVER (the screens only grey out
// a button): the caller's identity comes from the verified session, the typed
// confirmation is re-checked, and the database function is only reached when
// everything holds.
const state = {
  user: { id: "me" } as { id: string } | null,
  myRole: "super_admin" as string | null,
  target: { profile: { full_name: "Sarah Connor" } as { full_name: string | null } | null, email: "sarah@x.test" as string | null },
  rpc: vi.fn(async (name: string, args: { p_target: string; p_actor: string }) => {
    void name;
    void args;
    return { error: null } as { error: { message: string } | null };
  }),
  signOut: vi.fn(async () => ({})),
};

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: state.user } }), signOut: state.signOut },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: state.myRole ? { role: state.myRole } : null }) }) }) }),
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: state.rpc,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.target.profile }) }) }) }),
    auth: { admin: { getUserById: async () => ({ data: { user: state.target.profile ? { email: state.target.email } : null } }) } },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { deleteOwnAccount } from "./profile/actions";
import { deleteUserAccount } from "./super-admin/actions";

beforeEach(() => {
  state.user = { id: "me" };
  state.myRole = "super_admin";
  state.target = { profile: { full_name: "Sarah Connor" }, email: "sarah@x.test" };
  state.rpc.mockClear();
  state.rpc.mockImplementation(async () => ({ error: null }));
  state.signOut.mockClear();
});

describe("deleteOwnAccount", () => {
  it("refuses when nobody is signed in", async () => {
    state.user = null;
    expect(await deleteOwnAccount("SUPPRIMER")).toMatchObject({ ok: false });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("refuses anything but the exact word, without touching the database", async () => {
    for (const wrong of ["", "supprimer", "DELETE", " SUPPRIMER", "SUPPRIMER "]) {
      expect(await deleteOwnAccount(wrong)).toMatchObject({ ok: false });
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("deletes the CALLER (id from the verified session), as both target and actor, then drops the local session", async () => {
    expect(await deleteOwnAccount("SUPPRIMER")).toEqual({ ok: true });
    expect(state.rpc).toHaveBeenCalledWith("delete_account", { p_target: "me", p_actor: "me" });
    expect(state.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("relays the last-Super-Admin refusal in plain words and keeps the session", async () => {
    state.rpc.mockImplementation(async () => ({ error: { message: "last_super_admin" } }));
    const r = await deleteOwnAccount("SUPPRIMER");
    expect(r).toMatchObject({ ok: false });
    expect(r.ok === false && r.error).toMatch(/last Super Admin/i);
    expect(state.signOut).not.toHaveBeenCalled();
  });

  it("an unexpected database failure says nothing changed and keeps the session", async () => {
    state.rpc.mockImplementation(async () => ({ error: { message: "boom internal detail" } }));
    const r = await deleteOwnAccount("SUPPRIMER");
    expect(r.ok === false && r.error).toMatch(/Nothing was changed/);
    expect(r.ok === false && r.error).not.toMatch(/boom/); // no internals leaked to the screen
    expect(state.signOut).not.toHaveBeenCalled();
  });
});

describe("deleteUserAccount (Super Admin deleting someone else)", () => {
  it("refuses when nobody is signed in", async () => {
    state.user = null;
    expect(await deleteUserAccount("t1", "Sarah Connor")).toMatchObject({ ok: false });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("refuses an ordinary user or an admin — only a Super Admin may", async () => {
    for (const role of ["user", "admin", null]) {
      state.myRole = role;
      expect(await deleteUserAccount("t1", "Sarah Connor")).toMatchObject({ ok: false });
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("sends you to your Profile when the target is yourself", async () => {
    const r = await deleteUserAccount("me", "whatever");
    expect(r.ok === false && r.error).toMatch(/Profile/);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("refuses a wrong or empty confirmation — the expected name is recomputed server-side", async () => {
    for (const wrong of ["", "sarah connor", "Sarah", "Bob Bystander"]) {
      const r = await deleteUserAccount("t1", wrong);
      expect(r).toMatchObject({ ok: false });
      expect(r.ok === false && r.error).toContain("Sarah Connor");
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("accepts the account's name (stray spaces tolerated) and records the admin as the actor", async () => {
    expect(await deleteUserAccount("t1", "  Sarah Connor ")).toEqual({ ok: true });
    expect(state.rpc).toHaveBeenCalledWith("delete_account", { p_target: "t1", p_actor: "me" });
  });

  it("for an account with no name, the e-mail address is what must be typed", async () => {
    state.target = { profile: { full_name: null }, email: "nameless@x.test" };
    expect(await deleteUserAccount("t1", "nobody")).toMatchObject({ ok: false });
    expect(await deleteUserAccount("t1", "nameless@x.test")).toEqual({ ok: true });
  });

  it("an account that no longer exists is reported, not attempted", async () => {
    state.target = { profile: null, email: null };
    const r = await deleteUserAccount("t1", "x");
    expect(r.ok === false && r.error).toMatch(/no longer exists/);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("relays the last-Super-Admin refusal from the database", async () => {
    state.rpc.mockImplementation(async () => ({ error: { message: "last_super_admin" } }));
    const r = await deleteUserAccount("t1", "Sarah Connor");
    expect(r.ok === false && r.error).toMatch(/last Super Admin/i);
  });
});
