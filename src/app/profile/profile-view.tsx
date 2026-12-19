"use client";

import { useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import type { LocalProfile } from "@/lib/db/schema";
import {
  clearMyHistory,
  resetAllMyData,
  runSync,
  setManifestInk,
  setTheme,
  wipeLocalAccountData,
} from "@/lib/sync";
import { DEFAULT_THEME, THEMES, THEME_LABELS, applyTheme, isTheme, resetTheme, type Theme } from "@/lib/theme";
import { SELF_DELETE_WORD } from "@/lib/account-deletion-shared";
import { useOnline } from "@/lib/use-online";
import { deleteOwnAccount } from "./actions";
import {
  DEFAULT_MANIFEST_INK,
  MANIFEST_INKS,
  MANIFEST_INK_KEYS,
  isManifestInk,
  type ManifestInk,
} from "@/lib/manifest-ink";

const RESET_CONFIRM_WORD = "DELETE";

// Manifest writing colour (§9.7): three dark, low-saturation inks, applied to
// everything this AB writes on their generated manifests. Per user, purely
// cosmetic; navy (the original colour) unless they pick another.
function ManifestInkSection({
  userId,
  fullName,
  displayName,
  role,
}: {
  userId: string;
  fullName: string | null;
  // What the sample line shows: the signed-in AB's own name (same fallback
  // as the Profile header), prefixed "AB" like a real manifest's crew line,
  // so the preview reads like their real manifest.
  displayName: string;
  role: string;
}) {
  const profile = useLiveQuery(() => getDb().profiles.get(userId), [userId]);
  const current: ManifestInk = isManifestInk(profile?.manifest_ink)
    ? profile.manifest_ink
    : DEFAULT_MANIFEST_INK;

  async function pick(ink: ManifestInk) {
    await setManifestInk(userId, ink, {
      full_name: fullName,
      role: role as LocalProfile["role"],
    });
    void runSync(userId); // push now if online; otherwise the next cycle does
  }

  return (
    <section className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
        Manifest writing colour
      </h2>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        Colour of everything you write on your generated manifests. Purely
        cosmetic — it changes nothing about TM/CC or any total.
      </p>
      <div role="radiogroup" aria-label="Manifest writing colour" className="mt-3 flex gap-3">
        {MANIFEST_INK_KEYS.map((ink) => {
          const selected = ink === current;
          return (
            <button
              key={ink}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => void pick(ink)}
              className={`flex flex-1 flex-col items-center gap-1 rounded-lg border p-2 ${
                selected
                  ? "border-zinc-900 ring-2 ring-zinc-900 dark:border-zinc-50 dark:ring-zinc-50"
                  : "border-zinc-300 dark:border-zinc-700"
              }`}
            >
              <span
                aria-hidden
                className="h-8 w-8 rounded-full"
                style={{ backgroundColor: MANIFEST_INKS[ink].color }}
              />
              <span className="text-xs text-zinc-700 dark:text-zinc-300">
                {MANIFEST_INKS[ink].label}
              </span>
            </button>
          );
        })}
      </div>
      {/* Always on white: it shows how the ink looks on the paper manifest, which
          is white whatever theme the app is in (navy on a dark screen is unreadable). */}
      <p
        className="mt-3 rounded-md border border-zinc-200 bg-white px-3 py-2 text-base font-bold"
        style={{ color: MANIFEST_INKS[current].color }}
      >
        {/^AB\s/i.test(displayName) ? displayName : `AB ${displayName}`} · 06:30
      </p>
    </section>
  );
}

// Interface theme: light (default) or dark. Per user, saved on their profile so
// it follows them across devices, applied at once. It only restyles the app's
// own screens — the manifest and the WhatsApp text never change with it.
function ThemeSection({
  userId,
  fullName,
  role,
}: {
  userId: string;
  fullName: string | null;
  role: string;
}) {
  const profile = useLiveQuery(() => getDb().profiles.get(userId), [userId]);
  const current: Theme = isTheme(profile?.theme) ? profile.theme : DEFAULT_THEME;

  async function pick(theme: Theme) {
    applyTheme(theme); // instant, even offline
    await setTheme(userId, theme, { full_name: fullName, role: role as LocalProfile["role"] });
    void runSync(userId); // push now if online; otherwise the next cycle does
  }

  return (
    <section className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Appearance</h2>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        Light or dark screens for this app. Your generated manifests and WhatsApp summaries are
        never affected.
      </p>
      <div role="radiogroup" aria-label="Appearance" className="mt-3 flex gap-3">
        {THEMES.map((theme) => {
          const selected = theme === current;
          return (
            <button
              key={theme}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => void pick(theme)}
              className={`flex flex-1 flex-col items-center gap-1 rounded-lg border p-2 ${
                selected
                  ? "border-zinc-900 ring-2 ring-zinc-900 dark:border-zinc-50 dark:ring-zinc-50"
                  : "border-zinc-300 dark:border-zinc-700"
              }`}
            >
              <span
                aria-hidden
                className={`h-8 w-8 rounded-full border border-zinc-400 ${
                  theme === "dark" ? "bg-zinc-900" : "bg-white"
                }`}
              />
              <span className="text-xs text-zinc-700 dark:text-zinc-300">{THEME_LABELS[theme]}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function ClearHistorySection({ userId }: { userId: string }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function handleConfirm() {
    setBusy(true);
    await clearMyHistory(userId);
    setBusy(false);
    setConfirming(false);
    setDone(true);
  }

  return (
    <section className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
        Clear my history
      </h2>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        Deletes all of your crossings and their passengers, right now —
        instead of waiting for the automatic 14-day purge (§15.1). Does{" "}
        <strong>not</strong> touch your memorized people/crew.
      </p>

      {confirming ? (
        <div className="mt-3 flex items-center gap-2">
          <span className="text-sm text-zinc-700 dark:text-zinc-300">
            Delete all your crossings?
          </span>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            className="ml-auto rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-700"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={busy}
            className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {busy ? "Clearing…" : "Yes, clear it"}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setConfirming(true);
            setDone(false);
          }}
          className="mt-3 rounded-md border border-red-300 px-3 py-1.5 text-sm font-medium text-red-700 dark:border-red-900 dark:text-red-400"
        >
          Clear my history
        </button>
      )}
      {done && (
        <p className="mt-2 text-sm text-emerald-700 dark:text-emerald-400">
          History cleared.
        </p>
      )}
    </section>
  );
}

function FullResetSection({ userId }: { userId: string }) {
  const [confirming, setConfirming] = useState(false);
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function handleConfirm() {
    setBusy(true);
    await resetAllMyData(userId);
    setBusy(false);
    setConfirming(false);
    setWord("");
    setDone(true);
  }

  return (
    <section className="rounded-lg border border-red-300 p-4 dark:border-red-900">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
        Full reset
      </h2>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        Deletes <strong>everything</strong>: all your crossings and
        passengers, plus your memorized people and crew (§4.7). This is
        irreversible and cannot be undone.
      </p>

      {confirming ? (
        <div className="mt-3 space-y-2">
          <label
            htmlFor="resetWord"
            className="block text-sm text-zinc-700 dark:text-zinc-300"
          >
            Type <strong>{RESET_CONFIRM_WORD}</strong> to confirm.
          </label>
          <input
            id="resetWord"
            type="text"
            value={word}
            onChange={(e) => setWord(e.target.value)}
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-base dark:border-zinc-700 dark:bg-zinc-900"
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                setWord("");
              }}
              className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={busy || word !== RESET_CONFIRM_WORD}
              className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            >
              {busy ? "Resetting…" : "Reset everything"}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setConfirming(true);
            setDone(false);
          }}
          className="mt-3 rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white"
        >
          Full reset
        </button>
      )}
      {done && (
        <p className="mt-2 text-sm text-emerald-700 dark:text-emerald-400">
          Everything has been reset.
        </p>
      )}
    </section>
  );
}

