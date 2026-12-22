# 09 — First-month content calendar

Weeks are counted from the **launch day** (L), which does not exist yet: it follows the approvals in doc 10 (hostname, labels, claims). Every item is published in **Hebrew and English on the same day**, or not at all (doc 02 §4). Claims are checked against code and labels (doc 03 §2), and the CTO approves product facts before publication (A-4). No paid promotion.

Article URLs: `/{locale}/guides/{slug}` (page_key `guide_<slug>`, intent I, primary CTA `demo_start`, indexed, in the sitemap). They are added to the page map in doc 02 when the first one is approved.

## Week 0 (before L): foundation pages

| Item | Pages | Source of facts | Gate |
|---|---|---|---|
| Core pages | home, modules, 8 module pages, pricing (placeholders until the owner sets packages), demo, start, security, FAQ, contact, sign-in, account recovery, privacy | docs 02–03; #160 docs 03, 13, 22, 23 | PS-T13…T19 green; A-1, A-4 |
| Search Console | property, sitemap, inspection | doc 07 §1–2 | A-1 |

## Weeks 1–4: one guide a week, plus one module-page update

| Week | Guide (he / en working titles) | Search intent | Facts from | Module page improved the same week | CTA |
|---|---|---|---|---|---|
| L+1 | "מה זה MES למפעל דפוס ואריזה, ומה הוא נותן ביום הראשון" / "What an MES does for a print and packaging plant on day one" | I (category) | SKILL.md §6 (floor, stations, pallets); `station.ts` | production | `demo_start` |
| L+2 | "מפקע לשלט משטח: איך עוקבים אחרי כל משטח ברצפה" / "From work order to pallet tag: tracking every pallet on the floor" | I (problem) | pallets, pallet tags (GLOSSARY: "Pallet tag"); print agent (label: pilot) | plant printing | `demo_start` |
| L+3 | "תעודת משלוח דיגיטלית וחתימת לקוח בטלפון" / "Digital delivery notes and customer signatures on the phone" | I / C | delivery notes, `/s/$token` sign flow, driver app (pilot) | delivery notes | `demo_start` |
| L+4 | "חיבור מערכת ייצור להנהלת חשבונות בלי הפתעות: אישור אדם לפני כל שליחה" / "Connecting production to accounting safely: a person approves every send" | C (integration) | Hashavshevet rules (SKILL.md, the owner's approval rule), D-2 (other systems start from a sample file: planned) | accounting connectors | `contact_open` |

Also in month 1:
- **FAQ additions** from real questions in contact forms (topic counts from `contact_submitted`; the text itself stays in the contact handler, never in analytics).
- **Weekly report** (doc 07 §4) every Monday; at L+4, a one-page month summary for the CTO: indexed vs sitemap, top queries per locale, demo starts, first actions, factory starts.
- **Fix week L+2:** anything Search Console flags (canonical, hreflang, CWV) is fixed before new content.

## Rules for every piece

- One page per search intent; no two pages aimed at the same query. A guide targets the problem ("how to track pallets"), the module page targets the product ("pallet tag printing software"), and the guide links to the module page.
- Each guide links to: its module page, the demo, and one other guide. Anchor text describes the target.
- Screenshots come from the **demo** (synthetic data), never from a live plant; no customer name, order number or plant name visible (same rule as analytics).
- No comparison with a named competitor, no claim of certification, no unapproved numbers (setup time, savings). The 30-minute factory opening is **not claimed** until #160 doc 22's release gate is met (30/30 runs, p95 ≤ 25 min).
- Hebrew is written first for Israeli plants and reviewed by a native speaker; English is written for the same intent, not translated word for word (UNKNOWN-PS-11).

## Owners

| Role | Who |
|---|---|
| Drafts (he + en) | Claude, in a public-site session, once the site exists |
| Product-fact review | CTO |
| Commercial claims | the owner (through the CTO) |
| Native review | UNKNOWN-PS-11 |
| Publishing | public-site owner (UNKNOWN-PS-09), after approval |
