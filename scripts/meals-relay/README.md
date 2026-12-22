# Meals WhatsApp relay worker

The WhatsApp side of the lunch automation (`src/modules/meals/server/automation.server.ts`). GOLD FLOW decides everything and writes jobs to `meal_wa_jobs`. This worker runs next to the WhatsApp Web session of the bots' number. It polls out to the site, runs `wa.py`, and posts the result back. No inbound port.

```bash
MEALS_WA_RELAY_TOKEN=... GOLD_FLOW_URL=https://gold-mes.vercel.app WA_CMD="python3 /workspace/wa-bot/wa.py" node scripts/meals-relay/worker.mjs
```

- `--once`: one round, then exit.
- `DRY_RUN=true`: never sends, even for a job not marked as a test.
- `POLL_SECONDS`: default 20.
- `WORKER_ID`: who this worker is, default `bot-box`. The site keeps a heartbeat per worker (`meal_relay_workers`).

The code is in `public/gold-host/whatsapp/worker.mjs` (this file only starts it), because the same worker also runs on GOLD-SERVER as a standby with its own WhatsApp connection: `public/gold-host/README.md` (module 1 of the GOLD-SERVER host). The bots' computer stays the primary; the standby takes jobs only when the primary has not worked for more than 5 minutes.

## Run it under a supervisor (incident 29–30.11.2026)

The worker went down on 29.11 at 09:56 UTC and nothing restarted it. It cannot restart itself. It now **exits** (code 1 on an uncaught error, code 2 when a round has been stuck for 15 minutes) so that a supervisor brings it back. Every call to the site times out after 30 s, and every `wa.py` call after 120 s (the whole process tree is killed).

Run **exactly one** instance (one loop, not a loop plus a scheduler), under one of these:

```ini
# /etc/systemd/system/meals-relay.service   (systemctl enable --now meals-relay)
[Service]
EnvironmentFile=/etc/meals-relay.env        # MEALS_WA_RELAY_TOKEN, GOLD_FLOW_URL, WA_CMD (mode 600)
ExecStart=/usr/bin/node /path/to/GOLD_MES/scripts/meals-relay/worker.mjs
Restart=always
RestartSec=10
[Install]
WantedBy=multi-user.target
```

or `pm2 start scripts/meals-relay/worker.mjs --name meals-relay && pm2 save && pm2 startup`. With a cron or scheduler that runs `--once` every minute or two, set the task to stop a run after 10 minutes and not to start a second copy while one is still running.

Logs: the worker prints `[meals-relay] started …` on every start, and errors only. The site watches the other side: with `relay_seen_at` older than 10 minutes, it mails `MEALS_ALERT_EMAIL` once per outage and once when the worker is back up. `/api/health` reports `jobs.mealsRelay` (minutes since any worker worked) and `jobs.mealsWorkers` (each worker), and ops-watch opens an issue above 15 minutes. The "down" mail goes only when all workers are silent; one worker down while the other works gets its own, separate mail.

## Rules

- Never `mark-read`, never CDP 9230. A `WA_CMD` with `9230` refuses to start.
- A job marked `dryRun` (the default until the plant leaves test mode) never calls `send` or `send-image`. The worker returns a simulated success.
- After every send, the worker reads the chat and looks for its own message. `ok:false` from `wa.py` is ignored: only a message missing from the chat is a failure.
- A job handed out again (`verify: true`) is checked in the chat first and sent only if it isn't there.
- The token is never printed.

## The `wa.py` contract the worker assumes

| Call | Used for |
|---|---|
| `read "<chat>" --n N` | JSON messages: a list, or `{ messages: [...] }` |
| `send "<chat>" --text-file F` | text |
| `send-image "<chat>" --file F --caption-file C` | image or PDF with a caption |

Message fields are read under several names: `id`/`msg_id`, `fromMe`/`from_me`, `sender`/`from`, `senderName`/`name`, `type`/`kind`, `body`/`text`/`caption`, `timestamp`/`at`, and `media_path`/`image_path`/`file` (the full-size image saved by `read`). **To confirm against the real `wa.py` before going live.**

## Endpoints

Auth: `Authorization: Bearer $MEALS_WA_RELAY_TOKEN`.

| Request | Body / response |
|---|---|
| `GET /api/meals-relay/jobs?max=5` | the jobs |
| `POST /api/meals-relay/result` | `{ id, ok, waMessageId?, error?, messages? }`. After a read, the response has `wantMedia` |
| `POST /api/meals-relay/media?job=&msg=` | the image bytes |
| `GET /api/meals-relay/file?job=` | the order PDF, or the marked menu photo |
| `POST /api/meals-relay/status` | `{ state, qr?, version?, computer? }`: the worker's WhatsApp state, and the QR while it waits for the scan (GOLD-SERVER) |

`GET jobs` also takes `worker`, `wa` (`connected` / `waiting_qr` / `connecting` / `logged_out`; missing = not reported) and `v`, and answers with `latest`. Auth: the fixed `MEALS_WA_RELAY_TOKEN`, or a worker's own key (`gfw_…`, made in ניהול → ארוחות → אוטומציה, only its sha256 stored), which also fixes who the worker is.
