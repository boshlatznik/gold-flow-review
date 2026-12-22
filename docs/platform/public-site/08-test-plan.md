# 08 — Test plan

Planned automated tests for the GF-PLAT-003 required list, plus the checks the other docs refer to (`PS-T…`). **Nothing is implemented in this docs PR.** Each test lands with the code it tests, in its own PR, and runs in `ci / checks` on synthetic data only: no production host, no real account, no analytics account, no real e-mail.

Tools that already exist in the repo: Playwright (`npm run test:e2e`; WebKit for iPhone checks, as SKILL.md recommends), PGlite DB tests (`npm run test:db`, file list in `package.json`), plain script tests (`npm test`). New: a static checker over the built public-site HTML (proposal: `scripts/public-site-check.mjs`, run by `npm test`), and axe-core in Playwright.

## 1. Journeys (each in he and en)

| ID | Required test (GF-PLAT-003) | Steps | Pass | Stage |
|---|---|---|---|---|
| PS-T01 | Bilingual anonymous landing → demo → first action → clean factory | anonymous context, no cookies; open `/he/` → "Start a demo" → POST → demo banner visible → open sample WO → record a quantity → WO shows the new quantity → "Open my factory" → `{CP}/onboarding?locale=he&starter=production_wo` → wizard step 1 in Hebrew, starter pre-selected | `demo_first_action` = 1; handoff URL has exactly `locale` and `starter`; the new plant (onboarding test harness, #160 OB tests) has **0** orders, WOs, customers and files from the demo | public site + demo (C), onboarding (C) |
| PS-T02 | Direct-to-factory | `/en/` → "Open a factory" → wizard | no demo request made (network log); no `__Host-gf_demo` cookie; wizard in English | C |
| PS-T03 | 30 minutes from first wizard load to read-back, each language | for each locale ≥ 30 timed synthetic journeys, reusing #160 doc 22 §8 (OB-1…OB-10) with the journey entering through the PS-T01 / PS-T02 handoff | per locale: 30/30 within 30 min, p95 ≤ 25 min (the #160 release gate), max / p95 / median reported; the handoff adds 0 to the clock (clock starts at wizard load) | C |
| PS-T04 | Handoff retry preserves the deadline | start a journey; after 5 min, click the handoff link again, reload, open a new tab, go back and forward | one journey; `deadline_at` unchanged; differing `starter` in the second handoff does not change the open journey | C |

## 2. Layout, language and access

| ID | Test | Pass |
|---|---|---|
| PS-T05 | Mobile, RTL and LTR: every public page at 360 × 740 (Chromium) and iPhone 13 (WebKit), both locales | `document.documentElement.scrollWidth ≤ innerWidth`; `<html dir>` matches the locale; header CTA visible; tap targets ≥ 44 px; screenshot diff per page × locale |
| PS-T06 | Keyboard and accessibility | home → demo POST and home → contact submit with keyboard only; focus visible on every stop; menu `Esc`; axe-core 0 serious / critical |
| PS-T07 | Language switch keeps the context | from every page, the switch goes to the same page_key in the other locale; `hreflang` and `lang` on the link |
| PS-T08 | Existing public paths unchanged | `{APP}/login`, `/reset-password`, `/trial`, `/trial/privacy`, `/c|n|p|s|t/<token>` (with fixture tokens) answer as on `main`; existing tests `trial-*.test.ts`, `plant-signup.test.ts` stay green |

## 3. Demo safety

| ID | Required test | Steps | Pass |
|---|---|---|---|
| PS-T09 | No external effects | full PS-T01 run with spies on mail, print-agent queue, outbox, AI gateway and outbound HTTP; env name list of the demo deployment | 0 mails, 0 print jobs, 0 `export.requested`, 0 AI calls, 0 outbound requests; no credential name for mail / print / accounting / AI / payment on `{DEMO}` |
| PS-T10 | Synthetic data only | lint the demo seed against a list of the reference plant's customer and item names (kept outside git) | no match; every document shows "Demo" |
| PS-T11 | Expired demo | create a session with `expires_at` in the past; and one idle > 72 h | `410` on resume, reset and every app call; cleanup removes the workspace rows and files; a second cleanup run changes nothing |
| PS-T12 | Duplicate start | POST twice with the same cookie (sequential and concurrent); POST 6 times from one `net_bucket` in an hour | one live session per cookie; the 6th → `429` with `Retry-After`; pool empty → `503 capacity`, no cookie set |
| PS-T18 | Cross-session denial | two browser contexts A and B each start a demo; B sends A's ids in every parameter it can, and calls reset; A's cookie value copied with a changed byte | B sees only its own workspace; `404 no_demo` for anything else; A's data unchanged; no endpoint accepts a session id |
| PS-T20 | Crawler visits allocate zero resources | crawl every `{SITE}` URL and `GET` every `{DEMO}` path with a Googlebot user agent, with and without cookies; send link-preview fetchers (`HEAD`, `GET` with `Purpose: prefetch`) | `demo_sessions` count unchanged (0); no `Set-Cookie` on any GET; no workspace claimed |
| PS-T21 | Reset keeps the clock | reset a demo 3 times | `expires_at` unchanged; `reset_count` = 3; the 11th reset → `429 reset_limit` |

## 4. SEO and privacy checks on the built site (static checker)

| ID | Required test | Pass |
|---|---|---|
| PS-T13 | Head per page and locale | one `<title>`, one H1, one description; unique across the site per locale; `lang`/`dir` on `<html>`; no `Offer` markup |
| PS-T14 | Canonical / alternate reciprocity | every page: canonical = its own absolute URL; for each `hreflang` alternate X, X exists, returns 200 and lists this page back; `x-default` → `/`; no hreflang to a stub |
| PS-T15 | Crawlable links and status codes | every `<a href>` on the site resolves (200, or 301 to a 200); no navigation by `onclick` only; unknown path → 404 with `noindex` |
| PS-T16 | Images and weight | every `<img>` has `alt`, `width`, `height`; home ≤ 200 KB before the film |
| PS-T17 | Sitemap privacy | the sitemap equals the set of "In sitemap" page_keys × locales; no URL on `{DEMO}`, `{CP}` or `{APP}`; no query string; no `noindex` page; every `<loc>` has its alternates |
| PS-T19 | No unapproved placeholder or claim | the build fails if any page contains a `[…]` placeholder, a price without an approval record, or a function key with no label in the status table (doc 02 §4) |
| PS-T22 | `noindex` on non-production | a preview build serves `X-Robots-Tag: noindex` on every response and its canonical points at production; the `{DEMO}` and `{CP}` fixtures send `noindex` |

## 5. Analytics

| ID | Required test | Steps | Pass |
|---|---|---|---|
| PS-T23 | Analytics payload allowlist | run PS-T01/T02 with the collector in test mode; also send crafted events with extra fields (`url`, `email`, `plantName`, `orderNo`, `token`, nested objects, a long string) | every stored event has only fields from doc 05 §4 with allowed values; crafted events dropped and counted in `analytics_rejected`; a regex sweep of stored events and logs finds no `http`, `@`, `/`, digits of length ≥ 6 or Hebrew text |
| PS-T24 | Consent | load with no choice, "Reject", "Accept", GPC on | before "Accept" and with GPC: no tier-1 request, no `visit_id`, no storage except the consent choice; after "Accept": tier-1 events flow |
| PS-T25 | Deduplication | double-click CTA; reload a page twice in 1 s; start → reset → first action twice; retry the onboarding first action | one `cta_click`; one `page_view`; one `demo_first_action` per session; one `first_action_confirmed` per journey |

## 6. Evidence at each implementation PR's HEAD

As #160 doc 16: `ci / checks` URL at the exact SHA; the new test names with pass counts; for PS-T03 the timing table per locale; for PS-T18 the A × B matrix; `npm run build` tail.
