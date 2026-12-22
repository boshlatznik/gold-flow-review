# 02 — Page / locale / intent / CTA map

## 1. Surfaces and boundaries

Three surfaces, three hosts, no shared session:

| Surface | Host | Rendering | Holds | Session | Indexing |
|---|---|---|---|---|---|
| **Public site** | `{SITE}` (UNKNOWN-PS-01) | static HTML built per locale (or server-rendered with no per-visitor state) | public content only | **none**; no cookie before consent except the consent choice itself | public pages indexable |
| **Demo** | `{DEMO}` (UNKNOWN-PS-02), separate deployment and datastore (D-6, #160 doc 23 §1) | app | synthetic data only | `__Host-gf_demo` cookie, demo host only | `noindex` on every response |
| **Factory app** | `{APP}` today; per-plant hosts later (#160 doc 05) | app | the plant's real data | the app's own auth | `noindex` (F-1) |
| **Onboarding wizard** | `{CP}` (UNKNOWN-PS-03) | control plane | account + journey (#160 doc 22) | journey cookie | `noindex` |

Rules:
- The public site is **independently publishable**: its build has no import from `src/lib/**`, no DB, and no secret. A broken app deploy cannot break the site, and the reverse holds too.
- **An anonymous GET never allocates anything.** Visiting any public page, the demo entry page or any `{DEMO}` URL with GET creates no workspace, no row and no cookie. Only an explicit `POST` from the demo entry page starts a demo (doc 04).
- The only data that crosses from the public site or demo to onboarding is **`locale` + `starter`** (doc 04 §6).

## 2. URL scheme

- `/{locale}/{slug}`: `locale` ∈ {`he`, `en`}; **the same English slug in both locales** (`/he/pricing` ↔ `/en/pricing`). The language switch swaps only the locale segment, so the page context is always kept.
- Lowercase, no trailing slash except the locale roots (`/he/`, `/en/`). The other form returns a `301` to the canonical one.
- `/` is a small bilingual language chooser and the `x-default` target. It does **not** redirect by IP or `Accept-Language`, because a crawler must see every locale (doc 06 §3). A remembered manual choice (consented preference cookie, or `localStorage`) may pre-highlight a language but never redirects.
- No query parameters on public pages. Campaign tags, if Codex ever approves ads, are read once and dropped (doc 05 §4).

## 3. The map

`Intent`: **N** navigational (looking for us / sign-in), **I** informational (learning), **C** commercial (comparing, pricing), **T** transactional (start a demo or a factory).
`Primary CTA` and `Secondary CTA` use the CTA keys of §5.

| page_key | `/he/…` and `/en/…` | Intent | Search intent served (examples, he / en) | Primary CTA | Secondary CTA | Indexed | In sitemap |
|---|---|---|---|---|---|---|---|
| `home` | `/he/`, `/en/` | N, C | "מערכת MES לדפוס ואריזה" / "MES for print and packaging" | `demo_start` | `factory_start` | yes | yes |
| `modules` | `/he/modules` | I, C | "ניהול רצפת ייצור" / "shop floor management software" | `demo_start` | `pricing_view` | yes | yes |
| `module_production` | `/he/modules/production` | I, C | "מעקב פקע בייצור" / "work order tracking" | `demo_start` | `factory_start` | yes | yes |
| `module_quotes_dies` | `/he/modules/quotes-and-dies` | I, C | "תמחור אריזות קרטון" / "carton quote and die management" | `demo_start` | `contact_open` | yes | yes |
| `module_delivery` | `/he/modules/delivery-notes` | I, C | "תעודת משלוח דיגיטלית חתימה" / "digital delivery note proof of delivery" | `demo_start` | `contact_open` | yes | yes |
| `module_dispatch` | `/he/modules/dispatch` | I, C | "תכנון משאיות הפצה" / "truck dispatch planning" | `contact_open` | `demo_start` | yes | yes |
| `module_purchasing` | `/he/modules/purchasing` | I, C | "רכש וקבלת סחורה במפעל" / "purchasing and goods receipt" | `contact_open` | `demo_start` | yes | yes |
| `module_order_intake` | `/he/modules/order-intake` | I, C | "קליטת הזמנות ממייל" / "purchase orders from e-mail" | `contact_open` | `demo_start` | yes | yes |
| `module_accounting` | `/he/modules/accounting-connectors` | I, C | "חיבור לחשבשבת" / "accounting integration" | `contact_open` | `security_view` | yes | yes |
| `module_printing` | `/he/modules/plant-printing` | I | "הדפסת שלטי משטח" / "pallet tag printing" | `contact_open` | `demo_start` | yes | yes |
| `pricing` | `/he/pricing` | C | "מחיר מערכת MES" / "MES pricing" | `contact_open` | `demo_start` | yes | yes |
| `demo` | `/he/demo` | T | "הדגמה מערכת ניהול ייצור" / "MES demo" | `demo_start` (POST) | `factory_start` | yes (the entry page only) | yes |
| `factory_start` | `/he/start` | T | "פתיחת מפעל" / "start a factory" | `factory_start` (link to `{CP}`) | `demo_start` | yes | yes |
| `security` | `/he/security` | I, C | "אבטחת מידע מפעל ענן" / "MES security and data isolation" | `contact_open` | `privacy_view` | yes | yes |
| `faq` | `/he/faq` | I | questions from the FAQ itself | `demo_start` | `contact_open` | yes | yes |
| `contact` | `/he/contact` | T | "GOLD FLOW צור קשר" / "GOLD FLOW contact" | `contact_submit` (POST) | — | yes | yes |
| `sign_in` | `/he/sign-in` | N | "GOLD FLOW כניסה" / "GOLD FLOW login" | `app_sign_in` (link to `{APP}/login`) | `demo_resume`, `account_recovery` | yes | yes |
| `account_recovery` | `/he/account-recovery` | N | "שכחתי סיסמה GOLD FLOW" | `app_recovery` (link to `{APP}/login`) | `contact_open` | yes | yes |
| `privacy` | `/he/privacy` | I | — | — | `contact_open` | yes | yes |
| `terms` | `/he/terms` | I | — | — | — | yes | yes |
| `lang_chooser` | `/` | N | brand query without language | links to `/he/` and `/en/` | — | yes (`x-default`) | yes |
| `not_found` | any unknown path | — | — | `home` link | — | `404`, never indexed | no |

Not on the public site, and never in any sitemap: every `{DEMO}` URL after the POST, every `{CP}` URL, every `{APP}` URL, token pages, `/api/**`, previews and staging (doc 06 §5).

## 4. Content source and ownership

- One content file per page per locale (proposal: `content/{locale}/{page_key}.md` in the future public-site repository or folder, location decided with UNKNOWN-PS-01). A page is published in a locale **only when both locales exist** (or the missing locale shows a short "available in Hebrew" stub that is `noindex` and outside the sitemap, so hreflang never points at a half-translated page).
- Terms follow `src/lib/i18n/GLOSSARY.md` (פקע = **WO / Work Order**).
- Every claim about a function carries its label (doc 03 §2) from **one** status table, and the page build fails when a page uses a function key that is missing from that table.

| Content | Writes | Approves before publish |
|---|---|---|
| page copy, he and en | Claude (draft) | CTO for product facts; the owner for any commercial claim (approval A-4) |
| function labels (available / pilot / planned) | Claude proposes from code | Codex + CTO (A-4) |
| package names, user bands, prices | — | **the owner** (D-8: open business decision) |
| security and privacy text | Claude draft from #160 doc 13 | the owner with counsel (UNKNOWN-07 in #160) |
| native-language review | — | a Hebrew and an English reviewer (UNKNOWN-PS-11) |

## 5. CTA registry (the only CTA keys analytics may carry)

| cta_key | Element | Action | Target | Side effect |
|---|---|---|---|---|
| `demo_start` | button inside a `<form method="post">` on `/x/demo`; elsewhere a link to `/x/demo` | starts or resumes a demo | `POST {DEMO}/demo/v1/sessions` | allocates a demo (rate-limited, doc 04) |
| `demo_resume` | link | goes to the running demo | `GET {DEMO}/` | none |
| `factory_start` | link | opens the onboarding wizard | `GET {CP}/onboarding?locale=…&starter=…` | none on click; the wizard starts its clock on first load (#160 doc 22 §1) |
| `pricing_view` | link | — | `/x/pricing` | none |
| `security_view` | link | — | `/x/security` | none |
| `privacy_view` | link | — | `/x/privacy` | none |
| `contact_open` | link | — | `/x/contact` | none |
| `contact_submit` | form POST | sends the contact form | `POST {SITE}/contact` (handler UNKNOWN-PS-08) | stores the message (PII, outside analytics) |
| `app_sign_in` | link | — | `{APP}/login` | none |
| `app_recovery` | link | — | `{APP}/login`; the visitor then picks "forgot password" (the app has no deep link to that mode today; adding `?mode=forgot` is a runtime change outside this task) | none |
| `lang_switch` | `<a hreflang lang>` | — | same page, other locale | none |
