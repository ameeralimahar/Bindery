/* Engine: one interface for two back ends.
   server  - the Python app from run.bat (all 23 tools, including Word and Office)
   browser - WebAssembly, used automatically on static hosting (no server needed)
   hybrid  - browser mode plus an optional apiBase: the 21 WASM tools stay local,
             and server-only tools call the conversion API when it is reachable. */
(() => {
  const Engine = { mode: null, apiBase: "", apiOk: false, plusOn: false, plus: null, plusPaid: false };
  const PLUS_KEY = "pagitools-plus-key";
  const PLUS_ACT = "pagitools-plus-activation";
  const PLUS_DEV = "pagitools-plus-device";
  Engine.licenseKey = () => { try { return (localStorage.getItem(PLUS_KEY) || "").trim(); } catch { return ""; } };
  Engine.activationId = () => { try { return (localStorage.getItem(PLUS_ACT) || "").trim(); } catch { return ""; } };
  Engine.deviceId = () => {
    try {
      let id = (localStorage.getItem(PLUS_DEV) || "").trim();
      if (!id) {
        id = (crypto.randomUUID && crypto.randomUUID()) || ("dev-" + Date.now() + "-" + Math.random().toString(16).slice(2));
        localStorage.setItem(PLUS_DEV, id);
      }
      return id;
    } catch { return ""; }
  };
  Engine.setLicenseKey = key => {
    try {
      if (key) localStorage.setItem(PLUS_KEY, key);
      else { localStorage.removeItem(PLUS_KEY); localStorage.removeItem(PLUS_ACT); }
    } catch {}
  };
  Engine.setActivationId = id => { try { if (id) localStorage.setItem(PLUS_ACT, id); else localStorage.removeItem(PLUS_ACT); } catch {} };
  Engine.plusHeaders = () => {
    const h = {};
    const key = Engine.licenseKey();
    if (key) h["X-License-Key"] = key;
    const act = Engine.activationId();
    if (act) h["X-License-Activation"] = act;
    const dev = Engine.deviceId();
    if (dev) h["X-Device-Id"] = dev;
    return h;
  };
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
    /* Desktop edition stays unlimited. Plus UI needs both the static build
       flag and the conversion API to report enabled. */
    if (Engine.mode === "browser") {
      try {
        const sitePlus = await fetch("plus.json", { signal: timeout(2500), cache: "no-store" }).then(r => r.ok ? r.json() : { enabled: false });
        if (sitePlus && sitePlus.enabled && Engine.apiBase && Engine.apiOk) {
          const apiPlus = await fetch(Engine.apiBase + "/api/plus", { signal: timeout(2500) }).then(r => r.ok ? r.json() : { enabled: false });
          Engine.plus = apiPlus;
          Engine.plusOn = !!(apiPlus && apiPlus.enabled);
        }
      } catch { Engine.plusOn = false; }
    }
  })();
  Engine.plusStatus = async () => {
    await Engine.ready;
    if (!Engine.plusOn) return { enabled: false };
    const r = await fetch(Engine.apiBase + "/api/plus/status", { headers: Engine.plusHeaders() });
    if (!r.ok) throw new Error("Could not read the conversion allowance");
    const j = await r.json();
    Engine.plusPaid = !!j.paid;
    if (j.activationId) Engine.setActivationId(j.activationId);
    return j;
  };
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
    const jobId = (crypto.randomUUID && crypto.randomUUID()) || ("job-" + Date.now() + "-" + Math.random().toString(16).slice(2));
    /* Send a stored key on every cloud conversion, even if the site Plus
       check failed. The API ignores the header when Plus is off. */
    if (Engine.mode === "browser" && NEEDS_SERVER.includes(id)) {
      x.setRequestHeader("X-Job-Id", jobId);
      const key = Engine.licenseKey();
      if (key) x.setRequestHeader("X-License-Key", key);
      const act = Engine.activationId();
      if (act) x.setRequestHeader("X-License-Activation", act);
      const dev = Engine.deviceId();
      if (dev) x.setRequestHeader("X-Device-Id", dev);
    }
    let poll = 0;
    const stopPoll = () => { if (poll) { clearInterval(poll); poll = 0; } };
    x.onabort = () => { stopPoll(); rej(new Error("Cancelled")); };
    x.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.upload.onload = () => {
      onProgress("work");
      if (Engine.plusOn && NEEDS_SERVER.includes(id) && Engine.apiBase) {
        poll = setInterval(async () => {
          try {
            const q = await fetch(Engine.apiBase + "/api/queue/" + jobId).then(r => r.ok ? r.json() : null);
            if (q && q.state === "queued") onProgress({ queue: q.position, waiting: q.waiting });
            else if (q && q.state === "running") onProgress("work");
          } catch { /* waiting message is optional */ }
        }, 1000);
      }
    };
    x.onerror = () => { stopPoll(); rej(new Error(Engine.mode === "server"
      ? "Could not reach the server. Is run.bat still open?"
      : "Could not reach PagiTools' conversion API.")); };
    x.onload = async () => {
      stopPoll();
      if (x.status !== 200) {
        let d = "The job failed", code = "";
        try {
          const parsed = JSON.parse(await x.response.text());
          if (parsed && typeof parsed.detail === "object" && parsed.detail) {
            d = parsed.detail.message || d;
            code = parsed.detail.code || "";
          } else if (parsed && parsed.detail) d = parsed.detail;
        } catch {}
        const err = new Error(d);
        err.status = x.status;
        err.code = code;
        return rej(err);
      }
      res({ blob: x.response, name: x.getResponseHeader("X-Filename") || "result", remaining: x.getResponseHeader("X-Plus-Remaining") });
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
