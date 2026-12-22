// עותק ההמתנה ב־GOLD-SERVER (הבעלים 30.11.2026: "תתקין וואטסאפ במחשב GOLD-SERVER"): שני workers על אותו מספר וואטסאפ.
// הוכחות: משימה נלקחת פעם אחת גם כששני workers מתחרים עליה; עותק ההמתנה לוקח רק כשהראשי שותק יותר מ־5 דקות; worker
// שהוואטסאפ שלו לא מחובר לא לוקח ולא נחשב חי; כישלון מ־worker שכבר לא מחזיק במשימה לא מבטל אותה; ההתראה הכללית רק כשכולם שותקים,
// ולכל worker לחוד הודעה נפרדת; הקוד לסריקה מגיע למסך ולא ללוג. שעון מדומה, מצב בדיקה, מייל לתוך sink — שום דבר לא יוצא באמת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { jobAges } from "@/lib/mes/health.server";
import { handleMealsRelay, workerKeyHash } from "@/modules/meals/server/relay.server";
import { ingestRead, tick } from "@/modules/meals/server/automation.server";
import { getSql } from "@/lib/db";
import { GOLD_HOST_VERSION } from "@/lib/mes/rules/gold-host";
import { relayTexts, standbyMayTake, waKey, workerTexts } from "@/modules/meals/rules/relay-watch";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TOKEN = "s".repeat(40);
process.env.MEALS_AUTOMATION_ENABLED = "true";
delete process.env.MEALS_AUTOMATION_DRY_RUN;
process.env.MEALS_WA_RELAY_TOKEN = TOKEN;

const TEAM = "972580000001-1500000001@g.us";
const RESTAURANT = "120363900000000002@g.us";
/** שעון ישראל = UTC+2. 30.11.2026 שני */
const at = (hm: string, day = "2026-11-30") => new Date(`${day}T${hm}:00+02:00`);
/**
 * The test clock is 30.11.2026 10:00 Israel time, running on from there (JavaScript clock only; the database's now() does not move).
 * The screens read `new Date()`, and a worker row written "at 10:00" of 30.11 was dropped from them once the real clock was a week later
 * (main went red on 7.12.2026: `gs` undefined). Same kind of pin as plan-clock.ts; no assertion changed.
 */
{
  const RealDate = Date;
  const offset = at("10:00").getTime() - RealDate.now();
  class PinnedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as [number]));
    }
    static override now() {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
}
const plus = (d: Date, sec: number) => new Date(d.getTime() + sec * 1000);

type Mail = { to: string[]; subject: string; text: string };
const sink: Mail[] = [];
(globalThis as { __nativMailSink__?: unknown[] }).__nativMailSink__ = sink;

async function plant(name: string) {
  const uid = `rs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  // the relay / the install's backups are the home plant's (core.homePlantId, multi-plant push 8.12): this test's plant is the install's first
  await raw(`update plants set created_at = (select min(created_at) from plants) - interval '1 second' where id = $1`, [p.plantId]);
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [p.plantId]);
  await raw(`insert into meal_settings (plant_id, cutoff_minute) values ($1, 660) on conflict (plant_id) do update set cutoff_minute = 660`, [p.plantId]);
  const { sealSecret } = await import("@/lib/mes/mail/secret.server");
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
  await raw(`update meal_auto_settings set enabled = false`);
  await raw(`update meal_wa_jobs set status = 'done' where status in ('pending', 'taken')`);
  await raw(`delete from meal_relay_workers`);
  await raw(`insert into meal_auto_settings (plant_id, enabled, owner_chat) values ($1, true, 'owner@c.us')`, [p.plantId]);
  return { uid, plantId: p.plantId as string };
}

/** עותק ההמתנה, עם מפתח משלו (כמו "מפתח ל־GOLD-SERVER" במסך) */
async function standbyKey(id = "gold-server") {
  const key = `gfw_${"ab".repeat(24)}`;
  await raw(`insert into meal_relay_workers (worker_id, role, token_hash, token_created_at) values ($1, 'standby', $2, now()) on conflict (worker_id) do update set role = 'standby', token_hash = excluded.token_hash`, [id, workerKeyHash(key)]);
  return key;
}

const call = async (action: string, now: Date, init: { method?: string; body?: unknown; query?: string; token?: string } = {}) => {
  const res = await handleMealsRelay(
    new Request(`http://x/api/meals-relay/${action}${init.query ?? ""}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${init.token ?? TOKEN}`, "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
    action,
    now,
  );
  return { status: res.status, body: (await res.json()) as any };
};
/** מחשב הבוטים (הסוד הקבוע, ‎?worker=bot-box) ו־GOLD-SERVER (המפתח שלו) */
const botBox = (now: Date, wa = "") => call("jobs", now, { query: `?max=5&worker=bot-box${wa ? `&wa=${wa}` : ""}` });
const goldServer = (key: string, now: Date, wa = "connected") => call("jobs", now, { token: key, query: `?max=5&worker=bot-box&wa=${wa}&v=${GOLD_HOST_VERSION}` });

