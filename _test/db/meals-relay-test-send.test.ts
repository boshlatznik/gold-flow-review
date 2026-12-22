// הודעת ניסיון ל־worker מסוים (הבעלים 1.12.2026: "תבצע שליחת הודעת ניסיון לטלפון שלי"). הוכחות: היעד (רק ה־worker הנקוב לוקח, גם עותק המתנה
// כשהראשי חי), לא נשלחת פעמיים, הרשאה (בעלים בלבד, מספר תקין, worker מחובר, הודעה בדקה), פקיעה אחרי 10 דקות, והתוצאה על המסך.
// שעון מדומה, שום דבר לא יוצא באמת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleMealsRelay, workerKeyHash } from "@/modules/meals/server/relay.server";
import { GOLD_HOST_VERSION } from "@/lib/mes/rules/gold-host";
import { israeliMobile } from "@/modules/meals/rules/relay-watch";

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
  await raw(`delete from meal_wa_jobs where split_part(idem, ':', 1) = 'wtest'`);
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

async function plantNoReset(name: string) {
  const uid = `rs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [p.plantId]);
  return { uid, plantId: p.plantId as string };
}

const botBox = (now: Date, wa = "connected") => call("jobs", now, { query: `?max=5&worker=bot-box&wa=${wa}` });
const goldServer = (key: string, now: Date, wa = "connected") => call("jobs", now, { token: key, query: `?max=5&worker=bot-box&wa=${wa}&v=${GOLD_HOST_VERSION}` });
const view = async () => must(await (await import("@/modules/meals/automation-api")).mealsAutomation());
const send = async (workerId: string, phone: string) => (await import("@/modules/meals/automation-api")).sendMealsWorkerTest({ workerId, phone } as never);
const testJobs = async (plantId: string) => (await raw(`select id, status, error, chat, body, dry_run, taken_by, attempts, idem from meal_wa_jobs where plant_id = $1 and split_part(idem, ':', 1) = 'wtest' order by created_at`, [plantId])) as { id: string; status: string; error: string; chat: string; body: string; dry_run: boolean; taken_by: string | null; attempts: number; idem: string }[];

test("israeliMobile: 05X, +972, 972, 00972, spaces and dashes normalise to 972…; landlines, short and foreign numbers are refused", () => {
  for (const ok of ["050-1234567", "0501234567", "+972 50 123 4567", "972501234567", "00972501234567", "(052) 123-4567"]) assert.equal(israeliMobile(ok), ok.includes("052") ? "972521234567" : "972501234567", ok);
  for (const bad of ["", "03-1234567", "0401234567", "05012345", "+1 415 555 2671", "abc", "97250123456", "0501234567890"]) assert.equal(israeliMobile(bad), null, bad);
});

test("a test message is queued for ONE worker: real (not dry), fixed Hebrew text with the worker id and time, the owner's phone as 972…@c.us", async () => {
  const p = await plant("מפעל ניסיון");
  await raw(`update members set phone = '050-7654321' where user_id = $1`, [p.uid]);
  await raw(`insert into meal_relay_workers (worker_id, role, wa_state, ok_at, seen_at) values ('bot-box', 'primary', 'connected', now(), now())`);
  asUser(p.uid);
  assert.equal((await view()).testPhone, "972507654321", "the default is the owner's stored phone");
  const r = must(await send("bot-box", "052-111 2233"));
  const [j] = await testJobs(p.plantId);
  assert.equal(j!.status, "pending");
  assert.equal(j!.chat, "972521112233@c.us");
  assert.equal(j!.dry_run, false, "a test is a real send even when the automation is in test mode");
  assert.match(j!.body, /^הודעת ניסיון מ־GOLD FLOW · bot-box · \d{2}:\d{2}$/);
  assert.match(j!.idem, /^wtest:bot-box:[0-9a-f-]{36}$/);
  assert.equal(r.tests[0]!.status, "pending");
});

test("targeting: only the named worker takes it; a standby takes its own test while the primary is alive; the primary ignores a test for the standby", async () => {
  const p = await plant("מפעל יעד");
  const key = await standbyKey();
  await botBox(at("10:00"));
  await goldServer(key, at("10:00"));
  await raw(`update meal_relay_workers set ok_at = now(), wa_state = 'connected', seen_at = now()`);
  asUser(p.uid);
  const now = new Date();
  must(await send("gold-server", "0501234567"));
  // the primary (alive, connected) does not take a test meant for the standby
  const prim = await call("jobs", now, { query: "?max=5&worker=bot-box&wa=connected" });
  assert.deepEqual(prim.body.jobs, []);
  // the standby takes it although the primary is alive
  const gs = await goldServer(key, now);
  assert.equal(gs.body.jobs.length, 1);
  assert.equal(gs.body.jobs[0].kind, "send_text");
  assert.equal(gs.body.jobs[0].verify, false);
  assert.equal((await testJobs(p.plantId))[0]!.taken_by, "gold-server");
  // the standby still takes nothing else while the primary is alive
  await raw(`insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at) values ($1, $2, 'send_text', $3, 'x', 'warn:2026-12-01', true, now())`, [crypto.randomUUID(), p.plantId, TEAM]);
  await raw(`update meal_relay_workers set ok_at = now() where worker_id = 'bot-box'`);
  assert.deepEqual((await goldServer(key, now)).body.jobs, []);
  assert.equal((await botBox(now)).body.jobs.length, 1, "the primary takes the ordinary job");
});

test("never sent twice: a taken test is not handed again after the lease, even to its own worker; a failed result is not retried", async () => {
  const p = await plant("מפעל פעם אחת");
  await raw(`insert into meal_relay_workers (worker_id, role, wa_state, ok_at, seen_at) values ('bot-box', 'primary', 'connected', now(), now())`);
  asUser(p.uid);
  must(await send("bot-box", "0501234567"));
  const now = new Date();
  const first = await call("jobs", now, { query: "?max=5&worker=bot-box&wa=connected" });
  assert.equal(first.body.jobs.length, 1);
  const id = first.body.jobs[0].id as string;
  // not reported: 11 minutes later it is expired, never handed with verify
  const later = plus(now, 11 * 60);
  assert.deepEqual((await call("jobs", later, { query: "?max=5&worker=bot-box&wa=connected" })).body.jobs, []);
  const [j] = await testJobs(p.plantId);
  assert.equal(j!.status, "failed");
  assert.match(j!.error, /^expired:/);
  assert.equal(j!.attempts, 1);
  // a late "ok" is not needed, and a late failure does not rewrite an expired test
  assert.equal((await call("result", later, { method: "POST", body: { id, ok: false, error: "late" } })).body.already, true);
  // a failure reported in time ends the test at once (no second attempt) with the reason
  await raw(`delete from meal_relay_workers where worker_id = 'bot-box'`);
  await raw(`delete from meal_wa_jobs where plant_id = $1`, [p.plantId]);
  await raw(`insert into meal_relay_workers (worker_id, role, wa_state, ok_at, seen_at) values ('bot-box', 'primary', 'connected', now(), now())`);
  const t2 = new Date(now.getTime() + 2 * 60_000);
  must(await send("bot-box", "0501234567"));
  const got = await call("jobs", t2, { query: "?max=5&worker=bot-box&wa=connected" });
  await call("result", t2, { method: "POST", body: { id: got.body.jobs[0].id, ok: false, error: "not in contacts" } });
  const [k] = await testJobs(p.plantId);
  assert.equal(k!.status, "failed");
  assert.equal(k!.error, "not in contacts");
  assert.deepEqual((await call("jobs", plus(t2, 300), { query: "?max=5&worker=bot-box&wa=connected" })).body.jobs, []);
  assert.equal(sink.length, 0, "no mail / notice to the owner for a failed test");
  assert.equal((await raw(`select 1 from meal_wa_jobs where idem like 'owner:%'`)).length, 0);
});

test("expiry: a pending test nobody took becomes 'expired' after 10 minutes, shown on the row; success shows 'sent'", async () => {
  const p = await plant("מפעל פג");
  await raw(`insert into meal_relay_workers (worker_id, role, wa_state, ok_at, seen_at) values ('bot-box', 'primary', 'connected', now(), now())`);
  asUser(p.uid);
  must(await send("bot-box", "0501234567"));
  assert.equal((await view()).tests[0]!.status, "pending");
  await raw(`update meal_wa_jobs set created_at = now() - interval '11 minutes' where plant_id = $1`, [p.plantId]);
  const v = await view();
  assert.equal(v.tests[0]!.status, "expired");
  assert.equal(v.tests[0]!.error, "");
  // a new one, taken and confirmed
  await raw(`update meal_relay_workers set seen_at = now()`);
  await raw(`delete from meal_wa_jobs where plant_id = $1`, [p.plantId]);
  must(await send("bot-box", "0501234567"));
  const now = new Date();
  const got = await call("jobs", now, { query: "?max=5&worker=bot-box&wa=connected" });
  assert.equal((await view()).tests[0]!.status, "sending");
  await call("result", now, { method: "POST", body: { id: got.body.jobs[0].id, ok: true, waMessageId: "ABC" } });
  assert.equal((await view()).tests[0]!.status, "sent");
});

test("permission and limits: owner only; bad number, unknown or disconnected worker refused; one per worker per minute; tenant isolation on the row", async () => {
  const p = await plant("מפעל הרשאה");
  await raw(`insert into meal_relay_workers (worker_id, role, wa_state, ok_at, seen_at) values ('bot-box', 'primary', 'connected', now(), now()), ('gold-server', 'standby', 'waiting_qr', null, now())`);
  const admin = `rs-admin-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'אדמין', $2, true)`, [admin, `${admin}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, phone) values ($1, $2, 'אדמין', 'manager', 'admin', '0501111111')`, [admin, p.plantId]);
  asUser(admin);
  assert.equal((await send("bot-box", "0501234567")).ok, false, "an admin who is not the owner cannot");
  assert.equal((await view()).testPhone, "", "the phone default is only for the owner");
  assert.equal((await testJobs(p.plantId)).length, 0);
  asUser(p.uid);
  assert.equal((await view()).testPhone, "", "no stored phone = empty");
  assert.equal((await send("bot-box", "03-1234567")).ok, false, "not a mobile");
  assert.equal((await send("nobody", "0501234567")).ok, false, "unknown worker");
  assert.equal((await send("gold-server", "0501234567")).ok, false, "a worker whose WhatsApp is not connected");
  assert.equal((await testJobs(p.plantId)).length, 0);
  must(await send("bot-box", "0501234567"));
  assert.equal((await send("bot-box", "0501234567")).ok, false, "a second one within the minute");
  assert.equal((await testJobs(p.plantId)).length, 1);
  // another plant does not see this plant's test result on its screen
  const other = await plantNoReset("מפעל אחר");
  asUser(other.uid);
  assert.deepEqual((await view()).tests, []);
});
