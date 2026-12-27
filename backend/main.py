"""PDF Toolkit - FastAPI backend.

Every tool is declared once in TOOLS (metadata + option schema) and implemented
as a function (files, opts) -> list[(filename, bytes)]. The React frontend builds
its forms from GET /api/tools, so adding a tool only requires editing this file.
"""
import asyncio
import difflib
import html
import io
import ipaddress
import logging
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import zipfile
from collections import defaultdict, deque
from logging.handlers import RotatingFileHandler
from pathlib import Path

import fitz  # PyMuPDF
import pikepdf
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel, Field

from backend.usage import record as record_usage
from backend import plus
from backend.jobqueue import JobConflict, PriorityQueue, QueueFull

log = logging.getLogger("bindery")
if not log.handlers:
    logging.basicConfig(level=logging.INFO)

# Optional rotating file logs. Document contents are never written; handlers
# already log tool names, timeouts and exception types only.
_LOG_DIR = (os.environ.get("LOG_DIR") or "").strip()
if _LOG_DIR:
    Path(_LOG_DIR).mkdir(parents=True, exist_ok=True)
    _file_handler = RotatingFileHandler(
        Path(_LOG_DIR) / "pagitools.log",
        maxBytes=512 * 1024,
        backupCount=4,
        encoding="utf-8",
    )
    _file_handler.setFormatter(
        logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s")
    )
    log.addHandler(_file_handler)
    log.setLevel(logging.INFO)

# Per-file default stays backward compatible with the desktop edition (100 MB).
# Public docker-compose deployments override this to 25.
MAX_UPLOAD_MB = int(os.environ.get("MAX_UPLOAD_MB", "100"))
MAX_BYTES = MAX_UPLOAD_MB * 1024 * 1024
MAX_TOTAL_UPLOAD_MB = int(os.environ.get("MAX_TOTAL_UPLOAD_MB", "50"))
MAX_TOTAL_BYTES = MAX_TOTAL_UPLOAD_MB * 1024 * 1024
MAX_FILES_PER_REQUEST = int(os.environ.get("MAX_FILES_PER_REQUEST", "20"))
MAX_CONCURRENT_JOBS = max(1, int(os.environ.get("MAX_CONCURRENT_JOBS", "3")))
RATE_LIMIT_PER_MIN = int(os.environ.get("RATE_LIMIT_PER_MIN", "20"))
USAGE_RATE_LIMIT_PER_MIN = int(os.environ.get("USAGE_RATE_LIMIT_PER_MIN", "60"))
LIBREOFFICE_TIMEOUT = int(os.environ.get("LIBREOFFICE_TIMEOUT", "120"))
OCR_TIMEOUT = int(os.environ.get("OCR_TIMEOUT", "300"))
PDF2DOCX_TIMEOUT = int(os.environ.get("PDF2DOCX_TIMEOUT", "120"))
UPLOAD_CHUNK = 64 * 1024
HEAVY_TOOLS = {"ocr", "pdf_to_word", "office_to_pdf"}

_DEFAULT_ORIGINS = (
    "https://pagitools.com,https://www.pagitools.com,"
    "https://bindery.work.gd,https://www.bindery.work.gd,"
    "http://localhost:4321,http://127.0.0.1:4321,"
    "http://localhost:8010,http://127.0.0.1:8010,"
    "http://localhost:8000,http://127.0.0.1:8000,"
    "http://localhost:7860,http://127.0.0.1:7860"
)
ALLOWED_ORIGINS = [
    o.strip()
    for o in os.environ.get("ALLOWED_ORIGINS", _DEFAULT_ORIGINS).split(",")
    if o.strip()
]

JOBS = asyncio.Semaphore(MAX_CONCURRENT_JOBS)
HEAVY = asyncio.Semaphore(1)
PLUS_QUEUE = PriorityQueue(plus.queue_max())
app = FastAPI(title="PDF Toolkit")


# ----------------------------------------------------------------- helpers
def parse_pages(spec: str, total: int) -> list[int]:
    """'1-3,5,8-,last' -> zero-based page indexes. Empty spec = all pages."""
    spec = (spec or "").strip().lower()
    if not spec or spec == "all":
        return list(range(total))
    out: list[int] = []
    for part in spec.replace(" ", "").split(","):
        if not part:
            continue
        part = part.replace("last", str(total))
        if "-" in part:
            a, b = part.split("-", 1)
            a = int(a) if a else 1
            b = int(b) if b else total
            step = 1 if a <= b else -1
            out.extend(range(a - 1, b - 1 + step, step))
        else:
            out.append(int(part) - 1)
    bad = [p for p in out if p < 0 or p >= total]
    if bad:
        raise ValueError(f"Page out of range (document has {total} pages)")
    return out


def hex_rgb(h: str):
    h = (h or "#000000").lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))


def open_pdf(data: bytes, password: str = "") -> fitz.Document:
    doc = fitz.open(stream=data, filetype="pdf")
    if doc.needs_pass and not doc.authenticate(password or ""):
        raise ValueError("PDF is password protected - wrong or missing password")
    return doc


def to_bytes(doc: fitz.Document, **kw) -> bytes:
    return doc.tobytes(garbage=3, deflate=True, **kw)


def stem(name: str) -> str:
    return Path(sanitize_filename(name)).stem


_UNSAFE_FILENAME = re.compile(r'[\x00-\x1f\x7f"\\/:*?<>|\r\n]+')


def sanitize_filename(name: str, fallback: str = "download") -> str:
    """Make a download name safe for Content-Disposition and zip entries."""
    name = os.path.basename(str(name or "")).replace("\x00", "")
    name = _UNSAFE_FILENAME.sub("_", name).strip(" .")
    if not name or name in {".", ".."}:
        return fallback
    return name[:180]


def clamp_int(value, lo, hi, default):
    try:
        n = int(float(value))
    except (TypeError, ValueError):
        n = default
    return max(lo, min(hi, n))


def clamp_float(value, lo, hi, default):
    try:
        n = float(value)
    except (TypeError, ValueError):
        n = default
    if n != n:  # NaN
        n = default
    return max(lo, min(hi, n))


# Numeric option bounds. Anything not listed is left alone unless it is a
# generic number field, which is clamped to a conservative range.
_OPT_BOUNDS = {
    "dpi": (36, 400, 150),
    "quality": (1, 100, 80),
    "n": (1, 500, 5),
    "max_mb": (0.1, 50, 5),
    "top": (0, 2000, 0),
    "right": (0, 2000, 0),
    "bottom": (0, 2000, 0),
    "left": (0, 2000, 0),
    "size": (4, 200, 12),
    "angle": (-360, 360, 45),
    "opacity": (0, 1, 0.25),
    "start": (0, 100000, 1),
    "margin": (0, 200, 0),
    "min_size": (1, 4000, 50),
    "max_px": (0, 10000, 0),
    "percent": (1, 400, 50),
    "width": (0, 10000, 0),
    "height": (0, 10000, 0),
    "x": (0, 10000, 0),
    "y": (0, 10000, 0),
    "custom_angle": (-360, 360, 0),
    "target_kb": (1, 50000, 500),
}


def clamp_options(tool: dict, opts: dict) -> dict:
    """Clamp numeric tool options to safe bounds before any work starts."""
    if not isinstance(opts, dict):
        raise ValueError("Bad options")
    out = dict(opts)
    schema = {o["name"]: o for o in tool.get("opts") or []}
    pages = out.get("pages")
    if isinstance(pages, str) and len(pages) > 400:
        raise ValueError("Page range is too long")
    ranges = out.get("ranges")
    if isinstance(ranges, str) and len(ranges) > 800:
        raise ValueError("Page ranges are too long")
    lang = out.get("lang")
    if lang is not None:
        lang = str(lang)
        if not re.fullmatch(r"[A-Za-z0-9+_-]{1,40}", lang):
            raise ValueError("Unsupported OCR language")
        out["lang"] = lang
    for name, spec in schema.items():
        if name not in out or spec.get("type") != "number":
            continue
        lo, hi, default = _OPT_BOUNDS.get(name, (-100000, 100000, 0))
        raw = out[name]
        if name in {"max_mb", "opacity", "angle", "custom_angle", "margin",
                    "top", "right", "bottom", "left", "size"}:
            out[name] = clamp_float(raw, lo, hi, default if spec.get("default") is None else spec.get("default"))
        else:
            d = spec.get("default")
            try:
                d = int(d) if d is not None and d != "" else default
            except (TypeError, ValueError):
                d = default
            out[name] = clamp_int(raw, lo, hi, d)
    return out


def _kill_process_group(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                capture_output=True, timeout=10,
            )
        else:
            os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError, OSError, subprocess.TimeoutExpired):
        try:
            proc.kill()
        except OSError:
            pass
    try:
        proc.wait(timeout=5)
    except Exception:
        pass


