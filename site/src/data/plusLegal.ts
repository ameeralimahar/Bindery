import { PLUS_BUILD_ENABLED, SUPPORT_EMAIL, SUPPORT_MAILTO } from '../config';

export function withSupportEmail(html: string): string {
  return html
    .replaceAll('support@pagitools.com', SUPPORT_EMAIL)
    .replaceAll('mailto:support@pagitools.com', SUPPORT_MAILTO);
}

export const PLUS_PRIVACY = `
<h2>Free daily allowance</h2>
<p>When PagiTools Plus is enabled, PDF to Word and Office to PDF have a free daily allowance. The conversion server counts those jobs with a salted hash of the visitor IP address. The raw IP is not stored in that counter. Counter rows expire after about 48 hours. Failed conversions do not consume the allowance. Shared networks and VPNs can make this count imperfect.</p>
<h2>License keys</h2>
<p>Plus is unlocked with a Polar license key. The site stores the key in this browser’s localStorage and sends it with PDF to Word and Office to PDF requests. The conversion server checks the key with Polar and caches the result briefly. Raw keys are not written to server logs.</p>
<h2>Polar</h2>
<p>Polar is the merchant of record. Polar processes payment, email, receipts, tax and the customer portal. PagiTools does not receive full card numbers. Polar’s own privacy policy covers the checkout and portal.</p>
`;

export const PLUS_TERMS = `
<h2>PagiTools Plus</h2>
<p>The 28 browser tools stay free and unlimited, including batch processing. PDF to Word and Office to PDF include a free daily allowance. PagiTools Plus raises that allowance to a fair-use daily cap, unlocks batch conversion for those two tools, and gives paid jobs priority in the server queue. The 25 MB file limit stays the same.</p>
<p>Plans: 7-day pass $5 one-time, monthly $5, yearly $36. Polar is the seller and merchant of record. Checkout, invoices, tax and the customer portal are handled by Polar.</p>
<h2>Renewal and cancellation</h2>
<p>The 7-day pass is a one-time purchase. The key expires after 7 days and does not renew. Monthly and yearly plans renew automatically until cancelled in Polar’s customer portal. Cancellation stops the next renewal. Access continues until the current paid period ends, unless Polar revokes the key.</p>
<h2>Refunds</h2>
<p><b>Draft for the owner to confirm:</b> If a Plus purchase does not work, contact <a href="${SUPPORT_MAILTO}">${SUPPORT_EMAIL}</a> within 14 days. Unused 7-day passes may be refunded when the key has not been used for conversions. Monthly and yearly charges may be refunded within 14 days of the first payment if Plus has not been used. Renewal charges are refundable only where required by law. Polar processes approved refunds. Polar’s fees are not returned to PagiTools, which is why unused keys are the usual case for a refund.</p>
<h2>License keys and sharing</h2>
<p>A key is for the purchaser. Do not publish or share keys. Polar may set an activation limit. Keys that are expired, revoked or refunded stop unlocking Plus. You can remove a key from a browser on the pricing page.</p>
<h2>Fair use</h2>
<p>Plus is for ordinary personal and work conversions, not for running a public conversion service or automated bulk jobs. The fair-use daily cap and the one-job-at-a-time server still apply. The conversion API may queue or refuse jobs that would overload the small server.</p>
`;

export function privacyHtml(base: string): string {
  const html = withSupportEmail(base);
  return PLUS_BUILD_ENABLED ? html + PLUS_PRIVACY : html;
}

export function termsHtml(base: string): string {
  let html = withSupportEmail(base);
  if (PLUS_BUILD_ENABLED) {
    html = html.replace(
      'The site is provided free of charge, with no sign-up and no paid tier.',
      'The 28 browser tools are free, with no sign-up. PDF to Word and Office to PDF have a free daily allowance, and PagiTools Plus is an optional paid plan.'
    );
    html += PLUS_TERMS;
  }
  return html;
}