async function job(plantId: string, o: { idem: string; created: Date; status?: string; taken?: Date; takenBy?: string; attempts?: number; kind?: string }) {
  const id = crypto.randomUUID();
  await raw(
    `insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, status, attempts, created_at, taken_at, taken_by) values ($1, $2, $3, $4, 'x', $5, true, $6, $7, $8::timestamptz, $9::timestamptz, $10)`,
    [id, plantId, o.kind ?? "send_text", TEAM, o.idem, o.status ?? "pending", o.attempts ?? 0, o.created.toISOString(), o.taken?.toISOString() ?? null, o.takenBy ?? null],
  );
  return id;
}
const jobRow = async (id: string) => (await raw(`select status, attempts, taken_by, error from meal_wa_jobs where id = $1`, [id]))[0] as { status: string; attempts: number; taken_by: string | null; error: string };
const workerRow = async (id: string) =>
  (await raw(`select role, wa_state, qr, to_json(seen_at)#>>'{}' as seen_at, to_json(ok_at)#>>'{}' as ok_at, version from meal_relay_workers where worker_id = $1`, [id]))[0] as
    | { role: string; wa_state: string; qr: string; seen_at: string | null; ok_at: string | null; version: string }
    | undefined;
const relaySeen = async (plantId: string) => {
  const t = ((await raw(`select to_json(relay_seen_at)#>>'{}' as t from meal_auto_settings where plant_id = $1`, [plantId]))[0] as { t: string | null }).t;
  return t ? new Date(t).toISOString() : null;
};
const isoOf = (t: string | null | undefined) => (t ? new Date(t).toISOString() : null);

function captureLog() {
  const lines: string[] = [];
  const log = console.log;
  const err = console.error;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  return { lines, restore: () => ((console.log = log), (console.error = err)) };
}

test("rules: the standby takes only when no other primary worked in the last 2 minutes (the owner 16.12: real backup); a message id from either worker has one key", () => {
  const now = at("10:00");
  const w = (workerId: string, role: "primary" | "standby", minAgo: number | null) => ({ workerId, role, okAt: minAgo === null ? null : plus(now, -minAgo * 60).toISOString() });
  assert.equal(standbyMayTake("gold-server", [w("bot-box", "primary", 1), w("gold-server", "standby", 0)], now), false);
  assert.equal(standbyMayTake("gold-server", [w("bot-box", "primary", 3), w("gold-server", "standby", 0)], now), true);
  assert.equal(standbyMayTake("gold-server", [w("bot-box", "primary", 1.9), w("gold-server", "standby", 0)], now), false);
  assert.equal(standbyMayTake("gold-server", [w("bot-box", "primary", null)], now), true);
  assert.equal(standbyMayTake("gold-server", [], now), true);
  assert.equal(waKey("false_120363900000000002@g.us_3EB0A1B2C3_972500000001@c.us"), "3EB0A1B2C3");
  assert.equal(waKey("true_972500000001@c.us_3EB0FFFF"), "3EB0FFFF");
  assert.equal(waKey("3EB0A1B2C3"), "3EB0A1B2C3");
});

