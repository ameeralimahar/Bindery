/* Load every built page in a real browser and assert it is sound:
   no console errors, no failed requests, no broken internal links, and the
   SEO essentials present and well-formed.

   This replaces tools/check_seo.py, which audited the v1 generator's output
   by parsing HTML with regexes. Checking the real rendered DOM is both
   stricter and harder to fool.

   Usage: node scripts/check-all.mjs
   Exits non-zero if anything fails, so CI catches it.
*/
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import * as mupdf from '../public/assets/vendor/mupdf/mupdf.js';

const DIST = resolve('dist');

/* The live conversion API only allows the production site origins. Local
   Playwright runs on http://127.0.0.1:4399, so a real health probe is a
   CORS error. Stub the API so this audit stays deterministic and does not
   depend on the Oracle VM. Production CORS stays strict. */
const API_ORIGIN = 'https://api.pagitools.com';
const API_CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': '*',
};

const isConversionApi = (url) => {
  try {
    return new URL(url).hostname === 'api.pagitools.com';
  } catch {
    return false;
  }
};

async function stubConversionApi(target) {
  await target.route(`${API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: API_CORS });
    }
    const path = new URL(req.url()).pathname;
    const json = (body) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: API_CORS,
        body: JSON.stringify(body),
      });
    if (path === '/api/health') return json({ ok: true });
    if (path === '/api/capabilities')
      return json({ ocr: true, office: true, word: true });
    return json({ ok: true });
  });
}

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
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.webmanifest': 'application/manifest+json',
};

const server = createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = join(DIST, p);
  if (!f.startsWith(DIST) || !existsSync(f)) return res.writeHead(404).end('nf');
  res
    .writeHead(200, { 'content-type': TYPES[extname(f)] ?? 'application/octet-stream' })
    .end(await readFile(f));
});

await new Promise((r) => server.listen(4399, r));

/* Search-engine ownership tokens (google<hash>.html, BingSiteAuth) must stay
   exactly as the provider issued them - no title, no metadata - or
   verification fails. They are pages only in the sense of being files. */
const isVerificationStub = (f) => /^(google[0-9a-f]+|BingSiteAuth)\.html$/i.test(f);

const pages = (await readdir(DIST))
  .filter((f) => f.endsWith('.html') && !isVerificationStub(f))
  .sort();
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await stubConversionApi(ctx);

const problems = [];
const exists = new Map();
const titles = new Map();

for (const page of pages) {
  const p = await ctx.newPage();
  const errs = [];

  p.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource/.test(t)) return; // covered by requestfailed/response
    errs.push('console: ' + t);
  });
  p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  p.on('response', (r) => {
    if (r.status() >= 400 && !isConversionApi(r.url())) {
      errs.push(`HTTP ${r.status()} ${r.url()}`);
    }
  });
  p.on('requestfailed', (r) => {
    if (r.resourceType() === 'document') return; // prefetch aborts
    if (isConversionApi(r.url())) return;
    errs.push(`request failed: ${r.url()}`);
  });

  await p.goto(`http://127.0.0.1:4399/${page}`, { waitUntil: 'load' });
  await p.waitForTimeout(200);

  /* ---- SEO and document structure ---- */
  const meta = await p.evaluate(() => {
    const pick = (sel, attr = 'content') =>
      document.querySelector(sel)?.getAttribute(attr) ?? null;
    return {
      title: document.title,
      description: pick('meta[name="description"]'),
      canonical: pick('link[rel="canonical"]', 'href'),
      ogTitle: pick('meta[property="og:title"]'),
      ogSite: pick('meta[property="og:site_name"]'),
      ogUrl: pick('meta[property="og:url"]'),
      ogImage: pick('meta[property="og:image"]'),
      ogImageSecure: pick('meta[property="og:image:secure_url"]'),
      ogImageType: pick('meta[property="og:image:type"]'),
      ogImageWidth: pick('meta[property="og:image:width"]'),
      ogImageHeight: pick('meta[property="og:image:height"]'),
      ogImageAlt: pick('meta[property="og:image:alt"]'),
      twitterImage: pick('meta[name="twitter:image"]'),
      twitterImageAlt: pick('meta[name="twitter:image:alt"]'),
      robots: pick('meta[name="robots"]'),
      brand: document.querySelector('.masthead .word')?.textContent?.trim() ?? '',
      h1s: [...document.querySelectorAll('h1')].map((h) => h.textContent.trim()),
      jsonld: [...document.querySelectorAll('script[type="application/ld+json"]')].map(
        (s) => s.textContent
      ),
      lang: document.documentElement.lang,
      links: [...document.querySelectorAll('a[href]')]
        .map((a) => a.getAttribute('href'))
        .filter((h) => h && !/^(https?:|#|mailto:|tel:)/.test(h)),
    };
  });

  if (!meta.title || meta.title.length < 10) errs.push(`title too short: "${meta.title}"`);
  if (meta.title.length > 70) errs.push(`title over 70 chars (${meta.title.length})`);
  if (!meta.description) errs.push('no meta description');
  else if (meta.description.length < 50) errs.push(`description too short (${meta.description.length})`);
  else if (meta.description.length > 300) errs.push(`description over 300 chars (${meta.description.length})`);
  if (!meta.canonical) errs.push('no canonical link');
  else if (!meta.canonical.startsWith('https://pagitools.com/'))
    errs.push(`canonical is not the live domain: ${meta.canonical}`);
  if (page === 'index.html' && meta.canonical !== 'https://pagitools.com/')
    errs.push(`homepage canonical must be https://pagitools.com/, got ${meta.canonical}`);
  if (page === 'index.html' && meta.ogUrl !== 'https://pagitools.com/')
    errs.push(`homepage og:url must be https://pagitools.com/, got ${meta.ogUrl}`);
  if (meta.ogSite !== 'PagiTools')
    errs.push(`og:site_name must be PagiTools, got ${meta.ogSite}`);
  if (meta.brand !== 'PagiTools')
    errs.push(`masthead brand must be PagiTools, got ${meta.brand}`);
  if (/\bBindery\b/.test(meta.title) || /\bBindery\b/.test(meta.description ?? ''))
    errs.push('page still uses the Bindery brand in title or description');
  if (!meta.ogTitle) errs.push('no og:title');
  if (!meta.ogImage) errs.push('no og:image');
  else if (meta.ogImage !== 'https://pagitools.com/assets/og-image.png')
    errs.push(`og:image must be https://pagitools.com/assets/og-image.png, got ${meta.ogImage}`);
  if (meta.ogImageSecure !== 'https://pagitools.com/assets/og-image.png')
    errs.push(`og:image:secure_url is ${meta.ogImageSecure}`);
  if (meta.ogImageType !== 'image/png')
    errs.push(`og:image:type is ${meta.ogImageType}`);
  if (meta.ogImageWidth !== '1200' || meta.ogImageHeight !== '630')
    errs.push(`og:image size is ${meta.ogImageWidth}x${meta.ogImageHeight}`);
  if (meta.ogImageAlt !== 'PagiTools — Free PDF and image tools that run in your browser')
    errs.push(`og:image:alt is ${meta.ogImageAlt}`);
  if (meta.twitterImage !== 'https://pagitools.com/assets/og-image.png')
    errs.push(`twitter:image must be https://pagitools.com/assets/og-image.png, got ${meta.twitterImage}`);
  if (meta.twitterImageAlt !== 'PagiTools — Free PDF and image tools that run in your browser')
    errs.push(`twitter:image:alt is ${meta.twitterImageAlt}`);
  if (meta.ogUrl && !meta.ogUrl.startsWith('https://pagitools.com/'))
    errs.push(`og:url is not the live domain: ${meta.ogUrl}`);
  if (meta.lang !== 'en') errs.push(`html lang is "${meta.lang}"`);
  if (meta.h1s.length !== 1) errs.push(`${meta.h1s.length} h1 elements (want exactly 1)`);

  for (const raw of meta.jsonld) {
    try {
      JSON.parse(raw);
    } catch (e) {
      errs.push('invalid JSON-LD: ' + e.message);
    }
  }
  if (!meta.jsonld.length) errs.push('no JSON-LD');

  // Duplicate titles hurt search results and usually mean a templating slip.
  const noindex = /noindex/.test(meta.robots ?? '');
  if (!noindex) {
    if (titles.has(meta.title)) {
      errs.push(`duplicate title, also used by ${titles.get(meta.title)}`);
    } else {
      titles.set(meta.title, page);
    }
  }

  /* ---- internal links resolve ---- */
  for (const l of new Set(meta.links)) {
    const path = l.split('#')[0].split('?')[0] || '/index.html';
    const key = path === '/' ? '/index.html' : path;
    if (!exists.has(key)) exists.set(key, existsSync(join(DIST, key)));
    if (!exists.get(key)) errs.push(`broken link -> ${l}`);
  }

  const footerGithub = await p.$$eval('footer a[href]', (as) =>
    as.map((a) => a.getAttribute('href') || '').filter((h) => /github\.com/i.test(h))
  );
  if (footerGithub.length)
    errs.push(`footer still links to GitHub: ${footerGithub.join(', ')}`);

  if (page === 'tool.html' && !/noindex/.test(meta.robots ?? ''))
    errs.push('workspace must stay noindex');

  if (page !== 'index.html' && page !== 'tool.html' && page !== '404.html') {
    const related = await p.evaluate(() => {
      const section = document.querySelector('[data-related]');
      if (!section) return null;
      const hrefs = [...section.querySelectorAll('a.chip-link')]
        .map((a) => a.getAttribute('href') || '')
        .filter((h) => h.endsWith('.html') && !h.endsWith('/tools.html') && h !== '/tools.html');
      return {
        kind: section.getAttribute('data-related'),
        hrefs,
        primary: section.querySelector('[data-primary="true"]')?.getAttribute('href') ?? null,
        guides: [...document.querySelectorAll('.related a.chip-link')]
          .map((a) => a.getAttribute('href') || '')
          .filter((h) => /how-to-/.test(h)),
      };
    });
    if (related?.kind === 'tool') {
      if (related.hrefs.length < 3 || related.hrefs.length > 4)
        errs.push(`tool page should link to 3–4 related tools, got ${related.hrefs.length}`);
      const guidesFor = {
        'merge-pdf.html': 'how-to-merge-pdfs-without-uploading-them.html',
        'redact-pdf.html': 'how-to-redact-a-pdf-properly.html',
        'ocr-pdf.html': 'how-to-redact-a-pdf-properly.html',
        'compress-pdf.html': 'how-to-compress-a-pdf-for-email.html',
        'split-pdf.html': 'how-to-compress-a-pdf-for-email.html',
        'make-pdf-booklet.html': 'how-to-print-a-pdf-as-a-booklet.html',
        'organize-pdf-pages.html': 'how-to-print-a-pdf-as-a-booklet.html',
        'compress-image.html': 'how-to-compress-a-pdf-toward-200kb.html',
        'heic-to-jpg.html': 'how-to-convert-heic-to-jpg.html',
        'remove-exif-data.html': 'how-to-remove-photo-location-data.html',
        'protect-pdf.html': 'how-to-password-protect-a-pdf.html',
        'resize-image.html': 'how-to-resize-images-for-forms.html',
        'pdf-to-word.html': 'how-to-convert-pdf-to-word.html',
        'remove-blank-pages-from-pdf.html': 'how-to-remove-blank-pages-from-a-pdf.html',
      };
      const expectGuide = guidesFor[page];
      if (expectGuide && !related.guides.some((h) => h.endsWith(expectGuide)))
        errs.push(`tool page is missing its matching guide ${expectGuide}`);
    }
    if (related?.kind === 'article') {
      if (!related.primary)
        errs.push('guide page is missing a primary tool link');
      if (related.hrefs.length < 2)
        errs.push('guide page should link to its primary tool and related tools');
    }
  }

  if (errs.length) problems.push([page, [...new Set(errs)]]);
  await p.close();
}

/* ---- sitemap sanity ---- */
const sitemapErrs = [];
const sitemap = await readFile(join(DIST, 'sitemap.xml'), 'utf8');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
for (const loc of locs) {
  const path = loc.replace('https://pagitools.com', '') || '/';
  const key = path === '/' ? '/index.html' : path;
  if (!existsSync(join(DIST, key))) sitemapErrs.push(`sitemap lists a missing page: ${loc}`);
}
// Every indexable page should be in the sitemap.
for (const page of pages) {
  if (page === '404.html' || page === 'tool.html') continue;
  const html = await readFile(join(DIST, page), 'utf8');
  if (/content="noindex/.test(html)) {
    const expect = page === 'index.html' ? 'https://pagitools.com/' : `https://pagitools.com/${page}`;
    if (locs.includes(expect)) sitemapErrs.push(`sitemap lists noindex ${page}`);
    continue;
  }
  const expect = page === 'index.html' ? 'https://pagitools.com/' : `https://pagitools.com/${page}`;
  if (!locs.includes(expect)) sitemapErrs.push(`page missing from sitemap: ${page}`);
}
if (locs.some((loc) => loc.endsWith('/tool.html')))
  sitemapErrs.push('sitemap lists noindex /tool.html');
const lastmods = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((m) => m[1]);
if (lastmods.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d)))
  sitemapErrs.push('sitemap lastmod is not an ISO date');
if (lastmods.length && lastmods.length !== locs.length)
  sitemapErrs.push('sitemap lastmod is present on some URLs but not others');
const robotsTxt = await readFile(join(DIST, 'robots.txt'), 'utf8');
if (!robotsTxt.includes('Sitemap: https://pagitools.com/sitemap.xml'))
  sitemapErrs.push('robots.txt sitemap URL is not https://pagitools.com/sitemap.xml');
const edition = JSON.parse(await readFile(join(DIST, 'edition.json'), 'utf8'));
if (edition.apiBase !== 'https://api.pagitools.com')
  sitemapErrs.push(`edition.json apiBase is ${edition.apiBase}`);
if (sitemapErrs.length) problems.push(['sitemap.xml', sitemapErrs]);

/* ---- internal linking: every indexable page within 3 clicks of home ---- */
const graphErrs = [];
const htmlFiles = pages.filter((f) => f !== '404.html');
const outbound = new Map();
for (const page of htmlFiles) {
  const html = await readFile(join(DIST, page), 'utf8');
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  const next = new Set();
  for (const href of hrefs) {
    if (/^(https?:|#|mailto:|tel:)/.test(href)) continue;
    const path = href.split('#')[0].split('?')[0];
    const key = !path || path === '/' ? 'index.html' : path.replace(/^\//, '');
    if (key.endsWith('.html')) next.add(key);
  }
  outbound.set(page, next);
}
const depth = new Map([['index.html', 0]]);
const queue = ['index.html'];
while (queue.length) {
  const cur = queue.shift();
  for (const nxt of outbound.get(cur) ?? []) {
    if (depth.has(nxt) || !outbound.has(nxt)) continue;
    depth.set(nxt, depth.get(cur) + 1);
    queue.push(nxt);
  }
}
for (const page of htmlFiles) {
  if (page === 'tool.html') continue;
  const html = await readFile(join(DIST, page), 'utf8');
  if (/content="noindex/.test(html)) continue;
  if (!depth.has(page)) graphErrs.push(`orphan page: ${page}`);
  else if (depth.get(page) > 3)
    graphErrs.push(`${page} is ${depth.get(page)} clicks from the homepage`);
}
const toolsHtml = await readFile(join(DIST, 'tools.html'), 'utf8');
const imageHtml = await readFile(join(DIST, 'image-tools.html'), 'utf8');
const guidesHtml = await readFile(join(DIST, 'guides.html'), 'utf8');
for (const loc of locs) {
  const file = loc.replace('https://pagitools.com/', '') || 'index.html';
  if (file === 'index.html' || !file.endsWith('.html')) continue;
  if (file.startsWith('how-to-')) {
    if (!guidesHtml.includes(`/${file}`) && !guidesHtml.includes(file))
      graphErrs.push(`guides index is missing ${file}`);
  } else if (
    ![
      'tools.html',
      'image-tools.html',
      'guides.html',
      'guide.html',
      'about.html',
      'privacy.html',
      'contact.html',
      'terms.html',
    ].includes(file)
  ) {
    const listed =
      toolsHtml.includes(`/${file}`) ||
      toolsHtml.includes(file) ||
      imageHtml.includes(`/${file}`) ||
      imageHtml.includes(file);
    if (!listed) graphErrs.push(`tool landing page is not listed on an index: ${file}`);
  }
}
if (graphErrs.length) problems.push(['linking', graphErrs]);

/* ---- UX, mobile, CLS and end-to-end flows ---- */
const uxErrs = [];
function makePdf() {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font('Helvetica'), 'Latin');
  const res = doc.newDictionary();
  const fonts = doc.newDictionary();
  fonts.put('F1', font);
  res.put('Font', fonts);
  doc.insertPage(
    -1,
    doc.addPage([0, 0, 300, 300], 0, res, 'BT /F1 18 Tf 40 160 Td (PagiTools) Tj ET')
  );
  return Buffer.from(doc.saveToBuffer('compress=yes').asUint8Array());
}
const pdfBytes = makePdf();

async function withPage(viewport, fn) {
  const c = await browser.newContext({ viewport });
  await stubConversionApi(c);
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text()))
      errs.push(m.text());
  });
  p.on('response', (r) => {
    if (r.status() >= 400 && !isConversionApi(r.url()))
      errs.push(`HTTP ${r.status()} ${r.url()}`);
  });
  p.on('requestfailed', (r) => {
    if (r.resourceType() === 'document') return;
    if (isConversionApi(r.url())) return;
    errs.push(`request failed: ${r.url()}`);
  });
  try {
    await fn(p, errs);
  } finally {
    await c.close();
  }
  return errs;
}

