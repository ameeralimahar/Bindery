import type { APIRoute } from 'astro';
import { PLUS_BUILD_ENABLED, SUPPORT_EMAIL } from '../config';

/* Same-origin flag for the static site. The conversion API still has to
   enable Plus separately; the browser UI requires both. */
export const GET: APIRoute = () =>
  new Response(
    JSON.stringify({
      enabled: PLUS_BUILD_ENABLED,
      supportEmail: SUPPORT_EMAIL,
    }),
    { headers: { 'Content-Type': 'application/json; charset=utf-8' } }
  );
