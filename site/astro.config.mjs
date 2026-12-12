// @ts-check
import { defineConfig } from 'astro/config';

/* No @astrojs/sitemap: it publishes sitemap-index.xml, but v1 published
   /sitemap.xml and that URL is already submitted to Search Console and Bing.
   src/pages/sitemap.xml.ts generates it at the original address instead. */

/* Bindery v2.
   Output must keep the v1 URL shape: /merge-pdf.html, /tool.html, /guides.html ...
   Those URLs are indexed and listed in the old sitemap, so `format: 'file'` is
   load-bearing - switching to directory URLs would 404 every indexed page. */
export default defineConfig({
  site: 'https://bindery.work.gd',
  trailingSlash: 'never',
  build: {
    format: 'file',
    // Short asset dir keeps the hashed-filename paths small in the HTML.
    assets: '_a',
    inlineStylesheets: 'auto',
  },
  // Hover/viewport prefetch: the tool pages are tiny, so this makes
  // navigation feel instant without shipping a framework.
  prefetch: { prefetchAll: true, defaultStrategy: 'viewport' },
  vite: {
    build: {
      // The engine in public/assets is already compressed; don't let Vite
      // inline anything large into the HTML.
      assetsInlineLimit: 2048,
    },
  },
});
