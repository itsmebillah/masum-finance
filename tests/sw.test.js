// Tests for app/sw.js. Run: node --test tests/sw.test.js
// The worker is loaded in a vm with mocked Cache Storage / fetch, so
// no browser or network is needed.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SW_SOURCE = fs.readFileSync(path.join(__dirname, "..", "app", "sw.js"), "utf8");
const ORIGIN = "https://itsmebillah.github.io";
const APP = ORIGIN + "/masum-finance/";

function makeResponse(body, init) {
  return new Response(body, init || { status: 200 });
}

// Minimal Cache Storage mock keyed by absolute URL (query included,
// unless ignoreSearch is passed, matching the real API).
function makeCaches(seed) {
  const stores = new Map(); // cache name -> Map(url -> response)
  for (const [name, entries] of Object.entries(seed || {})) {
    stores.set(name, new Map(Object.entries(entries)));
  }
  function keyOf(request) {
    const raw = typeof request === "string" ? request : request.url;
    return new URL(raw, APP).href;
  }
  function matchIn(store, request, options) {
    const key = keyOf(request);
    if (store.has(key)) return store.get(key);
    if (options && options.ignoreSearch) {
      const wanted = new URL(key);
      wanted.search = "";
      for (const [k, v] of store) {
        const u = new URL(k);
        u.search = "";
        if (u.href === wanted.href) return v;
      }
    }
    return undefined;
  }
  return {
    _stores: stores,
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async add(entry) {
          const res = await this._fetch(entry);
          if (!res || !res.ok) throw new Error("add failed: " + entry);
          store.set(keyOf(entry), res);
        },
        async addAll(entries) {
          for (const entry of entries) await this.add(entry);
        },
        async put(request, response) {
          if (response.status === 206) throw new TypeError("206 cannot be cached");
          store.set(keyOf(request), response);
        },
        async match(request, options) { return matchIn(store, request, options); },
        _fetch: null,
      };
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(request, options) {
      for (const store of stores.values()) {
        const hit = matchIn(store, request, options);
        if (hit) return hit;
      }
      return undefined;
    },
  };
}

function loadWorker({ caches, fetchImpl }) {
  const listeners = {};
  const self = {
    location: new URL(APP + "sw.js"),
    addEventListener(type, fn) { listeners[type] = fn; },
    skipWaiting() { self.skippedWaiting = true; },
    clients: { claim() { self.claimed = true; } },
  };
  // cache.add() fetches through the same mock as the worker.
  const origOpen = caches.open.bind(caches);
  caches.open = async (name) => {
    const cache = await origOpen(name);
    cache._fetch = (entry) => fetchImpl({ url: new URL(entry, APP).href, method: "GET" });
    return cache;
  };
  const sandbox = { self, caches, fetch: fetchImpl, URL, Response, Promise, console };
  vm.createContext(sandbox);
  vm.runInContext(SW_SOURCE, sandbox);
  return { listeners, self };
}

function makeEvent(request) {
  const waits = [];
  return {
    request,
    waits,
    waitUntil(p) { waits.push(Promise.resolve(p)); },
    respondWith(p) { this.response = Promise.resolve(p); },
    async settle() { await Promise.all(this.waits); },
  };
}

const offline = async () => { throw new TypeError("offline"); };

test("activate deletes only old masum-finance caches, not other apps on the origin", async () => {
  const caches = makeCaches({
    "masum-finance-v4": {},
    "masum-finance-v5": {},
    "portfolio-cache-v1": {},
    "blog-offline": {},
  });
  const { listeners } = loadWorker({ caches, fetchImpl: offline });
  const e = makeEvent();
  listeners.activate(e);
  await e.settle();
  assert.deepStrictEqual((await caches.keys()).sort(), ["blog-offline", "masum-finance-v5", "portfolio-cache-v1"]);
});

test("offline navigation with a query string falls back to the cached shell", async () => {
  const shell = makeResponse("<html>shell</html>");
  const caches = makeCaches({ "masum-finance-v5": { [APP + "index.html"]: shell } });
  const { listeners } = loadWorker({ caches, fetchImpl: offline });
  const e = makeEvent({ url: APP + "index.html?utm=test", method: "GET", mode: "navigate" });
  listeners.fetch(e);
  const res = await e.response;
  assert.strictEqual(await res.text(), "<html>shell</html>");
});