def run_checked(cmd, timeout: int, cwd=None) -> subprocess.CompletedProcess:
    """Run a command in its own process group and kill the group on timeout."""
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        start_new_session=True,
        cwd=cwd,
    )
    try:
        stdout, stderr = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill_process_group(proc)
        log.error("command timed out after %ss: %s", timeout, cmd[0])
        raise
    if proc.returncode != 0:
        log.error("command failed (%s): %s", proc.returncode, (stderr or b"")[-2000:])
        raise subprocess.CalledProcessError(proc.returncode, cmd, stdout, stderr)
    return subprocess.CompletedProcess(cmd, proc.returncode, stdout, stderr)


async def read_upload_limited(upload: UploadFile, max_bytes: int) -> bytes:
    """Read an upload in chunks and abort as soon as it exceeds max_bytes."""
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await upload.read(UPLOAD_CHUNK)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(413, "File too large")
        chunks.append(chunk)
    return b"".join(chunks)


def _parse_trusted_proxies() -> list:
    raw = (os.environ.get("TRUSTED_PROXIES") or "").strip()
    # Loopback, TestClient, and private Docker/bridge ranges. Caddy on the
    # same host reaches the container through a private address.
    defaults = [
        "127.0.0.1/32",
        "::1/128",
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "testclient",
    ]
    items = [p.strip() for p in raw.split(",") if p.strip()] if raw else defaults
    nets = []
    for item in items:
        if item == "testclient":
            nets.append(item)
            continue
        try:
            nets.append(ipaddress.ip_network(item, strict=False))
        except ValueError:
            try:
                nets.append(ipaddress.ip_network(item + "/32", strict=False))
            except ValueError:
                continue
    return nets


TRUSTED_PROXIES = _parse_trusted_proxies()


def _peer_is_trusted(host: str) -> bool:
    if not host:
        return False
    if host == "testclient":
        return any(n == "testclient" for n in TRUSTED_PROXIES)
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return False
    for net in TRUSTED_PROXIES:
        if net == "testclient":
            continue
        if addr in net:
            return True
    return False


def client_ip(request: Request) -> str:
    """Return the visitor IP. Forwarded headers are used only behind a trusted proxy."""
    peer = request.client.host if request.client and request.client.host else ""
    if _peer_is_trusted(peer):
        real = (request.headers.get("x-real-ip") or "").strip()
        if real:
            return real.split(",")[0].strip()
        forwarded = (request.headers.get("x-forwarded-for") or "").strip()
        if forwarded:
            # Caddy is configured to overwrite this with the real client.
            # If a chain is present, the left-most value is the original client
            # only when every hop is trusted; Caddy now sends a single address.
            return forwarded.split(",")[0].strip()
    if peer:
        return peer
    return "unknown"


class SlidingWindowLimiter:
    def __init__(self, limit: int, window: float = 60.0):
        self.limit = limit
        self.window = window
        self._hits: dict[str, deque] = defaultdict(deque)
        self._lock = threading.Lock()
        self._last_gc = time.monotonic()

    def allow(self, key: str) -> bool:
        if self.limit <= 0:
            return True
        now = time.monotonic()
        with self._lock:
            q = self._hits[key]
            cutoff = now - self.window
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= self.limit:
                return False
            q.append(now)
            if now - self._last_gc > 60:
                stale = [k for k, v in self._hits.items() if not v or v[-1] <= cutoff]
                for k in stale:
                    self._hits.pop(k, None)
                self._last_gc = now
            return True


LIMITER = SlidingWindowLimiter(RATE_LIMIT_PER_MIN)
USAGE_LIMITER = SlidingWindowLimiter(USAGE_RATE_LIMIT_PER_MIN)
LICENSE_LIMITER = SlidingWindowLimiter(int(os.environ.get("PLUS_LICENSE_RATE_PER_MIN", "12")))


# ------------------------------------------------------------------- tools
def merge(files, o):
    items = list(files)
    if o.get("sort") == "name":
        items.sort(key=lambda f: f[0].lower())
    out = fitz.open()
    toc = []
    for name, data in items:
        src = open_pdf(data, o.get("password"))
        start = out.page_count
        out.insert_pdf(src)
        toc.append([1, stem(name), start + 1])
    if o.get("bookmarks"):
        out.set_toc(toc)
    return [("merged.pdf", to_bytes(out))]


