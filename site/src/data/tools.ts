/* ============================================================
   PagiTools v2 — build-time tool catalogue

   tools.json is the single source of truth for which tools exist and what
   options each exposes. It is generated from TOOLS in backend/main.py by
   `python tools/export_tools.py`, so the browser and desktop editions
   cannot drift apart.

   This module reads it at build time and joins it to the written copy
   exported from tools/seo_content.py (and, for the image tools, to the
   copy declared below).

   Nothing here may hard-code a tool's title, group or number of settings:
   those are facts about the implementation and must come from tools.json.
   ============================================================ */

import rawTools from '../../public/assets/tools.json';
import seo from './seo.json';

export interface ToolOption {
  name: string;
  label: string;
  type: string;
  default: unknown;
  help: string;
  options: string[];
  show: unknown;
}

export interface RawTool {
  id: string;
  title: string;
  group: string;
  accept: string;
  desc?: string;
  opts: ToolOption[];
  multi?: boolean;
  min?: number;
  max?: number;
}

export interface Tool {
  id: string;
  title: string;
  group: string;
  accept: string;
  desc: string;
  optCount: number;
  multi: boolean;
  /** Landing page slug, without the .html. Null when there is no page. */
  slug: string | null;
  h1: string | null;
  metaDesc: string | null;
  intro: string | null;
  tip: string | null;
  faq: { q: string; a: string }[];
  /** True when the tool needs the conversion API or the desktop server. */
  desktopOnly: boolean;
  family: 'pdf' | 'image';
}

const DESKTOP_ONLY = ['pdf_to_word', 'office_to_pdf'];

/** Public conversion API caps from docker-compose.yml (MAX_UPLOAD_MB / MAX_TOTAL_UPLOAD_MB). */
export const API_MAX_UPLOAD_MB = 25;
export const API_MAX_TOTAL_MB = 50;

const catalogue = rawTools as unknown as Record<string, RawTool>;

const copy = seo.copy as Record<
  string,
  { slug: string; h1: string; desc: string; intro: string; faq: { q: string; a: string }[] }
>;
const tips = seo.tips as Record<string, string>;

/* ---- image tool copy -------------------------------------------------
   Written content only. Everything structural is joined from tools.json
   below. */

interface ImageCopy {
  slug: string;
  h1: string;
  metaDesc: string;
  intro: string;
  tip: string;
  faq: { q: string; a: string }[];
}

