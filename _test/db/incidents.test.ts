// Incidents — one pipeline for the whole site (the owner 10.12.2026: "תמיד במצב חירום לשלוח דרך וואטסאפ כל תקלה … התקלה נלמדת ומטופלת
// ומדווחת לי מיידית"), against the database with a simulated clock: dedupe by key, severity routing (WhatsApp only from high up),
// quiet hours never hold an emergency, re-alert at 30 min and 2 h, acknowledge stops them, "נפתר" on resolve, a return reopens ("חזרה"),
// plant scope on the screen, scrubbing of secrets and personal data, the cron heartbeat watchdog, the relay hands incident jobs out
// whatever modules the plant has, mail when the WhatsApp worker is down, server-fn errors, and the 10.12 case itself: a menu photo that
// cannot be read produces an incident (the meals alert is the first message, the pipeline re-alerts). Nothing is really sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { homePlantId, settle } from "@/lib/mes/api/core";
import { useBlobStore, type BlobStore } from "@/lib/mes/files/blob.server";
import { useMealsVision } from "@/modules/meals/server/vision.server";
import { handleMealsRelay } from "@/modules/meals/server/relay.server";
import { react } from "@/modules/meals/server/automation.server";
import * as inc from "@/lib/incidents/incidents.server";
import { CRON_LIMITS, dueAlerts, scrubDetail, scrubText, staleCrons } from "@/lib/incidents/rules";
import { KIOSK_SILENT_SEVERITY } from "@/modules/attendance/rules/alerts";
import { mailPullIncidents } from "@/lib/mes/mail/pull-incidents.server";
import { getIncidents, actOnIncident } from "@/lib/incidents/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TOKEN = "i".repeat(40);
process.env.MEALS_WA_RELAY_TOKEN = TOKEN;
process.env.MEALS_AUTOMATION_ENABLED = "true";
process.env.BLOB_STORE_ID = "test";
const objects = new Map<string, { bytes: Buffer; contentType: string }>();
const store: BlobStore = { put: async (p, b, t) => (objects.set(p, { bytes: b, contentType: t }), p), get: async (p) => objects.get(p) ?? null, remove: async (p) => void objects.delete(p) };
const installBlobStore = useBlobStore;
installBlobStore(store);

/** mail is captured, never sent */
const mails: { to: string[]; subject: string; text: string }[] = [];
inc.incidentDeps.mail = async (to, subject, text) => void mails.push({ to, subject, text });

const TOM = "972501234567";
const TOM_CHAT = "972501234567@c.us";

/** Israel = UTC+2 in December. 9.12.2026 is a Wednesday, 12.12.2026 a Saturday */
const at = (hm: string, day = "2026-12-09") => new Date(`${day}T${hm}:00+02:00`);

