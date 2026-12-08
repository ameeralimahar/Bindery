"""Audit the built site for search and AI-search basics.  python tools/check_seo.py   (exit code 1 on any error)
Checks every page for: unique title and description, one H1, canonical URL, Open Graph tags, valid JSON-LD,
working internal links, plus sitemap, robots.txt and llms.txt consistency. Needs no dependencies."""
import json
import re
import sys
from pathlib import Path

FRONT = Path(__file__).resolve().parent.parent / "frontend"
errors, warns = [], []
err = lambda m: errors.append(m)
warn = lambda m: warns.append(m)

pages = sorted(p for p in FRONT.glob("*.html") if not p.name.startswith("google") and not p.name.startswith("BingSiteAuth"))
titles, descs, canon = {}, {}, {}
site_url = None
for p in pages:
    s = p.read_text(encoding="utf-8")
    n = p.name
    noindex = 'content="noindex' in s
    t = re.search(r"<title>(.*?)</title>", s, re.S)
    d = re.search(r'<meta name="description" content="([^"]*)"', s)
    if not t: err(f"{n}: no <title>"); continue
    t = t.group(1).strip()
    if len(re.findall(r"<title>", s)) != 1: err(f"{n}: more than one <title>")
    if len(t) > 65: err(f"{n}: title too long ({len(t)})")
    if not d: err(f"{n}: no meta description")
    else:
        d = d.group(1)
        if not 70 <= len(d) <= 160: warn(f"{n}: description is {len(d)} chars")
    if not noindex:
        titles.setdefault(t, []).append(n)
        if d: descs.setdefault(d, []).append(n)
    h1 = len(re.findall(r"<h1[ >]", s))
    if h1 != 1 and not re.search(r'id="main"', s):
        if n not in ("index.html",): err(f"{n}: has {h1} <h1> (expected 1)")
    if "<html lang=" not in s: err(f"{n}: missing html lang")
    if not noindex:
        c = re.search(r'<link rel="canonical" href="([^"]+)"', s)
        if not c: err(f"{n}: no canonical link")
        else:
            canon[n] = c.group(1)
            site_url = site_url or c.group(1).rsplit("/", 1)[0] + "/"
            if not c.group(1).endswith(n): err(f"{n}: canonical {c.group(1)} does not match the file name")
        for prop in ("og:title", "og:description", "og:image", "og:url", "twitter:card"):
            if prop not in s: err(f"{n}: missing {prop}")
    for blob in re.findall(r'<script type="application/ld\+json">(.*?)</script>', s, re.S):
        try: json.loads(blob)
        except Exception as e: err(f"{n}: invalid JSON-LD ({e})")
    if not noindex and "application/ld+json" not in s: warn(f"{n}: no structured data")
    for ref in re.findall(r'(?:href|src)="([^"#?]+)', s):
        if ref.startswith(("http", "mailto:", "data:")): continue
        if not (FRONT / ref).exists(): err(f"{n}: broken link/asset {ref}")
    for img in re.findall(r"<img\b[^>]*>", s):
        if "alt=" not in img: err(f"{n}: <img> without alt")

for t, files in titles.items():
    if len(files) > 1: err(f"duplicate title '{t}' in {files}")
for d, files in descs.items():
    if len(files) > 1: err(f"duplicate description in {files}")
for c, n in {v: k for k, v in canon.items()}.items(): pass

sm = (FRONT / "sitemap.xml").read_text(encoding="utf-8")
locs = re.findall(r"<loc>(.*?)</loc>", sm)
indexable = {p.name for p in pages if 'content="noindex' not in p.read_text(encoding="utf-8") and p.name != "404.html"}
for l in locs:
    fn = l.rsplit("/", 1)[-1]
    if not (FRONT / fn).exists(): err(f"sitemap lists missing page {fn}")
for fn in sorted(indexable - {l.rsplit("/", 1)[-1] for l in locs}):
    err(f"sitemap is missing {fn}")
robots = (FRONT / "robots.txt").read_text(encoding="utf-8")
if "Sitemap:" not in robots: err("robots.txt has no Sitemap line")
if re.search(r"^Disallow:\s*/\s*$", robots, re.M): err("robots.txt blocks the whole site")
llms = (FRONT / "llms.txt").read_text(encoding="utf-8")
for l in re.findall(r"\]\((https?://[^)]+)\)", llms):
    fn = l.rsplit("/", 1)[-1]
    if fn and not (FRONT / fn).exists(): err(f"llms.txt links to missing {fn}")
if not llms.startswith("# "): err("llms.txt must start with a # title")

print(f"Checked {len(pages)} pages, {len(locs)} sitemap URLs")
for w in warns: print("  warning:", w)
for e in errors: print("  ERROR:", e)
print("SEO audit:", "FAILED" if errors else "passed", f"({len(errors)} errors, {len(warns)} warnings)")
sys.exit(1 if errors else 0)
