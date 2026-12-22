# 01 — Current public entry points, URLs and translation layer

**Baseline:** `main` at `9f4c900885b58ae005d9b2e5a5ecb70bb05b3a59`. Every row below was read from that commit. Nothing here is changed by GF-PLAT-003.

Today there is **one host**, `https://gold-mes.vercel.app` (the production app, Vercel project, region `fra1`, `vercel.json`). There is no separate public marketing site, no `robots.txt` and no `sitemap.xml`. Root HTML is fixed to `<html lang="he" dir="rtl">` (`src/routes/__root.tsx:40`), with the page title `GOLD FLOW · ניהול רצפת ייצור` unless a route overrides it.

Host names used below:

| Placeholder | Meaning | Status |
|---|---|---|
| `{APP}` | the current production app, `gold-mes.vercel.app` | exists |
| `{SITE}` | the future public marketing site | **UNKNOWN-PS-01** (no hostname chosen; publishing needs a verified production hostname) |
| `{DEMO}` | the separate demo deployment (D-6) | **UNKNOWN-PS-02** |
| `{CP}` | the control plane that runs the onboarding wizard (#160 doc 22) | **UNKNOWN-PS-03** (Stage C) |

## 1. Page routes reachable without a session (`src/routes/*.tsx`)

| Path | File | What it does today | Auth | Indexing today | Language today | Owner | Keep / change after GF-PLAT-003 |
|---|---|---|---|---|---|---|---|
| `/login` | `src/routes/login.tsx` | Sign-in for managers (email) and workers (user name + short password); "forgot password" mode calls `authClient.requestPasswordReset` → `/reset-password`; language buttons he/en/th/hi; a tablet-install card; an English link "Start a trial" → `/trial`; a "trial" button (shared demo account, `login.tsx:130–150`) and "open a plant" (self sign-up) shown **only** when `VITE_SHOW_TRIAL=true` / `VITE_PLANT_SIGNUP=open` on a production build (`login.tsx:23–26`) | none | **no robots meta, no header** → indexable | `t()` he/en/th/hi, `dir` set on a wrapper `<div>` | core app | **Keep the URL** (customers and tablets bookmark it). The public site links to it. The "Start a trial" link target changes only after the D-6 move, as a URL migration (approval A-1) |
| `/reset-password?token=…` | `src/routes/reset-password.tsx` | Sets a new password from the e-mailed token; also serves trial buyers (`trial=he|en`) | token | no robots meta → indexable if a URL leaks | own he/en strings | core app | Keep. Should be `noindex` (finding F-2) |
| `/trial` (+ `/trial/`, `/trial/pack`, `/trial/order`, `/trial/job/$woId`) | `src/routes/trial*.tsx`, `src/components/trial-ui.tsx`, `src/lib/mes/api/trial.ts`, `api/trial-floor.ts` | Outside buyer's trial plant: the door (start / sign in), machines, "Price a pack" (photo → AI reading), "Open an order", floor demo. Creates a **new plant in the production DB** (`startTrial`, `trial.ts:133`), BotID check, e-mail verification, 8 readings, 30 days then read-only, deleted 60 days after lock | the door is public; the rest needs the trial session | no robots meta → the door is indexable | own book `trialText` (en/he), not `t()` | core app (trial) | **D-6: moves to its own module and must be separate from production data.** The public demo in this design is **not** `/trial` (doc 04). Retiring or redirecting `/trial` is a URL migration (approval A-1) |
| `/trial/privacy?lang=` | `src/routes/trial_.privacy.tsx` | Trial terms and privacy notice, he/en toggle | none | title only, indexable | own he/en | core app (trial) | Content input for the public privacy page (doc 03 §10). Keep until D-6 lands |
| `/trial/verify?…` | `src/routes/trial_.verify.tsx` | E-mail verification landing for trial buyers | token | indexable if leaked | own he/en | core app (trial) | Keep. Should be `noindex` (F-2) |
| `/c/$token` | `src/routes/c.$token.tsx` | Delivery coordination for a customer | token | `noindex` meta | Hebrew | LOGIX | Keep, private |
| `/n/$code` | `src/routes/n.$code.tsx` | Delivery note view | code | `noindex` meta | Hebrew | delivery notes | Keep, private |
| `/p/$token` | `src/routes/p.$token.tsx` | Packaging calculator page a sales agent shares (plant-branded) | token | `noindex` meta | he/en | quotes | Keep, private |
| `/s/$token` | `src/routes/s.$token.tsx` | Customer confirms receipt / signs | token | `noindex` meta | he/en | delivery notes | Keep, private |
| `/t/$token` | `src/routes/t.$token.tsx` | Truck location for a customer | token | `noindex` meta | Hebrew | LOGIX | Keep, private |
| everything under `/_app` (`/`, `/order`, `/floor`, `/manage`, `/trial-plants`, …) | `src/routes/_app*.tsx` | The factory app | session; unauthenticated users go to `/login` | not reachable without a session | `t()`; manager screens Hebrew until listed in `EN_SCREENS` (`src/lib/i18n/screen-lang.ts`, empty today) | core app | Private. Never in a sitemap |

## 2. API routes (`src/routes/api/**`)

None of these is a page. None belongs in a sitemap. All stay on `{APP}`.

| Path | File | Caller | Auth |
|---|---|---|---|
| `/api/auth/*` | `api/auth/$.ts` | Better Auth (sign-in, sign-up, password reset) | session / token |
| `/api/bot/*` | `api/bot/$.ts` | logistics bot | bot key |
| `/api/control/nightly`, `/api/control/mail-pull` | `api/control/$.ts` | Vercel Cron | `CRON_SECRET` |
| `/api/driver/*` | `api/driver/$.ts` | driver app | device pairing |
| `/api/files/plants/<plant>/…` | `api/files/$.ts` | private Blob files | session, per plant |
| `/api/graph/*` | `api/graph/$.ts` | retired Microsoft Graph subscription (answers clearly) | — |
| `/api/hash-query/*`, `/api/hash-sync/*` | `api/hash-*/$.ts` | Hashavshevet agent on the plant server | agent key |
| `/api/legacy-sync/*` | `api/legacy-sync/$.ts` | old-system sync agent | agent key |
| `/api/meals-bot/*` | `api/meals-bot/$.ts` | WhatsApp meals bot | bot key |
| `/api/print-agent/*` | `api/print-agent/$.ts` | print agent | agent key |
| `/api/quote/*` | `api/quote/$.ts` | quote PDF from a shared link | link code |
| `/api/health` | `api/health.ts` | GOLD-SERVER watchdog | none (no data) |
| `/api/intake-health` | `api/intake-health.ts` | intake bot, read-only | bot key |
| `/api/version` | `api/version.ts` | open screens check the live build id | none |

## 3. Static files served from `public/` on `{APP}`

Reachable by anyone who knows the path; no `robots.txt` exists.

| Path | Contents | Comment |
|---|---|---|
| `/guide/*.html`, `/guide/*.pdf` | role guides (owner, admin, production, prepress, print, sales, atlas) | Hebrew training material. Could seed public help content after review (doc 09), but it describes Gold Letter's plant |
| `/driver-app/home.html` | driver app home | product page for drivers |
| `/tablet/gold-flow-tablet.apk`, `/tablet/version.json` | the tablet APK (the "existing download site") | **Out of scope: must not change** |
| `/print-agent/*`, `/hashavshevet/*`, `/backup/*`, `/monitor/*`, `/legacy/*`, `/gold-host/*`, `/supplier-connector/*` | agent installers and scripts for the plant's computers (`/gold-host/*` is the universal plant host: install script, `host.mjs`, WhatsApp standby module, added 30.11) | **Out of scope: agents.** Should never be indexed (F-1) |
| `/film/gold-flow-film.mp4`, `/film/poster.jpg` | product film | candidate media for the home page (rights: UNKNOWN-PS-12) |
| `/brand/*` | Gold Letter's own logo and letterhead | the plant's brand, not the product's. Not used on the public site |
| `/fonts/heebo-*.woff2` | local Heebo font (Hebrew + Latin) | reuse on the public site: no third-party font host |
| `/__grok/*` | PWA icon and install manifest | app only |

Other hosts referenced in code: `www.plant.example` (the plant's own website, not the product site) and `downloads.h-erp.co.il` (Hashavshevet vendor). Neither is ours to change.

## 4. Translation layer (`src/lib/i18n`)

| File | Role | What the public site can reuse |
|---|---|---|
| `types.ts` | `Lang` = he / en / th / hi, `langInfo` (label, direction) | the `he`/`en` subset and the direction rule |
| `he.ts`, `en.ts`, `th.ts`, `hi.ts`, `book.ts`, `t.ts` | the books and `makeT` / `fill` / `loadBook` | **Not imported by the public site.** Public copy has its own content source per locale (doc 02 §4), so marketing copy never ships inside the factory app bundle and vice versa |
| `screen-lang.ts` | worker screens get all 4 languages; manager screens Hebrew until listed in `EN_SCREENS` (empty today) | Consequence for claims: the app's **manager screens are Hebrew-only today**. English public pages must not claim an English manager UI until `EN_SCREENS` covers the screens shown (label rule, doc 03 §2) |
| `GLOSSARY.md` | binding terms: פקע = **WO / Work Order** (never "job"), שלט משטח = **Pallet tag** | **Binding for public copy too** |
| `details.ts`, `index.tsx` | server text (`server(text)`), worker language provider | not used |

Trial pages use their own book (`src/lib/mes/rules/trial-text.ts`, en/he) rather than `t()`.

## 5. Findings (reported, not fixed here; each needs its own runtime PR and owner)

| # | Finding | Evidence | Suggested follow-up | Owner |
|---|---|---|---|---|
| F-1 | `{APP}` has no `robots.txt` and no `X-Robots-Tag`. `/login`, `/trial*`, `/reset-password` and the static agent installers are crawlable and can appear in Google | `public/` listing; `vite.config.ts:172–175` sets only frame, nosniff and referrer headers | `X-Robots-Tag: noindex` for the whole app host (not a robots `Disallow`, so Google can see the noindex), once the public site exists to take the brand queries | CTO, runtime PR |
| F-2 | Token pages without `noindex`: `/reset-password`, `/trial/verify` | route heads | add `noindex` | CTO, runtime PR |
| F-3 | A fixed shared demo account exists in the login code and writes to the production DB when `VITE_SHOW_TRIAL=true` | `login.tsx:23, 130–150` | confirm the flag is off on production (UNKNOWN-PS-13); remove with D-6 | CTO |
| F-4 | One fixed `lang="he" dir="rtl"` on `<html>` for every page | `__root.tsx:40` | the public site sets `lang`/`dir` per page on `<html>`; the app is unchanged | public-site build |
| F-5 | The live app's "Start a trial" link sends outside buyers into the production DB flow | `login.tsx` → `/trial` | after D-6, point it at the public demo entry (URL migration, approval A-1) | CTO + Codex |


## Refresh 01.12.2026 (against `main` at `5f4c86c0`)

- Re-checked after merging `main`: there is still no `public/robots.txt`, no `X-Robots-Tag` and no `noindex` in `vercel.json`, `vite.config.ts` or `__root.tsx`, so F-1, F-2 and F-4 stand unchanged. F-3 and F-5 are unchanged too.
- New since the baseline: the `/gold-host/*` static folder (above); the manager screen `/ops` (מרכז תפעול, PR #261, still open): behind login, so not public, and covered by the same `noindex` follow-up as every `/_app` route; the registered module `legacy` (`src/modules/legacy`). None of them is a public surface and none changes the plan.
- The module labels on the module pages (doc 03 §available / pilot / planned) should follow `MODULE_IDS` on `main`: purchasing, meals and legacy are registered modules today; logix_* are registered switches over dispatch; everything else is core.