async function plant(name: string, opts: { meals?: boolean } = {}) {
  const owner = `ic-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name }));
  const plantId = p.plantId as string;
  if (opts.meals) {
    await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [plantId]);
    await raw(`insert into meal_settings (plant_id, cutoff_minute) values ($1, 660) on conflict (plant_id) do update set cutoff_minute = 660`, [plantId]);
    await raw(`update meal_auto_settings set enabled = false`);
    await raw(`insert into meal_auto_settings (plant_id, enabled, owner_chat) values ($1, true, 'owner@c.us') on conflict (plant_id) do update set enabled = true`, [plantId]);
  }
  return { plantId, owner };
}

/** a clean slate for the shared tables these tests read across plants */
async function fresh() {
  await raw(`delete from incident_alerts`);
  await raw(`delete from incidents`);
  await raw(`delete from cron_heartbeats`);
  await raw(`delete from meal_relay_workers`);
  await raw(`delete from meal_wa_jobs where split_part(idem, ':', 1) = 'inc'`);
  await raw(`insert into incident_settings (id, alert_email) values ('platform', 'tom@t.test') on conflict (id) do update set alert_email = excluded.alert_email`);
  // the owner's number lives in ONE place (CTO 10.12): the home plant's meals owner chat, 972… form
  // the home plant = the first regular plant of the install; this file may be the first to make one
  let home = await homePlantId(await getSql());
  if (!home) home = (await plant("מפעל הבית")).plantId;
  await raw(`insert into meal_auto_settings (plant_id, owner_chat) values ($1, $2) on conflict (plant_id) do update set owner_chat = excluded.owner_chat`, [home, TOM]);
  mails.length = 0;
}
/** the WhatsApp worker polled at `now` (else the self-test rightly opens "channel:relay") */
const liveWorker = (now: Date) =>
  raw(`insert into meal_relay_workers (worker_id, role, seen_at, ok_at, wa_state) values ('bot-box', 'primary', $1, $1, 'ready') on conflict (worker_id) do update set seen_at = excluded.seen_at, ok_at = excluded.ok_at`, [now.toISOString()]);

const incJobs = async () =>
  (await raw(`select id, plant_id, kind, chat, body, idem, dry_run, status from meal_wa_jobs where split_part(idem, ':', 1) = 'inc' order by created_at, idem`)) as {
    id: string; plant_id: string; kind: string; chat: string; body: string; idem: string; dry_run: boolean; status: string;
  }[];
const rowOf = async (key: string, plantId: string | null = null) =>
  ((await raw(`select * from incidents where plant_scope = $1 and key = $2`, [plantId ?? "", key])) as Record<string, any>[])[0];
const levels = async (id: string) => ((await raw(`select cycle, level, channel from incident_alerts where incident_id = $1 order by created_at, level`, [id])) as { cycle: number; level: string; channel: string }[]).map((r) => `${r.cycle}:${r.level}:${r.channel}`);

test("rules: alert schedule, scrubbing, stale crons", () => {
  const open = { severity: "high" as const, status: "open" as const, cycleAt: at("10:00").toISOString() };
  assert.deepEqual(dueAlerts(open, new Set(), at("10:00")), ["open"]);
  assert.deepEqual(dueAlerts(open, new Set(["open"]), at("10:30")), [], "14.12.2026: no reminder at 30 minutes any more");
  assert.deepEqual(dueAlerts(open, new Set(["open"]), at("11:59")), []);
  assert.deepEqual(dueAlerts(open, new Set(["open"]), at("12:00")), ["r120"], "one reminder, after 2 hours");
  assert.deepEqual(dueAlerts(open, new Set(["open"]), at("13:30")), [], "a reminder missed by more than an hour is dropped, never sent late");
  assert.deepEqual(dueAlerts({ ...open, status: "acknowledged" }, new Set(["open"]), at("12:00")), [], "acknowledged: no re-alert");
  assert.deepEqual(dueAlerts({ ...open, status: "resolved" }, new Set(["open"]), at("13:00")), ["resolved"]);
  assert.deepEqual(dueAlerts({ ...open, status: "resolved" }, new Set(), at("13:00")), [], "nothing was sent: no 'resolved' either");
  assert.deepEqual(dueAlerts({ ...open, severity: "normal" }, new Set(), at("10:00")), [], "normal: the screen only");

  const dirty = "connect postgres://admin:user29@example.com/x failed; Bearer abc.def.ghi token=sk-live_1234567890abcdef call 050-1234567 or user30@example.com, key AKIAabcdefgh1234567890ABCDEFGHIJKL ₪ 1,250 רחוב הרצל 12";
  const clean = scrubText(dirty);
  for (const leak of ["admin:pw", "neon.tech", "abc.def.ghi", "sk-live", "050-1234567", "dana@", "AKIAabcdefgh", "1,250", "הרצל 12"]) assert.ok(!clean.includes(leak), `"${leak}" is scrubbed: ${clean}`);
  assert.ok(clean.includes("failed") && clean.includes("call"), "the words stay");
  assert.deepEqual(scrubDetail({ password: "x", phone: "0501234567", note: "call 0501234567", n: 3 }), { note: "call [phone]", n: 3 });

  const beats = [{ name: "mail-pull", lastOkAt: null, lastStartAt: at("09:00").toISOString() }, { name: "nightly", lastOkAt: null, lastStartAt: at("22:45", "2026-12-08").toISOString() }];
  assert.deepEqual(staleCrons(beats, at("09:30")), [], "within the limit");
  assert.deepEqual(staleCrons(beats, at("10:00")).map((s) => s.name), ["mail-pull"]);
  assert.deepEqual(staleCrons(beats, at("02:00", "2026-12-12")).map((s) => s.name), ["nightly"], "at night only the nightly counts");
  assert.deepEqual(staleCrons([], at("10:00")), [], "never beat = not watched yet");
});

test("dedupe, severity routing, quiet hours bypass, re-alert, acknowledge, resolve, reopen", async () => {
  await fresh();
  const p = await plant("מפעל תקלות");
  const sql = await getSql();
  await liveWorker(at("10:00"));

  // normal: a row, no WhatsApp
  await inc.reportIncident({ plantId: p.plantId, area: "print", kind: "x", severity: "normal", key: "t:normal", message: "רגילה" }, { sql, now: at("10:00") });
  assert.equal((await incJobs()).length, 0, "normal severity: no WhatsApp");

  // high: one WhatsApp at once, to the platform phone, real (not dry)
  const r1 = await inc.reportIncident({ plantId: p.plantId, area: "hash", kind: "x", severity: "high", key: "t:high", message: "חשבשבת נפלה" }, { sql, now: at("10:00") });
  assert.ok(r1?.fresh);
  let jobs = await incJobs();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.chat, TOM_CHAT);
  assert.equal(jobs[0]!.dry_run, false);
  assert.ok(jobs[0]!.body.includes("חשבשבת נפלה") && jobs[0]!.body.includes(`/incidents?id=${r1!.id}`));
  assert.equal(mails.length, 0, "the worker is alive: no mail");

  // dedupe: the same key again = the same row, count 2, no second message
  const r2 = await inc.reportIncident({ plantId: p.plantId, area: "hash", kind: "x", severity: "high", key: "t:high", message: "חשבשבת נפלה שוב" }, { sql, now: at("10:05") });
  assert.equal(r2?.id, r1!.id);
  assert.equal((await rowOf("t:high", p.plantId)).count, 2);
  assert.equal((await incJobs()).length, 1, "a repeat does not send again");

  // re-alert after 30 minutes and after 2 hours (the tick)
  const tick = async (now: Date) => {
    await liveWorker(now);
    await inc.incidentTick(now, { sql, ages: {} });
  };
  await tick(at("10:29"));
  assert.equal((await incJobs()).length, 1);
  await tick(at("10:31"));
  await tick(at("10:36"));
  assert.deepEqual(await levels(r1!.id), ["1:open:wa"], "14.12.2026: no reminder at 30 minutes");
  await tick(at("12:01"));
  await tick(at("12:06"));
  assert.deepEqual(await levels(r1!.id), ["1:open:wa", "1:r120:wa"], "one reminder at 2 hours, not every tick");

  // resolve: a short "נפתר"
  await liveWorker(at("12:30"));
  assert.ok(await inc.resolveIncident(sql, r1!.id, "הבעלים", "הסוכן נתקע", "https://github.com/x/pull/1", at("12:30")));
  jobs = await incJobs();
  assert.ok(jobs[jobs.length - 1]!.body.includes("נפתר"));
  assert.deepEqual((await levels(r1!.id)).slice(-1), ["1:resolved:wa"]);

  await liveWorker(at("13:00"));
  // reopen: the same key after resolved = the same row, cycle 2, "חזרה", a new open alert
  const r3 = await inc.reportIncident({ plantId: p.plantId, area: "hash", kind: "x", severity: "high", key: "t:high", message: "חשבשבת נפלה" }, { sql, now: at("13:00") });
  assert.equal(r3?.id, r1!.id);
  assert.ok(r3?.reopened);
  const row = await rowOf("t:high", p.plantId);
  assert.equal(row.status, "open");
  assert.equal(row.returns, 1);
  assert.equal(row.cycle, 2);
  assert.equal(row.root_cause, "הסוכן נתקע", "what was learned stays on the row");
  jobs = await incJobs();
  assert.ok(jobs[jobs.length - 1]!.body.includes("חזרה"), "the message says it came back");

  // acknowledged: no re-alert
  await inc.acknowledgeIncident(sql, r1!.id, "הבעלים", at("13:05"));
  await tick(at("14:00"));
  assert.deepEqual((await levels(r1!.id)).filter((l) => l.startsWith("2:")), ["2:open:wa"]);

  // quiet hours never hold an emergency: Saturday 03:00 goes out at 03:00
  const before = (await incJobs()).length;
  await inc.reportIncident({ plantId: p.plantId, area: "cron", kind: "x", severity: "critical", key: "t:night", message: "לילה" }, { sql, now: at("03:00", "2026-12-12") });
  assert.equal((await incJobs()).length, before + 1, "Saturday 03:00: sent at once");
});

test("the WhatsApp worker is down → mail; the relay hands incident jobs out whatever modules the plant has", async () => {
  await fresh();
  const p = await plant("מפעל בלי מודולים");
  const sql = await getSql();
  const r = await inc.reportIncident({ plantId: p.plantId, area: "server", kind: "x", severity: "high", key: "t:mail", message: "שרת" }, { sql, now: at("10:00") });
  assert.equal(mails.length, 1, "no live worker: the same alert by mail");
  assert.deepEqual(mails[0]!.to, ["tom@t.test"]);
  assert.deepEqual(await levels(r!.id), ["1:open:wa+mail"], "the WhatsApp job waits too, for when the worker is back");

  // the plant has neither meals nor notify: the incident job still goes out
  await raw(`update meal_wa_jobs set status = 'done' where split_part(idem, ':', 1) <> 'inc' and status in ('pending', 'taken')`);
  const res = await handleMealsRelay(new Request("http://x/api/meals-relay/jobs?wa=ready", { headers: { authorization: `Bearer ${TOKEN}` } }), "jobs", at("10:02"));
  const body = (await res.json()) as { jobs: { id: string; chat: string; text: string }[] };
  assert.ok(body.jobs.some((j) => j.chat === TOM_CHAT && j.text.includes("שרת")), "handed out");
  const job = body.jobs.find((j) => j.chat === TOM_CHAT)!;
  // a failed send is retried once and never makes a lunch "owner notice"
  await handleMealsRelay(new Request("http://x/api/meals-relay/result", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ id: job.id, ok: false, error: "x" }) }), "result", at("10:03"));
  assert.equal(((await raw(`select status from meal_wa_jobs where id = $1`, [job.id])) as { status: string }[])[0]!.status, "pending");
  assert.equal(((await raw(`select count(*)::int as n from meal_wa_jobs where idem like 'owner:%' and plant_id = $1`, [p.plantId])) as { n: number }[])[0]!.n, 0);
});

test("plant scope on the screen: a plant manager sees their plant only; acknowledging another plant's incident is refused", async () => {
  await fresh();
  const a = await plant("מפעל א");
  const b = await plant("מפעל ב");
  const sql = await getSql();
  await inc.reportIncident({ plantId: a.plantId, area: "print", kind: "x", severity: "normal", key: "t:a", message: "של א" }, { sql, now: at("10:00") });
  const ib = await inc.reportIncident({ plantId: b.plantId, area: "print", kind: "x", severity: "normal", key: "t:b", message: "של ב" }, { sql, now: at("10:00") });
  await inc.reportIncident({ area: "cron", kind: "x", severity: "normal", key: "t:platform", message: "של הפלטפורמה" }, { sql, now: at("10:00") });
  asUser(a.owner);
  const v = must(await getIncidents({ status: "", area: "", plant: "", q: "" } as never));
  assert.deepEqual(v.rows.map((r) => r.message), ["של א"]);
  assert.equal(v.platform, false);
  assert.equal(v.channel, null, "a plant owner does not see the platform channel");
  const refused = await actOnIncident({ id: ib!.id, action: "ack", rootCause: "", fixRef: "" } as never);
  assert.equal(refused.ok, false);
  // search and history
  const own = await inc.reportIncident({ plantId: a.plantId, area: "hash", kind: "x", severity: "normal", key: "t:a2", message: "קליטה נכשלה" }, { sql, now: at("10:01") });
  must(await actOnIncident({ id: own!.id, action: "resolve", rootCause: "סוכן ישן", fixRef: "#600" } as never));
  const found = must(await getIncidents({ status: "resolved", area: "", plant: "", q: "סוכן" } as never));
  assert.deepEqual(found.rows.map((r) => r.message), ["קליטה נכשלה"]);
  const noCause = await actOnIncident({ id: (await rowOf("t:a", a.plantId)).id, action: "resolve", rootCause: " ", fixRef: "" } as never);
  assert.equal(noCause.ok, false, "resolve needs a root cause");
});

test("stored text is scrubbed", async () => {
  await fresh();
  const p = await plant("מפעל ניקוי");
  const sql = await getSql();
  await inc.reportIncident(
    { plantId: p.plantId, area: "mail", kind: "x", severity: "normal", key: "t:scrub", message: "login failed password=hunter2 for user30@example.com 0580000006", detail: { token: "abc", note: "Bearer xyz.abc.def", error: new Error("api_key: k-1234567890abcdef1234567890abcdef") } },
    { sql, now: at("10:00") },
  );
  const row = await rowOf("t:scrub", p.plantId);
  const stored = `${row.message} ${JSON.stringify(row.detail)}`;
  for (const leak of ["hunter2", "dana@", "0580000006", "xyz.abc.def", "k-1234567890", '"token"']) assert.ok(!stored.includes(leak), `"${leak}" not stored: ${stored}`);
});

test("cron heartbeat watchdog: a stale heartbeat is a critical incident, a fresh one resolves it", async () => {
  await fresh();
  const sql = await getSql();
  await liveWorker(at("10:00"));
  await inc.beat("mail-pull", "start", "", { sql, now: at("09:00") });
  await inc.beat("mail-pull", "ok", "", { sql, now: at("09:01") });
  assert.deepEqual(await inc.watchCrons(sql, at("09:20")), []);
  assert.deepEqual(await inc.watchCrons(sql, at("09:45")), ["stale:mail-pull"]);
  const row = await rowOf("cron:mail-pull");
  assert.equal(row.severity, "critical");
  assert.equal(row.status, "open");
  assert.ok((await incJobs()).some((j) => j.body.includes("mail-pull")), "WhatsApp at once");
  // the cron itself is not watched from within itself
  assert.deepEqual(await inc.watchCrons(sql, at("09:50"), "mail-pull"), []);
  await inc.beat("mail-pull", "start", "", { sql, now: at("09:55") });
  assert.deepEqual(await inc.watchCrons(sql, at("10:00")), ["back:mail-pull"]);
  assert.equal((await rowOf("cron:mail-pull")).status, "resolved");
  assert.ok((await incJobs()).some((j) => j.body.includes("נפתר")), "and a short 'resolved'");
});

test("server-fn errors that are not a MesError become an incident; a MesError does not", async () => {
  await fresh();
  const r = await settle(async () => {
    throw new Error("relation \"orders_x\" does not exist at 12345");
  });
  assert.equal(r.ok, false);
  const rows = (await raw(`select key, area, severity from incidents where area = 'server'`)) as { key: string; area: string; severity: string }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.key, 'server:Error: relation "orders_x" does not exist at #');
  const { MesError } = await import("@/lib/mes/api/core");
  await settle(async () => {
    throw new MesError("הודעה למשתמש");
  });
  assert.equal(((await raw(`select count(*)::int as n from incidents where area = 'server'`)) as { n: number }[])[0]!.n, 1);
});

test("10.12.2026: the menu photo cannot be read → an incident, one WhatsApp to the owner, and the pipeline re-alerts after 2 hours", async () => {
  await fresh();
  const p = await plant("מפעל ארוחות תקלה", { meals: true });
  const sql = await getSql();
  await liveWorker(at("09:40"));
  await raw(`update meal_auto_settings set relay_seen_at = $2::timestamptz where plant_id = $1`, [p.plantId, at("09:40").toISOString()]);
  const RESTAURANT = ((await raw(`select restaurant_chat from meal_auto_settings where plant_id = $1`, [p.plantId])) as { restaurant_chat: string }[])[0]!.restaurant_chat;
  const SENDER = ((await raw(`select photo_sender from meal_auto_settings where plant_id = $1`, [p.plantId])) as { photo_sender: string }[])[0]!.photo_sender;
  const ref = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64")}`;
  await raw(`insert into meal_wa_messages (plant_id, chat, msg_id, from_me, sender, sender_name, kind, body, at, media_ref) values ($1, $2, 'photo-x', false, $3, 'דורון', 'image', '', $4, $5)`, [p.plantId, RESTAURANT, SENDER, at("09:40").toISOString(), ref]);
  let calls = 0;
  useMealsVision({
    transcribe: async () => {
      calls++;
      throw new Error("AI provider 429: rate limited (key sk-test_abcdefghijklmnop)");
    },
    toHebrew: async () => "",
    translateDish: async () => ({ en: "", th: "", hi: "" }),
  });
  await react(sql, p.plantId, at("09:41"));
  assert.equal(calls, 2, "two tries in the same read, as before");
  const row = await rowOf("meals:menu-photo-read", p.plantId);
  assert.ok(row, "an incident");
  assert.equal(row.severity, "high");
  assert.equal(row.area, "meals");
  assert.ok(String(row.message).includes("429"), "the real error is kept");
  assert.ok(!String(row.message).includes("sk-test_abcdefghijklmnop") && !JSON.stringify(row.detail).includes("sk-test_abcdefghijklmnop"), "but not the key");
  // the meals alert itself went to the owner once (alertTom); the pipeline does not send the same failure a second time
  const ownerJobs = (await raw(`select chat from meal_wa_jobs where plant_id = $1 and idem like 'owner:photo-ai:%'`, [p.plantId])) as { chat: string }[];
  assert.equal(ownerJobs.length, 1, "one WhatsApp to the owner from the meals alert");
  assert.equal((await incJobs()).length, 0, "no second message from the pipeline for the same failure");
  // still open and not acknowledged after 2 hours: the pipeline re-alerts once (that one is its own); nothing at 30 minutes (14.12.2026)
  await liveWorker(at("10:12"));
  assert.deepEqual(await inc.dispatch(sql, row.id, at("10:12")), []);
  await liveWorker(at("11:42"));
  assert.deepEqual(await inc.dispatch(sql, row.id, at("11:42")), ["r120:wa"]);
  const jobs = await incJobs();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.chat, TOM_CHAT);
  assert.ok(jobs[0]!.body.includes("תמונת התפריט"));
});

