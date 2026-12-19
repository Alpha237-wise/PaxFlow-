// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_THEME,
  THEMES,
  THEME_BOOT_SCRIPT,
  THEME_STORAGE_KEY,
  applyTheme,
  isTheme,
  resetTheme,
} from "./theme";
import { toLocalProfile } from "./db/schema";

const html = () => document.documentElement;

describe("interface theme (2026-12-19)", () => {
  beforeEach(() => {
    html().classList.remove("dark");
    localStorage.clear();
  });

  it("offers exactly light and dark, light first and the default", () => {
    expect(THEMES).toEqual(["light", "dark"]);
    expect(DEFAULT_THEME).toBe("light");
  });

  it("only accepts the two known values", () => {
    expect(isTheme("dark")).toBe(true);
    expect(isTheme("light")).toBe(true);
    for (const bad of ["Dark", "system", "", null, undefined, 1]) expect(isTheme(bad)).toBe(false);
  });

  it("applyTheme('dark') puts the class on <html> and remembers it for the next page load", () => {
    applyTheme("dark");
    expect(html().classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });

  it("applyTheme('light') removes both again", () => {
    applyTheme("dark");
    applyTheme("light");
    expect(html().classList.contains("dark")).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it("resetTheme (sign-out) returns to light so the next user doesn't inherit it", () => {
    applyTheme("dark");
    resetTheme();
    expect(html().classList.contains("dark")).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it("the boot script (runs before first paint) restores dark from the stored copy, and nothing else", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    new Function(THEME_BOOT_SCRIPT)();
    expect(html().classList.contains("dark")).toBe(true);

    html().classList.remove("dark");
    localStorage.setItem(THEME_STORAGE_KEY, "garbage");
    new Function(THEME_BOOT_SCRIPT)();
    expect(html().classList.contains("dark")).toBe(false);

    localStorage.clear();
    new Function(THEME_BOOT_SCRIPT)();
    expect(html().classList.contains("dark")).toBe(false);
  });

  it("the boot script survives storage being unavailable", () => {
    const original = Object.getOwnPropertyDescriptor(window, "localStorage")!;
    Object.defineProperty(window, "localStorage", { configurable: true, get: () => { throw new Error("blocked"); } });
    try {
      expect(() => new Function(THEME_BOOT_SCRIPT)()).not.toThrow();
    } finally {
      Object.defineProperty(window, "localStorage", original);
    }
  });

  it("a profile row from the server with no / an unknown theme reads as light", () => {
    expect(toLocalProfile({ id: "u", full_name: null, role: "user" }).theme).toBe("light");
    expect(toLocalProfile({ id: "u", full_name: null, role: "user", theme: "neon" }).theme).toBe("light");
    expect(toLocalProfile({ id: "u", full_name: null, role: "user", theme: "dark" }).theme).toBe("dark");
  });
});
