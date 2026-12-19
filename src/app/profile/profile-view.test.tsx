// @vitest-environment jsdom
import "fake-indexeddb/auto";
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://localhost:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getDb, PaxFlowDB } from "@/lib/db";

// Keep the real setManifestInk (local write); don't let the background sync
// try to reach a network in a unit test.
const runSync = vi.fn(async () => {});
const deleteOwnAccount = vi.fn(async (word: string) => {
  void word;
  return { ok: true as boolean, error: undefined as string | undefined };
});
vi.mock("./actions", () => ({ deleteOwnAccount: (w: string) => deleteOwnAccount(w) }));
vi.mock("@/lib/sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sync")>()),
  runSync: (...args: unknown[]) => runSync(...(args as [])),
}));

import { ProfileView } from "./profile-view";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
}

async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<ProfileView userId="u1" fullName="Ann" email="ann@x.test" role="user" />);
  });
  await flush();
}

// The colour selector's own radio group (the Appearance section has one too).
const radios = () =>
  Array.from(
    container.querySelectorAll('[aria-label="Manifest writing colour"] [role="radio"]'),
  ) as HTMLButtonElement[];
const themeRadios = () =>
  Array.from(container.querySelectorAll('[aria-label="Appearance"] [role="radio"]')) as HTMLButtonElement[];
const buttonByText = (text: string) =>
  Array.from(container.querySelectorAll("button")).find((b) => b.textContent === text) as HTMLButtonElement | undefined;
const checked = () => radios().filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent);