// Permanent deletion of the signed-in account: the sign-in, the profile, every
// crossing and passenger, the memorized people/crew. The audit log keeps what
// this account did (author detached). It happens on the server, so it needs a
// connection — offline the button is greyed out and says why.
function DeleteAccountSection({ userId, role }: { userId: string; role: string }) {
  const online = useOnline();
  const [confirming, setConfirming] = useState(false);
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConfirm() {
    setBusy(true);
    setError(null);
    try {
      const result = await deleteOwnAccount(word);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      // Gone on the server: now drop what this device still holds, and go to the
      // sign-in screen (the session cookie was cleared by the server action).
      await wipeLocalAccountData(userId);
      navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_SHELLS" });
      resetTheme();
      // A full page load on purpose: drops every in-memory live query of the deleted account.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = `/login?message=${encodeURIComponent("Your account has been deleted.")}`;
    } catch {
      setError("Couldn't reach the server — check your connection and try again. Nothing was deleted.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-lg border border-red-500 p-4 dark:border-red-700">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Delete my account</h2>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        Permanently deletes <strong>your account</strong>: your sign-in, your profile, all your
        crossings and passengers and your memorized people/crew. It is irreversible. The audit log
        keeps a record that it happened, without your name.
      </p>
      {role === "super_admin" && (
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          The last Super Admin account can&apos;t be deleted — make someone else a Super Admin first.
        </p>
      )}

      {confirming ? (
        <div className="mt-3 space-y-2">
          <label htmlFor="deleteAccountWord" className="block text-sm text-zinc-700 dark:text-zinc-300">
            Type <strong>{SELF_DELETE_WORD}</strong> to confirm.
          </label>
          <input
            id="deleteAccountWord"
            type="text"
            value={word}
            onChange={(e) => setWord(e.target.value)}
            autoComplete="off"
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-base dark:border-zinc-700 dark:bg-zinc-900"
          />
          {!online && (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              Needs a connection — deleting an account can&apos;t be done offline.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-400">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                setWord("");
                setError(null);
              }}
              disabled={busy}
              className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={busy || !online || word !== SELF_DELETE_WORD}
              className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            >
              {busy ? "Deleting…" : "Delete my account permanently"}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          disabled={!online}
          title={online ? undefined : "Needs a connection"}
          className="mt-3 rounded-md border border-red-500 px-3 py-1.5 text-sm font-medium text-red-700 disabled:opacity-50 dark:border-red-700 dark:text-red-400"
        >
          Delete my account
        </button>
      )}
      {!online && !confirming && (
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">Needs a connection.</p>
      )}
    </section>
  );
}

export function ProfileView({
  userId,
  fullName,
  email,
  role,
}: {
  userId: string;
  fullName: string | null;
  email: string | null;
  role: string;
}) {
  return (
    <div className="w-full max-w-sm space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
          Profile
        </h1>
        <Link
          href="/"
          className="text-sm font-medium text-zinc-900 underline dark:text-zinc-50"
        >
          Back to home
        </Link>
      </div>

      <div className="text-sm text-zinc-600 dark:text-zinc-400">
        <p>{fullName || email}</p>
        <p>{role}</p>
      </div>

      <div className="space-y-3">
        <ManifestInkSection
          userId={userId}
          fullName={fullName}
          displayName={fullName || email || "Your name"}
          role={role}
        />
        <ThemeSection userId={userId} fullName={fullName} role={role} />
        <ClearHistorySection userId={userId} />
        <FullResetSection userId={userId} />
        <DeleteAccountSection userId={userId} role={role} />
      </div>
    </div>
  );
}
