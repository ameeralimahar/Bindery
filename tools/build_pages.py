"""Generate the static, search-friendly pages for PagiTools.

  python tools/build_pages.py                      # uses the default SITE_URL below
  python tools/build_pages.py https://example.com/ # your real address (needed for sitemap + canonical links)

Optional environment variables:  GOOGLE_VERIFY, BING_VERIFY  (the content value of the site-verification meta tags)

Writes into frontend/:  one landing page per browser tool, sitemap.xml, robots.txt,
and refreshes the shared <head> tags (icons, manifest, share previews) on the main pages.
Reads frontend/assets/tools.json, so run it again after changing tools.
"""
import datetime
import html
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import seo_content as C

ROOT = Path(__file__).resolve().parent.parent
FRONT = ROOT / "frontend"
SITE_URL = (sys.argv[1] if len(sys.argv) > 1 else "https://pagitools.com/").replace("http://", "https://", 1).rstrip("/") + "/"
# Search engines treat http:// and https:// as different pages, so always publish the https address (GitHub reports
# http:// until "Enforce HTTPS" is switched on).
if SITE_URL.startswith("http://") and not re.match(r"http://(localhost|127\.0\.0\.1)", SITE_URL):
    SITE_URL = "https://" + SITE_URL[len("http://"):]
TOOLS = json.loads((FRONT / "assets" / "tools.json").read_text(encoding="utf-8"))
E = html.escape

