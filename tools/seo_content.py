"""Written content for PagiTools' search and AI-search pages.
Everything here must stay true to how the product actually works: the 21
browser tools stay on-device; PDF to Word and Office to PDF use the
conversion API when it is configured.
If a feature changes, update the matching text.
"""

PUBLISHED = "2026-12-26"
REPO = "https://github.com/ameeralimahar/Bindery"

TAGLINE = "Free PDF tools that run in your browser"
ENTITY = ("PagiTools is a free, private PDF toolkit that runs entirely in your web browser. It can merge, split, organize, compress, "
          "repair, OCR, redact, protect, watermark, number, compare and convert PDF files. Files are processed on your own device "
          "with WebAssembly and are never uploaded to a server. There is no account, no page limit and no watermark.")

# one practical tip per tool, shown on its page
TIPS = {
    "merge": "Drop the files in the order you want, or sort them by file name. Adding a bookmark per file makes a long merged document much easier to navigate.",
    "split": "To send a long report in parts, use the size mode with a limit just under your email's attachment cap, for example 20 MB.",
    "organize": "Use the thumbnail grid to see exactly which pages are selected before you run anything, and drag thumbnails to reorder.",
    "rotate": "Select only the sideways pages in the picker instead of rotating the whole file and then fixing the others.",
    "crop": "Crop a few pages first and check the preview. Scans often have uneven margins, so a safe value is smaller than it looks.",
    "compress": "For scans, try the high preset first. If the text becomes hard to read, step back to medium. Text-only PDFs rarely shrink much.",
    "ocr": "OCR works best on clear scans of 200 DPI or more. Tick Force OCR only when a page has bad existing text.",
    "pdf_to_images": "Use 150 DPI for slides and screens and 300 DPI for printing. Pick JPG for photos and PNG for text and diagrams.",
    "images_to_pdf": "Choose A4 or Letter with a margin for documents you will print, and Fit for photo albums.",
    "pdf_to_text": "If the text comes out empty, the PDF is a scan. Run OCR first and extract again.",
    "watermark": "Use the under layer for a background mark that does not cover text, and keep opacity between 0.15 and 0.3 for readability.",
    "page_numbers": "Start at 2 to skip a cover page, then enter 2- in the Pages option to number everything after it.",
    "metadata": "Strip all metadata before sharing a file publicly, since author names and software details can reveal more than you expect.",
    "protect": "Set a separate owner password to allow opening but block printing or copying. Store both passwords safely; they cannot be recovered.",
    "unlock": "Unlock only files you have the right to open. If you do not know the password, this tool cannot help.",
    "redact": "Check the result by trying to select text where the redaction was, and run OCR first on scanned pages, which have no text to search.",
    "compare": "Compare works on text, so export both versions from the same program for the cleanest result.",
    "repair": "Try the standard repair first. Use rebuild mode only if the file still fails, because it drops bookmarks and form fields.",
    "extract_images": "Choose Original to keep JPEG quality exactly as embedded, or PNG to get lossless copies of every image.",
    "remove_blank": "Scan with a clean background for the best detection. If faint pages remain, raise the sensitivity one step.",
    "booklet": "Print on both sides, 2 pages per sheet, flipping on the short edge. Test with a four-page file before printing a long one.",
}

# which guide articles are relevant to which tools (for internal links)
TOOL_GUIDES = {
    "merge": ["how-to-merge-pdfs-without-uploading-them"],
    "redact": ["how-to-redact-a-pdf-properly"], "ocr": ["how-to-redact-a-pdf-properly"],
    "compress": ["how-to-compress-a-pdf-for-email"], "split": ["how-to-compress-a-pdf-for-email"],
    "booklet": ["how-to-print-a-pdf-as-a-booklet"], "organize": ["how-to-print-a-pdf-as-a-booklet"],
}

