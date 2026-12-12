/* Verify scroll-driven reveals actually reveal.

   A fullPage screenshot cannot answer this: it captures elements that have
   never entered their animation range, so anything using
   `animation-timeline: view()` photographs at its 0% keyframe. This script
   scrolls the way a person does, waits, then reports the computed opacity
   of every revealed element plus a screenshot per section.

   Usage: node scripts/shot-scroll.mjs <dist> <outDir> <page.html>
*/
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';

const DIST = resolve(process.argv[2] ?? 'dist');
const OUT = resolve(process.argv[3] ?? 'shots');
const PAGE = process.argv[4] ?? 'index.html';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
};

const server = createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = join(DIST, p);
  if (!file.startsWith(DIST) || !existsSync(file)) return res.writeHead(404).end();
  res
    .writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    .end(await readFile(file));
});

await new Promise((r) => server.listen(4322, r));
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
});
const page = await ctx.newPage();
await page.goto(`http://127.0.0.1:4322/${PAGE}`, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);

const supports = await page.evaluate(() =>
  CSS.supports('animation-timeline', 'view()')
);
console.log('animation-timeline: view() supported here:', supports);

const sections = await page.evaluate(() =>
  [...document.querySelectorAll('main > section')].map((s, i) => ({
    i,
    cls: s.className,
    top: s.getBoundingClientRect().top + scrollY,
  }))
);

const report = [];

for (const s of sections) {
  // Scroll the section to the top of the viewport, the way a reader would
  // arrive at it, then give the animation time to land.
  await page.evaluate((y) => scrollTo({ top: y, behavior: 'instant' }), s.top);
  await page.waitForTimeout(900);

  const hidden = await page.evaluate(() => {
    const out = [];
    const sel = '.reveal, .reveal-fade, .stagger > *, .enter, .enter-width';
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      // Only judge elements currently on screen.
      if (r.bottom < 0 || r.top > innerHeight) continue;
      const o = parseFloat(getComputedStyle(el).opacity);
      if (o < 0.9) {
        out.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className).slice(0, 60),
          opacity: +o.toFixed(2),
          text: (el.textContent ?? '').trim().slice(0, 40),
        });
      }
    }
    return out;
  });

  const name = `scroll-${String(s.i).padStart(2, '0')}`;
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  report.push({ section: s.i, cls: s.cls.slice(0, 40), stillHidden: hidden });
}

await browser.close();
server.close();

let bad = 0;
for (const r of report) {
  if (r.stillHidden.length) {
    bad += r.stillHidden.length;
    console.log(`\nSection ${r.section} (${r.cls}) — ${r.stillHidden.length} element(s) still transparent after scrolling to it:`);
    for (const h of r.stillHidden.slice(0, 6))
      console.log(`   opacity ${h.opacity}  ${h.tag}.${h.cls}  "${h.text}"`);
  }
}
console.log(
  bad === 0
    ? '\nOK: every revealed element reached full opacity once scrolled into view.'
    : `\n${bad} element(s) stayed transparent. Investigate before shipping.`
);
