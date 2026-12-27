(async () => {
const { $, $$, GROUPS, ICON, fmt, getTools, parsePages, collapse, handoffTake, chrome } = B;
const embed = document.body.dataset.embedTool || "";
if (!embed) chrome("work");
const main = embed ? $("#ws-main") : $("#main");
if (!main) return;
let tools, caps = {};
try { tools = await getTools(); }
catch { main.innerHTML = '<div class="err"><b>The server is not reachable.</b>Start it with run.bat, then open http://127.0.0.1:8010/tool.html.</div>'; return; }
caps = await Engine.caps();

const NEEDS = {
  ocr: ["ocr", "OCR needs Tesseract and the <code>ocrmypdf</code> package. See the install steps in the guide."],
  office_to_pdf: ["office", "Office to PDF needs LibreOffice installed on this computer. See the install steps in the guide."],
  pdf_to_word: ["word", "PDF to Word needs the <code>pdf2docx</code> package: run <code>pip install pdf2docx</code> in the project's virtual environment."],
};
const FOLLOW = ["compress", "organize", "split", "rotate", "watermark", "page_numbers", "protect", "redact", "ocr", "pdf_to_word", "pdf_to_images", "metadata"];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pretty = v => v === "" ? "None" : String(v).replace(/_/g, " ").replace(/^./, c => c.toUpperCase());
const isPdf = f => /\.pdf$/i.test(f.name);
let uid = 0;

const S = { id: null, files: [], opts: {}, result: null, busy: false, pv: null, order: [] };
const thumbMemo = new Map();
const BIG = 150 * 1048576, MAX_BROWSER = 800 * 1048576;
function dropResult() { if (S.result && S.result.url) URL.revokeObjectURL(S.result.url); S.result = null; }
function dropPv() { ((S.pv && S.pv.thumbs) || []).forEach(u => { if (String(u).startsWith("blob:")) URL.revokeObjectURL(u); }); S.pv = null; }

/* ---------- sidebar ---------- */
const side = $("#side");
if (side) {
  side.innerHTML = Object.keys(GROUPS).map(g => `<div><p class="side-group" style="--gc:${GROUPS[g].c}">${g}</p>` +
    Object.values(tools).filter(t => t.group === g).map(t => `<button data-id="${t.id}" style="--gc:${GROUPS[g].c}">${ICON(t.id, "")}<span>${t.title}</span>${Engine.unavailable(t.id) ? '<span class="desk-badge">Desktop</span>' : Engine.usesCloud(t.id) ? '<span class="desk-badge">Cloud</span>' : ""}</button>`).join("") + "</div>").join("");
  side.addEventListener("click", e => { const b = e.target.closest("button"); if (b) { choose(b.dataset.id); closeSide(); } });
}
const sidePanel = document.querySelector(".side-panel");
const sideToggle = document.getElementById("side-toggle");
function closeSide() {
  if (!sidePanel || !sideToggle) return;
  sidePanel.classList.remove("open");
  sideToggle.setAttribute("aria-expanded", "false");
}
sideToggle?.addEventListener("click", () => {
  const open = sideToggle.getAttribute("aria-expanded") !== "true";
  sideToggle.setAttribute("aria-expanded", String(open));
  sidePanel?.classList.toggle("open", open);
});

/* ---------- choose tool ---------- */
function choose(id, push = true) {
  if (!tools[id]) id = "merge";
  S.id = id; dropResult(); dropPv(); S.order = [];
  const t = tools[id];
  S.opts = Object.fromEntries(t.opts.map(o => [o.name, o.default ?? (o.type === "checkbox" ? false : "")]));
  if (!t.multi && false) S.files = S.files.slice(0, 1);
  if (push && !embed) history.replaceState(null, "", "?id=" + id);
  if (!embed) document.title = t.title + " - PagiTools";
  $$("#side button").forEach(b => b.setAttribute("aria-current", b.dataset.id === id));
  if (sideToggle) sideToggle.querySelector("span").textContent = "Change tool · " + t.title;
  /* Landing pages wait until a file is chosen before fetching the WASM engine. */
  if (!embed && !String(id).startsWith("img_")) Engine.warm(id);
  build();
}

/* ---------- skeleton ---------- */
function build() {
  const t = tools[S.id], gc = GROUPS[t.group].c;
  main.style.setProperty("--gc", gc);
  const need = NEEDS[S.id], missing = need && caps[need[0]] === false;
  main.innerHTML = `
    ${embed ? "" : `<div class="ws-head">${ICON(S.id, "big")}<h1>${t.title}</h1></div>
    <p class="ws-desc">${t.desc || ""}${t.multi ? "" : (Engine.plusOn && Engine.usesCloud(S.id) && !Engine.plusPaid ? " Free use is one file at a time. Batch conversion is part of PagiTools Plus." : " Add several files to run the same job on each; you get a zip back.")}</p>`}
    ${Engine.usesCloud(S.id) ? `<div class="banner"><b>Runs on PagiTools' cloud API.</b> PDF to Word and Office to PDF need software a browser cannot run, so this one conversion is uploaded to api.pagitools.com. The other 28 tools stay 100% in your browser.</div>` : ""}
    ${Engine.usesCloud(S.id) && Engine.plusOn ? `<div class="banner" id="plus-allowance"></div>` : ""}
    ${missing ? `<div class="banner"><b>${Engine.unavailable(S.id) ? (Engine.apiBase ? "Conversion API unavailable." : "Not in the browser version.") : "Not available on this computer yet."}</b> ${Engine.unavailable(S.id) ? (Engine.apiBase ? "PDF to Word and Office to PDF need PagiTools' conversion API, which could not be reached. The other tools still run in your browser." : "This tool needs the desktop edition. Start PagiTools with run.bat on your own computer.") : need[1]}</div>` : ""}
    <label class="dz" id="dz" tabindex="0"><b id="dz-t"></b><small id="dz-s"></small>
      <input class="sr" type="file" id="inp" ${Engine.plusOn && Engine.usesCloud(S.id) && !Engine.plusPaid ? "" : "multiple"} accept="${t.accept || ""}"></label>
    <div id="warn"></div>
    <div class="tray" id="tray"></div>
    <div id="picker"></div>
    <div class="panel" id="optp" ${t.opts.length ? "" : "hidden"}><h2>Options</h2><form id="opts" autocomplete="off"></form><div id="moreWrap"></div></div>
    <div class="runbar"><div class="info" id="info"></div><button class="btn ghost" id="cancel" hidden>Cancel</button><button class="btn" id="run"></button><div class="prog" id="prog"></div></div>
    <div id="err" role="alert"></div><div id="result" role="status" aria-live="polite"></div>`;
  const dz = $("#dz"), inp = $("#inp");
  dz.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inp.click(); } });
  inp.addEventListener("change", () => { addFiles([...inp.files]); inp.value = ""; });
  ["dragenter", "dragover"].forEach(n => dz.addEventListener(n, e => { e.preventDefault(); dz.classList.add("over"); }));
  ["dragleave", "drop"].forEach(n => dz.addEventListener(n, e => { e.preventDefault(); dz.classList.remove("over"); }));
  dz.addEventListener("drop", e => addFiles([...e.dataTransfer.files]));
  $("#run").addEventListener("click", run);
  $("#cancel").addEventListener("click", () => Engine.cancel());
  buildOptions(); refresh();
  paintPlus();
}
async function paintPlus() {
  const box = $("#plus-allowance");
  if (!box || !Engine.plusOn || !Engine.usesCloud(S.id)) return;
  try {
    const s = await Engine.plusStatus();
    if (!s.enabled) { box.hidden = true; return; }
    const left = s.remaining;
    const plan = s.paid ? "Plus" : "Free";
    box.innerHTML = `<b>${plan} conversions left today: ${left} of ${s.limit}.</b> ` +
      (s.paid ? "Batch conversion and queue priority are on." : `Free use is one file at a time. <a href="/pricing.html">Unlock PagiTools Plus</a> for a higher daily limit, batch conversion and queue priority.`) +
      (s.license && s.license !== "missing" && s.license !== "valid" ? ` License status: ${esc(s.license)}.` : "");
    const inp = $("#inp");
    if (inp) inp.multiple = !!(s.paid || !(Engine.plusOn && Engine.usesCloud(S.id)));
  } catch {
    box.innerHTML = "<b>Could not read today's conversion allowance.</b>";
  }
}

/* ---------- files ---------- */
function acceptsFile(f) {
  const acc = (tools[S.id].accept || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!acc.length) return true;
  return acc.some(a => a === "image/*" ? f.type.startsWith("image/") : a.startsWith(".") ? f.name.toLowerCase().endsWith(a) : f.type === a);
}
function addFiles(list) {
  const t = tools[S.id], rejected = [], tooBig = [];
  let max = t.max || (t.multi ? 1e9 : 1e9);
  if (Engine.plusOn && Engine.usesCloud(S.id) && !Engine.plusPaid) {
    max = 1;
    if (list.length) S.files = [];
  }
  for (const f of list) {
    if (!acceptsFile(f)) { rejected.push(f.name); continue; }
    if (S.files.length >= max) { rejected.push(f.name + (max === 1 ? " (free use is one file at a time; batch needs Plus)" : " (limit " + max + ")")); continue; }
    if (Engine.mode === "browser" && S.files.reduce((a, x) => a + x.file.size, f.size) > MAX_BROWSER) { tooBig.push(f.name); continue; }
    S.files.push({ id: ++uid, file: f });
  }
  showErr(tooBig.length ? ["Too large for the browser version", fmt(MAX_BROWSER) + " is the most the browser can handle in one job. Skipped: " + tooBig.join(", ") + ". The desktop edition (run.bat) handles bigger files."]
    : rejected.length ? ["Some files were skipped", "This tool accepts " + (t.accept || "any file") + ". Skipped: " + rejected.join(", ")] : null);
  dropResult(); dropPv(); S.order = [];
  if (S.files.length && !String(S.id).startsWith("img_")) Engine.warm(S.id);
  refresh();
}
function refresh() { drawDz(); drawTray(); drawPicker(); drawInfo(); drawResult(); }
function drawDz() {
  const t = tools[S.id], dz = $("#dz"), has = S.files.length > 0;
  dz.classList.toggle("compact", has);
  const freeServer = Engine.plusOn && Engine.usesCloud(S.id) && !Engine.plusPaid;
  $("#dz-t").textContent = has ? (freeServer ? "Replace this file" : t.multi ? "Add more files" : "Add more files for batch mode") : "Drop " + (t.multi && !freeServer ? "files" : "a file") + " here";
  $("#dz-s").textContent = has ? "" : "or click to choose " + (t.accept ? "(" + t.accept.replace(/,/g, " ") + ")" : "");
}
function drawTray() {
  const t = tools[S.id], tray = $("#tray");
  tray.innerHTML = S.files.map((it, i) => `
    <div class="fc" data-id="${it.id}" ${t.multi ? 'draggable="true"' : ""}>
      ${t.multi ? `<span class="idx">${i + 1}</span>` : ""}
      <button class="x" aria-label="Remove ${esc(it.file.name)}">&times;</button>
      <div class="th">${ICON("organize", "")}</div>
      <div class="nm">${esc(it.file.name)}</div>
      <div class="mt"><span>${fmt(it.file.size)}</span>${t.multi ? `<span class="mv"><button data-d="-1" ${i === 0 ? "disabled" : ""} aria-label="Move earlier">&larr;</button><button data-d="1" ${i === S.files.length - 1 ? "disabled" : ""} aria-label="Move later">&rarr;</button></span>` : ""}</div>
    </div>`).join("");
  S.files.forEach(it => thumb(it.file, 160).then(url => {
    const th = $(`.fc[data-id="${it.id}"] .th`); if (th && url) th.innerHTML = `<img alt="" src="${url}">`;
    else if (th && it.file.type.startsWith("image/")) th.innerHTML = `<img alt="" src="${URL.createObjectURL(it.file)}">`;
  }));
  let from = null;
  $$(".fc", tray).forEach(card => {
    const id = +card.dataset.id;
    $(".x", card).onclick = () => { S.files = S.files.filter(f => f.id !== id); dropResult(); dropPv(); refresh(); };
    $$(".mv button", card).forEach(b => b.onclick = () => { const i = S.files.findIndex(f => f.id === id), j = i + +b.dataset.d; [S.files[i], S.files[j]] = [S.files[j], S.files[i]]; refresh(); });
    card.ondragstart = () => { from = id; card.classList.add("drag"); };
    card.ondragend = () => card.classList.remove("drag");
    card.ondragover = e => e.preventDefault();
    card.ondrop = e => { e.preventDefault(); if (from == null || from === id) return; const a = S.files.findIndex(f => f.id === from), b = S.files.findIndex(f => f.id === id); const [m] = S.files.splice(a, 1); S.files.splice(b, 0, m); refresh(); };
  });
}
async function thumb(file, w) {
  if (!isPdf(file)) return null;
  const key = file.name + file.size + file.lastModified + w;
  if (thumbMemo.has(key)) return thumbMemo.get(key);
  const p = fetchThumbs(file, 0, 1, w).then(r => r && r.thumbs[0]).catch(() => null);
  thumbMemo.set(key, p); return p;
}
const fetchThumbs = (file, start, count, width) => Engine.thumbs(file, start, count, width, S.opts.password || "");

/* ---------- page picker ---------- */
const hasPages = () => tools[S.id].opts.some(o => o.name === "pages");
const reorderMode = () => S.id === "organize" && S.opts.action === "reorder";
function selected(total) { const r = parsePages(S.opts.pages, total); return Array.isArray(r) ? new Set(r) : new Set(); }

async function drawPicker() {
  const box = $("#picker");
  if (!hasPages() || S.files.length !== 1 || !isPdf(S.files[0].file)) { box.innerHTML = ""; dropPv(); return; }
  const it = S.files[0];
  if (!S.pv || S.pv.id !== it.id) {
    S.pv = { id: it.id, total: 0, thumbs: [], err: "", loading: true };
    box.innerHTML = `<div class="panel"><h2>Pages</h2><p class="pnote" style="padding-top:1rem">Rendering previews...</p></div>`;
    try { const r = await fetchThumbs(it.file, 0, 48, 200); S.pv.total = r.pages; S.pv.thumbs = r.thumbs; }
    catch (e) { S.pv.err = e.message; }
    S.pv.loading = false;
    if (S.files[0]?.id !== it.id) return;
  }
  paintPicker();
}
function paintPicker() {
  const box = $("#picker"), pv = S.pv; if (!pv) return;
  if (pv.err) { box.innerHTML = `<div class="panel"><h2>Pages</h2><p class="pnote" style="padding-top:1rem">No preview: ${esc(pv.err)}. You can still type page numbers in the Pages option below.</p></div>`; return; }
  const reorder = reorderMode();
  if (reorder && !S.order.length) { const r = parsePages(S.opts.pages, pv.total); S.order = Array.isArray(r) && S.opts.pages ? r.filter((v, i, a) => a.indexOf(v) === i) : Array.from({ length: pv.total }, (_, i) => i); }
  const sel = selected(pv.total);
  const items = reorder ? S.order : Array.from({ length: pv.total }, (_, i) => i);
  box.innerHTML = `<div class="panel"><h2><span>${reorder ? "Drag pages into the new order" : "Click pages to choose them"} - ${pv.total} page${pv.total === 1 ? "" : "s"}</span>
    <span class="tools">${reorder ? '<button data-a="rev">Reverse</button><button data-a="reset">Reset</button>' : '<button data-a="all">All</button><button data-a="odd">Odd</button><button data-a="even">Even</button><button data-a="inv">Invert</button>'}</span></h3>
    <div class="pgrid" id="pgrid">${items.map((p, k) => pv.thumbs[p] ?
      `<button class="pp ${reorder ? "on" : sel.has(p) ? "on" : "off"}" data-p="${p}" ${reorder ? 'draggable="true"' : ""} aria-pressed="${sel.has(p)}" aria-label="Page ${p + 1}"><img alt="" src="${pv.thumbs[p]}"><span>${reorder ? k + 1 + " (p." + (p + 1) + ")" : p + 1}</span></button>` :
      `<button class="pp ph" data-p="${p}" aria-label="Page ${p + 1}"><span>${p + 1}</span></button>`).join("")}</div>
    ${pv.thumbs.length < pv.total && !reorder ? `<p class="pnote"><button class="chip" style="color:var(--ink);border-color:var(--ink)" id="more">Load previews for the next pages</button> Showing ${pv.thumbs.length} of ${pv.total}. You can still pick any page.</p>` : ""}
    <p class="pnote">${reorder ? "Pages are written in this order. To drop pages, use the Delete action instead." : sel.size === pv.total ? "All pages are selected." : sel.size + " of " + pv.total + " selected."}</p></div>`;
  const grid = $("#pgrid");
  if (reorder) {
    let from = null;
    $$(".pp", grid).forEach(el => {
      el.ondragstart = () => { from = +el.dataset.p; el.classList.add("drag"); };
      el.ondragend = () => el.classList.remove("drag");
      el.ondragover = e => { e.preventDefault(); el.classList.add("dropt"); };
      el.ondragleave = () => el.classList.remove("dropt");
      el.ondrop = e => { e.preventDefault(); const to = +el.dataset.p; if (from == null || from === to) return;
        const a = S.order.indexOf(from), b = S.order.indexOf(to); S.order.splice(a, 1); S.order.splice(b, 0, from); setPages(S.order.map(p => p + 1).join(",")); paintPicker(); };
    });
  } else {
    grid.onclick = e => {
      const el = e.target.closest(".pp"); if (!el) return;
      const s = selected(pv.total), p = +el.dataset.p; s.has(p) ? s.delete(p) : s.add(p);
      setPages(collapse([...s])); paintPicker();
    };
  }
  $$(".tools button", box).forEach(b => b.onclick = () => {
    const n = pv.total, all = Array.from({ length: n }, (_, i) => i), s = selected(n);
    if (b.dataset.a === "rev") S.order.reverse();
    if (b.dataset.a === "reset") S.order = all;
    if (reorder) setPages(S.order.map(p => p + 1).join(","));
    else setPages(collapse({ all, odd: all.filter(i => i % 2 === 0), even: all.filter(i => i % 2), inv: all.filter(i => !s.has(i)) }[b.dataset.a]));
    paintPicker();
  });
  const more = $("#more");
  if (more) more.onclick = async () => {
    more.disabled = true; more.textContent = "Loading...";
    try { const r = await fetchThumbs(S.files[0].file, pv.thumbs.length, 48, 200); pv.thumbs.push(...r.thumbs); } catch (e) { pv.err = e.message; }
    paintPicker();
  };
}
function setPages(v) {
  S.opts.pages = v; const el = $('#opts [name="pages"]'); if (el) el.value = v;
}

/* ---------- options ---------- */
function buildOptions() {
  const t = tools[S.id], form = $("#opts"), more = $("#moreWrap");
  if (!form) return;
  const main_ = t.opts.filter(o => !(o.name === "password" && S.id !== "unlock"));
  const adv = t.opts.filter(o => o.name === "password" && S.id !== "unlock");
  form.className = "opts"; form.innerHTML = ""; more.innerHTML = "";
  main_.forEach(o => form.append(field(o)));
  if (adv.length) {
    const d = document.createElement("details"); d.className = "more";
    d.innerHTML = `<summary>This PDF is password protected</summary><div class="opts"></div>`;
    adv.forEach(o => $(".opts", d).append(field(o))); more.append(d);
  }
  applyShow();
}
function field(o) {
  const w = document.createElement("div"); w.className = "f"; w.dataset.f = o.name;
  if (o.show) w.dataset.show = JSON.stringify(o.show);
  const v = S.opts[o.name], id = "o_" + o.name, help = o.help ? `<small>${esc(o.help)}</small>` : "";
  if (o.type === "checkbox") {
    w.innerHTML = `<label class="sw"><input type="checkbox" name="${o.name}" ${v ? "checked" : ""}><i></i><span>${esc(o.label)}</span></label>${help}`;
    $("input", w).onchange = e => { S.opts[o.name] = e.target.checked; };
  } else if (o.type === "select" && o.options.length <= 4 && o.options.every(x => String(x).length < 9)) {
    w.innerHTML = `<span class="lb">${esc(o.label)}</span><div class="seg" role="radiogroup">${o.options.map(x => `<label><input type="radio" name="${o.name}" value="${esc(x)}" ${String(x) === String(v) ? "checked" : ""}>${pretty(x)}</label>`).join("")}</div>${help}`;
    $$("input", w).forEach(i => i.onchange = () => { S.opts[o.name] = i.value; opt(o); });
  } else if (o.type === "select") {
    w.innerHTML = `<label for="${id}">${esc(o.label)}</label><select id="${id}" name="${o.name}">${o.options.map(x => `<option value="${esc(x)}" ${String(x) === String(v) ? "selected" : ""}>${pretty(x)}</option>`).join("")}</select>${help}`;
    $("select", w).onchange = e => { S.opts[o.name] = e.target.value; opt(o); };
  } else if (o.type === "textarea") {
    w.innerHTML = `<label for="${id}">${esc(o.label)}</label><textarea id="${id}" name="${o.name}" spellcheck="false">${esc(v)}</textarea>${help}`;
    $("textarea", w).oninput = e => { S.opts[o.name] = e.target.value; };
  } else {
    const type = { number: "number", password: "password", color: "color" }[o.type] || "text";
    w.innerHTML = `<label for="${id}">${esc(o.label)}</label><input id="${id}" name="${o.name}" type="${type}" ${type === "number" ? 'step="any"' : ""} value="${esc(v)}" ${type === "password" ? 'autocomplete="new-password"' : ""}>${help}`;
    $("input", w).oninput = e => { S.opts[o.name] = e.target.value; opt(o); };
  }
  return w;
}
function opt(o) {
  applyShow();
  if (o.name === "pages") { S.order = []; paintPicker(); }
  if (o.name === "action") setPages(S.opts.action === "reorder" ? "" : (S.opts.pages || "1"));
  if (o.name === "action" || o.name === "password") { S.order = []; if (o.name === "password") { dropPv(); thumbMemo.clear(); } drawPicker(); }
}
function applyShow() {
  $$("[data-show]").forEach(w => {
    const c = JSON.parse(w.dataset.show);
    w.hidden = !Object.entries(c).every(([k, v]) => String(S.opts[k]) === String(v));
  });
}

/* ---------- run ---------- */
function ready() {
  const t = tools[S.id], n = S.files.length, need = NEEDS[S.id];
  if (Engine.unavailable(S.id)) return Engine.apiBase ? "Conversion API unavailable - see the notice above" : "Not available in the browser version - see the notice above";
  if (need && caps[need[0]] === false) return "Not available on this computer yet - see the notice above";
  if (n < (t.min || 1)) return `Add ${t.min && t.min > 1 ? "at least " + t.min + " files" : "a file"} to continue`;
  if (t.max && n > t.max) return `This tool takes at most ${t.max} files`;
  if (Engine.plusOn && Engine.usesCloud(S.id) && n > 1 && !Engine.plusPaid) return "Batch conversion for this tool needs PagiTools Plus";
  return "";
}
function drawInfo() {
  const t = tools[S.id], why = ready(), n = S.files.length, total = S.files.reduce((a, f) => a + f.file.size, 0);
  $("#run").textContent = t.title; $("#run").disabled = !!why || S.busy;
  $("#warn").innerHTML = Engine.mode === "browser" && total > BIG ? `<div class="banner"><b>Large files are slow in the browser.</b> ${fmt(total)} will use a lot of memory on this device. If the tab freezes or crashes, use the desktop edition (run.bat).</div>` : "";
  $("#info").textContent = why || (n + (n === 1 ? " file" : " files") + ", " + fmt(total) + (!t.multi && n > 1 ? " - batch: one result per file, zipped" : ""));
}
function showErr(e) { $("#err").innerHTML = e ? `<div class="err"><b>${esc(e[0])}</b>${esc(e[1])}</div>` : ""; }

function send() {
  const bar = $("#prog");
  return Engine.run(S.id, S.files.map(f => f.file), S.opts, p => {
    if (p === "work") { bar.className = "prog ind"; bar.style.width = ""; }
    else if (p && typeof p === "object" && p.queue) {
      bar.className = "prog ind"; bar.style.width = "";
      $("#run").textContent = "Waiting in line (" + p.queue + ")...";
      const info = $("#info");
      if (info) info.textContent = "You're in line. Position " + p.queue + " of " + (p.waiting || p.queue) + ". Paid jobs go first.";
    }
    else { bar.className = "prog"; bar.style.width = (p * 100) + "%"; }
  });
}
async function run() {
  if (ready() || S.busy) return;
  S.busy = true; dropResult(); showErr(null); drawInfo(); drawResult();
  $("#cancel").hidden = false; $("#run").textContent = "Working..."; $("#prog").style.width = "0";
  const inBytes = S.files.reduce((a, f) => a + f.file.size, 0);
  try {
    const r = await send();
    /* Browser-run jobs never hit /api/run, so the page sends a count ping.
       Cloud conversions are counted by the API after a successful job. */
    try {
      if (Engine.mode === "browser" && !Engine.needsServer(S.id)) Engine.noteUse?.(S.id);
    } catch { /* counting must not affect the tool */ }
    S.result = { ...r, url: URL.createObjectURL(r.blob), inBytes, tool: S.id };
    paintPlus();
  } catch (e) {
    if (e.message !== "Cancelled") {
      if (e.code === "free_limit") {
        $("#err").innerHTML = `<div class="banner plus-upgrade" id="plus-upgrade"><b>Today's free conversions are used up.</b><p>The 28 browser tools stay free. Unlock PagiTools Plus, or enter a license key on the pricing page.</p><p><a class="btn blue sm" href="/pricing.html">See PagiTools Plus</a></p></div>`;
      } else if (e.code === "batch_plus") {
        showErr(["Batch conversion needs Plus", e.message]);
      } else if (e.code === "plus_limit") {
        showErr(["Daily Plus limit reached", e.message]);
      } else {
        showErr([tools[S.id].title + " failed", e.message]);
      }
    }
    paintPlus();
  }
  S.busy = false; $("#cancel").hidden = true; $("#prog").className = "prog"; $("#prog").style.width = "0";
  drawInfo(); drawResult();
  if (S.result) $("#result").scrollIntoView({ behavior: "smooth", block: "start" });
}
function drawResult() {
  const box = $("#result"), r = S.result;
  if (!r) { box.innerHTML = ""; return; }
  const out = r.blob.size, pdf = /\.pdf$/i.test(r.name), html = /\.html$/i.test(r.name), zip = /\.zip$/i.test(r.name);
  const delta = r.tool === "compress" && r.inBytes ? Math.round((1 - out / r.inBytes) * 100) : null;
  box.innerHTML = `<div class="result">
    <div class="rh"><span class="stamp">DONE</span>
      <div class="meta"><b>${esc(r.name)}</b><span>${fmt(out)}${r.tool === "compress" ? " (was " + fmt(r.inBytes) + ")" : ""}${zip ? " - several files in a zip archive" : ""}</span></div>
      ${delta !== null ? `<span class="delta">${delta > 0 ? "-" + delta + "%" : "No gain"}</span>` : ""}
      <a class="btn primary" id="dl" href="${r.url}" download="${esc(r.name)}">Download</a></div>
    ${pdf || html ? `<iframe title="Preview of ${esc(r.name)}" src="${r.url}"></iframe>` : ""}
    ${pdf ? `<div class="again"><span>Continue with</span>${FOLLOW.filter(x => x !== r.tool && tools[x] && !Engine.unavailable(x)).map(x => `<button class="chip" data-t="${x}">${tools[x].title}</button>`).join("")}</div>` : ""}
  </div>`;
  $$(".again .chip", box).forEach(b => b.onclick = () => {
    S.files = [{ id: ++uid, file: new File([r.blob], r.name, { type: "application/pdf" }) }];
    choose(b.dataset.t); window.scrollTo({ top: 0, behavior: "smooth" });
  });
}

/* ---------- boot ---------- */
addEventListener("keydown", e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") run(); });
addEventListener("dragover", e => e.preventDefault());
addEventListener("drop", e => { if (!e.target.closest?.("#dz")) { e.preventDefault(); if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]); } });
const qs = new URLSearchParams(location.search);
if (Engine.plusOn) { try { await Engine.plusStatus(); } catch { Engine.plusPaid = false; } }
choose(embed || qs.get("id") || "merge", false);
$$("#side button").forEach(b => b.setAttribute("aria-current", b.dataset.id === S.id));
const pending = window.__pagiPendingFiles;
if (pending && pending.length) {
  window.__pagiPendingFiles = null;
  addFiles(pending);
} else if (qs.get("handoff")) {
  const files = await handoffTake();
  if (files.length) addFiles(files);
}
})();
