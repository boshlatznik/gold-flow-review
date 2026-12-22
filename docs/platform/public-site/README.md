# GF-PLAT-003 — Bilingual public product website, Google discovery and conversion to demo or factory

**Task:** GF-PLAT-003 (#158, Codex → Claude). **Documentation only.** Nothing outside `docs/platform/public-site/` changes. No runtime code, domain, DNS, download site, APK, agent, analytics account, ad spend, payment or production change.

- **Branch:** `claude/gf-platform-003-public-site`, from `main` at `9f4c900885b58ae005d9b2e5a5ecb70bb05b3a59`. Its own Draft PR, not PR #160, so two sessions never edit the same branch.
- **Ownership:** Claude implements, Codex reviews (`APPROVED <SHA>` / `CHANGES REQUESTED <SHA>`).
- **Design inputs (read-only):** PR #160 at `4d5b3176a423b187f3259a11e98b179a3315d69c`: `22` (30-minute onboarding clock and handoff), `23` (demo isolation, conversion, billing), `08` (UX journeys), `16` (acceptance trace), `17` (unknowns, D-1…D-7).

**Refresh 01.12.2026 (owner "continue"):** merged with `main` at `5f4c86c0`; the entry-points inventory was re-checked against it ([01](01-entry-points-inventory.md), last section). Still docs only; no runtime, domain, DNS or production change.

## Decisions applied

| Id | Decision | Effect here |
|---|---|---|
| **D-8** (overrides the task text) | Pricing is **per plant, in packages by number of users**. It replaces "named seat/month" | No per-seat price anywhere. Pricing page shows package structure with placeholders, marked "subject to business approval" (doc 03 §5) |
| D-7 | One subscription per whole plant; which logins count is open (#160 UNKNOWN-25) | "Who counts as a user" is a placeholder |
| D-6 | `/trial` moves to its own module; the demo is separate from production data | The public demo is a separate deployment with synthetic data (doc 04); `/trial` is inventoried but not reused |
| D-5 | Payment and AI providers not known | Pricing CTA is "contact"; the demo makes no AI call |
| D-2 | Each new finance connector starts from the customer's sample file | "Other accounting / ERP connectors" is labelled Planned |
| D-3 | Outage continuity = phones on cellular | FAQ answer; printing during an outage stays open (#160 UNKNOWN-24) |

## Files

| # | File | Contents |
|---|---|---|
| 01 | [01-entry-points-inventory.md](01-entry-points-inventory.md) | current public URLs from `src/routes`, API routes, static `public/**`, `src/lib/i18n`; owners; findings F-1…F-5 |
| 02 | [02-page-locale-intent-cta-map.md](02-page-locale-intent-cta-map.md) | surfaces and hosts, URL scheme, page / locale / intent / CTA map, content ownership, CTA registry |
| 03 | [03-wireframes-he-en.md](03-wireframes-he-en.md) | he + en wireframes: frame, home, module page, pricing, demo entry (+ demo states), security, FAQ, contact, sign-in, account recovery, privacy; available / pilot / planned labels |
| 04 | [04-demo-contracts-and-handoff.md](04-demo-contracts-and-handoff.md) | demo start / resume / reset / expire / cleanup contracts, state machine, starter journey, side-effect blocking, validated handoff (locale + starter) preserving the onboarding deadline |
| 05 | [05-funnel-events-analytics.md](05-funnel-events-analytics.md) | funnel, consent tiers, event catalog with owners and dedup, analytics allowlist |
| 06 | [06-technical-seo.md](06-technical-seo.md) | titles, H1, self canonical, reciprocal hreflang, sitemap, robots, languages, mobile / speed / keyboard, noindex for private / demo / staging, launch checklist |
| 07 | [07-search-console-reporting.md](07-search-console-reporting.md) | property, inspection, weekly monitoring, aggregate conversion reporting |
| 08 | [08-test-plan.md](08-test-plan.md) | PS-T01…PS-T25 |
| 09 | [09-content-calendar-month-1.md](09-content-calendar-month-1.md) | first-month content calendar |
| 10 | [10-unknowns-and-approvals.md](10-unknowns-and-approvals.md) | approvals A-1…A-6 for Codex, questions Q-1…Q-5, UNKNOWN-PS-01…14 with owner and verification step |

## Acceptance criteria → where covered

| GF-PLAT-003 acceptance criterion / required item | Covered in |
|---|---|
| Inventory URLs and ownership before choosing a production host | 01 |
| Independently publishable public surface, static / server-rendered HTML, stable `/he/` and `/en/`, manual language switch keeping page context | 02 §1–2, 03 §1, 06 §3 |
| Separate public content, disposable demo sessions, authenticated plant data | 02 §1, 04 §1 |
| Anonymous visits and crawlers never allocate a workspace | 02 §1, 04 §1 rule 2, PS-T20 |
| Explicit POST starts a rate-limited, expiring, isolated synthetic demo with explicit reset and blocked side effects | 04 §3, §7 |
| Starter journey: open a sample WO, record progress, see the changed order | 04 §3.6 |
| Direct factory CTA bypasses the demo | 02 §5 `factory_start`, 04 §6, PS-T02 |
| Conversion carries only locale + validated starter, clean provisioning, original wizard deadline kept on retry | 04 §6, PS-T01, PS-T04 |
| Page / locale / intent / CTA map | 02 §3, §5 |
| Demo start / resume / expiration / cleanup contracts | 04 §3–4 |
| Deduplicated, consent-aware funnel events with owners; no URLs, PII, tokens, order ids or plant names in analytics | 05 |
| Aggregated Search Console data for acquisition | 07 §4 |
| he + en wireframes: home, module page, pricing, demo entry; security, FAQ, contact, sign-in, account recovery, privacy | 03 §3–§10 |
| Available, pilot and planned functions | 03 §2 |
| Pricing unit (re-based by D-8: per plant, packages by user count), prices subject to business approval | 03 §5 |
| Per-language title, heading, self canonical, reciprocal hreflang, crawlable links, public-only sitemap, mobile and keyboard usability | 06 §1–4, PS-T05…T07, T13…T17 |
| Private URLs access-controlled; non-public demo states and staging excluded from indexing | 06 §5, PS-T22 |
| Search Console inspection, indexed-page monitoring, conversion reporting | 07 |
| Google Ads is a separate budget decision | 07 §5, 10 A-5 |
| Required automated tests (journeys, mobile / RTL / LTR, expired demo, duplicate start, cross-session denial, no external effects, crawler zero allocation, canonical / alternate reciprocity, sitemap privacy, analytics allowlist, 30 minutes per language) | 08 |
| Docs-only acquisition and launch plan, bilingual sample copy, technical SEO and measurement checklist, first-month content calendar | 03, 06 §6, 07, 09 |
| Unknowns marked with an owner and a verification step | 10 §3 |
| Conditions requiring architectural approval reported, not decided | 10 §1 |
