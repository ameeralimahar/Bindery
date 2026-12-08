/* Web Worker: runs the MuPDF engine off the main thread.
   Startup downloads the engine as gzip (4.7 MB instead of 10.4 MB) and decompresses it with the browser's
   built-in DecompressionStream. If anything about that fails, MuPDF's own loader fetches the plain .wasm. */
import { createCore, UserError } from "./pdf-core.js";

async function boot() {
  try {
    if (typeof DecompressionStream === "function") {
      const res = await fetch(new URL("./vendor/mupdf/mupdf-wasm.wasm.gz", import.meta.url));
      if (res.ok) {
        const wasm = await new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
        globalThis.$libmupdf_wasm_Module = { wasmBinary: new Uint8Array(wasm) };
      }
    }
  } catch { /* fall back to the uncompressed file */ }
  const mupdf = await import("./vendor/mupdf/mupdf.js");
  return createCore(mupdf);
}
const ready = boot();

self.onmessage = async e => {
  const { id, op, payload } = e.data;
  try {
    const core = await ready;
    let result, transfer = [];
    if (op === "run") {
      result = core.run(payload.tool, payload.files, payload.opts);
      transfer = result.map(r => r.data.buffer);
    } else if (op === "thumbs") {
      const r = core.thumbs(payload.file, payload.start, payload.count, payload.width, payload.password);
      result = r; transfer = r.thumbs.map(t => t.buffer);
    } else if (op === "render") {
      result = core.renderPagesPng(payload.file, payload.dpi, payload.password, payload.only === "all" ? null : (p, hasText) => !hasText);
      transfer = result.filter(r => r.png).map(r => r.png.buffer);
    } else if (op === "assemble") {
      result = core.assemble(payload.data, payload.password, payload.replacements);
      transfer = [result.buffer];
    } else if (op === "ping") result = true;
    else throw new UserError("Unknown operation");
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: { message: err && err.message ? String(err.message) : "Something went wrong", user: err instanceof UserError } });
  }
};
