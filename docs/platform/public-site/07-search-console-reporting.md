# 07 — Search Console monitoring and conversion reporting

**Nothing here is set up by this task.** Creating the property needs a DNS record (approval A-1) and an account owned by the owner.

## 1. Property

- **Domain property** for the root domain of `{SITE}` (covers `https`, `www` and sub-hosts), verified by a DNS TXT record. Owner: the owner's Google account; the CTO and the public-site owner as "full" users. No agent or bot gets access.
- A second **URL-prefix property** for `https://{SITE}/` only if a per-host view is needed.
- `{APP}` (`gold-mes.vercel.app`) cannot be a domain property (we do not own `vercel.app`); a URL-prefix property for it is useful only to confirm F-1 removed its pages from the index (optional, UNKNOWN-PS-04).

## 2. Inspection at launch and after each content release

| Check | How | Pass |
|---|---|---|
| Live test of each new or changed URL, both locales | URL Inspection → Test live URL | "URL is available to Google"; Google-selected canonical = the self canonical; page rendered with full text |
| hreflang | inspect `/he/x` and `/en/x`; and the crawler check PS-T14 on the built HTML | both alternates found; no "alternate page with proper canonical" warning on the pair |
| Sitemap | Sitemaps → submit `sitemap.xml` | status "Success"; discovered URL count = page map count |
| Private surfaces | URL Inspection of one `{DEMO}` and one `{CP}` URL | "Excluded by noindex" |

## 3. Weekly monitoring (owner: public-site owner, UNKNOWN-PS-09)

| Report | Watch | Alert when |
|---|---|---|
| Page indexing | indexed count vs sitemap count, per locale | indexed < 90% of sitemap after 4 weeks; any URL outside the page map is indexed (e.g. a demo or app URL) |
| Page indexing → reasons | "Duplicate, Google chose different canonical", "Crawled – currently not indexed" | any public page with a canonical other than itself |
| Performance (search results) | clicks, impressions, CTR, position by page and by query, split by country and device | a page loses > 50% of clicks week over week |
| Core Web Vitals | mobile and desktop groups | any "Poor" group |
| Security & manual actions | — | anything at all |

A `site:{SITE}` spot check is not used as evidence (it is not reliable); the Page indexing report is.

## 4. Conversion reporting (aggregate only)

A weekly table per locale, built from Search Console exports and the tier-0 / tier-1 aggregates of doc 05. Joins are by **day × locale × page_key** only.

| Stage | Source | Metric |
|---|---|---|
| Search impressions, clicks | Search Console (by landing page → page_key) | clicks per page_key |
| Landing views | `page_request` (tier 0), `page_view` (tier 1) | views per page_key |
| Demo start clicks | `cta_click` (`demo_start`) | per page_key |
| Demos started | `demo_started` | count; rejected by reason |
| Demo first actions | `demo_first_action` | count; share of started; time bucket |
| Factory starts | `onboarding_started` | count |
| Plants active | `plant_active` | count |
| First actions within 30 minutes | `first_action_confirmed` | count by bucket; failures (#160 doc 22 cause codes are reported by onboarding, not here) |
| Contact forms | `contact_submitted` | by topic |

**Example report row (synthetic numbers):**

| Week | Locale | Clicks (SC) | Landing views | Demos started | Demo first action | Factory starts | First action ≤ 30 min |
|---|---|---|---|---|---|---|---|
| 2027-W03 | he | 120 | 410 | 22 | 15 | 4 | 3 |
| 2027-W03 | en | 35 | 90 | 6 | 3 | 1 | 1 |

Ratios are reported only when the denominator is ≥ 20 (small numbers are shown as counts), and no row is reported for a cell under 3 (prevents identifying a single company in a small market).

## 5. What is not in scope

Google Ads, conversion import into Ads, remarketing lists, any paid tool. Each is a separate budget and tracking decision (A-3, A-5).
