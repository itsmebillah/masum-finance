// Personal Finance App - service worker (PWA)
// Cache-first for static shell assets so the app opens fast offline;
// navigation and config.js are network-first so a deploy or a config
// change shows on the first open, not the second. Data always comes
// live from Supabase (cross-origin requests are never handled here).
//
// Cache Storage is per-ORIGIN, and itsmebillah.github.io also serves
// other apps (portfolio, blog, other projects). This worker must only
// ever delete its own "masum-finance-*" caches: the old activate
// handler deleted every cache that was not its own, wiping the other
// apps' offline caches whenever this worker updated.
const CACHE_PREFIX = "masum-finance-";
const CACHE = CACHE_PREFIX + "v5";
const SHELL = ["./", "./index.html", "./config.js", "./manifest.json", "./icon-192.png", "./icon-512.png"];
const SHELL_PAGE = "./index.html";

function isCacheable(res) {
  if (!res || res.status !== 200) return false;
  const cc = (res.headers && res.headers.get && res.headers.get("cache-control")) || "";
  return !/\bno-store\b/i.test(cc);
}

// Store a copy without ever rejecting: cache.put throws for some
// responses (e.g. 206 partial content), and a failed cache write must
// not break the response the page is waiting for.
function storeInCache(event, request, response) {
  if (!isCacheable(response)) return;
  const copy = response.clone();
  const write = caches.open(CACHE).then((c) => c.put(request, copy)).catch(() => {});
  if (event && event.waitUntil) event.waitUntil(write);
}

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((cache) =>
      // Cache entries one by one: cache.addAll() is atomic, so one
      // missing icon used to block the whole install (no offline
      // shell, no update). Only the shell page itself is essential;
      // if that fails, install fails and the previous worker stays.
      Promise.allSettled(SHELL.map((entry) => cache.add(entry))).then((results) => {
        const shellIndex = SHELL.indexOf(SHELL_PAGE);
        if (results[shellIndex].status === "rejected") throw results[shellIndex].reason;
      })
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // Only handle same-origin GET requests; Supabase/API calls go to network.
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;

  const isNav = e.request.mode === "navigate" || url.pathname.endsWith("/index.html") || url.pathname.endsWith("/");
  const isConfig = url.pathname.endsWith("/config.js");

  if (isNav || isConfig) {
    // Network-first for HTML and config so updates appear on first
    // open; fall back to cache offline. ignoreSearch so a navigation
    // to index.html?utm=... still finds the cached shell, and a
    // navigation falls back to the shell page itself (deep links).
    // Never resolve to undefined: that shows a browser network error
    // even though the shell is cached.
    e.respondWith(
      fetch(e.request).then((res) => {
        storeInCache(e, e.request, res);
        return res;
      }).catch(async () => {
        const hit = await caches.match(e.request, { ignoreSearch: true });
        if (hit) return hit;
        if (isNav) {
          const shell = await caches.match(SHELL_PAGE, { ignoreSearch: true });
          if (shell) return shell;
        }
        return new Response("Offline and not cached.", { status: 504, statusText: "Gateway Timeout" });
      })
    );
    return;
  }

  // Static assets: stale-while-revalidate.
  e.respondWith(
    caches.match(e.request).then((hit) => {
      const net = fetch(e.request).then((res) => {
        storeInCache(e, e.request, res);
        return res;
      }).catch(() => hit || new Response("Offline and not cached.", { status: 504, statusText: "Gateway Timeout" }));
      return hit || net;
    })
  );
});
