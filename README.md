# Bindery

PDF tools with every setting exposed. Two editions share one website:

- **Browser edition** - every tool runs inside the visitor's browser with WebAssembly ([MuPDF](https://mupdf.com)). Nothing is uploaded, nothing sleeps, and it hosts free on any static host. 17 tools: merge, split, organize, rotate, crop, compress, OCR, watermark, page numbers, metadata, protect, unlock, redact, PDF to images, images to PDF, PDF to text, compare.
- **Desktop edition** - the same site served by a small Python app on your own computer (`run.bat`). Adds PDF to Word and Office to PDF, which need software a browser cannot run.

The site detects which edition it is running in: if `api/health` answers, it uses the Python server; otherwise it uses WebAssembly.

## Publish the website free (no card, no server)

### Option A: GitHub Pages
1. Push this repo to GitHub.
2. Repo **Settings > Pages > Build and deployment > Source: GitHub Actions**.
3. Push again (or run the "Deploy site to GitHub Pages" workflow). The site appears at `https://YOUR_USERNAME.github.io/Bindery/`.

### Option B: Hugging Face static Space
Double-click `deploy_space.bat`. It logs in with a token, creates a static Space and uploads `frontend/`.

### Option C: Cloudflare Pages or Netlify
Connect the repo, leave the build command empty, set the publish directory to `frontend`.

All paths in the site are relative, so it works at the root of a domain or in a sub-folder.

## Run the desktop edition (Windows)

Double-click `run.bat`. It creates a virtual environment, installs packages, starts the server and opens http://127.0.0.1:8010. Keep the window open while you use it. OCR needs Tesseract and LibreOffice is needed for Office to PDF; see `frontend/guide.html`.

## Docker (desktop edition on a server)

```
docker build -t bindery .
docker run -p 7860:7860 bindery
```

Include Tesseract and LibreOffice. Add login and rate limiting before exposing it publicly.

## Project layout

```
frontend/                  the whole website (this folder is what gets published)
  index.html tools.html tool.html guide.html 404.html
  assets/style.css         design system
  assets/app.js            header/footer, icons, page-range parser, page transition
  assets/tool.js           workspace
  assets/engine.js         picks server or browser back end
  assets/browser-engine.js main-thread glue for the browser edition (worker, OCR, ZIP)
  assets/pdf-worker.js     Web Worker
  assets/pdf-core.js       all PDF tools on MuPDF (runs in a worker and in Node)
  assets/tools.json        tool and option definitions for the static site
  assets/vendor/mupdf/     MuPDF WebAssembly build
backend/main.py            Python app for the desktop edition
```

`tools.json` is generated from `TOOLS` in `backend/main.py`. After changing a tool's options there, regenerate it:

```
python -c "import json,sys; sys.path.insert(0,'.'); from backend.main import TOOLS; json.dump({k:{a:b for a,b in v.items() if a!='fn'}|{'id':k} for k,v in TOOLS.items()}, open('frontend/assets/tools.json','w'), indent=1)"
```

## Licence note

The browser edition bundles MuPDF, which is licensed AGPL-3.0 (the desktop edition uses PyMuPDF, also AGPL). Publishing Bindery's source in a public repository and adding an AGPL-3.0 `LICENSE` file keeps you compliant. If you want to keep the code closed, you need a commercial licence from Artifex. This is a pointer, not legal advice.
