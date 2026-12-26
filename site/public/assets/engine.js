/* Engine: one interface for two back ends.
   server  - the Python app from run.bat (all 23 tools, including Word and Office)
   browser - WebAssembly, used automatically on static hosting (no server needed) */
(() => {
  const Engine = { mode: null };
  const timeout = ms => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; };
  Engine.ready = (async () => {
    /* edition.json is a real file on static hosting and is overridden by
       the desktop server, so this never 404s and never logs a console error. */
    try {
      const r = await fetch("edition.json", { signal: timeout(2500), cache: "no-store" });
      if (r.ok) {
        const j = await r.json();
        if (j && (j.mode === "server" || j.mode === "browser")) {
          Engine.mode = j.mode;
          return;
        }
      }
    } catch { /* fall through to the legacy health probe */ }
    try { const r = await fetch("api/health", { signal: timeout(2500) }); Engine.mode = r.ok && (await r.json()).ok ? "server" : "browser"; }
    catch { Engine.mode = "browser"; }
  })();
  const browser = () => import("./browser-engine.js");
  const HIDE = { ocr: ["deskew", "rotate", "clean"] };   // options only the desktop OCR supports
  const NEEDS_SERVER = ["pdf_to_word", "office_to_pdf"];
  let toolsP;

  let xhr = null;
  Engine.cancel = () => { if (Engine.mode === "browser") import("./browser-engine.js").then(m => m.cancel()).catch(() => {}); else if (xhr) xhr.abort(); };

  Engine.tools = async () => {
    await Engine.ready;
    toolsP ||= (async () => {
      if (Engine.mode === "server") { const r = await fetch("api/tools"); if (!r.ok) throw new Error("tools"); return r.json(); }
      const t = await (await fetch("assets/tools.json")).json();
      for (const [id, hide] of Object.entries(HIDE)) if (t[id]) t[id].opts = t[id].opts.filter(o => !hide.includes(o.name));
      return t;
    })();
    return toolsP;
  };
  Engine.caps = async () => {
    await Engine.ready;
    if (Engine.mode === "server") return fetch("api/capabilities").then(r => r.json()).catch(() => ({}));
    return { ocr: true, office: false, word: false };
  };
  Engine.warm = async (toolId) => {
    try {
      await Engine.ready;
      if (Engine.mode !== "browser") return;
      /* Image tools use a separate worker and must not pull the 4.7 MB PDF engine. */
      if (toolId && String(toolId).startsWith("img_")) return;
      await (await browser()).warm();
    } catch { /* warming is optional */ }
  };
  Engine.unavailable = id => Engine.mode === "browser" && NEEDS_SERVER.includes(id);

  Engine.thumbs = async (file, start, count, width, password) => {
    await Engine.ready;
    if (Engine.mode === "browser") return (await browser()).thumbs(file, start, count, width, password);
    const fd = new FormData(); fd.append("file", file); fd.append("start", start); fd.append("count", count); fd.append("width", width); fd.append("password", password || "");
    const r = await fetch("api/thumbs", { method: "POST", body: fd });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || "Preview failed");
    return r.json();
  };

  /* onProgress(fraction 0..1) while uploading/processing, or onProgress("work") for an indeterminate wait */
  Engine.run = async (id, files, opts, onProgress = () => {}) => {
    await Engine.ready;
    if (Engine.mode === "browser") {
      if (Engine.unavailable(id)) throw new Error("This tool needs the desktop edition (run.bat). It is not available in the browser version.");
      return (await browser()).run(id, files, opts, onProgress);
    }
    return new Promise((res, rej) => {
      const fd = new FormData(); files.forEach(f => fd.append("files", f, f.name)); fd.append("options", JSON.stringify(opts));
      const x = xhr = new XMLHttpRequest(); x.open("POST", "api/run/" + id); x.responseType = "blob";
      x.onabort = () => rej(new Error("Cancelled"));
      x.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.upload.onload = () => onProgress("work");
      x.onerror = () => rej(new Error("Could not reach the server. Is run.bat still open?"));
      x.onload = async () => {
        if (x.status !== 200) { let d = "The job failed"; try { d = JSON.parse(await x.response.text()).detail || d; } catch {} return rej(new Error(d)); }
        res({ blob: x.response, name: x.getResponseHeader("X-Filename") || "result" });
      };
      x.send(fd);
    });
  };
  window.Engine = Engine;
})();
