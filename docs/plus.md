# PagiTools Plus setup

PagiTools Plus is off until you turn it on. With no Polar configuration the website and the conversion API behave as they do today: no daily cap, batch conversion still works on the two server tools, and the pricing page is not linked or indexed.

The 28 browser tools stay free and unlimited either way. Plus only gates PDF to Word and Office to PDF on `api.pagitools.com`. The desktop edition (`run.bat`) is unchanged.

## 1. Polar products

Create a Polar organisation. Use the sandbox first (`POLAR_SERVER=sandbox`), then production.

Create three products:

| Product | Type | Price | License key |
| --- | --- | --- | --- |
| PagiTools Plus 7-day pass | One-time | $5 | Expires after 7 days |
| PagiTools Plus monthly | Subscription | $5 / month | Valid while the subscription is active |
| PagiTools Plus yearly | Subscription | $36 / year | Valid while the subscription is active |

Create **two** License Keys benefits, because a 7-day expiry cannot share a benefit with subscriptions:

| Benefit | Attach to | Expiry | Activations |
| --- | --- | --- | --- |
| PagiTools Plus pass | 7-day pass | 7 days | Optional, for example 3 |
| PagiTools Plus subscription | monthly and yearly | Leave expiry off | Optional, for example 3 |

Do not set a usage limit; the conversion API enforces the daily cap. If you set an activation limit, the site activates each browser with Polar and stores the activation id locally.

Create a Checkout Link for each product. Set the success URL to `https://pagitools.com/pricing.html#enter-key`.

Create an organisation access token with the `license_keys:write` scope. Keep the token on the VM only.

Copy the organisation ID from Polar Settings.

## 2. API configuration (Oracle VM)

Add these to the API container environment. Do not commit secrets.

| Variable | Required to turn Plus on | Default | Meaning |
| --- | --- | --- | --- |
| `PLUS_ENABLED` | yes | off | Set to `1` to enforce Plus limits |
| `POLAR_ACCESS_TOKEN` | yes | empty | Server-side Polar token |
| `POLAR_ORGANIZATION_ID` | yes | empty | Polar organisation ID |
| `PLUS_IP_SALT` | yes | empty | Secret salt for hashing visitor IPs and license keys |
| `POLAR_SERVER` | no | `sandbox` | `sandbox` or `production` |
| `POLAR_BENEFIT_IDS` | no | empty | Comma-separated Plus benefit IDs. `POLAR_BENEFIT_ID` is accepted as a single-ID alias |
| `POLAR_CHECKOUT_WEEK` | yes for checkout buttons | empty | Checkout Link for the 7-day pass |
| `POLAR_CHECKOUT_MONTH` | yes for checkout buttons | empty | Checkout Link for monthly |
| `POLAR_CHECKOUT_YEAR` | yes for checkout buttons | empty | Checkout Link for yearly |
| `PLUS_FREE_DAILY` | no | `3` | Free server conversions per visitor per day |
| `PLUS_PAID_DAILY` | no | `100` | Plus conversions per key per day |
| `PLUS_COUNTER_TTL_HOURS` | no | `48` | How long hashed counters are kept |
| `PLUS_LICENSE_CACHE_SECONDS` | no | `300` | How long a Polar validation result is cached |
| `PLUS_QUEUE_MAX` | no | `2` | Maximum waiting jobs behind the running conversion. Capped at 2 so a wait stays inside Caddy's 360s timeout |
| `PLUS_DB` | no | next to `USAGE_DB` | SQLite file for hashed counters |
| `TRUSTED_PROXIES` | no | loopback and private ranges | Peers allowed to set `X-Real-IP` |

Plus stays off unless `plus.env` on the VM sets it. Create that uncommitted file next to `docker-compose.yml`:

```
PLUS_ENABLED=1
POLAR_SERVER=sandbox
POLAR_ACCESS_TOKEN=...
POLAR_ORGANIZATION_ID=...
POLAR_BENEFIT_IDS=benefit_pass_id,benefit_subscription_id
PLUS_IP_SALT=...
POLAR_CHECKOUT_WEEK=https://buy.polar.sh/...
POLAR_CHECKOUT_MONTH=https://buy.polar.sh/...
POLAR_CHECKOUT_YEAR=https://buy.polar.sh/...
```

`docker-compose.yml` loads `plus.env` when the file exists. Then run `docker compose up -d --build`. Do not commit `plus.env`. Keep Caddy in front. The sample `deploy/Caddyfile` overwrites `X-Real-IP` and `X-Forwarded-For` with the real client address. The API trusts those headers only from a trusted proxy.

Failed conversions do not consume the daily allowance. Uploaded files are still deleted after the job.

## 3. Website configuration

The static build reads:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PUBLIC_PLUS_ENABLED` | off | Set to `true` to link and index `/pricing.html` and show Plus copy |
| `PUBLIC_SUPPORT_EMAIL` | `support@pagitools.com` | Support address used on Contact and other contact mentions |

Turn Plus on for the site only after the API is configured:

```
cd site
PUBLIC_PLUS_ENABLED=true npm run build
```

Until that flag is set, `/pricing.html` is built with `noindex`, omitted from the sitemap, and not linked from the header or footer.

## 4. Support email

The owner chose `support@pagitools.com`. Contact, About, Privacy, Terms and `llms.txt` use that address. Source-code links stay on About and Terms. The footer still has no GitHub link.

To use a different address later, set `PUBLIC_SUPPORT_EMAIL` at build time.

## 5. Cloudflare Pages

The live GitHub Pages deployment is unchanged. When you move the static site:

- Build command: `cd site && npm ci && npm run build`
- Publish directory: `site/dist`
- Keep `https://pagitools.com` as the canonical domain
- Keep `site/public/CNAME` and the Google verification file
- Keep `bindery.work.gd` redirecting to `pagitools.com`
- Set `PUBLIC_PLUS_ENABLED=true` only when you are ready to sell
- Set `PUBLIC_SUPPORT_EMAIL` if it should differ from `support@pagitools.com`

All in-app paths stay relative, so the same build works on Cloudflare Pages.

## 6. Turn it off again

Set `PLUS_ENABLED=0` on the API and rebuild the site without `PUBLIC_PLUS_ENABLED`. The API returns to unlimited server conversions, and the pricing page is unlinked and noindexed again.
