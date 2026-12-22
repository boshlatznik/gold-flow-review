# Signing delivery notes by WhatsApp (customers) + one 3/4 signing pad everywhere

**Owner's words (the owner, 2.12.2026):** "Also an option to sign delivery notes by WhatsApp, for customers. The customer card is marked 'signs by WhatsApp'. In the office you can sign several notes together. When the customer opens the signing page, they see all their notes. There is an option for a partial quantity, and every function that's needed. The signing pad on every screen becomes 3/4 of the phone screen, in the driver app too, and everywhere you can sign."

**Status:** approved by the CTO 2.12 (answers in §14). Phase 2 builds stages A, B, C, one PR at a time.

**Hard rules (every stage):**
- Sending to a customer is **sending outside**. A per-plant master switch, **OFF by default**, plus the per-customer flag. Nothing is sent until the owner turns the plant switch on. With the switch off the screens exist, links can't be created, and the office button says why.
- WhatsApp goes **only through the shared sending layer of PR #334** (`queueWaText` in `wa/`, over the meals relay `meal_wa_jobs`). No second queue, no second worker, no worker change.
- A partial quantity uses **today's difference flow** (gap at signing / LOGIX partial, §6). Nothing here writes Hashavshevet.
- No real phone numbers or customer names in git, tests, sketches or logs (screens and logs show `•••• 1234`).
- One additive migration; its number is checked against `main` and every open PR when it lands (today: main ends at 0326, #334 claims 0327 → expected **0328**). That PR is not self-merged: `ready … migration 0328`.

## 1. What exists today (and is reused)

| Piece | Where | Reused for |
|---|---|---|
| Sign link per note, and the shared link for several notes (`delivery_sign_links`, `token_hash`, `batch_hash`, 72 h, only the hash stored, burnt on signing not on opening) | migrations 0190, `api/sign-link.ts`, `/s/<token>`, tests `sign-link`, `sign-many` | the closing code: `closeByLink` → `afterSigned`, `publicNote` (no prices, no internal fields), `signLinkDoc` (open the note itself), `reportLinkProblem` |
| Several notes, one signature, one customer, ≤ 20 (`rules/sign-many.ts`) | warehouse `/ship-sign`, driver `queries` | same rule: one link = one customer; each note its own row, same PNG |
| POD storage in Blob (`pod-store.server` `storePod` / `discardPod`), undo (`undoSignature`) | tests `pod-store`, `pod-undo` | the signature image; "ביטול קבלה" undoes one note as today |
| Gap at signing (`deliveries.pod_gaps`) and LOGIX partial (`delivered_qty`, `applyPartial`, `PARTIAL_REASONS`, switch `truck_settings.logix_partial`) | `driver-app.server.ts`, `logix-partial.server.ts` | partial quantity from the customer page, §6 |
| Auto mail on issue (`customers.notes_auto_mail`, `api/note-auto-mail.server.ts`, `createBatchLink`) | 0206 | the hook point on issue; WhatsApp is a second channel next to it |
| Customer contacts (`customer_contacts`: name, role, email, phone) | 0070, 0122 | the signers (several per customer) |
| WhatsApp sending layer (`queueWaText`, `israeliMobile` → `972…@c.us`, `idem`, `dry_run`, daily cap, log) | PR #334 (spec), meals relay (0312, 0319) | the only way a message leaves |
| Signature pads (canvas 700×260 shown `h-40`) | `/s/$token`, `components/sign-notes.tsx` (`/ship-sign`), `/supplier-sign/$id`; driver app native pad (`D.sign`) | replaced by one shared `SignPad`, §9 |
| Signature cleaning (`rules/signature-clean.ts`) | test `signature-clean` | not applied to PODs (a POD is kept as drawn); only the export size rules, §9 |

## 2. Customer card — "חותם בוואטסאפ"

In both places the card is edited (`customer-intake-page.tsx` and the delivery-places window `CustomerSitesDialog`), under the existing "שליחת תעודת משלוח אוטומטית במייל" box (sketch `desktop-card.png`):

- **"חותם בוואטסאפ"** (`customers.notes_wa_sign`). Turning it on opens the signers list. Refused on the server without at least one signer with a valid Israeli mobile.
- **Signers** (several per customer): rows of `customer_contacts` with the new flag `wa_signer`: name, role, mobile. Add, edit, remove, and "שליחת ניסיון" per row (one test message, like #285, only when the plant switch is on).
- **When to send** (`customers.notes_wa_when`): `issue` — automatically when a note is issued (default when the box is turned on), or `manual` — only from the office button.
- **Who gets it on issue:** all the customer's signers (default) or the ones ticked "מקבל בהנפקה".
- A signer row shows its history line: "קישור אחרון נשלח 02.12 10:42 · נפתח 10:50 · חתם על 3".
- Removing a signer, changing their phone, or turning the box off **revokes their live links at once**.
- The plant switch off: the box can be set, with the line "השליחה ללקוחות כבויה במפעל — לא יישלח דבר עד שהבעלים מפעיל".

Foreign customers: same box; only Israeli mobiles in stage A (`israeliMobile`), a foreign number is refused with the reason (stage B: international numbers, after the owner).

## 3. The message (sketch `wa-message.png`)

One message per signer, in the customer's note language (he / en; th / hi don't apply to customers), from the plant's WhatsApp number through `queueWaText`:

```
אות הזהב · תעודות משלוח לחתימה
שלום <signer name>, ממתינות לחתימתך 3 תעודות של <customer>:
M00231/26 · M00232/26 · M00235/26
לצפייה וחתימה (אפשר על כולן בחתימה אחת):
https://gold-mes.vercel.app/w/<token>
הקישור בתוקף עד 05.12 10:42. לא ביקשת? אפשר להתעלם.
```

- **One link per signer**, which opens **all the customer's notes that are open for signing** (not only the ones in this message). The message lists at most 5 numbers + "ועוד N".
- **Batching on issue:** notes of one customer issued within 10 minutes go as one message (a tick waits 10 minutes after the last issue of that customer; the plant can set 0–60). Each new message revokes that signer's previous live link (one live link per signer).
- **Never sent** for a draft, cancelled, charge, H record, a note already signed, or a customer without the flag. A failed send never stops the issue; the note's history says "השליחה בוואטסאפ נכשלה: …".
- **Quiet hours** for customers: no automatic send 20:00–07:00 and on Shabbat/holidays (same calendar as meals); held and sent at 07:00. A send by the office button goes at once, but asks first inside quiet hours.
- **Caps:** per signer at most 3 automatic messages a day (more notes just wait in the same link); the plant's daily WhatsApp cap (#334) counts these too.
- Opt-out: a reply "הסר" / "stop" is not read in stage A (no reply reading for customers); the office can turn a signer off. Every message ends with "לא ביקשת? אפשר להתעלם".
- The link carries only the token; the message carries no prices and no quantities.

## 4. The customer page `/w/<token>` (sketches `page-list.png`, `page-note.png`, `page-pad.png`, `page-done.png`)

No sign-in, Hebrew RTL (English for a customer whose notes are in English), the app's look, no menu, `noindex`, no prices. Built from the `/s/<token>` page (same `publicNote`, same `signLinkDoc` for "פתיחת התעודה").

### 4.1 The list
- Header: the plant's logo, "<customer> · תעודות לחתימה", and "נשלח ל־<signer name> · •••• 1234".
- **Every issued, unsigned note of this customer** (live query each time, not the notes of the message), newest first, at most 50 and at most 60 days old (older ones: "יש תעודות ישנות יותר — פנו לאות הזהב"). Each card: number (opens the note itself), date, ship-to, lines count, pallets, and the line of what was changed on it in this page ("כמות חלקית בשורה 2").
- **Per note "חתום"** — opens that note's detail (4.2) and then the pad for it alone.
- **Multi-select:** a checkbox per card, "סימון הכל", and a sticky bar "חתימה על 3 תעודות" → one name + one signature for all the ticked notes.
- Already signed in this link (or elsewhere) show greyed at the bottom "נחתמו" with who and when, for 24 hours.
- "יש בעיה" — the existing problem report (task to the office), per note or for the list.

### 4.2 A note's detail (partial quantity)
- The note's lines: item, description, quantity sent (as printed).
- **Per line "קיבלתי כמות אחרת"** opens: quantity received (0 … sent; more than sent is refused: "לא ניתן לקבל יותר ממה שנשלח"), reason — **חסר / פגום / סירוב** (short / damaged / refused), and an optional photo (Blob, `pod_photos`, like the driver's).
- A **note field** for the whole note (≤ 500 chars) — stored on the note's history and shown on the note screen.
- A line changed shows "התקבלו 1,800 מתוך 2,000 · חסר". "ביטול השינוי" returns it to the full quantity.
- All lines 0 = "לא התקבל כלל" — the note isn't signed; it becomes a problem report with the reason (the office decides), the same as the driver's "לא נמסר" is not a partial.
- A note with a change can be signed alone or inside a multi-select (unlike the driver's list, which refuses gaps in a list — here every note's lines are on screen, so the rule is not needed). The confirm line says it: "3 תעודות, באחת מהן כמות חלקית".

### 4.3 Signing
- **Signer's name:** pre-filled with the signer of the link, editable (a colleague can sign); both are stored (`pod_signer` = the typed name, the link's signer and phone in the audit).
- The **3/4 pad** (§9) opens full screen; the confirm text above it: "אני מאשר/ת קבלת הסחורה לפי N התעודות שסומנו, בכמויות שרשמתי. נשמרים שם, חתימה, זמן ופרטי המכשיר."
- **Done screen:** "תודה, נרשמה קבלה של 3 תעודות" with the numbers, the partial lines listed, "אפשר לסגור את הדף". If notes are still open: "נותרו 2 תעודות פתוחות — חזרה לרשימה".

### 4.4 What signing does (the same POD as the driver's)
Per note, inside one transaction, all or nothing for the ticked notes (as the warehouse path; a note closed elsewhere in between is named and nothing is signed, the page reloads the list):
- `pod_name = 'חתימה בוואטסאפ · <name>'`, `pod_mime`, `pod_data` = the Blob ref (`storePod` before the transaction, `discardPod` on failure — as `signByLink`), `pod_signer`, `pod_signed_at`, **`pod_method = 'whatsapp'`**, `status = 'shipped'`, `shipped_by_name = 'וואטסאפ ללקוח'`, `pod_gaps` / partial per §6.
- A `delivery_events` row "נחתמה בוואטסאפ ע״י <name> · •••• 1234 (חתימה אחת על N תעודות)", then `afterSigned` → jobs, movements, `pod_closed_wos`, exactly as `closeByLink`.
- The note screen shows "נחתם בוואטסאפ · <name> · •••• 1234 · <time>", marked like a link signature (the weakest proof: no location). "ביטול קבלה" undoes one note as today (`undoSignature`, which also undoes the partial fixes).
- `pod_method = 'whatsapp'` is a real POD for the LOGIX Hashavshevet gate (like `link`); no change to the gate's SQL other than accepting the new value, and the gate test is extended.

## 5. The office (sketch `desktop-send.png`)

- **/ship, selection bar:** "שליחה לחתימה בוואטסאפ" for one or more notes (next to "שליחה במייל"). The window groups by customer (one customer per message): per customer, its signers with checkboxes (from the card), the notes ticked, a preview of the message, and "שליחה". A customer without the flag or without signers: the row says so and offers "פתיחת הכרטיס". A note already sent in the last hour needs "לשלוח שוב".
- **Resend:** "שליחה שוב" on the note and on the signer row: a new link, the old one revoked, at most once per 10 minutes per signer.
- **Revoke:** "ביטול הקישור" per signer; "ביטול כל הקישורים של הלקוח".
- **Who signed, when, from which number:** the note screen's POD box and history; a "וואטסאפ" filter on the signed archive; per note the state line "נשלח 10:42 ל־<name> · נפתח 10:50 · נחתם 11:02 · •••• 1234". "From which number" = the phone the link was sent to (the page can't know the opener's number), plus the opener's IP and device in the audit.
- **/ship status chips:** `נשלח לחתימה` (sent, not opened), `נפתח` (opened, not signed), `נחתם בוואטסאפ`, `נשלח · נכשל`.
- **Manage → WhatsApp (the #334 screen), a customer section** (owner only): the plant switch "שליחה ללקוחות בוואטסאפ" (OFF), test mode (dry run: jobs logged, not sent), link lifetime (default 72 h, 4–72), batching minutes, quiet hours, per-signer daily cap. The send log of #334 gets the category `customer-sign`.
- Who may send: admin and owner (`requireManager`, as `createSignLink`), server-checked.

## 6. Partial quantity = the existing difference flow

- The page stores per line `received` + reason. On signing:
  - **LOGIX partial on for the plant** (`truck_settings.logix_partial = 'on'`): `delivered_qty` + reason on the line, then `applyPartial` (once per line, `delivered_at`), the rest back as `stock_fixes` + movement, exactly as the driver's "מסירה חלקית". Reasons map: חסר → "הלקוח קיבל פחות", פגום → "פגום", סירוב → "הלקוח החזיר".
  - **Otherwise** (`off` / `trial`; a customer has no truck for `trial`): `deliveries.pod_gaps` as the driver's gap at signing — the note closes marked, the jobs stay open (`afterSigned` doesn't close them), the office gets a task "פער בחתימת לקוח בוואטסאפ: M00232/26".
- `qty` on the line never changes. Already in Hashavshevet → the existing task "מסירה חלקית אחרי חשבשבת", fixed by hand. **No automatic write to Hashavshevet.**

## 7. Security

- **Token:** 32 random bytes, base64url (43 chars) in the URL; only `sha256` stored (`hashToken`, as every link today). Scoped to **plant + customer + signer (contact id + phone)**. "Signed" in the sense the CTO asked for: unguessable and bound server-side to that scope; a database row (not a stateless HMAC) so it can be revoked at once.
- **Short-lived:** 72 hours by default, the same as the mail link (plant setting 4–72 h). One live link per signer: a new send revokes the previous one. Not burnt by opening (WhatsApp opens links for the preview); not burnt by one signing either (more notes can be issued that day) — it ends at expiry or revocation.
- **Scope check on every request:** each call re-reads the link, then queries notes with `plant_id = link.plant_id and customer = link.customer and status = 'issued' and pod_name = ''` (and `id = any(ids)` for signing). A note id from another customer is "not found" (never "forbidden", so ids can't be probed). The note view is `publicNote` (no prices, no internal fields). A customer renamed after the link → the link is revoked by the rename.
- **Revoked automatically** when: the plant switch goes off, the customer flag goes off, the signer is removed or their phone changes, the customer is renamed or archived.
- **Rate limits** (a small `wa_sign_hits` counter table, per minute buckets): per token 60 views/hour and 10 sign attempts/hour; per IP 20 unknown/expired tokens per 10 minutes → 429 and a "נסו שוב בעוד כמה דקות" page; per signer 3 automatic messages/day. Bad-token hits never say whether a token existed.
- **The link preview:** the page is client-rendered; its HTML has a generic title ("אות הזהב · חתימה על תעודות") and no customer data, so WhatsApp's preview fetch shows nothing private.
- **Forwarding:** anyone holding the link can sign for that customer (as the mail link today). Mitigations: short life, the page shows who it was sent to, every signing tells the signer's name and the link's phone in the audit, and the office sees both. A stronger option (code sent in a second message) is listed in §13, off.
- **Audit log** `wa_sign_events`: `send`, `send_failed`, `open`, `view`, `doc_open`, `partial`, `sign`, `problem`, `revoke` (by whom, why), `rate_limited`, `expired_hit`, with time, link id, signer contact, phone tail, IP, user agent and the notes. Kept 2 years (proof of receipt). Read-only on the note screen and in Manage → WhatsApp → log.

## 8. Data (phase 2, one additive migration, expected 0328)

```
alter table customers add column if not exists notes_wa_sign boolean not null default false;
alter table customers add column if not exists notes_wa_when text not null default 'issue';   -- 'issue' | 'manual'
alter table customer_contacts add column if not exists wa_signer boolean not null default false;
alter table customer_contacts add column if not exists wa_on_issue boolean not null default true;

wa_sign_settings  (plant_id pk, enabled bool default false, dry_run bool default true,
                   link_hours int default 72, batch_minutes int default 10,
                   quiet_from time default '20:00', quiet_to time default '07:00', per_signer_day int default 3,
                   updated_by, updated_at)
wa_sign_links     (id, plant_id, customer text, contact_id, phone_tail text, signer_name,
                   token_hash text unique, created_by_name, created_at, expires_at, revoked_at, revoked_reason,
                   opened_at, last_seen_at, wa_job_id)
                   -- unique (plant_id, contact_id) where revoked_at is null  (one live link per signer)
wa_sign_events    (id, plant_id, link_id, delivery_id null, action, detail jsonb, ip, agent, created_at)
wa_sign_hits      (key text, bucket timestamptz, n int, primary key (key, bucket))   -- rate limits, pruned daily
wa_sign_pending   (plant_id, customer, delivery_id, issued_at, primary key (plant_id, delivery_id))  -- batching on issue
```
`deliveries.pod_method` gets the value `whatsapp` (text column, no constraint change). The full phone stays in `customer_contacts.phone` and the `meal_wa_jobs` row; the new tables keep the last 4 digits.

Server code: `modules/wa_sign/` — `rules/` (pure: scope, batching, quiet, caps, message render, reason mapping), `server/` (send, page reads, sign, revoke), `api.ts`; route `/w/$token`; the issue hook next to `note-auto-mail`; the batching tick on the existing 5-minute cron, which exits without opening the DB when no plant has `enabled`.

## 9. One signing pad, 3/4 of the phone (sketch `page-pad.png`)

A shared component **`src/components/sign-pad.tsx`** (`<SignPad onDone(png) title confirmText />`) and the same logic as plain JS **`public/sign-pad.js`** for the driver page (`home.html`, no React there).

- **Opens full screen** (a sheet over the page). The drawing area is **75% of the viewport height** (`75dvh`, falling back to `75vh`), full width minus 12 px. The rest: a top line (what is being signed: "חתימה על 3 תעודות · <name>"), and a bottom bar with **ביטול · ניקוי · ↶ ביטול קו · אישור**. Buttons ≥ 48 px.
- **Landscape-friendly:** in landscape the pad stays 75% of the (now short) height and takes the full width; the buttons move to a column at the side so the pad keeps its height. A phone held in portrait gets a small hint "אפשר לסובב לרוחב".
- **Undo:** strokes are kept as point lists; "ביטול קו" removes the last one and redraws; "ניקוי" removes all. Pointer events (finger, pen, mouse), `touch-action: none`, palm-safe (one pointer at a time), smooth lines (quadratic curves), pressure ignored.
- **Resolution:** the canvas is the element's size × `devicePixelRatio` (cap 2). **Export:** white background, cropped to the ink + 16 px margin, scaled to ≤ 1000 × 500, PNG; must stay under the existing `MAX_PNG` (400 KB base64) — tested with a 3× DPR phone.
- **Empty check:** at least the existing minimum (`MIN_STROKES` points) and a box of ink ≥ 40 × 15 px; otherwise "צריך לחתום, באצבע או בעכבר".
- Texts through `t()` (he / en / th / hi — the pad is also on worker screens).
- **Used everywhere a signature is taken:** the customer WhatsApp page `/w/<token>`, the mail link `/s/<token>`, the warehouse / station `/ship-sign` (`sign-notes.tsx`), the supplier signing `/supplier-sign/$id`, the office (the same `/ship-sign` on a desktop; the pad then is 75% of the window height, max 600 px, mouse), and the **driver app**.
- **Driver app:** the signing screen today is the app's own (`D.sign`). Stage C moves `home.html` to `public/sign-pad.js` and sends the PNG through the existing `/api/driver/sign` (same `queries`, gaps and offline rules). If `home.html` is bundled in the APK (not fetched from the site), the change rides the next app version: an app release is brought to the owner first (version raised, `agent-approved`). The native pad, if it stays, gets the same 3/4 layout in that release.

## 10. Languages

Customer page and message: Hebrew and English (the customer's note language). Office screens: he + en. The pad: he / en / th / hi. Every text through `t()` with keys `waSign.*` and `signPad.*`.

## 11. Tests (phase 2)

- Pure: batching window, quiet hours across midnight and Shabbat, per-signer cap, message render (≤ 5 numbers + "ועוד N"), reason mapping, partial validation (0 … sent, all-zero = not received), pad export size/crop (node canvas-free: the crop math on point lists).
- DB (`_test/db/wa-sign.test.ts`, added to `test:db`): switch off → no job and no link; dry run → `dry_run` job only; flag off → nothing; one live link per signer (new send revokes old); **another customer's note id is not found and not signed**; expired / revoked → dead page; scope after rename → revoked; multi-sign all-or-nothing when one note is closed in between; POD fields identical in shape to a link signature with `pod_method = 'whatsapp'`; partial with LOGIX on → `stock_fixes` + movement; with it off → `pod_gaps` + task, jobs stay open; undo signature undoes both; rate limit → 429; audit rows for send / open / sign / revoke; Hashavshevet gate accepts `whatsapp` like `link`, and nothing is queued to Hashavshevet by signing.
- Existing tests stay green unchanged in meaning: `sign-link`, `sign-many`, `sign-code`, `signature-clean`, `pod-store`, `pod-undo`.
- Browser (Playwright): the page at 390×844 portrait and 844×390 landscape: list, multi-select, partial, pad covers ≥ 70% of the viewport height, undo removes one stroke, sign, done; the same pad on `/ship-sign` and `/s/<token>` at desktop width with the mouse.

## 12. Stages

- **A — the shared pad** (no migration, no sending): `SignPad` + `sign-pad.js`, used in `/s/<token>`, `/ship-sign`, `/supplier-sign`. Self-merge when green.
- **B — WhatsApp signing** (migration 0328, not self-merged → `ready … migration 0328`): card fields, settings (switch OFF), links, page `/w/<token>`, partial, office send / resend / revoke, status, audit, rate limits. Depends on #334 stage A landing the shared `queueWaText`; if #334 hasn't landed, B waits for it rather than forking the layer.
- **C — driver app pad**: `home.html` on `sign-pad.js`; app release only if needed (the owner's yes).

## 13. Options, off unless approved

1. A 4-digit code in a second WhatsApp message before signing (against forwarded links). Default off.
2. Reading customer replies (e.g. "1" = sign all with no drawing) — not allowed: a POD needs a name and a drawing.
3. International numbers for foreign customers.
4. A reminder message after N hours if still unsigned (default off; when on, at most one per link).

## 14. CTO answers (2.12)

1. Link life: **72 h**, the same as the mail link.
2. LOGIX partial in `trial`: treated as off → `pod_gaps`.
3. Send on issue is the default once the customer's box is on. The plant master switch stays OFF until the owner turns it on.

## 15. As built (stage B)

- **Code location:** the code sits next to the other delivery-note signing code in `src/lib/mes` (`wa-sign.server.ts`, `api/wa-sign.ts`, `rules/wa-sign.ts`), not in a separately sold module. The phone normaliser is the relay's; a DB test checks they agree.
- **No per-signer "receives on issue" flag:** all of the customer's signers get the message on issue. The office window can pick signers for a manual send.
- **The batching flush runs in the mail-pull cron, after its gate.** The 5-minute meals tick deliberately never opens the database, so it isn't used. Quiet hours are the night plus Friday 15:00 → Saturday 20:00; holidays are not known to core.
- **The plant settings are in Manage → Truck**, next to the other delivery settings, so the new Manage tab of #337 isn't touched.
- **Not in this stage:** a photo per partial line (the field exists in the driver's flow; the customer page can get it later), and international numbers.