test("one number for every module (the owner 13.12.2026): the plant identity's emergency WhatsApp first, then the meals owner chat", async () => {
  await fresh();
  const sql = await getSql();
  const home = (await homePlantId(sql))!;
  await raw(`insert into plant_profile (plant_id, recipients) values ($1, '{}'::jsonb) on conflict (plant_id) do update set recipients = '{}'::jsonb`, [home]);
  assert.equal((await inc.alertTarget(sql)).phone, "972501234567", "no emergency number: the meals owner chat");
  await raw(`update meal_auto_settings set owner_chat = '972509998877@c.us' where plant_id = $1`, [home]);
  assert.equal((await inc.alertTarget(sql)).phone, "972509998877", "with or without @c.us");
  await raw(`update plant_profile set recipients = '{"alerts_whatsapp": ["972580000005", "972521112233"]}'::jsonb where plant_id = $1`, [home]);
  assert.equal((await inc.alertTarget(sql)).phone, "972580000005", "the emergency WhatsApp wins, the first of the list");
  // the incidents screen shows that number; it is set only in the plant identity
  const { alertPhone } = inc;
  assert.equal(await alertPhone(sql, home, []), "972580000005");
  await raw(`update plant_profile set recipients = '{}'::jsonb where plant_id = $1`, [home]);
});

