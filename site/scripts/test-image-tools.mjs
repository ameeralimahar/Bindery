/* Functional test for the image engine, in a real browser.

   Unit-testing this in Node would prove nothing: the whole engine is built
   on OffscreenCanvas, createImageBitmap and the browser's own codecs. So
   this serves the built site, drives the real engine, and checks the bytes
   that come back.

   Includes a hand-built EXIF JPEG, because the metadata tool is the one most
   likely to be subtly wrong and the only way to test the parser is to feed
   it a file whose contents are known exactly.

   Usage: node scripts/test-image-tools.mjs
*/
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';

const DIST = resolve('dist');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
};

const server = createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = join(DIST, p);
  if (!f.startsWith(DIST) || !existsSync(f)) return res.writeHead(404).end('nf');
  res
    .writeHead(200, {
      'content-type': TYPES[extname(f)] ?? 'application/octet-stream',
      // Needed by some WebAssembly paths and harmless otherwise.
      'cross-origin-opener-policy': 'same-origin',
    })
    .end(await readFile(f));
});

/* ---------- build a JPEG with known EXIF ---------- */

function buildExifApp1() {
  // TIFF layout, little-endian. Offsets are from the start of the TIFF header.
  const IFD0_AT = 8;
  const GPS_AT = 62; // 8 + (2 + 4*12 + 4)
  const DATA_AT = 116; // 62 + (2 + 4*12 + 4)

  const make = 'Apple\0';
  const model = 'iPhone 12\0';
  const MAKE_AT = DATA_AT;
  const MODEL_AT = MAKE_AT + make.length;
  const LAT_AT = MODEL_AT + model.length;
  const LON_AT = LAT_AT + 24;
  const END = LON_AT + 24;

  const buf = Buffer.alloc(END);
  // TIFF header
  buf.write('II', 0, 'ascii');
  buf.writeUInt16LE(42, 2);
  buf.writeUInt32LE(IFD0_AT, 4);

  const entry = (at, tag, type, count, valueWriter) => {
    buf.writeUInt16LE(tag, at);
    buf.writeUInt16LE(type, at + 2);
    buf.writeUInt32LE(count, at + 4);
    valueWriter(at + 8);
  };

  // --- IFD0: Make, Model, Orientation, GPS pointer
  buf.writeUInt16LE(4, IFD0_AT);
  let at = IFD0_AT + 2;
  entry(at, 0x010f, 2, make.length, (o) => buf.writeUInt32LE(MAKE_AT, o));
  at += 12;
  entry(at, 0x0110, 2, model.length, (o) => buf.writeUInt32LE(MODEL_AT, o));
  at += 12;
  // Orientation 6 = rotated 90 clockwise. Fits in the 4 inline bytes.
  entry(at, 0x0112, 3, 1, (o) => buf.writeUInt16LE(6, o));
  at += 12;
  entry(at, 0x8825, 4, 1, (o) => buf.writeUInt32LE(GPS_AT, o));
  at += 12;
  buf.writeUInt32LE(0, at); // no next IFD

  // --- GPS IFD: N 51 30 0, W 0 7 30  ->  51.5, -0.125
  buf.writeUInt16LE(4, GPS_AT);
  at = GPS_AT + 2;
  entry(at, 0x0001, 2, 2, (o) => buf.write('N\0', o, 'ascii'));
  at += 12;
  entry(at, 0x0002, 5, 3, (o) => buf.writeUInt32LE(LAT_AT, o));
  at += 12;
  entry(at, 0x0003, 2, 2, (o) => buf.write('W\0', o, 'ascii'));
  at += 12;
  entry(at, 0x0004, 5, 3, (o) => buf.writeUInt32LE(LON_AT, o));
  at += 12;
  buf.writeUInt32LE(0, at);

  // --- data area
  buf.write(make, MAKE_AT, 'ascii');
  buf.write(model, MODEL_AT, 'ascii');
  const rational = (off, parts) =>
    parts.forEach(([n, d], i) => {
      buf.writeUInt32LE(n, off + i * 8);
      buf.writeUInt32LE(d, off + i * 8 + 4);
    });
  rational(LAT_AT, [[51, 1], [30, 1], [0, 1]]);
  rational(LON_AT, [[0, 1], [7, 1], [30, 1]]);

  // Wrap as an APP1 segment: marker, length, "Exif\0\0", TIFF
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), buf]);
  const seg = Buffer.alloc(4 + payload.length);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  seg.writeUInt16BE(payload.length + 2, 2);
  payload.copy(seg, 4);
  return seg;
}

/* ---------- run ---------- */

await new Promise((r) => server.listen(4455, r));

const browser = await chromium.launch();
const ctx = await browser.newContext();
/* tool.html loads engine.js, which probes the live conversion API. Local
   origins are not in ALLOWED_ORIGINS, so stub those calls in this test. */
await ctx.route('https://api.bindery.work.gd/**', async (route) => {
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': '*',
  };
  if (route.request().method() === 'OPTIONS') {
    return route.fulfill({ status: 204, headers: cors });
  }
  const path = new URL(route.request().url()).pathname;
  const body =
    path === '/api/capabilities'
      ? { ocr: true, office: true, word: true }
      : { ok: true };
  return route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: cors,
    body: JSON.stringify(body),
  });
});
const page = await ctx.newPage();

