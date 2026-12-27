/* PagiTools browser engine: every PDF tool implemented on MuPDF (WebAssembly).
   Pure ES module with no DOM access, so it runs in a Web Worker and in Node (for tests).
   createCore(mupdf) -> { run(tool, files, opts, progress), thumbs(file, start, count, width, password) }
   files: [{name, data: Uint8Array}]   returns: [{name, data: Uint8Array}] */

export class UserError extends Error {}

export function createCore(mupdf) {
  const { PDFDocument, Document, Matrix, ColorSpace, Pixmap, Font, Image } = mupdf;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const stem = n => n.replace(/\.[^.]*$/, "");
  const bytes = buf => new Uint8Array(buf.asUint8Array());   // copy out of wasm memory
  const num = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
  const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

  /* ---------- helpers ---------- */
  function parsePages(spec, total) {
    spec = String(spec ?? "").trim().toLowerCase();
    if (!spec || spec === "all") return Array.from({ length: total }, (_, i) => i);
    const out = [];
    for (let part of spec.replace(/\s+/g, "").split(",")) {
      if (!part) continue;
      part = part.replace(/last/g, String(total));
      let m;
      if ((m = part.match(/^(\d*)-(\d*)$/))) {
        const a = m[1] ? +m[1] : 1, b = m[2] ? +m[2] : total, st = a <= b ? 1 : -1;
        for (let i = a; st > 0 ? i <= b : i >= b; i += st) out.push(i - 1);
      } else if (/^\d+$/.test(part)) out.push(+part - 1);
      else throw new UserError(`"${part}" is not a page or range`);
    }
    const bad = out.find(p => p < 0 || p >= total);
    if (bad !== undefined) throw new UserError(`Page ${bad + 1} is out of range (document has ${total} pages)`);
    return out;
  }
  function openPdf(data, password) {
    let d;
    try { d = Document.openDocument(data, "application/pdf"); }
    catch { throw new UserError("This file is not a valid PDF, or is damaged"); }
    if (d.needsPassword() && !d.authenticatePassword(password || ""))
      throw new UserError("PDF is password protected - wrong or missing password");
    const p = d.asPDF();
    if (!p) throw new UserError("This file is not a PDF");
    return p;
  }
  const save = (doc, extra = "") => bytes(doc.saveToBuffer("garbage=3,compress=yes" + (extra ? "," + extra : "")));
  function pagesToDoc(src, idx) {
    const out = new PDFDocument(), map = out.newGraftMap();
    for (const i of idx) map.graftPage(-1, src, i);
    return out;
  }
  const hexRgb = h => { h = (h || "#000000").replace("#", ""); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255); };
  const out1 = (name, data) => [{ name, data }];

  /* ---------- tools ---------- */
  function merge(files, o) {
    const items = [...files];
    if (o.sort === "name") items.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    const out = new PDFDocument(), marks = [];
    for (const f of items) {
      const src = openPdf(f.data, o.password), start = out.countPages(), map = out.newGraftMap();
      for (let i = 0; i < src.countPages(); i++) map.graftPage(-1, src, i);
      marks.push([stem(f.name), start]);
    }
    if (o.bookmarks) {
      const it = out.outlineIterator();
      for (const [title, page] of marks) {
        it.insert({ title, uri: out.formatLinkURI({ type: "Fit", chapter: 0, page, x: 0, y: 0, width: 0, height: 0, zoom: 0 }) });
        it.next && it.next();
      }
    }
    return out1("merged.pdf", save(out));
  }

  function split(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password), n = doc.countPages();
    let groups = [];
    const mode = o.mode || "ranges";
    if (mode === "ranges") {
      groups = String(o.ranges || "").split(";").filter(s => s.trim()).map(s => parsePages(s, n));
      if (!groups.length) throw new UserError("Enter ranges like 1-3;4-6;7-");
    } else if (mode === "every_n") {
      const k = Math.max(1, int(o.n, 1));
      for (let i = 0; i < n; i += k) groups.push(Array.from({ length: Math.min(k, n - i) }, (_, j) => i + j));
    } else if (mode === "each") groups = Array.from({ length: n }, (_, i) => [i]);
    else if (mode === "bookmarks") {
      const toc = (doc.loadOutline() || []).filter(t => typeof t.page === "number");
      if (!toc.length) throw new UserError("No top-level bookmarks found");
      const starts = [...toc.map(t => t.page), n];
      for (let i = 0; i < toc.length; i++) if (starts[i + 1] > starts[i]) groups.push(Array.from({ length: starts[i + 1] - starts[i] }, (_, j) => starts[i] + j));
    } else if (mode === "size") {
      const limit = num(o.max_mb, 5) * 1048576;
      let cur = [];
      for (let i = 0; i < n; i++) {
        const trial = [...cur, i];
        if (cur.length && bytes(pagesToDoc(doc, trial).saveToBuffer("garbage=3,compress=yes")).length > limit) { groups.push(cur); cur = [i]; }
        else cur = trial;
      }
      if (cur.length) groups.push(cur);
    }
    return groups.map((g, i) => ({ name: `${stem(name)}_part${i + 1}.pdf`, data: save(pagesToDoc(doc, g)) }));
  }

  function organize(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password), n = doc.countPages();
    const pages = parsePages(o.pages, n), set = new Set(pages), all = Array.from({ length: n }, (_, i) => i);
    let idx;
    switch (o.action || "extract") {
      case "extract": case "reorder": idx = pages; break;
      case "delete": idx = all.filter(i => !set.has(i)); if (!idx.length) throw new UserError("That would remove every page - keep at least one"); break;
      case "duplicate": idx = all.flatMap(i => set.has(i) ? [i, i] : [i]); break;
      case "reverse": idx = all.reverse(); break;
      default: throw new UserError("Unknown action");
    }
    if (!idx.length) throw new UserError("No pages selected");
    return out1(`${stem(name)}_organized.pdf`, save(pagesToDoc(doc, idx)));
  }

  const rotOf = pg => { const r = pg.getObject().getInheritable("Rotate"); return r && !r.isNull() ? r.asNumber() : 0; };

  function rotate(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password), ang = int(o.angle, 90);
    for (const p of parsePages(o.pages, doc.countPages())) {
      const pg = doc.loadPage(p);
      pg.getObject().put("Rotate", doc.newInteger((((rotOf(pg) + ang) % 360) + 360) % 360));
    }
    return out1(`${stem(name)}_rotated.pdf`, save(doc));
  }

  function crop(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password);
    const t = num(o.top, 0), r = num(o.right, 0), b = num(o.bottom, 0), l = num(o.left, 0);
    for (const p of parsePages(o.pages, doc.countPages())) {
      const pg = doc.loadPage(p), obj = pg.getObject();
      let box = obj.getInheritable("CropBox");
      if (!box || box.isNull()) box = obj.getInheritable("MediaBox");
      let [x0, y0, x1, y1] = [0, 1, 2, 3].map(i => box.get(i).asNumber());
      const rot = ((rotOf(pg) % 360) + 360) % 360;
      if (rot === 0) { y1 -= t; x1 -= r; y0 += b; x0 += l; }
      else if (rot === 90) { x0 += t; y1 -= r; x1 -= b; y0 += l; }
      else if (rot === 180) { y0 += t; x0 += r; y1 -= b; x1 -= l; }
      else { x1 -= t; y0 += r; x0 += b; y1 -= l; }
      if (x1 - x0 < 10 || y1 - y0 < 10) throw new UserError("Those margins leave no page - use smaller values");
      pg.setPageBox("CropBox", [x0, y0, x1, y1]);
    }
    return out1(`${stem(name)}_cropped.pdf`, save(doc));
  }

  /* downscale + recompress embedded images */
  function recompressImages(doc, maxDim, quality) {
    const total = doc.countObjects();
    for (let n = 1; n < total; n++) {
      try {
        const ref = doc.newIndirect(n), obj = ref;   // modify through the indirect reference
        if (!obj.isStream()) continue;
        const st = obj.get("Subtype");
        if (!st || !st.isName() || st.asName() !== "Image") continue;
        if (obj.get("ImageMask").asBoolean?.() === true) continue;
        const img = doc.loadImage(ref), w = img.getWidth(), h = img.getHeight();
        if (w * h < 4096) continue;
        const rawLen = obj.readRawStream().getLength();
        let pix = img.toPixmap();
        const cs = pix.getColorSpace(), type = cs ? cs.getType() : "RGB";
        const gray = type === "Gray";
        if (type !== "Gray" && type !== "RGB") pix = pix.convertToColorSpace(ColorSpace.DeviceRGB, false);
        else if (pix.getAlpha()) pix = pix.convertToColorSpace(gray ? ColorSpace.DeviceGray : ColorSpace.DeviceRGB, false);
        const k = Math.min(1, maxDim / Math.max(w, h));
        if (k < 1) pix = scaleImage(img, k, gray);
        const jpg = pix.asJPEG(quality, false);
        if (jpg.length < rawLen * 0.9) {
          obj.writeRawStream(jpg);
          obj.put("Filter", doc.newName("DCTDecode"));
          obj.delete("DecodeParms"); obj.delete("Decode"); obj.delete("Mask");
          obj.put("ColorSpace", doc.newName(gray ? "DeviceGray" : "DeviceRGB"));
          obj.put("BitsPerComponent", doc.newInteger(8));
          obj.put("Width", doc.newInteger(pix.getWidth()));
          obj.put("Height", doc.newInteger(pix.getHeight()));
        }
      } catch { /* leave this image untouched */ }
    }
  }
  function scaleImage(img, k, gray) {
    const nw = Math.max(1, Math.round(img.getWidth() * k)), nh = Math.max(1, Math.round(img.getHeight() * k));
    const dst = new Pixmap(gray ? ColorSpace.DeviceGray : ColorSpace.DeviceRGB, [0, 0, nw, nh], false);
    dst.clear(255);
    const dev = new mupdf.DrawDevice(Matrix.identity, dst);
    dev.fillImage(img, [nw, 0, 0, nh, 0, 0], 1);   // unit square -> whole pixmap; verified upright by test
    dev.close();
    return dst;
  }

  function compress(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password);
    const presets = { low: [2600, 85], medium: [1800, 70], high: [1100, 50] };
    let [maxDim, q] = presets[o.level || "medium"] || [Math.round(num(o.dpi, 120) * 11), int(o.quality, 60)];
    recompressImages(doc, maxDim, q);
    if (o.strip_meta) stripMeta(doc);
    if (o.subset_fonts !== false) { try { doc.subsetFonts(); } catch {} }
    const outb = bytes(doc.saveToBuffer("garbage=4,clean=yes,compress=yes,compress-fonts=yes,objstms=yes"));
    return out1(`${stem(name)}_compressed.pdf`, outb.length >= data.length ? data : outb);
  }
  function stripMeta(doc) {
    for (const k of ["info:Title", "info:Author", "info:Subject", "info:Keywords", "info:Creator", "info:Producer"]) { try { doc.setMetaData(k, ""); } catch {} }
    try { doc.getTrailer().get("Root").delete("Metadata"); } catch {}
  }

  /* ---------- drawing text onto pages (watermark, page numbers) ---------- */
  const textWidth = (font, text, size) => { let w = 0; for (const ch of text) w += font.advanceGlyph(font.encodeCharacter(ch.codePointAt(0))); return w * size; };
  const hexText = t => "<" + [...t].map(ch => { const c = ch.codePointAt(0); return (c < 256 ? c : 63).toString(16).padStart(2, "0"); }).join("") + ">";
  const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

  function drawOnPages(doc, pageIdx, makeOps, { under = false, opacity = 1 } = {}) {
    const font = doc.addSimpleFont(new Font("Helvetica"), "Latin"), fontM = new Font("Helvetica");
    for (const p of pageIdx) {
      const pg = doc.loadPage(p), obj = pg.getObject();
      let res = obj.get("Resources");
      if (!res || res.isNull()) { res = obj.getInheritable("Resources"); if (!res || res.isNull()) res = doc.newDictionary(); obj.put("Resources", res); }
      let fonts = res.get("Font"); if (!fonts || fonts.isNull()) { fonts = doc.newDictionary(); res.put("Font", fonts); }
      fonts.put("BindF", font);
      let gss = res.get("ExtGState"); if (!gss || gss.isNull()) { gss = doc.newDictionary(); res.put("ExtGState", gss); }
      const gs = doc.newDictionary(); gs.put("ca", doc.newReal(opacity)); gs.put("CA", doc.newReal(opacity)); gss.put("BindGS", gs);

      const bounds = pg.getBounds(), T = pg.getTransform(), inv = Matrix.invert(T);
      const ops = makeOps({ bounds, W: bounds[2] - bounds[0], H: bounds[3] - bounds[1], font: fontM,
        place(vx, vy, a) {   // visual y-down point + ccw visual angle -> user-space text matrix
          const o = apply(inv, vx, vy), d = apply(inv, vx + Math.cos(a), vy - Math.sin(a)), ang = Math.atan2(d[1] - o[1], d[0] - o[0]);
          const c = Math.cos(ang), s = Math.sin(ang);
          return `${c.toFixed(5)} ${s.toFixed(5)} ${(-s).toFixed(5)} ${c.toFixed(5)} ${o[0].toFixed(3)} ${o[1].toFixed(3)} Tm`;
        } });
      const mk = s => doc.addStream(new mupdf.Buffer(s), doc.newDictionary());
      const arr = doc.newArray(), existing = obj.get("Contents");
      const ours = mk(`q /BindGS gs ${ops} Q`);
      if (!under) arr.push(mk("q"));
      if (under) arr.push(ours);
      if (existing && !existing.isNull()) { if (existing.isArray()) existing.forEach(x => arr.push(x)); else arr.push(existing); }
      if (!under) { arr.push(mk("Q")); arr.push(ours); }
      obj.put("Contents", arr);
    }
  }

  function watermark(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password);
    const text = o.text || "CONFIDENTIAL", size = num(o.size, 60), a = num(o.angle, 45) * Math.PI / 180, tile = !!o.tile;
    const [r, g, b] = hexRgb(o.color || "#ff0000");
    drawOnPages(doc, parsePages(o.pages, doc.countPages()), ({ bounds, W, H, font, place }) => {
      const w = textWidth(font, text, size), d = [Math.cos(a), -Math.sin(a)], up = [-Math.sin(a), -Math.cos(a)];
      const spots = [];
      if (tile) for (let x = 40; x < W; x += w + 120) for (let y = size + 40; y < H; y += size * 4) spots.push([x + w / 2, y]);
      else spots.push([W / 2, H / 2]);
      return spots.map(([cx, cy]) => {
        const ox = bounds[0] + cx - d[0] * w / 2 - up[0] * size * 0.3, oy = bounds[1] + cy - d[1] * w / 2 - up[1] * size * 0.3;
        return `BT ${r} ${g} ${b} rg /BindF ${size} Tf ${place(ox, oy, a)} ${hexText(text)} Tj ET`;
      }).join("\n");
    }, { under: o.layer === "under", opacity: Math.min(1, Math.max(0, num(o.opacity, 0.25))) });
    return out1(`${stem(name)}_watermarked.pdf`, save(doc));
  }

  function pageNumbers(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password), total = doc.countPages();
    const fmt = o.format || "{n} / {total}", start = int(o.start, 1), size = num(o.size, 10), [vert, horiz] = (o.position || "bottom-center").split("-");
    const pages = parsePages(o.pages, total);
    for (const p of pages) {
      const label = fmt.replace("{n}", String(p + start)).replace("{total}", String(total));
      drawOnPages(doc, [p], ({ bounds, W, H, font, place }) => {
        const w = textWidth(font, label, size), m = 28;
        const x = { left: m, center: (W - w) / 2, right: W - m - w }[horiz], y = vert === "bottom" ? H - m : m + size;
        return `BT 0 0 0 rg /BindF ${size} Tf ${place(bounds[0] + x, bounds[1] + y, 0)} ${hexText(label)} Tj ET`;
      });
    }
    return out1(`${stem(name)}_numbered.pdf`, save(doc));
  }

  function metadata(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password);
    if (o.strip_all) stripMeta(doc);
    else for (const [k, key] of [["title", "info:Title"], ["author", "info:Author"], ["subject", "info:Subject"], ["keywords", "info:Keywords"]])
      if (o[k]) doc.setMetaData(key, String(o[k]));
    return out1(`${stem(name)}_meta.pdf`, save(doc));
  }

  /* ---------- security ---------- */
  function protect(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password);
    if (!o.user_pw && !o.owner_pw) throw new UserError("Set a user password and/or an owner password");
    let perm = -1;  // all bits set
    if (o.no_print) perm &= ~(4 | 2048);
    if (o.no_copy) perm &= ~16;
    if (o.no_modify) perm &= ~(8 | 32 | 256 | 1024);
    const outb = bytes(doc.saveToBuffer(`garbage=3,compress=yes,encrypt=aes-256,owner-password=${o.owner_pw || o.user_pw},user-password=${o.user_pw || ""},permissions=${perm}`));
    return out1(`${stem(name)}_protected.pdf`, outb);
  }
  function unlock(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password);
    return out1(`${stem(name)}_unlocked.pdf`, save(pagesToDoc(doc, Array.from({ length: doc.countPages() }, (_, i) => i))));
  }

  function redact(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password);
    let terms = String(o.terms || "").split(/[\n,;]/).map(s => s.trim()).filter(Boolean);
    const presets = { email: /[\w.+-]+@[\w-]+\.[\w.-]+/g, phone: /\+?\d[\d\s().-]{7,}\d/g, ssn: /\b\d{3}-\d{2}-\d{4}\b/g, card: /\b(?:\d[ -]*?){13,16}\b/g };
    const rx = String(o.patterns_preset || "").split("+").filter(p => presets[p]).map(p => presets[p]);
    if (o.regex) { for (const t of terms) { try { rx.push(new RegExp(t, "g")); } catch { throw new UserError(`"${t}" is not a valid regular expression`); } } terms = []; }
    if (!terms.length && !rx.length) throw new UserError("Provide terms to redact");
    const fill = hexRgb(o.fill || "#000000");
    let count = 0;
    for (let p = 0; p < doc.countPages(); p++) {
      const pg = doc.loadPage(p), needles = [...terms];
      if (rx.length) { const text = pg.toStructuredText("preserve-whitespace").asText(); for (const r of rx) for (const m of text.matchAll(r)) needles.push(m[0].trim()); }
      let hits = 0;
      for (const needle of new Set(needles)) {
        if (!needle) continue;
        for (const quads of pg.search(needle)) for (const q of quads) {
          const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
          const an = pg.createAnnotation("Redact");
          an.setRect([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
          try { an.setInteriorColor(fill); } catch {}
          hits++;
        }
      }
      if (hits) { pg.applyRedactions(true, 2, 0, 0); count += hits; }
    }
    if (o.strip_meta !== false) stripMeta(doc);
    return out1(`${stem(name)}_redacted.pdf`, save(doc, "clean=yes"));
  }

  /* ---------- conversion ---------- */
  function pdfToImages(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password), dpi = int(o.dpi, 150), jpg = o.format === "jpg", sc = dpi / 72;
    return parsePages(o.pages, doc.countPages()).map(p => {
      const pix = doc.loadPage(p).toPixmap(Matrix.scale(sc, sc), ColorSpace.DeviceRGB, false);
      return { name: `${stem(name)}_p${p + 1}.${jpg ? "jpg" : "png"}`, data: new Uint8Array(jpg ? pix.asJPEG(int(o.quality, 85), false) : pix.asPNG()) };
    });
  }
  function imagesToPdf(files, o) {
    const items = o.sort === "name" ? [...files].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())) : files;
    const sizes = { a4: [595, 842], letter: [612, 792] }, margin = num(o.margin, 0), mode = o.page_size || "fit";
    const doc = new PDFDocument();
    items.forEach((f, i) => {
      let img;
      try { img = new Image(f.data); } catch { throw new UserError(`${f.name} is not a supported image (use JPG or PNG)`); }
      const w = img.getWidth(), h = img.getHeight();
      let pw, ph;
      if (mode === "fit") { pw = w * 0.75; ph = h * 0.75; }
      else { [pw, ph] = sizes[mode] || sizes.a4; if (o.landscape || (w > h)) [pw, ph] = [ph, pw]; }
      const aw = pw - margin * 2, ah = ph - margin * 2, s = Math.min(aw / w, ah / h), dw = w * s, dh = h * s;
      const x = margin + (aw - dw) / 2, y = margin + (ah - dh) / 2;
      const res = doc.newDictionary(), xo = doc.newDictionary();
      xo.put("Im0", doc.addImage(img)); res.put("XObject", xo);
      const page = doc.addPage([0, 0, pw, ph], 0, res, `q ${dw.toFixed(3)} 0 0 ${dh.toFixed(3)} ${x.toFixed(3)} ${y.toFixed(3)} cm /Im0 Do Q`);
      doc.insertPage(-1, page);
    });
    return out1("images.pdf", save(doc));
  }
  function pdfToText(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password), mode = o.mode || "text";
    const parts = parsePages(o.pages, doc.countPages()).map((p, k) => {
      const st = doc.loadPage(p).toStructuredText(mode === "text" ? "preserve-whitespace" : "preserve-whitespace,preserve-images");
      return mode === "html" ? st.asHTML(k) : mode === "json" ? JSON.parse(st.asJSON()) : st.asText();
    });
    const body = mode === "json" ? JSON.stringify(parts, null, 2) : mode === "html" ? `<!doctype html><meta charset="utf-8">${parts.join("\n")}` : parts.join("\n\n");
    return out1(`${stem(name)}.${mode === "text" ? "txt" : mode}`, enc.encode(body));
  }

  /* ---------- compare ---------- */
  const esc = s => s.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  function textLines(data, pw, withPages) {
    const doc = openPdf(data, pw), out = [];
    for (let p = 0; p < doc.countPages(); p++)
      for (const l of doc.loadPage(p).toStructuredText("preserve-whitespace").asText().split("\n")) out.push(withPages ? `[p${p + 1}] ${l}` : l);
    return out;
  }
  function compare(files, o) {
    const [a, b] = files, A = textLines(a.data, o.password, o.show_pages), B = textLines(b.data, o.password, o.show_pages);
    const n = A.length, m = B.length;
    if (n * m > 4e7) throw new UserError("These documents are too long to compare in the browser");
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const rows = []; let i = 0, j = 0, same = 0;
    const flush = () => { if (same) { if (o.full) {} } same = 0; };
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) { if (o.full) rows.push(["", A[i], B[j]]); i++; j++; }
      else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) { rows.push(["add", "", B[j]]); j++; }
      else { rows.push(["del", A[i], ""]); i++; }
    }
    const changes = rows.filter(r => r[0]).length;
    const html = `<!doctype html><meta charset="utf-8"><title>Comparison</title><style>body{font:14px/1.4 system-ui,sans-serif;margin:16px}table{border-collapse:collapse;width:100%;table-layout:fixed}td{padding:2px 8px;vertical-align:top;white-space:pre-wrap;word-break:break-word;border-bottom:1px solid #eee}th{text-align:left;padding:6px 8px;background:#0A1033;color:#fff}.add td:nth-child(2){background:#d4f7e0}.del td:nth-child(1){background:#ffd9e2}</style><p><b>${changes}</b> changed line${changes === 1 ? "" : "s"}.</p><table><tr><th>${esc(a.name)}</th><th>${esc(b.name)}</th></tr>${rows.map(r => `<tr class="${r[0]}"><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join("")}</table>`;
    return out1("comparison.html", enc.encode(changes === 0 && !o.full ? html.replace("<table>", "<p>No differences in the text.</p><table>") : html));
  }

  /* ---------- OCR support (glue in the page calls these) ---------- */
  function renderPagesPng(file, dpi, password, only) {
    const doc = openPdf(file.data, password), sc = dpi / 72, out = [];
    for (let p = 0; p < doc.countPages(); p++) {
      const pg = doc.loadPage(p);
      const hasText = pg.toStructuredText("preserve-whitespace").asText().trim().length > 10;
      out.push({ page: p, hasText, png: only && !only(p, hasText) ? null : new Uint8Array(pg.toPixmap(Matrix.scale(sc, sc), ColorSpace.DeviceRGB, false).asPNG()) });
    }
    return out;
  }
  function assemble(origData, password, replacements) {   // replacements: {pageIndex: pdfBytes}
    const src = openPdf(origData, password), out = new PDFDocument(), map = out.newGraftMap();
    for (let p = 0; p < src.countPages(); p++) {
      if (replacements[p]) { const r = openPdf(replacements[p]); out.newGraftMap().graftPage(-1, r, 0); }
      else map.graftPage(-1, src, p);
    }
    return save(out);
  }


  /* ---------- repair, extract images, remove blank pages, booklet order ---------- */
  function repair(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password);   // MuPDF rebuilds a broken xref table while opening
    const outb = o.rebuild
      ? save(pagesToDoc(doc, Array.from({ length: doc.countPages() }, (_, i) => i)), "clean=yes")
      : bytes(doc.saveToBuffer("garbage=4,clean=yes,compress=yes"));
    return out1(`${stem(name)}_repaired.pdf`, outb);
  }

  function extractImages(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password), minPx = int(o.min_size, 50), seen = new Set(), out = [];
    const asPng = o.format === "png";
    for (const p of parsePages(o.pages, doc.countPages())) {
      const pg = doc.loadPage(p);
      const res = pg.getObject().getInheritable("Resources"), xo = res && !res.isNull() ? res.get("XObject") : null;
      if (!xo || xo.isNull()) continue;
      let k = 0;
      xo.forEach(val => {
        try {
          if (!val.isIndirect() || seen.has(val.asIndirect())) return;
          const st = val.get("Subtype"); if (!st || !st.isName() || st.asName() !== "Image") return;
          seen.add(val.asIndirect());
          const img = doc.loadImage(val); if (img.getWidth() < minPx && img.getHeight() < minPx) return;
          k++;
          const filter = val.get("Filter"), isJpeg = filter && !filter.isNull() && (filter.isName() ? filter.asName() === "DCTDecode" : filter.isArray() && filter.length === 1 && filter.get(0).asName() === "DCTDecode");
          if (isJpeg && !asPng) out.push({ name: `${stem(name)}_p${p + 1}_img${k}.jpg`, data: bytes(val.readRawStream()) });
          else { let pix = img.toPixmap(); const t = pix.getColorSpace()?.getType(); if (t && t !== "Gray" && t !== "RGB") pix = pix.convertToColorSpace(ColorSpace.DeviceRGB, false); out.push({ name: `${stem(name)}_p${p + 1}_img${k}.png`, data: new Uint8Array(pix.asPNG()) }); }
        } catch { /* skip images that cannot be decoded */ }
      });
    }
    if (!out.length) throw new UserError("No images found on those pages (images smaller than the minimum size are skipped)");
    return out;
  }

  function removeBlank(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password), n = doc.countPages();
    const thr = { low: 0.0002, medium: 0.001, high: 0.004 }[o.sensitivity || "medium"] ?? 0.001;
    const keep = [];
    for (let p = 0; p < n; p++) {
      const pg = doc.loadPage(p);
      const text = pg.toStructuredText("preserve-whitespace").asText().replace(/\s/g, "");
      let blank = false;
      if (text.length <= 20) {
        const pix = pg.toPixmap(Matrix.scale(0.45, 0.45), ColorSpace.DeviceGray, false), px = pix.getPixels(), w = pix.getWidth(), h = pix.getHeight(), st = pix.getStride();
        let ink = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px[y * st + x] < 200) ink++;
        blank = ink / (w * h) < thr;
      }
      if (!blank) keep.push(p);
    }
    if (keep.length === n) throw new UserError("No blank pages found - your file is unchanged. Try a higher sensitivity.");
    if (!keep.length) throw new UserError("Every page looks blank. Try a lower sensitivity.");
    return out1(`${stem(name)}_no_blanks.pdf`, save(pagesToDoc(doc, keep)));
  }

  function booklet(files, o) {
    const { name, data } = files[0], doc = openPdf(data, o.password), n = doc.countPages(), n4 = Math.ceil(n / 4) * 4, order = [];
    for (let k = 0; k < n4 / 4; k++) {
      const a = n4 - 1 - 2 * k, b = 2 * k, c = 2 * k + 1, d = n4 - 2 - 2 * k;
      order.push(...(o.binding === "right" ? [b, a, d, c] : [a, b, c, d]));
    }
    const first = doc.loadPage(0).getBounds(), out = new PDFDocument(), map = out.newGraftMap();
    for (const i of order) {
      if (i < n) map.graftPage(-1, doc, i);
      else out.insertPage(-1, out.addPage([0, 0, first[2] - first[0], first[3] - first[1]], 0, out.newDictionary(), ""));
    }
    return out1(`${stem(name)}_booklet.pdf`, save(out));
  }

  /* ---------- thumbnails ---------- */
  function thumbs(file, start, count, width, password) {
    const doc = openPdf(file.data, password), total = doc.countPages(), out = [];
    for (let p = Math.max(0, start); p < Math.min(total, start + Math.max(1, Math.min(count, 120))); p++) {
      const pg = doc.loadPage(p), b = pg.getBounds(), s = Math.max(0.05, width / Math.max(1, b[2] - b[0]));
      out.push(new Uint8Array(pg.toPixmap(Matrix.scale(s, s), ColorSpace.DeviceRGB, false).asJPEG(62, false)));
    }
    return { pages: total, start, thumbs: out };
  }

  const unavailable = () => { throw new UserError("This tool needs the desktop edition (run.bat). It is not available in the browser version."); };
  const TOOLS = { merge, split, organize, rotate, crop, compress, watermark, page_numbers: pageNumbers, metadata, protect, unlock, redact,
    pdf_to_images: pdfToImages, images_to_pdf: imagesToPdf, pdf_to_text: pdfToText, compare, repair, extract_images: extractImages,
    remove_blank: removeBlank, booklet, pdf_to_word: unavailable, office_to_pdf: unavailable };

  function run(tool, files, opts) {
    const fn = TOOLS[tool];
    if (!fn) throw new UserError("Unknown tool");
    if (!TOOLS[tool].multi && !["merge", "images_to_pdf", "compare"].includes(tool)) return files.flatMap(f => fn([f], opts));
    return fn(files, opts);
  }
  return { run, thumbs, renderPagesPng, assemble, parsePages, UserError };
}

/* minimal ZIP writer (store, no compression) */
export function zipStore(entries) {
  const enc = new TextEncoder(), crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc = d => { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = crcT[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const parts = [], central = []; let off = 0; const seen = {};
  for (const e of entries) {
    seen[e.name] = (seen[e.name] || 0) + 1;
    const nm = enc.encode(seen[e.name] > 1 ? `${seen[e.name]}_${e.name}` : e.name), c = crc(e.data), sz = e.data.length;
    const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint32(14, c, true); lh.setUint32(18, sz, true); lh.setUint32(22, sz, true); lh.setUint16(26, nm.length, true);
    parts.push(new Uint8Array(lh.buffer), nm, e.data);
    const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint32(16, c, true); ch.setUint32(20, sz, true); ch.setUint32(24, sz, true); ch.setUint16(28, nm.length, true); ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), nm); off += 30 + nm.length + sz;
  }
  const csz = central.reduce((a, p) => a + p.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, csz, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}
