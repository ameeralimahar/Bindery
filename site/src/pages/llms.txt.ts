import type { APIRoute } from 'astro';
import { pdfTools, imageTools, seoContent } from '../data/tools';

/* llms.txt: a compact, link-first summary for assistants that look for one.
   Generated from the same catalogue as the pages, so it cannot list a tool
   that does not exist or miss one that does. */

export const GET: APIRoute = ({ site }) => {
  const base = (site?.href ?? 'https://bindery.work.gd/').replace(/\/$/, '');
  const link = (slug: string) => `${base}/${slug}.html`;

  const articles = seoContent.articles as Record<
    string,
    { title: string; desc: string }
  >;

  const lines = [
    '# Bindery',
    '',
    `> ${seoContent.entity}`,
    '',
    'Key facts: free; no account; no file uploads (processing happens in the ' +
      'browser with WebAssembly); works offline after the first visit; the ' +
      'desktop edition adds PDF to Word and Office to PDF. ' +
      `Source code: ${seoContent.repo}`,
    '',
    '## PDF tools',
    ...pdfTools
      .filter((t) => t.slug)
      .map((t) => `- [${t.h1}](${link(t.slug!)}): ${t.metaDesc}`),
    '',
    '## Image tools',
    ...imageTools.map((t) => `- [${t.h1}](${link(t.slug!)}): ${t.metaDesc}`),
    '',
    '## Guides',
    ...Object.entries(articles).map(
      ([slug, a]) => `- [${a.title}](${link(slug)}): ${a.desc}`
    ),
    '',
    '## Reference',
    `- [All PDF tools](${link('tools')}): the full categorised list.`,
    `- [All image tools](${link('image-tools')}): the full categorised list.`,
    `- [Reference](${link('guide')}): page-range syntax, what each option does, setup for OCR and Office conversion.`,
    `- [About](${link('about')}): what Bindery is and why it exists.`,
    `- [Privacy](${link('privacy')}): exactly what does and does not leave your device.`,
    '',
    '## Desktop-only tools',
    ...pdfTools
      .filter((t) => t.desktopOnly)
      .map(
        (t) =>
          `- ${t.title}: ${t.desc} Not available in the browser edition; it needs software a browser cannot run.`
      ),
    '',
  ];

  return new Response(lines.join('\n'), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
};
