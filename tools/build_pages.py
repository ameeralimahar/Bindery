"""Generate the static, search-friendly pages for Bindery.

  python tools/build_pages.py                      # uses the default SITE_URL below
  python tools/build_pages.py https://example.com/ # your real address (needed for sitemap + canonical links)

Writes into frontend/:  one landing page per browser tool, sitemap.xml, robots.txt,
and refreshes the shared <head> tags (icons, manifest, share previews) on the main pages.
Reads frontend/assets/tools.json, so run it again after changing tools.
"""
import html
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FRONT = ROOT / "frontend"
SITE_URL = (sys.argv[1] if len(sys.argv) > 1 else "https://ameeralimahar-bindery.static.hf.space/").rstrip("/") + "/"
TOOLS = json.loads((FRONT / "assets" / "tools.json").read_text(encoding="utf-8"))
E = html.escape

# slug, h1, meta description, intro, [(question, answer), ...]
COPY = {
 "merge": ("merge-pdf", "Merge PDF files", "Combine several PDFs into one file in your browser. Reorder files, add a bookmark per file. Nothing is uploaded.",
   "Join two or more PDFs into a single document. Drag files into the order you want, and Bindery can add a bookmark for each original file so the merged PDF stays easy to navigate.",
   [("Is there a limit on how many files I can merge?", "No fixed limit. The merge runs on your own device, so the practical limit is your computer's memory."),
    ("Are my files uploaded anywhere?", "No. The merge happens inside your browser with WebAssembly, so your documents never leave your device.")]),
 "split": ("split-pdf", "Split a PDF", "Split a PDF by page ranges, every N pages, bookmarks or maximum file size. Runs in your browser, nothing is uploaded.",
   "Cut one PDF into several. Choose exact ranges like 1-3;4-6, a fixed number of pages per file, one file per bookmark, or let Bindery keep every part under a size limit.",
   [("How do I split by file size?", "Choose the size mode and enter a maximum in megabytes. Bindery adds pages to each part until the next page would push it over the limit."),
    ("What does the result look like?", "Several PDFs bundled in one ZIP file, named after your original with part numbers.")]),
 "organize": ("organize-pdf-pages", "Organize PDF pages", "Reorder, delete, duplicate, reverse or extract PDF pages with a visual page picker. Runs in your browser.",
   "See every page as a thumbnail, then click to pick pages or drag them into a new order. Extract a few pages, delete the rest, duplicate a page, or reverse the whole document.",
   [("Can I rearrange pages by dragging?", "Yes. Choose the reorder action and drag thumbnails into the order you want."),
    ("How do I remove only some pages?", "Pick the delete action, select the pages you want gone, and run it. Bindery will not let you delete every page.")]),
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
   "Turn image-only scans into PDFs you can search and copy from. Bindery adds an invisible text layer over each scanned page and leaves pages that already contain text alone.",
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
   "Remove encryption so the file opens without a password. You must know the current password; Bindery does not crack passwords.",
   [("Can you unlock a PDF if I forgot the password?", "No. Bindery only removes a password you can supply."),
    ("Does unlocking change the content?", "No. The pages are copied into a new, unencrypted file.")]),
 "redact": ("redact-pdf", "Redact a PDF", "Permanently remove text from a PDF using search terms, regular expressions or presets for emails and phone numbers. Runs in your browser.",
   "Black out sensitive information and delete the underlying text, so it cannot be selected or copied. Search for exact words, use regular expressions, or use presets for emails, phone numbers, SSNs and card numbers.",
   [("Is redaction permanent?", "Yes. The matching text is removed from the file, not just covered by a box."),
    ("Does it work on scanned PDFs?", "Only after OCR. A scan has no text to search, so run OCR first.")]),
 "compare": ("compare-pdf", "Compare two PDFs", "Compare the text of two PDF files and see added and removed lines side by side. Runs in your browser.",
   "Find what changed between two versions of a document. Bindery extracts the text of both files and shows a side-by-side line comparison.",
   [("Does it compare layout or images?", "No, only text. Formatting and image changes are not detected."),
    ("How do I read the result?", "Green lines are only in the second file; pink lines are only in the first.")]),
 "repair": ("repair-pdf", "Repair a damaged PDF", "Fix PDFs that will not open or show errors by rebuilding their internal structure. Runs in your browser.",
   "Recover a PDF with a broken cross-reference table or truncated end. Bindery re-reads the file, rebuilds its structure and saves a clean copy. A stronger rebuild mode copies each page into a fresh document.",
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
   "Print a booklet from any PDF. Bindery pads the page count to a multiple of four and reorders the pages so that, printed double-sided with two pages per sheet and folded, they read in order.",
   [("How do I print the result?", "Print double-sided, two pages per sheet, flipping on the short edge, then fold the stack in half."),
    ("What is right binding for?", "Right-to-left languages, where the spine is on the right.")]),
}
SKIP = {"pdf_to_word", "office_to_pdf"}          # desktop-only, no landing page

