"use client";

import { useEffect } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { DEFAULT_THEME, applyTheme, isTheme } from "@/lib/theme";

// Applies the signed-in user's own theme (from their local profile row, which
// sync keeps current) whenever it is known or changes. Renders nothing. Until
// the profile has been read the page keeps whatever the boot script set — it
// never flips to light and back.
export function ThemeApplier({ userId }: { userId: string }) {
  const theme = useLiveQuery(async () => (await getDb().profiles.get(userId))?.theme, [userId]);
  useEffect(() => {
    if (theme === undefined) return;
    applyTheme(isTheme(theme) ? theme : DEFAULT_THEME);
  }, [theme]);
  return null;
}
