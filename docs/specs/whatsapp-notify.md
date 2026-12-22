# WhatsApp notifications to managers (faults, approvals, daily summary)

**Owner's words (the owner, 2.12.2026):** "WhatsApp is not only for the restaurant. It is also for running updates on faults, and for approval requests of all kinds. A manager's number must be chosen to receive the requests on WhatsApp. Allow the choice, and think about what else can help with sending on WhatsApp."

**Status:**
- Phase 1 (this spec and the sketches in `docs/screens/whatsapp-notify/`) was approved by the CTO on 2.12, with the §15 defaults.
- Phase 2 stage A is built: the rules in #335, and the server, the screen and migration 0327 in the next PR. §16 lists what the build decided differently from the text above.

**Hard rules (apply to every stage):**
- Every send is **OFF by default per plant**. Only the owner turns it on, on the screen, and the server switch `NOTIFY_WA_ENABLED=true` must also be set. Until both are on, nothing leaves; with the plant in test mode jobs are created as `dry_run` and only logged.
- Messages go **only to the plant's own users who were chosen** as recipients, to the phone on their `members` row. Never to a customer, a supplier, a driver who isn't a user, or a group (customer-facing ideas are listed in §13 and are out of scope until the owner approves sending outside).
- **Never act on an unknown number.** A reply acts only when its sender is the same chat the request was sent to, that chat equals the recipient's own phone, the member is still active in the plant and still has the permission the screen checks.
- No real phone numbers in git, tests, sketches or logs (the log shows `•••• 1234`).
- No change to the WhatsApp worker in stage A (it only executes `send_text` / `read` jobs as today). Any later worker change is an agent change: the owner's yes first, `agent-approved`, version raised.

## 1. What exists today (and is reused)

