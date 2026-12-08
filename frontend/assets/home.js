(async () => {
const { $, $$, ICON, ICONS, fmt, getTools, parsePages, toc, chrome, handoffPut } = B;
chrome("home");

/* chain icons */
$$("#chain .step").forEach((s, i) => {
  const id = ["merge", "ocr", "redact", "protect"][i];
  s.querySelector("svg").innerHTML = ICONS[id];
});
new IntersectionObserver((en, ob) => en.forEach(e => { if (e.isIntersecting) { e.target.classList.add("in"); ob.unobserve(e.target); } }), { threshold: .35 }).observe($("#chain"));

/* contents */
try { toc($("#toc"), await getTools()); }
catch { $("#toc").innerHTML = '<p class="toc-empty">Tools could not be loaded. Make sure the server is running (run.bat) and that you opened this page at http://127.0.0.1:8010.</p>'; }

/* hero stack: tilt toward the pointer, accept dropped files */
const stack = $("#stack"), drop = $("#drop"), input = $("#file");
if (!matchMedia("(prefers-reduced-motion:reduce)").matches) {
  stack.parentElement.addEventListener("pointermove", e => {
    const r = stack.getBoundingClientRect();
    const x = (e.clientX - (r.left + r.width / 2)) / innerWidth, y = (e.clientY - (r.top + r.height / 2)) / innerHeight;
    stack.style.setProperty("--ry", (x * 14).toFixed(2) + "deg");
    stack.style.setProperty("--rx", (-y * 14).toFixed(2) + "deg");
  });
}
["dragenter", "dragover"].forEach(t => addEventListener(t, e => { e.preventDefault(); stack.classList.add("over"); }));
["dragleave", "drop"].forEach(t => addEventListener(t, e => { e.preventDefault(); if (t === "drop" || !e.relatedTarget) stack.classList.remove("over"); }));
addEventListener("drop", e => { if (e.dataTransfer.files.length) picked([...e.dataTransfer.files]); });
input.addEventListener("change", () => picked([...input.files]));
drop.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });

const SUGGEST = {
  pdf: [["compress", "Compress it"], ["split", "Split into parts"], ["organize", "Reorder or delete pages"], ["ocr", "Make text searchable"], ["redact", "Redact sensitive text"], ["protect", "Add a password"], ["pdf_to_word", "Convert to Word"], ["pdf_to_images", "Export pages as images"]],
  image: [["images_to_pdf", "Turn images into a PDF"]],
  office: [["office_to_pdf", "Convert to PDF"]],
};
function kind(f) {
  const n = f.name.toLowerCase();
  if (n.endsWith(".pdf")) return "pdf";
  if (/\.(jpe?g|png|webp|bmp|tiff?)$/.test(n)) return "image";
  return "office";
}
function picked(files) {
  const f = files[0], k = kind(files[0]);
  $("#drop-idle").style.display = "none";
  const box = $("#picked"); box.hidden = false;
  box.innerHTML = `<div class="fn"></div><div class="fs"></div>` + SUGGEST[k].map(([id, t]) => `<button data-id="${id}">${ICON(id, "")}${t}</button>`).join("");
  box.firstChild.textContent = files.length > 1 ? `${files.length} files` : f.name;
  box.children[1].textContent = fmt(files.reduce((a, x) => a + x.size, 0)) + " - choose what to do:";
  box.querySelectorAll("button").forEach(b => {
    b.querySelector("svg").setAttribute("viewBox", "0 0 48 48");
    b.querySelector("svg").setAttribute("fill", "none"); b.querySelector("svg").setAttribute("stroke", "currentColor"); b.querySelector("svg").setAttribute("stroke-width", "3");
    b.querySelector("svg").innerHTML = ICONS[b.dataset.id];
    b.addEventListener("click", async ev => {
      ev.preventDefault(); ev.stopPropagation();
      await handoffPut(files);
      const a = Object.assign(document.createElement("a"), { href: `/tool.html?id=${b.dataset.id}&handoff=1` });
      document.body.append(a); a.click();
    });
  });
}
drop.addEventListener("click", e => { if (e.target.closest("#picked")) e.preventDefault(); });

/* page range lab */
const inp = $("#lab-in"), nr = $("#lab-n"), strip = $("#lab-strip"), out = $("#lab-out");
function lab() {
  const total = +nr.value; $("#lab-nv").textContent = total;
  if (strip.children.length !== total) {
    strip.innerHTML = Array.from({ length: total }, (_, i) => `<div class="pg" style="--i:${i}">${i + 1}</div>`).join("");
  }
  const r = parsePages(inp.value, total), bad = !Array.isArray(r);
  inp.classList.toggle("bad", bad); out.classList.toggle("err", bad);
  const pg = [...strip.children];
  pg.forEach(p => { p.classList.remove("on"); p.removeAttribute("data-n"); });
  if (bad) { out.textContent = r.error; return; }
  const seen = new Map();
  r.forEach((p, k) => { pg[p].classList.add("on"); if (!seen.has(p)) pg[p].dataset.n = k + 1; seen.set(p, 1); });
  const list = r.map(p => p + 1);
  out.innerHTML = `Output has <b>${list.length} page${list.length === 1 ? "" : "s"}</b>, in this order: ${list.length > 30 ? list.slice(0, 30).join(", ") + "..." : list.join(", ")}`;
}
inp.addEventListener("input", lab); nr.addEventListener("input", lab);
$("#lab-chips").addEventListener("click", e => { const b = e.target.closest("button"); if (b) { inp.value = b.dataset.v; lab(); } });
lab();
})();
