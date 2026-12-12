import type { APIRoute } from 'astro';
import { landingTools, seoContent } from '../data/tools';

/* Hand-generated rather than using @astrojs/sitemap.

   The integration emits `sitemap-index.xml` plus `sitemap-0.xml`, but v1
   published `/sitemap.xml` and that is the URL already submitted to Google
   Search Console and Bing. Changing it would silently break both. Writing it
   here keeps the original address and gives direct control over priority and
   changefreq. */

interface Entry {
  loc: string;
  priority: number;
  changefreq: string;
}

export const GET: APIRoute = ({ site }) => {
  const base = (site?.href ?? 'https://bindery.work.gd/').replace(/\/$/, '');
  const lastmod = new Date().toISOString().slice(0, 10);

  const articles = Object.keys(
    seoContent.articles as Record<string, unknown>
  );

  const entries: Entry[] = [
    { loc: `${base}/`, priority: 1.0, changefreq: 'weekly' },
    { loc: `${base}/tools.html`, priority: 0.9, changefreq: 'weekly' },
    { loc: `${base}/image-tools.html`, priority: 0.9, changefreq: 'weekly' },
    { loc: `${base}/tool.html`, priority: 0.8, changefreq: 'weekly' },
    { loc: `${base}/guides.html`, priority: 0.7, changefreq: 'monthly' },
    { loc: `${base}/guide.html`, priority: 0.7, changefreq: 'monthly' },
    { loc: `${base}/about.html`, priority: 0.5, changefreq: 'yearly' },
    { loc: `${base}/privacy.html`, priority: 0.5, changefreq: 'yearly' },
    // Tool landing pages are the pages search traffic actually lands on.
    ...landingTools.map((t) => ({
      loc: `${base}/${t.slug}.html`,
      priority: 0.8,
      changefreq: 'monthly',
    })),
    ...articles.map((slug) => ({
      loc: `${base}/${slug}.html`,
      priority: 0.6,
      changefreq: 'monthly',
    })),
  ];

  const body =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    entries
      .map(
        (e) =>
          `  <url>\n` +
          `    <loc>${e.loc}</loc>\n` +
          `    <lastmod>${lastmod}</lastmod>\n` +
          `    <changefreq>${e.changefreq}</changefreq>\n` +
          `    <priority>${e.priority.toFixed(1)}</priority>\n` +
          `  </url>`
      )
      .join('\n') +
    '\n</urlset>\n';

  return new Response(body, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