// ───────────── 14.12.2026: the night of 32 WhatsApps (the owner: "קיבלתי המון התראות, אני רוצה סוכן שעובר על הכל") ─────────────

test("14.12 rules: the night holds all but critical, links the owner needs survive the scrub, ops-watch is not stale after a GitHub gap", () => {
  const high = { severity: "high" as const, status: "open" as const, cycleAt: at("23:30").toISOString() };
  assert.deepEqual(dueAlerts(high, new Set(), at("23:30")), [], "high at 23:30: held for the morning");
  assert.deepEqual(dueAlerts({ ...high, severity: "critical" }, new Set(), at("23:30")), ["open"], "critical: at once, any hour (the owner 10.12)");
  assert.deepEqual(dueAlerts(high, new Set(), at("07:00", "2026-12-10")), ["open"], "07:00: told once, if still open");
  assert.deepEqual(dueAlerts({ ...high, severity: "critical" }, new Set(["open"]), at("01:30", "2026-12-10")), [], "no reminder at night");
  assert.deepEqual(dueAlerts({ ...high, status: "resolved" }, new Set(["open"]), at("02:00", "2026-12-10")), [], "'נפתר' waits for the morning");
  assert.deepEqual(dueAlerts({ ...high, status: "resolved" }, new Set(["open"]), at("07:05", "2026-12-10")), ["resolved"]);
  // a quiet (flap) cycle: nothing now, the 2-hour reminder if it really stays, and "נפתר" only after something went out
  const flap = { severity: "high" as const, status: "open" as const, cycleAt: at("10:00").toISOString() };
  assert.deepEqual(dueAlerts(flap, new Set(["quiet"]), at("10:00")), []);
  assert.deepEqual(dueAlerts(flap, new Set(["quiet"]), at("12:00")), ["r120"]);
  assert.deepEqual(dueAlerts({ ...flap, status: "resolved" }, new Set(["quiet"]), at("10:30")), [], "a flap that cleared again: silent");
  assert.deepEqual(dueAlerts({ ...flap, status: "resolved" }, new Set(["quiet", "r120"]), at("12:30")), ["resolved"]);

  const credit = "יתרת הקרדיט נמוכה. להטענה: https://vercel.com/4-0f71/~/ai · xAI: https://console.x.ai/ · ראו https://gold-mes.vercel.app/incidents";
  const kept = scrubText(credit);
  for (const link of ["https://vercel.com/4-0f71/~/ai", "https://console.x.ai/", "https://gold-mes.vercel.app/incidents"]) assert.ok(kept.includes(link), `"${link}" kept: ${kept}`);
  for (const bad of ["https://vercel.com/x?token=abc123", "https://evil.example.com/a", "https://vercel.com@evil.example.com/"]) {
    const out = scrubText(`see ${bad} now`);
    assert.ok(!out.includes("token=abc123") && !out.includes("evil.example"), `"${bad}" scrubbed: ${out}`);
  }

  // GitHub ran ops-watch at 07:13 and 16:50 on 13.12, nothing between: 10 hours is not stale any more; a whole day is, and it is high
  const beats = [{ name: "ops-watch", lastOkAt: null, lastStartAt: at("19:31", "2026-12-13").toISOString() }];
  assert.deepEqual(staleCrons(beats, at("07:40", "2026-12-14")), [], "12 hours after the last run: normal for GitHub's schedule");
  assert.deepEqual(staleCrons(beats, at("22:00", "2026-12-14")).map((s) => s.name), ["ops-watch"]);
  assert.equal(CRON_LIMITS["ops-watch"].severity, "high");
  assert.equal(KIOSK_SILENT_SEVERITY, "normal", "a clock nobody scanned at is the screen's, not a WhatsApp");
});

