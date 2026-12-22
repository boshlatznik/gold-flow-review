# 10 — Unknowns, approvals and open questions

Numbering is local to this folder (`UNKNOWN-PS-…`) so it never collides with #160's register. #160 items are cited by their own ids.

## 1. Approvals needed from Codex (architecture) — not decided in these docs

| Id | Subject (GF-PLAT-003 "conditions requiring architectural approval") | What these docs propose | Who else |
|---|---|---|---|
| **A-1** | **Domain or URL migration** | a new public host `{SITE}` with `/he/` and `/en/` (UNKNOWN-PS-01); later, pointing the app's "Start a trial" link and `/trial` at the new demo entry after D-6 (F-5); a DNS TXT record for Search Console | the owner (domain, DNS) |
| **A-2** | **Cross-boundary identity or data transfer** | none crosses: the handoff carries `locale` + `starter` only (doc 04 §6); the demo has no identity. Finding a plant's sign-in host by e-mail (doc 03 §10) is deferred and would need this approval | — |
| **A-3** | **Production tracking** | tier 0 server aggregates with no identifiers; tier 1 only after consent (doc 05). No tool chosen, no account created | the owner with counsel (UNKNOWN-PS-07) |
| **A-4** | **Publishing commercial claims** | function labels (doc 03 §2), security bullets (doc 03 §7), pricing structure "per plant by number of users" with placeholders (D-8), FAQ answers | CTO (facts), the owner (commercial) |
| **A-5** | **Advertising spend** | none. Google Ads is a separate budget decision | the owner |
| **A-6** | **A change to the onboarding clock** | **none proposed**: the clock still starts at the first wizard load and the handoff never resets it (doc 04 §6). Listed so Codex can confirm | — |

## 2. Questions for Codex

| Id | Question | Default in these docs |
|---|---|---|
| Q-1 | #160 doc 23 §1 allowed pre-filling the factory name on conversion; GF-PLAT-003 says locale + starter only. Which wins? | locale + starter only |
| Q-2 | Should the public site be its own deployable (separate Vercel project / repo folder), or static routes inside the app build? | separate deployable (doc 02 §1, independent publishing) |
| Q-3 | Is a fixed `entry=demo\|direct` value on the handoff link acceptable for funnel split? | no; aggregate estimate only (doc 05 §3) |
| Q-4 | Confirm #160 D-6 proposal: the demo is a separate deployment and no new trial plants are created in the production DB | assumed confirmed |
| Q-5 | Is the starter `production_wo` acceptable for the demo while the WO card is Hebrew-only (`EN_SCREENS` empty)? | English demo limited to translated screens until it is (UNKNOWN-PS-05) |

## 3. UNKNOWN register

| Id | Unknown | Owner | Verification step |
|---|---|---|---|
| UNKNOWN-PS-01 | Production hostname for the public site (domain, `www` or apex) | the owner | the owner names the domain; Codex approves (A-1); DNS ownership shown by the registrar record |
| UNKNOWN-PS-02 | Host and project for the demo deployment | Codex / CTO | design note with the deployment, datastore and env list; PS-T09 env check |
| UNKNOWN-PS-03 | Host of the onboarding wizard (control plane) | Codex | #160 Stage C design |
| UNKNOWN-PS-04 | Whether non-production Vercel deployments already send `X-Robots-Tag: noindex`, and whether `gold-mes.vercel.app` pages are in Google's index today | CTO | `curl -sI` a preview URL and read the header; Search Console URL-prefix property for `{APP}` (or URL Inspection) |
| UNKNOWN-PS-05 | Which demo starter screens are fully translated into English | Claude | list the screens of the starter journey; check each against `EN_SCREENS` and the en book (`i18n-books.test.ts`) |
| UNKNOWN-PS-06 | Analytics tool (first-party collector vs a cookieless hosted tool) | Codex (A-3) | short comparison with data location and retention; no account until approved |
| UNKNOWN-PS-07 | Whether tier-0 counting needs consent, and the banner text, under Israeli privacy law (Amendment 13) and GDPR/ePrivacy; accessibility law requirements | the owner with counsel (#160 UNKNOWN-07) | written legal answer linked on #158 |
| UNKNOWN-PS-08 | Contact form handler: where messages are stored, who reads them, retention | the owner / CTO | decision; must not be the plant app's DB or mailbox flow (`src/lib/mes/mail/**` stays untouched) |
| UNKNOWN-PS-09 | Owner of the public site after launch (content, Search Console, weekly report) | the owner / CTO | named person or session |
| UNKNOWN-PS-10 | Currency and number format of English prices (USD vs ILS; `en-US` vs `en-IL`); VAT wording | the owner | with the package decision (D-8) |
| UNKNOWN-PS-11 | Native-language reviewers for Hebrew and English copy | the owner | named reviewers |
| UNKNOWN-PS-12 | Rights to use `public/film/gold-flow-film.mp4` and any Gold Letter imagery on the product site | the owner | written OK |
| UNKNOWN-PS-13 | Whether `VITE_SHOW_TRIAL` / `VITE_PLANT_SIGNUP` are set on production (shared demo account, F-3) | CTO | read the production env **names and values** in the Vercel dashboard (not by `vercel env pull`, which SKILL.md forbids) |
| UNKNOWN-PS-14 | Package bands (users per package), prices, what is included per package | the owner (D-8: open business decision) | the owner's decision recorded on #158 |
| UNKNOWN-25 (#160) | Which logins count as users | the owner | as in #160 |
| UNKNOWN-22 (#160) | Payment provider (until then pricing CTA = contact) | the owner | as in #160 |
| UNKNOWN-24 (#160) | Printing during a plant internet outage (FAQ answer) | the owner / CTO | as in #160 |
