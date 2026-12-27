/* PagiTools shared module: layout chrome, icons, API helpers, page-range grammar, file handoff. */
(() => {
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* Every group that appears in TOOLS must be listed here: tool.js builds the
   workspace sidebar from Object.keys(GROUPS) and reads GROUPS[t.group].c, so
   a missing group hides its tools entirely and throws when one is selected.
   Transform and Privacy arrived with the image tools.

   Colours are CSS variables rather than hex so the workspace follows the
   light/dark theme. */
const GROUPS = {
  Organize:  { c: "var(--blue)",   blurb: "Arrange, cut and combine pages." },
  Optimize:  { c: "var(--cyan)",   blurb: "Make files smaller or searchable." },
  Convert:   { c: "var(--pink)",   blurb: "Move between PDF, images, Office and text." },
  Edit:      { c: "#e08a00",       blurb: "Mark up pages and fix metadata." },
  Security:  { c: "var(--violet)", blurb: "Lock, unlock and permanently redact." },
  Advanced:  { c: "var(--ok)",     blurb: "Compare documents." },
  Transform: { c: "var(--blue)",   blurb: "Resize, crop, rotate and flip images." },
  Privacy:   { c: "var(--violet)", blurb: "See and strip hidden metadata." },
};

/* 48x48 line pictograms */
const ICONS = {
  merge: '<rect x="6" y="6" width="22" height="28" rx="2"/><rect x="16" y="14" width="22" height="28" rx="2"/><path d="M22 24h10M22 30h10"/>',
  split: '<rect x="10" y="5" width="28" height="38" rx="2"/><path d="M10 24h28" stroke-dasharray="4 3"/><path d="M24 12v6m-3-3l3-3 3 3M24 36v-6m-3 3l3 3 3-3"/>',
  organize: '<rect x="5" y="6" width="16" height="20" rx="2"/><rect x="27" y="6" width="16" height="20" rx="2"/><rect x="5" y="31" width="16" height="12" rx="2"/><path d="M27 37h16m-4-4l4 4-4 4"/>',
  rotate: '<rect x="13" y="14" width="22" height="26" rx="2"/><path d="M40 16a18 18 0 0 0-30-6M10 4v7h7"/>',
  crop: '<path d="M13 4v31h31M4 13h31v31"/>',
  compress: '<rect x="12" y="5" width="24" height="38" rx="2"/><path d="M19 15l5 5 5-5M19 33l5-5 5 5"/>',
  ocr: '<path d="M6 16V8a2 2 0 0 1 2-2h8M32 6h8a2 2 0 0 1 2 2v8M42 32v8a2 2 0 0 1-2 2h-8M16 42H8a2 2 0 0 1-2-2v-8"/><path d="M15 17h18M15 24h18M15 31h11"/>',
  pdf_to_images: '<rect x="5" y="8" width="20" height="30" rx="2"/><rect x="24" y="14" width="20" height="26" rx="2"/><circle cx="32" cy="22" r="2.5"/><path d="M26 38l7-9 5 6 3-3 3 6"/>',
  images_to_pdf: '<rect x="4" y="12" width="20" height="26" rx="2"/><circle cx="12" cy="20" r="2.5"/><path d="M6 36l7-9 5 6 3-3"/><rect x="28" y="6" width="16" height="34" rx="2"/><path d="M32 16h8M32 22h8"/>',
  pdf_to_word: '<rect x="8" y="5" width="32" height="38" rx="2"/><path d="M14 17l3 14 5-11 5 11 3-14"/>',
  office_to_pdf: '<rect x="8" y="5" width="32" height="38" rx="2"/><path d="M18 33V15h7a5 5 0 0 1 0 10h-7"/>',
  pdf_to_text: '<rect x="8" y="5" width="32" height="38" rx="2"/><path d="M14 14h20M14 21h20M14 28h20M14 35h11"/>',
  watermark: '<rect x="8" y="5" width="32" height="38" rx="2"/><path d="M14 34L34 14" stroke-width="5" opacity=".5"/><path d="M14 14h8M26 34h8"/>',
  page_numbers: '<rect x="8" y="5" width="32" height="38" rx="2"/><path d="M21 22l-2 12M29 22l-2 12M16 26h16M15 31h16"/>',
  metadata: '<path d="M6 6h18l18 18-16 16L6 24z"/><circle cx="15" cy="15" r="2.5"/>',
  protect: '<rect x="10" y="21" width="28" height="22" rx="3"/><path d="M16 21v-6a8 8 0 0 1 16 0v6"/><circle cx="24" cy="32" r="2.5"/>',
  unlock: '<rect x="10" y="21" width="28" height="22" rx="3"/><path d="M16 21v-6a8 8 0 0 1 15-4"/><circle cx="24" cy="32" r="2.5"/>',
  redact: '<rect x="8" y="5" width="32" height="38" rx="2"/><path d="M14 14h20M14 35h14"/><rect x="12" y="21" width="24" height="8" fill="currentColor"/>',
  repair: '<rect x="10" y="5" width="28" height="38" rx="2"/><path d="M24 17v14M17 24h14"/>',
  extract_images: '<rect x="6" y="6" width="22" height="30" rx="2"/><path d="M12 30l5-7 4 5 3-3 4 5"/><path d="M34 16h8m-3-3l3 3-3 3"/>',
  remove_blank: '<rect x="10" y="5" width="28" height="38" rx="2" stroke-dasharray="4 3"/><path d="M18 18l12 12M30 18L18 30"/>',
  booklet: '<path d="M24 9v31"/><path d="M24 9c-5-3-12-3-18-1v31c6-2 13-2 18 1 5-3 12-3 18-1V8c-6-2-13-2-18 1z"/>',
  compare: '<rect x="4" y="7" width="18" height="30" rx="2"/><rect x="26" y="11" width="18" height="30" rx="2"/><path d="M9 16h8M9 22h8M31 20h8M31 26h4"/>',
  /* image tools - kept in step with site/src/components/Icon.astro */
  img_compress: '<rect x="5" y="9" width="38" height="30" rx="2"/><circle cx="15" cy="19" r="3"/><path d="M8 34l8-9 5 5 4-4 7 8"/><path d="M34 14l5 5-5 5" stroke-width="2.8"/>',
  img_convert: '<rect x="4" y="8" width="20" height="20" rx="2"/><circle cx="11" cy="15" r="2.3"/><path d="M6 25l5-5 3 3 2-2 4 4"/><rect x="24" y="20" width="20" height="20" rx="2"/><path d="M28 14h10m-3-3l3 3-3 3" stroke-width="2.8"/>',
  img_resize: '<rect x="5" y="9" width="24" height="20" rx="2"/><path d="M33 23h10v16H23v-7" stroke-dasharray="4 3"/><path d="M36 32l7 7m0-7v7h-7" stroke-width="2.6"/>',
  img_crop: '<path d="M13 4v31h31M4 13h31v31"/><circle cx="24" cy="24" r="3" fill="currentColor" stroke="none"/>',
  img_rotate: '<rect x="6" y="16" width="22" height="22" rx="2"/><path d="M34 32a14 14 0 0 0-10-24M22 4l4 4-4 4"/><path d="M38 24l4 4-4 4" stroke-width="2.6"/>',
  img_exif: '<rect x="5" y="9" width="38" height="30" rx="2"/><circle cx="15" cy="19" r="3"/><path d="M8 34l8-9 5 5"/><circle cx="33" cy="29" r="7"/><path d="M33 26v3.5l2.5 2"/>',
  img_heic: '<rect x="5" y="7" width="22" height="34" rx="3"/><path d="M13 11h6"/><path d="M11 30l5-6 4 4"/><path d="M31 24h12m-4-4l4 4-4 4" stroke-width="2.8"/><path d="M34 34h9v7h-9z" stroke-dasharray="3 2"/>',
};
const ICON = (id, cls = "ico") =>
  `<svg class="${cls}" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[id] || ICONS.merge}</svg>`;

const fmt = n => n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB" : (n / 1048576).toFixed(n < 10485760 ? 2 : 1) + " MB";

const getTools = () => Engine.tools();

/* page-range grammar: 1-3,5,8-,last,last-1 (reverse). Returns zero-based indexes or {error}. */
function parsePages(spec, total) {
  spec = (spec || "").trim().toLowerCase();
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
    else return { error: `"${part}" is not a page or range` };
  }
  const bad = out.find(p => p < 0 || p >= total);
  if (bad !== undefined) return { error: `Page ${bad + 1} is out of range - the document has ${total} pages` };
  return out;
}
/* collapse sorted indexes into "1-3,5" */
function collapse(idx) {
  const a = [...new Set(idx)].sort((x, y) => x - y), parts = [];
  for (let i = 0; i < a.length;) {
    let j = i; while (a[j + 1] === a[j] + 1) j++;
    parts.push(j > i ? `${a[i] + 1}-${a[j] + 1}` : `${a[i] + 1}`); i = j + 1;
  }
  return parts.join(",");
}

/* hand a file from one page to another via IndexedDB */
const idb = () => new Promise((res, rej) => {
  const r = indexedDB.open("bindery", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("h");
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function handoffPut(files) {
  const db = await idb();
  return new Promise((res, rej) => { const t = db.transaction("h", "readwrite"); t.objectStore("h").put(files, "files"); t.oncomplete = res; t.onerror = () => rej(t.error); });
}
async function handoffTake() {
  const db = await idb();
  return new Promise(res => {
    const t = db.transaction("h", "readwrite"), s = t.objectStore("h"), g = s.get("files");
    g.onsuccess = () => { s.delete("files"); res(g.result || []); }; g.onerror = () => res([]);
  });
}

/* contents list, grouped like a book's table of contents */
function toc(el, tools, { q = "", group = "" } = {}) {
  q = q.trim().toLowerCase();
  const list = Object.values(tools).filter(t =>
    (!group || t.group === group) && (!q || (t.title + " " + (t.desc || "") + " " + t.group).toLowerCase().includes(q)));
  if (!list.length) { el.innerHTML = `<p class="toc-empty">No tool matches "${q.replace(/[<>&]/g, "")}". Try "split", "redact" or "compress".</p>`; return 0; }
  el.innerHTML = Object.keys(GROUPS).filter(g => list.some(t => t.group === g)).map(g => `
    <div class="toc-group" style="--gc:${GROUPS[g].c}">
      <header><h3>${g}</h3><p>${GROUPS[g].blurb}</p></header>
      <div class="toc-rows">${list.filter(t => t.group === g).map(t => `
        <a class="toc-row" href="tool.html?id=${t.id}">${ICON(t.id)}
          <div><div class="l1"><span class="nm">${t.title}</span><span class="lead"></span><span class="ct">${Engine.unavailable(t.id) ? "desktop edition only" : Engine.usesCloud(t.id) ? "cloud API" : t.opts.length + " option" + (t.opts.length === 1 ? "" : "s")}</span></div>
          <div class="ds">${t.desc || ""}</div></div></a>`).join("")}</div>
    </div>`).join("");
  return list.length;
}

/* header + footer.
   v2: Astro renders the masthead and footer as real markup, so there is
   nothing to inject. Bail out rather than replacing the new chrome with the
   old one. The function is kept because tool.js still calls it. */
function chrome(active) {
  if (document.querySelector(".masthead")) {
    // Reflect the active page on the already-rendered nav.
    const map = { work: "/tool.html", tools: "/tools.html", guide: "/guide.html" };
    const href = map[active];
    if (href) {
      const link = document.querySelector(`.masthead nav a[href="${href}"]`);
      if (link) link.setAttribute("aria-current", "page");
    }
    return;
  }
  return legacyChrome(active);
}

function legacyChrome(active) {
  const logo = `<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M4 2h13l7 7v17H4z" fill="#2332FF" stroke="#0A1033" stroke-width="1.8" stroke-linejoin="round"/><path d="M17 2v7h7" fill="#FFE14D" stroke="#0A1033" stroke-width="1.8" stroke-linejoin="round"/><path d="M9 15h10M9 19h10M9 23h6" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>`;
  const cur = k => active === k ? ' aria-current="page"' : "";
  const h = $("#site-header");
  if (h) h.outerHTML = `<header class="top"><div class="wrap bar">
    <a class="logo" href="index.html">${logo}<span>PagiTools</span></a>
    <nav aria-label="Main"><a href="tools.html"${cur("tools")}>All tools</a><a href="tool.html"${cur("work")}>Workspace</a><a href="guide.html"${cur("guide")}>Guide</a></nav>
    <a class="btn primary sm" href="tool.html">Start a job</a></div></header>`;
  const f = $("#site-footer");
  if (f) f.outerHTML = `<footer class="foot"><div class="wrap foot-grid">
    <div><a class="logo" href="index.html" style="color:var(--ink)">${logo}<span>PagiTools</span></a>
    <p class="small">PDF tools with every setting exposed. No account, nothing stored, no page limits.</p></div>
    <div><h4>Organize</h4><a href="tool.html?id=merge">Merge</a><a href="tool.html?id=split">Split</a><a href="tool.html?id=organize">Organize pages</a><a href="tool.html?id=rotate">Rotate</a></div>
    <div><h4>Convert and secure</h4><a href="tool.html?id=compress">Compress</a><a href="tool.html?id=pdf_to_word">PDF to Word</a><a href="tool.html?id=protect">Protect</a><a href="tool.html?id=redact">Redact</a></div>
    <div><h4>Help</h4><a href="guides.html">PDF guides</a><a href="guide.html#ranges">Page ranges</a><a href="guide.html#faq">Questions</a><a href="about.html">About</a><a href="privacy.html">Privacy</a></div>
    </div></footer>`;
}

/* v2 removed two things that used to live here:

   - The JS page transition (a blue sheet wiped across, then location.href
     was set after a 400ms timeout). The site now uses the native
     cross-document View Transitions API from CSS, which is faster, does
     not delay navigation, and degrades to an ordinary navigation.

   - Service worker registration, which the Astro layout now owns so that
     every page registers it the same way. */

window.B = { $, $$, GROUPS, ICON, ICONS, fmt, getTools, parsePages, collapse, handoffPut, handoffTake, toc, chrome };
})();
