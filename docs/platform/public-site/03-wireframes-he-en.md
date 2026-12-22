# 03 — Wireframes (Hebrew RTL and English LTR), labels and sample copy

All copy below is **draft sample copy**. Nothing is published until the approvals in doc 10 are given. Prices are **placeholders**: D-8 makes pricing per plant, in packages by number of users, and the amounts are an open business decision.

## 1. Shared frame (every public page)

<div dir="rtl">

```
┌──────────────────────────────────────────────────────────────────────┐
│ [דלג לתוכן]                                                          │
│ GOLD FLOW   מודולים  מחירים  אבטחה  שאלות  צור קשר    English  כניסה │
│                                            [התחלת הדגמה]             │
├──────────────────────────────────────────────────────────────────────┤
│ … תוכן העמוד …                                                       │
├──────────────────────────────────────────────────────────────────────┤
│ GOLD FLOW · מודולים · מחירים · אבטחה · פרטיות · תנאים · צור קשר      │
│ English · ניהול העדפות עוגיות                                        │
└──────────────────────────────────────────────────────────────────────┘
```

</div>

```
┌──────────────────────────────────────────────────────────────────────┐
│ [Skip to content]                                                    │
│ GOLD FLOW   Modules  Pricing  Security  FAQ  Contact   עברית  Sign in │
│                                             [Start a demo]           │
├──────────────────────────────────────────────────────────────────────┤
│ … page content …                                                     │
├──────────────────────────────────────────────────────────────────────┤
│ GOLD FLOW · Modules · Pricing · Security · Privacy · Terms · Contact │
│ עברית · Cookie preferences                                           │
└──────────────────────────────────────────────────────────────────────┘
```