const imageCopy: Record<string, ImageCopy> = {
  img_compress: {
    slug: 'compress-image',
    h1: 'Compress an image',
    metaDesc:
      'Compress JPEG, PNG and WebP images in your browser. Set a quality level or a target file size. Nothing is uploaded.',
    intro:
      'Make an image smaller without sending it anywhere. Pick a quality level, or give PagiTools a target size and let it search for the highest quality that still fits — it tells you which quality it settled on, so you know what was given up.',
    tip: 'Target size mode is the one to use for upload limits. For photos, quality 75 to 82 is usually indistinguishable from the original at a fraction of the size; drop below 60 and edges around text start to smear.',
    faq: [
      {
        q: 'Are my images uploaded?',
        a: 'No. Compression runs on your own device using your browser’s own image encoders, so the files never leave your computer.',
      },
      {
        q: 'What is target file size mode?',
        a: 'You enter a size, for example 500 KB, and PagiTools re-encodes the image repeatedly, narrowing in on the highest quality that still fits under your limit. If even the lowest quality overshoots, it says so rather than quietly handing back an oversized file.',
      },
      {
        q: 'Which format compresses best?',
        a: 'For photographs, WebP is typically 25 to 35 percent smaller than JPEG at the same visual quality. For flat graphics, logos and screenshots of text, PNG or lossless WebP keeps edges crisp where JPEG would add halos.',
      },
      {
        q: 'Can it produce AVIF?',
        a: 'Only if your browser can encode AVIF, which most still cannot — AVIF images open everywhere, but writing them is another matter. PagiTools checks what the browser actually produced and tells you to pick WebP instead rather than handing you a PNG named .avif.',
      },
    ],
  },

  img_convert: {
    slug: 'convert-image',
    h1: 'Convert an image',
    metaDesc:
      'Convert images between JPEG, PNG, WebP and AVIF in your browser. Control quality and the background used for transparency. Nothing is uploaded.',
    intro:
      'Move an image between formats on your own device. Transparency is handled explicitly rather than silently: converting a transparent PNG to JPEG asks which background colour to flatten onto, instead of handing you black edges.',
    tip: 'Converting a photo to WebP is the single easiest size win on a website. Keep PNG only for images that genuinely need transparency or pixel-exact flat colour.',
    faq: [
      {
        q: 'What happens to transparency?',
        a: 'JPEG has no alpha channel. When you convert a transparent image to JPEG, PagiTools composes it onto the background colour you choose, defaulting to white, so you never get unexpected black areas.',
      },
      {
        q: 'Can it convert to AVIF?',
        a: 'Only where your browser supports AVIF encoding, which many do not yet. Reading AVIF works almost everywhere. If encoding is unavailable PagiTools says so and suggests WebP, which is close in size and universally supported.',
      },
      {
        q: 'Does converting lose quality?',
        a: 'Converting between lossy formats such as JPEG, WebP and AVIF re-encodes already-compressed data, so there is always some loss. Converting to PNG is lossless, but PNG files of photographs are large.',
      },
    ],
  },

  img_resize: {
    slug: 'resize-image',
    h1: 'Resize an image',
    metaDesc:
      'Resize images in your browser by percentage, longest edge or exact pixel size, in batches. Keeps aspect ratio and resamples cleanly. Nothing is uploaded.',
    intro:
      'Scale one image or a whole folder of them. Resize by percentage, cap the longest edge, or give exact pixel dimensions. Aspect ratio is kept unless you deliberately turn that off, and images already smaller than your limit are left alone.',
    tip: 'For the web, capping the longest edge at 1600 to 2000 pixels covers almost every display without wasting bytes. Resize before you compress; doing it the other way round throws away quality twice.',
    faq: [
      {
        q: 'Can I resize many images at once?',
        a: 'Yes. Drop in as many as you like and the same rule is applied to each, then they come back together in a zip.',
      },
      {
        q: 'Does enlarging an image add detail?',
        a: 'No. Scaling up stretches the pixels you already have and will look soft. Nothing can recover detail a photo never captured, which is why enlarging is off by default.',
      },
    ],
  },

  img_crop: {
    slug: 'crop-image',
    h1: 'Crop an image',
    metaDesc:
      'Crop an image in your browser to exact pixel values or a preset aspect ratio. Nothing is uploaded.',
    intro:
      'Crop by entering the exact pixel box you want, or pick an aspect-ratio preset and let the height follow from the width. Because the values are typed rather than dragged, the same crop can be applied again later and to several images at once.',
    tip: 'Leave width or height at 0 to crop all the way to the right or bottom edge. Choosing a ratio preset overrides the height, so you only need to set the width.',
    faq: [
      {
        q: 'Is the crop lossless?',
        a: 'The pixels you keep are untouched, but saving as JPEG re-encodes them. Choose PNG or keep the original format if you need the kept region to be bit-for-bit identical.',
      },
      {
        q: 'Is there a drag-to-crop preview?',
        a: 'Not yet — cropping is done by entering pixel values and an optional ratio preset. A visual selection is a sensible addition and is not available today.',
      },
    ],
  },

  img_rotate: {
    slug: 'rotate-image',
    h1: 'Rotate or flip an image',
    metaDesc:
      'Rotate images by 90 degrees or any precise angle and flip them horizontally or vertically, in your browser. Nothing is uploaded.',
    intro:
      'Turn images the right way up. Use 90 degree steps for sideways photos, or a precise angle to straighten a crooked scan, choosing what fills the corners that rotation leaves empty.',
    tip: 'If a photo looks correct on your phone but sideways everywhere else, the EXIF orientation flag is the culprit. PagiTools applies that flag to the pixels for real, so the result is correct even in software that ignores it.',
    faq: [
      {
        q: 'Why do some photos appear rotated only in some apps?',
        a: 'Cameras often store the image sideways plus an EXIF orientation flag telling viewers to turn it. Apps that ignore the flag show it sideways. PagiTools reads the flag and applies it to the actual pixels.',
      },
      {
        q: 'Why are there white corners after rotating?',
        a: 'Rotating by anything other than a multiple of 90 degrees leaves triangular gaps at the corners, because the original image is no longer square to the frame. The corner fill setting controls their colour.',
      },
    ],
  },

  img_exif: {
    slug: 'remove-exif-data',
    h1: 'View and remove image metadata',
    metaDesc:
      'See the hidden EXIF metadata in your photos, including GPS coordinates, camera and timestamps, then strip it. Runs in your browser; nothing is uploaded.',
    intro:
      'Photos carry more than the picture. EXIF metadata can record the exact coordinates where a shot was taken, the camera serial number and the timestamp. PagiTools lists everything it finds, flags GPS coordinates prominently, and removes the lot on request.',
    tip: 'Check a photo before posting it publicly rather than after. Social networks usually strip metadata on upload, but files sent over email, chat or a cloud link normally keep it intact.',
    faq: [
      {
        q: 'What can EXIF data reveal?',
        a: 'Commonly the GPS coordinates of where a photo was taken, the date and time, the camera or phone model and serial number, and the software used to edit it. For a photo taken at home, that is your home address — so the report links the coordinates to a map to make the point concrete.',
      },
      {
        q: 'Does stripping metadata reduce quality?',
        a: 'For JPEG, no. PagiTools removes the metadata segments and leaves the compressed image data completely untouched, so the result is pixel-identical. Other formats have to be re-encoded, which does cost a little quality; PagiTools says so when that happens.',
      },
      {
        q: 'Is the metadata sent anywhere to be read?',
        a: 'No. The file is parsed in your browser, which is rather the point: uploading a photo to a website to find out whether it leaks your location would defeat the exercise.',
      },
      {
        q: 'Does it cover PNG and WebP metadata?',
        a: 'The report covers EXIF, which is where camera and GPS data live. PNG and WebP can carry metadata in other containers that the report does not currently list, though stripping still removes it by re-encoding.',
      },
    ],
  },

  img_heic: {
    slug: 'heic-to-jpg',
    h1: 'Convert HEIC to JPEG',
    metaDesc:
      'Convert iPhone HEIC and HEIF photos to JPEG, PNG or WebP in your browser, in batches. Nothing is uploaded.',
    intro:
      'iPhones save photos as HEIC, which Windows and many websites still refuse to open. Convert them here, as many at a time as you like, without sending family photos to a stranger’s server.',
    tip: 'Convert a copy rather than your only version. HEIC is genuinely more efficient than JPEG, so converting a whole library will roughly double the space it takes.',
    faq: [
      {
        q: 'Why will Windows not open HEIC files?',
        a: 'HEIC uses the HEVC codec, which needs a separately licensed extension on Windows. Converting to JPEG sidesteps that entirely.',
      },
      {
        q: 'Does this download anything?',
        a: 'Yes — browsers cannot decode HEIC on their own, so this one tool loads a decoder of roughly 1.5 MB the first time you use it, served from this site. Your photo is decoded on your device and is not sent anywhere.',
      },
      {
        q: 'Does converting lose quality?',
        a: 'Slightly, because HEIC and JPEG are both lossy, so you are re-encoding already-compressed data. At quality 90 or above the difference is very hard to see.',
      },
      {
        q: 'Does this work on live photos?',
        a: 'The still frame is converted. The short video paired with a live photo is a separate file and is not included.',
      },
    ],
  },
};