# slug, h1, meta description, intro, [(question, answer), ...]
COPY = {
 "merge": ("merge-pdf", "Merge PDF files", "Combine several PDFs into one file in your browser. Reorder files, add a bookmark per file. Nothing is uploaded.",
   "Join two or more PDFs into a single document. Drag files into the order you want, and PagiTools can add a bookmark for each original file so the merged PDF stays easy to navigate.",
   [("Is there a limit on how many files I can merge?", "No fixed limit. The merge runs on your own device, so the practical limit is your computer's memory."),
    ("Are my files uploaded anywhere?", "No. The merge happens inside your browser with WebAssembly, so your documents never leave your device.")]),
 "split": ("split-pdf", "Split a PDF", "Split a PDF by page ranges, every N pages, bookmarks or maximum file size. Runs in your browser, nothing is uploaded.",
   "Cut one PDF into several. Choose exact ranges like 1-3;4-6, a fixed number of pages per file, one file per bookmark, or let PagiTools keep every part under a size limit.",
   [("How do I split by file size?", "Choose the size mode and enter a maximum in megabytes. PagiTools adds pages to each part until the next page would push it over the limit."),
    ("What does the result look like?", "Several PDFs bundled in one ZIP file, named after your original with part numbers.")]),
 "organize": ("organize-pdf-pages", "Organize PDF pages", "Reorder, delete, duplicate, reverse or extract PDF pages with a visual page picker. Runs in your browser.",
   "See every page as a thumbnail, then click to pick pages or drag them into a new order. Extract a few pages, delete the rest, duplicate a page, or reverse the whole document.",
   [("Can I rearrange pages by dragging?", "Yes. Choose the reorder action and drag thumbnails into the order you want."),
    ("How do I remove only some pages?", "Pick the delete action, select the pages you want gone, and run it. PagiTools will not let you delete every page.")]),
 "rotate": ("rotate-pdf", "Rotate PDF pages", "Rotate all or selected PDF pages by 90, 180 or 270 degrees. Free, private, in your browser.",
   "Fix sideways scans by rotating the whole file or only the pages you pick. Rotation is stored in the PDF, so it stays correct in every viewer.",
   [("Can I rotate just one page?", "Yes. Enter a page list such as 3 or 2-5, or click pages in the picker."),
    ("Does rotating reduce quality?", "No. The pages are not re-rendered; only their orientation setting changes.")]),
 "crop": ("crop-pdf", "Crop PDF margins", "Trim margins from PDF pages by entering the amount to remove from each side. Runs in your browser.",
   "Cut away white borders or scanner edges. Enter how many points to remove from the top, right, bottom and left (72 points is one inch), and apply it to all pages or a selection.",
   [("What unit are the margins in?", "Points. There are 72 points in an inch, so 36 removes half an inch."),
    ("Is the cropped content deleted?", "The page is trimmed visually. The original content stays in the file, outside the visible area.")]),
 "compress": ("compress-pdf", "Compress a PDF", "Make a PDF smaller by downsampling and recompressing its images. Choose a preset or set quality yourself. Runs in your browser.",
   "Shrink scanned or image-heavy PDFs for email and uploads. Pick low, medium or high compression, or set a custom image size and JPEG quality. If compression would not help, you get your original file back instead of a bigger one.",
   [("Why did my PDF barely shrink?", "Text-only PDFs are already small. Compression mostly helps files full of photos or scans; try the high preset or a lower custom quality."),
    ("Will text still be searchable?", "Yes. Only images are recompressed; text and fonts are untouched.")]),
 "ocr": ("ocr-pdf", "OCR a scanned PDF", "Make scanned PDFs searchable and selectable with OCR in your browser. Text stays on your device.",
   "Turn image-only scans into PDFs you can search and copy from. PagiTools adds an invisible text layer over each scanned page and leaves pages that already contain text alone.",
   [("Which languages are supported?", "English by default. Enter other Tesseract language codes, such as deu or fra, in the language option."),
    ("Is my document sent to an OCR service?", "No. Recognition runs in your browser. The first use downloads the OCR engine and language data; your pages are not uploaded.")]),
 "pdf_to_images": ("pdf-to-images", "Convert PDF to images", "Convert PDF pages to PNG or JPG images at the resolution you choose. Runs in your browser.",
   "Export pages as pictures. Choose PNG or JPG, set the resolution in DPI, and convert all pages or just the ones you pick. Multiple pages are delivered together in a ZIP.",
   [("What resolution should I choose?", "150 DPI suits screens; 300 DPI suits printing. Higher values make larger images."),
    ("Which is better, PNG or JPG?", "PNG is lossless and suits text and diagrams; JPG is smaller and suits photos.")]),
 "images_to_pdf": ("images-to-pdf", "Convert images to PDF", "Combine JPG, PNG and other images into one PDF. Choose page size, margins and order. Runs in your browser.",
   "Turn photos or scans into a single PDF. Keep each image at its natural size, or place them on A4 or Letter pages with margins, sorted in upload order or by file name.",
   [("Which image formats work?", "JPG and PNG directly, and other formats your browser can display, such as WebP, are converted automatically."),
    ("Can I change the order?", "Yes. Reorder the files in the tray, or choose to sort by file name.")]),
 "pdf_to_text": ("pdf-to-text", "Extract text from a PDF", "Extract the text of a PDF as plain text, HTML or JSON. Runs in your browser, nothing is uploaded.",
   "Pull the text out of a PDF for editing or analysis. Choose plain text, HTML with layout, or structured JSON, for all pages or a selection.",
   [("Why is the output empty?", "The PDF is probably a scan with no text layer. Run OCR first, then extract the text."),
    ("Does it keep the layout?", "Plain text keeps line breaks and spacing. HTML and JSON keep more positional detail.")]),
 "watermark": ("watermark-pdf", "Add a watermark to a PDF", "Stamp text such as CONFIDENTIAL or DRAFT on PDF pages. Control angle, opacity, tiling and layer. Runs in your browser.",
   "Add a diagonal stamp or tile your text across the page. Set colour, size, angle and transparency, and place it over or under the existing content.",
   [("Can the watermark go behind the text?", "Yes. Choose the under layer so page content draws on top of the watermark."),
    ("Can I watermark only some pages?", "Yes. Enter a page list such as 1-3,7 in the Pages option.")]),
 "page_numbers": ("add-page-numbers-to-pdf", "Add page numbers to a PDF", "Add page numbers to a PDF with your own format, start number, size and position. Runs in your browser.",
   "Number every page, or just a selection. Use a format like {n} / {total}, choose any of six positions, and start counting from any number.",
   [("What can I put in the format?", "Use {n} for the page number and {total} for the page count, plus any text, for example Page {n} of {total}."),
    ("Does it work on rotated pages?", "Yes. Numbers are placed where the page appears after rotation.")]),
 "metadata": ("edit-pdf-metadata", "Edit PDF metadata", "Change a PDF's title, author, subject and keywords, or strip all metadata. Runs in your browser.",
   "Set the document properties that viewers and search engines show, or remove them completely before sharing a file.",
   [("What does removing metadata do?", "It clears the title, author, subject, keywords, creator and producer fields and the embedded XMP block."),
    ("Is the content changed?", "No. Only the document information is edited.")]),
 "protect": ("protect-pdf", "Password-protect a PDF", "Encrypt a PDF with AES-256 and control printing, copying and editing. Runs in your browser.",
   "Lock a PDF with an open password and a separate owner password. Choose whether people can print, copy text or edit the document.",
   [("Which encryption is used?", "AES-256, the strongest standard PDF encryption."),
    ("What if I forget the password?", "It cannot be recovered. Keep a copy of the original and store the password safely.")]),
 "unlock": ("unlock-pdf", "Unlock a PDF", "Remove the password from a PDF you own. Enter the current password and save an unprotected copy. Runs in your browser.",
   "Remove encryption so the file opens without a password. You must know the current password; PagiTools does not crack passwords.",
   [("Can you unlock a PDF if I forgot the password?", "No. PagiTools only removes a password you can supply."),
    ("Does unlocking change the content?", "No. The pages are copied into a new, unencrypted file.")]),
 "redact": ("redact-pdf", "Redact a PDF", "Permanently remove text from a PDF using search terms, regular expressions or presets for emails and phone numbers. Runs in your browser.",
   "Black out sensitive information and delete the underlying text, so it cannot be selected or copied. Search for exact words, use regular expressions, or use presets for emails, phone numbers, SSNs and card numbers.",
   [("Is redaction permanent?", "Yes. The matching text is removed from the file, not just covered by a box."),
    ("Does it work on scanned PDFs?", "Only after OCR. A scan has no text to search, so run OCR first.")]),
 "compare": ("compare-pdf", "Compare two PDFs", "Compare the text of two PDF files and see added and removed lines side by side. Runs in your browser.",
   "Find what changed between two versions of a document. PagiTools extracts the text of both files and shows a side-by-side line comparison.",
   [("Does it compare layout or images?", "No, only text. Formatting and image changes are not detected."),
    ("How do I read the result?", "Green lines are only in the second file; pink lines are only in the first.")]),
 "repair": ("repair-pdf", "Repair a damaged PDF", "Fix PDFs that will not open or show errors by rebuilding their internal structure. Runs in your browser.",
   "Recover a PDF with a broken cross-reference table or truncated end. PagiTools re-reads the file, rebuilds its structure and saves a clean copy. A stronger rebuild mode copies each page into a fresh document.",
   [("Can every damaged PDF be repaired?", "No. If the page data itself is missing, that content cannot be recovered."),
    ("What does rebuild mode do?", "It copies the pages into a new file. It fixes more problems but drops bookmarks and form fields.")]),
 "extract_images": ("extract-images-from-pdf", "Extract images from a PDF", "Save every picture inside a PDF as its own JPG or PNG file. Runs in your browser.",
   "Pull out the original embedded images. JPEGs are saved exactly as stored in the PDF with no quality loss, and other images are saved as PNG.",
   [("Will extracted JPEGs lose quality?", "No. Original JPEG data is copied byte for byte."),
    ("Why are small images missing?", "Images under the minimum size, 50 pixels by default, are skipped. Lower the setting to include them.")]),
 "remove_blank": ("remove-blank-pages-from-pdf", "Remove blank pages from a PDF", "Detect and delete empty pages, such as the backs of single-sided scans. Runs in your browser.",
   "Clean up scanned documents by dropping pages with no meaningful content. Choose how sensitive detection is, so faint scanner noise can count as blank or not.",
   [("What counts as blank?", "A page with almost no text and almost no dark pixels. Pages with real text are always kept."),
    ("It removed too little. What now?", "Raise the sensitivity so faint specks and shadows are ignored.")]),
 "booklet": ("make-pdf-booklet", "Reorder a PDF for booklet printing", "Reorder PDF pages so they print as a folded booklet. Left or right binding. Runs in your browser.",
   "Print a booklet from any PDF. PagiTools pads the page count to a multiple of four and reorders the pages so that, printed double-sided with two pages per sheet and folded, they read in order.",
   [("How do I print the result?", "Print double-sided, two pages per sheet, flipping on the short edge, then fold the stack in half."),
    ("What is right binding for?", "Right-to-left languages, where the spine is on the right.")]),
}
SKIP = {"pdf_to_word", "office_to_pdf"}          # desktop-only, no landing page
TODAY = datetime.date.today().isoformat()
OG_IMAGE = "assets/og-image.png"

