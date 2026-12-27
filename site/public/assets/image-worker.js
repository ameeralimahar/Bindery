/* Image tools, running off the main thread.

   Mirrors the structure of pdf-worker.js so the two engines behave the same
   way: one `run` op, progress messages, and results returned as
   [{ name, data }].

   Everything here uses the browser's own codecs through OffscreenCanvas,
   except HEIC, which browsers cannot decode and which lazily pulls in a
   vendored libheif build only when that tool is used. */

import { readExif, stripJpegMetadata } from './image-exif.js';

/* ---------- encoder capability ----------------------------------------
   Chrome's convertToBlob does not throw for a format it cannot encode -
   it quietly returns a PNG. Asking for AVIF and getting a PNG named
   .avif would be worse than a clear failure, so support is probed by
   checking the MIME type of what actually comes back. */

let encoderSupport = null;

async function probeEncoders() {
  if (encoderSupport) return encoderSupport;
  const c = new OffscreenCanvas(8, 8);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#888';
  ctx.fillRect(0, 0, 8, 8);

  encoderSupport = {};
  for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/avif']) {
    try {
      const blob = await c.convertToBlob({ type, quality: 0.8 });
      encoderSupport[type] = blob.type === type;
    } catch {
      encoderSupport[type] = false;
    }
  }
  return encoderSupport;
}

const MIME = {
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
};

const EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

const FRIENDLY = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WebP',
  'image/avif': 'AVIF',
};

/* ---------- decoding ---------------------------------------------------- */

let heifFactory = null;

async function decodeHeic(bytes) {
  if (!heifFactory) {
    const mod = await import('./vendor/libheif/libheif-bundle.mjs');
    heifFactory = await mod.default();
  }
  const decoder = new heifFactory.HeifDecoder();
  const images = decoder.decode(bytes);
  if (!images || !images.length) {
    throw new Error(
      'This file could not be read as HEIC. If it came from an iPhone, make sure it was copied rather than exported.'
    );
  }

  const image = images[0];
  const width = image.get_width();
  const height = image.get_height();
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const imageData = ctx.createImageData(width, height);

  await new Promise((resolve, reject) => {
    image.display(imageData, (ok) =>
      ok ? resolve() : reject(new Error('The HEIC image could not be decoded.'))
    );
  });

  ctx.putImageData(imageData, 0, 0);
  // Free the decoded surfaces; HEIC frames are large.
  for (const img of images) img.free?.();
  return canvas;
}

const isHeic = (name, type) =>
  /\.(heic|heif)$/i.test(name) || /heic|heif/i.test(type || '');

/* ---------- does this browser orient images for us? -------------------
   Chrome applies the EXIF orientation flag when decoding a Blob and does so
   whatever `imageOrientation` is set to - measured, not assumed. Other
   engines have historically not. Applying our own transform on top of a
   browser that already rotated the image un-rotates it, which is exactly
   the bug this probe exists to prevent.

   So: encode a 2x1 image, label it orientation 6 (rotate 90), decode it,
   and see whether it came back 1x2. */

let autoOrients = null;

function orientationSegment(value) {
  // Smallest possible APP1: a TIFF header plus a single Orientation entry.
  const tiff = new Uint8Array(26);
  const dv = new DataView(tiff.buffer);
  tiff[0] = 0x49;
  tiff[1] = 0x49; // little-endian
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true); // IFD0 offset
  dv.setUint16(8, 1, true); // one entry
  dv.setUint16(10, 0x0112, true); // Orientation
  dv.setUint16(12, 3, true); // SHORT
  dv.setUint32(14, 1, true); // count
  dv.setUint16(18, value, true); // inline value
  dv.setUint32(22, 0, true); // no next IFD

  const payload = new Uint8Array(6 + tiff.length);
  payload.set([0x45, 0x78, 0x69, 0x66, 0, 0], 0); // "Exif\0\0"
  payload.set(tiff, 6);

  const seg = new Uint8Array(4 + payload.length);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  seg[2] = (payload.length + 2) >> 8;
  seg[3] = (payload.length + 2) & 0xff;
  seg.set(payload, 4);
  return seg;
}

