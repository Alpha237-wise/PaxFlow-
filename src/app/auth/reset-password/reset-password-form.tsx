"use client";

import { updatePassword } from "./actions";
import { signOut } from "../../login/actions";

// `forced`: a Super Admin reset this account's password and gave its owner a
// temporary one. There is nothing to cancel back to — the only ways out are
// choosing a new password or signing out.
export function ResetPasswordForm({ error, forced = false }: { error: string | null; forced?: boolean }) {
  return (
    <div className="w-full max-w-sm space-y-6">
      <div className="text-center">
        <h1 className="text-2xl font-semibold text-zinc-900 dark:text-zinc-50">
          PaxFlow
        </h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Set a new password
        </p>
      </div>

      {forced && (
        <p
          role="status"
          className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
        >
          An administrator reset your password and gave you a temporary one. Choose your own
          password now to continue — it must be different from the temporary one.
        </p>
      )}

      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}

      <form action={updatePassword} className="space-y-4">
        <div>
          <label
            htmlFor="password"
            className="block text-sm font-medium text-zinc-700 dark:text-zinc-300"
          >
            New password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={6}
            required
            className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2 text-base dark:border-zinc-700 dark:bg-zinc-900"
          />
        </div>
        <button
          type="submit"
          className="w-full rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white dark:bg-zinc-50 dark:text-zinc-900"
        >
          Update password
        </button>
      </form>

      {forced && (
        <form action={signOut}>
          <button type="submit" className="w-full text-center text-sm text-zinc-600 underline dark:text-zinc-400">
            Sign out
          </button>
        </form>
      )}
    </div>
  );
}