{
  const errs = await withPage({ width: 1440, height: 900 }, async (p) => {
    await p.addInitScript(() => {
      window.__cls = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (!e.hadRecentInput) window.__cls += e.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    });
    const wasm = [];
    p.on('request', (r) => {
      if (r.url().includes('mupdf-wasm')) wasm.push(r.url());
    });
    await p.goto('http://127.0.0.1:4399/index.html', { waitUntil: 'networkidle' });
    await p.waitForTimeout(1000);
    const cls = await p.evaluate(() => window.__cls || 0);
    if (cls > 0.1) uxErrs.push(`homepage CLS ${cls.toFixed(3)} is above 0.1`);
    if (wasm.length)
      uxErrs.push('homepage downloaded the MuPDF engine before a tool was used');
    const brand = await p.locator('.masthead .word').textContent();
    if (brand?.trim() !== 'PagiTools')
      uxErrs.push(`homepage wordmark is "${brand}"`);

    await p.setInputFiles('#file', {
      name: 'a.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBytes,
    });
    await p.waitForSelector('#picked-grid button');
    const style = await p.$eval('#picked-grid button', (el) => {
      const s = getComputedStyle(el);
      return {
        bg: s.backgroundColor,
        color: s.color,
        border: s.borderTopWidth,
        appearance: s.appearance,
      };
    });
    if (style.appearance !== 'none' && style.bg === 'rgb(239, 239, 239)')
      uxErrs.push('homepage suggestion buttons still look like browser defaults');
    if (style.bg === 'rgba(0, 0, 0, 0)' || style.bg === 'rgb(239, 239, 239)')
      uxErrs.push(`homepage suggestion button background is unstyled: ${style.bg}`);
    const name = await p.textContent('#picked-name');
    if (name !== 'a.pdf') uxErrs.push(`picked file name is "${name}"`);
  });
  uxErrs.push(...errs.map((e) => `homepage: ${e}`));
}

