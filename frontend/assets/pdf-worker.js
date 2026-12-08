/* Web Worker: runs the MuPDF engine off the main thread. */
import * as mupdf from "./vendor/mupdf/mupdf.js";
import { createCore, UserError } from "./pdf-core.js";

const core = createCore(mupdf);
self.onmessage = e => {
  const { id, op, payload } = e.data;
  try {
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
    } else throw new UserError("Unknown operation");
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: { message: err && err.message ? String(err.message) : "Something went wrong", user: err instanceof UserError } });
  }
};