HOME_FAQ = [
    ("What is PagiTools?", "PagiTools is a free PDF toolkit that runs inside your web browser. It merges, splits, compresses, redacts, OCRs, protects and converts PDFs without sending your files to a server."),
    ("Is PagiTools really free?", "Yes. There is no account, no page or file-count limit, no watermark and no paid tier."),
    ("Are my files uploaded anywhere?", "The 21 browser tools run on your own device using WebAssembly, so those documents never leave it. PDF to Word and Office to PDF cannot run in a browser, so those two conversions upload the file to PagiTools' conversion API and return the result. The API does not keep the file after the job finishes."),
    ("Which PDF tools does PagiTools have?", "Merge, split, organize pages, remove blank pages, booklet order, rotate, crop, compress, repair, OCR, watermark, page numbers, metadata, protect, unlock, redact, PDF to images, extract images, images to PDF, PDF to text and compare."),
    ("Does PagiTools work offline?", "Yes, after your first visit. The site caches itself and can be installed as an app, so the tools keep working without an internet connection. OCR needs a connection the first time to download its language data."),
    ("What is the desktop edition?", "A version you run on your own computer with a small Python server. It has the same tools plus PDF to Word and Office to PDF, which need software a browser cannot run. On the website those two conversions use PagiTools' cloud API when it is available."),
]

ABOUT = """
<p class="answer">PagiTools is a free PDF toolkit that runs in your browser. Your files stay on your device.</p>
<h2>Why it exists</h2>
<p>Most online PDF tools ask you to upload your file to a server, limit how much you can do for free, and hide the settings that matter. PagiTools was built to do the opposite: process everything locally, never ask for an account, and expose the advanced options, such as splitting by file size, redacting with regular expressions and setting AES-256 permissions.</p>
<h2>How it works</h2>
<p>PagiTools uses <a href="https://mupdf.com">MuPDF</a>, a well-established PDF engine, compiled to WebAssembly so it runs inside your browser. OCR uses Tesseract.js. When you pick a file for a browser tool, it is read by the page itself and handed to a background worker on your device. Those files are not sent to a server to be processed.</p>
<h2>Two editions</h2>
<p>The website is the browser edition. PDF to Word and Office to PDF run on PagiTools' conversion API when it is available, because a browser cannot host LibreOffice or pdf2docx. A desktop edition, started with a small Python server on your own computer, can run those same conversions locally. Both share the same interface.</p>
<h2>Open source</h2>
<p>The source code is public on <a href="https://github.com/ameeralimahar/Bindery">GitHub</a>. You can read exactly what runs, report problems, or suggest tools by opening an issue there.</p>
<h2>Contact</h2>
<p>Bug reports, ideas and questions are welcome as <a href="https://github.com/ameeralimahar/Bindery/issues">GitHub issues</a>.</p>
"""

PRIVACY = """
<p class="answer">PagiTools keeps the 21 browser tools on your device. PDF to Word and Office to PDF upload the file to PagiTools' conversion API. This page explains exactly what does and does not leave your device.</p>
<p><i>Last updated: 26 December 2026.</i></p>
<h2>Your files</h2>
<p>In the browser edition, the 21 WebAssembly and image tools run on your device. The files you choose are read by the page and processed in a background worker. They are not sent to PagiTools or to any third party. Results are created in your browser and downloaded from there. Closing the tab discards them.</p>
<p>PDF to Word and Office to PDF cannot run in a browser. When PagiTools' conversion API is available, those two tools upload the file you chose to <code>api.pagitools.com</code>, convert it, and return the result. The API processes the job in memory and temporary files, then discards them. It does not keep a copy of your document after the response is sent. If the API is unreachable, those two tools stay disabled and nothing is uploaded.</p>
<h2>What is stored on your device</h2>
<p>To work offline, the site stores its own pages and the PDF engine in your browser cache. When you pick a file on the home page and open a tool, the file is held briefly in your browser's local database so the next page can open it, and it is removed as soon as it is read. PagiTools sets no tracking cookies.</p>
<h2>Network requests</h2>
<ul>
<li><b>The website itself</b> is delivered by GitHub Pages. Like any web host, it may keep standard server logs, such as your IP address and the pages requested, under its own privacy policy.</li>
<li><b>Fonts</b> are served from this site itself, not from Google Fonts or any other third party, so no font request reveals your IP address to anyone but the web host. If a font fails to load, the site uses system fonts and works the same.</li>
<li><b>OCR</b> downloads the Tesseract.js engine and language data from the jsDelivr content network the first time you use it. Only the engine is downloaded; your document is not sent.</li>
<li><b>HEIC conversion</b> loads a decoder from this site the first time you use that one tool, because browsers do not include one. Your photo is decoded on your device and is not sent anywhere.</li>
<li><b>PDF to Word and Office to PDF</b> send the chosen file to PagiTools' conversion API at <code>api.pagitools.com</code>. Like any web host, that server may keep standard request logs, such as your IP address. The other tools do not make this request.</li>
</ul>
<h2>Analytics and advertising</h2>
<p>PagiTools currently runs no analytics and no advertising. If that changes, this page will be updated first.</p>
<h2>Desktop edition</h2>
<p>When you run PagiTools on your own computer, the local server listens only on your machine (127.0.0.1) and your files do not leave it.</p>
<h2>Questions</h2>
<p>Ask through <a href="https://github.com/ameeralimahar/Bindery/issues">GitHub issues</a>.</p>
"""