| Piece | Where | Reused for |
|---|---|---|
| WhatsApp job queue `meal_wa_jobs` (`read`, `send_text`, `send_file`), `idem` unique per plant, `dry_run`, lease, `taken_by` | migration 0312, `modules/meals/server/relay.server.ts` | the transport. A notification is one `send_text` job with `idem` `ntf:<send id>`. |
| Two workers: `bot-box` primary (`wa.py`), GOLD-SERVER standby (Baileys, `public/gold-host/whatsapp`), `standbyMayTake` | migration 0319 | unchanged — whoever is alive sends |
| Messages read back `meal_wa_messages` (`chat`, `msg_id`, `from_me`, `sender`, `body`) | 0312 | replies: a `read` job on a manager's 1:1 chat while a request waits there |
| Test send to one phone (`sendMealsWorkerTest`, `israeliMobile`, `wtest:` idem, #285) | `rules/relay-watch.ts` | the per-recipient test button (same normalisation `972…@c.us`) |
| Worker watch (`watchRelay`), mail fallback `sendPlantMail` | `automation.server.ts` | when WhatsApp is down, a fault goes by mail instead (and the fault "WhatsApp is down" never tries WhatsApp) |
| Ops center: `opsRaw`, `opsItems`, `buildTiles`, `LIMITS` | `modules/ops_center/` (#261/#290) | the source of faults and of approvals waiting — the same numbers as `/ops`, no second set of queries |
| `members.phone` (0233), `members.lang` (0073), roles (0072) | | recipient phone, message language, permission check |

The meals automation keeps its own tables and prefixes; nothing here changes how lunch works. The notification engine calls the meals relay only through one function, `queueWaText(sql, plantId, chat, body, idem, dryRun)`, moved out of the meals module into a shared `wa/` module in stage A (the meals module calls the same function).

## 2. Recipients

- **Per plant**, chosen from the plant's users (owner and managers; an operator can be added only if the owner picks them explicitly). Picker = the users list, filtered to active members of this plant.
- **Phone** comes from `members.phone`. The settings screen shows it masked and lets the owner fix it in place (it writes the same `members.phone` the logistics screens use). An empty / non-Israeli-mobile phone = the row is greyed with "אין מספר נייד תקין" and gets nothing.
- **Per category** a checkbox per recipient (the matrix). A category can also be expanded to its kinds (e.g. only "printer offline" for the prepress manager).
- **Role** in a category: `primary` (gets it at once) or `escalation` (gets it only when nobody answered in N minutes, §6). Default for a new recipient: primary in the categories their role owns (purchasing manager → PO approvals; production → job release; admin → mail orders, delivery-note difference; owner → everything + daily summary).
- **Language** = the member's `lang` (he / en / th / hi), overridable per recipient on this screen.
- Who may edit: **owner only** (server-checked). Admin can view the screen and the log.

## 3. Categories and kinds

Every kind has a **dedupe key**, a **source**, and a **resolved** condition (the same as the item disappearing from `/ops`).

### 3.1 Faults (`fault`)

| Kind | Source | Dedupe key | Resolved when |
|---|---|---|---|
| Plant agent offline (print agent, hash-sync, hash-query, host) | `opsRaw` agents tile, heartbeat over `LIMITS` in work hours | `fault:agent:<agent id>` | heartbeat back |
| Printer offline / stuck print (job pending over the limit) | print queue in `opsItems` (`stuck prints`) | `fault:print:<printer id>` (one per printer, not per job) | queue moves |
| Hashavshevet sync failed | hash-sync tile (last run failed or stale) | `fault:hash:<agent id>` | a successful run |
| A red `/ops` tile | `buildTiles`, tile state turns red | `fault:tile:<tile id>` | tile not red for 15 min (avoids flapping) |
| Truck stopped too long (dispatch v2) | dispatch v2 driver positions / stop events (#317), stop over N min (default 30) outside a planned stop | `fault:truck:<truck>:<day>` | moving again / day closed |
| Supplier PO send failed | `poSendFailed` (`purchase_order_events` `send-failed`) | `fault:posend:<po id>` | a `sent` after it |
| WhatsApp worker down | `watchRelay` | — | — goes **by mail only** (already exists) |

A fault sends once when opened, once "חזר לתקינות ✅" when resolved (only to whoever got the opening), and a reminder only if still open after the category's reminder time (default 4 h, work hours only).

### 3.2 Approvals (`approval`)

| Kind | Source | Reply actions | Server action used (same as the screen) |
|---|---|---|---|
| Mail order waiting for approval | `mail_proposals` waiting (`opsItems` "mail orders to approve") | 1 = אשר · 2 = דחה · 3 = פתח במסך | `approveProposal` / `rejectProposal` (`lib/mes/api/mail.ts`) |
| PO draft to approve (never `purchaseHashSend`, never the send to the supplier) | purchasing drafts (`opsItems` "purchase orders old drafts") | 1 = אשר · 2 = דחה | `purchaseApprove` / `purchaseCancel` (`modules/purchasing`) |
| Job release waiting | `listRelease` lines ready to release | 1 = שחרר · 3 = פתח במסך | `releaseWork` (`lib/mes/api/release.ts`) |
| Delivery-note difference (issued ≠ ordered/produced over tolerance) | note issue check | 1 = מאושר · 2 = עצור · 3 = פתח | the note screen's approve-difference action |

Rules for approval-by-WhatsApp:
- Each server action is first split into `xxxCore(sql, member, input)` + the existing `createServerFn` wrapper, so the screen and WhatsApp call **exactly the same core**, with the same permission check (`canOpen` / `requireRole` of that screen) run against the replying member. A refusal answers "אין לך הרשאה לפעולה הזו" and does nothing.
- A request whose action is not safe without seeing the screen offers only "3 = פתח במסך" (e.g. an order whose lines the system was not sure about). The spec does not allow reply-approval of anything that writes to Hashavshevet; those stay screen-only and with the owner's rules.
- Before acting, the core re-reads the item: already approved / rejected by someone else → "כבר טופל ע״י <name> ב־<time>", nothing done. Idempotent by request id.
- The answer always confirms what was done, with the link.
- Every action is audited like the screen's, plus `channel = 'whatsapp'` and the reply's message id.

### 3.3 Daily summary (`digest`)

Workdays (Sunday–Thursday, not a holiday — same calendar as meals), at the hour set on the screen (default 07:30), to the recipients of the category. Content, all from `opsCenter` + `/brief`: yesterday's output (jobs closed, notes issued), open faults by area, approvals waiting (count + oldest), late jobs (count + 3 worst), today's deliveries planned, and one link to `/ops`. One message, max ~25 lines; empty sections are left out.

## 4. Quiet hours and rate limits

- **Per category**: quiet from–to (default faults 20:00–06:30, approvals 18:00–07:30), and "Friday–Saturday and holidays quiet" (default on).
- Inside quiet hours nothing is sent; events are kept and sent as **one digest** when the quiet hours end ("בזמן השקט נפתחו 3 תקלות, 2 נסגרו…").
- A fault kind can be marked **urgent — breaks quiet hours** (default: none; the owner can mark e.g. "all agents offline").
- **Rate limit per recipient per category**: at most N messages per 60 minutes (default 4). The 5th event within the hour is held; at the end of the window one digest goes out "ועוד 7 עדכונים: …" with one line each. A burst of events of the same kind within 2 minutes is always one message ("3 מדפסות במצב לא מחובר").
- Global cap per plant per day (default 150) protects the WhatsApp number from being flagged; over the cap → mail to the owner, once.

## 5. De-duplication

- `notify_events` has `unique (plant_id, dedupe_key, opened_at-bucket)`: the same open problem is one event; every new observation only updates `last_seen` and `count`.
- A send is unique per `(event, member, phase)` where phase = `open` / `reminder:<n>` / `resolved` / `escalate:<n>` — the `idem` of the WhatsApp job is `ntf:<event>:<member>:<phase>`, so a retry of the tick can never send twice (the same claim-once pattern as `meal_auto_actions`).
- Flapping: an event that resolves and reopens within 15 minutes is the same event.

## 6. Escalation

- Approvals (and faults marked "requires ack"): no answer within **N minutes** (per category, default 60, counted in work hours only) → sent to the category's `escalation` recipients, saying who got it first and when. A second level after another N (e.g. the owner).
- An answer from anyone in the chain closes it for all; the others get one line "טופל ע״י <name>".
- For a fault, the answer "ראיתי" (or 1) is the ack; it stops reminders and escalation, not the fault.

## 7. Reply actions

- Each request carries a short code: `#A7K` (3 chars, unique among open requests of the plant). The message ends with the options in the recipient's language, e.g. `1 = אשר · 2 = דחה · 3 = פתח במסך`.
- Accepted reply forms: `1`, `1 A7K`, `#A7K 1`, a WhatsApp reply-quote of the request with `1`, and the words in each language (`אשר/approve/อนุมัติ/स्वीकृत`, `דחה/reject/…`, `ראיתי/seen`). Rejection may carry a reason after the digit ("2 אין מלאי") — saved as the rejection note.
- Without a code and with more than one open request in that chat → the bot asks "לאיזו בקשה? #A7K הזמנת קרטון… / #Q2M הזמנת רכש…". Nothing is done until it's clear.
- **Reading replies (stage A, no worker change):** while a recipient has an open request, the tick queues a `read` job on that 1:1 chat every 2 minutes (only during the request's life + 1 hour, never more than one pending read per chat — the existing rule). Rows come back into `meal_wa_messages` with `from_me` false; the engine takes only messages newer than the request.
- **Sender verification:** chat must be `<recipient's members.phone normalised>@c.us`, `from_me = false`, `sender` equal to the same number; member active in the plant; recipient row still enabled and not opted out; then the core's own permission check. Any mismatch = ignored and logged as `ignored: unknown sender`. A number that isn't a recipient gets **no answer** at all.
- Stage B (only if stage A's polling proves too slow): the worker pushes incoming 1:1 messages from recipients' numbers — an agent change, the owner's yes.

## 8. Deep links

Every message ends with a link to the exact screen: `https://gold-mes.vercel.app/mail/<id>`, `/purchasing/<id>`, `/release?wo=<no>`, `/ship/<note>`, `/ops#<tile>`. The link carries **no token**: opening it needs the normal sign-in (a forwarded message gives a stranger nothing). Short paths only (`/go/<code>` redirect, a lookup by the request code, sign-in required) so WhatsApp shows them whole.

## 9. Languages

Every text is a key in the four books (`ntf.*`), rendered in the recipient's language with the plant's own data (customer names, item descriptions) as they are. Hebrew/English for managers by default; Thai/Hindi exist because a floor lead can be a recipient. Digits for the reply options are the same in every language. The first line of every message is `🔔 GOLD FLOW · <category>` so it is never confused with the lunch bot (`🤖 הודעה אוטומטית מבוט הארוחות`).

## 10. Screens

### 10.1 ניהול → התראות וואטסאפ (`/manage/notify`, owner edits, admin views) — sketch `settings.png`
- Top: plant switch "שליחה בוואטסאפ: כבוי / פעיל", test mode, the server switch state (read only), the workers' state (from `meal_relay_workers`), today's count vs the daily cap.
- The matrix: rows = recipients (name, role, masked phone, language, test button, opt-out state), columns = categories (faults / approvals / daily summary), each cell: off / primary / escalation. "הוספת נמען" picks from the plant's users.
- Per category card: quiet hours, weekend/holiday quiet, rate limit, escalation after N minutes + to whom, reminder time, digest hour (summary).
- **Test button per recipient**: one real `send_text` in that recipient's language, "הודעת ניסיון מ־GOLD FLOW · <hh:mm>", exactly as #285 (not dry-run even in test mode, one per recipient per minute, expires after 10 minutes, result shown on the row).

### 10.2 יומן שליחות (`/manage/notify/log`) — sketch `log.png`
Newest first; filters: date, category, recipient, status. Columns: time, recipient (name + `•••• 1234`), category + kind, first line of the message, status (`נשלח`, `נכשל` + reason, `ניסיון (test mode)`, `הושהה — שעות שקט`, `אוחד לסיכום`, `כפול — לא נשלח`, `הוסלם`), the reply and what it did (`אושר`, `נדחה`, `התעלמות — מספר לא מוכר`), and the request code. Kept 90 days. Read only.

### 10.3 Opt-out
- The recipient answers `הפסק` / `stop` → their row is set `opted_out_at`, one confirmation "לא תקבל/י יותר הודעות. אפשר להפעיל שוב במסך". Only the owner can re-enable (the screen shows "ביקש/ה להפסיק ב־…").
- Each member can also switch off their own WhatsApp notifications from their profile.

## 11. Data (phase 2, one additive migration)

Number to be checked against `main` and every open PR when it lands; today `main` ends at **0326** and no open PR adds one, so the expected number is **0327**.

```
notify_settings      (plant_id pk, enabled bool default false, dry_run bool default true,
                      daily_cap int default 150, digest_at time default '07:30', updated_by, updated_at)
notify_categories    (plant_id, category, quiet_from time, quiet_to time, quiet_weekend bool,
                      per_hour int, escalate_after_min int, remind_after_min int, urgent_kinds text[],
                      primary key (plant_id, category))
notify_recipients    (plant_id, member_id, category, kinds text[] default '{}' (empty = all),
                      level text check (level in ('primary','escalation','escalation2')),
                      lang text default '' (empty = members.lang), enabled bool default true,
                      opted_out_at timestamptz, primary key (plant_id, member_id, category))
notify_events        (id, plant_id, category, kind, dedupe_key, ref, title, link, state open/resolved,
                      code text (#A7K, while open), opened_at, last_seen_at, resolved_at, count,
                      answered_by, answered_at, answer, unique (plant_id, dedupe_key) where state='open')
notify_sends         (id, plant_id, event_id null (digest/test), member_id, phase, lang, chat_tail text (last 4),
                      body_hash, wa_job_id, status, reason, created_at)
notify_replies       (id, plant_id, member_id null, chat_tail, msg_id, body, event_id null,
                      action, result, created_at, unique (plant_id, msg_id))
```

The full chat id lives only in the `meal_wa_jobs` row (as today); the notify tables keep the last 4 digits. Server code: `modules/notify/` (`rules/` pure — dedupe, quiet, rate, parse-reply, render; `server/` — tick, sources, actions), route `/api/control/notify-tick` on the existing 5-minute Vercel cron, exits without opening the DB when no plant has `enabled`.

## 12. Tests (phase 2)

- Pure rules: quiet hours across midnight and Shabbat, rate-limit window → digest, dedupe and flapping, reply parsing in four languages (with / without code, quote, reason), ambiguity, link building.
- DB (`_test/db/notify.test.ts`, added to `test:db`): off by default sends nothing; dry run creates only `dry_run` jobs; only chosen members get jobs; a reply from another number is ignored and logged; a reply from a member who lost the permission is refused; approve via reply calls the same core as the screen and is idempotent; already handled → "כבר טופל"; escalation after N work minutes; opt-out stops everything; the test button = one job to that worker/phone, expires after 10 min.

## 13. More ideas (ranked; each its own PR after approval)

Internal (the plant's own users — in scope once approved):
1. **Ask by WhatsApp, read only:** a recipient writes `192893` or `סטטוס 192893` and gets the job's station, progress, due date and a link. Same sender verification, read-only, no actions.
2. **Driver gets the day's route** (drivers who are plant users): the ordered stops, address, contact, a Waze link per stop, and the driver-screen link; re-sent only when the plan changes.
3. **Shift handover summary** to the production manager at shift end: jobs moved, stops, downtime reasons.
4. **Tomorrow's missing inputs** at 14:00: jobs planned for tomorrow missing a die, plates, board or approval.
5. **Low stock** of a material under its minimum (once purchasing v2 has minimums).
6. **Weekly owner digest** (Sunday 07:30): OTIF, late jobs trend, quotes sent/won, purchasing spend.
7. **Photo to a job:** a recipient sends a photo with a job number → attached to the job's files (needs the worker to forward images — agent change).
8. **Mail fallback:** a recipient can choose "mail when WhatsApp is down" (default on for faults).
9. **The official channel:** WhatsApp Business Cloud API (Meta account, templates) as a third worker, if the linked-device number ever gets limited — needs the owner (account, costs).

Outside the plant — **OUT of scope until the owner approves sending outside:**
- Customer delivery ETA on the day / "on the way" with the driver's position.
- Customer "your job is ready" (today done by hand through wa.me on the day screen, `stop_confirmations`).
- Supplier PO sent by WhatsApp automatically (today: by hand, never automatic).

## 14. Stages

- **A (one PR, migration 0327 — not self-merged, `ready … migration 0327`):** tables, settings screen + log, test button, faults + approvals + summary sources, quiet/rate/dedupe/escalation, reply actions by polling, opt-out. Everything off by default; the plant stays off until the owner turns it on.
- **B (optional, agent change):** worker pushes incoming replies instead of polling; images for idea 7.
- Each idea from §13 as its own PR.

## 15. Questions for the CTO (decided by default if not answered)

1. Reply-approval of mail orders — allowed for every order, or only when the intake is confident (default: only confident ones; others get "3 = פתח במסך" only).
2. Default quiet hours and the urgent list (default as in §4, no urgent kinds).
3. Does the delivery-note difference have one approver role (default: admin + owner as escalation).

## 16. Stage A as built (phase 2, 2.12.2026)

What the build decided, where it differs from the text above:

1. **Approve and reject stay on the screen; the WhatsApp reply only acknowledges.** The reply actions in stage A are "1 / ראיתי" (seen, I'm on it) and "הפסק / stop". An approval request carries the screen's link, and the decision is made there.
   - Approving a mail order can mail the customer, which is sending outside.
   - Approving a PO queues it for Hashavshevet when the plant's Hashavshevet switch is on, which is an automatic write.
   - Both are the owner's own decisions, so neither goes through a one-word WhatsApp reply.
   - A later stage can add a specific action only after that server action is split into a core the screen also uses, the CTO decides, and the owner approves where the rules need him.
2. **Sources = the ops center, exactly.**
   - Faults are `opsItems` kinds `agentOffline`, `hashAgentOffline`, `printStuck`, `noteFailed`, `poFailed`, `poSendFailed` and `backupOld`, plus any red `/ops` tile except the meals tile. A red meals tile is the WhatsApp worker itself, and that outage already goes by mail.
   - Approvals are `draft` (mail order), `poDraft` and `noteDraft`, at the ops center's own age thresholds.
   - "Truck stopped too long" arrives as a red tile, through the ops center's `truckStopped` problem.
   - "Job release" (`jobRelease`: a draft job with a route, over a day old, not archived) and "delivery-note difference" (`noteDiff`: an open note whose order's total on all notes that were not cancelled goes over the order by more than the free overrun, 10%) are open-item kinds of the ops center since after stage A, and so are approval kinds here.
3. **The tick runs with the meals tick:** `/api/control/meals-tick`, every 5 minutes, with no new cron. Without `NOTIFY_WA_ENABLED=true` it returns without opening the database.
4. **Module `notify`** (ניהול → מודולים) is off by default. With the module on, nothing is sent until the owner turns on "שליחה בוואטסאפ" on the screen. A new row starts in test mode.
5. **Replies are read by polling.** After each send, and while an answer could still come, the server queues a `read` job on the recipient's 1:1 chat, one at a time per chat. The relay passes those reads to `onNotifyRead`, not to the lunch logic, and never asks for an image upload from a manager's chat. Whether the bots' computer (`wa.py`) reads a 1:1 `@c.us` chat as it reads a group must be checked on the first live run. If it can't, replies need stage B (an agent change).
6. **The relay** hands out `ntf:` jobs by the notify module, not the meals module. A failed notification is retried once and never sends the lunch bot's owner notice.
7. **Not in stage A:**
   - choosing kinds per cell on the screen (the database and the server support it; the screen shows the kinds when set);
   - ~~a member's own opt-out switch~~ — built after stage A: a card on a recipient manager's home screen (`MyNotifyCard`); it only stops (like the "stop" reply), the owner turns it back on;
   - ~~the mail to the owner when the daily cap is reached~~ — built after stage A: one mail per plant per Israeli day when the cap holds a message back (not in test mode);
   - ~~late jobs in the daily summary~~ — built after stage A: the ops center's `lateJobs` (count + the worst three).
