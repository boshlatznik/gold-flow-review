# Intake health API (read-only)

`GET /api/intake-health` lets the order-intake bot read the state of the mail pull and the queue re-check **without any write and without can_approve_mail**. The bot's Gold Flow user has no approval right and must not get one; this key is the only door.

## The key

- The **owner** makes it: approvals screen → "מפתח קריאה לבוט הקליטה" (visible to the owner only, under the queue tabs). Create, replace (the old key stops working at once) or revoke.
- Format `gfi_<48 hex>`. It is shown **once**; only its sha256 is stored (`intake_bot`, migration 0269). One key per plant. Never put it in chat, a commit or a PR.
- Same pattern as the logistics bot (`gfl_`, `logistics_bot`): bearer key, hash only, shown once, owner-made.

## The request

```bash
curl -s -H "Authorization: Bearer $INTAKE_BOT_KEY" https://<site>/api/intake-health
```

- Only GET. Any other method → 405 (`allow: GET`), before the key is looked at.
- No key, malformed, unknown, replaced or revoked → the same bare `401 {"ok":false,"error":"unauthorized"}`.
- 30 requests a minute per plant (in-memory, per instance) → 429. A failure inside → `500 {"ok":false,"error":"failed"}` (details go to the server log only).
- `cache-control: no-store`.

## The response

```
{
  ok, plant, now, readOnly: true,
  autoClose,                         // the owner's switch (plants.intake_auto_close_duplicates): shown, never changed
  mailboxes: [{ address, source, connected, lastOkPullAt, lastPullAt, minutesSinceOk,
                stale,               // same rule as the red bar: more than 2 working hours without a good pull
                lastError,           // only while stale, max 200 chars
                aiDown: { pulls, since } | null }],
  queue: { pending, blocked, approvedLast7Days, rejectedLast7Days, closedBySystemLast7Days },
  recheck: { dryRun: true, checked, sure, weak,
             items: [{ id, status, sure, subject, sender, receivedAt, orderCode, orderNo, customer,
                       jobs, matched, number, numberFrom, text }] }
}
```

`recheck` is `reconcileOpenProposals(plant, { dryRun: true })`: the same list the "בדיקה מחדש" button shows, item by item: what would close (`sure`), what is weak, the order it matched, and where the number came from. It writes nothing.

## What it never does

No write of any kind, no "apply", no closing, no switch change, no mail body, no file names, no secrets, no key hash, no other plant. The single write is `intake_bot.seen_at` (when the key was last used, shown to the owner on the key panel).

Tests: `_test/db/intake/intake-health-api.test.ts` (key lifecycle and owner-only, auth and method, content on invented data with a before/after snapshot of every table the call must not touch, no leaks, plant isolation, rate limit).
