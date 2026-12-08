# Bindery

PDF tools with every setting exposed. One website, two editions:

- **Browser edition** - every tool runs inside the visitor's browser with WebAssembly ([MuPDF](https://mupdf.com)). Nothing is uploaded, nothing sleeps, and it hosts free on any static host. 21 tools: merge, split, organize pages, remove blank pages, booklet order, rotate, crop, compress, repair, OCR, watermark, page numbers, metadata, protect, unlock, redact, PDF to images, extract images, images to PDF, PDF to text, compare.
- **Desktop edition** - the same site served by a small Python app on your own computer (`run.bat`). Adds PDF to Word and Office to PDF, which need software a browser cannot run.

The site detects its edition at load: if `api/health` answers it uses the Python server, otherwise WebAssembly.

## Publish the website free (no card, no server)

**GitHub Pages** - push to GitHub, then *Settings > Pages > Source: GitHub Actions*. The workflow in `.github/workflows/pages.yml` publishes `frontend/` and stamps your real address into the canonical links and sitemap.

**Hugging Face static Space** - double-click `deploy_space.bat`.

**Cloudflare Pages / Netlify** - connect the repo, no build command, publish directory `frontend`. Run `python tools/build_pages.py https://your-domain/` first so the sitemap uses your address.

All paths are relative, so the site works at a domain root or in a sub-folder.

## What makes repeat visits fast

- The engine ships gzip-compressed (4.7 MB instead of 10.4 MB) and is decompressed in the browser; if that fails it falls back to the plain file.
- A service worker (`frontend/sw.js`) caches the engine and pages, so later visits are instant and the tools work offline. The site is installable as an app.
- The engine starts loading in the background as soon as the workspace opens.

## Desktop edition (Windows)

Double-click `run.bat`. It creates a virtual environment, installs packages, starts the server and opens http://127.0.0.1:8010. OCR needs Tesseract and Office to PDF needs LibreOffice; see `frontend/guide.html`.

Docker (full image with Tesseract and LibreOffice): `docker build -t bindery . && docker run -p 7860:7860 bindery`. Add login and rate limiting before exposing it publicly.

## Tests

```
node tests/run.mjs
```

24 tests build their own PDFs with MuPDF (no Python, no network) and cover every browser tool, error messages, encryption permissions, true redaction, image orientation after compression, and that `tools.json`, the engine and the icons stay in sync. GitHub Actions runs them on every push (`.github/workflows/test.yml`). OCR is verified manually because it downloads language data.

## Project layout

```
frontend/                  the whole website (this folder is what gets published)
  index.html tools.html tool.html guide.html 404.html
  *-pdf.html               one landing page per tool, generated (tools/build_pages.py)
  sw.js manifest.webmanifest sitemap.xml robots.txt
  assets/style.css app.js tool.js engine.js ...
  assets/pdf-core.js       every PDF tool on MuPDF (runs in a worker and in Node)
  assets/pdf-worker.js     Web Worker, starts the engine
  assets/browser-engine.js main-thread glue: worker, OCR, ZIP, cancel
  assets/tools.json        tool and option definitions
  assets/vendor/mupdf/     MuPDF WebAssembly build
backend/main.py            Python app for the desktop edition
tools/build_pages.py       landing pages, sitemap, robots, shared <head> tags
tests/run.mjs              test suite
```

## Adding or changing a tool

1. Desktop: write `(files, opts) -> [(filename, bytes)]` in `backend/main.py` and add a `TOOLS` entry with its option schema.
2. Browser: add the same tool to `assets/pdf-core.js` and to the `TOOLS` map at the bottom of it.
3. Add an icon to `ICONS` in `assets/app.js` and landing-page copy to `COPY` in `tools/build_pages.py`.
4. Regenerate the definitions and pages, then test:

```
python -c "import json,sys; sys.path.insert(0,'.'); from backend.main import TOOLS; json.dump({k:{a:b for a,b in v.items() if a!='fn'}|{'id':k} for k,v in TOOLS.items()}, open('frontend/assets/tools.json','w'), indent=1)"
python tools/build_pages.py
node tests/run.mjs
```

## Licence note

The browser edition bundles MuPDF, licensed AGPL-3.0 (the desktop edition uses PyMuPDF, also AGPL). Publishing Bindery's source in a public repository with an AGPL-3.0 `LICENSE` file keeps you compliant. Keeping the code closed needs a commercial licence from Artifex. This is a pointer, not legal advice.