ICON_HEAD = """<link rel="icon" href="assets/favicon.svg" type="image/svg+xml">
<link rel="icon" href="assets/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="assets/apple-touch-icon.png">
<link rel="manifest" href="manifest.webmanifest">
<meta name="theme-color" content="#2332FF">"""
FONTS = """<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Anybody:wdth,wght@50..150,100..900&family=Hanken+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet" media="print" onload="this.media='all'">"""
WARNINGS = []


def verify_tags():
    out = ""
    if os.environ.get("GOOGLE_VERIFY"):
        out += '<meta name="google-site-verification" content="' + E(os.environ["GOOGLE_VERIFY"], quote=True) + '">\n'
    if os.environ.get("BING_VERIFY"):
        out += '<meta name="msvalidate.01" content="' + E(os.environ["BING_VERIFY"], quote=True) + '">\n'
    return out


def fit_title(h1, suffix_long=" - free, private, in your browser | PagiTools"):
    for t in (h1 + suffix_long, h1 + " - free and private | PagiTools", h1 + " | PagiTools"):
        if len(t) <= 62:
            return t
    return h1 + " | PagiTools"


def share_tags(title, desc, path):
    url = SITE_URL + path
    img = SITE_URL + OG_IMAGE
    if len(desc) > 160 or len(desc) < 70:
        WARNINGS.append(f"{path}: description is {len(desc)} chars (aim for 70-160)")
    if len(title) > 65:
        WARNINGS.append(f"{path}: title is {len(title)} chars (aim for under 65)")
    q = lambda v: E(v, quote=True)
    return (f'<meta name="description" content="{q(desc)}">\n'
            f'<meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1">\n'
            f'<link rel="canonical" href="{url}">\n'
            f'<meta property="og:type" content="website"><meta property="og:site_name" content="PagiTools"><meta property="og:locale" content="en_US">\n'
            f'<meta property="og:title" content="{q(title)}"><meta property="og:description" content="{q(desc)}">\n'
            f'<meta property="og:url" content="{url}"><meta property="og:image" content="{img}">\n'
            f'<meta property="og:image:secure_url" content="{img}"><meta property="og:image:type" content="image/png">\n'
            f'<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="PagiTools — Free PDF and image tools that run in your browser">\n'
            f'<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="{q(title)}"><meta name="twitter:description" content="{q(desc)}"><meta name="twitter:image" content="{img}"><meta name="twitter:image:alt" content="PagiTools — Free PDF and image tools that run in your browser">\n'
            + verify_tags())