def split(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    n = doc.page_count
    groups: list[list[int]] = []
    mode = o.get("mode", "ranges")
    if mode == "ranges":
        for rng in (o.get("ranges") or "").split(";"):
            if rng.strip():
                groups.append(parse_pages(rng, n))
        if not groups:
            raise ValueError("Enter ranges like 1-3;4-6;7-")
    elif mode == "every_n":
        k = max(1, int(o.get("n") or 1))
        groups = [list(range(i, min(i + k, n))) for i in range(0, n, k)]
    elif mode == "each":
        groups = [[i] for i in range(n)]
    elif mode == "bookmarks":
        toc = [t for t in doc.get_toc() if t[0] == 1]
        if not toc:
            raise ValueError("No top-level bookmarks found")
        starts = [t[2] - 1 for t in toc] + [n]
        groups = [list(range(starts[i], starts[i + 1])) for i in range(len(toc))]
    elif mode == "size":
        limit = float(o.get("max_mb") or 5) * 1024 * 1024
        cur: list[int] = []
        for i in range(n):
            trial = fitz.open()
            trial.insert_pdf(doc, from_page=cur[0] if cur else i, to_page=i)
            if cur and len(trial.tobytes(garbage=3, deflate=True)) > limit:
                groups.append(cur)
                cur = [i]
            else:
                cur.append(i)
        if cur:
            groups.append(cur)
    res = []
    for idx, g in enumerate(groups, 1):
        part = fitz.open()
        for p in g:
            part.insert_pdf(doc, from_page=p, to_page=p)
        res.append((f"{stem(name)}_part{idx}.pdf", to_bytes(part)))
    return res


def organize(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    action = o.get("action", "extract")
    pages = parse_pages(o.get("pages"), doc.page_count)
    if action == "extract" or action == "reorder":
        doc.select(pages)
    elif action == "delete":
        keep = [i for i in range(doc.page_count) if i not in set(pages)]
        if not keep:
            raise ValueError("That would remove every page - keep at least one")
        doc.select(keep)
    elif action == "duplicate":
        doc.select([i for p in range(doc.page_count) for i in ([p, p] if p in pages else [p])])
    elif action == "reverse":
        doc.select(list(range(doc.page_count))[::-1])
    if doc.page_count == 0:
        raise ValueError("That would remove every page - keep at least one")
    return [(f"{stem(name)}_organized.pdf", to_bytes(doc))]


def rotate(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    ang = int(o.get("angle", 90))
    for p in parse_pages(o.get("pages"), doc.page_count):
        doc[p].set_rotation((doc[p].rotation + ang) % 360)
    return [(f"{stem(name)}_rotated.pdf", to_bytes(doc))]


def crop(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    t, r, b, l = (float(o.get(k) or 0) for k in ("top", "right", "bottom", "left"))
    for p in parse_pages(o.get("pages"), doc.page_count):
        pg = doc[p]
        rc = pg.rect
        pg.set_cropbox(fitz.Rect(rc.x0 + l, rc.y0 + t, rc.x1 - r, rc.y1 - b))
    return [(f"{stem(name)}_cropped.pdf", to_bytes(doc))]


def compress(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    preset = {"low": (200, 85), "medium": (144, 70), "high": (96, 50), "custom": None}[o.get("level", "medium")]
    dpi, q = preset or (int(o.get("dpi") or 120), int(o.get("quality") or 60))
    try:
        doc.rewrite_images(dpi_threshold=dpi + 20, dpi_target=dpi, quality=q)
    except Exception:
        pass  # older PyMuPDF: fall back to structural compression only
    if o.get("strip_meta"):
        doc.set_metadata({})
        doc.del_xml_metadata()
    if o.get("subset_fonts", True):
        try:
            doc.subset_fonts()
        except Exception:
            pass
    out = doc.tobytes(garbage=4, deflate=True, deflate_images=True, deflate_fonts=True, clean=True, use_objstms=1)
    if len(out) >= len(data):  # never return something bigger
        out = data
    return [(f"{stem(name)}_compressed.pdf", out)]


def watermark(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    text = o.get("text") or "CONFIDENTIAL"
    size = float(o.get("size") or 60)
    ang = float(o.get("angle") or 45)
    op = float(o.get("opacity") or 0.25)
    col = hex_rgb(o.get("color") or "#ff0000")
    tile = bool(o.get("tile"))
    over = o.get("layer", "over") == "over"
    for p in parse_pages(o.get("pages"), doc.page_count):
        pg = doc[p]
        w = fitz.get_text_length(text, fontname="helv", fontsize=size)
        pts = [fitz.Point(pg.rect.width / 2 - w / 2, pg.rect.height / 2 + size / 3)]
        if tile:
            pts = [fitz.Point(x, y) for x in range(40, int(pg.rect.width), int(w + 120))
                   for y in range(int(size) + 40, int(pg.rect.height), int(size * 4))]
        for pt in pts:
            c = fitz.Point(pt.x + w / 2, pt.y - size / 3)
            pg.insert_text(pt, text, fontsize=size, fontname="helv", color=col, fill_opacity=op,
                           morph=(c, fitz.Matrix(ang)), overlay=over)
    return [(f"{stem(name)}_watermarked.pdf", to_bytes(doc))]


def page_numbers(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    fmt = o.get("format") or "{n} / {total}"
    start = int(o.get("start") or 1)
    size = float(o.get("size") or 10)
    pos = o.get("position", "bottom-center")
    margin = 28
    for p in parse_pages(o.get("pages"), doc.page_count):
        pg = doc[p]
        label = fmt.replace("{n}", str(p + start)).replace("{total}", str(doc.page_count))
        w = fitz.get_text_length(label, fontname="helv", fontsize=size)
        vert, horiz = pos.split("-")
        y = pg.rect.height - margin if vert == "bottom" else margin + size
        x = {"left": margin, "center": (pg.rect.width - w) / 2, "right": pg.rect.width - margin - w}[horiz]
        pg.insert_text((x, y), label, fontsize=size, fontname="helv")
    return [(f"{stem(name)}_numbered.pdf", to_bytes(doc))]


def protect(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    perm = fitz.PDF_PERM_ACCESSIBILITY | fitz.PDF_PERM_PRINT | fitz.PDF_PERM_COPY | fitz.PDF_PERM_ANNOTATE | fitz.PDF_PERM_MODIFY
    if o.get("no_print"): perm &= ~(fitz.PDF_PERM_PRINT)
    if o.get("no_copy"): perm &= ~fitz.PDF_PERM_COPY
    if o.get("no_modify"): perm &= ~(fitz.PDF_PERM_MODIFY | fitz.PDF_PERM_ANNOTATE)
    if not o.get("user_pw") and not o.get("owner_pw"):
        raise ValueError("Set a user password and/or an owner password")
    out = doc.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw=o.get("user_pw") or "",
                      owner_pw=o.get("owner_pw") or o.get("user_pw"), permissions=perm, garbage=3, deflate=True)
    return [(f"{stem(name)}_protected.pdf", out)]


def unlock(files, o):
    name, data = files[0]
    try:
        with pikepdf.open(io.BytesIO(data), password=o.get("password") or "") as pdf:
            buf = io.BytesIO()
            pdf.save(buf)
    except pikepdf.PasswordError:
        raise ValueError("Wrong password")
    return [(f"{stem(name)}_unlocked.pdf", buf.getvalue())]


def redact(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    terms = [t.strip() for t in re.split(r"[\n,;]", o.get("terms") or "") if t.strip()]
    patterns = [t for t in (o.get("patterns_preset") or "").split("+") if t]
    presets = {"email": r"[\w.+-]+@[\w-]+\.[\w.-]+", "phone": r"\+?\d[\d\s().-]{7,}\d",
               "ssn": r"\b\d{3}-\d{2}-\d{4}\b", "card": r"\b(?:\d[ -]*?){13,16}\b"}
    rx = [re.compile(presets[p]) for p in patterns if p in presets]
    if o.get("regex"):
        rx += [re.compile(t) for t in terms]
        terms = []
    if not terms and not rx:
        raise ValueError("Provide terms to redact")
    fill = hex_rgb(o.get("fill") or "#000000")
    count = 0
    for pg in doc:
        hits = []
        for t in terms:
            hits += pg.search_for(t)
        if rx:
            text = pg.get_text()
            for r in rx:
                for m in r.finditer(text):
                    hits += pg.search_for(m.group(0).strip())
        for h in hits:
            pg.add_redact_annot(h, fill=fill)
            count += 1
        pg.apply_redactions()  # permanently removes the underlying text
    if o.get("strip_meta", True):
        doc.set_metadata({})
    return [(f"{stem(name)}_redacted.pdf", to_bytes(doc))]


def ocr(files, o):
    if not shutil.which("tesseract"):
        raise ValueError("Tesseract is not installed on the server (needed for OCR)")
    name, data = files[0]
    with tempfile.TemporaryDirectory() as d:
        src, dst = Path(d, "in.pdf"), Path(d, "out.pdf")
        src.write_bytes(data)
        cmd = ["ocrmypdf", "-l", o.get("lang") or "eng", "--output-type", "pdf", "--jobs", "1"]
        cmd.append("--force-ocr" if o.get("force") else "--skip-text")
        if o.get("deskew"): cmd.append("--deskew")
        if o.get("rotate"): cmd.append("--rotate-pages")
        if o.get("clean"): cmd.append("--clean")
        run_checked(cmd + [str(src), str(dst)], timeout=OCR_TIMEOUT)
        return [(f"{stem(name)}_ocr.pdf", dst.read_bytes())]


def pdf_to_images(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    fmt = o.get("format", "png")
    dpi = int(o.get("dpi") or 150)
    res = []
    for p in parse_pages(o.get("pages"), doc.page_count):
        pix = doc[p].get_pixmap(dpi=dpi, alpha=False)
        if fmt == "jpg":
            res.append((f"{stem(name)}_p{p + 1}.jpg", pix.tobytes("jpeg", jpg_quality=int(o.get("quality") or 85))))
        else:
            res.append((f"{stem(name)}_p{p + 1}.png", pix.tobytes("png")))
    return res


def images_to_pdf(files, o):
    sizes = {"a4": (595, 842), "letter": (612, 792)}
    size = o.get("page_size", "fit")
    margin = float(o.get("margin") or 0)
    out = fitz.open()
    for name, data in sorted(files, key=lambda f: f[0].lower()) if o.get("sort") == "name" else files:
        img = Image.open(io.BytesIO(data))
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")
        buf = io.BytesIO(); img.save(buf, "JPEG", quality=92)
        w, h = img.size
        if size == "fit":
            pw, ph = w * 0.75, h * 0.75
        else:
            pw, ph = sizes[size]
            if o.get("landscape") or (w > h and o.get("auto_orient", True)):
                pw, ph = ph, pw
        pg = out.new_page(width=pw, height=ph)
        pg.insert_image(fitz.Rect(margin, margin, pw - margin, ph - margin), stream=buf.getvalue(), keep_proportion=True)
    return [("images.pdf", to_bytes(out))]


def pdf_to_word(files, o):
    name, data = files[0]
    with tempfile.TemporaryDirectory() as d:
        src, dst = Path(d, "in.pdf"), Path(d, "out.docx")
        src.write_bytes(data)
        # Run in a child process so a stuck conversion can be killed on timeout
        # instead of tying up the worker forever.
        script = (
            "from pdf2docx import Converter\n"
            "cv = Converter(%r)\n"
            "cv.convert(%r)\n"
            "cv.close()\n"
        ) % (str(src), str(dst))
        run_checked([sys.executable, "-c", script], timeout=PDF2DOCX_TIMEOUT)
        if not dst.is_file():
            raise ValueError("Conversion failed")
        return [(f"{stem(name)}.docx", dst.read_bytes())]


def office_to_pdf(files, o):
    exe = shutil.which("soffice") or shutil.which("libreoffice")
    if not exe:
        raise ValueError("LibreOffice is not installed on the server")
    res = []
    for name, data in files:
        with tempfile.TemporaryDirectory() as d:
            src = Path(d, sanitize_filename(name, "document"))
            src.write_bytes(data)
            profile = Path(d, "lo-profile")
            profile.mkdir()
            run_checked(
                [
                    exe, "--headless", "--norestore", "--nolockcheck", "--nodefault",
                    f"-env:UserInstallation={profile.as_uri()}",
                    "--convert-to", "pdf", "--outdir", d, str(src),
                ],
                timeout=LIBREOFFICE_TIMEOUT,
            )
            out = Path(d, src.stem + ".pdf")
            if not out.is_file():
                raise ValueError("Conversion failed")
            res.append((stem(name) + ".pdf", out.read_bytes()))
    return res


def pdf_to_text(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    mode = o.get("mode", "text")
    parts = [doc[p].get_text(mode) for p in parse_pages(o.get("pages"), doc.page_count)]
    ext = {"text": "txt", "html": "html", "json": "json", "markdown": "md"}.get(mode, "txt")
    return [(f"{stem(name)}.{ext}", "\n\n".join(parts).encode())]


def compare(files, o):
    (n1, d1), (n2, d2) = files[:2]
    a = [p.get_text() for p in open_pdf(d1, o.get("password"))]
    b = [p.get_text() for p in open_pdf(d2, o.get("password"))]
    lines = lambda pages: [f"[p{i + 1}] {l}" if o.get("show_pages") else l for i, t in enumerate(pages) for l in t.splitlines()]
    diff = difflib.HtmlDiff(wrapcolumn=90).make_file(lines(a), lines(b), html.escape(n1), html.escape(n2), context=not o.get("full"))
    return [("comparison.html", diff.encode())]


def metadata(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    if o.get("strip_all"):
        doc.set_metadata({}); doc.del_xml_metadata()
    else:
        m = doc.metadata or {}
        for k in ("title", "author", "subject", "keywords"):
            if o.get(k) is not None and o.get(k) != "":
                m[k] = o[k]
        doc.set_metadata(m)
    return [(f"{stem(name)}_meta.pdf", to_bytes(doc))]


def repair(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))  # MuPDF rebuilds a damaged xref table on open
    if o.get("rebuild"):
        fresh = fitz.open()
        fresh.insert_pdf(doc)
        doc = fresh
    return [(f"{stem(name)}_repaired.pdf", doc.tobytes(garbage=4, clean=True, deflate=True))]


def extract_images(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    min_px = int(o.get("min_size") or 50)
    want_png = o.get("format") == "png"
    seen, res = set(), []
    for p in parse_pages(o.get("pages"), doc.page_count):
        k = 0
        for img in doc[p].get_images(full=True):
            xref = img[0]
            if xref in seen:
                continue
            seen.add(xref)
            info = doc.extract_image(xref)
            if info["width"] < min_px and info["height"] < min_px:
                continue
            k += 1
            if info["ext"] in ("jpeg", "jpg") and not want_png:
                res.append((f"{stem(name)}_p{p + 1}_img{k}.jpg", info["image"]))
            else:
                pix = fitz.Pixmap(doc, xref)
                if pix.n - pix.alpha > 3:
                    pix = fitz.Pixmap(fitz.csRGB, pix)
                res.append((f"{stem(name)}_p{p + 1}_img{k}.png", pix.tobytes("png")))
    if not res:
        raise ValueError("No images found on those pages (images smaller than the minimum size are skipped)")
    return res


def remove_blank(files, o):
    name, data = files[0]
    doc = open_pdf(data, o.get("password"))
    thr = {"low": 0.0002, "medium": 0.001, "high": 0.004}.get(o.get("sensitivity") or "medium", 0.001)
    keep = []
    for i, pg in enumerate(doc):
        blank = False
        if len("".join(pg.get_text().split())) <= 20:
            pix = pg.get_pixmap(matrix=fitz.Matrix(0.45, 0.45), colorspace=fitz.csGRAY, alpha=False)
            px = pix.samples
            ink = sum(1 for v in px if v < 200)
            blank = ink / max(1, len(px)) < thr
        if not blank:
            keep.append(i)
    if len(keep) == doc.page_count:
        raise ValueError("No blank pages found - your file is unchanged. Try a higher sensitivity.")
    if not keep:
        raise ValueError("Every page looks blank. Try a lower sensitivity.")
    doc.select(keep)
    return [(f"{stem(name)}_no_blanks.pdf", to_bytes(doc))]


def booklet(files, o):
    name, data = files[0]
    src = open_pdf(data, o.get("password"))
    n = src.page_count
    n4 = -(-n // 4) * 4
    order = []
    for k in range(n4 // 4):
        a, b, c, d = n4 - 1 - 2 * k, 2 * k, 2 * k + 1, n4 - 2 - 2 * k
        order += [b, a, d, c] if o.get("binding") == "right" else [a, b, c, d]
    first = src[0].rect
    out = fitz.open()
    for i in order:
        if i < n:
            out.insert_pdf(src, from_page=i, to_page=i)
        else:
            out.new_page(width=first.width, height=first.height)
    return [(f"{stem(name)}_booklet.pdf", to_bytes(out))]


# ------------------------------------------------------------ image tools
# The browser edition implements these with the browser's own codecs
# (frontend assets/image-worker.js). These are the desktop equivalents, via
# Pillow, so both editions expose the same tools with the same option names.
# Any change to an option name here must be mirrored there, and vice versa.

IMG_EXT = {"jpeg": "jpg", "png": "png", "webp": "webp", "avif": "avif"}
IMG_SAVE = {"jpeg": "JPEG", "png": "PNG", "webp": "WEBP", "avif": "AVIF"}


def _img_open(name, data):
    """Decode to a Pillow image with the EXIF orientation applied."""
    if name.lower().endswith((".heic", ".heif")):
        try:
            import pillow_heif  # noqa: F401
            pillow_heif.register_heif_opener()
        except ImportError:
            raise ValueError(
                "Reading HEIC files needs the pillow-heif package. Install it with: pip install pillow-heif"
            )
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except Exception:
        raise ValueError(f"{name} could not be read as an image.")
    # Bake in the orientation flag so the result is correct everywhere.
    from PIL import ImageOps
    return ImageOps.exif_transpose(img)


def _img_target_format(requested, name):
    """'keep' means match the input, falling back to JPEG for formats we
    cannot write back out."""
    if requested and requested != "keep":
        if requested not in IMG_SAVE:
            raise ValueError(f'Unknown output format "{requested}".')
        return requested
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    ext = {"jpg": "jpeg"}.get(ext, ext)
    return ext if ext in IMG_SAVE else "jpeg"


def _img_flatten(img, background):
    """Compose onto a solid colour: JPEG has no alpha channel, so without
    this transparent areas come out black."""
    if img.mode in ("RGBA", "LA", "P"):
        img = img.convert("RGBA")
        bg = Image.new("RGB", img.size, background or "#ffffff")
        bg.paste(img, mask=img.split()[-1])
        return bg
    return img.convert("RGB") if img.mode != "RGB" else img


def _img_encode(img, fmt, quality, background):
    if fmt == "jpeg":
        img = _img_flatten(img, background)
    elif fmt == "avif":
        try:
            import pillow_heif
            pillow_heif.register_avif_opener()
        except ImportError:
            raise ValueError(
                "Writing AVIF needs the pillow-heif package. Install it with: pip install pillow-heif, or choose WebP."
            )
    buf = io.BytesIO()
    params = {}
    if fmt in ("jpeg", "webp", "avif"):
        params["quality"] = int(quality)
    if fmt == "jpeg":
        params["optimize"] = True
        params["progressive"] = True
    if fmt == "png":
        params["optimize"] = True
    img.save(buf, IMG_SAVE[fmt], **params)
    return buf.getvalue()


def _img_resize_rule(img, o):
    w, h = img.size
    mode = o.get("mode", "max")
    if mode == "percent":
        p = max(1.0, float(o.get("percent") or 100)) / 100.0
        return img.resize((max(1, int(w * p)), max(1, int(h * p))), Image.LANCZOS)
    if mode == "max":
        cap = int(o.get("max_px") or 0)
        if cap <= 0:
            return img
        longest = max(w, h)
        if longest <= cap and not o.get("enlarge"):
            return img
        f = cap / longest
        return img.resize((max(1, int(w * f)), max(1, int(h * f))), Image.LANCZOS)
    if mode == "exact":
        tw, th = int(o.get("width") or 0), int(o.get("height") or 0)
        if not tw and not th:
            return img
        if o.get("keep_ratio", True):
            f = min(tw / w if tw else float("inf"), th / h if th else float("inf"))
            return img.resize((max(1, int(w * f)), max(1, int(h * f))), Image.LANCZOS)
        return img.resize((tw or w, th or h), Image.LANCZOS)
    return img


def _fmt_bytes(n):
    if n < 1024:
        return f"{n} B"
    if n < 1048576:
        return f"{n / 1024:.1f} KB"
    return f"{n / 1048576:.2f} MB"


def img_compress(files, o):
    name, data = files[0]
    img = _img_open(name, data)
    cap = int(o.get("max_px") or 0)
    if cap > 0:
        img = _img_resize_rule(img, {"mode": "max", "max_px": cap})
    fmt = _img_target_format(o.get("format", "keep"), name)
    bg = o.get("background") or "#ffffff"

    if o.get("mode") == "target":
        budget = max(1, int(o.get("target_kb") or 500)) * 1024
        lo, hi, best = 5, 98, None
        # Binary search the highest quality that still fits the budget.
        for _ in range(7):
            q = (lo + hi) // 2
            out = _img_encode(img, fmt, q, bg)
            if len(out) <= budget:
                best = out
                lo = q
            else:
                hi = q
        out = best if best is not None else _img_encode(img, fmt, lo, bg)
    else:
        q = min(100, max(1, int(o.get("quality") or 80)))
        out = _img_encode(img, fmt, q, bg)

    # Never return something bigger than the original for no reason.
    if o.get("format", "keep") == "keep" and o.get("mode") != "target" and len(out) >= len(data):
        return [(name, data)]
    return [(f"{stem(name)}_small.{IMG_EXT[fmt]}", out)]


def img_convert(files, o):
    name, data = files[0]
    img = _img_open(name, data)
    cap = int(o.get("max_px") or 0)
    if cap > 0:
        img = _img_resize_rule(img, {"mode": "max", "max_px": cap})
    fmt = _img_target_format(o.get("format", "jpeg"), name)
    out = _img_encode(img, fmt, min(100, max(1, int(o.get("quality") or 90))), o.get("background"))
    return [(f"{stem(name)}.{IMG_EXT[fmt]}", out)]


def img_resize(files, o):
    name, data = files[0]
    img = _img_resize_rule(_img_open(name, data), o)
    fmt = _img_target_format(o.get("format", "keep"), name)
    out = _img_encode(img, fmt, min(100, max(1, int(o.get("quality") or 90))), o.get("background"))
    return [(f"{stem(name)}_resized.{IMG_EXT[fmt]}", out)]


def img_crop(files, o):
    name, data = files[0]
    img = _img_open(name, data)
    w, h = img.size
    x = max(0, min(w - 1, int(o.get("x") or 0)))
    y = max(0, min(h - 1, int(o.get("y") or 0)))
    cw = int(o.get("width") or 0) or (w - x)
    ch = int(o.get("height") or 0) or (h - y)
    ratio = {"1:1": 1.0, "4:3": 4 / 3, "3:2": 3 / 2, "16:9": 16 / 9}.get(o.get("ratio"))
    if ratio:
        ch = int(round(cw / ratio))
    cw = max(1, min(cw, w - x))
    ch = max(1, min(ch, h - y))
    img = img.crop((x, y, x + cw, y + ch))
    fmt = _img_target_format(o.get("format", "keep"), name)
    out = _img_encode(img, fmt, 92, o.get("background"))
    return [(f"{stem(name)}_cropped.{IMG_EXT[fmt]}", out)]


def img_rotate(files, o):
    name, data = files[0]
    img = _img_open(name, data)
    angle = float(o.get("custom_angle") or 0) if o.get("angle") == "custom" else float(o.get("angle") or 0)
    bg = o.get("background") or "#ffffff"
    # Pillow rotates anticlockwise; the option means clockwise.
    img = img.rotate(-angle, expand=True, resample=Image.BICUBIC, fillcolor=bg)
    if o.get("flip") == "horizontal":
        img = img.transpose(Image.FLIP_LEFT_RIGHT)
    elif o.get("flip") == "vertical":
        img = img.transpose(Image.FLIP_TOP_BOTTOM)
    fmt = _img_target_format(o.get("format", "keep"), name)
    out = _img_encode(img, fmt, 92, bg)
    return [(f"{stem(name)}_rotated.{IMG_EXT[fmt]}", out)]


def img_heic(files, o):
    name, data = files[0]
    if not name.lower().endswith((".heic", ".heif")):
        raise ValueError(f"{name} is not a HEIC or HEIF file. Use Convert image for other formats.")
    img = _img_open(name, data)
    fmt = _img_target_format(o.get("format", "jpeg"), "x.jpg")
    out = _img_encode(img, fmt, min(100, max(1, int(o.get("quality") or 92))), o.get("background"))
    return [(f"{stem(name)}.{IMG_EXT[fmt]}", out)]


def img_exif(files, o):
    from PIL import ExifTags
    name, data = files[0]

    if o.get("mode") == "strip":
        img = _img_open(name, data)
        fmt = _img_target_format("keep", name)
        # Saving through Pillow without passing exif drops the metadata.
        out = _img_encode(img, fmt, 95, o.get("background"))
        return [(f"{stem(name)}_clean.{IMG_EXT[fmt]}", out)]

    img = Image.open(io.BytesIO(data))
    exif = img.getexif()
    rows, gps = [], None

    for tag_id, value in exif.items():
        rows.append((ExifTags.TAGS.get(tag_id, f"Tag 0x{tag_id:04x}"), str(value)[:120]))

    gps_ifd = exif.get_ifd(0x8825) if hasattr(exif, "get_ifd") else {}
    if gps_ifd:
        def _deg(v, ref):
            try:
                d, m, s = (float(x) for x in v)
            except Exception:
                return None
            dec = d + m / 60 + s / 3600
            return -dec if str(ref).upper().startswith(("S", "W")) else dec

        lat = _deg(gps_ifd.get(2), gps_ifd.get(1))
        lon = _deg(gps_ifd.get(4), gps_ifd.get(3))
        if lat is not None and lon is not None:
            gps = (round(lat, 6), round(lon, 6))
        for tag_id, value in gps_ifd.items():
            rows.append(("GPS " + ExifTags.GPSTAGS.get(tag_id, str(tag_id)), str(value)[:120]))

    lines = [f"Metadata report for {name}", f"File size: {_fmt_bytes(len(data))}", ""]
    if not rows:
        lines.append("No EXIF metadata found.")
    else:
        if gps:
            lines += [
                "*** THIS PHOTO CONTAINS GPS COORDINATES ***",
                f"Latitude:  {gps[0]}",
                f"Longitude: {gps[1]}",
                f"Map:       https://www.openstreetmap.org/?mlat={gps[0]}&mlon={gps[1]}#map=16/{gps[0]}/{gps[1]}",
                "",
                "If this photo was taken at home, that is your home address.",
                'Run this tool again in "strip" mode before sharing it.',
                "",
            ]
        width = max(len(r[0]) for r in rows)
        lines += [f"{len(rows)} tags found:", ""]
        lines += [f"  {k.ljust(width)}  {v}" for k, v in rows]

    if o.get("output") == "json":
        import json as _json
        payload = {"file": name, "bytes": len(data), "exifFound": bool(rows),
                   "gps": {"lat": gps[0], "lon": gps[1]} if gps else None,
                   "tags": [{"name": k, "value": v} for k, v in rows]}
        return [(f"{stem(name)}_metadata.json", _json.dumps(payload, indent=2).encode())]

    return [(f"{stem(name)}_metadata.txt", "\n".join(lines).encode())]


def S(name, label, type="text", default=None, help="", options=None, show=None):
    return dict(name=name, label=label, type=type, default=default, help=help, options=options or [], show=show)


PAGES = S("pages", "Pages", default="", help="e.g. 1-3,5,8-  (blank = all, 'last' allowed)")
PWD = S("password", "Document password", "password", help="Only if the input PDF is encrypted")

TOOLS = {
    "merge": dict(title="Merge PDF", group="Organize", fn=merge, accept=".pdf", multi=True, min=2,
                  desc="Combine PDFs in order.", opts=[S("sort", "Order", "select", "upload", options=["upload", "name"]),
                  S("bookmarks", "Add a bookmark per file", "checkbox", True), PWD]),
    "split": dict(title="Split PDF", group="Organize", fn=split, accept=".pdf",
                  desc="Split by ranges, every N pages, bookmarks or max file size.",
                  opts=[S("mode", "Mode", "select", "ranges", options=["ranges", "every_n", "each", "bookmarks", "size"]),
                        S("ranges", "Ranges", default="1-3;4-", help="Separate output files with ;", show={"mode": "ranges"}),
                        S("n", "Pages per file", "number", 5, show={"mode": "every_n"}),
                        S("max_mb", "Max MB per file", "number", 5, show={"mode": "size"}), PWD]),
    "organize": dict(title="Organize pages", group="Organize", fn=organize, accept=".pdf",
                     desc="Extract, delete, reorder, duplicate or reverse pages.",
                     opts=[S("action", "Action", "select", "extract", options=["extract", "delete", "reorder", "duplicate", "reverse"]),
                           S("pages", "Pages", default="1", help="For reorder: the new order, e.g. 3,1,2,4-"), PWD]),
    "rotate": dict(title="Rotate PDF", group="Organize", fn=rotate, accept=".pdf",
                   opts=[S("angle", "Angle", "select", "90", options=["90", "180", "270"]), PAGES, PWD]),
    "crop": dict(title="Crop PDF", group="Organize", fn=crop, accept=".pdf", desc="Trim margins in points (72 = 1 inch).",
                 opts=[S("top", "Top", "number", 0), S("right", "Right", "number", 0), S("bottom", "Bottom", "number", 0),
                       S("left", "Left", "number", 0), PAGES, PWD]),
    "compress": dict(title="Compress PDF", group="Optimize", fn=compress, accept=".pdf",
                     desc="Downsample images, drop unused objects, subset fonts.",
                     opts=[S("level", "Level", "select", "medium", options=["low", "medium", "high", "custom"]),
                           S("dpi", "Image DPI", "number", 120, show={"level": "custom"}), S("quality", "JPEG quality", "number", 60, show={"level": "custom"}),
                           S("strip_meta", "Strip metadata", "checkbox", False), S("subset_fonts", "Subset fonts", "checkbox", True), PWD]),
    "ocr": dict(title="OCR PDF", group="Optimize", fn=ocr, accept=".pdf", desc="Make scanned PDFs searchable (needs Tesseract).",
                opts=[S("lang", "Language(s)", default="eng", help="e.g. eng+deu"), S("deskew", "Deskew", "checkbox", True),
                      S("rotate", "Auto-rotate pages", "checkbox", True), S("clean", "Clean background", "checkbox", False),
                      S("force", "Force OCR on pages with text", "checkbox", False)]),
    "pdf_to_images": dict(title="PDF to images", group="Convert", fn=pdf_to_images, accept=".pdf",
                          opts=[S("format", "Format", "select", "png", options=["png", "jpg"]), S("dpi", "DPI", "number", 150),
                                S("quality", "JPEG quality", "number", 85, show={"format": "jpg"}), PAGES, PWD]),
    "images_to_pdf": dict(title="Images to PDF", group="Convert", fn=images_to_pdf, accept="image/*", multi=True,
                          opts=[S("page_size", "Page size", "select", "fit", options=["fit", "a4", "letter"]),
                                S("margin", "Margin (pt)", "number", 0), S("sort", "Order", "select", "upload", options=["upload", "name"]),
                                S("landscape", "Force landscape", "checkbox", False)]),
    "pdf_to_word": dict(title="PDF to Word", group="Convert", fn=pdf_to_word, accept=".pdf", opts=[]),
    "office_to_pdf": dict(title="Office to PDF", group="Convert", fn=office_to_pdf, accept=".doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.rtf,.txt",
                          desc="Word/Excel/PowerPoint to PDF (needs LibreOffice).", opts=[]),
    "pdf_to_text": dict(title="PDF to text", group="Convert", fn=pdf_to_text, accept=".pdf",
                        opts=[S("mode", "Format", "select", "text", options=["text", "html", "json"]), PAGES, PWD]),
    "watermark": dict(title="Watermark", group="Edit", fn=watermark, accept=".pdf",
                      opts=[S("text", "Text", default="CONFIDENTIAL"), S("size", "Font size", "number", 60),
                            S("angle", "Angle", "number", 45), S("opacity", "Opacity (0-1)", "number", 0.25),
                            S("color", "Color", "color", "#ff0000"), S("tile", "Tile across page", "checkbox", False),
                            S("layer", "Layer", "select", "over", options=["over", "under"]), PAGES, PWD]),
    "page_numbers": dict(title="Page numbers", group="Edit", fn=page_numbers, accept=".pdf",
                         opts=[S("format", "Format", default="{n} / {total}"), S("start", "Start at", "number", 1),
                               S("size", "Font size", "number", 10),
                               S("position", "Position", "select", "bottom-center",
                                 options=[f"{v}-{h}" for v in ("bottom", "top") for h in ("left", "center", "right")]), PAGES, PWD]),
    "metadata": dict(title="Edit metadata", group="Edit", fn=metadata, accept=".pdf",
                     opts=[S("title", "Title"), S("author", "Author"), S("subject", "Subject"), S("keywords", "Keywords"),
                           S("strip_all", "Remove ALL metadata", "checkbox", False), PWD]),
    "protect": dict(title="Protect PDF", group="Security", fn=protect, accept=".pdf", desc="AES-256 encryption with permissions.",
                    opts=[S("user_pw", "Open password", "password"), S("owner_pw", "Owner password", "password"),
                          S("no_print", "Disallow printing", "checkbox", False), S("no_copy", "Disallow copying", "checkbox", False),
                          S("no_modify", "Disallow editing", "checkbox", False), PWD]),
    "unlock": dict(title="Unlock PDF", group="Security", fn=unlock, accept=".pdf", desc="Remove encryption (you must know the password).",
                   opts=[S("password", "Current password", "password")]),
    "redact": dict(title="Redact PDF", group="Security", fn=redact, accept=".pdf",
                   desc="Permanently removes matching text (not just a black box).",
                   opts=[S("terms", "Terms (one per line)", "textarea"), S("regex", "Treat terms as regex", "checkbox", False),
                         S("patterns_preset", "Presets", "select", "", options=["", "email", "phone", "ssn", "card", "email+phone"]),
                         S("fill", "Box color", "color", "#000000"), S("strip_meta", "Strip metadata", "checkbox", True), PWD]),
    "repair": dict(title="Repair PDF", group="Optimize", fn=repair, accept=".pdf",
                   desc="Fix files that will not open or show errors by rebuilding their internal structure.",
                   opts=[S("rebuild", "Rebuild from pages", "checkbox", False, help="Slower and drops bookmarks and forms, but fixes more damage."), PWD]),
    "extract_images": dict(title="Extract images", group="Convert", fn=extract_images, accept=".pdf",
                           desc="Save every picture inside a PDF as its own file.",
                           opts=[S("format", "Format", "select", "original", options=["original", "png"], help="Original keeps JPEGs exactly as embedded."),
                                 S("min_size", "Skip images smaller than (px)", "number", 50), PAGES, PWD]),
    "remove_blank": dict(title="Remove blank pages", group="Organize", fn=remove_blank, accept=".pdf",
                         desc="Detect and delete empty pages, such as the back of single-sided scans.",
                         opts=[S("sensitivity", "Sensitivity", "select", "medium", options=["low", "medium", "high"], help="Higher also removes pages with faint specks or scanner noise."), PWD]),
    "booklet": dict(title="Booklet order", group="Organize", fn=booklet, accept=".pdf",
                    desc="Reorder pages for printing a folded booklet. Print double-sided, 2 pages per sheet, flip on short edge.",
                    opts=[S("binding", "Binding", "select", "left", options=["left", "right"], help="Right is for right-to-left languages."), PWD]),
    "compare": dict(title="Compare PDFs", group="Advanced", fn=compare, accept=".pdf", multi=True, min=2, max=2,
                    desc="Side-by-side HTML text diff of two PDFs.",
                    opts=[S("full", "Show full text (not just changes)", "checkbox", False), S("show_pages", "Prefix lines with page", "checkbox", True), PWD]),

    # ---- image tools -------------------------------------------------
    # Batch tools (multi is left False) so the run endpoint applies them to
    # each dropped file independently and returns a zip.
    "img_compress": dict(title="Compress image", group="Optimize", fn=img_compress, accept="image/*,.heic,.heif",
                         desc="Shrink JPEG, PNG and WebP with a quality slider or a target file size.",
                         opts=[S("mode", "Mode", "select", "quality", options=["quality", "target"],
                                 help="Quality sets a level; target searches for the best quality that fits a size"),
                               S("quality", "Quality (1-100)", "number", 80, show={"mode": "quality"}),
                               S("target_kb", "Target size (KB)", "number", 500, show={"mode": "target"}),
                               S("format", "Output format", "select", "keep", options=["keep", "jpeg", "webp", "png", "avif"]),
                               S("max_px", "Also cap longest edge (px)", "number", 0, help="0 keeps the original size"),
                               S("background", "Background where transparent", "color", "#ffffff",
                                 help="Used only when the output format has no transparency, such as JPEG")]),

    "img_convert": dict(title="Convert image", group="Convert", fn=img_convert, accept="image/*,.heic,.heif",
                        desc="Change between JPEG, PNG, WebP and AVIF.",
                        opts=[S("format", "Convert to", "select", "jpeg", options=["jpeg", "png", "webp", "avif"]),
                              S("quality", "Quality (1-100)", "number", 90),
                              S("max_px", "Cap longest edge (px)", "number", 0, help="0 keeps the original size"),
                              S("background", "Background where transparent", "color", "#ffffff")]),

    "img_resize": dict(title="Resize image", group="Transform", fn=img_resize, accept="image/*,.heic,.heif",
                       desc="Scale by percent, by longest edge, or to exact pixels.",
                       opts=[S("mode", "Resize by", "select", "max", options=["max", "percent", "exact"]),
                             S("max_px", "Longest edge (px)", "number", 1600, show={"mode": "max"}),
                             S("enlarge", "Enlarge smaller images too", "checkbox", False, show={"mode": "max"}),
                             S("percent", "Percent of original", "number", 50, show={"mode": "percent"}),
                             S("width", "Width (px)", "number", 0, show={"mode": "exact"}),
                             S("height", "Height (px)", "number", 0, show={"mode": "exact"}),
                             S("keep_ratio", "Keep aspect ratio", "checkbox", True, show={"mode": "exact"}),
                             S("format", "Output format", "select", "keep", options=["keep", "jpeg", "png", "webp", "avif"]),
                             S("quality", "Quality (1-100)", "number", 90)]),

    "img_crop": dict(title="Crop image", group="Transform", fn=img_crop, accept="image/*,.heic,.heif",
                     desc="Crop to exact pixels, or to a preset aspect ratio.",
                     opts=[S("x", "Left edge (px)", "number", 0),
                           S("y", "Top edge (px)", "number", 0),
                           S("width", "Width (px)", "number", 0, help="0 crops to the right edge"),
                           S("height", "Height (px)", "number", 0, help="0 crops to the bottom edge"),
                           S("ratio", "Aspect ratio", "select", "free", options=["free", "1:1", "4:3", "3:2", "16:9"],
                             help="Overrides the height so the result is exactly this ratio"),
                           S("format", "Output format", "select", "keep", options=["keep", "jpeg", "png", "webp"])]),

    "img_rotate": dict(title="Rotate image", group="Transform", fn=img_rotate, accept="image/*,.heic,.heif",
                       desc="Rotate by 90 degree steps or a precise angle, and flip.",
                       opts=[S("angle", "Rotate clockwise", "select", "90", options=["90", "180", "270", "custom"]),
                             S("custom_angle", "Angle (degrees)", "number", 0, show={"angle": "custom"}),
                             S("flip", "Flip", "select", "none", options=["none", "horizontal", "vertical"]),
                             S("background", "Corner fill", "color", "#ffffff",
                               help="Shows at the corners when the angle is not a multiple of 90"),
                             S("format", "Output format", "select", "keep", options=["keep", "jpeg", "png", "webp"])]),

    "img_exif": dict(title="View and strip EXIF", group="Privacy", fn=img_exif, accept="image/*",
                     desc="Read every embedded tag, including GPS, and remove it.",
                     opts=[S("mode", "What to do", "select", "report", options=["report", "strip"],
                             help="Report lists what is in the file; strip removes it"),
                           S("output", "Report format", "select", "txt", options=["txt", "json"], show={"mode": "report"})]),

    "img_heic": dict(title="HEIC to JPEG", group="Convert", fn=img_heic, accept=".heic,.heif",
                     desc="Convert iPhone HEIC photos to JPEG, PNG or WebP.",
                     opts=[S("format", "Convert to", "select", "jpeg", options=["jpeg", "png", "webp"]),
                           S("quality", "Quality (1-100)", "number", 92),
                           S("background", "Background where transparent", "color", "#ffffff")]),
}


# --------------------------------------------------------------------- API
def _download_headers(name: str) -> dict:
    safe = sanitize_filename(name)
    return {
        "Content-Disposition": f'attachment; filename="{safe}"',
        "X-Filename": safe,
        "Access-Control-Expose-Headers": "X-Filename, Content-Disposition",
    }


def _reject_if_too_many(files) -> None:
    if len(files) > MAX_FILES_PER_REQUEST:
        raise HTTPException(400, f"Too many files (limit {MAX_FILES_PER_REQUEST})")


async def _load_uploads(files: list[UploadFile]) -> list[tuple[str, bytes]]:
    _reject_if_too_many(files)
    loaded = []
    total = 0
    for f in files:
        remaining_total = MAX_TOTAL_BYTES - total
        if remaining_total <= 0:
            raise HTTPException(413, "Upload too large")
        cap = min(MAX_BYTES, remaining_total)
        data = await read_upload_limited(f, cap)
        total += len(data)
        loaded.append((sanitize_filename(f.filename or "file", "file"), data))
    return loaded


@app.get("/api/tools")
def list_tools():
    return {k: {kk: vv for kk, vv in v.items() if kk != "fn"} | {"id": k} for k, v in TOOLS.items()}


def _license_key(request: Request) -> str:
    return (request.headers.get("x-license-key") or "").strip()


def _activation_id(request: Request) -> str:
    return (request.headers.get("x-license-activation") or "").strip()


def _device_id(request: Request) -> str:
    raw = (request.headers.get("x-device-id") or "").strip()
    if raw and re.fullmatch(r"[A-Za-z0-9._-]{8,80}", raw):
        return raw
    return ""


def _job_id(request: Request) -> str:
    raw = (request.headers.get("x-job-id") or "").strip()
    if raw and re.fullmatch(r"[A-Za-z0-9._-]{8,80}", raw):
        return raw
    return uuid.uuid4().hex


def _plus_error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message})


def _plus_access(request: Request) -> dict:
    """Return Plus state for this request. Desktop edition never calls this path
    unless PLUS_ENABLED is on, which the desktop launcher does not set."""
    key = _license_key(request)
    license_state = (
        plus.check_license(key, _activation_id(request), _device_id(request))
        if key
        else {"ok": False, "reason": "missing"}
    )
    paid = bool(license_state.get("ok"))
    ip_bucket = "ip:" + plus.hash_value(client_ip(request))
    if paid:
        bucket = "key:" + plus.hash_value("license:" + key)
        limit = plus.paid_daily()
    else:
        bucket = ip_bucket
        limit = plus.free_daily()
    return {
        "paid": paid,
        "license": license_state,
        "bucket": bucket,
        "limit": limit,
        "remaining": plus.remaining(bucket, limit),
        "key_present": bool(key),
    }


@app.post("/api/run/{tool}")
async def run(tool: str, request: Request, files: list[UploadFile] = File(...), options: str = Form("{}")):
    import json
    t = TOOLS.get(tool)
    if not t:
        raise HTTPException(404, "Unknown tool")
    try:
        opts = json.loads(options)
        opts = clamp_options(t, opts)
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(400, str(e) if str(e) != "Bad options" else "Bad options")
    except Exception:
        raise HTTPException(400, "Bad options")
    loaded = await _load_uploads(files)
    multi, lo, hi = t.get("multi", False), t.get("min", 1), t.get("max", MAX_FILES_PER_REQUEST)
    hi = min(hi, MAX_FILES_PER_REQUEST)
    plus_on = plus.enabled() and tool in plus.SERVER_TOOLS
    access = None
    if plus_on:
        access = await asyncio.to_thread(_plus_access, request)
        if access["key_present"] and access["license"].get("reason") == "unavailable" and not access["paid"]:
            if access["remaining"] <= 0:
                raise _plus_error(
                    503,
                    "license_unavailable",
                    "License check is temporarily unavailable. Try again in a few minutes.",
                )
        if not access["paid"] and len(loaded) > 1:
            raise _plus_error(
                402,
                "batch_plus",
                "Batch conversion for this tool is part of PagiTools Plus. Convert one file, or unlock Plus.",
            )
        if access["paid"] and len(loaded) > hi:
            raise HTTPException(400, f"This tool needs {lo}-{hi if hi < MAX_FILES_PER_REQUEST else 'many'} file(s)")
        if not access["paid"] and len(loaded) < lo:
            raise HTTPException(400, f"This tool needs {lo}-1 file(s)")
        if access["paid"] and len(loaded) < lo:
            raise HTTPException(400, f"This tool needs {lo}-{hi if hi < MAX_FILES_PER_REQUEST else 'many'} file(s)")
        if access["remaining"] < len(loaded):
            if access["paid"]:
                raise _plus_error(
                    402,
                    "plus_limit",
                    "Today's Plus conversion limit is reached. Try again tomorrow.",
                )
            raise _plus_error(
                402,
                "free_limit",
                "Today's free conversions are used up. Unlock PagiTools Plus to continue.",
            )
    elif len(loaded) < lo or len(loaded) > hi:
        raise HTTPException(400, f"This tool needs {lo}-{hi if hi < MAX_FILES_PER_REQUEST else 'many'} file(s)")
    def work():
        if multi:
            return t["fn"](loaded, opts)
        # batch mode: run the tool on each file independently
        return [r for item in loaded for r in t["fn"]([item], opts)]

    reserved = 0
    job_id = _job_id(request)
    waiter = None
    try:
        # run in a worker thread so one long job never freezes other visitors;
        # the semaphore caps how many jobs run at once, and HEAVY ensures only
        # one LibreOffice / OCR / pdf2docx conversion runs at a time.
        if plus_on and access is not None:
            reserved = len(loaded)
            if not plus.reserve(access["bucket"], reserved, access["limit"]):
                reserved = 0
                if access["paid"]:
                    raise _plus_error(
                        402,
                        "plus_limit",
                        "Today's Plus conversion limit is reached. Try again tomorrow.",
                    )
                raise _plus_error(
                    402,
                    "free_limit",
                    "Today's free conversions are used up. Unlock PagiTools Plus to continue.",
                )
            try:
                waiter = await asyncio.wait_for(
                    PLUS_QUEUE.acquire(job_id, access["paid"]),
                    timeout=plus.queue_wait_seconds(),
                )
            except asyncio.TimeoutError:
                raise _plus_error(
                    503,
                    "queue_timeout",
                    "The conversion queue is taking too long. Please try again in a minute.",
                )
        async with JOBS:
            if tool in HEAVY_TOOLS:
                async with HEAVY:
                    results = await asyncio.to_thread(work)
            else:
                results = await asyncio.to_thread(work)
    except HTTPException:
        if reserved and access is not None:
            plus.refund(access["bucket"], reserved)
        raise
    except JobConflict:
        if reserved and access is not None:
            plus.refund(access["bucket"], reserved)
        raise _plus_error(409, "job_conflict", "That conversion is already queued.")
    except QueueFull:
        if reserved and access is not None:
            plus.refund(access["bucket"], reserved)
        raise _plus_error(
            503,
            "queue_full",
            "The conversion queue is full. Please wait a minute and try again.",
        )
    except asyncio.CancelledError:
        if reserved and access is not None:
            plus.refund(access["bucket"], reserved)
        raise
    except ValueError as e:
        if reserved and access is not None:
            plus.refund(access["bucket"], reserved)
        raise HTTPException(400, str(e))
    except (pikepdf.PdfError, fitz.FileDataError, fitz.EmptyFileError):
        if reserved and access is not None:
            plus.refund(access["bucket"], reserved)
        raise HTTPException(400, "One of the files is not a valid PDF, or is damaged")
    except subprocess.TimeoutExpired:
        if reserved and access is not None:
            plus.refund(access["bucket"], reserved)
        log.exception("tool %s timed out", tool)
        raise HTTPException(504, "The conversion timed out")
    except subprocess.CalledProcessError:
        if reserved and access is not None:
            plus.refund(access["bucket"], reserved)
        log.exception("tool %s conversion failed", tool)
        raise HTTPException(500, "Conversion failed")
    except Exception:
        if reserved and access is not None:
            plus.refund(access["bucket"], reserved)
        log.exception("tool %s failed", tool)
        raise HTTPException(500, "The job failed")
    finally:
        if waiter is not None:
            await PLUS_QUEUE.release(waiter)
    record_usage(tool)
    extra = {}
    if plus_on and access is not None:
        extra["X-Plus-Remaining"] = str(plus.remaining(access["bucket"], access["limit"]))
        extra["X-Plus-Paid"] = "1" if access["paid"] else "0"
    if len(results) == 1:
        name, data = results[0]
        headers = _download_headers(name)
        headers.update(extra)
        return Response(data, media_type="application/octet-stream",
                        headers=headers)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        seen = {}
        for name, data in results:
            safe = sanitize_filename(name)
            seen[safe] = seen.get(safe, 0) + 1
            z.writestr(safe if seen[safe] == 1 else f"{seen[safe]}_{safe}", data)
    headers = _download_headers("result.zip")
    headers.update(extra)
    return Response(buf.getvalue(), media_type="application/zip",
                    headers=headers)


@app.post("/api/thumbs")
async def thumbs(file: UploadFile = File(...), password: str = Form(""), start: int = Form(0),
                 count: int = Form(48), width: int = Form(200)):
    import base64
    start = clamp_int(start, 0, 100000, 0)
    count = clamp_int(count, 1, 48, 48)
    width = clamp_int(width, 32, 400, 200)
    data = await read_upload_limited(file, min(MAX_BYTES, MAX_TOTAL_BYTES))
    try:
        async with JOBS:
            def work():
                doc = open_pdf(data, password)
                out = []
                for i in range(start, min(doc.page_count, start + count)):
                    pg = doc[i]
                    sc = max(0.05, width / max(pg.rect.width, 1))
                    pix = pg.get_pixmap(matrix=fitz.Matrix(sc, sc), alpha=False)
                    out.append("data:image/jpeg;base64," + base64.b64encode(pix.tobytes("jpeg", jpg_quality=62)).decode())
                return {"pages": doc.page_count, "start": start, "thumbs": out}
            return await asyncio.to_thread(work)
    except ValueError as e:
        raise HTTPException(401, str(e))
    except HTTPException:
        raise
    except Exception:
        log.exception("thumbnail render failed")
        raise HTTPException(400, "This file could not be read as a PDF")


class UsageEvent(BaseModel):
    tool: str = Field(min_length=1, max_length=40)


@app.post("/api/usage")
def usage_event(event: UsageEvent):
    """Anonymous count ping from the website. Stores tool name and day only."""
    tool = event.tool.strip()
    if tool not in TOOLS:
        raise HTTPException(400, "Unknown tool")
    record_usage(tool)
    return {"ok": True}


@app.get("/api/usage")
def usage_not_public():
    """Usage totals stay on the server. There is no public stats page."""
    raise HTTPException(404, "Not found")


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/plus")
def plus_config():
    """Public Plus configuration. enabled=false keeps the current free API."""
    return plus.public_config()


@app.get("/api/plus/status")
async def plus_status(request: Request):
    if not plus.enabled():
        return {"enabled": False}
    access = await asyncio.to_thread(_plus_access, request)
    license_info = access["license"]
    return {
        "enabled": True,
        "paid": access["paid"],
        "remaining": access["remaining"],
        "limit": access["limit"],
        "freeDaily": plus.free_daily(),
        "plusDaily": plus.paid_daily(),
        "license": license_info.get("reason") if access["key_present"] else "missing",
        "activationId": license_info.get("activation_id") or "",
    }


@app.get("/api/queue/{job_id}")
def queue_status(job_id: str):
    if not plus.enabled():
        raise HTTPException(404, "Not found")
    if not re.fullmatch(r"[A-Za-z0-9._-]{8,80}", job_id or ""):
        raise HTTPException(400, "Bad job id")
    return PLUS_QUEUE.snapshot(job_id)


@app.get("/edition.json")
def edition():
    """Desktop edition marker. Static hosting serves the browser file instead."""
    return {"mode": "server"}


@app.get("/api/capabilities")
def capabilities():
    import importlib.util
    return {"ocr": bool(shutil.which("tesseract") and shutil.which("ocrmypdf")),
            "office": bool(shutil.which("soffice") or shutil.which("libreoffice")),
            "word": importlib.util.find_spec("pdf2docx") is not None}


@app.exception_handler(Exception)
async def unhandled_error(request: Request, exc: Exception):
    if isinstance(exc, HTTPException):
        raise exc
    log.exception("unhandled error on %s", request.url.path)
    return JSONResponse({"detail": "The job failed"}, status_code=500)


@app.middleware("http")
async def no_cache(request, call_next):
    resp = await call_next(request)
    if not request.url.path.startswith("/api"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.middleware("http")
async def limit_request_body(request: Request, call_next):
    if request.method in ("POST", "PUT", "PATCH"):
        raw = request.headers.get("content-length")
        if raw:
            try:
                length = int(raw)
            except ValueError:
                return JSONResponse({"detail": "Invalid Content-Length"}, status_code=400)
            # Multipart overhead is small; reject anything clearly over the total cap.
            if length > MAX_TOTAL_BYTES + 1024 * 1024:
                return JSONResponse({"detail": "Upload too large"}, status_code=413)
    return await call_next(request)


@app.middleware("http")
async def rate_limit_jobs(request: Request, call_next):
    path = request.url.path
    if request.method == "POST" and (path.startswith("/api/run/") or path == "/api/thumbs"):
        if not LIMITER.allow(client_ip(request)):
            return JSONResponse(
                {"detail": "Too many requests"},
                status_code=429,
                headers={"Retry-After": "60"},
            )
    if (
        request.headers.get("x-license-key")
        and (
            (request.method == "GET" and path == "/api/plus/status")
            or (request.method == "POST" and path.startswith("/api/run/"))
        )
    ):
        if not LICENSE_LIMITER.allow(client_ip(request)):
            return JSONResponse(
                {"detail": "Too many license checks"},
                status_code=429,
                headers={"Retry-After": "60"},
            )
    if request.method == "POST" and path == "/api/usage":
        if not USAGE_LIMITER.allow(client_ip(request)):
            return JSONResponse(
                {"detail": "Too many requests"},
                status_code=429,
                headers={"Retry-After": "60"},
            )
    return await call_next(request)


# CORS is added last so it wraps the other middleware and still attaches
# headers to 413/429 responses.
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["X-Filename", "Content-Disposition", "X-Plus-Remaining", "X-Plus-Paid"],
)


ROOT = Path(__file__).resolve().parent.parent

# Serve the built Astro site when it exists, and fall back to the old
# hand-written frontend otherwise. The fallback matters during the migration
# and for anyone who clones the repo and runs run.bat without Node installed:
# they still get a working desktop edition, just the previous look.
_SITE_DIST = ROOT / "site" / "dist"
_LEGACY = ROOT / "frontend"

if (_SITE_DIST / "index.html").is_file():
    FRONT = _SITE_DIST
else:
    FRONT = _LEGACY
    print(
        "[info] site/dist not found, serving the legacy frontend/.\n"
        "       To build the current site: cd site && npm install && npm run build"
    )

app.mount("/", StaticFiles(directory=FRONT, html=True), name="site")