test("14.12: a system-cleared incident that comes back soon reopens quietly; a new cycle takes the severity reported now", async () => {
  await fresh();
  const p = await plant("מפעל הבהובים");
  const sql = await getSql();
  await liveWorker(at("09:00"));
  const r = await inc.reportIncident({ plantId: p.plantId, area: "mail", kind: "x", severity: "high", key: "t:flap", message: "נפל" }, { sql, now: at("09:00") });
  await liveWorker(at("09:10"));
  assert.ok(await inc.clearIncident(sql, p.plantId, "t:flap", at("09:10"), "back by itself"));
  assert.deepEqual(await levels(r!.id), ["1:open:wa", "1:resolved:wa"]);
  // back 20 minutes later: the same row, cycle 2, but no "חזרה" message
  await liveWorker(at("09:30"));
  const again = await inc.reportIncident({ plantId: p.plantId, area: "mail", kind: "x", severity: "high", key: "t:flap", message: "נפל שוב" }, { sql, now: at("09:30") });
  assert.ok(again?.reopened);
  assert.deepEqual((await levels(r!.id)).filter((l) => l.startsWith("2:")), ["2:quiet:"]);
  // cleared again: no "נפתר" either (nothing was said about this cycle)
  await liveWorker(at("09:40"));
  await inc.clearIncident(sql, p.plantId, "t:flap", at("09:40"), "back by itself");
  await inc.dispatch(sql, r!.id, at("09:41"));
  assert.deepEqual((await levels(r!.id)).filter((l) => l.startsWith("2:")), ["2:quiet:"]);
  // the third time it stays open for 2 hours: one reminder, so a real outage is still told
  await inc.reportIncident({ plantId: p.plantId, area: "mail", kind: "x", severity: "high", key: "t:flap", message: "נפל" }, { sql, now: at("10:00") });
  await liveWorker(at("12:01"));
  await inc.incidentTick(at("12:01"), { sql, ages: {} });
  assert.deepEqual((await levels(r!.id)).filter((l) => l.startsWith("3:")), ["3:quiet:", "3:r120:wa"]);

  // a check lowered in code (high → normal) used to stay high forever ("severity only rises"); the next cycle takes the new severity
  await inc.clearIncident(sql, p.plantId, "t:flap", at("12:30"), "back");
  await inc.reportIncident({ plantId: p.plantId, area: "mail", kind: "x", severity: "normal", key: "t:flap", message: "נפל" }, { sql, now: at("09:00", "2026-12-10") });
  assert.equal((await rowOf("t:flap", p.plantId)).severity, "normal");
});

