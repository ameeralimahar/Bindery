# PagiTools

PDF and image tools with every setting exposed. One website, two editions:

- **Browser edition** — every browser tool runs inside the visitor's browser. PDF work uses WebAssembly ([MuPDF](https://mupdf.com)); image tools use the browser's own codecs. Nothing is uploaded, nothing sleeps, and it hosts free on any static host.
- **Desktop edition** — the same site served by a small Python app on your own computer (`run.bat`). Adds PDF to Word and Office to PDF, which need software a browser cannot run.

The site detects its edition at load from `edition.json`: the static site reports the browser edition, and the desktop server overrides that file so the extra tools unlock. No `/api/health` probe is required on static hosting.

## Publish the website free (no card, no server)

The published site is the Astro build in `site/`. Build it first:

```
cd site
npm ci
npm run build
```

**GitHub Pages** — push to GitHub, then *Settings > Pages > Source: GitHub Actions*. The workflow in `.github/workflows/pages.yml` waits for the test workflow, builds `site/`, and publishes `site/dist`.

**Hugging Face static Space** — double-click `deploy_space.bat`. It builds `site/` and uploads `site/dist`.

**Cloudflare Pages / Netlify** — connect the repo, build command `cd site && npm ci && npm run build`, publish directory `site/dist`. Optional build variables: `PUBLIC_PLUS_ENABLED=true` to sell Plus, and `PUBLIC_SUPPORT_EMAIL` to override `support@pagitools.com`. Leave `PUBLIC_PLUS_ENABLED` unset to keep the current free site. See `docs/plus.md`.

Canonical links and the sitemap use `https://pagitools.com`. All in-app paths stay relative, so the site also works at a domain root or in a sub-folder.

## What makes repeat visits fast

- The PDF engine ships gzip-compressed (4.7 MB instead of 10.4 MB) and is decompressed in the browser; if that fails it falls back to the plain file.
- The engine is downloaded only when a PDF tool needs it. Image-only tools never fetch it.
- A service worker (`site/public/sw.js`) caches pages and, after the first PDF job, the engine, so later visits are instant and the tools work offline. The site is installable as an app.

## Search and AI-search visibility (SEO)

The Astro build emits a landing page per browser tool, guides, About, Privacy, `sitemap.xml`, `robots.txt`, `llms.txt` and `llms-full.txt`, plus canonical links, share previews and structured data (JSON-LD). The homepage canonical is `https://pagitools.com/`. Sitemap `<lastmod>` values come from the git last-commit date of each page's source files, and are omitted when that history is unavailable. The workspace at `/tool.html` is `noindex` and is omitted from the sitemap. `npm run test:pages` in `site/` audits the built pages in a real browser.

## Desktop edition (Windows)

Double-click `run.bat`. It creates a virtual environment, installs packages, starts the server and opens http://127.0.0.1:8010. If `site/dist` is missing, the server falls back to the legacy `frontend/` files and prints the build command. OCR needs Tesseract and Office to PDF needs LibreOffice; see the reference guide.

Docker (full image with Tesseract and LibreOffice): `docker build -t bindery . && docker run -p 7860:7860 bindery`. The image builds the Astro site and serves `site/dist`.

## Public API on a small VM

The static site at `https://pagitools.com` keeps the 28 browser tools on-device. PDF to Word and Office to PDF call `https://api.pagitools.com` when `site/public/edition.json` sets `apiBase`.

On a 1 OCPU / 1 GB Oracle Cloud VM:

```
docker compose up -d --build
```

`docker-compose.yml` binds the API to `127.0.0.1:8000` only. Put Caddy in front with the sample in `deploy/Caddyfile` so `api.pagitools.com` and `api.bindery.work.gd` terminate TLS and proxy to that port. The same Caddyfile permanently redirects `bindery.work.gd` and `www.bindery.work.gd` to the same path on `https://pagitools.com`. Those DNS names must point at the VM for the redirect to work. CORS allows `https://pagitools.com`, `https://www.pagitools.com`, `https://bindery.work.gd` and `https://www.bindery.work.gd`. The compose file sets upload, concurrency and rate-limit caps sized for that VM.

PagiTools Plus is optional and off by default. Setup for Polar products, license keys, every config value, and how to turn the paid tier on is in [`docs/plus.md`](docs/plus.md). The support address is `support@pagitools.com` unless `PUBLIC_SUPPORT_EMAIL` is set at build time.

The API can keep anonymous daily usage counts (tool name and count only) in a SQLite file on the `bindery-data` volume, and rotating error logs under `/data/logs`. Counts are not published. On the server:

```
docker compose exec api python -m backend.usage_stats
```

## Tests

```
node tests/run.mjs
python tests/test_backend.py
python tests/test_plus.py
python tools/check_seo.py
cd site && npm ci && npm run build && npm run test:pages && npm run test:images
```

`tests/run.mjs` builds its own PDFs with MuPDF (no Python, no network) and covers every browser PDF tool. `npm run test:pages` loads every built page, checks SEO, and runs Playwright coverage for the homepage picker, mobile workspace, footer and merge/compress flows. `npm run test:images` drives the image engine in Chromium. GitHub Actions runs all of these on every push and pull request (`.github/workflows/test.yml`). Pages deployment is gated on that workflow.

## Project layout

```
site/                      Astro v2 site (this is what gets published)
  src/                     pages, layout, components
  public/                  static assets copied into the build
  public/assets/           PDF/image engines, tools.json, vendor builds
  public/sw.js             service worker
  dist/                    production build (`npm run build`)
  scripts/check-all.mjs    Playwright page, SEO and UX checks
  scripts/test-image-tools.mjs
frontend/                  legacy v1 static site, kept as a desktop fallback
backend/main.py            Python app for the desktop edition
tools/export_tools.py      writes tools.json from backend/main.py
tests/run.mjs              PDF engine test suite
```

## Adding or changing a tool

1. Desktop: write `(files, opts) -> [(filename, bytes)]` in `backend/main.py` and add a `TOOLS` entry with its option schema.
2. Browser: add the same tool to `site/public/assets/pdf-core.js` (or the image worker) and keep `frontend/assets/pdf-core.js` in step if the fallback site still ships it.
3. Add an icon to `ICONS` in `site/public/assets/app.js` and `site/src/components/Icon.astro`, and landing-page copy in `site/src/data`.
4. Re-export the catalogue, rebuild, then test:

```
python tools/export_tools.py
cd site && npm run build
node tests/run.mjs
```

## Licence note

The browser edition bundles MuPDF, licensed AGPL-3.0 (the desktop edition uses PyMuPDF, also AGPL). Publishing PagiTools' source in a public repository with an AGPL-3.0 `LICENSE` file keeps you compliant. Keeping the code closed needs a commercial licence from Artifex. This is a pointer, not legal advice.