{
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );

  async function heroPickState(p) {
    return p.evaluate(() => {
      const vis = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return {
          top: r.top,
          bottom: r.bottom,
          height: r.height,
          opacity: Number(s.opacity),
        };
      };
      const intro = document.getElementById('hero-intro');
      const lead = document.getElementById('picked-lead');
      const firstTool = document.querySelector('#picked-grid button');
      const nav = document.querySelector('.masthead');
      const idle = document.getElementById('drop-idle');
      const title = document.querySelector('.hero-title');
      const vh = window.innerHeight;
      const inView = (box) =>
        !!box && box.top >= 0 && box.bottom <= vh + 1 && box.height > 8;
      return {
        picked: document.querySelector('.hero')?.classList.contains('is-picked') ?? false,
        intro: vis(intro),
        title: vis(title),
        lead: vis(lead),
        firstTool: vis(firstTool),
        nav: vis(nav),
        idleHidden: idle?.hidden ?? null,
        pickedHidden: document.getElementById('picked')?.hidden ?? null,
        scrollY: window.scrollY,
        vh,
        leadInView: inView(vis(lead)),
        firstToolInView: inView(vis(firstTool)),
        introCollapsed:
          !!intro &&
          intro.getBoundingClientRect().height < 4 &&
          Number(getComputedStyle(intro).opacity) < 0.05,
        introRestored:
          !!intro &&
          intro.getBoundingClientRect().height > 80 &&
          Number(getComputedStyle(intro).opacity) > 0.9 &&
          !!title &&
          title.getBoundingClientRect().height > 20,
      };
    });
  }

  for (const viewport of [
    { width: 1440, height: 900, label: 'desktop' },
    { width: 390, height: 844, label: 'mobile' },
  ]) {
    const errs = await withPage(viewport, async (p) => {
      await p.goto('http://127.0.0.1:4399/index.html', { waitUntil: 'networkidle' });
      await p.waitForSelector('#hero-intro');
      await p.evaluate(() => window.scrollTo(0, 180));
      await p.setInputFiles('#file', {
        name: 'a.pdf',
        mimeType: 'application/pdf',
        buffer: pdfBytes,
      });
      await p.waitForSelector('#picked-grid button');
      await p.waitForFunction(() => {
        const intro = document.getElementById('hero-intro');
        return !!intro && intro.getBoundingClientRect().height < 4 && Number(getComputedStyle(intro).opacity) < 0.05;
      }, { timeout: 4000 });
      const picked = await heroPickState(p);
      if (!picked.picked) uxErrs.push(`${viewport.label}: hero did not enter the picked state`);
      if (!picked.introCollapsed)
        uxErrs.push(
          `${viewport.label}: hero intro stayed visible after picking a file (height ${Math.round(picked.intro?.height ?? -1)}px)`
        );
      if (!picked.nav || picked.nav.height < 40 || picked.nav.top > 2)
        uxErrs.push(`${viewport.label}: top navbar is missing after picking a file`);
      if (picked.scrollY > 8)
        uxErrs.push(`${viewport.label}: page did not scroll to the top after picking a file`);
      if (!picked.leadInView)
        uxErrs.push(
          `${viewport.label}: "Choose what to do" is not in view after picking a file (top ${Math.round(picked.lead?.top ?? -1)}px)`
        );
      if (!picked.firstToolInView)
        uxErrs.push(
          `${viewport.label}: first tool option is not in view after picking a file (bottom ${Math.round(picked.firstTool?.bottom ?? -1)}px)`
        );

      await p.click('#picked-back');
      await p.waitForFunction(() => {
        const intro = document.getElementById('hero-intro');
        const title = document.querySelector('.hero-title');
        return !!intro && intro.getBoundingClientRect().height > 80 && Number(getComputedStyle(intro).opacity) > 0.9 && !!title && title.getBoundingClientRect().height > 20;
      }, { timeout: 4000 });
      const cleared = await heroPickState(p);
      if (cleared.picked) uxErrs.push(`${viewport.label}: hero stayed in the picked state after Clear`);
      if (!cleared.introRestored)
        uxErrs.push(`${viewport.label}: hero intro did not restore after Clear`);
      if (cleared.idleHidden) uxErrs.push(`${viewport.label}: drop zone did not return after Clear`);
      if (!cleared.pickedHidden) uxErrs.push(`${viewport.label}: picked card stayed visible after Clear`);

      await p.setInputFiles('#file', {
        name: 'pixel.png',
        mimeType: 'image/png',
        buffer: png,
      });
      await p.waitForSelector('#picked-grid button');
      await p.waitForFunction(() => {
        const intro = document.getElementById('hero-intro');
        return !!intro && intro.getBoundingClientRect().height < 4 && Number(getComputedStyle(intro).opacity) < 0.05;
      }, { timeout: 4000 });
      const imagePicked = await heroPickState(p);
      if (!imagePicked.introCollapsed)
        uxErrs.push(`${viewport.label}: hero intro stayed visible after picking an image`);
      if (!imagePicked.leadInView)
        uxErrs.push(`${viewport.label}: image tool options are not in view after picking a file`);
    });
    uxErrs.push(...errs.map((e) => `homepage hero ${viewport.label}: ${e}`));
  }
}

