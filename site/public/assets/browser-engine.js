/* Browser edition: runs every tool locally with WebAssembly. Files never leave the device. */
import { zipStore } from "./pdf-core.js";

let worker, seq = 0, token = 0, ocrWorker = null;
const pending = new Map();
function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./pdf-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = e => {
    const { id, ok, result, error } = e.data, p = pending.get(id); if (!p) return; pending.delete(id);
    ok ? p.res(result) : p.rej(new Error(error.message));
  };
  worker.onerror = e => { for (const p of pending.values()) p.rej(new Error("The PDF engine failed to start: " + (e.message || "unknown error"))); pending.clear(); worker = null; };
  return worker;
}
function call(op, payload, transfer = []) {
  return new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); getWorker().postMessage({ id, op, payload }, transfer); });
}
const bytesOf = async f => new Uint8Array(await f.arrayBuffer());
const MIME = { pdf: "application/pdf", html: "text/html", zip: "application/zip", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif", txt: "text/plain", json: "application/json" };
const mimeOf = n => MIME[n.split(".").pop().toLowerCase()] || "application/octet-stream";

/* start downloading and compiling the engine before the first job, so the first click is fast */
export function warm() { return call("ping", {}).catch(() => {}); }

export async function thumbs(file, start, count, width, password) {
  const data = await bytesOf(file);
  const r = await call("thumbs", { file: { name: file.name, data }, start, count, width, password }, [data.buffer]);
  return { pages: r.pages, thumbs: r.thumbs.map(b => URL.createObjectURL(new Blob([b], { type: "image/jpeg" }))) };
}

async function toPng(file) {   // browsers decode WebP/BMP/GIF/TIFF-less formats; MuPDF only needs JPEG or PNG
  const bmp = await createImageBitmap(file), c = new OffscreenCanvas(bmp.width, bmp.height);
  c.getContext("2d").drawImage(bmp, 0, 0);
  return new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
}

function loadScript(src) {
  return new Promise((res, rej) => { if (window.Tesseract) return res(); const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Could not load the OCR engine. Check your internet connection.")); document.head.append(s); });
}
/* ---------- image engine ---------------------------------------------
   A separate worker from the PDF one, on purpose: image jobs then never
   pay for downloading or compiling the 10 MB MuPDF WebAssembly, and a
   cancelled PDF job cannot kill an image job or vice versa. */

let imgWorker = null, imgSeq = 0;
const imgPending = new Map();

function getImageWorker() {
  if (imgWorker) return imgWorker;
  imgWorker = new Worker(new URL("./image-worker.js", import.meta.url), { type: "module" });
  imgWorker.onmessage = e => {
    const { id, ok, result, error, progress } = e.data, p = imgPending.get(id);
    if (!p) return;
    if (progress !== undefined) { p.onProgress?.(progress); return; }
    imgPending.delete(id);
    ok ? p.res(result) : p.rej(new Error(error.message));
  };
  imgWorker.onerror = e => {
    for (const p of imgPending.values()) p.rej(new Error("The image engine failed to start: " + (e.message || "unknown error")));
    imgPending.clear(); imgWorker = null;
  };
  return imgWorker;
}

function callImage(op, payload, onProgress, transfer = []) {
  return new Promise((res, rej) => {
    const id = ++imgSeq;
    imgPending.set(id, { res, rej, onProgress });
    getImageWorker().postMessage({ id, op, payload }, transfer);
  });
}

export const isImageTool = tool => tool.startsWith("img_");

async function runImage(tool, files, opts, progress) {
  progress("work");
  const list = [];
  for (const f of files) {
    list.push({ name: f.name, type: f.type, data: await f.arrayBuffer() });
  }
  const r = await callImage(
    "run",
    { tool, files: list, opts },
    p => progress(Math.min(0.99, p)),
    list.map(f => f.data)
  );
  // Surface the worker's explanation (what quality it settled on, whether
  // GPS was found) to the workspace, which shows it under the result.
  if (r.note) window.dispatchEvent(new CustomEvent("bindery:note", { detail: r.note }));
  return r.files;
}

export function cancel() {
  token++;
  if (worker) { worker.terminate(); worker = null; }
  if (ocrWorker) { ocrWorker.terminate().catch(() => {}); ocrWorker = null; }
  if (imgWorker) { imgWorker.terminate(); imgWorker = null; }
  for (const p of pending.values()) p.rej(new Error("Cancelled"));
  pending.clear();
  for (const p of imgPending.values()) p.rej(new Error("Cancelled"));
  imgPending.clear();
}

async function ocr(file, opts, progress, my) {
  const data = await bytesOf(file), password = opts.password || "";
  progress("work");
  const pages = await call("render", { file: { name: file.name, data: data.slice() }, dpi: 200, password, only: opts.force ? "all" : "empty" });
  const todo = pages.filter(p => p.png);
  if (!todo.length) throw new Error("Every page already has text. Tick \"Force OCR on pages with text\" to run it anyway.");
  await loadScript("https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js");
  let done = 0;
  const worker = await Tesseract.createWorker(opts.lang || "eng", 1, { logger: m => { if (m.status === "recognizing text") progress((done + m.progress) / todo.length); } });
  ocrWorker = worker;
  const replacements = {};
  try {
    for (const p of todo) {
      if (my !== token) throw new Error("Cancelled");
      const { data: d } = await worker.recognize(new Blob([p.png], { type: "image/png" }), {}, { pdf: true });
      replacements[p.page] = new Uint8Array(d.pdf); done++; progress(done / todo.length);
    }
  } catch (e) { throw my !== token ? new Error("Cancelled") : e; } finally { ocrWorker = null; await worker.terminate().catch(() => {}); }
  progress("work");
  const out = await call("assemble", { data, password, replacements });
  return [{ name: file.name.replace(/\.[^.]*$/, "") + "_ocr.pdf", data: out }];
}

export async function run(tool, files, opts, progress) {
  progress("work");
  const my = token;
  let results;
  if (isImageTool(tool)) results = await runImage(tool, files, opts, progress);
  else if (tool === "ocr") results = await ocr(files[0], opts, progress, my);
  else {
    const list = [];
    for (const f of files) {
      let data = await bytesOf(f), name = f.name;
      if (tool === "images_to_pdf" && !/\.(jpe?g|png)$/i.test(name)) { data = await toPng(f); name = name.replace(/\.[^.]*$/, "") + ".png"; }
      list.push({ name, data });
    }
    results = await call("run", { tool, files: list, opts }, list.map(f => f.data.buffer));
  }
  if (results.length === 1) return { blob: new Blob([results[0].data], { type: mimeOf(results[0].name) }), name: results[0].name };
  return { blob: zipStore(results), name: "result.zip" };
}
