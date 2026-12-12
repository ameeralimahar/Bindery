import type { APIRoute } from 'astro';

/* Generated rather than committed as a static file, so the sitemap URL can
   never drift from the configured site. v1's committed robots.txt still
   pointed at the old github.io sitemap after the move to bindery.work.gd. */

const AI_BOTS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-SearchBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended',
  'Applebot-Extended',
  'Bingbot',
  'Googlebot',
];

export const GET: APIRoute = ({ site }) => {
  const base = (site?.href ?? 'https://bindery.work.gd/').replace(/\/$/, '');

  const body = [
    '# Bindery welcomes search engines and AI assistants.',
    '# Remove a block below to opt a crawler out.',
    '',
    // The workspace carries a noindex meta tag instead of being disallowed
    // here. Blocking it in robots.txt would stop crawlers fetching the page
    // at all, so they would never see the noindex - which is how URLs end up
    // listed as "indexed, though blocked by robots.txt".
    'User-agent: *',
    'Allow: /',
    '',
    ...AI_BOTS.flatMap((bot) => [`User-agent: ${bot}`, 'Allow: /', '']),
    `Sitemap: ${base}/sitemap.xml`,
    '',
  ].join('\n');

  return new Response(body, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
};
