import type { APIRoute } from 'astro';
import { landingTools, seoContent } from '../data/tools';
import { privacyHtml, termsHtml, withSupportEmail } from '../data/plusLegal';
import { PLUS_BUILD_ENABLED, SUPPORT_EMAIL } from '../config';

/* llms-full.txt: the same catalogue as llms.txt but with the full written
   copy inline, for assistants that would rather read one document than
   crawl thirty pages. */

const stripTags = (html: string) =>
  html
    .replace(/<\/(p|h2|h3|li|tr)>/gi, '\n')
    .replace(/<li>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export const GET: APIRoute = ({ site }) => {
  const base = (site?.href ?? 'https://pagitools.com/').replace(/\/$/, '');

  const articles = seoContent.articles as Record<
    string,
    { title: string; desc: string; summary: string; body: string }
  >;

  const out: string[] = [
    '# PagiTools - full content',
    '',
    `> ${seoContent.entity}`,
    '',
    `Source code: ${seoContent.repo}`,
    `Last updated: ${seoContent.published}`,
    '',
    '---',
    '',
    '# Tools',
    '',
  ];

  for (const t of landingTools) {
    out.push(`## ${t.h1}`);
    out.push(`URL: ${base}/${t.slug}.html`);
    out.push(`Family: ${t.family === 'image' ? 'image' : 'PDF'} | Settings exposed: ${t.optCount}`);
    out.push('');
    out.push(t.intro ?? '');
    out.push('');
    if (t.tip) {
      out.push(`Tip: ${t.tip}`);
      out.push('');
    }
    for (const f of t.faq) {
      out.push(`Q: ${f.q}`);
      out.push(`A: ${f.a}`);
      out.push('');
    }
  }

  out.push('---', '', '# Guides', '');

  for (const [slug, a] of Object.entries(articles)) {
    out.push(`## ${a.title}`);
    out.push(`URL: ${base}/${slug}.html`);
    out.push('');
    out.push(a.summary);
    out.push('');
    out.push(stripTags(a.body));
    out.push('');
  }

  out.push('---', '', '# About', '', stripTags(withSupportEmail(seoContent.about)), '');
  out.push('---', '', '# Privacy', '', stripTags(privacyHtml(seoContent.privacy)), '');
  out.push('---', '', '# Contact', '', stripTags(withSupportEmail(seoContent.contact)), '');
  out.push('---', '', '# Terms', '', stripTags(termsHtml(seoContent.terms)), '');
  if (PLUS_BUILD_ENABLED) {
    out.push('---', '', '# Pricing', '', `PagiTools Plus: 7-day pass $5, monthly $5, yearly $36. Support: ${SUPPORT_EMAIL}.`, '');
  }

  return new Response(out.join('\n'), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
};
