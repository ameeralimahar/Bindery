/* Build-time site configuration.

   PUBLIC_PLUS_ENABLED turns on PagiTools Plus in the static build: pricing
   links, indexing, and paid-plan copy. It stays off unless the owner sets it.
   PUBLIC_SUPPORT_EMAIL overrides the support address. The owner chose
   support@pagitools.com; leave the variable unset to use that address. */

const env = import.meta.env;

function flag(value: unknown): boolean {
  return ['1', 'true', 'on', 'yes'].includes(String(value ?? '').trim().toLowerCase());
}

export const PLUS_BUILD_ENABLED = flag(env.PUBLIC_PLUS_ENABLED);

const rawEmail = String(env.PUBLIC_SUPPORT_EMAIL ?? 'support@pagitools.com').trim();
export const SUPPORT_EMAIL = rawEmail.includes('@') ? rawEmail : 'support@pagitools.com';

export const SUPPORT_MAILTO = `mailto:${SUPPORT_EMAIL}`;

export function contactHtml(): string {
  return `<a href="${SUPPORT_MAILTO}">${SUPPORT_EMAIL}</a>`;
}
