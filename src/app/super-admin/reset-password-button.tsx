"use client";

import { useState } from "react";
import { useOnline } from "@/lib/use-online";
import { resetUserPassword } from "./actions";

// Super Admin -> reset someone else's password without any e-mail. The admin
// types the account's name to confirm (so the wrong row can't be confirmed by
// reflex), the server does everything and returns a one-time temporary password
// that is shown HERE ONCE and kept nowhere: it isn't stored, it can't be chosen
// by the admin, and closing this panel makes it unrecoverable (reset again if it
// is lost). Needs a connection — the reset happens on the server.
export function ResetPasswordButton({
  targetId,
  confirmLabel,
  email,
}: {
  targetId: string;
  confirmLabel: string; // what must be typed: the account's name (or its e-mail if it has none)
  email: string;
}) {
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  function close() {
    setOpen(false);
    setTyped("");
    setError(null);
    setPassword(null); // gone for good
    setCopied(false);
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const result = await resetUserPassword(targetId, typed);
      if (result.ok) {
        setPassword(result.password);
        setTyped("");
      } else {
        setError(result.error);
      }
    } catch {
      setError("Couldn't reach the server — check your connection and try again. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!password) return;
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
    } catch {
      // clipboard unavailable: the password is on screen to read out
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!online}
        title={online ? undefined : "Needs a connection"}
        className="rounded-md border border-amber-400 px-2 py-1 text-xs font-medium text-amber-800 disabled:opacity-50 dark:border-amber-700 dark:text-amber-300"
      >
        Reset password
      </button>
    );
  }

  if (password) {
    return (
      <div className="mt-2 w-full space-y-2 rounded-md border border-emerald-400 p-3 text-sm dark:border-emerald-700" role="status">
        <p className="text-zinc-800 dark:text-zinc-200">
          Temporary password for <strong>{confirmLabel}</strong> ({email}):
        </p>
        <p
          data-testid="temporary-password"
          className="select-all rounded-md bg-zinc-100 px-3 py-2 font-mono text-lg tracking-wide text-zinc-900 dark:bg-zinc-800 dark:text-zinc-50"
        >
          {password}
        </p>
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          <strong>Shown only once</strong> — it is not saved anywhere. Give it to them in person or by phone. At their
          next sign-in they must choose a new password of their own. All their current sessions have been ended.
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={copy}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs dark:border-zinc-700"
          >
            {copied ? "Copied" : "Copy"}
          </button>
          <button
            type="button"
            onClick={close}
            className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white dark:bg-zinc-50 dark:text-zinc-900"
          >
            Done — hide it
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-2 w-full space-y-2 rounded-md border border-amber-400 p-3 text-sm dark:border-amber-700">
      <p className="text-zinc-800 dark:text-zinc-200">
        Reset the password of <strong>{confirmLabel}</strong> ({email})?
      </p>
      <p className="text-xs text-zinc-600 dark:text-zinc-400">
        Their current password stops working and all their open sessions end. You get a one-time temporary password to
        give them; they will have to choose a new one at their next sign-in. This is recorded in the audit log (not the
        password).
      </p>
      <label className="block text-xs text-zinc-700 dark:text-zinc-300" htmlFor={`reset-${targetId}`}>
        Type <strong>{confirmLabel}</strong> to confirm.
      </label>
      <input
        id={`reset-${targetId}`}
        type="text"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        autoComplete="off"
        className="w-full rounded-md border border-zinc-300 px-3 py-2 text-base dark:border-zinc-700 dark:bg-zinc-900"
      />
      {!online && <p className="text-xs text-amber-700 dark:text-amber-400">Needs a connection.</p>}
      {error && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={close}
          disabled={busy}
          className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs dark:border-zinc-700"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={confirm}
          disabled={busy || !online || typed.trim() !== confirmLabel}
          className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          {busy ? "Resetting…" : "Reset password"}
        </button>
      </div>
    </div>
  );
}
