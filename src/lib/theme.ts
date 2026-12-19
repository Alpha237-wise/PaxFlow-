// Interface theme (2026-12-19): light (default) or dark, chosen per user in the
// Profile. It only restyles the app's OWN screens. It must never reach the
// generated manifest (the real paper form, photographed — see
// manifest-view.tsx: every colour there is an inline style on a white
// background) nor the WhatsApp text (plain text, no styling at all).
//
// How it works: Tailwind's `dark:` variants follow a `dark` class on <html>
// (globals.css), not the operating system's setting. The class is set
//   1. before first paint, from a device-local copy of the last theme applied
//      (THEME_BOOT_SCRIPT, inlined in the root layout) so there is no flash;
//   2. then by ThemeApplier from the signed-in user's own profile row — the
//      source of truth, which follows them across devices.
export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = "light";

export const THEME_LABELS: Record<Theme, string> = { light: "Light", dark: "Dark" };

export const THEME_STORAGE_KEY = "paxflow-theme";

export function isTheme(value: unknown): value is Theme {
  return value === "light" || value === "dark";
}

// Runs inline in <head>, before the page paints. Must stay tiny, dependency
// free and tolerant of storage being unavailable (private mode, blocked).
export const THEME_BOOT_SCRIPT = `try{if(localStorage.getItem("${THEME_STORAGE_KEY}")==="dark")document.documentElement.classList.add("dark")}catch(e){}`;

export function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", theme === "dark");
  try {
    if (theme === "dark") localStorage.setItem(THEME_STORAGE_KEY, "dark");
    else localStorage.removeItem(THEME_STORAGE_KEY);
  } catch {
    // storage unavailable: the class is applied for this page load anyway
  }
}

// On sign-out / account deletion: the next person to sign in on this device
// must not inherit the previous user's theme.
export function resetTheme(): void {
  applyTheme(DEFAULT_THEME);
}