test("a worker key: the worker is who the key says (not what it claims), an unknown or malformed key is refused, the site's version comes back", async () => {
  await plant("מפעל מפתח");
  const key = await standbyKey();
  const r = await goldServer(key, at("10:00"));
  assert.equal(r.status, 200);
  assert.equal(r.body.latest, GOLD_HOST_VERSION);
  assert.equal((await workerRow("gold-server"))!.version, GOLD_HOST_VERSION);
  assert.equal(await workerRow("bot-box"), undefined, "?worker=bot-box from a worker key is ignored");
  assert.equal((await call("jobs", at("10:00"), { token: `gfw_${"cd".repeat(24)}` })).status, 401);
  assert.equal((await call("jobs", at("10:00"), { token: "gfw_short" })).status, 401);
  // a worker key works also when the fixed secret is not set on the site
  delete process.env.MEALS_WA_RELAY_TOKEN;
  try {
    assert.equal((await goldServer(key, at("10:01"))).status, 200);
    assert.equal((await botBox(at("10:01"))).status, 503);
  } finally {
    process.env.MEALS_WA_RELAY_TOKEN = TOKEN;
  }
});

test("standby: while the bots' computer works, GOLD-SERVER only reports in; after 2 silent minutes it takes the jobs, and stops again when the primary is back", async () => {
  const p = await plant("מפעל המתנה");
  const key = await standbyKey();
  // the primary is alive (it asked a minute ago, and took nothing: the job came after)
  await botBox(at("09:59"));
  const a = await job(p.plantId, { idem: "sb-a:2026-11-30", created: at("10:00") });
  const idle = await goldServer(key, at("10:00"));
  assert.deepEqual(idle.body.jobs, []);
  assert.equal(idle.body.standby, true);
  assert.equal((await jobRow(a)).status, "pending", "the standby does not touch the job");
  // the standby's own heartbeat counts (it is alive and connected)
  assert.equal(await relaySeen(p.plantId), at("10:00").toISOString());
  assert.equal(isoOf((await workerRow("gold-server"))!.ok_at), at("10:00").toISOString());
  // 2 minutes after the primary's last call: still waiting; past 2 minutes: it takes
  assert.deepEqual((await goldServer(key, plus(at("10:00"), 30))).body.jobs, []);
  const took = await goldServer(key, plus(at("10:01"), 30));
  assert.deepEqual(took.body.jobs.map((j: { id: string }) => j.id), [a]);
  assert.equal((await jobRow(a)).taken_by, "gold-server");
  // the primary comes back: the standby steps aside again
  const b = await job(p.plantId, { idem: "sb-b:2026-11-30", created: at("10:06") });
  assert.deepEqual((await botBox(at("10:07"))).body.jobs.map((j: { id: string }) => j.id), [b]);
  const c = await job(p.plantId, { idem: "sb-c:2026-11-30", created: at("10:08") });
  assert.deepEqual((await goldServer(key, plus(at("10:08"), 30))).body.jobs, [], "the primary called 90 s ago");
  assert.equal((await jobRow(c)).status, "pending");
});

test("a worker whose WhatsApp is not connected takes nothing and is not alive: GOLD-SERVER waiting for the scan, a primary that reports it is unlinked", async () => {
  const p = await plant("מפעל קישור");
  const key = await standbyKey();
  const a = await job(p.plantId, { idem: "qr-a:2026-11-30", created: at("10:00") });
  await raw(`update meal_auto_settings set relay_seen_at = $2::timestamptz where plant_id = $1`, [p.plantId, at("09:00").toISOString()]);
  const r = await goldServer(key, at("10:01"), "waiting_qr");
  assert.deepEqual(r.body.jobs, []);
  assert.equal(r.body.paused, "waiting_qr");
  assert.equal(await relaySeen(p.plantId), at("09:00").toISOString(), "not counted as alive");
  const w = (await workerRow("gold-server"))!;
  assert.equal(w.wa_state, "waiting_qr");
  assert.equal(w.ok_at, null);
  assert.equal(isoOf(w.seen_at), at("10:01").toISOString());
  assert.equal((await jobRow(a)).status, "pending");
  // the primary says its WhatsApp is unlinked: it takes nothing, and the standby (connected) takes over after 2 minutes
  await botBox(at("10:02"));
  await botBox(at("10:03"), "logged_out");
  assert.equal((await jobRow(a)).status, "taken");
  await raw(`update meal_wa_jobs set status = 'pending', taken_by = null where id = $1`, [a]);
  assert.deepEqual((await botBox(at("10:04"), "logged_out")).body.jobs, []);
  assert.deepEqual((await goldServer(key, plus(at("10:03"), 30))).body.jobs, [], "the primary worked at 10:02, inside 2 minutes");
  assert.deepEqual((await goldServer(key, plus(at("10:04"), 30))).body.jobs.map((j: { id: string }) => j.id), [a]);
});

