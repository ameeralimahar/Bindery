/* PagiTools service worker — makes repeat visits instant and lets the tools
   work offline.

   v2 note on why the precache list looks different from v1's:

   Astro fingerprints the CSS and JS it bundles (/_a/style.D4f2a1.css), so a
   hard-coded shell list can no longer name them — the hashes change on every
   content change. Instead this worker precaches only paths that are stable
   by construction (the HTML pages, the fonts) and lets the fingerprinted
   assets populate the cache on first use. That is safe precisely because
   they are fingerprinted: a given URL's contents can never change, so they
   are served cache-first forever.

   The 4.7 MB WebAssembly engine is NOT precached: most visitors never run a
   PDF tool. Once a PDF tool does fetch it, the response is stored and later
   visits are served from cache.

   Bump VERSION whenever the engine files in /assets change, or returning
   visitors will keep running the cached copy. */

const VERSION = 'pagitools-v1.3';

/* Stable paths worth having before they are needed. Kept deliberately small:
   the WebAssembly engine is cached on first use, not at install. */
const SHELL = [
  '/',
  '/index.html',
  '/tool.html',
  '/tools.html',
  '/image-tools.html',
  '/assets/engine.js',
  '/assets/app.js',
  '/assets/tool.js',
  '/assets/tools.json',
  '/assets/favicon.svg',
  '/assets/favicon-32.png',
  '/assets/apple-touch-icon.png',
  '/favicon.ico',
  '/assets/fonts/anybody-latin-wdth.woff2',
  '/assets/fonts/hanken-latin-wght.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(VERSION)
      .then((c) =>
        Promise.all(
          // One failure must not abort the whole install.
          SHELL.map((u) =>
            c.add(new Request(u, { cache: 'reload' })).catch(() => {})
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);

  if (
    req.method !== 'GET' ||
    url.origin !== location.origin ||
    url.pathname.includes('/api/')
  ) {
    return;
  }

  // Edition detection must always hit the network so a desktop server can
  // override the static browser file.
  if (url.pathname.endsWith('/edition.json')) {
    e.respondWith(fetch(req).catch(() => caches.match(req)));
    return;
  }

  // Immutable by construction: fingerprinted bundles, the WebAssembly engine
  // and the fonts. Once cached, never re-fetched within this VERSION.
  const immutable =
    url.pathname.startsWith('/_a/') ||
    url.pathname.includes('/vendor/') ||
    url.pathname.startsWith('/assets/fonts/');

  e.respondWith(
    (async () => {
      const cache = await caches.open(VERSION);
      const hit = await cache.match(req, {
        ignoreSearch: req.mode === 'navigate',
      });

      if (hit && immutable) return hit;

      const net = fetch(req).then(async (res) => {
        // Don't cache a redirected navigation: replaying it later confuses
        // the browser's navigation handling.
        if (res.ok && !(res.redirected && req.mode === 'navigate')) {
          // Await the write. A large WASM body is otherwise dropped when the
          // worker is frozen after respondWith resolves.
          try {
            await cache.put(req, res.clone());
          } catch {
            /* quota or opaque failures must not break the response */
          }
        }
        return res;
      });

      // Everything else: serve from cache immediately, refresh in background.
      if (hit) {
        e.waitUntil(net.catch(() => {}));
        return hit;
      }

      try {
        return await net;
      } catch {
        // Offline and never seen before: fall back to the home page for
        // navigations so the tools remain reachable.
        if (req.mode === 'navigate') {
          return (await cache.match('/index.html')) || Response.error();
        }
        return Response.error();
      }
    })()
  );
});
