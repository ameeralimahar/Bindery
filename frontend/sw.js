/* PagiTools service worker: makes repeat visits instant and lets the tools work offline.
   - the PDF engine (vendor/) is cached on first use and never re-downloaded
   - pages and scripts are served from cache immediately and refreshed in the background */
const VERSION = "pagitools-v1.1";
const SHELL = ["index.html", "tools.html", "tool.html", "guide.html", "assets/style.css", "assets/app.js", "assets/engine.js", "assets/tool.js", "assets/tools.js",
  "assets/home.js", "assets/browser-engine.js", "assets/pdf-worker.js", "assets/pdf-core.js", "assets/tools.json", "assets/favicon.svg"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(SHELL.map(u => c.add(new Request(u, { cache: "reload" })).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.includes("/api/")) return;
  const heavy = url.pathname.includes("/vendor/");
  e.respondWith((async () => {
    const cache = await caches.open(VERSION), hit = await cache.match(req, { ignoreSearch: req.mode === "navigate" });
    if (hit && heavy) return hit;                                   // the engine never changes between versions
    const net = fetch(req).then(res => {
      if (res.ok && !(res.redirected && req.mode === "navigate")) cache.put(req, res.clone());
      return res;
    });
    if (hit) { net.catch(() => {}); return hit; }                   // stale-while-revalidate
    try { return await net; } catch { return (await cache.match("index.html")) || Response.error(); }
  })());
});
