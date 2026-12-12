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
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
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

const problems = [];
const exists = new Map();
const titles = new Map();

/* The workspace deliberately probes /api/health to discover whether the
   desktop server is running. On static hosting that 404 is the expected
   answer and is how browser mode is selected - not a fault. */
const EXPECTED_404 = /\/api\/health$/;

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
    if (r.status() >= 400 && !EXPECTED_404.test(r.url())) {
      errs.push(`HTTP ${r.status()} ${r.url()}`);
    }
  });
  p.on('requestfailed', (r) => {
    if (r.resourceType() === 'document') return; // prefetch aborts
    if (EXPECTED_404.test(r.url())) return;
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
      ogImage: pick('meta[property="og:image"]'),
      robots: pick('meta[name="robots"]'),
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
  else if (!meta.canonical.startsWith('https://bindery.work.gd/'))
    errs.push(`canonical is not the live domain: ${meta.canonical}`);
  if (!meta.ogTitle) errs.push('no og:title');
  if (!meta.ogImage) errs.push('no og:image');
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

  if (errs.length) problems.push([page, [...new Set(errs)]]);
  await p.close();
}

/* ---- sitemap sanity ---- */
const sitemapErrs = [];
const sitemap = await readFile(join(DIST, 'sitemap.xml'), 'utf8');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
for (const loc of locs) {
  const path = loc.replace('https://bindery.work.gd', '') || '/';
  const key = path === '/' ? '/index.html' : path;
  if (!existsSync(join(DIST, key))) sitemapErrs.push(`sitemap lists a missing page: ${loc}`);
}
// Every indexable page should be in the sitemap.
for (const page of pages) {
  if (page === '404.html' || page === 'tool.html') continue;
  const expect = page === 'index.html' ? 'https://bindery.work.gd/' : `https://bindery.work.gd/${page}`;
  if (!locs.includes(expect)) sitemapErrs.push(`page missing from sitemap: ${page}`);
}
if (sitemapErrs.length) problems.push(['sitemap.xml', sitemapErrs]);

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