describe("Profile — manifest writing colour selector", () => {
  beforeEach(async () => {
    runSync.mockClear();
    const db = new PaxFlowDB();
    await db.delete();
    db.close();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("offers the 3 inks and defaults to Bleu marine when the AB never touched it", async () => {
    await mount();
    expect(radios().map((r) => r.textContent)).toEqual(["Bleu marine", "Vert bouteille", "Bordeaux"]);
    expect(checked()).toEqual(["Bleu marine"]);
    expect(await getDb().profiles.count()).toBe(0); // viewing changes nothing
  });

  it("previews the colour with the signed-in AB's own name, not an invented one", async () => {
    await mount();
    expect(container.textContent).toContain("AB Ann · 06:30");
    expect(container.textContent).not.toContain("Mohammed");
  });

  it("shows the stored colour for an AB who already chose one", async () => {
    await getDb().profiles.put({ id: "u1", full_name: "Ann", role: "user", manifest_ink: "burgundy" });
    await mount();
    expect(checked()).toEqual(["Bordeaux"]);
  });

  it("one tap on a swatch selects it, saves it locally (pending push) and kicks a background sync", async () => {
    await getDb().profiles.put({ id: "u1", full_name: "Ann", role: "user", manifest_ink: "navy" });
    await mount();

    await act(async () => {
      radios()[1].click(); // Vert bouteille
    });
    await flush();

    expect(checked()).toEqual(["Vert bouteille"]);
    expect(await getDb().profiles.get("u1")).toMatchObject({
      manifest_ink: "green",
      manifest_ink_pending: true,
    });
    expect(runSync).toHaveBeenCalledWith("u1");
  });

  it("works for an AB whose profile isn't cached on this device yet", async () => {
    await mount();
    await act(async () => {
      radios()[2].click(); // Bordeaux
    });
    await flush();
    expect(checked()).toEqual(["Bordeaux"]);
    expect(await getDb().profiles.get("u1")).toMatchObject({
      id: "u1", full_name: "Ann", role: "user", manifest_ink: "burgundy", manifest_ink_pending: true,
    });
  });
});

describe("Profile — appearance (light / dark)", () => {
  beforeEach(async () => {
    runSync.mockClear();
    document.documentElement.classList.remove("dark");
    const db = new PaxFlowDB();
    await db.delete();
    db.close();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.documentElement.classList.remove("dark");
  });

  it("offers Light and Dark, and Light is the default", async () => {
    await mount();
    expect(themeRadios().map((r) => r.textContent)).toEqual(["Light", "Dark"]);
    expect(themeRadios().filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent)).toEqual(["Light"]);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("one tap on Dark applies it at once, saves it locally (pending push) and kicks a sync", async () => {
    await mount();
    await act(async () => {
      themeRadios()[1].click();
    });
    await flush();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(await getDb().profiles.get("u1")).toMatchObject({ theme: "dark", theme_pending: true });
    expect(runSync).toHaveBeenCalledWith("u1");
    expect(themeRadios().filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent)).toEqual(["Dark"]);
  });

  it("tapping Light again switches back", async () => {
    await getDb().profiles.put({ id: "u1", full_name: "Ann", role: "user", manifest_ink: "navy", theme: "dark" });
    await mount();
    await act(async () => {
      themeRadios()[0].click();
    });
    await flush();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(await getDb().profiles.get("u1")).toMatchObject({ theme: "light", theme_pending: true });
  });

  it("changing the theme never touches the writing colour", async () => {
    await getDb().profiles.put({ id: "u1", full_name: "Ann", role: "user", manifest_ink: "burgundy", theme: "light" });
    await mount();
    await act(async () => {
      themeRadios()[1].click();
    });
    await flush();
    expect(await getDb().profiles.get("u1")).toMatchObject({ manifest_ink: "burgundy", theme: "dark" });
  });
});

describe("Profile — delete my account", () => {
  beforeEach(async () => {
    deleteOwnAccount.mockClear();
    deleteOwnAccount.mockImplementation(async () => ({ ok: true, error: undefined }));
    const db = new PaxFlowDB();
    await db.delete();
    db.close();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const typeInto = async (el: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("is a deliberate two-step action: nothing is sent until SUPPRIMER is typed exactly", async () => {
    await mount();
    await act(async () => buttonByText("Delete my account")!.click());
    const confirmBtn = buttonByText("Delete my account permanently")!;
    expect(confirmBtn.disabled).toBe(true);

    const input = container.querySelector("#deleteAccountWord") as HTMLInputElement;
    await typeInto(input, "supprimer"); // wrong case
    expect(buttonByText("Delete my account permanently")!.disabled).toBe(true);
    await typeInto(input, "DELETE"); // the OTHER reset's word
    expect(buttonByText("Delete my account permanently")!.disabled).toBe(true);
    expect(deleteOwnAccount).not.toHaveBeenCalled();

    await typeInto(input, "SUPPRIMER");
    expect(buttonByText("Delete my account permanently")!.disabled).toBe(false);
  });

  it("Cancel closes the confirmation and sends nothing", async () => {
    await mount();
    await act(async () => buttonByText("Delete my account")!.click());
    await act(async () => buttonByText("Cancel")!.click());
    expect(container.querySelector("#deleteAccountWord")).toBeNull();
    expect(deleteOwnAccount).not.toHaveBeenCalled();
  });

  it("shows the server's refusal (e.g. last Super Admin) and keeps the local data", async () => {
    deleteOwnAccount.mockImplementation(async () => ({ ok: false, error: "This is the last Super Admin account." }));
    await getDb().profiles.put({ id: "u1", full_name: "Ann", role: "super_admin", manifest_ink: "navy" });
    await mount();
    await act(async () => buttonByText("Delete my account")!.click());
    await typeInto(container.querySelector("#deleteAccountWord") as HTMLInputElement, "SUPPRIMER");
    await act(async () => buttonByText("Delete my account permanently")!.click());
    await flush();
    expect(deleteOwnAccount).toHaveBeenCalledWith("SUPPRIMER");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("last Super Admin");
    expect(await getDb().profiles.get("u1")).toBeDefined(); // nothing wiped
  });

  it("is greyed out with an explanation when the device is offline", async () => {
    const original = Object.getOwnPropertyDescriptor(Navigator.prototype, "onLine")!;
    Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => false });
    try {
      await mount();
      expect(buttonByText("Delete my account")!.disabled).toBe(true);
      expect(container.textContent).toContain("Needs a connection");
    } finally {
      Object.defineProperty(Navigator.prototype, "onLine", original);
    }
  });
});