test("offline deep-link navigation falls back to the shell page", async () => {
  const shell = makeResponse("<html>shell</html>");
  const caches = makeCaches({ "masum-finance-v5": { [APP + "index.html"]: shell } });
  const { listeners } = loadWorker({ caches, fetchImpl: offline });
  const e = makeEvent({ url: APP + "some/deep/link", method: "GET", mode: "navigate" });
  listeners.fetch(e);
  const res = await e.response;
  assert.strictEqual(await res.text(), "<html>shell</html>");
});

test("offline navigation with nothing cached returns 504, not undefined", async () => {
  const caches = makeCaches({});
  const { listeners } = loadWorker({ caches, fetchImpl: offline });
  const e = makeEvent({ url: APP, method: "GET", mode: "navigate" });
  listeners.fetch(e);
  const res = await e.response;
  assert.strictEqual(res.status, 504);
});

test("config.js is network-first so a config change applies on first open", async () => {
  const stale = makeResponse("old-config");
  const caches = makeCaches({ "masum-finance-v5": { [APP + "config.js"]: stale } });
  const { listeners } = loadWorker({
    caches,
    fetchImpl: async () => makeResponse("new-config"),
  });
  const e = makeEvent({ url: APP + "config.js", method: "GET", mode: "no-cors" });
  listeners.fetch(e);
  const res = await e.response;
  assert.strictEqual(await res.text(), "new-config");
});

test("config.js falls back to cache when offline", async () => {
  const cached = makeResponse("cached-config");
  const caches = makeCaches({ "masum-finance-v5": { [APP + "config.js"]: cached } });
  const { listeners } = loadWorker({ caches, fetchImpl: offline });
  const e = makeEvent({ url: APP + "config.js", method: "GET", mode: "no-cors" });
  listeners.fetch(e);
  const res = await e.response;
  assert.strictEqual(await res.text(), "cached-config");
});

test("install succeeds when an icon is missing, as long as the shell caches", async () => {
  const caches = makeCaches({});
  const { listeners, self } = loadWorker({
    caches,
    fetchImpl: async (req) => (req.url.endsWith("icon-512.png")
      ? makeResponse("not found", { status: 404 })
      : makeResponse("ok")),
  });
  const e = makeEvent();
  listeners.install(e);
  await e.settle();
  assert.strictEqual(self.skippedWaiting, true);
  const store = caches._stores.get("masum-finance-v5");
  assert.ok(store.has(APP + "index.html"));
  assert.ok(!store.has(APP + "icon-512.png"));
});

test("install fails when the shell page itself cannot be cached", async () => {
  const caches = makeCaches({});
  const { listeners, self } = loadWorker({
    caches,
    fetchImpl: async (req) => (req.url.endsWith("index.html")
      ? makeResponse("not found", { status: 404 })
      : makeResponse("ok")),
  });
  const e = makeEvent();
  listeners.install(e);
  await assert.rejects(e.settle());
  assert.notStrictEqual(self.skippedWaiting, true);
});

test("206 and no-store responses are not stored, and do not break the response", async () => {
  for (const res of [
    makeResponse("partial", { status: 206 }),
    makeResponse("secret-ish", { status: 200, headers: { "cache-control": "no-store" } }),
  ]) {
    const caches = makeCaches({ "masum-finance-v5": {} });
    const { listeners } = loadWorker({ caches, fetchImpl: async () => res.clone() });
    const e = makeEvent({ url: APP + "index.html", method: "GET", mode: "navigate" });
    listeners.fetch(e);
    const got = await e.response;
    assert.strictEqual(got.status, res.status);
    await e.settle();
    assert.strictEqual(caches._stores.get("masum-finance-v5").size, 0);
  }
});

test("cross-origin and non-GET requests are left to the network", async () => {
  const caches = makeCaches({});
  const { listeners } = loadWorker({ caches, fetchImpl: offline });
  for (const request of [
    { url: "https://example.supabase.co/rest/v1/expenses", method: "GET", mode: "cors" },
    { url: APP + "index.html", method: "POST", mode: "navigate" },
  ]) {
    const e = makeEvent(request);
    listeners.fetch(e);
    assert.strictEqual(e.response, undefined);
  }
});

test("uncached static asset offline returns 504, not undefined", async () => {
  const caches = makeCaches({});
  const { listeners } = loadWorker({ caches, fetchImpl: offline });
  const e = makeEvent({ url: APP + "manifest.json", method: "GET", mode: "no-cors" });
  listeners.fetch(e);
  const res = await e.response;
  assert.strictEqual(res.status, 504);
});