async function probeAutoOrient() {
  if (autoOrients !== null) return autoOrients;
  try {
    const c = new OffscreenCanvas(2, 1);
    const g = c.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, 2, 1);

    const jpeg = new Uint8Array(
      await (await c.convertToBlob({ type: 'image/jpeg' })).arrayBuffer()
    );
    const seg = orientationSegment(6);

    const tagged = new Uint8Array(2 + seg.length + jpeg.length - 2);
    tagged.set(jpeg.subarray(0, 2), 0);
    tagged.set(seg, 2);
    tagged.set(jpeg.subarray(2), 2 + seg.length);

    const bmp = await createImageBitmap(new Blob([tagged], { type: 'image/jpeg' }));
    autoOrients = bmp.height > bmp.width; // 2x1 came back as 1x2
    bmp.close?.();
  } catch {
    autoOrients = false;
  }
  return autoOrients;
}

/** Returns an OffscreenCanvas holding the decoded, correctly-oriented image. */
async function decode(file) {
  const bytes = new Uint8Array(file.data);
  const name = file.name;

  if (isHeic(name, file.type)) {
    // HEIC orientation is handled inside libheif.
    return { canvas: await decodeHeic(bytes), exif: { found: false, tags: [], orientation: 1, gps: null }, bytes };
  }

  const exif = readExif(bytes);

  let bitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes]));
  } catch {
    throw new Error(
      `${name} could not be decoded. It may be corrupt, or in a format this browser does not support.`
    );
  }

  // Only rotate if the browser did not already do it for us.
  const already = await probeAutoOrient();
  const canvas = orient(bitmap, already ? 1 : exif.orientation);
  bitmap.close?.();
  return { canvas, exif, bytes };
}

/* Applies an EXIF orientation flag to the pixels, so the result is correct
   in viewers that ignore the flag. */
function orient(bitmap, orientation) {
  const w = bitmap.width;
  const h = bitmap.height;
  const swap = orientation >= 5 && orientation <= 8;

  const canvas = new OffscreenCanvas(swap ? h : w, swap ? w : h);
  const ctx = canvas.getContext('2d');

  switch (orientation) {
    case 2: ctx.transform(-1, 0, 0, 1, w, 0); break;
    case 3: ctx.transform(-1, 0, 0, -1, w, h); break;
    case 4: ctx.transform(1, 0, 0, -1, 0, h); break;
    case 5: ctx.transform(0, 1, 1, 0, 0, 0); break;
    case 6: ctx.transform(0, 1, -1, 0, h, 0); break;
    case 7: ctx.transform(0, -1, -1, 0, h, w); break;
    case 8: ctx.transform(0, -1, 1, 0, 0, w); break;
    default: break;
  }

  ctx.drawImage(bitmap, 0, 0);
  return canvas;
}

/* ---------- encoding ----------------------------------------------------- */

/** Flattens transparency onto a solid colour, for formats without alpha. */
function flatten(canvas, background) {
  const out = new OffscreenCanvas(canvas.width, canvas.height);
  const ctx = out.getContext('2d');
  ctx.fillStyle = background || '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(canvas, 0, 0);
  return out;
}

async function encode(canvas, mime, quality, background) {
  const support = await probeEncoders();
  if (!support[mime]) {
    const alt = support['image/webp'] ? 'WebP' : 'JPEG';
    throw new Error(
      `This browser cannot encode ${FRIENDLY[mime]}. Choose ${alt} instead — for photographs it is usually within a few percent of the same size.`
    );
  }

  // JPEG has no alpha channel: compose onto the chosen background first,
  // otherwise transparent areas come out black.
  const source = mime === 'image/jpeg' ? flatten(canvas, background) : canvas;

  const blob = await source.convertToBlob({ type: mime, quality });

  // Belt and braces: verify we got what we asked for.
  if (blob.type !== mime) {
    throw new Error(
      `This browser returned ${blob.type || 'an unknown format'} when asked for ${FRIENDLY[mime]}. Choose a different output format.`
    );
  }

  return new Uint8Array(await blob.arrayBuffer());
}

/** Re-encodes repeatedly to find the best quality that fits a byte budget. */
async function encodeToTarget(canvas, mime, targetBytes, background, progress) {
  let lo = 0.05;
  let hi = 0.98;
  let best = null;
  let bestQ = null;

  // 7 iterations narrows quality to under 1%, which is finer than the
  // visible difference between adjacent quality steps.
  for (let i = 0; i < 7; i++) {
    const q = (lo + hi) / 2;
    const data = await encode(canvas, mime, q, background);
    progress?.(0.3 + (i / 7) * 0.6);

    if (data.length <= targetBytes) {
      best = data;
      bestQ = q;
      lo = q; // try for better quality
    } else {
      hi = q; // too big, back off
    }
  }

  if (!best) {
    // Even the lowest quality overshot: return it and say so honestly.
    const data = await encode(canvas, mime, lo, background);
    return { data, quality: lo, fits: data.length <= targetBytes };
  }

  return { data: best, quality: bestQ, fits: true };
}