/* ---- join ------------------------------------------------------------- */

function build(raw: RawTool): Tool {
  const isImage = raw.id.startsWith('img_');
  const c = isImage ? imageCopy[raw.id] : copy[raw.id];

  return {
    id: raw.id,
    title: raw.title,
    group: raw.group,
    accept: raw.accept,
    desc: raw.desc ?? '',
    optCount: (raw.opts ?? []).length,
    multi: Boolean(raw.multi),
    slug: c?.slug ?? null,
    h1: c?.h1 ?? null,
    metaDesc: isImage
      ? ((c as ImageCopy | undefined)?.metaDesc ?? null)
      : ((c as (typeof copy)[string] | undefined)?.desc ?? null),
    intro: c?.intro ?? null,
    tip: isImage ? ((c as ImageCopy | undefined)?.tip ?? null) : (tips[raw.id] ?? null),
    faq: c?.faq ?? [],
    desktopOnly: DESKTOP_ONLY.includes(raw.id),
    family: isImage ? 'image' : 'pdf',
  };
}

export const allTools: Tool[] = Object.values(catalogue).map(build);

export const pdfTools: Tool[] = allTools.filter((t) => t.family === 'pdf');
export const imageTools: Tool[] = allTools.filter((t) => t.family === 'image');

export const byId = (id: string): Tool | undefined =>
  allTools.find((t) => t.id === id);

/** Tools that have a landing page. */
export const landingTools: Tool[] = allTools.filter((t) => t.slug !== null);

/* Group presentation. Accent colours carry over from v1 so the grouping
   stays familiar, with the two image-only groups added. */