{
  const errs = await withPage({ width: 390, height: 844 }, async (p) => {
    await p.addInitScript(() => {
      window.__cls = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (!e.hadRecentInput) window.__cls += e.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await p.goto('http://127.0.0.1:4399/tool.html?id=merge', { waitUntil: 'networkidle' });
    await p.waitForSelector('#dz');
    await p.waitForTimeout(400);
    const box = await p.locator('#dz').boundingBox();
    if (!box) uxErrs.push('mobile workspace drop zone is missing');
    else if (box.y > 420)
      uxErrs.push(`mobile drop zone starts at ${Math.round(box.y)}px, expected near the top`);
    const toggle = await p.locator('#side-toggle').isVisible();
    if (!toggle) uxErrs.push('mobile Change tool control is missing');
    const cls = await p.evaluate(() => window.__cls || 0);
    if (cls > 0.1) uxErrs.push(`workspace CLS ${cls.toFixed(3)} is above 0.1`);

    const menu = p.locator('.menu-toggle');
    if (!(await menu.isVisible())) uxErrs.push('mobile menu toggle is missing');
    const logoFull = p.locator('.masthead .logo-full');
    if (!(await logoFull.isVisible()))
      uxErrs.push('mobile header does not show the full PAGITOOLS logo');
    const theme = p.locator('.masthead .theme-toggle');
    if (!(await theme.isVisible()))
      uxErrs.push('mobile header is missing the light/dark toggle');
    const themeBox = await theme.boundingBox();
    const menuBox = await menu.boundingBox();
    if (themeBox && menuBox && themeBox.x > menuBox.x)
      uxErrs.push('mobile theme toggle should sit beside the menu button');
    await menu.click();
    const guides = p.locator('#mobile-nav a[href="/guides.html"]');
    if (!(await guides.isVisible()))
      uxErrs.push('mobile menu does not expose Guides');
  });
  uxErrs.push(...errs.map((e) => `mobile: ${e}`));
}

{
  async function headerLayout(p) {
    return p.evaluate(() => {
      const box = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width, height: r.height };
      };
      return {
        vw: window.innerWidth,
        logo: box('.masthead .logo'),
        wordmark: box('.masthead .logo-full svg'),
        theme: box('.masthead .theme-toggle'),
        menu: box('.masthead .menu-toggle'),
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });
  }

  for (const viewport of [
    { width: 390, height: 844, label: '390' },
    { width: 320, height: 720, label: '320' },
  ]) {
    const errs = await withPage(viewport, async (p) => {
      for (const path of ['index.html', 'tool.html?id=merge']) {
        await p.goto(`http://127.0.0.1:4399/${path}`, { waitUntil: 'networkidle' });
        const layout = await headerLayout(p);
        const { logo, wordmark, theme, menu, vw } = layout;
        if (!logo || !wordmark || !theme || !menu) {
          uxErrs.push(`${viewport.label} ${path}: mobile header controls are missing`);
          continue;
        }
        if (wordmark.width < 80)
          uxErrs.push(`${viewport.label} ${path}: full PAGITOOLS wordmark is not visible`);
        if (logo.left > 40)
          uxErrs.push(`${viewport.label} ${path}: logo is not on the left`);
        if (theme.left < logo.right + 8)
          uxErrs.push(`${viewport.label} ${path}: theme toggle is not clear of the logo`);
        const gap = menu.left - theme.right;
        if (gap < 0 || gap > 24)
          uxErrs.push(
            `${viewport.label} ${path}: theme toggle is not beside the menu button (gap ${Math.round(gap)}px)`
          );
        if (theme.left < vw * 0.5)
          uxErrs.push(`${viewport.label} ${path}: theme toggle is not on the right side of the header`);
        if (vw - menu.right > 40)
          uxErrs.push(`${viewport.label} ${path}: menu button is not on the right edge`);
        if (theme.right > menu.left)
          uxErrs.push(`${viewport.label} ${path}: theme toggle overlaps the menu button`);
        if (layout.overflowX)
          uxErrs.push(`${viewport.label} ${path}: header layout causes horizontal overflow`);
      }
    });
    uxErrs.push(...errs.map((e) => `mobile header ${viewport.label}: ${e}`));
  }
}

{
  const errs = await withPage({ width: 1280, height: 900 }, async (p) => {
    await p.goto('http://127.0.0.1:4399/tool.html?id=merge', { waitUntil: 'networkidle' });
    await p.waitForSelector('#inp');
    if (!(await p.locator('#main .ws-head h1').count()))
      uxErrs.push('standalone workspace lost its tool heading');
    if (!(await p.locator('#main .ws-desc').count()))
      uxErrs.push('standalone workspace lost its tool description');
    await p.setInputFiles('#inp', [
      { name: 'one.pdf', mimeType: 'application/pdf', buffer: pdfBytes },
      { name: 'two.pdf', mimeType: 'application/pdf', buffer: pdfBytes },
    ]);
    await p.waitForSelector('#run:not([disabled])');
    await p.click('#run');
    await p.waitForSelector('.stamp', { timeout: 30000 });
    const follow = await p.$$eval('.again .chip', (bs) => bs.map((b) => b.dataset.t));
    const wordUnavailable = await p.evaluate(() => window.Engine?.unavailable?.('pdf_to_word'));
    if (wordUnavailable && follow.includes('pdf_to_word'))
      uxErrs.push('Continue with still offers desktop-only PDF to Word in browser mode');
  });
  uxErrs.push(...errs.map((e) => `merge e2e: ${e}`));
}

{
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const errs = await withPage({ width: 1280, height: 900 }, async (p) => {
    await p.goto('http://127.0.0.1:4399/tool.html?id=img_compress', {
      waitUntil: 'networkidle',
    });
    const wasm = [];
    p.on('request', (r) => {
      if (r.url().includes('mupdf-wasm')) wasm.push(r.url());
    });
    await p.waitForSelector('#inp');
    await p.setInputFiles('#inp', {
      name: 'pixel.png',
      mimeType: 'image/png',
      buffer: png,
    });
    await p.waitForSelector('#run:not([disabled])');
    await p.click('#run');
    await p.waitForSelector('.stamp', { timeout: 20000 });
    if (wasm.length)
      uxErrs.push('image compress downloaded the MuPDF engine');
  });
  uxErrs.push(...errs.map((e) => `image e2e: ${e}`));
}

{
  const landing = await withPage({ width: 1280, height: 900 }, async (p) => {
    const wasm = [];
    p.on('request', (r) => {
      if (r.url().includes('mupdf-wasm')) wasm.push(r.url());
    });
    await p.goto('http://127.0.0.1:4399/merge-pdf.html', { waitUntil: 'networkidle' });
    if (!(await p.locator('#tool-workspace').count()))
      uxErrs.push('merge landing page is missing the inline workspace');
    if (wasm.length)
      uxErrs.push('merge landing page downloaded the MuPDF engine before interaction');
    await p.click('#embed-dz');
    await p.waitForSelector('#dz', { timeout: 15000 });
    if (await p.locator('h1').count() !== 1)
      uxErrs.push('inline workspace added a second h1 on the merge landing page');
    if (await p.locator('#ws-main .ws-head').count())
      uxErrs.push('embedded merge workspace still repeats the tool heading');
    if (await p.locator('#ws-main .ws-desc').count())
      uxErrs.push('embedded merge workspace still repeats the tool description');
    await p.setInputFiles('#inp', [
      { name: 'one.pdf', mimeType: 'application/pdf', buffer: pdfBytes },
      { name: 'two.pdf', mimeType: 'application/pdf', buffer: pdfBytes },
    ]);
    await p.waitForSelector('#run:not([disabled])');
    await p.click('#run');
    await p.waitForSelector('.stamp', { timeout: 30000 });
  });
  uxErrs.push(...landing.map((e) => `landing: ${e}`));
}

{
  const conversion = await withPage({ width: 1280, height: 900 }, async (p) => {
    await p.goto('http://127.0.0.1:4399/pdf-to-word.html', { waitUntil: 'load' });
    const body = await p.textContent('body');
    if (!/deleted afterward/i.test(body || ''))
      uxErrs.push('PDF to Word page does not say the file is deleted afterward');
    if (!/25 MB/.test(body || ''))
      uxErrs.push('PDF to Word page does not mention the 25 MB size limit');
    if (!(await p.locator('#tool-workspace').count()))
      uxErrs.push('PDF to Word page is missing the inline workspace');
    if (await p.locator('.server-note').count())
      uxErrs.push('PDF to Word page still repeats the server conversion paragraph');
    await p.goto('http://127.0.0.1:4399/office-to-pdf.html', { waitUntil: 'load' });
    const office = await p.textContent('body');
    if (!/deleted afterward/i.test(office || ''))
      uxErrs.push('Office to PDF page does not say the file is deleted afterward');
    if (!/25 MB/.test(office || ''))
      uxErrs.push('Office to PDF page does not mention the 25 MB size limit');
    if (await p.locator('.server-note').count())
      uxErrs.push('Office to PDF page still repeats the server conversion paragraph');
  });
  uxErrs.push(...conversion.map((e) => `conversion landing: ${e}`));
}

{
  const extras = await withPage({ width: 1280, height: 900 }, async (p) => {
    await p.goto('http://127.0.0.1:4399/contact.html', { waitUntil: 'load' });
    const contact = await p.textContent('body');
    if (!/support@pagitools\.com/i.test(contact || ''))
      uxErrs.push('contact page does not use the support email');
    if (!/mailto:support@pagitools\.com/i.test(await p.content()))
      uxErrs.push('contact page is missing the support mailto link');
    await p.goto('http://127.0.0.1:4399/about.html', { waitUntil: 'load' });
    const about = await p.content();
    if (!/github\.com\/ameeralimahar\/Bindery/.test(about))
      uxErrs.push('about page is missing the source-code link');
    await p.goto('http://127.0.0.1:4399/terms.html', { waitUntil: 'load' });
    const terms = await p.textContent('body');
    const termsHtml = await p.content();
    if (!/AGPL-3.0/.test(terms || ''))
      uxErrs.push('terms page is missing the AGPL source notice');
    if (!/github\.com\/ameeralimahar\/Bindery/.test(termsHtml))
      uxErrs.push('terms page is missing the source-code link');
    await p.goto('http://127.0.0.1:4399/pricing.html', { waitUntil: 'load' });
    const pricingRobots = await p.$eval('meta[name="robots"]', (m) => m.getAttribute('content') || '').catch(() => '');
    if (!/noindex/.test(pricingRobots))
      uxErrs.push('pricing page must stay noindex while Plus is off');
    const home = await p.goto('http://127.0.0.1:4399/', { waitUntil: 'load' }).then(() => p.content());
    if (/href="\/pricing\.html"/.test(home))
      uxErrs.push('homepage links to pricing while Plus is off');
    const footer = await p.$$eval('footer a[href]', (as) => as.map((a) => a.getAttribute('href') || ''));
    if (!footer.includes('/contact.html') || !footer.includes('/terms.html'))
      uxErrs.push('footer is missing Contact or Terms');
    if (footer.some((h) => /github\.com/i.test(h)))
      uxErrs.push('footer still links to GitHub');
  });
  uxErrs.push(...extras.map((e) => `contact/terms: ${e}`));
}

if (uxErrs.length) problems.push(['ux', uxErrs]);

await browser.close();
server.close();

let count = 0;
for (const [page, errs] of problems) {
  count += errs.length;
  console.log(`\n${page}`);
  for (const e of errs.slice(0, 10)) console.log('   ' + e);
}

if (!count) {
  console.log(
    `All ${pages.length} pages pass: no console errors, no failed requests, ` +
      `no broken internal links, SEO metadata present, ${locs.length} sitemap URLs resolve.`
  );
}

console.log(count ? `\n${count} problem(s) found.` : '');
process.exit(count ? 1 : 0);