test("two workers racing for one job: exactly one gets it, also at the same instant; the lease hands it to the other only after 10 minutes, with verify", async () => {
  const p = await plant("מפעל מרוץ");
  const key = await standbyKey();
  // both are primaries here, so nothing but the claim itself keeps them apart
  await raw(`update meal_relay_workers set role = 'primary' where worker_id = 'gold-server'`);
  for (let round = 0; round < 5; round++) {
    const id = await job(p.plantId, { idem: `race-${round}:2026-11-30`, created: at("10:00") });
    const now = plus(at("10:01"), round);
    const [x, y] = await Promise.all([botBox(now), goldServer(key, now)]);
    const got = [...x.body.jobs, ...y.body.jobs].filter((j: { id: string }) => j.id === id);
    assert.equal(got.length, 1, `round ${round}: handed ${got.length} times`);
    const r = await jobRow(id);
    assert.equal(r.attempts, 1);
    assert.equal(r.taken_by, x.body.jobs.length ? "bot-box" : "gold-server");
    await raw(`update meal_wa_jobs set status = 'done' where id = $1`, [id]);
  }
  // the holder dies mid-send: inside the lease nobody else gets it; after 10 minutes the other one gets it, once, with verify
  const id = await job(p.plantId, { idem: "race-lease:2026-11-30", created: at("10:20") });
  assert.equal((await botBox(at("10:21"))).body.jobs.length, 1);
  assert.deepEqual((await goldServer(key, at("10:25"))).body.jobs, []);
  const again = await goldServer(key, at("10:32"));
  assert.deepEqual(again.body.jobs.map((j: { id: string; verify: boolean }) => [j.id, j.verify]), [[id, true]]);
  assert.equal((await jobRow(id)).taken_by, "gold-server");
  assert.deepEqual((await botBox(at("10:32"))).body.jobs, []);
});

test("results across workers: a failure from the worker that lost the job is ignored; a success from either closes it, and the other's result is a no-op", async () => {
  const p = await plant("מפעל תוצאה");
  const key = await standbyKey();
  await raw(`update meal_relay_workers set role = 'primary' where worker_id = 'gold-server'`);
  const id = await job(p.plantId, { idem: "res:2026-11-30", created: at("10:00") });
  await botBox(at("10:01"));
  await goldServer(key, at("10:12")); // the lease ran out: now GOLD-SERVER holds it
  assert.equal((await jobRow(id)).taken_by, "gold-server");
  const log = captureLog();
  try {
    // the bots' computer comes back with a late "not found in the chat": it no longer holds the job, nothing changes
    const late = await call("result", at("10:13"), { method: "POST", query: "?worker=bot-box", body: { id, ok: false, error: "not found in the chat after sending" } });
    assert.equal(late.body.ignored, true);
  } finally {
    log.restore();
  }
  assert.equal((await jobRow(id)).status, "taken");
  // GOLD-SERVER finds it sent (verify) and reports success; a second report from anyone is a no-op
  assert.equal((await call("result", at("10:14"), { method: "POST", token: key, body: { id, ok: true, waMessageId: "3EB0" } })).body.ok, true);
  assert.equal((await jobRow(id)).status, "done");
  assert.deepEqual((await call("result", at("10:15"), { method: "POST", query: "?worker=bot-box", body: { id, ok: true, waMessageId: "x" } })).body, { ok: true, already: true });
  // a failure from the holder itself still counts (one more try, then the owner)
  const id2 = await job(p.plantId, { idem: "res2:2026-11-30", created: at("10:20") });
  await goldServer(key, at("10:21"));
  await call("result", at("10:22"), { method: "POST", token: key, body: { id: id2, ok: false, error: "not found in the chat after sending" } });
  assert.equal((await jobRow(id2)).status, "pending");
});

