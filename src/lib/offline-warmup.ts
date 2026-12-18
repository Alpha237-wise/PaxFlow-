// Makes everything the offline journey needs available BEFORE the network
// goes away, instead of only for screens the user happened to open online.
//
// The 2026-12 offline audit showed that after a plain sign-in the device had
// cached just the Home screen: choosing a BIRD, creating a crossing and
// generating a manifest all needed pages and scripts that had never been
// downloaded. This asks the service worker (public/sw.js) to cache the page
// shells and the scripts they load, and itself loads the two libraries the
// manifest export pulls in on demand (html-to-image, jspdf), which the worker
// can't discover from a page's HTML.
//
// Best-effort and silent: offline, signed out or without a service worker
// (dev mode, old browsers) it simply does nothing, and the app works exactly
// as before for whatever is already cached.

const THROTTLE_MS = 10 * 60 * 1000;
const lastWarm = new Map<string, number>();
let watchingTakeover = false;

export async function warmOfflineCache(userId: string): Promise<void> {
  if (
    typeof navigator === "undefined" ||
    process.env.NODE_ENV !== "production" ||
    !("serviceWorker" in navigator) ||
    !navigator.onLine
  ) {
    return;
  }
  const now = Date.now();
  if (now - (lastWarm.get(userId) ?? 0) < THROTTLE_MS) return;
  lastWarm.set(userId, now);

  // On a device that already had the previous version, the new worker takes
  // control AFTER this page loaded; the message below then reached the old
  // worker, which ignores it. Warm again the moment the new one is in charge.
  if (!watchingTakeover) {
    watchingTakeover = true;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      lastWarm.delete(userId);
      void warmOfflineCache(userId);
    });
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    registration.active?.postMessage({ type: "WARM_OFFLINE" });
  } catch {
    // no worker — nothing to warm
  }

  // Not urgent: let the screen the user is on finish first.
  const later = (fn: () => void) =>
    typeof requestIdleCallback === "function" ? requestIdleCallback(fn, { timeout: 5000 }) : setTimeout(fn, 2500);
  later(() => {
    // Each import goes through the worker, which keeps the downloaded chunks.
    void Promise.allSettled([import("html-to-image"), import("jspdf")]);
  });
}
