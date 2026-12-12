/* Web Worker: runs the MuPDF engine off the main thread.

   Startup downloads the engine as gzip (4.5 MB instead of 10.4 MB) and
   decompresses it with the browser's built-in DecompressionStream.

   v2 change - streaming compilation. The previous version inflated the whole
   10 MB to an ArrayBuffer and handed it over as `wasmBinary`, which makes
   Emscripten call WebAssembly.instantiate on the finished bytes: download,
   then inflate, then compile, strictly one after another.

   Wrapping the decompression stream in a Response lets
   WebAssembly.compileStreaming consume it, so compilation proceeds while the
   bytes are still arriving. Emscripten's instantiateWasm hook is then used to
   supply the already-compiled module.

   Every step degrades safely: if DecompressionStream, compileStreaming or the
   hook is unavailable, we fall back to the inflate-then-compile path, and if
   that fails too, MuPDF's own loader fetches the plain .wasm. */
import { createCore, UserError } from "./pdf-core.js";

async function boot() {
  try {
    if (typeof DecompressionStream === "function") {
      const url = new URL("./vendor/mupdf/mupdf-wasm.wasm.gz", import.meta.url);
      const res = await fetch(url);
      if (res.ok && res.body) {
        const inflated = res.body.pipeThrough(new DecompressionStream("gzip"));

        if (typeof WebAssembly.compileStreaming === "function") {
          // compileStreaming insists on the right content type, which the
          // original .gz response does not have - hence the re-wrap.
          const stream = new Response(inflated, {
            headers: { "Content-Type": "application/wasm" },
          });
          const module = await WebAssembly.compileStreaming(stream);

          globalThis.$libmupdf_wasm_Module = {
            // Returning {} is Emscripten's documented way of saying
            // "instantiating asynchronously, expect successCallback later".
            instantiateWasm(imports, successCallback) {
              WebAssembly.instantiate(module, imports).then(
                (instance) => successCallback(instance, module),
                (err) => { throw err; }
              );
              return {};
            },
          };
        } else {
          const wasm = await new Response(inflated).arrayBuffer();
          globalThis.$libmupdf_wasm_Module = { wasmBinary: new Uint8Array(wasm) };
        }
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