test("pairing: GOLD-SERVER's QR reaches the meals screen and never the log; connected clears it; the screen shows each worker", async () => {
  const p = await plant("מפעל QR");
  const key = await standbyKey();
  const log = captureLog();
  try {
    await call("status", at("10:00"), { method: "POST", token: key, body: { state: "waiting_qr", qr: "2@QRREF-SECRET,abc", version: GOLD_HOST_VERSION, computer: "GOLD-SERVER" } });
    await goldServer(key, at("10:00"), "waiting_qr");
  } finally {
    log.restore();
  }
  assert.ok(!log.lines.join("\n").includes("QRREF"), "the QR is not logged");
  assert.equal((await workerRow("gold-server"))!.qr, "2@QRREF-SECRET,abc", "a jobs call while waiting keeps the QR");
  await botBox(at("10:00"));
  asUser(p.uid);
  const { mealsAutomation, mealsWorkers } = await import("@/modules/meals/automation-api");
  const view = must(await mealsAutomation());
  const gs = view.workers.find((w) => w.workerId === "gold-server")!;
  assert.equal(gs.role, "standby");
  assert.equal(gs.waState, "waiting_qr");
  assert.equal(gs.minutes, null);
  assert.ok(view.standbyKeyAt);
  // the QR on the screen only while it is fresh (the JavaScript clock is the test clock: it was written "at 10:00" of the test clock)
  await raw(`update meal_relay_workers set qr_at = $1::timestamptz where worker_id = 'gold-server'`, [new Date().toISOString()]);
  assert.equal(must(await mealsWorkers()).workers.find((w) => w.workerId === "gold-server")!.qr, "2@QRREF-SECRET,abc");
  await raw(`update meal_relay_workers set qr_at = $1::timestamptz where worker_id = 'gold-server'`, [plus(new Date(), -300).toISOString()]);
  assert.equal(must(await mealsWorkers()).workers.find((w) => w.workerId === "gold-server")!.qr, "");
  // scanned: connected, the QR is gone from the database
  await call("status", at("10:01"), { method: "POST", token: key, body: { state: "connected" } });
  const w = (await workerRow("gold-server"))!;
  assert.equal(w.wa_state, "connected");
  assert.equal(w.qr, "");
});

test("the owner makes GOLD-SERVER's key on the screen: shown once, only its sha256 kept, a new key cancels the old one; an admin who is not the owner cannot", async () => {
  const p = await plant("מפעל מפתח מסך");
  asUser(p.uid);
  const { createMealsWorkerKey } = await import("@/modules/meals/automation-api");
  const first = must(await createMealsWorkerKey());
  assert.match(first.key, /^gfw_[0-9a-f]{48}$/);
  const stored = (await raw(`select token_hash, role from meal_relay_workers where worker_id = 'gold-server'`))[0] as { token_hash: string; role: string };
  assert.equal(stored.token_hash, workerKeyHash(first.key));
  assert.equal(stored.role, "standby");
  assert.ok(!JSON.stringify(first.view).includes(first.key.slice(4)), "the key is not part of the view");
  assert.equal((await goldServer(first.key, at("10:00"))).status, 200);
  const second = must(await createMealsWorkerKey());
  assert.equal((await goldServer(first.key, at("10:01"))).status, 401);
  assert.equal((await goldServer(second.key, at("10:01"))).status, 200);
  // an admin (not the owner) sees the screen but cannot make a key
  const admin = `rs-admin-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'אדמין', $2, true)`, [admin, `${admin}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'אדמין', 'manager', 'admin')`, [admin, p.plantId]);
  asUser(admin);
  const refused = await createMealsWorkerKey();
  assert.equal(refused.ok, false);
});

