/* EXIF reading and removal, with no dependencies.

   Why hand-written rather than a library: the point of the EXIF tool is to
   tell someone whether their photo is leaking their home address. Pulling in
   a third-party parser to answer that is a poor trade when the format is a
   TIFF directory inside a JPEG APP1 segment and the parsing fits in a page.

   It also enables the thing that matters most: stripping metadata from a
   JPEG by removing marker segments, leaving the compressed image data
   completely untouched. Re-encoding through a canvas would lose quality on
   every pass; this loses none. */

const TAGS = {
  // IFD0 / main image
  0x010f: 'Camera make',
  0x0110: 'Camera model',
  0x0112: 'Orientation',
  0x011a: 'X resolution',
  0x011b: 'Y resolution',
  0x0128: 'Resolution unit',
  0x0131: 'Software',
  0x0132: 'Date and time',
  0x013b: 'Artist',
  0x8298: 'Copyright',
  0x9c9b: 'Title',
  0x9c9c: 'Comment',
  0x9c9d: 'Author',
  // Exif sub-IFD
  0x829a: 'Exposure time',
  0x829d: 'F number',
  0x8822: 'Exposure program',
  0x8827: 'ISO speed',
  0x9003: 'Date taken',
  0x9004: 'Date digitised',
  0x920a: 'Focal length',
  0x927c: 'Maker note',
  0x9286: 'User comment',
  0xa002: 'Image width',
  0xa003: 'Image height',
  0xa430: 'Camera owner',
  0xa431: 'Body serial number',
  0xa433: 'Lens make',
  0xa434: 'Lens model',
  0xa435: 'Lens serial number',
  // GPS sub-IFD
  0x0000: 'GPS version',
  0x0001: 'GPS latitude ref',
  0x0002: 'GPS latitude',
  0x0003: 'GPS longitude ref',
  0x0004: 'GPS longitude',
  0x0005: 'GPS altitude ref',
  0x0006: 'GPS altitude',
  0x0007: 'GPS timestamp',
  0x001d: 'GPS date',
};

const GPS_TAGS = new Set([
  0x0000, 0x0001, 0x0002, 0x0003, 0x0004, 0x0005, 0x0006, 0x0007, 0x001d,
]);

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

const ORIENTATION_TEXT = {
  1: 'Normal',
  2: 'Flipped horizontally',
  3: 'Rotated 180 degrees',
  4: 'Flipped vertically',
  5: 'Rotated 90 degrees clockwise and flipped',
  6: 'Rotated 90 degrees clockwise',
  7: 'Rotated 90 degrees anticlockwise and flipped',
  8: 'Rotated 90 degrees anticlockwise',
};

/* ---------- JPEG segment walking ---------- */

/** Yields every marker segment in a JPEG: [marker, start, length]. */
function* segments(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return; // not a JPEG
  let i = 2;
  while (i < bytes.length - 1) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = bytes[i + 1];
    // Standalone markers carry no payload.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    // Start of scan: the entropy-coded image data runs to the end.
    if (marker === 0xda) {
      yield [marker, i, bytes.length - i];
      return;
    }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    yield [marker, i, len + 2];
    i += 2 + len;
  }
}

/* ---------- TIFF directory parsing ---------- */

function parseIfd(view, tiffStart, ifdOffset, little, out, isGps, depth = 0) {
  if (depth > 3) return; // guard against malformed self-referencing IFDs
  const base = tiffStart + ifdOffset;
  if (base + 2 > view.byteLength) return;

  const count = view.getUint16(base, little);

  for (let i = 0; i < count; i++) {
    const entry = base + 2 + i * 12;
    if (entry + 12 > view.byteLength) return;

    const tag = view.getUint16(entry, little);
    const type = view.getUint16(entry + 2, little);
    const num = view.getUint32(entry + 4, little);
    const size = (TYPE_SIZE[type] ?? 0) * num;
    if (!size) continue;

    let valueOffset = entry + 8;
    if (size > 4) {
      valueOffset = tiffStart + view.getUint32(entry + 8, little);
      if (valueOffset + size > view.byteLength) continue;
    }

    // Pointers to the Exif and GPS sub-directories.
    if (!isGps && tag === 0x8769) {
      parseIfd(view, tiffStart, view.getUint32(valueOffset, little), little, out, false, depth + 1);
      continue;
    }
    if (!isGps && tag === 0x8825) {
      parseIfd(view, tiffStart, view.getUint32(valueOffset, little), little, out, true, depth + 1);
      continue;
    }

    const name = isGps
      ? GPS_TAGS.has(tag)
        ? TAGS[tag]
        : `GPS tag 0x${tag.toString(16)}`
      : TAGS[tag];
    if (!name) continue;

    out.push({
      tag,
      name,
      gps: isGps,
      value: readValue(view, valueOffset, type, num, little),
    });
  }
}

