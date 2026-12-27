/* Engine: one interface for two back ends.
   server  - the Python app from run.bat (all 23 tools, including Word and Office)
   browser - WebAssembly, used automatically on static hosting (no server needed)
   hybrid  - browser mode plus an optional apiBase: the 21 WASM tools stay local,
             and server-only tools call the conversion API when it is reachable. */
(() => {
  const Engine = { mode: null, apiBase: "", apiOk: false };
  const timeout = ms => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; };
  const NEEDS_SERVER = ["pdf_to_word", "office_to_pdf"];
  const apiUrl = path => (Engine.mode === "server" ? "" : Engine.apiBase) + path;

  Engine.ready = (async () => {
    /* edition.json is a real file on static hosting and is overridden by
       the desktop server, so this never 404s and never logs a console error. */
    try {
      const r = await fetch("edition.json", { signal: timeout(2500), cache: "no-store" });
      if (r.ok) {
        const j = await r.json();
        if (j && (j.mode === "server" || j.mode === "browser")) {
          Engine.mode = j.mode;
          Engine.apiBase = String(j.apiBase || "").replace(/\/$/, "");
        }
      }
    } catch { /* fall through to the legacy health probe */ }
    if (!Engine.mode) {
      try { const r = await fetch("api/health", { signal: timeout(2500) }); Engine.mode = r.ok && (await r.json()).ok ? "server" : "browser"; }
      catch { Engine.mode = "browser"; }
    }
    if (Engine.mode === "browser" && Engine.apiBase) {
      try {
        const r = await fetch(Engine.apiBase + "/api/health", { signal: timeout(2500) });
        Engine.apiOk = !!(r.ok && (await r.json()).ok);
      } catch { Engine.apiOk = false; }
    }
  })();
  const browser = () => import("./browser-engine.js");
  const HIDE = { ocr: ["deskew", "rotate", "clean"] };   // options only the desktop OCR supports
  let toolsP;

  let xhr = null;
  Engine.cancel = () => {
    if (Engine.mode === "browser") import("./browser-engine.js").then(m => m.cancel()).catch(() => {});
    if (xhr) xhr.abort();
  };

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
    if (Engine.apiOk) {
      const cloud = await fetch(Engine.apiBase + "/api/capabilities").then(r => r.json()).catch(() => ({}));
      return { ocr: true, office: !!cloud.office, word: !!cloud.word };
    }
    return { ocr: true, office: false, word: false };
  };
  Engine.warm = async (toolId) => {
    try {
      await Engine.ready;
      if (Engine.mode !== "browser") return;
      /* Image tools use a separate worker and must not pull the 4.7 MB PDF engine. */
      if (toolId && String(toolId).startsWith("img_")) return;
      if (NEEDS_SERVER.includes(toolId)) return;
      await (await browser()).warm();
    } catch { /* warming is optional */ }
  };
  Engine.needsServer = id => NEEDS_SERVER.includes(id);
  Engine.usesCloud = id => Engine.mode === "browser" && Engine.apiOk && NEEDS_SERVER.includes(id);
  Engine.unavailable = id => {
    if (!NEEDS_SERVER.includes(id)) return false;
    if (Engine.mode === "server") return false;
    return !Engine.apiOk;
  };

  Engine.thumbs = async (file, start, count, width, password) => {
    await Engine.ready;
    if (Engine.mode === "browser") return (await browser()).thumbs(file, start, count, width, password);
    const fd = new FormData(); fd.append("file", file); fd.append("start", start); fd.append("count", count); fd.append("width", width); fd.append("password", password || "");
    const r = await fetch("api/thumbs", { method: "POST", body: fd });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || "Preview failed");
    return r.json();
  };

  const runRemote = (id, files, opts, onProgress) => new Promise((res, rej) => {
    const fd = new FormData(); files.forEach(f => fd.append("files", f, f.name)); fd.append("options", JSON.stringify(opts));
    const x = xhr = new XMLHttpRequest(); x.open("POST", apiUrl("/api/run/" + id)); x.responseType = "blob";
    x.onabort = () => rej(new Error("Cancelled"));
    x.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.upload.onload = () => onProgress("work");
    x.onerror = () => rej(new Error(Engine.mode === "server"
      ? "Could not reach the server. Is run.bat still open?"
      : "Could not reach PagiTools' conversion API."));
    x.onload = async () => {
      if (x.status !== 200) { let d = "The job failed"; try { d = JSON.parse(await x.response.text()).detail || d; } catch {} return rej(new Error(d)); }
      res({ blob: x.response, name: x.getResponseHeader("X-Filename") || "result" });
    };
    x.send(fd);
  });

  /* onProgress(fraction 0..1) while uploading/processing, or onProgress("work") for an indeterminate wait */
  Engine.run = async (id, files, opts, onProgress = () => {}) => {
    await Engine.ready;
    if (Engine.mode === "browser" && !NEEDS_SERVER.includes(id)) {
      return (await browser()).run(id, files, opts, onProgress);
    }
    if (Engine.unavailable(id)) {
      throw new Error(Engine.apiBase
        ? "This conversion API is unavailable right now. The other tools still run in your browser."
        : "This tool needs the desktop edition (run.bat). It is not available in the browser version.");
    }
    return runRemote(id, files, opts, onProgress);
  };
  /* Fire-and-forget anonymous count. A failed ping must never affect a job. */
  Engine.noteUse = id => {
    try {
      const url = apiUrl("/api/usage");
      if (Engine.mode === "browser" && !Engine.apiBase) return;
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tool: id }),
        keepalive: true,
      }).catch(() => {});
    } catch { /* counting is optional */ }
  };
  window.Engine = Engine;
})();
