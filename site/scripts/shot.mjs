/* Screenshot the built site with a real browser.
   Serves dist/ over HTTP (not file://) so absolute /assets paths, the
   service worker and the fonts all resolve exactly as they will in
   production.

   Usage: node scripts/shot.mjs <outDir> [page.html ...]
*/
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';

const DIST = resolve(process.argv[2] ?? 'dist');
const OUT = resolve(process.argv[3] ?? 'shots');
const pages = process.argv.slice(4);
const targets = pages.length ? pages : ['index.html'];

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = join(DIST, p);
    if (!file.startsWith(DIST) || !existsSync(file)) {
      res.writeHead(404).end('not found');
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    }).end(body);
  } catch (err) {
    res.writeHead(500).end(String(err));
  }
});

await new Promise((r) => server.listen(4321, r));
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch();
const problems = [];

for (const target of targets) {
  for (const [label, width, height] of [
    ['desktop', 1440, 900],
    ['mobile', 390, 844],
  ]) {
    const ctx = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 2,
      reducedMotion: 'no-preference',
    });
    const page = await ctx.newPage();

    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(`[${target} ${label}] ${m.text()}`);
    });
    page.on('pageerror', (e) => problems.push(`[${target} ${label}] ${e.message}`));
    page.on('requestfailed', (r) =>
      problems.push(`[${target} ${label}] FAILED ${r.url()} ${r.failure()?.errorText}`)
    );

    await page.goto(`http://127.0.0.1:4321/${target}`, {
      waitUntil: 'networkidle',
    });
    // Let entrance animations and webfonts settle.
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1400);

    const name = target.replace(/\.html$/, '') || 'index';
    await page.screenshot({ path: join(OUT, `${name}-${label}.png`) });
    await page.screenshot({
      path: join(OUT, `${name}-${label}-full.png`),
      fullPage: true,
    });

    await ctx.close();
  }
}

await browser.close();
server.close();

if (problems.length) {
  console.log('PROBLEMS:');
  for (const p of [...new Set(problems)]) console.log('  ' + p);
} else {
  console.log('No console errors or failed requests.');
}
console.log(`Shots written to ${OUT}`);