/* ---------- geometry ------------------------------------------------------ */

function scaleTo(canvas, width, height) {
  if (width === canvas.width && height === canvas.height) return canvas;
  const out = new OffscreenCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, out.width, out.height);
  return out;
}

function resizeByRule(canvas, opts) {
  const w = canvas.width;
  const h = canvas.height;

  switch (opts.mode) {
    case 'percent': {
      const p = Math.max(1, Number(opts.percent) || 100) / 100;
      return scaleTo(canvas, w * p, h * p);
    }
    case 'max': {
      const max = Math.max(1, Number(opts.max_px) || 0);
      if (!max) return canvas;
      const longest = Math.max(w, h);
      if (longest <= max && !opts.enlarge) return canvas;
      const f = max / longest;
      return scaleTo(canvas, w * f, h * f);
    }
    case 'exact': {
      const tw = Number(opts.width) || 0;
      const th = Number(opts.height) || 0;
      if (!tw && !th) return canvas;
      if (opts.keep_ratio) {
        // Fit inside the given box without distorting.
        const f = Math.min(tw ? tw / w : Infinity, th ? th / h : Infinity);
        return scaleTo(canvas, w * f, h * f);
      }
      return scaleTo(canvas, tw || w, th || h);
    }
    default:
      return canvas;
  }
}

function cropTo(canvas, opts) {
  const w = canvas.width;
  const h = canvas.height;

  let x = Math.max(0, Math.min(w - 1, Math.round(Number(opts.x) || 0)));
  let y = Math.max(0, Math.min(h - 1, Math.round(Number(opts.y) || 0)));
  let cw = Math.round(Number(opts.width) || w - x);
  let ch = Math.round(Number(opts.height) || h - y);

  // An aspect-ratio preset overrides the height, anchored at the top-left
  // of the selection, so the result is exactly the ratio asked for.
  const ratio = { '1:1': 1, '4:3': 4 / 3, '3:2': 3 / 2, '16:9': 16 / 9 }[opts.ratio];
  if (ratio) ch = Math.round(cw / ratio);

  cw = Math.max(1, Math.min(cw, w - x));
  ch = Math.max(1, Math.min(ch, h - y));

  const out = new OffscreenCanvas(cw, ch);
  out.getContext('2d').drawImage(canvas, x, y, cw, ch, 0, 0, cw, ch);
  return out;
}

function rotateFlip(canvas, opts) {
  const angle =
    opts.angle === 'custom' ? Number(opts.custom_angle) || 0 : Number(opts.angle) || 0;
  const rad = (angle * Math.PI) / 180;

  const w = canvas.width;
  const h = canvas.height;

  // Bounding box of the rotated rectangle.
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const nw = Math.round(w * cos + h * sin);
  const nh = Math.round(w * sin + h * cos);

  const out = new OffscreenCanvas(Math.max(1, nw), Math.max(1, nh));
  const ctx = out.getContext('2d');

  if (opts.background && opts.background !== 'transparent') {
    ctx.fillStyle = opts.background;
    ctx.fillRect(0, 0, out.width, out.height);
  }

  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(rad);
  if (opts.flip === 'horizontal') ctx.scale(-1, 1);
  if (opts.flip === 'vertical') ctx.scale(1, -1);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, -w / 2, -h / 2);

  return out;
}

/* ---------- output naming -------------------------------------------------- */

const stem = (name) => name.replace(/\.[^.]*$/, '');
const outName = (name, mime, suffix = '') => `${stem(name)}${suffix}.${EXT[mime]}`;

function chooseMime(requested, sourceName, support) {
  if (requested && requested !== 'keep') {
    const mime = MIME[requested];
    if (!mime) throw new Error(`Unknown output format "${requested}".`);
    return mime;
  }
  // "keep" means match the input, falling back to JPEG for anything the
  // browser cannot write back out (HEIC, GIF, BMP, TIFF).
  const ext = (sourceName.split('.').pop() || '').toLowerCase();
  const mime = MIME[ext];
  return mime && support[mime] ? mime : 'image/jpeg';
}

/* ---------- the tools -------------------------------------------------------- */

