// PaxFlow service worker — app-shell offline caching (§21 step 13, §16.1, §16.7).
//
// REWRITTEN 2026-12-18 after the offline audit, which found (in a real
// no-route-out test) that the previous "network first, else whatever is cached,
// else the Home page" strategy broke the offline journey in four ways:
//   1. a crossing created offline opened ANOTHER crossing's screen (and wrote
//      into it): the worker answered the router's data request for the new URL
//      with the cached data of a different crossing;
//   2. reopening /crossings/<id> offline showed raw Next payload text: the same
//      data payload was served where a page was expected;
//   3. the first offline manifest export hung on "Generating…": a script that
//      was never cached was answered with the Home HTML (SyntaxError '<');
//   4. any route not visited online beforehand (another BIRD, Profile, History)
//      fell back to the Home page.
//
// The rules now:
//   - A request is only ever answered with something of its own kind: a page
//     with a page, a script with a script. Otherwise it fails cleanly, which
//     is what makes Next fall back to a normal page load.
//   - Next's data requests (RSC / prefetch) are NEVER cached or served from
//     cache. Offline they fail fast and the router does a plain navigation.
//   - Pages are data-free shells (every screen reads its data from IndexedDB),
//     so one cached shell per route pattern serves every URL of that pattern.
//     The ids in the URL (crossing id, vessel id) are swapped in when the shell
//     is served, so the page — and its useParams() — see the real URL.
//   - The shells and every script they need are cached ahead of time, right
//     after sign-in ("WARM_OFFLINE", sent by sync-engine.tsx), not only if the
//     user happened to visit that screen online first.
const CACHE_NAME = "paxflow-shell-v2";
const PRECACHE_URLS = [
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
];

// Stands in for the real id inside a stored shell. Never a real row id.
const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const CROSSING_PATH = new RegExp("^/crossings/(" + UUID + ")$", "i");
const SAFE_ID = /^[A-Za-z0-9-]{1,64}$/;

// Every shell kept for offline use (cache key = the URL fetched to build it).
const SHELL_KEYS = [
  "/",
  "/history",
  "/profile",
  "/crossings/new?vessel=" + PLACEHOLDER_ID,
  "/crossings/" + PLACEHOLDER_ID,
];

// A flaky link that neither answers nor fails (a boat with one bar) must not
// freeze the app: past this the cached shell is used. The late network answer,
// if it ever comes, still refreshes the cache.
const NETWORK_TIMEOUT_MS = 4000;

// Which cached shell serves this navigation, and which id to put back in it.
function shellFor(url) {
  const path = url.pathname;
  if (path === "/" || path === "/history" || path === "/profile") return { key: path, id: null };
  if (path === "/crossings/new") {
    const vessel = url.searchParams.get("vessel");
    if (vessel && SAFE_ID.test(vessel)) {
      return { key: "/crossings/new?vessel=" + PLACEHOLDER_ID, id: vessel };
    }
    return null;
  }
  const m = CROSSING_PATH.exec(path);
  if (m) return { key: "/crossings/" + PLACEHOLDER_ID, id: m[1] };
  return null;
}

function swapId(text, from, to) {
  return text.split(from).join(to);
}