const consoleErrors = [];
page.on('pageerror', (e) => consoleErrors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});

await page.goto('http://127.0.0.1:4455/tool.html', { waitUntil: 'load' });

const exifApp1 = [...buildExifApp1()];

const results = await page.evaluate(async (app1) => {
  const engine = await import('/assets/browser-engine.js');
  const out = [];
  const log = (name, pass, detail) => out.push({ name, pass, detail });

  /* --- make test inputs in-page --- */
  const canvasBlob = async (w, h, type, alpha) => {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d');
    if (!alpha) {
      g.fillStyle = '#2244cc';
      g.fillRect(0, 0, w, h);
    }
    g.fillStyle = alpha ? 'rgba(255,0,0,0.5)' : '#ffdd33';
    g.fillRect(w * 0.25, h * 0.25, w * 0.5, h * 0.5);
    // Some detail so compression has something to do.
    for (let i = 0; i < 400; i++) {
      g.fillStyle = `hsl(${(i * 37) % 360} 80% 50%)`;
      g.fillRect((i * 17) % w, (i * 29) % h, 3, 3);
    }
    return c.convertToBlob({ type, quality: 0.95 });
  };

  const pngFile = new File([await canvasBlob(400, 300, 'image/png', true)], 'test.png', {
    type: 'image/png',
  });

  const plainJpeg = new Uint8Array(
    await (await canvasBlob(400, 300, 'image/jpeg', false)).arrayBuffer()
  );

  // Splice the known EXIF segment in right after SOI.
  const app1Bytes = new Uint8Array(app1);
  const exifJpegBytes = new Uint8Array(2 + app1Bytes.length + (plainJpeg.length - 2));
  exifJpegBytes.set(plainJpeg.subarray(0, 2), 0);
  exifJpegBytes.set(app1Bytes, 2);
  exifJpegBytes.set(plainJpeg.subarray(2), 2 + app1Bytes.length);
  const exifJpeg = new File([exifJpegBytes], 'photo.jpg', { type: 'image/jpeg' });

  const readText = (blob) => blob.text();
  const noop = () => {};

  /* --- 1. compress, quality mode --- */
  try {
    const r = await engine.run('img_compress', [exifJpeg], { mode: 'quality', quality: 50, format: 'jpeg' }, noop);
    const size = r.blob.size;
    log('compress (quality 50)', size > 0 && size < exifJpegBytes.length,
      `${exifJpegBytes.length} -> ${size} bytes, name ${r.name}`);
  } catch (e) { log('compress (quality 50)', false, e.message); }

  /* --- 2. compress, target size --- */
  try {
    const target = 12; // KB
    const r = await engine.run('img_compress', [exifJpeg], { mode: 'target', target_kb: target, format: 'jpeg' }, noop);
    log('compress (target 12KB)', r.blob.size <= target * 1024,
      `got ${(r.blob.size / 1024).toFixed(1)} KB (limit ${target} KB)`);
  } catch (e) { log('compress (target 12KB)', false, e.message); }

  /* --- 3. convert PNG -> JPEG, transparency flattened --- */
  try {
    const r = await engine.run('img_convert', [pngFile], { format: 'jpeg', quality: 90, background: '#ffffff' }, noop);
    log('convert png->jpeg', r.blob.type === 'image/jpeg' && r.name.endsWith('.jpg'),
      `type ${r.blob.type}, name ${r.name}`);
  } catch (e) { log('convert png->jpeg', false, e.message); }

  /* --- 4. convert to AVIF must fail loudly, not return a PNG --- */
  try {
    const r = await engine.run('img_convert', [pngFile], { format: 'avif', quality: 80 }, noop);
    // If it succeeded, the browser really can encode AVIF - verify the type.
    log('convert to avif', r.blob.type === 'image/avif',
      `browser encoded AVIF, type ${r.blob.type}`);
  } catch (e) {
    log('convert to avif (clear refusal)', /cannot encode|different output format/i.test(e.message),
      `refused: "${e.message.slice(0, 80)}"`);
  }

  /* --- 5. resize by longest edge --- */
  try {
    const r = await engine.run('img_resize', [pngFile], { mode: 'max', max_px: 100, format: 'png' }, noop);
    const bmp = await createImageBitmap(r.blob);
    log('resize (max edge 100)', Math.max(bmp.width, bmp.height) === 100,
      `${bmp.width}x${bmp.height}`);
  } catch (e) { log('resize (max edge 100)', false, e.message); }

  /* --- 6. resize must not enlarge by default --- */
  try {
    const r = await engine.run('img_resize', [pngFile], { mode: 'max', max_px: 5000, format: 'png' }, noop);
    const bmp = await createImageBitmap(r.blob);
    log('resize does not enlarge', bmp.width === 400 && bmp.height === 300,
      `${bmp.width}x${bmp.height} (input 400x300)`);
  } catch (e) { log('resize does not enlarge', false, e.message); }

  /* --- 7. crop with ratio preset --- */
  try {
    const r = await engine.run('img_crop', [pngFile], { x: 0, y: 0, width: 200, ratio: '1:1', format: 'png' }, noop);
    const bmp = await createImageBitmap(r.blob);
    log('crop 1:1 preset', bmp.width === 200 && bmp.height === 200, `${bmp.width}x${bmp.height}`);
  } catch (e) { log('crop 1:1 preset', false, e.message); }

  /* --- 8. rotate 90 swaps dimensions --- */
  try {
    const r = await engine.run('img_rotate', [pngFile], { angle: '90', flip: 'none', format: 'png' }, noop);
    const bmp = await createImageBitmap(r.blob);
    log('rotate 90 swaps w/h', bmp.width === 300 && bmp.height === 400, `${bmp.width}x${bmp.height}`);
  } catch (e) { log('rotate 90 swaps w/h', false, e.message); }

  /* --- 9. EXIF report finds the known tags and GPS --- */
  try {
    const r = await engine.run('img_exif', [exifJpeg], { mode: 'report', output: 'json' }, noop);
    const data = JSON.parse(await readText(r.blob));
    const latOk = Math.abs(data.gps?.lat - 51.5) < 0.0001;
    const lonOk = Math.abs(data.gps?.lon - -0.125) < 0.0001;
    const model = data.tags.find((t) => t.name === 'Camera model')?.value;
    log('exif report: GPS decoded', latOk && lonOk,
      `lat ${data.gps?.lat} lon ${data.gps?.lon} (expected 51.5 / -0.125)`);
    log('exif report: tags read', model === 'iPhone 12' && data.orientation === 6,
      `model "${model}", orientation ${data.orientation}`);
  } catch (e) { log('exif report', false, e.message); }

  /* --- 10. EXIF strip is lossless and actually removes the data --- */
  try {
    const r = await engine.run('img_exif', [exifJpeg], { mode: 'strip' }, noop);
    const cleaned = new Uint8Array(await r.blob.arrayBuffer());
    // The APP1 segment must be gone...
    let hasApp1 = false;
    for (let i = 0; i < cleaned.length - 1; i++) {
      if (cleaned[i] === 0xff && cleaned[i + 1] === 0xe1) { hasApp1 = true; break; }
      if (cleaned[i] === 0xff && cleaned[i + 1] === 0xda) break; // reached image data
    }
    // ...and the file must have shrunk by about the size of that segment,
    // proving the image data itself was not re-encoded.
    const expectedDrop = app1Bytes.length;
    const actualDrop = exifJpegBytes.length - cleaned.length;
    log('exif strip removes APP1', !hasApp1, hasApp1 ? 'APP1 still present' : 'APP1 gone');
    log('exif strip is lossless', Math.abs(actualDrop - expectedDrop) < 8,
      `file shrank by ${actualDrop} bytes, EXIF segment was ${expectedDrop}`);
    const stillDecodes = await createImageBitmap(r.blob).then(b => b.width === 400, () => false);
    log('exif strip output still valid', stillDecodes, stillDecodes ? 'decodes at 400px wide' : 'does not decode');
  } catch (e) { log('exif strip', false, e.message); }

  /* --- 11. orientation is baked into the pixels --- */
  try {
    // Orientation 6 means the stored 400x300 image should come out 300x400.
    const r = await engine.run('img_convert', [exifJpeg], { format: 'png' }, noop);
    const bmp = await createImageBitmap(r.blob);
    log('exif orientation applied', bmp.width === 300 && bmp.height === 400,
      `${bmp.width}x${bmp.height} (stored 400x300, orientation 6)`);
  } catch (e) { log('exif orientation applied', false, e.message); }

  /* --- 12. batch of several files returns a zip --- */
  try {
    const f2 = new File([await canvasBlob(120, 90, 'image/png', false)], 'b.png', { type: 'image/png' });
    const r = await engine.run('img_resize', [pngFile, f2], { mode: 'percent', percent: 50, format: 'png' }, noop);
    log('batch returns a zip', r.name.endsWith('.zip'), `name ${r.name}, ${r.blob.size} bytes`);
  } catch (e) { log('batch returns a zip', false, e.message); }

  /* --- 13. a non-HEIC file given to the HEIC tool is rejected clearly --- */
  try {
    await engine.run('img_heic', [pngFile], { format: 'jpeg' }, noop);
    log('heic tool rejects non-heic', false, 'accepted a PNG');
  } catch (e) {
    log('heic tool rejects non-heic', /not a HEIC/i.test(e.message), `"${e.message.slice(0, 70)}"`);
  }

  return out;
}, exifApp1);

await browser.close();
server.close();

let failed = 0;
console.log('');
for (const r of results) {
  console.log(`${r.pass ? ' PASS' : ' FAIL'}  ${r.name}\n          ${r.detail}`);
  if (!r.pass) failed++;
}

if (consoleErrors.length) {
  console.log('\nConsole errors during the run:');
  for (const e of [...new Set(consoleErrors)].slice(0, 6)) console.log('   ' + e);
}

console.log(`\n${results.length - failed}/${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