ICON_HEAD = """<link rel="icon" href="assets/favicon.svg" type="image/svg+xml">
<link rel="icon" href="assets/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="assets/apple-touch-icon.png">
<link rel="manifest" href="manifest.webmanifest">
<meta name="theme-color" content="#2332FF">"""
FONTS = """<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Anybody:wdth,wght@50..150,100..900&family=Hanken+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet" media="print" onload="this.media='all'">"""


def share_tags(title, desc, path, image="assets/icon-512.png"):
    url = SITE_URL + path
    return f"""<meta name="description" content="{E(desc, quote=True)}">
<link rel="canonical" href="{url}">
<meta property="og:type" content="website"><meta property="og:site_name" content="Bindery">
<meta property="og:title" content="{E(title, quote=True)}"><meta property="og:description" content="{E(desc, quote=True)}">
<meta property="og:url" content="{url}"><meta property="og:image" content="{SITE_URL}{image}">
<meta name="twitter:card" content="summary"><meta name="twitter:title" content="{E(title, quote=True)}"><meta name="twitter:description" content="{E(desc, quote=True)}">"""


def tool_page(tid, t):
    slug, h1, desc, intro, faq = COPY[tid]
    title = f"{h1} - free, private, in your browser | Bindery"
    related = [x for x in TOOLS.values() if x["group"] == t["group"] and x["id"] != tid and x["id"] in COPY][:4]
    opts = [o for o in t["opts"] if o["name"] != "password"]
    steps = ["Add your file" + ("s" if t.get("multi") else "") + ": drop " + ("them" if t.get("multi") else "it") + " onto the page or click to choose.",
             "Choose your options." if opts else "No options to set.",
             f"Click {t['title']}. It runs on your device, so there is no waiting for an upload.",
             "Preview the result and download it."]
    jsonld = {"@context": "https://schema.org", "@graph": [
        {"@type": "WebApplication", "name": f"Bindery - {h1}", "url": SITE_URL + slug + ".html", "applicationCategory": "UtilitiesApplication", "operatingSystem": "Any (web browser)", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}, "description": desc},
        {"@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq]}]}
    opt_rows = "".join(f"<li><b>{E(o['label'])}</b>{(' - ' + E(o['help'])) if o.get('help') else ''}</li>" for o in opts)
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{E(title)}</title>
{share_tags(title, desc, slug + '.html')}
{ICON_HEAD}
{FONTS}
<link rel="stylesheet" href="assets/style.css">
<script type="application/ld+json">{json.dumps(jsonld, ensure_ascii=False)}</script>
<script src="assets/engine.js" defer></script>
<script src="assets/app.js" defer></script>
<script>addEventListener("DOMContentLoaded",()=>B.chrome("tools"))</script>
</head>
<body>
<div id="site-header"></div>
<main class="wrap lp">
  <div class="page-head">
    <h1>{E(h1)}</h1>
    <p>{E(intro)}</p>
    <p style="margin-top:1.6rem"><a class="btn blue" href="tool.html?id={tid}">{E(t['title'])} now</a></p>
  </div>
  <div class="lp-cols">
    <section aria-labelledby="how"><h2 id="how">How it works</h2>
      <ol class="steps">{''.join(f'<li>{E(s)}</li>' for s in steps)}</ol></section>
    <section aria-labelledby="opts"><h2 id="opts">Options you control</h2>
      {f'<ul class="opt-list">{opt_rows}</ul>' if opt_rows else '<p>This tool needs no settings.</p>'}</section>
  </div>
  <section class="lp-faq" aria-labelledby="faq"><h2 id="faq">Questions</h2>
    {''.join(f'<details><summary>{E(q)}</summary><p>{E(a)}</p></details>' for q, a in faq)}
    <details><summary>Is it really private?</summary><p>Yes. Every step runs inside your browser using WebAssembly. Your files are not uploaded, and there is no account to create.</p></details>
  </section>
  <section class="lp-related" aria-labelledby="more"><h2 id="more">More tools</h2>
    <p>{' '.join(f'<a class="chip-link" href="{COPY[r["id"]][0]}.html">{E(COPY[r["id"]][1])}</a>' for r in related)} <a class="chip-link" href="tools.html">All tools</a></p></section>
</main>
<div id="site-footer"></div>
</body>
</html>
"""


def refresh_head(path, title, desc, noindex=False):
    """Replace the generated block between <!--head--> markers, inserting it after the viewport tag on first run."""
    f = FRONT / path
    s = f.read_text(encoding="utf-8")
    if noindex:
        extra = '<meta name="description" content="' + E(desc, quote=True) + '">\n<meta name="robots" content="noindex,follow">'
    else:
        extra = share_tags(title, desc, path)
    block = "<!--head-->\n<title>" + E(title) + "</title>\n" + extra + "\n" + ICON_HEAD + "\n<!--/head-->"
    if "<!--head-->" in s:
        s = re.sub(r"<!--head-->.*?<!--/head-->", lambda m: block, s, flags=re.S)
    else:   # first run: drop the hand-written title/description and insert the generated block after the viewport tag
        s = re.sub(r"<title>.*?</title>\s*", "", s, count=1, flags=re.S)
        s = re.sub(r'<meta name="description"[^>]*>\s*', "", s, count=1)
        s = re.sub(r'(<meta name="viewport"[^>]*>)', lambda m: m.group(1) + "\n" + block, s, count=1)
    f.write_text(s, encoding="utf-8")


def guides_block(kind):
    links = " ".join(f'<a class="chip-link" href="{COPY[i][0]}.html">{E(COPY[i][1])}</a>' for i in TOOLS if i in COPY)
    return f'<!--guides--><nav class="wrap guides" aria-label="Tool guides"><h2>Tool guides</h2><p>{links}</p></nav><!--/guides-->'


def main():
    made = []
    for tid, t in TOOLS.items():
        if tid in SKIP:
            continue
        if tid not in COPY:
            raise SystemExit(f"No landing-page copy for tool '{tid}'. Add it to COPY in tools/build_pages.py")
        (FRONT / f"{COPY[tid][0]}.html").write_text(tool_page(tid, t), encoding="utf-8")
        made.append(COPY[tid][0] + ".html")

    refresh_head("index.html", "Bindery - free PDF tools in your browser, every setting exposed",
                 "Merge, split, compress, redact, OCR and convert PDFs in your browser with the advanced options other sites hide. Nothing is uploaded.")
    refresh_head("tools.html", "All PDF tools - Bindery", "Browse every Bindery PDF tool: merge, split, organize, compress, OCR, redact, protect, convert and more. All run in your browser.")
    refresh_head("guide.html", "Guide: page ranges, options and privacy - Bindery", "How Bindery's page ranges and options work, plus privacy, offline use and the desktop edition.")
    refresh_head("tool.html", "Workspace - Bindery", "Run any Bindery PDF tool in your browser.", noindex=True)
    refresh_head("404.html", "Page not found - Bindery", "That page is not in this document.", noindex=True)

    for page in ("index.html", "tools.html"):                # crawlable links to every landing page
        f = FRONT / page
        s = f.read_text(encoding="utf-8")
        blk = guides_block(page)
        s = re.sub(r"<!--guides-->.*?<!--/guides-->", lambda m: blk, s, flags=re.S) if "<!--guides-->" in s else s.replace('<div id="site-footer"></div>', blk + '\n<div id="site-footer"></div>', 1)
        f.write_text(s, encoding="utf-8")

    pages = ["index.html", "tools.html", "guide.html"] + made
    (FRONT / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
                                       "".join(f"  <url><loc>{SITE_URL}{p}</loc></url>\n" for p in pages) + "</urlset>\n", encoding="utf-8")
    (FRONT / "robots.txt").write_text(f"User-agent: *\nAllow: /\nDisallow: /tool.html\n\nSitemap: {SITE_URL}sitemap.xml\n", encoding="utf-8")
    print(f"Built {len(made)} landing pages, sitemap.xml and robots.txt for {SITE_URL}")


if __name__ == "__main__":
    main()