function readValue(view, offset, type, num, little) {
  switch (type) {
    case 2: {
      // ASCII, NUL-terminated
      let s = '';
      for (let i = 0; i < num; i++) {
        const c = view.getUint8(offset + i);
        if (c === 0) break;
        s += String.fromCharCode(c);
      }
      return s.trim();
    }
    case 1:
    case 7: {
      if (num > 24) return `${num} bytes`;
      const parts = [];
      for (let i = 0; i < num; i++) parts.push(view.getUint8(offset + i));
      return parts.join(' ');
    }
    case 3: {
      const parts = [];
      for (let i = 0; i < Math.min(num, 8); i++) parts.push(view.getUint16(offset + i * 2, little));
      return parts.join(', ');
    }
    case 4: {
      const parts = [];
      for (let i = 0; i < Math.min(num, 8); i++) parts.push(view.getUint32(offset + i * 4, little));
      return parts.join(', ');
    }
    case 5:
    case 10: {
      const parts = [];
      for (let i = 0; i < Math.min(num, 8); i++) {
        const n = little
          ? type === 5
            ? view.getUint32(offset + i * 8, true)
            : view.getInt32(offset + i * 8, true)
          : type === 5
            ? view.getUint32(offset + i * 8, false)
            : view.getInt32(offset + i * 8, false);
        const d = type === 5
          ? view.getUint32(offset + i * 8 + 4, little)
          : view.getInt32(offset + i * 8 + 4, little);
        parts.push(d === 0 ? '0' : String(Math.round((n / d) * 1e6) / 1e6));
      }
      return parts.join(', ');
    }
    default:
      return '';
  }
}

/* ---------- public API ---------- */

/**
 * Reads EXIF from a JPEG.
 * Returns { found, tags, orientation, gps } where gps is a decoded
 * { lat, lon, maps } when coordinates are present.
 */
export function readExif(bytes) {
  const result = { found: false, tags: [], orientation: 1, gps: null };

  for (const [marker, start, length] of segments(bytes)) {
    if (marker !== 0xe1) continue;
    // APP1 payload must begin "Exif\0\0".
    const sig = String.fromCharCode(...bytes.subarray(start + 4, start + 8));
    if (sig !== 'Exif') continue;

    const tiffStart = start + 10;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (tiffStart + 8 > view.byteLength) continue;

    const byteOrder = view.getUint16(tiffStart, false);
    if (byteOrder !== 0x4949 && byteOrder !== 0x4d4d) continue;
    const little = byteOrder === 0x4949;

    if (view.getUint16(tiffStart + 2, little) !== 42) continue;

    const ifd0 = view.getUint32(tiffStart + 4, little);
    const tags = [];
    parseIfd(view, tiffStart, ifd0, little, tags, false);

    result.found = tags.length > 0;
    result.tags = tags;

    const orient = tags.find((t) => t.tag === 0x0112 && !t.gps);
    if (orient) {
      const n = parseInt(String(orient.value), 10);
      if (n >= 1 && n <= 8) result.orientation = n;
      orient.value = `${orient.value} (${ORIENTATION_TEXT[n] ?? 'unknown'})`;
    }

    result.gps = decodeGps(tags);
    break;
  }

  return result;
}

function decodeGps(tags) {
  const get = (tag) => tags.find((t) => t.gps && t.tag === tag)?.value;
  const latRaw = get(0x0002);
  const lonRaw = get(0x0004);
  if (!latRaw || !lonRaw) return null;

  const toDeg = (raw) => {
    const [d, m, s] = String(raw).split(',').map((x) => parseFloat(x));
    if ([d, m, s].some((n) => Number.isNaN(n))) return null;
    return d + m / 60 + s / 3600;
  };

  let lat = toDeg(latRaw);
  let lon = toDeg(lonRaw);
  if (lat === null || lon === null) return null;

  if (String(get(0x0001)).toUpperCase().startsWith('S')) lat = -lat;
  if (String(get(0x0003)).toUpperCase().startsWith('W')) lon = -lon;

  const r = (n) => Math.round(n * 1e6) / 1e6;
  return {
    lat: r(lat),
    lon: r(lon),
    maps: `https://www.openstreetmap.org/?mlat=${r(lat)}&mlon=${r(lon)}#map=16/${r(lat)}/${r(lon)}`,
  };
}

/**
 * Removes every metadata segment from a JPEG without touching the
 * compressed image data, so there is no quality loss at all.
 * Returns the new bytes, or null if the input is not a JPEG.
 */
export function stripJpegMetadata(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

  /* What to remove, and what emphatically to keep.

     Remove:
       APP1  (0xE1) - EXIF and XMP: camera, timestamps, GPS, editing history
       APP13 (0xED) - Photoshop/IPTC: captions, credits, location names
       COM   (0xFE) - free-text comment

     Keep:
       APP0  (0xE0) - JFIF density header, no personal data
       APP2  (0xE2) - the ICC colour profile. Dropping this is not "removing
                      metadata", it changes how the colours are displayed.
                      An earlier version removed it and silently shifted the
                      colours of every stripped photo.
       APP14 (0xEE) - Adobe colour transform; removing it can break the
                      decoding of CMYK and YCCK JPEGs entirely. */
  const drop = (m) => m === 0xe1 || m === 0xed || m === 0xfe;

  const keep = [new Uint8Array([0xff, 0xd8])];
  let total = 2;

  for (const [marker, start, length] of segments(bytes)) {
    if (marker === 0xd8) continue;
    if (drop(marker)) continue;
    const part = bytes.subarray(start, start + length);
    keep.push(part);
    total += part.length;
  }

  const out = new Uint8Array(total);
  let at = 0;
  for (const part of keep) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export { ORIENTATION_TEXT };
