import "fake-indexeddb/auto";
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://localhost:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, PaxFlowDB } from "./db";

const server = {
  row: { id: "u1", full_name: "Ann", role: "user", manifest_ink: "navy", theme: "light" } as Record<string, string>,
  updates: [] as Record<string, string>[],
  failUpdate: false,
};
vi.mock("./supabase/client", () => ({
  createClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: { ...server.row }, error: null }) }) }),
      update: (patch: Record<string, string>) => ({
        eq: async () => {
          if (server.failUpdate) return { error: { message: "offline" } };
          server.updates.push(patch);
          Object.assign(server.row, patch);
          return { error: null };
        },
      }),
    }),
  }),
}));

import { pullProfile, pushProfileTheme, setTheme } from "./sync";

describe("interface theme sync (2026-12-19): local first, pushed in the background", () => {
  beforeEach(async () => {
    const db = new PaxFlowDB();
    await db.delete();
    db.close();
    server.row = { id: "u1", full_name: "Ann", role: "user", manifest_ink: "navy", theme: "light" };
    server.updates = [];
    server.failUpdate = false;
  });

  it("a pulled profile carries the stored theme; a server row without one reads as light", async () => {
    server.row.theme = "dark";
    await pullProfile("u1");
    expect((await getDb().profiles.get("u1"))?.theme).toBe("dark");

    delete server.row.theme;
    await getDb().profiles.clear();
    await pullProfile("u1");
    expect((await getDb().profiles.get("u1"))?.theme).toBe("light");
  });

  it("setTheme writes locally at once, marked pending, with no network", async () => {
    await pullProfile("u1");
    server.failUpdate = true;
    await setTheme("u1", "dark");
    expect(await getDb().profiles.get("u1")).toMatchObject({ theme: "dark", theme_pending: true });
    await pushProfileTheme("u1"); // offline: stays pending, nothing lost
    expect(await getDb().profiles.get("u1")).toMatchObject({ theme: "dark", theme_pending: true });
    expect(server.updates).toEqual([]);
  });

  it("pushes only the theme (never the colour or the role), then clears the flag", async () => {
    await pullProfile("u1");
    await setTheme("u1", "dark");
    await pushProfileTheme("u1");
    expect(server.updates).toEqual([{ theme: "dark" }]);
    expect(await getDb().profiles.get("u1")).toMatchObject({ theme: "dark", theme_pending: false });
  });

  it("a pull never reverts a theme that hasn't been pushed yet", async () => {
    await pullProfile("u1");
    await setTheme("u1", "dark"); // server still says light
    await pullProfile("u1");
    expect(await getDb().profiles.get("u1")).toMatchObject({ theme: "dark", theme_pending: true });
  });

  it("once pushed, a pull adopts the server value (changed on another device)", async () => {
    await pullProfile("u1");
    await setTheme("u1", "dark");
    await pushProfileTheme("u1");
    server.row.theme = "light"; // switched back on another device
    await pullProfile("u1");
    expect((await getDb().profiles.get("u1"))?.theme).toBe("light");
  });

  it("seeds a local profile row when none is cached yet, so the choice isn't lost", async () => {
    await setTheme("u1", "dark", { full_name: "Ann", role: "user" });
    expect(await getDb().profiles.get("u1")).toMatchObject({
      id: "u1", full_name: "Ann", role: "user", theme: "dark", theme_pending: true,
    });
  });
});
