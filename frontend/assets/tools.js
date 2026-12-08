(async () => {
const { $, GROUPS, getTools, toc, chrome } = B;
chrome("tools");
let tools;
try { tools = await getTools(); } catch { $("#toc").innerHTML = '<p class="toc-empty">Tools could not be loaded. Start the server with run.bat and open http://127.0.0.1:8010.</p>'; return; }
let group = "";
const q = $("#q"), pills = $("#pills");
pills.innerHTML = ["All", ...Object.keys(GROUPS)].map(g => `<button class="pill" data-g="${g === "All" ? "" : g}" aria-pressed="${g === "All"}">${g}</button>`).join("");
const draw = () => toc($("#toc"), tools, { q: q.value, group });
pills.addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b) return;
  group = b.dataset.g; [...pills.children].forEach(p => p.setAttribute("aria-pressed", p === b)); draw();
});
q.addEventListener("input", draw);
addEventListener("keydown", e => { if (e.key === "/" && document.activeElement !== q) { e.preventDefault(); q.focus(); } });
draw();
})();