export const groups: Record<string, { accent: string; blurb: string }> = {
  Organize: { accent: 'var(--blue)', blurb: 'Arrange, cut and combine pages.' },
  Optimize: { accent: 'var(--cyan)', blurb: 'Make files smaller or searchable.' },
  Convert: { accent: 'var(--pink)', blurb: 'Move between PDF, images, Office and text.' },
  Edit: { accent: '#e08a00', blurb: 'Mark up pages and fix metadata.' },
  Security: { accent: 'var(--violet)', blurb: 'Lock, unlock and permanently redact.' },
  Advanced: { accent: 'var(--ok)', blurb: 'Compare documents.' },
  Transform: { accent: 'var(--blue)', blurb: 'Resize, crop, rotate and flip.' },
  Privacy: { accent: 'var(--violet)', blurb: 'See and strip hidden metadata.' },
};

export const pdfGroupOrder = [
  'Organize',
  'Optimize',
  'Convert',
  'Edit',
  'Security',
  'Advanced',
];
export const imageGroupOrder = ['Optimize', 'Transform', 'Convert', 'Privacy'];

export const seoContent = seo;

/* Curated neighbours for landing pages. Each list is 3–4 tools a visitor
   is likely to need next, rather than every other tool in the same family. */
const RELATED_IDS: Record<string, string[]> = {
  merge: ['split', 'organize', 'compress', 'images_to_pdf'],
  split: ['merge', 'organize', 'compress', 'remove_blank'],
  organize: ['merge', 'split', 'rotate', 'remove_blank'],
  rotate: ['organize', 'crop', 'compress', 'ocr'],
  crop: ['rotate', 'organize', 'compress', 'pdf_to_images'],
  compress: ['split', 'pdf_to_images', 'ocr', 'repair'],
  ocr: ['pdf_to_text', 'redact', 'compress', 'rotate'],
  pdf_to_images: ['images_to_pdf', 'extract_images', 'compress', 'pdf_to_text'],
  images_to_pdf: ['pdf_to_images', 'extract_images', 'merge', 'compress'],
  pdf_to_text: ['ocr', 'pdf_to_images', 'compare', 'extract_images'],
  watermark: ['page_numbers', 'protect', 'metadata', 'redact'],
  page_numbers: ['watermark', 'booklet', 'organize', 'metadata'],
  metadata: ['protect', 'redact', 'watermark', 'unlock'],
  protect: ['unlock', 'redact', 'metadata', 'watermark'],
  unlock: ['protect', 'repair', 'metadata', 'organize'],
  redact: ['ocr', 'metadata', 'protect', 'compare'],
  repair: ['compress', 'unlock', 'organize', 'ocr'],
  extract_images: ['pdf_to_images', 'images_to_pdf', 'compress', 'pdf_to_text'],
  remove_blank: ['organize', 'compress', 'split', 'ocr'],
  booklet: ['organize', 'page_numbers', 'merge', 'rotate'],
  compare: ['pdf_to_text', 'merge', 'redact', 'metadata'],
  img_compress: ['img_convert', 'img_resize', 'img_heic', 'img_exif'],
  img_convert: ['img_compress', 'img_heic', 'img_resize', 'img_crop'],
  img_resize: ['img_compress', 'img_crop', 'img_convert', 'img_rotate'],
  img_crop: ['img_resize', 'img_rotate', 'img_convert', 'img_compress'],
  img_rotate: ['img_crop', 'img_resize', 'img_exif', 'img_convert'],
  img_exif: ['img_compress', 'img_heic', 'img_convert', 'img_rotate'],
  img_heic: ['img_convert', 'img_compress', 'img_exif', 'img_resize'],
  pdf_to_word: ['office_to_pdf', 'pdf_to_text', 'ocr', 'compress'],
  office_to_pdf: ['pdf_to_word', 'pdf_to_images', 'compress', 'merge'],
};

export function relatedToolsFor(id: string): Tool[] {
  const current = byId(id);
  if (!current) return [];

  const picked: Tool[] = [];
  const seen = new Set<string>([id]);

  for (const relatedId of RELATED_IDS[id] ?? []) {
    const tool = byId(relatedId);
    if (tool?.slug && !seen.has(tool.id)) {
      picked.push(tool);
      seen.add(tool.id);
    }
  }

  if (picked.length < 3) {
    for (const tool of landingTools) {
      if (tool.family !== current.family || seen.has(tool.id) || !tool.slug) continue;
      picked.push(tool);
      seen.add(tool.id);
      if (picked.length >= 4) break;
    }
  }

  return picked.slice(0, 4);
}
