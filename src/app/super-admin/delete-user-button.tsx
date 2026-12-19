"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useOnline } from "@/lib/use-online";
import { deleteUserAccount } from "./actions";

// Super Admin -> delete someone else's account. The admin must TYPE the
// account's name (the server recomputes it and checks it again), so deleting
// the wrong row can't be confirmed by reflex. Needs a connection: the deletion
// happens on the server, so offline the button is greyed out and says why.
export function DeleteUserButton({
  targetId,
  confirmLabel,
  email,
}: {
  targetId: string;
  confirmLabel: string; // what must be typed: the account's name (or its e-mail if it has none)
  email: string;
}) {
  const router = useRouter();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setOpen(false);
    setTyped("");
    setError(null);
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const result = await deleteUserAccount(targetId, typed);
      if (result.ok) {
        close();
        router.refresh();
      } else {
        setError(result.error);
      }
    } catch {
      setError("Couldn't reach the server — check your connection and try again. Nothing was deleted.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!online}
        title={online ? undefined : "Needs a connection"}
        className="rounded-md border border-red-300 px-2 py-1 text-xs font-medium text-red-700 disabled:opacity-50 dark:border-red-900 dark:text-red-400"
      >
        Delete account
      </button>
    );
  }

  return (
    <div className="mt-2 w-full space-y-2 rounded-md border border-red-300 p-3 text-sm dark:border-red-900">
      <p className="text-zinc-800 dark:text-zinc-200">
        Permanently delete the account of <strong>{confirmLabel}</strong> ({email})?
      </p>
      <p className="text-xs text-zinc-600 dark:text-zinc-400">
        This removes their sign-in, their profile, all their crossings and passengers and their
        saved people/crew. It cannot be undone. The audit log is kept (their name is not).
      </p>
      <label className="block text-xs text-zinc-700 dark:text-zinc-300" htmlFor={`confirm-${targetId}`}>
        Type <strong>{confirmLabel}</strong> to confirm.
      </label>
      <input
        id={`confirm-${targetId}`}
        type="text"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        autoComplete="off"
        className="w-full rounded-md border border-zinc-300 px-3 py-2 text-base dark:border-zinc-700 dark:bg-zinc-900"
      />
      {!online && <p className="text-xs text-amber-700 dark:text-amber-400">Needs a connection.</p>}
      {error && <p role="alert" className="text-xs text-red-700 dark:text-red-400">{error}</p>}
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
          className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          {busy ? "Deleting…" : "Delete permanently"}
        </button>
      </div>
    </div>
  );
}
