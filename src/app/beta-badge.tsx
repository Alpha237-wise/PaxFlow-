// "PaxFlow BETA" — shown next to the app title so everyone knows this is a
// pre-release version. Purely visual: it changes no behaviour, and it appears
// only on the app's own screens (never on the generated manifest).
export function BetaBadge() {
  return (
    <span
      title="PaxFlow BETA"
      aria-label="beta version"
      className="ml-0.5 inline-block rounded-full bg-amber-100 px-2 py-0.5 align-middle text-[10px] font-semibold tracking-wide text-amber-800 dark:bg-amber-900 dark:text-amber-200"
    >
      BETA
    </span>
  );
}