def ld(data):
    return '<script type="application/ld+json">' + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "</script>"


def crumbs(items):
    return {"@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": i + 1, "name": n, "item": SITE_URL + u} for i, (n, u) in enumerate(items)]}


ORG = {"@type": "Organization", "@id": SITE_URL + "#org", "name": "PagiTools", "url": SITE_URL, "logo": SITE_URL + "assets/icon-512.png",
       "description": C.ENTITY, "sameAs": [C.REPO]}
SITE = {"@type": "WebSite", "@id": SITE_URL + "#site", "name": "PagiTools", "url": SITE_URL, "description": C.TAGLINE + ".", "publisher": {"@id": SITE_URL + "#org"}, "inLanguage": "en"}


def faq_ld(pairs):
    return {"@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in pairs]}


def faq_html(pairs, cls="lp-faq", title="Questions"):
    return f'<section class="{cls}" aria-labelledby="faq"><h2 id="faq">{title}</h2>' + "".join(
        f"<details><summary>{E(q)}</summary><p>{E(a)}</p></details>" for q, a in pairs) + "</section>"


def shell(title, desc, path, body, graph, active="tools", main_cls="wrap lp"):
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{E(title)}</title>
{share_tags(title, desc, path)}
{ICON_HEAD}
{FONTS}
<link rel="stylesheet" href="assets/style.css">
{ld({"@context": "https://schema.org", "@graph": graph})}
<script src="assets/engine.js" defer></script>
<script src="assets/app.js" defer></script>
<script>addEventListener("DOMContentLoaded",()=>B.chrome("{active}"))</script>
</head>
<body>
<div id="site-header"></div>
<main class="{main_cls}">
{body}
</main>
<div id="site-footer"></div>
</body>
</html>
"""


def slug_of(tid):
    return COPY[tid][0]


def tool_page(tid, t):
    slug, h1, desc, intro, faq = COPY[tid]
    title = fit_title(h1)
    page = slug + ".html"
    related = [x for x in TOOLS.values() if x["group"] == t["group"] and x["id"] != tid and x["id"] in COPY][:4]
    opts = [o for o in t["opts"] if o["name"] != "password"]
    plural = bool(t.get("multi"))
    steps = [("Add your file" + ("s" if plural else ""), "Drop " + ("them" if plural else "it") + " onto the page or click to choose."),
             ("Choose your options", "Set what you need, or keep the defaults." if opts else "This tool needs no settings."),
             (t["title"], "Click the button. It runs on your device, so there is no upload to wait for."),
             ("Download the result", "Preview it, then download it.")]
    all_faq = list(faq) + [
        (f"Is {h1.lower()} free to use?", "Yes. PagiTools is free, with no account, no watermark and no limit on the number of files."),
        (f"Can I do this on my phone?", "Yes, on a modern phone browser. Very large files can be slow because everything runs on the device itself."),
    ]
    tips = C.TIPS.get(tid, "")
    guides = [(g, C.ARTICLES[g]["title"]) for g in C.TOOL_GUIDES.get(tid, [])]
    summary = f"{h1} on PagiTools: {desc[0].lower() + desc[1:]}" if False else f"{intro.split('. ')[0].rstrip('.')}. It runs entirely in your browser, so your files are not uploaded."
    graph = [ORG, SITE,
             {"@type": "WebPage", "@id": SITE_URL + page + "#page", "url": SITE_URL + page, "name": title, "description": desc, "isPartOf": {"@id": SITE_URL + "#site"}, "breadcrumb": {"@id": SITE_URL + page + "#crumbs"}, "inLanguage": "en", "dateModified": TODAY},
             dict(crumbs([("PagiTools", "index.html"), ("All tools", "tools.html"), (h1, page)]), **{"@id": SITE_URL + page + "#crumbs"}),
             {"@type": "WebApplication", "name": "PagiTools - " + h1, "url": SITE_URL + page, "applicationCategory": "UtilitiesApplication", "operatingSystem": "Any (web browser)",
              "browserRequirements": "Requires JavaScript and WebAssembly", "isAccessibleForFree": True, "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
              "description": desc, "publisher": {"@id": SITE_URL + "#org"}, "featureList": [o["label"] for o in opts][:10] or [h1]},
             {"@type": "HowTo", "name": h1, "step": [{"@type": "HowToStep", "position": i + 1, "name": n, "text": x} for i, (n, x) in enumerate(steps)]},
             faq_ld(all_faq)]
    opt_rows = "".join(f"<li><b>{E(o['label'])}</b>{(' - ' + E(o['help'])) if o.get('help') else ''}</li>" for o in opts)
    body = f"""  <nav class="crumbs" aria-label="Breadcrumb"><a href="index.html">PagiTools</a> <span>/</span> <a href="tools.html">All tools</a> <span>/</span> <span aria-current="page">{E(h1)}</span></nav>
  <div class="page-head">
    <h1>{E(h1)}</h1>
    <p class="answer">{E(summary)}</p>
    <p>{E(intro)}</p>
    <p style="margin-top:1.6rem"><a class="btn blue" href="tool.html?id={tid}">{E(t['title'])} now</a></p>
  </div>
  <div class="lp-cols">
    <section aria-labelledby="how"><h2 id="how">How to {E(h1[0].lower() + h1[1:])}</h2>
      <ol class="steps">{''.join(f'<li><span><b>{E(n)}.</b> {E(x)}</span></li>' for n, x in steps)}</ol></section>
    <section aria-labelledby="opts"><h2 id="opts">Options you control</h2>
      {f'<ul class="opt-list">{opt_rows}</ul>' if opt_rows else '<p>This tool needs no settings.</p>'}</section>
  </div>
  <section class="lp-facts" aria-labelledby="facts"><h2 id="facts">At a glance</h2>
    <dl><div><dt>Price</dt><dd>Free, no account</dd></div><div><dt>Where it runs</dt><dd>Your browser, using WebAssembly</dd></div><div><dt>Files uploaded</dt><dd>None</dd></div><div><dt>Works offline</dt><dd>Yes, after your first visit</dd></div><div><dt>Limits</dt><dd>Your device's memory; no page or file-count caps</dd></div></dl>
    {f'<p class="tip"><b>Tip.</b> {E(tips)}</p>' if tips else ''}
  </section>
  {faq_html(all_faq)}
  {''.join(f'<p class="lp-guide">Read the guide: <a href="{g}.html">{E(tt)}</a></p>' for g, tt in guides)}
  <section class="lp-related" aria-labelledby="more"><h2 id="more">More tools</h2>
    <p>{' '.join(f'<a class="chip-link" href="{slug_of(r["id"])}.html">{E(COPY[r["id"]][1])}</a>' for r in related)} <a class="chip-link" href="tools.html">All tools</a></p></section>"""
    return shell(title, desc, page, body, graph)


def article_page(slug, a):
    page = slug + ".html"
    graph = [ORG, SITE,
             dict(crumbs([("PagiTools", "index.html"), ("Guides", "guides.html"), (a["title"], page)]), **{"@id": SITE_URL + page + "#crumbs"}),
             {"@type": "Article", "headline": a["title"], "description": a["desc"], "datePublished": C.PUBLISHED, "dateModified": TODAY, "inLanguage": "en",
              "mainEntityOfPage": SITE_URL + page, "image": SITE_URL + OG_IMAGE, "author": {"@id": SITE_URL + "#org"}, "publisher": {"@id": SITE_URL + "#org"}}]
    tools = " ".join(f'<a class="chip-link" href="{slug_of(t)}.html">{E(COPY[t][1])}</a>' for t in a["tools"])
    body = f"""  <nav class="crumbs" aria-label="Breadcrumb"><a href="index.html">PagiTools</a> <span>/</span> <a href="guides.html">Guides</a> <span>/</span> <span aria-current="page">{E(a['title'])}</span></nav>
  <article class="prose">
    <header class="page-head"><h1>{E(a['title'])}</h1><p class="answer">{E(a['summary'])}</p><p class="meta">Updated {TODAY}</p></header>
    {a['body']}
    <section class="lp-related"><h2>Tools used in this guide</h2><p>{tools}</p></section>
  </article>"""
    return shell(a["title"] + " | PagiTools", a["desc"], page, body, graph, active="guides")


def simple_page(path, h1, title, desc, content, kind="WebPage", extra=None):
    graph = [ORG, SITE, dict(crumbs([("PagiTools", "index.html"), (h1, path)]), **{"@id": SITE_URL + path + "#crumbs"}),
             {"@type": kind, "name": h1, "url": SITE_URL + path, "description": desc, "isPartOf": {"@id": SITE_URL + "#site"}, "inLanguage": "en", "dateModified": TODAY}] + (extra or [])
    body = f"""  <nav class="crumbs" aria-label="Breadcrumb"><a href="index.html">PagiTools</a> <span>/</span> <span aria-current="page">{E(h1)}</span></nav>
  <article class="prose"><header class="page-head"><h1>{E(h1)}</h1></header>{content}</article>"""
    return shell(title, desc, path, body, graph, active="")


def guides_hub():
    cards = "".join(f'<li><a href="{s}.html"><b>{E(a["title"])}</b></a><span>{E(a["desc"])}</span></li>' for s, a in C.ARTICLES.items())
    tools = " ".join(f'<a class="chip-link" href="{COPY[i][0]}.html">{E(COPY[i][1])}</a>' for i in TOOLS if i in COPY)
    content = f'<p class="answer">Practical, plain-language guides to common PDF jobs, written for people who want to do them privately.</p><ul class="cards">{cards}</ul><h2>Every tool</h2><p>{tools}</p>'
    items = [{"@type": "ListItem", "position": i + 1, "url": SITE_URL + s + ".html", "name": a["title"]} for i, (s, a) in enumerate(C.ARTICLES.items())]
    return simple_page("guides.html", "PDF guides", "PDF guides: merge, redact, compress and print | PagiTools",
                       "Plain-language PDF guides: merge without uploading, redact properly, compress for email and print a booklet. Free and private.", content,
                       kind="CollectionPage", extra=[{"@type": "ItemList", "itemListElement": items}])


def home_block():
    tools = " ".join(f'<a class="chip-link" href="{COPY[i][0]}.html">{E(COPY[i][1])}</a>' for i in TOOLS if i in COPY)
    arts = " ".join(f'<a class="chip-link" href="{s}.html">{E(a["title"])}</a>' for s, a in C.ARTICLES.items())
    return (f'<!--seo-home--><section class="wrap seo-home" aria-labelledby="whatis"><h2 id="whatis">What is PagiTools?</h2><p class="answer">{E(C.ENTITY)}</p>'
            f'{faq_html(C.HOME_FAQ, "lp-faq", "Common questions")}'
            f'<nav class="guides" aria-label="Tool guides"><h2>PDF tools</h2><p>{tools}</p><h2>Guides</h2><p>{arts} <a class="chip-link" href="guides.html">All guides</a> '
            f'<a class="chip-link" href="about.html">About</a> <a class="chip-link" href="privacy.html">Privacy</a></p></nav></section><!--/seo-home-->')


def refresh_head(path, title, desc, graph=None, noindex=False):
    f = FRONT / path
    s = f.read_text(encoding="utf-8")
    if noindex:
        extra = '<meta name="description" content="' + E(desc, quote=True) + '">\n<meta name="robots" content="noindex,follow">'
    else:
        extra = share_tags(title, desc, path)
    block = "<!--head-->\n<title>" + E(title) + "</title>\n" + extra + "\n" + ICON_HEAD + "\n" + (ld({"@context": "https://schema.org", "@graph": graph}) + "\n" if graph else "") + "<!--/head-->"
    if "<!--head-->" in s:
        s = re.sub(r"<!--head-->.*?<!--/head-->", lambda m: block, s, flags=re.S)
    else:
        s = re.sub(r"<title>.*?</title>\s*", "", s, count=1, flags=re.S)
        s = re.sub(r'<meta name="description"[^>]*>\s*', "", s, count=1)
        s = re.sub(r'(<meta name="viewport"[^>]*>)', lambda m: m.group(1) + "\n" + block, s, count=1)
    f.write_text(s, encoding="utf-8")


def inject(path, marker, block):
    f = FRONT / path
    s = f.read_text(encoding="utf-8")
    pat = re.compile(r"<!--%s-->.*?<!--/%s-->" % (marker, marker), re.S)
    if pat.search(s):
        s = pat.sub(lambda m: block, s)
    else:
        s = s.replace('<div id="site-footer"></div>', block + '\n<div id="site-footer"></div>', 1)
    f.write_text(s, encoding="utf-8")


def to_text(h):
    h = re.sub(r"<(script|style).*?</\1>", "", h, flags=re.S)
    h = re.sub(r"</(p|li|h\d|div|tr|details|summary)>", "\n", h)
    h = re.sub(r"<li[^>]*>", "- ", h)
    h = re.sub(r"<[^>]+>", "", h)
    return re.sub(r"\n{3,}", "\n\n", html.unescape(h)).strip()


def llms_files(tool_ids):
    lines = ["# PagiTools", "", "> " + C.ENTITY, "",
             "Key facts: free; no account; no file uploads (processing happens in the browser with WebAssembly); works offline after the first visit; "
             "desktop edition adds PDF to Word and Office to PDF. Source code: " + C.REPO, "", "## PDF tools"]
    for i in tool_ids:
        lines.append(f"- [{COPY[i][1]}]({SITE_URL}{COPY[i][0]}.html): {COPY[i][2]}")
    lines += ["", "## Guides"] + [f"- [{a['title']}]({SITE_URL}{s}.html): {a['desc']}" for s, a in C.ARTICLES.items()]
    lines += ["", "## About", f"- [About PagiTools]({SITE_URL}about.html): what it is, why it exists and how it works",
              f"- [Privacy]({SITE_URL}privacy.html): exactly what does and does not leave your device",
              f"- [Guide]({SITE_URL}guide.html): page-range syntax and option reference", ""]
    (FRONT / "llms.txt").write_text("\n".join(lines), encoding="utf-8")
    full = ["# PagiTools - full content", "", C.ENTITY, ""]
    for i in tool_ids:
        slug, h1, desc, intro, faq = COPY[i]
        full += [f"## {h1}", f"URL: {SITE_URL}{slug}.html", intro, ""]
        if C.TIPS.get(i):
            full += ["Tip: " + C.TIPS[i], ""]
        for q, a in faq:
            full += [f"Q: {q}", f"A: {a}", ""]
    for s, a in C.ARTICLES.items():
        full += [f"## {a['title']}", f"URL: {SITE_URL}{s}.html", a["summary"], "", to_text(a["body"]), ""]
    full += ["## Frequently asked questions"]
    for q, a in C.HOME_FAQ:
        full += [f"Q: {q}", f"A: {a}", ""]
    (FRONT / "llms-full.txt").write_text("\n".join(full), encoding="utf-8")


AI_BOTS = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-SearchBot", "Claude-User", "PerplexityBot", "Perplexity-User",
           "Google-Extended", "Applebot-Extended", "Bingbot", "Googlebot"]


def main():
    tool_ids = [i for i in TOOLS if i not in SKIP]
    made = []
    for tid in tool_ids:
        if tid not in COPY:
            raise SystemExit(f"No landing-page copy for tool '{tid}'. Add it to COPY in tools/build_pages.py")
        (FRONT / f"{COPY[tid][0]}.html").write_text(tool_page(tid, TOOLS[tid]), encoding="utf-8")
        made.append(COPY[tid][0] + ".html")
    for s, a in C.ARTICLES.items():
        (FRONT / f"{s}.html").write_text(article_page(s, a), encoding="utf-8"); made.append(s + ".html")
    (FRONT / "guides.html").write_text(guides_hub(), encoding="utf-8"); made.append("guides.html")
    (FRONT / "about.html").write_text(simple_page("about.html", "About PagiTools", "About PagiTools - free private PDF tools",
        "PagiTools is a free PDF toolkit that runs in your browser. Learn why it exists, how it works and how your files stay on your device.", C.ABOUT, "AboutPage"), encoding="utf-8"); made.append("about.html")
    (FRONT / "privacy.html").write_text(simple_page("privacy.html", "Privacy", "Privacy - PagiTools does not upload your PDFs",
        "PagiTools processes PDFs in your browser and never uploads them. See exactly what is stored, which services are contacted and why.", C.PRIVACY), encoding="utf-8"); made.append("privacy.html")

    home_graph = [ORG, SITE,
        {"@type": "SoftwareApplication", "name": "PagiTools", "url": SITE_URL, "applicationCategory": "UtilitiesApplication", "operatingSystem": "Any (web browser)",
         "browserRequirements": "Requires JavaScript and WebAssembly", "isAccessibleForFree": True, "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
         "description": C.ENTITY, "publisher": {"@id": SITE_URL + "#org"}, "image": SITE_URL + OG_IMAGE, "featureList": [COPY[i][1] for i in tool_ids]},
        faq_ld(C.HOME_FAQ)]
    refresh_head("index.html", "PagiTools - free PDF tools in your browser", "Merge, split, compress, redact, OCR and convert PDFs in your browser with every setting exposed. Free, private, nothing uploaded.", home_graph)
    refresh_head("tools.html", "All PDF tools - PagiTools", "Browse every PagiTools PDF tool: merge, split, organize, compress, OCR, redact, protect, convert and more. All free and private in your browser.",
                 [ORG, SITE, {"@type": "CollectionPage", "name": "All PDF tools", "url": SITE_URL + "tools.html", "isPartOf": {"@id": SITE_URL + "#site"},
                              "mainEntity": {"@type": "ItemList", "itemListElement": [{"@type": "ListItem", "position": n + 1, "url": SITE_URL + COPY[i][0] + ".html", "name": COPY[i][1]} for n, i in enumerate(tool_ids)]}}])
    refresh_head("guide.html", "Guide: page ranges, options and privacy - PagiTools", "How PagiTools' page ranges and options work, plus privacy, offline use and the desktop edition.", [ORG, SITE])
    refresh_head("tool.html", "Workspace - PagiTools", "Run any PagiTools PDF tool in your browser.", noindex=True)
    refresh_head("404.html", "Page not found - PagiTools", "That page is not in this document.", noindex=True)
    inject("index.html", "seo-home", home_block())
    inject("tools.html", "guides", '<!--guides--><nav class="wrap guides" aria-label="Tool guides"><h2>Guides</h2><p>' + " ".join(
        f'<a class="chip-link" href="{s}.html">{E(a["title"])}</a>' for s, a in C.ARTICLES.items()) + ' <a class="chip-link" href="guides.html">All guides</a></p></nav><!--/guides-->')

    pages = ["index.html", "tools.html", "guides.html", "guide.html", "about.html", "privacy.html"] + [p for p in made if p not in ("guides.html", "about.html", "privacy.html")]
    prio = lambda p: "1.0" if p == "index.html" else "0.9" if p in ("tools.html",) else "0.8" if p.endswith("-pdf.html") or p.startswith("how-to") else "0.5"
    (FRONT / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
        "".join(f"  <url><loc>{SITE_URL}{p}</loc><lastmod>{TODAY}</lastmod></url>\n" for p in pages) + "</urlset>\n", encoding="utf-8")
    robots = ["# PagiTools welcomes search engines and AI assistants. Remove a block below to opt a crawler out.", "User-agent: *", "Allow: /", ""]
    for b in AI_BOTS:
        robots += [f"User-agent: {b}", "Allow: /", ""]
    robots += [f"Sitemap: {SITE_URL}sitemap.xml", ""]
    (FRONT / "robots.txt").write_text("\n".join(robots), encoding="utf-8")
    llms_files(tool_ids)
    print(f"Built {len(made)} pages (+ sitemap, robots.txt, llms.txt, llms-full.txt) for {SITE_URL}")
    for w in WARNINGS:
        print("  warning:", w)


if __name__ == "__main__":
    main()
