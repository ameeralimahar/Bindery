// PagiTools browser-engine test suite. Run:  node tests/run.mjs
// Builds its own PDFs with MuPDF, so it needs no Python and no network.
import * as mupdf from "../frontend/assets/vendor/mupdf/mupdf.js";
import { createCore, zipStore } from "../site/public/assets/pdf-core.js";

const core = createCore(mupdf);
const { PDFDocument, Document, Font, Image, Pixmap, ColorSpace, Matrix } = mupdf;

/* ---------- fixtures ---------- */
function textPdf(n, { blankAt = [] } = {}) {
  const doc = new PDFDocument();
  const font = doc.addSimpleFont(new Font("Helvetica"), "Latin");
  for (let i = 0; i < n; i++) {
    const res = doc.newDictionary(), fonts = doc.newDictionary();
    fonts.put("F1", font); res.put("Font", fonts);
    const body = blankAt.includes(i) ? "" : `BT /F1 20 Tf 72 700 Td (Page ${i + 1} contact bob@example.com secret) Tj ET`;
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, res, body));
  }
  return new Uint8Array(doc.saveToBuffer("compress=yes").asUint8Array());
}
function imagePdf(w = 1600, h = 1200) {   // top half red, bottom half blue, plus noise so it is large
  const raw = new Uint8Array(w * h * 3);
  let t = 0x9e3779b9; const rnd = () => { t = (t + 0x6d2b79f5) | 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r; return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };   // mulberry32
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3, top = y < h / 2, noisy = rnd() < 0.3, v = Math.floor(rnd() * 256);
    raw[o] = noisy ? v : top ? 255 : 0; raw[o + 1] = noisy ? v : 0; raw[o + 2] = noisy ? v : top ? 0 : 255;
  }
  const doc = new PDFDocument(), res = doc.newDictionary(), xo = doc.newDictionary(), d = doc.newDictionary();
  d.put("Type", doc.newName("XObject")); d.put("Subtype", doc.newName("Image")); d.put("Width", doc.newInteger(w)); d.put("Height", doc.newInteger(h));
  d.put("ColorSpace", doc.newName("DeviceRGB")); d.put("BitsPerComponent", doc.newInteger(8));
  xo.put("Im0", doc.addStream(raw, d)); res.put("XObject", xo);
  doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, res, "q 595 0 0 446 0 198 cm /Im0 Do Q"));
  return new Uint8Array(doc.saveToBuffer("compress=yes").asUint8Array());
}
const png = (w, h) => { const p = new Pixmap(ColorSpace.DeviceRGB, [0, 0, w, h], false); p.clear(120); return new Uint8Array(p.asPNG()); };

const F = (name, data) => ({ name, data });
const text8 = F("text.pdf", textPdf(8)), img = F("img.pdf", imagePdf());
const open = d => Document.openDocument(d, "application/pdf");
const pages = d => open(d).countPages();
const pageText = (d, i) => open(d).loadPage(i).toStructuredText("preserve-whitespace").asText().replace(/\s+/g, " ").trim();
const run = (tool, files, o = {}) => core.run(tool, files, o);
function avgColor(data, fx, fy) {   // average colour of a 16x16 block at a fraction of the page
  const px = open(data).loadPage(0).toPixmap(Matrix.scale(0.3, 0.3), ColorSpace.DeviceRGB, false), P = px.getPixels(), st = px.getStride(), w = px.getWidth(), h = px.getHeight();
  let r = 0, g = 0, b = 0, c = 0;
  for (let y = Math.floor(h * fy); y < Math.floor(h * fy) + 16; y++) for (let x = Math.floor(w * fx); x < Math.floor(w * fx) + 16; x++) { r += P[y * st + x * 3]; g += P[y * st + x * 3 + 1]; b += P[y * st + x * 3 + 2]; c++; }
  return [r, g, b].map(v => Math.round(v / c));
}