// The script/style/font files a stored page needs, so they can be cached too.
function discoverAssets(html) {
  const found = new Set();
  const re = /\/_next\/static\/[^"'\s\\)<>]+\.(?:js|css|woff2?)/g;
  let m;
  while ((m = re.exec(html)) !== null) found.add(m[0]);
  return [...found];
}

function isDataRequest(request, url) {
  return (
    request.headers.get("RSC") !== null ||
    request.headers.get("Next-Router-Prefetch") !== null ||
    url.searchParams.has("_rsc")
  );
}

// Only a real, successful, un-redirected page is worth keeping: a redirect to
// /login (signed out) must never become somebody's offline Home.
function cacheablePage(response) {
  return (
    response.type === "basic" &&
    response.ok &&
    !response.redirected &&
    (response.headers.get("content-type") || "").includes("text/html")
  );
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function storeShell(shell, response) {
  const cache = await caches.open(CACHE_NAME);
  if (!shell.id) {
    await cache.put(shell.key, response);
    return;
  }
  // Keep the canonical (placeholder) form, whatever id this page was built for.
  const html = swapId(await response.text(), shell.id, PLACEHOLDER_ID);
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("transfer-encoding");
  await cache.put(shell.key, new Response(html, { status: 200, headers }));
}

async function serveShell(shell) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(shell.key, { ignoreVary: true });
  if (!cached) return null;
  if (!shell.id) return cached;
  const html = swapId(await cached.text(), PLACEHOLDER_ID, shell.id);
  const headers = new Headers(cached.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("transfer-encoding");
  return new Response(html, { status: 200, headers });
}

function offlinePage() {
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      "<title>PaxFlow — offline</title>" +
      '<body style="font-family:system-ui,sans-serif;padding:2rem;max-width:28rem;margin:auto">' +
      "<h1>This screen isn't available offline</h1>" +
      '<p>Go back to <a href="/">the home screen</a> — choosing a BIRD, entering a crossing, ' +
      "and generating the manifest all work without a connection.</p></body>",
    { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

async function handleNavigation(event) {
  const url = new URL(event.request.url);
  const shell = shellFor(url);
  const attempt = fetch(event.request);
  try {
    const response = await withTimeout(attempt, NETWORK_TIMEOUT_MS);
    if (shell && cacheablePage(response)) event.waitUntil(storeShell(shell, response.clone()).catch(() => {}));
    return response;
  } catch {
    // Offline, or too slow: if the network answer shows up later, keep it.
    if (shell) {
      event.waitUntil(
        attempt
          .then((late) => (cacheablePage(late) ? storeShell(shell, late.clone()) : undefined))
          .catch(() => {}),
      );
      const served = await serveShell(shell);
      if (served) return served;
    }
    return offlinePage();
  }
}

async function handleStaticAsset(event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(event.request, { ignoreVary: true });
  if (cached) return cached;
  try {
    const response = await fetch(event.request);
    if (response.ok) event.waitUntil(cache.put(event.request, response.clone()).catch(() => {}));
    return response;
  } catch {
    return Response.error(); // never HTML in place of a script
  }
}

async function handleOther(event) {
  try {
    const response = await fetch(event.request);
    if (response.ok && response.type === "basic") {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)).catch(() => {}));
    }
    return response;
  } catch {
    const cache = await caches.open(CACHE_NAME);
    return (await cache.match(event.request, { ignoreVary: true })) || Response.error();
  }
}

// Pre-caches the shells and everything they load. Runs in the worker so it
// carries the user's session cookie; a signed-out visitor just gets redirected
// pages, which cacheablePage() refuses to keep.
async function warmOffline() {
  const cache = await caches.open(CACHE_NAME);
  for (const key of SHELL_KEYS) {
    try {
      const response = await fetch(key, { credentials: "same-origin" });
      if (!cacheablePage(response)) continue;
      const html = await response.clone().text();
      const shell = shellFor(new URL(key, self.location.origin)) || { key, id: null };
      await storeShell({ key, id: shell.id ? PLACEHOLDER_ID : null }, response);
      for (const asset of discoverAssets(html)) {
        if (await cache.match(asset, { ignoreVary: true })) continue;
        try {
          const res = await fetch(asset);
          if (res.ok) await cache.put(asset, res);
        } catch {
          // best effort
        }
      }
    } catch {
      // Offline right now — the next sign-in/visit tries again.
    }
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  const type = event.data && event.data.type;
  if (type === "WARM_OFFLINE") event.waitUntil(warmOffline());
  if (type === "CLEAR_SHELLS") event.waitUntil(caches.delete(CACHE_NAME));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(event));
    return;
  }
  if (isDataRequest(request, url)) {
    // Next's data requests: never cached, never answered from cache. Offline (or
    // too slow) they fail, and the router then loads the page the plain way.
    event.respondWith(
      withTimeout(fetch(request), NETWORK_TIMEOUT_MS).catch(() => Response.error()),
    );
    return;
  }
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(handleStaticAsset(event));
    return;
  }
  event.respondWith(handleOther(event));
});

// Exposed for unit tests only (Node); a no-op in the browser.
if (typeof module !== "undefined" && module.exports) {
  module.exports = { shellFor, swapId, discoverAssets, isDataRequest, cacheablePage, PLACEHOLDER_ID, SHELL_KEYS };
}
