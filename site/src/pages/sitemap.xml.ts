import type { APIRoute } from 'astro';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { landingTools, seoContent } from '../data/tools';
import { PLUS_BUILD_ENABLED } from '../config';

/* Hand-generated rather than using @astrojs/sitemap.

   The integration emits `sitemap-index.xml` plus `sitemap-0.xml`, but v1
   published `/sitemap.xml` and that is the URL already submitted to Google
   Search Console and Bing. Changing it would silently break both. Writing it
   here keeps the original address and gives direct control over priority and
   changefreq.

   <lastmod> is emitted only when git can name the last commit that touched
   the page's source files. A missing git history (Docker builds, shallow
   copies) omits the tag rather than stamping every URL with the build date. */

interface Entry {
  loc: string;
  priority: number;
  changefreq: string;
  sources: string[];
}

const SHARED_SOURCES = [
  'site/src/layouts/Base.astro',
  'site/src/components/Masthead.astro',
  'site/src/components/Footer.astro',
];

function repoRoot(): string {
  const cwd = process.cwd();
  if (existsSync(resolve(cwd, 'src/pages/sitemap.xml.ts'))) return resolve(cwd, '..');
  return cwd;
}

function gitLastCommitDate(relPath: string): string | null {
  try {
    const out = execFileSync(
      'git',
      ['log', '-1', '--format=%cs', '--', relPath],
      {
        cwd: repoRoot(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }
    ).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

function lastmodFor(sources: string[]): string | null {
  const dates = sources
    .map(gitLastCommitDate)
    .filter((d): d is string => Boolean(d));
  if (!dates.length) return null;
  return dates.sort().at(-1) ?? null;
}

export const GET: APIRoute = ({ site }) => {
  const base = (site?.href ?? 'https://pagitools.com/').replace(/\/$/, '');

  const articles = Object.keys(
    seoContent.articles as Record<string, unknown>
  );

  const toolSources = [
    'site/src/pages/[slug].astro',
    'site/src/data/seo.json',
    'site/src/data/tools.ts',
    'site/public/assets/tools.json',
    ...SHARED_SOURCES,
  ];

  const entries: Entry[] = [
    {
      loc: `${base}/`,
      priority: 1.0,
      changefreq: 'weekly',
      sources: [
        'site/src/pages/index.astro',
        'site/src/data/seo.json',
        'site/src/data/tools.ts',
        'site/src/components/BentoTools.astro',
        ...SHARED_SOURCES,
      ],
    },
    {
      loc: `${base}/tools.html`,
      priority: 0.9,
      changefreq: 'weekly',
      sources: [
        'site/src/pages/tools.astro',
        'site/src/data/tools.ts',
        'site/public/assets/tools.json',
        ...SHARED_SOURCES,
      ],
    },
    {
      loc: `${base}/image-tools.html`,
      priority: 0.9,
      changefreq: 'weekly',
      sources: [
        'site/src/pages/image-tools.astro',
        'site/src/data/tools.ts',
        ...SHARED_SOURCES,
      ],
    },
    {
      loc: `${base}/guides.html`,
      priority: 0.7,
      changefreq: 'monthly',
      sources: ['site/src/pages/guides.astro', 'site/src/data/seo.json', ...SHARED_SOURCES],
    },
    {
      loc: `${base}/guide.html`,
      priority: 0.7,
      changefreq: 'monthly',
      sources: ['site/src/pages/guide.astro', ...SHARED_SOURCES],
    },
    {
      loc: `${base}/about.html`,
      priority: 0.5,
      changefreq: 'yearly',
      sources: ['site/src/pages/about.astro', 'site/src/data/seo.json', ...SHARED_SOURCES],
    },
    {
      loc: `${base}/privacy.html`,
      priority: 0.5,
      changefreq: 'yearly',
      sources: ['site/src/pages/privacy.astro', 'site/src/data/seo.json', ...SHARED_SOURCES],
    },
    {
      loc: `${base}/contact.html`,
      priority: 0.4,
      changefreq: 'yearly',
      sources: ['site/src/pages/contact.astro', 'site/src/data/seo.json', ...SHARED_SOURCES],
    },
    {
      loc: `${base}/terms.html`,
      priority: 0.4,
      changefreq: 'yearly',
      sources: ['site/src/pages/terms.astro', 'site/src/data/seo.json', ...SHARED_SOURCES],
    },
    ...(PLUS_BUILD_ENABLED
      ? [
          {
            loc: `${base}/pricing.html`,
            priority: 0.6,
            changefreq: 'monthly',
            sources: ['site/src/pages/pricing.astro', ...SHARED_SOURCES],
          },
        ]
      : []),
    ...landingTools.map((t) => ({
      loc: `${base}/${t.slug}.html`,
      priority: 0.8,
      changefreq: 'monthly',
      sources: toolSources,
    })),
    ...articles.map((slug) => ({
      loc: `${base}/${slug}.html`,
      priority: 0.6,
      changefreq: 'monthly',
      sources: [
        'site/src/pages/[slug].astro',
        'site/src/data/seo.json',
        ...SHARED_SOURCES,
      ],
    })),
  ];

  const body =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    entries
      .map((e) => {
        const lastmod = lastmodFor(e.sources);
        return (
          `  <url>\n` +
          `    <loc>${e.loc}</loc>\n` +
          (lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : '') +
          `    <changefreq>${e.changefreq}</changefreq>\n` +
          `    <priority>${e.priority.toFixed(1)}</priority>\n` +
          `  </url>`
        );
      })
      .join('\n') +
    '\n</urlset>\n';

  return new Response(body, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