test("alerts: one worker down while the other works = one notice for that worker, no 'all down'; both down = only the 'all down' alert", async () => {
  process.env.MEALS_ALERT_EMAIL = "ops@t.test";
  sink.length = 0;
  try {
    const p = await plant("מפעל התראות");
    const key = await standbyKey();
    await botBox(at("10:00"));
    await goldServer(key, at("10:00"));
    await tick(at("10:05"));
    assert.equal(sink.length, 0, "both fine");
    // GOLD-SERVER goes quiet; the bots' computer goes on
    await botBox(at("10:10"));
    await botBox(at("10:14"));
    await tick(at("10:15"));
    assert.deepEqual(sink.map((m) => m.subject), [workerTexts.downSubject("gold-server")]);
    assert.match(sink[0]!.text, /עותק ההמתנה/);
    assert.match(sink[0]!.text, /הארוחות ממשיכות/);
    await botBox(at("10:19"));
    await tick(at("10:20"));
    assert.equal(sink.length, 1, "once per outage");
    // it is back
    await goldServer(key, at("10:21"));
    await botBox(at("10:21"));
    await tick(at("10:22"));
    assert.deepEqual(sink.map((m) => m.subject), [workerTexts.downSubject("gold-server"), workerTexts.upSubject("gold-server")]);
    // now both go quiet: only the "all down" alert, no per-worker notice
    sink.length = 0;
    await tick(at("10:40"));
    assert.deepEqual(sink.map((m) => m.subject), [relayTexts.downSubject]);
    // a standby that never connected (waiting for the scan) while the primary works: one notice saying a scan is needed
    sink.length = 0;
    await raw(`delete from meal_relay_workers where worker_id = 'gold-server'`);
    await raw(`delete from meal_auto_actions where plant_id = $1 and ref like 'relay%'`, [p.plantId]);
    await standbyKey();
    await botBox(at("11:00"));
    await goldServer(key, at("11:00"), "waiting_qr");
    await tick(at("11:01"));
    assert.deepEqual(sink.map((m) => m.subject), [workerTexts.downSubject("gold-server")]);
    assert.match(sink[0]!.text, /מכשירים מקושרים/);
    assert.equal(p.plantId.length > 0, true);
  } finally {
    delete process.env.MEALS_ALERT_EMAIL;
  }
});

test("/api/health: each worker's age next to the overall one; a worker that never connected is null", async () => {
  await plant("מפעל בריאות שניים");
  const key = await standbyKey();
  await raw(`insert into meal_relay_workers (worker_id, role, seen_at, ok_at) values ('bot-box', 'primary', now() - interval '3 minutes', now() - interval '3 minutes')`);
  await goldServer(key, new Date(), "waiting_qr");
  const ages = await jobAges();
  assert.equal(ages.mealsWorkers?.["bot-box"], 3);
  assert.equal(ages.mealsWorkers?.["gold-server"], null);
});

test("the same message read by both workers under different ids (WhatsApp Web vs GOLD-SERVER) is kept once, and its photo is asked for once", async () => {
  const p = await plant("מפעל כפל");
  const sql = await getSql();
  const now = at("09:40");
  const photo = { kind: "image", fromMe: false, sender: "972500000001", senderName: "דורון", body: "", at: at("09:35").toISOString() };
  const web = await ingestRead(sql, { plant_id: p.plantId, chat: RESTAURANT }, [{ ...photo, id: `false_${RESTAURANT}_3EB0PHOTO1_972500000001@c.us` }], now);
  assert.equal(web.length, 1);
  const lib = await ingestRead(sql, { plant_id: p.plantId, chat: RESTAURANT }, [{ ...photo, id: "3EB0PHOTO1" }, { ...photo, id: "3EB0PHOTO2" }], now);
  assert.deepEqual(lib, ["3EB0PHOTO2"], "the first photo is already known");
  const back = await ingestRead(sql, { plant_id: p.plantId, chat: RESTAURANT }, [{ ...photo, id: `false_${RESTAURANT}_3EB0PHOTO2_972500000001@c.us` }], now);
  assert.deepEqual(back, []);
  const rows = await raw(`select msg_id from meal_wa_messages where plant_id = $1 order by msg_id`, [p.plantId]);
  assert.equal(rows.length, 2);
});