test("14.12: the AI out of credit is ONE incident (mail:ai-down), not also mail:pull flapping open / resolved", async () => {
  await fresh();
  const p = await plant("מפעל מייל");
  const sql = await getSql();
  await liveWorker(at("02:50"));
  const aiErr = "ה־AI לא זמין (grok-4.5 ענה 403) — המייל נשאר בתיבה וייקרא כשה־AI יחזור";
  await mailPullIncidents([{ plantId: p.plantId, ran: true, saved: 0, error: aiErr, alerts: 0, aiDown: true }], { sql, now: at("02:50") });
  assert.equal(await rowOf("mail:pull", p.plantId), undefined, "the AI's 403 is not a failed pull");
  // a real pull failure is still mail:pull, and a clean pull clears it
  await mailPullIncidents([{ plantId: p.plantId, ran: true, saved: 0, error: "invalid_grant", alerts: 0, aiDown: false }], { sql, now: at("08:00") });
  assert.equal((await rowOf("mail:pull", p.plantId)).status, "open");
  await mailPullIncidents([{ plantId: p.plantId, ran: true, saved: 1, error: "", alerts: 0, aiDown: false }], { sql, now: at("08:10") });
  assert.equal((await rowOf("mail:pull", p.plantId)).status, "resolved");
});