/* ---------- harness ---------- */
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("  ok  ", name); }
  catch (e) { failed++; console.log("  FAIL", name, "-", e.message); }
}
const eq = (a, b, msg = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (c, msg) => { if (!c) throw new Error(msg || "assertion failed"); };
const throws = (fn, re) => { try { fn(); } catch (e) { if (re && !re.test(e.message)) throw new Error(`wrong error: ${e.message}`); return; } throw new Error("expected an error"); };

console.log("Page ranges");
await test("parses ranges, open ends, last, reverse, repeat", () => {
  const P = core.parsePages;
  eq(P("1-3,5", 8), [0, 1, 2, 4]); eq(P("6-", 8), [5, 6, 7]); eq(P("last", 8), [7]); eq(P("last-1", 8), [7, 6, 5, 4, 3, 2, 1, 0]); eq(P("1,1,2", 8), [0, 0, 1]); eq(P("", 3), [0, 1, 2]);
});
await test("rejects bad ranges", () => { throws(() => core.parsePages("9", 8), /out of range/); throws(() => core.parsePages("a-b", 8), /not a page/); });

console.log("Organize");
await test("merge keeps pages and adds one bookmark per file", () => {
  const r = run("merge", [text8, img, text8], { bookmarks: true })[0];
  eq(pages(r.data), 17); eq((open(r.data).loadOutline() || []).map(o => [o.title, o.page]), [["text", 0], ["img", 8], ["text", 9]]);
});
await test("merge needs valid PDFs", () => throws(() => run("merge", [text8, F("bad.pdf", new Uint8Array([1, 2, 3]))]), /not a valid PDF/));
await test("split by ranges / every N / each / bookmarks / size", () => {
  eq(run("split", [text8], { mode: "ranges", ranges: "1-2;3-" }).map(x => pages(x.data)), [2, 6]);
  eq(run("split", [text8], { mode: "every_n", n: 3 }).map(x => pages(x.data)), [3, 3, 2]);
  eq(run("split", [text8], { mode: "each" }).length, 8);
  const withMarks = run("merge", [text8, text8], { bookmarks: true })[0];
  eq(run("split", [{ name: "m.pdf", data: withMarks.data }], { mode: "bookmarks" }).map(x => pages(x.data)), [8, 8]);
  ok(run("split", [text8], { mode: "size", max_mb: 0.0003 }).length > 1, "size split should make several parts");
});
await test("organize: reorder, delete, duplicate, reverse, refuse to delete all", () => {
  eq([0, 1, 2].map(i => pageText(run("organize", [text8], { action: "reorder", pages: "3,1,2" })[0].data, i).slice(0, 6)), ["Page 3", "Page 1", "Page 2"]);
  eq(pages(run("organize", [text8], { action: "delete", pages: "1-3" })[0].data), 5);
  eq(pages(run("organize", [text8], { action: "duplicate", pages: "1" })[0].data), 9);
  ok(pageText(run("organize", [text8], { action: "reverse" })[0].data, 0).startsWith("Page 8"));
  throws(() => run("organize", [text8], { action: "delete", pages: "" }), /every page/);
});
await test("rotate and crop change the page box", () => {
  eq(open(run("rotate", [text8], { angle: "90", pages: "1" })[0].data).loadPage(0).getBounds().map(Math.round), [0, 0, 842, 595]);
  eq(open(run("crop", [text8], { top: 50, left: 20 })[0].data).loadPage(0).getBounds().map(Math.round), [0, 0, 575, 792]);
  throws(() => run("crop", [text8], { top: 500, bottom: 500 }), /no page/);
});
await test("remove blank pages", () => {
  const withBlank = F("b.pdf", textPdf(6, { blankAt: [1, 4] }));
  eq(pages(run("remove_blank", [withBlank], {})[0].data), 4);
  throws(() => run("remove_blank", [text8], {}), /No blank pages/);
});
await test("booklet order pads to a multiple of 4 and pairs outer pages", () => {
  const r = run("booklet", [F("six.pdf", textPdf(6))], {})[0];
  eq(pages(r.data), 8);
  eq([0, 1, 2, 3].map(i => pageText(r.data, i).slice(0, 6)), ["", "Page 1", "Page 2", ""]);   // sheet 1: blank, 1 | 2, blank
  eq([4, 5, 6, 7].map(i => pageText(r.data, i).slice(0, 6)), ["Page 6", "Page 3", "Page 4", "Page 5"]);   // sheet 2
});

console.log("Optimize");
await test("compress shrinks images, keeps them upright, never returns a bigger file", () => {
  const r = run("compress", [img], { level: "high" })[0];
  ok(r.data.length < img.data.length * 0.5, `expected big saving, ${img.data.length} -> ${r.data.length}`);
  const top = avgColor(r.data, 0.1, 0.33), bottom = avgColor(r.data, 0.1, 0.62);
  ok(top[0] > top[2] + 60, `top should stay red-ish, got ${top}`); ok(bottom[2] > bottom[0] + 60, `bottom should stay blue-ish, got ${bottom}`);
  ok(run("compress", [text8], { level: "low" })[0].data.length <= text8.data.length);
});
await test("repair re-saves a valid file, rebuild mode works, junk is rejected", () => {
  eq(pages(run("repair", [text8], {})[0].data), 8); eq(pages(run("repair", [text8], { rebuild: true })[0].data), 8);
  const damaged = new Uint8Array(text8.data.slice(0, text8.data.length - 40));   // chop the xref/trailer
  eq(pages(run("repair", [F("d.pdf", damaged)], {})[0].data), 8);
  throws(() => run("repair", [F("j.pdf", new Uint8Array(50))], {}), /not a valid PDF/);
});

console.log("Edit");
await test("watermark and page numbers add visible text on every page", () => {
  ok(pageText(run("watermark", [text8], { text: "DRAFT", tile: true })[0].data, 3).includes("DRAFT"));
  ok(pageText(run("watermark", [text8], { text: "UNDER", layer: "under" })[0].data, 0).includes("UNDER"));
  ok(pageText(run("page_numbers", [text8], { position: "bottom-right" })[0].data, 2).endsWith("3 / 8"));
  const rotated = F("r.pdf", run("rotate", [text8], { angle: "90" })[0].data);
  ok(pageText(run("page_numbers", [rotated], {})[0].data, 0).includes("1 / 8"), "numbers on rotated pages");
});
await test("metadata sets and strips", () => {
  eq(open(run("metadata", [text8], { title: "Hello" })[0].data).getMetaData("info:Title"), "Hello");
  ok(!open(run("metadata", [run("metadata", [text8], { title: "Hello" })[0]], { strip_all: true })[0].data).getMetaData("info:Title"));
});

console.log("Security");
await test("protect: user password required, permissions enforced, owner password restores", () => {
  const p = run("protect", [text8], { user_pw: "user1", owner_pw: "own1", no_copy: true, no_print: true })[0];
  const d = open(p.data); ok(d.needsPassword(), "needs password"); d.authenticatePassword("user1");
  ok(!d.hasPermission("copy") && !d.hasPermission("print"), "user permissions limited");
  const o = open(p.data); o.authenticatePassword("own1"); ok(o.hasPermission("copy"), "owner can copy");
  throws(() => run("organize", [p], { action: "extract", pages: "1" }), /password/);
  eq(pages(run("unlock", [p], { password: "user1" })[0].data), 8);
  throws(() => run("protect", [text8], {}), /password/);
});
await test("redact removes the text from the file, not just covers it", () => {
  const t = pageText(run("redact", [text8], { terms: "secret", patterns_preset: "email" })[0].data, 0);
  ok(!t.includes("secret") && !t.includes("bob@example.com") && t.includes("Page 1"), `leftover text: ${t}`);
  ok(!pageText(run("redact", [text8], { terms: "Page \\d", regex: true })[0].data, 1).includes("Page 2"));
  throws(() => run("redact", [text8], { terms: "(", regex: true }), /regular expression/);
});

console.log("Convert");
await test("pdf to images / text / html / json", () => {
  const r = run("pdf_to_images", [text8], { format: "png", dpi: 40, pages: "1-2" }); eq(r.map(x => x.name), ["text_p1.png", "text_p2.png"]); ok(r[0].data[1] === 0x50, "PNG header");
  ok(run("pdf_to_images", [text8], { format: "jpg", pages: "1" })[0].data[0] === 0xff, "JPEG header");
  ok(new TextDecoder().decode(run("pdf_to_text", [text8], { pages: "1" })[0].data).includes("Page 1"));
  ok(run("pdf_to_text", [text8], { mode: "html", pages: "1" })[0].name.endsWith(".html")); JSON.parse(new TextDecoder().decode(run("pdf_to_text", [text8], { mode: "json", pages: "1" })[0].data));
});
await test("images to PDF: fit, A4, ordering, bad image", () => {
  eq(pages(run("images_to_pdf", [F("a.png", png(400, 300)), F("b.png", png(300, 400))], { page_size: "a4" })[0].data), 2);
  eq(open(run("images_to_pdf", [F("a.png", png(400, 300))], {})[0].data).loadPage(0).getBounds().map(Math.round), [0, 0, 300, 225]);
  throws(() => run("images_to_pdf", [F("x.png", new Uint8Array([1, 2, 3]))], {}), /not a supported image/);
});
await test("extract images keeps JPEG bytes and respects the minimum size", () => {
  const r = run("extract_images", [img], { format: "png" }); eq(r.length, 1); ok(r[0].name.endsWith(".png"));
  throws(() => run("extract_images", [img], { min_size: 5000 }), /No images/); throws(() => run("extract_images", [text8], {}), /No images/);
});
await test("desktop-only tools explain themselves", () => { throws(() => run("pdf_to_word", [text8], {}), /desktop edition/); throws(() => run("office_to_pdf", [text8], {}), /desktop edition/); });

console.log("Compare, thumbnails, ZIP");
await test("compare counts changed lines", () => {
  const b = F("b.pdf", run("organize", [text8], { action: "delete", pages: "2" })[0].data);
  const html = new TextDecoder().decode(run("compare", [text8, b], {})[0].data); ok(/<b>3<\/b> changed/.test(html), html.slice(0, 200));
  ok(new TextDecoder().decode(run("compare", [text8, text8], {})[0].data).includes("No differences"));
});
await test("thumbnails return JPEG bytes and honour the page window", () => {
  const t = core.thumbs(text8, 2, 3, 120, ""); eq(t.pages, 8); eq(t.thumbs.length, 3); ok(t.thumbs[0][0] === 0xff);
});
await test("zip writer produces a readable archive", async () => {
  const blob = zipStore([{ name: "a.txt", data: new TextEncoder().encode("hello") }, { name: "a.txt", data: new TextEncoder().encode("again") }]);
  const buf = new Uint8Array(await blob.arrayBuffer());
  eq([...buf.slice(0, 4)], [0x50, 0x4b, 3, 4]); ok(new TextDecoder().decode(buf).includes("2_a.txt"), "duplicate names are renamed");
});

console.log("Consistency");

/* The catalogue now covers two engines. PDF tools are implemented in
   pdf-core.js (MuPDF); image tools, whose ids are prefixed img_, are
   implemented in image-worker.js using the browser's own codecs. The real
   behaviour of the image engine is tested in a browser by
   site/scripts/test-image-tools.mjs - here we only assert that every tool in
   the catalogue is implemented *somewhere*, which is the check that catches
   a tool being declared in TOOLS and then forgotten. */
const CATALOGUE = new URL("../site/public/assets/tools.json", import.meta.url);

await test("every tool in tools.json is known to one of the engines", async () => {
  const { readFileSync } = await import("node:fs");
  const defs = JSON.parse(readFileSync(CATALOGUE, "utf8"));
  const imageWorker = readFileSync(new URL("../site/public/assets/image-worker.js", import.meta.url), "utf8");

  for (const id of Object.keys(defs)) {
    if (id.startsWith("img_")) {
      // Must appear in the image worker's dispatch table.
      if (!new RegExp(`\\n  ${id}: `).test(imageWorker)) {
        throw new Error(`${id} is in tools.json but missing from image-worker.js`);
      }
      continue;
    }
    if (id === "ocr") continue;   // OCR runs in browser-engine.js (needs Tesseract), not in the core module
    try { run(id, [F("x.pdf", new Uint8Array([1, 2, 3])), F("y.pdf", new Uint8Array([1, 2, 3]))], {}); } catch (e) { if (/Unknown tool/.test(e.message)) throw new Error(`${id} is in tools.json but missing from pdf-core.js`); }
  }
  ok(Object.keys(defs).length >= 30, `expected at least 30 tools, found ${Object.keys(defs).length}`);
});

await test("every tool has an icon in both icon sets", async () => {
  const { readFileSync } = await import("node:fs");
  const defs = JSON.parse(readFileSync(CATALOGUE, "utf8"));
  // app.js draws the workspace sidebar; Icon.astro draws the website. A tool
  // missing from either falls back to the merge icon, which looks like a bug.
  const app = readFileSync(new URL("../site/public/assets/app.js", import.meta.url), "utf8");
  const astro = readFileSync(new URL("../site/src/components/Icon.astro", import.meta.url), "utf8");

  for (const id of Object.keys(defs)) {
    if (!new RegExp(`\\n  ${id}: '<`).test(app)) throw new Error(`no icon for ${id} in app.js`);
    if (!new RegExp(`\\n  ${id}:`).test(astro)) throw new Error(`no icon for ${id} in Icon.astro`);
  }
});

await test("every group used by a tool is declared in app.js GROUPS", async () => {
  const { readFileSync } = await import("node:fs");
  const defs = JSON.parse(readFileSync(CATALOGUE, "utf8"));
  const app = readFileSync(new URL("../site/public/assets/app.js", import.meta.url), "utf8");
  // tool.js builds the sidebar from Object.keys(GROUPS) and reads
  // GROUPS[t.group].c, so an undeclared group hides its tools and throws.
  for (const group of new Set(Object.values(defs).map(t => t.group))) {
    if (!new RegExp(`\\n  ${group}:\\s*\\{`).test(app)) {
      throw new Error(`group "${group}" is used by a tool but missing from GROUPS in app.js`);
    }
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