const fmtBytes = (n) =>
  n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1048576).toFixed(2)} MB`;

async function toolCompress(file, opts, progress) {
  const support = await probeEncoders();
  const { canvas, bytes } = await decode(file);
  progress?.(0.25);

  let work = canvas;
  const maxPx = Number(opts.max_px) || 0;
  if (maxPx > 0) {
    work = resizeByRule(canvas, { mode: 'max', max_px: maxPx, enlarge: false });
  }

  const mime = chooseMime(opts.format, file.name, support);
  let data;
  let note;

  if (opts.mode === 'target') {
    const targetBytes = Math.max(1, Number(opts.target_kb) || 500) * 1024;
    const r = await encodeToTarget(work, mime, targetBytes, opts.background, progress);
    data = r.data;
    note = r.fits
      ? `Reached ${fmtBytes(data.length)} at quality ${Math.round(r.quality * 100)}.`
      : `Could not reach ${fmtBytes(targetBytes)}: the smallest this image encodes to is ${fmtBytes(data.length)}. Reduce the maximum dimension as well.`;
  } else {
    const q = Math.min(100, Math.max(1, Number(opts.quality) || 80)) / 100;
    data = await encode(work, mime, q, opts.background);
  }

  // Never hand back something larger than the original unless the format
  // was deliberately changed: that would be a worse file for no reason.
  const keptOriginal =
    opts.format === 'keep' && data.length >= bytes.length && opts.mode !== 'target';
  if (keptOriginal) {
    return {
      files: [{ name: file.name, data: bytes }],
      note: `${file.name} was already smaller (${fmtBytes(bytes.length)}) than the re-encoded version, so the original was kept.`,
    };
  }

  return {
    files: [{ name: outName(file.name, mime, '_small'), data }],
    note:
      note ??
      `${fmtBytes(bytes.length)} to ${fmtBytes(data.length)} (${Math.max(0, Math.round((1 - data.length / bytes.length) * 100))}% smaller).`,
  };
}

async function toolConvert(file, opts) {
  const support = await probeEncoders();
  const { canvas } = await decode(file);
  const mime = chooseMime(opts.format || 'jpeg', file.name, support);
  const q = Math.min(100, Math.max(1, Number(opts.quality) || 90)) / 100;
  const data = await encode(canvas, mime, q, opts.background);
  return { files: [{ name: outName(file.name, mime), data }] };
}

async function toolResize(file, opts) {
  const support = await probeEncoders();
  const { canvas } = await decode(file);
  const resized = resizeByRule(canvas, opts);
  const mime = chooseMime(opts.format, file.name, support);
  const q = Math.min(100, Math.max(1, Number(opts.quality) || 90)) / 100;
  const data = await encode(resized, mime, q, opts.background);
  return {
    files: [{ name: outName(file.name, mime, '_resized'), data }],
    note: `${canvas.width}x${canvas.height} to ${resized.width}x${resized.height}.`,
  };
}

async function toolCrop(file, opts) {
  const support = await probeEncoders();
  const { canvas } = await decode(file);
  const cropped = cropTo(canvas, opts);
  const mime = chooseMime(opts.format, file.name, support);
  const data = await encode(cropped, mime, 0.92, opts.background);
  return {
    files: [{ name: outName(file.name, mime, '_cropped'), data }],
    note: `Cropped to ${cropped.width}x${cropped.height} from ${canvas.width}x${canvas.height}.`,
  };
}

async function toolRotate(file, opts) {
  const support = await probeEncoders();
  const { canvas } = await decode(file);
  const turned = rotateFlip(canvas, opts);
  const mime = chooseMime(opts.format, file.name, support);
  const data = await encode(turned, mime, 0.92, opts.background);
  return { files: [{ name: outName(file.name, mime, '_rotated') , data }] };
}

async function toolHeic(file, opts) {
  const support = await probeEncoders();
  if (!isHeic(file.name, file.type)) {
    throw new Error(
      `${file.name} is not a HEIC or HEIF file. Use Convert image for other formats.`
    );
  }
  const { canvas } = await decode(file);
  const mime = chooseMime(opts.format || 'jpeg', file.name, support);
  const q = Math.min(100, Math.max(1, Number(opts.quality) || 92)) / 100;
  const data = await encode(canvas, mime, q, opts.background);
  return { files: [{ name: outName(file.name, mime), data }] };
}

async function toolExif(file, opts) {
  const bytes = new Uint8Array(file.data);
  const exif = readExif(bytes);

  if (opts.mode === 'strip') {
    const stripped = stripJpegMetadata(bytes);

    if (stripped) {
      return {
        files: [{ name: `${stem(file.name)}_clean.jpg`, data: stripped }],
        note: exif.found
          ? `Removed ${exif.tags.length} metadata tag${exif.tags.length === 1 ? '' : 's'}${exif.gps ? ', including GPS coordinates' : ''}. The image data was not re-encoded, so there is no quality loss. The colour profile was kept, so the colours are unchanged.`
          : 'No EXIF metadata was found to remove. Any comment and IPTC segments were stripped; the image data and colour profile were left untouched.',
      };
    }

    // Not a JPEG: re-encode through the canvas, which drops metadata as a
    // side effect. Say so, because this one does cost quality.
    const support = await probeEncoders();
    const { canvas } = await decode(file);
    const mime = chooseMime('keep', file.name, support);
    const data = await encode(canvas, mime, 0.95, opts.background);
    return {
      files: [{ name: outName(file.name, mime, '_clean'), data }],
      note: `${file.name} is not a JPEG, so it was re-encoded to remove metadata. Unlike the JPEG path this is not lossless, though quality 95 keeps the difference very hard to see.`,
    };
  }

  /* report mode */
  const lines = [
    `Metadata report for ${file.name}`,
    `File size: ${fmtBytes(bytes.length)}`,
    '',
  ];

  if (!exif.found) {
    lines.push(
      'No EXIF metadata found.',
      '',
      'That usually means the file has already been stripped, was exported by',
      'software that does not write EXIF, or is not a JPEG. Note that PNG and',
      'WebP can carry metadata in other forms that this report does not cover.'
    );
  } else {
    if (exif.gps) {
      lines.push(
        '*** THIS PHOTO CONTAINS GPS COORDINATES ***',
        `Latitude:  ${exif.gps.lat}`,
        `Longitude: ${exif.gps.lon}`,
        `Map:       ${exif.gps.maps}`,
        '',
        'If this photo was taken at home, that is your home address.',
        'Run this tool again in "Remove metadata" mode before sharing it.',
        ''
      );
    }

    const width = Math.max(...exif.tags.map((t) => t.name.length));
    lines.push(`${exif.tags.length} tags found:`, '');
    for (const t of exif.tags) {
      lines.push(`  ${t.name.padEnd(width)}  ${t.value}`);
    }
  }

  lines.push('', `Produced by PagiTools on ${new Date().toISOString().slice(0, 10)}.`);

  const text = lines.join('\n');

  if (opts.output === 'json') {
    const json = JSON.stringify(
      {
        file: file.name,
        bytes: bytes.length,
        exifFound: exif.found,
        orientation: exif.orientation,
        gps: exif.gps,
        tags: exif.tags.map((t) => ({ name: t.name, value: t.value, gps: t.gps })),
      },
      null,
      2
    );
    return {
      files: [{ name: `${stem(file.name)}_metadata.json`, data: new TextEncoder().encode(json) }],
      note: exif.gps ? 'This photo contains GPS coordinates.' : undefined,
    };
  }

  return {
    files: [{ name: `${stem(file.name)}_metadata.txt`, data: new TextEncoder().encode(text) }],
    note: exif.gps
      ? 'This photo contains GPS coordinates — see the report.'
      : exif.found
        ? `${exif.tags.length} metadata tags found.`
        : 'No EXIF metadata found.',
  };
}

const TOOLS = {
  img_compress: toolCompress,
  img_convert: toolConvert,
  img_resize: toolResize,
  img_crop: toolCrop,
  img_rotate: toolRotate,
  img_heic: toolHeic,
  img_exif: toolExif,
};

/* ---------- worker protocol ------------------------------------------------- */

self.onmessage = async (e) => {
  const { id, op, payload } = e.data;

  try {
    if (op === 'ping') {
      self.postMessage({ id, ok: true, result: await probeEncoders() });
      return;
    }

    if (op !== 'run') throw new Error(`Unknown operation "${op}".`);

    const { tool, files, opts } = payload;
    const fn = TOOLS[tool];
    if (!fn) throw new Error(`Unknown image tool "${tool}".`);

    const results = [];
    const notes = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const base = i / files.length;
      const span = 1 / files.length;

      const r = await fn(file, opts, (p) =>
        self.postMessage({ id, progress: base + (typeof p === 'number' ? p : 0.5) * span })
      );

      results.push(...r.files);
      if (r.note) notes.push(r.note);
      self.postMessage({ id, progress: base + span });
    }

    self.postMessage({
      id,
      ok: true,
      result: { files: results, note: notes.join(' ') || undefined },
    });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: { message: err?.message || String(err) },
    });
  }
};
