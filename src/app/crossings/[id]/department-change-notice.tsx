// One-tap confirmation shown when the AB saves a passenger whose matricule AND
// name are already remembered (on this device) but under another DEPARTMENT: a
// transfer or a promotion is legitimate, so it is only a question, never a block.
// Same light pattern as MatriculeConflictNotice — a small inline bar in place of
// the Save row, resolved with a single tap, shown only when the AB presses Save
// (never while they are typing):
//  - Confirmer: the passenger is saved and the remembered department becomes the
//    new one.
//  - Annuler: the remembered department stays as it was. The form stays open with
//    what the AB typed, so they can correct it by hand — or save it as is, for this
//    passenger only, without touching the memory.
export function DepartmentChangeNotice({
  name,
  oldDepartment,
  newDepartment,
  onConfirm,
  onCancel,
}: {
  name: string;
  oldDepartment: string;
  newDepartment: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      role="alert"
      className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
    >
      <p>
        Ce matricule (<strong>{name}</strong>) était associé au département{" "}
        <strong>{oldDepartment}</strong> — passer à <strong>{newDepartment}</strong> ?
      </p>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={onConfirm}
          className="flex-1 rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white dark:bg-zinc-50 dark:text-zinc-900"
        >
          Confirmer
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
        >
          Annuler
        </button>
      </div>
    </div>
  );
}