# slug -> article
ARTICLES = {
    "how-to-merge-pdfs-without-uploading-them": {
        "title": "How to merge PDFs without uploading them",
        "desc": "Most online PDF mergers send your files to a server. Here is how to combine PDFs privately in your browser, and how to check nothing is uploaded.",
        "summary": "You can merge PDFs without uploading them by using a tool that runs in your browser. PagiTools combines your files on your own device, so contracts, IDs and reports never reach a server.",
        "tools": ["merge", "organize", "compress"],
        "body": """
<h2>Why uploads matter</h2>
<p>Many free PDF mergers work by sending your files to a company's server, merging them there, and sending the result back. That is convenient, but it means a copy of your document passes through a machine you do not control. For a contract, a scanned ID, a medical record or a tax form, that is often more risk than it is worth.</p>
<h2>How to merge PDFs privately</h2>
<ol>
<li>Open the <a href="merge-pdf.html">Merge PDF</a> tool.</li>
<li>Drop your files onto the page. They are read by your browser; nothing is uploaded.</li>
<li>Drag the files into the order you want. You can also sort by file name.</li>
<li>Leave "Add a bookmark per file" on if you want the merged document to have a clickable outline.</li>
<li>Click Merge PDF, check the preview, and download the result.</li>
</ol>
<h2>How to check that nothing is uploaded</h2>
<p>Open your browser's developer tools (press F12), go to the Network tab, and run the merge. You will see requests for the website's own files, but no request that carries your PDF. After the first visit the site also works offline, which is a simple proof that the work happens on your device.</p>
<h2>Tips for a clean result</h2>
<ul>
<li>Merge first, then compress, so the final file is as small as possible. See <a href="compress-pdf.html">Compress PDF</a>.</li>
<li>If pages come out in the wrong order, use <a href="organize-pdf-pages.html">Organize PDF pages</a> to drag them into place.</li>
<li>Password-protected files need their password. Enter it in the "This PDF is password protected" section of the tool.</li>
</ul>
<h2>Limits</h2>
<p>Because the work happens on your device, the limit is your computer's memory rather than a fixed file size. Files up to a few hundred megabytes usually merge fine on a modern computer, and very large jobs are slower than on a server.</p>
""",
    },
    "how-to-redact-a-pdf-properly": {
        "title": "How to redact a PDF properly",
        "desc": "Drawing a black box over text does not remove it. Learn how to permanently redact a PDF, what else to clean up, and how to check the result.",
        "summary": "To redact a PDF properly, the hidden text must be deleted from the file, not just covered. PagiTools searches for your terms or patterns and removes the matching text permanently.",
        "tools": ["redact", "ocr", "metadata"],
        "body": """
<h2>Why black boxes are not enough</h2>
<p>A common mistake is to draw a black rectangle over sensitive text in a PDF editor. The rectangle is a separate shape sitting on top of the page. The original text is still in the file underneath, and anyone can select it, copy it or search for it. Real redaction removes the underlying text and then marks the area.</p>
<h2>How to redact a PDF with PagiTools</h2>
<ol>
<li>If the PDF is a scan, run <a href="ocr-pdf.html">OCR</a> first. A scan is only a picture, so there is no text to search until OCR adds it.</li>
<li>Open <a href="redact-pdf.html">Redact PDF</a> and add your PDF.</li>
<li>Type the words or numbers to remove, one per line. Or choose a preset for email addresses, phone numbers, US Social Security numbers or card numbers.</li>
<li>For patterns, tick "Treat terms as regex" and enter a regular expression.</li>
<li>Run it and download the result.</li>
</ol>
<h2>Check your work</h2>
<p>Open the redacted file and try to select, copy or search for the text you removed. If nothing comes up, the text is gone. Check every page, since a term that appears in a footer or a different spelling can be missed.</p>
<h2>Do not forget the rest of the file</h2>
<ul>
<li><b>Metadata:</b> the author name, title and software used can identify you. PagiTools strips these by default after redacting, and you can also use <a href="edit-pdf-metadata.html">Edit PDF metadata</a>.</li>
<li><b>Bookmarks and comments:</b> these can contain the same sensitive words.</li>
<li><b>Images:</b> text inside a picture is not searchable. Blur or remove the image instead.</li>
</ul>
<h2>Limits</h2>
<p>Redaction finds text by matching, so spelling variations and text broken across lines can slip through. Always review the final file before you share it.</p>
""",
    },
    "how-to-compress-a-pdf-for-email": {
        "title": "How to compress a PDF for email",
        "desc": "Make a PDF small enough to email. Learn why PDFs get large, which compression level to choose, and when to split the file instead.",
        "summary": "To compress a PDF for email, reduce the size of its images, because images are usually most of the file. PagiTools downsamples and recompresses them, and gives your original back if it cannot make the file smaller.",
        "tools": ["compress", "split", "remove_blank"],
        "body": """
<h2>Why PDFs get large</h2>
<p>A PDF made of text is usually small. A PDF made of photos or scans is large, because each page is a full-size image. Compressing a PDF therefore means shrinking those images: lowering their resolution and recompressing them as JPEG.</p>
<h2>How to compress a PDF</h2>
<ol>
<li>Open <a href="compress-pdf.html">Compress PDF</a> and add your file.</li>
<li>Choose a level. Low keeps images sharp, medium suits most documents, and high gives the smallest file. Custom lets you set the image size and JPEG quality yourself.</li>
<li>Click Compress PDF. The result page shows the new size and how much you saved.</li>
</ol>
<h2>Which level should I pick?</h2>
<ul>
<li><b>Scans of text:</b> start with high. If small print becomes hard to read, use medium.</li>
<li><b>Photos you may print:</b> use low or medium.</li>
<li><b>Text-only PDFs:</b> there is little to gain. PagiTools will return your original rather than a larger file.</li>
</ul>
<h2>If it is still too large</h2>
<ul>
<li>Delete pages you do not need with <a href="organize-pdf-pages.html">Organize PDF pages</a>, or drop empty ones with <a href="remove-blank-pages-from-pdf.html">Remove blank pages</a>.</li>
<li>Use <a href="split-pdf.html">Split PDF</a> in size mode to cut the file into parts that each stay under your email limit, then send them in separate messages.</li>
<li>Scan at 150 to 200 DPI in future instead of 600 DPI.</li>
</ul>
<h2>Privacy</h2>
<p>Compression runs in your browser, so the document is not uploaded to a server.</p>
""",
    },
    "how-to-print-a-pdf-as-a-booklet": {
        "title": "How to print a PDF as a booklet",
        "desc": "Turn any PDF into a folded booklet. Learn how booklet page order works and the exact printer settings to use for double-sided printing.",
        "summary": "To print a PDF as a booklet, the pages must be reordered so that a folded stack reads in sequence. PagiTools pads the document to a multiple of four and reorders it, then you print double-sided with two pages per sheet.",
        "tools": ["booklet", "organize", "page_numbers"],
        "body": """
<h2>How booklet order works</h2>
<p>A booklet is made from sheets folded in half. Each sheet holds four pages: two on the front and two on the back. The outer sheet carries the first and last pages, the next sheet carries the second and second-to-last, and so on. Because of this, the number of pages must be a multiple of four, and the pages must be arranged out of order so they read correctly once folded.</p>
<h2>Step by step</h2>
<ol>
<li>Open <a href="make-pdf-booklet.html">Booklet order</a> and add your PDF.</li>
<li>Choose the binding: left for most languages, right for right-to-left languages.</li>
<li>Run it. If your document does not have a multiple of four pages, PagiTools adds blank pages at the end.</li>
<li>Download the result and open it in your PDF viewer.</li>
</ol>
<h2>Printer settings</h2>
<ul>
<li>Print double-sided (duplex).</li>
<li>Choose 2 pages per sheet, landscape.</li>
<li>Flip on the short edge.</li>
<li>Print, stack the sheets in order, fold the stack in half, and staple along the fold.</li>
</ul>
<h2>Tips</h2>
<ul>
<li>Test with a four-page document first to make sure your printer's duplex direction is right.</li>
<li>Add page numbers before reordering with <a href="add-page-numbers-to-pdf.html">Add page numbers</a>, so the numbers follow the original order.</li>
<li>Use a thicker paper for covers, and expect the inner pages to creep outward slightly in thick booklets.</li>
</ul>
""",
    },
}