- `<html lang="he" dir="rtl">` or `<html lang="en" dir="ltr">` per page (not on a wrapper, finding F-4). CSS uses logical properties (`margin-inline-start`, `text-align: start`), so one stylesheet serves both directions.
- The language link is `<a href="/en/pricing" hreflang="en" lang="en">English</a>`: a real link that swaps the locale segment only (doc 02 §2). It shows the other language's name in that language.
- **Phone (360 px):** the menu collapses into a `<button aria-expanded>` with the same links. The primary CTA stays visible in the header. No horizontal scroll. Tap targets ≥ 44 × 44 px (the app's `min-h-11` / `min-h-12`).
- **Keyboard:** "skip to content" is the first focus stop; focus is always visible; the menu closes on `Esc` and returns focus to its button; no focus trap outside dialogs.
- The cookie banner appears only if the analytics decision needs consent (doc 05 §2). It has "Accept" and "Reject" as equal buttons, and the page works fully with either.

## 2. Function labels: available / pilot / planned

A label describes what **a new customer** can get, not what Gold Letter's plant runs.

| Label | he | en | Rule: may be shown only if |
|---|---|---|---|
| **available** | זמין | Available | a new customer can turn it on today through the supported onboarding (#160 doc 22) **or** a documented assisted setup, with English UI where the English page shows it, and support exists |
| **pilot** | בפיילוט | Pilot | it runs in production at the reference plant, and a new customer can join only as a pilot with assisted setup. The page says "in pilot" next to the claim |
| **planned** | מתוכנן | Planned | designed or in progress, not usable. The page never shows a date unless the CTO approves it |

**Proposed initial labels** (from `main` at `9f4c900`; **needs Codex + CTO approval, A-4**). Self-service onboarding (#160 doc 22) is not built, so nothing is "available" yet:

| Function | Code today | Proposed label | Why not higher |
|---|---|---|---|
| Work orders, floor, stations, pallets | `src/lib/mes/api/station.ts`, `workorder.ts`, `release.ts` | pilot | no self-service onboarding; manager screens Hebrew-only (`EN_SCREENS` empty) |
| Quotes and packaging pricing, dies | `api/quote*`, `pack-pricing.server.ts`, `dies.ts` | pilot | as above |
| Delivery notes, digital signature, driver app | `api/delivery*.ts`, `/s/$token`, `api/driver` | pilot | driver app is a separate repository |
| Dispatch and truck planning (LOGIX) | `logix*.ts`, `/dispatch` | pilot | phase 2 is behind `logix_ops`, blocks still off |
| Purchasing and goods receipt | `src/modules/purchasing/**` | pilot | receipt needs a Hashavshevet PO (CONFLICT-11 in #160) |
| Order intake from e-mail | `src/lib/mes/mail/**` | pilot | per-plant Gmail setup is manual |
| Hashavshevet connector | `api/hash-*`, `public/hashavshevet/*` | pilot | agent on the plant server; D-2: each new finance connector starts from the customer's sample file |
| Other accounting / ERP connectors | — | planned | D-2 |
| Pallet tag and document printing (print agent) | `api/print-agent`, `public/print-agent` | pilot | agent install is manual (#160 doc 10) |
| Self-service factory opening (30 minutes) | — | planned | #160 doc 22, Stage C |
| Several plants under one account | — | planned | #160 CONFLICT-02, UNKNOWN-03 |
| English manager screens | `screen-lang.ts` | planned | `EN_SCREENS` is empty |

## 3. Home

<div dir="rtl">

```
┌─ /he/ ───────────────────────────────────────────────────────────────┐
│ H1: ניהול רצפת הייצור של מפעל דפוס ואריזה — מהזמנה ועד תעודת משלוח  │
│ פקע, תחנות, משטחים, תעודות משלוח וחתימת לקוח. בטלפון, ברצפה ובמשרד.   │
│ [התחלת הדגמה]   [פתיחת מפעל]                                         │
│ ההדגמה רצה על נתוני דוגמה בלבד. בלי כרטיס אשראי.                     │
├──────────────────────────────────────────────────────────────────────┤
│ איך זה עובד                                                          │
│  1 הזמנה נכנסת   2 פקע יוצאת לרצפה   3 עובדים מדווחים מהטלפון        │
│  4 משטח מקבל שלט   5 תעודת משלוח וחתימה                              │
├──────────────────────────────────────────────────────────────────────┤
│ מודולים                                                              │
│ [ייצור · בפיילוט] [הצעות מחיר ומבלטים · בפיילוט] [תעודות משלוח · בפיילוט]│
│ [הפצה · בפיילוט] [רכש · בפיילוט] [חשבשבת · בפיילוט] [ERP נוספים · מתוכנן]│
│                                          [לכל המודולים ←]           │
├──────────────────────────────────────────────────────────────────────┤
│ מפעל אחד, מנוי אחד — המחיר לפי מספר המשתמשים במפעל  [למחירים ←]      │
│ הנתונים של כל מפעל נפרדים  [על האבטחה ←]                            │
│ [התחלת הדגמה]                                                        │
└──────────────────────────────────────────────────────────────────────┘
```

</div>

```
┌─ /en/ ───────────────────────────────────────────────────────────────┐
│ H1: Shop-floor management for print and packaging plants,            │
│     from order to delivery note                                      │
│ Work orders, stations, pallets, delivery notes and customer          │
│ signatures. On the phone, on the floor and in the office.            │
│ [Start a demo]   [Open a factory]                                    │
│ The demo runs on sample data only. No credit card.                   │
├──────────────────────────────────────────────────────────────────────┤
│ How it works                                                         │
│  1 Order arrives  2 WO released to the floor  3 Workers report       │
│  from the phone  4 Pallet tag printed  5 Delivery note and signature │
├──────────────────────────────────────────────────────────────────────┤
│ Modules                                                              │
│ [Production · Pilot] [Quotes & dies · Pilot] [Delivery notes · Pilot]│
│ [Dispatch · Pilot] [Purchasing · Pilot] [Hashavshevet · Pilot]       │
│ [Other ERPs · Planned]                       [All modules →]         │
├──────────────────────────────────────────────────────────────────────┤
│ One factory, one subscription, priced by the plant's number of users │
│ [Pricing →]   Each plant's data is kept apart [Security →]           │
│ Manager screens in the product are in Hebrew today; English is       │
│ Planned. Worker screens: Hebrew, English, Thai, Hindi.               │
│ [Start a demo]                                                       │
└──────────────────────────────────────────────────────────────────────┘
```

Title tags: he `GOLD FLOW · מערכת ניהול ייצור למפעלי דפוס ואריזה`; en `GOLD FLOW · Shop-floor management for print & packaging`.

## 4. Module page (template; example: production)

<div dir="rtl">

```
┌─ /he/modules/production ─────────────────────────────────────────────┐
│ מודולים › ייצור                                     [בפיילוט]        │
│ H1: מעקב פקע מהשחרור לרצפה ועד המשטח האחרון                          │
│ מה זה עושה                                                           │
│  • תור לכל תחנה, התחלה, ספירה, פסולה וסיום מהטלפון        [בפיילוט]  │
│  • שלט משטח לכל משטח                                      [בפיילוט]  │
│  • מסלול הפקע כתרשים זרימה                                [בפיילוט]  │
│  • מסכי מנהל באנגלית                                      [מתוכנן]   │
│ למי זה מתאים: מפעלי דפוס, קרטון ותוויות                              │
│ דורש: ליבה. עובד טוב עם: תעודות משלוח, הדפסה במפעל                    │
│ [לנסות בהדגמה: לפתוח פקע לדוגמה ולדווח כמות]    [פתיחת מפעל]          │
│ שאלות נפוצות על המודול (3)                                          │
└──────────────────────────────────────────────────────────────────────┘
```

</div>

```
┌─ /en/modules/production ─────────────────────────────────────────────┐
│ Modules › Production                                     [Pilot]     │
│ H1: Track every work order from release to the last pallet           │
│ What it does                                                         │
│  • A queue per station; start, count, scrap and finish from a phone  │
│    [Pilot]                                                           │
│  • A pallet tag for every pallet                          [Pilot]    │
│  • The WO route as a flow chart                           [Pilot]    │
│  • English manager screens                                [Planned]  │
│ Who it is for: print, carton and label plants                        │
│ Requires: Core. Works well with: Delivery notes, Plant printing      │
│ [Try it in the demo: open a sample WO and record a quantity]         │
│ [Open a factory]                                                     │
│ Module FAQ (3)                                                       │
└──────────────────────────────────────────────────────────────────────┘
```

"Requires / works well with" comes from the module manifest (`requiredModules` / `optionalModules`, GF-PLAT-004 resolver), not hand-written text.

## 5. Pricing: packages by number of users (D-8)

No per-seat price, no "per user per month" price, no amount at all until the owner approves the bands and prices. The page is built so the approved table drops in without a layout change.

<div dir="rtl">

```
┌─ /he/pricing ────────────────────────────────────────────────────────┐
│ H1: מחיר אחד למפעל, לפי מספר המשתמשים                                │
│ מנוי אחד לכל המפעל. החבילה נקבעת לפי מספר המשתמשים במפעל.            │
│ ┌──────────────┬──────────────┬──────────────┬──────────────┐        │
│ │ חבילה [א]    │ חבילה [ב]    │ חבילה [ג]    │ מפעל גדול    │        │
│ │ עד [N1]      │ [N1+1]–[N2]  │ [N2+1]–[N3]  │ מעל [N3]     │        │
│ │ משתמשים      │ משתמשים      │ משתמשים      │ משתמשים      │        │
│ │ [מחיר]/חודש  │ [מחיר]/חודש  │ [מחיר]/חודש  │ בהצעה        │        │
│ │ לכל המפעל    │ לכל המפעל    │ לכל המפעל    │              │        │
│ └──────────────┴──────────────┴──────────────┴──────────────┘        │
│ ⚠ המחירים והחבילות כפופים לאישור עסקי ואינם הצעה.                    │
│ מי נחשב משתמש: [ייקבע — UNKNOWN-25]                                  │
│ מה כלול: המודולים שבחרתם · עדכונים · תמיכה בעברית ובאנגלית            │
│ לפני כל תשלום תראו: מספר משתמשים, חבילה, סכום חודשי, מטבע ותאריך     │
│ התחלה. ביטול מתוארך, בסוף תקופה.                                     │
│ [צור קשר לקבלת הצעה]   [התחלת הדגמה]                                 │
└──────────────────────────────────────────────────────────────────────┘
```

</div>

```
┌─ /en/pricing ────────────────────────────────────────────────────────┐
│ H1: One price per factory, set by its number of users                │
│ One subscription covers the whole plant. The package depends on how  │
│ many users the plant has.                                            │
│ ┌──────────────┬──────────────┬──────────────┬──────────────┐        │
│ │ Package [A]  │ Package [B]  │ Package [C]  │ Large plant  │        │
│ │ up to [N1]   │ [N1+1]–[N2]  │ [N2+1]–[N3]  │ over [N3]    │        │
│ │ users        │ users        │ users        │ users        │        │
│ │ [price]/month│ [price]/month│ [price]/month│ Quote        │        │
│ │ whole plant  │ whole plant  │ whole plant  │              │        │
│ └──────────────┴──────────────┴──────────────┴──────────────┘        │
│ ⚠ Packages and prices are subject to business approval and are not  │
│   an offer.                                                          │
│ Who counts as a user: [to be decided, UNKNOWN-25]                    │
│ Before any payment you see: user count, package, monthly total,      │
│ currency and start date. Cancellation is dated, at period end.       │
│ [Contact us for a quote]   [Start a demo]                            │
└──────────────────────────────────────────────────────────────────────┘
```

- `[A]`…`[N3]`, `[price]`, currency and VAT wording are placeholders. The build refuses to publish the pricing page while any placeholder remains (test PS-T19, doc 08).
- Primary CTA is **contact** (no hosted checkout exists; payment provider UNKNOWN-22 in #160).
- The "before any payment you see" list repeats #160 doc 23 §3, re-based from seats to the user count (D-7/D-8).

## 6. Demo entry

<div dir="rtl">

```
┌─ /he/demo ───────────────────────────────────────────────────────────┐
│ H1: לנסות את GOLD FLOW על מפעל לדוגמה                                │
│ מה תעשו (כ־5 דקות): 1 לפתוח פקע לדוגמה  2 לדווח כמות בתחנה          │
│ 3 לראות את ההזמנה מתעדכנת                                            │
│ ■ זו הדגמה. כל הנתונים מומצאים. אין הדפסות, מיילים או חיבור          │
│   לחשבשבת. ההדגמה נמחקת אחרי [14] ימים.                              │
│ <form method="post" action="{DEMO}/demo/v1/sessions">                │
│   [התחלת הדגמה]                                                      │
│ </form>                                                              │
│ כבר התחלתם? [להמשיך את ההדגמה]                                       │
│ רוצים להתחיל עם המפעל שלכם? [פתיחת מפעל] — בלי הדגמה                │
└──────────────────────────────────────────────────────────────────────┘
```

</div>

```
┌─ /en/demo ───────────────────────────────────────────────────────────┐
│ H1: Try GOLD FLOW on a sample factory                                │
│ What you will do (about 5 minutes): 1 Open a sample WO               │
│ 2 Record a quantity at a station  3 See the order update             │
│ ■ This is a demo. All data is made up. No printing, e-mail or        │
│   accounting connection. The demo is deleted after [14] days.        │
│ <form method="post" action="{DEMO}/demo/v1/sessions">                │
│   [Start the demo]                                                   │
│ </form>                                                              │
│ Already started? [Continue the demo]                                 │
│ Want to start with your own factory? [Open a factory] (skips the demo)│
└──────────────────────────────────────────────────────────────────────┘
```

**Demo states** (shown on `{DEMO}`, all `noindex`):

| State | he | en |
|---|---|---|
| starting | מכינים את מפעל הדוגמה… | Preparing the sample factory… |
| running (banner on every demo screen, cannot be closed) | הדגמה · נתונים מומצאים · [איפוס] [פתיחת המפעל שלי] | Demo · made-up data · [Reset] [Open my factory] |
| rate limited | יותר מדי הדגמות נפתחו מהרשת הזו. נסו שוב בעוד [שעה]. | Too many demos were started from this network. Try again in [an hour]. |
| capacity | אין כרגע מקום להדגמה חדשה. נסו שוב בעוד כמה דקות, או [פתחו מפעל]. | No room for a new demo right now. Try again in a few minutes, or [open a factory]. |
| expired | ההדגמה הסתיימה ונמחקה. [הדגמה חדשה] | This demo has ended and was deleted. [New demo] |
| not yours / unknown | לא מצאנו הדגמה פעילה בדפדפן הזה. [הדגמה חדשה] | No active demo in this browser. [New demo] |
| reset done | ההדגמה אופסה לנתוני הדוגמה. הזמן שנותר לא השתנה. | The demo was reset to the sample data. The time left did not change. |

## 7. Security

<div dir="rtl">

```
┌─ /he/security ───────────────────────────────────────────────────────┐
│ H1: הנתונים של המפעל שלכם נשארים שלכם                                │
│ • כל מפעל רואה רק את הנתונים שלו. נבדק בבדיקות אוטומטיות בכל שינוי.  │
│ • ההדגמה רצה על שרת ונתונים נפרדים, עם נתונים מומצאים בלבד.          │
│ • גיבוי יומי ושחזור שנבדק. [פרטים: יעדי שחזור — טעון אישור]          │
│ • שום דבר לא נשלח לחשבשבת בלי אישור אדם.                             │
│ • סוכן ההדפסה במפעל מתקין רק מי שמנהל את המחשב.                       │
│ • תמיכה ניגשת למפעל רק באישור הבעלים ולזמן מוגבל.          [מתוכנן]   │
│ [מדיניות פרטיות]  [שאלה על אבטחה? צור קשר]                           │
└──────────────────────────────────────────────────────────────────────┘
```

</div>

```
┌─ /en/security ───────────────────────────────────────────────────────┐
│ H1: Your plant's data stays yours                                    │
│ • Each plant sees only its own data, checked by automated tests on   │
│   every change.                                                      │
│ • The demo runs on a separate server and datastore, with made-up     │
│   data only.                                                         │
│ • Daily backups and a tested restore. [Details: recovery targets,    │
│   pending approval]                                                  │
│ • Nothing is sent to Hashavshevet without a person's approval.       │
│ • The plant's print agent is installed only by whoever runs that PC. │
│ • Support reaches a plant only with the owner's approval and for a   │
│   limited time.                                              [Planned]│
│ [Privacy policy]   [Security question? Contact us]                   │
└──────────────────────────────────────────────────────────────────────┘
```

Every bullet is a security claim (approval A-4). Each one cites its evidence in the content file: isolation tests (`_test/db/trial-isolation.test.ts`, #160 AT-01), backup workflow (`.github/workflows/backup.yml`, `restore.yml`), Hashavshevet approval (SKILL.md, the owner's rule), the support-access design (#160 ADR-001 §5, not built → Planned). No certification is claimed (none exists).

## 8. FAQ

<div dir="rtl">

```
┌─ /he/faq ────────────────────────────────────────────────────────────┐
│ H1: שאלות נפוצות                                                     │
│ ▸ האם צריך להתקין משהו?                                              │
│   לא לעבודה במסכים: הם בדפדפן ובטלפון. הדפסת שלטים במפעל דורשת סוכן  │
│   הדפסה על מחשב אחד במפעל.                                           │
│ ▸ מה קורה אם האינטרנט במפעל נופל?                                    │
│   העובדים ממשיכים מהטלפון בסלולרי. הדפסה בזמן נפילה: [פתוח, UNKNOWN-24]│
│ ▸ איך נקבע המחיר?  לפי מספר המשתמשים במפעל. [למחירים]                │
│ ▸ האם ההדגמה משתמשת בנתונים שלי?  לא. נתוני דוגמה בלבד.              │
│ ▸ אפשר לעבור מההדגמה למפעל אמיתי?  כן. נפתח מפעל חדש ונקי; שום דבר   │
│   מההדגמה לא מועתק.                                                  │
│ ▸ באילו שפות?  מסכי העובדים: עברית, אנגלית, תאית, הינדי. מסכי המנהל: │
│   עברית; אנגלית מתוכננת.                                             │
└──────────────────────────────────────────────────────────────────────┘
```

</div>

```
┌─ /en/faq ────────────────────────────────────────────────────────────┐
│ H1: Frequently asked questions                                       │
│ ▸ Do I need to install anything?                                     │
│   Not for the screens: they run in the browser and on phones.        │
│   Printing tags in the plant needs a print agent on one plant PC.    │
│ ▸ What if the plant's internet goes down?                            │
│   Workers carry on from their phones on cellular. Printing during an │
│   outage: [open, UNKNOWN-24]                                         │
│ ▸ How is the price set?  By the plant's number of users. [Pricing]   │
│ ▸ Does the demo use my data?  No. Sample data only.                  │
│ ▸ Can I move from the demo to a real factory?  Yes. A new, clean     │
│   factory is opened; nothing from the demo is copied.                │
│ ▸ Which languages?  Worker screens: Hebrew, English, Thai, Hindi.    │
│   Manager screens: Hebrew; English is planned.                       │
└──────────────────────────────────────────────────────────────────────┘
```

Each answer is a `<details><summary>` (keyboard-operable without script). The whole FAQ text is in the HTML, so it is crawlable.

## 9. Contact

<div dir="rtl">

```
┌─ /he/contact ────────────────────────────────────────────────────────┐
│ H1: צור קשר                                                          │
│ שם [__________]   אימייל [__________]   טלפון (לא חובה) [______]      │
│ שם המפעל (לא חובה) [__________]                                      │
│ במה אפשר לעזור?  (•) הצעת מחיר  ( ) הדגמה מודרכת  ( ) אבטחה  ( ) אחר  │
│ הודעה [______________________________]                               │
│ השימוש בפרטים: רק כדי לחזור אליכם. [מדיניות פרטיות]                  │
│ [ ] אשמח לקבל עדכונים (לא חובה, תיבה נפרדת)                          │
│                                                        [שליחה]       │
│ ✓ קיבלנו. נחזור אליכם בתוך [יום עסקים].                              │
└──────────────────────────────────────────────────────────────────────┘
```

</div>

```
┌─ /en/contact ────────────────────────────────────────────────────────┐
│ H1: Contact us                                                       │
│ Name [__________]  E-mail [__________]  Phone (optional) [______]    │
│ Factory name (optional) [__________]                                 │
│ How can we help?  (•) Quote  ( ) Guided demo  ( ) Security  ( ) Other│
│ Message [______________________________]                             │
│ We use these details only to reply to you. [Privacy policy]          │
│ [ ] Send me product updates (optional, separate box)                 │
│                                                          [Send]      │
│ ✓ Received. We will reply within [one business day].                 │
└──────────────────────────────────────────────────────────────────────┘
```

- Works without JavaScript: a plain POST, then a `303` to `/x/contact/sent`, a `noindex` page outside the sitemap (no query string needed).
- The message is PII: it goes to the contact handler (UNKNOWN-PS-08), **never into analytics**. The only analytics event is `contact_submitted` with `topic` (enum) and `locale`.
- Abuse protection: a honeypot field and a bot check, like the trial's BotID (`src/lib/auth/bot-check.server.ts`).
- Marketing consent is a separate unticked box, like the trial today (`api/trial.ts` stores the shown privacy version and the mailing consent separately).

## 10. Sign-in, account recovery and privacy

<div dir="rtl">

```
┌─ /he/sign-in ────────────────────────────────────────────────────────┐
│ H1: כניסה ל־GOLD FLOW                                                │
│ [כניסה למפעל שלי]  → {APP}/login                                     │
│ עובדים בתחנה נכנסים מאותו מסך עם שם משתמש.                           │
│ באמצע הדגמה? [להמשיך את ההדגמה] → {DEMO}/                            │
│ שכחתם סיסמה? [שחזור חשבון]                                           │
└──────────────────────────────────────────────────────────────────────┘
┌─ /he/account-recovery ───────────────────────────────────────────────┐
│ H1: שחזור גישה לחשבון                                                │
│ מנהלים (אימייל): במסך הכניסה בחרו "שכחתי סיסמה", ונשלח קישור לאימייל.│
│   [למסך הכניסה] → {APP}/login                                       │
│ עובדים (שם משתמש): מנהל המפעל מאפס את הסיסמה בניהול ← אנשים.         │
│ אין גישה לאימייל? [צור קשר] — לא נשנה פרטי כניסה בלי אימות מול בעלי   │
│ המפעל.                                                               │
└──────────────────────────────────────────────────────────────────────┘
┌─ /he/privacy ────────────────────────────────────────────────────────┐
│ H1: מדיניות פרטיות                                                   │
│ מי אנחנו · מה נאסף באתר (העדפת שפה, בחירת עוגיות, טופס יצירת קשר) ·  │
│ מה נאסף בהדגמה (שום פרט אישי; עוגיית הדגמה בלבד) · מה נאסף במפעל     │
│ (לפי הסכם המפעל) · מדידה באתר (רק לפי הבחירה שלכם) · שמירה ומחיקה ·   │
│ הזכויות שלכם · יצירת קשר                                            │
│ גרסה [v1] · תאריך [__]                                               │
└──────────────────────────────────────────────────────────────────────┘
```

</div>

```
┌─ /en/sign-in ────────────────────────────────────────────────────────┐
│ H1: Sign in to GOLD FLOW                                             │
│ [Sign in to my factory] → {APP}/login                                │
│ Station workers sign in on the same screen with a user name.         │
│ In the middle of a demo? [Continue the demo] → {DEMO}/               │
│ Forgot your password? [Account recovery]                             │
└──────────────────────────────────────────────────────────────────────┘
┌─ /en/account-recovery ───────────────────────────────────────────────┐
│ H1: Recover access to your account                                   │
│ Managers (e-mail): on the sign-in screen choose "Forgot password";   │
│   we e-mail a link.  [To sign-in] → {APP}/login                      │
│ Workers (user name): the plant manager resets the password in        │
│   Manage → People.                                                   │
│ No access to your e-mail? [Contact us]. We never change sign-in      │
│ details without checking with the plant's owner.                     │
└──────────────────────────────────────────────────────────────────────┘
┌─ /en/privacy ────────────────────────────────────────────────────────┐
│ H1: Privacy policy                                                   │
│ Who we are · What the site collects (language preference, cookie     │
│ choice, contact form) · What the demo collects (no personal details; │
│ a demo cookie only) · What the factory app collects (per the plant's │
│ agreement) · Site measurement (only as you choose) · Retention and   │
│ deletion · Your rights · Contact                                     │
│ Version [v1] · Date [__]                                             │
└──────────────────────────────────────────────────────────────────────┘
```

- **No password field on the public site.** Sign-in and recovery happen only on `{APP}`, so the public site never handles credentials and needs no session.
- With several plant hosts later (#160 doc 05, Topology 1), "Sign in to my factory" needs a way to find the plant's host. Finding it by e-mail is a cross-boundary identity lookup (approval A-2, UNKNOWN-03 in #160). Until then, one link to `{APP}/login`.
- The worker-recovery path matches today's app: workers have user names, not e-mail (`login.tsx`, `workerEmail`); a manager resets another user's password with `resetPassword` (`src/lib/mes/api/people.ts:333`) on the `people` tab (`MANAGE_TABS`, `rules/roles.ts:186`).
- Privacy text is drafted from the trial's notice (`/trial/privacy`) and #160 doc 13. Final text: the owner with counsel (UNKNOWN-07 in #160).

## 11. Terms and 404

`/x/terms`: a placeholder page until counsel provides terms; not linked from the footer until it exists (no empty legal page in the index).
`404` (he: "הדף לא נמצא. [לדף הבית]", en: "Page not found. [Home]"), in the locale of the path prefix; status `404`, `noindex`.
