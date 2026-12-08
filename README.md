# Bindery

PDF tools that run on your own computer. Python (FastAPI, PyMuPDF, pikepdf) backend and a hand-built multi-page website with no build step and no JavaScript framework.

## Run

Double-click `run.bat` (Windows). It creates a virtual environment, installs packages, starts the server and opens http://127.0.0.1:8010. Keep the window open while you use the site.

## Pages

| Address | What it is |
| --- | --- |
| `/index.html` | Home: drop a file to get tool suggestions, contents list, live page-range tester |
| `/tools.html` | All 19 tools with search (`/` to focus) and group filters |
| `/tool.html?id=merge` | Workspace: drag-drop, file tray with reordering, page thumbnails to click or drag, options, progress, preview, "Continue with" chaining |
| `/guide.html` | Page-range syntax, option reference, OCR and Office install steps, privacy, FAQ |

## Optional components

OCR needs Tesseract and `ocrmypdf`; Office to PDF needs LibreOffice; PDF to Word needs `pdf2docx`. A tool whose component is missing shows a notice instead of failing. Install steps are in the guide.

## Adding a tool

Write `(files, opts) -> [(filename, bytes)]` in `backend/main.py` and add an entry to `TOOLS` with its option schema. Use `show={"option": "value"}` on an option to reveal it only when another option has that value. The workspace form, the tool list and the contents page are generated from that schema; only the icon in `frontend/assets/app.js` (`ICONS`) is added by hand.

## Layout

```
backend/main.py            tools, API, static file serving
frontend/*.html            the pages
frontend/assets/style.css  design system
frontend/assets/app.js     shared header/footer, icons, page-range parser, page transition
frontend/assets/tool.js    workspace
```

Before exposing this beyond your own computer, add login and HTTPS, upload limits at the proxy, and rate limiting.