// ── GOLD FLOW Server as the primary (integration 10.12.2026, rules/primary-cutover.ts): watch → parity → live, a swap of the two roles ──
test("primary cutover, the rule: watch until connected and a sent test in 24 h; parity when both; live when the program is the primary", async () => {
  const { primaryCutover } = await import("@/modules/meals/rules/primary-cutover");
  const now = new Date("2026-12-10T10:00:00Z");
  const w = (role: "primary" | "standby", okAt: string | null, waState = "connected") => [{ workerId: "gold-server", role, okAt, waState }];
  const sent = [{ workerId: "gold-server", status: "sent", at: "2026-12-10T08:00:00Z" }];
  assert.deepEqual(primaryCutover("gold-server", [], sent, now), { mode: "watch", ready: false, why: ["no-server"] });
  assert.deepEqual(primaryCutover("gold-server", w("standby", "2026-12-10T09:58:00Z"), [], now).why, ["no-test"]);
  assert.deepEqual(primaryCutover("gold-server", w("standby", "2026-12-10T09:50:00Z"), sent, now).why, ["not-connected"], "silent 10 minutes");
  assert.deepEqual(primaryCutover("gold-server", w("standby", "2026-12-10T09:58:00Z", "waiting_qr"), sent, now).why, ["not-connected"]);
  assert.deepEqual(primaryCutover("gold-server", w("standby", "2026-12-10T09:58:00Z"), [{ ...sent[0]!, at: "2026-12-09T08:00:00Z" }], now).why, ["no-test"], "a test older than 24 h");
  assert.deepEqual(primaryCutover("gold-server", w("standby", "2026-12-10T09:58:00Z"), [{ ...sent[0]!, status: "failed" }], now).why, ["no-test"]);
  assert.deepEqual(primaryCutover("gold-server", w("standby", "2026-12-10T09:58:00Z"), sent, now), { mode: "parity", ready: true, why: [] });
  assert.equal(primaryCutover("gold-server", w("primary", null, "logged_out"), [], now).mode, "live", "live is the role, whatever the state");
});

test("primary cutover on the screen: refused before the bar; the owner swaps the roles with a reason, jobs follow the new primary, and undo swaps back", async () => {
  const p = await plant("מפעל ראשי");
  const key = await standbyKey();
  const t0 = new Date();
  await botBox(t0);
  await goldServer(key, t0);
  asUser(p.uid);
  const { mealsAutomation, setMealsPrimary } = await import("@/modules/meals/automation-api");
  const set = (live: boolean, reason: string) => setMealsPrimary({ live, reason } as never);
  assert.deepEqual(must(await mealsAutomation()).primary, { mode: "watch", ready: false, why: ["no-test"] });
  const early = await set(true, "מעבר");
  assert.equal(early.ok, false, "not before the bar");
  assert.equal((await workerRow("gold-server"))!.role, "standby");

  // a test message from the program reached a phone: parity
  await raw(`insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, status, created_at, done_at) values ($1, $2, 'send_text', '972500000009@c.us', 'x', $3, false, 'done', $4::timestamptz, $4::timestamptz)`, [
    crypto.randomUUID(),
    p.plantId,
    `wtest:gold-server:${crypto.randomUUID()}`,
    t0.toISOString(),
  ]);
  assert.equal(must(await mealsAutomation()).primary.mode, "parity");
  assert.equal((await set(true, " ")).ok, false, "a reason is required");

  const live = must(await set(true, "המחשב החדש יציב"));
  assert.equal(live.primary.mode, "live");
  assert.equal((await workerRow("gold-server"))!.role, "primary");
  assert.equal((await workerRow("bot-box"))!.role, "standby", "the bots' computer keeps running, as the standby");
  const logged = await raw(`select action, reason from delivery_actions where plant_id = $1 and action = 'mealsPrimary' order by at`, [p.plantId]);
  assert.deepEqual(logged.map((r: any) => r.reason), ["המחשב החדש יציב"]);

  // a job now goes to the program; the bots' computer (standby, the primary alive) takes nothing
  const id = await job(p.plantId, { idem: `pc-a:${crypto.randomUUID()}`, created: plus(t0, 10) });
  assert.deepEqual((await botBox(plus(t0, 20), "connected")).body.jobs, [], "the standby waits while the program works");
  assert.equal((await goldServer(key, plus(t0, 30))).body.jobs.length, 1);
  assert.equal((await jobRow(id)).taken_by, "gold-server");

  // undo: the same switch, with a reason
  assert.equal(must(await set(false, "בדיקה של החזרה")).primary.mode, "parity");
  assert.equal((await workerRow("gold-server"))!.role, "standby");
  assert.equal((await workerRow("bot-box"))!.role, "primary");

  // an admin who is not the owner cannot switch
  const admin = `rs-admin-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'אדמין', $2, true)`, [admin, `${admin}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'אדמין', 'manager', 'admin')`, [admin, p.plantId]);
  asUser(admin);
  assert.equal((await set(true, "ניסיון")).ok, false);
});
