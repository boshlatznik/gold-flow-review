// תקלה 29–30.11.2026: ה־worker של הוואטסאפ של הארוחות נפל ב־29.11 09:56 UTC ואף אחד לא ידע יום שלם.
// השומר בשרת (מייל אחד לכל נפילה, "חזר" אחד, /api/health), ומה שקורה לתור כשה־worker חוזר: כל משימה פעם אחת,
// שום דבר מיום קודם לא יוצא, ושום שליחה לא יוצאת באיחור. שעון מדומה, מצב בדיקה, מייל לתוך sink — שום דבר לא יוצא באמת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { jobAges } from "@/lib/mes/health.server";
import { handleMealsRelay } from "@/modules/meals/server/relay.server";
import { tick } from "@/modules/meals/server/automation.server";
import { alertEmails, relayDecision, relayState, relayTexts, SUPERSEDED } from "@/modules/meals/rules/relay-watch";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TOKEN = "w".repeat(40);
process.env.MEALS_AUTOMATION_ENABLED = "true";
delete process.env.MEALS_AUTOMATION_DRY_RUN;
process.env.MEALS_WA_RELAY_TOKEN = TOKEN;

const RESTAURANT = "120363900000000002@g.us";
const TEAM = "972580000001-1500000001@g.us";
/** שעון ישראל = UTC+2. 29.11.2026 ראשון, 30.11.2026 שני */
const at = (hm: string, day = "2026-11-30") => new Date(`${day}T${hm}:00+02:00`);

type Mail = { to: string[]; subject: string; text: string };
const sink: Mail[] = [];
(globalThis as { __nativMailSink__?: unknown[] }).__nativMailSink__ = sink;

async function plant(name: string, opts: { ownerChat?: string; ownerEmail?: string } = {}) {
  const uid = `rw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [p.plantId]);
  await raw(`insert into meal_settings (plant_id, cutoff_minute) values ($1, 660) on conflict (plant_id) do update set cutoff_minute = 660`, [p.plantId]);
  const { sealSecret } = await import("@/lib/mes/mail/secret.server");
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
  // רק המפעל הזה פעיל: הבדיקות לא נוגעות זו בזו
  await raw(`update meal_auto_settings set enabled = false`);
  // התור משותף לכל המפעלים: מה שנשאר מבדיקה קודמת לא נכנס לחלוקה של זו
  await raw(`update meal_wa_jobs set status = 'done' where status in ('pending', 'taken')`);
  await raw(`insert into meal_auto_settings (plant_id, enabled, owner_chat, owner_email) values ($1, true, $2, $3)`, [p.plantId, opts.ownerChat ?? "owner@c.us", opts.ownerEmail ?? ""]);
  return { uid, plantId: p.plantId as string };
}

const seen = (plantId: string, when: Date | null) => raw(`update meal_auto_settings set relay_seen_at = $2::timestamptz where plant_id = $1`, [plantId, when?.toISOString() ?? null]);

const relay = async (action: string, now: Date, init: { method?: string; body?: unknown; query?: string } = {}) =>
  (await (
    await handleMealsRelay(
      new Request(`http://x/api/meals-relay/${action}${init.query ?? ""}`, {
        method: init.method ?? "GET",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
      action,
      now,
    )
  ).json()) as any;

async function job(plantId: string, o: { kind?: string; chat?: string; body?: string; idem: string; created: Date; status?: string; taken?: Date; attempts?: number }) {
  const id = crypto.randomUUID();
  await raw(
    `insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, status, attempts, created_at, taken_at) values ($1, $2, $3, $4, $5, $6, true, $7, $8, $9::timestamptz, $10::timestamptz)`,
    [id, plantId, o.kind ?? "send_text", o.chat ?? TEAM, o.body ?? "x", o.idem, o.status ?? "pending", o.attempts ?? 0, o.created.toISOString(), o.taken?.toISOString() ?? null],
  );
  return id;
}
const row = async (id: string) => (await raw(`select status, error, attempts from meal_wa_jobs where id = $1`, [id]))[0] as { status: string; error: string; attempts: number };

function captureLog() {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  return { lines, restore: () => (console.log = log) };
}

test("rules: stale after 10 minutes, never seen = down; once per outage; the alert addresses come only from MEALS_ALERT_EMAIL", () => {
  const now = at("10:00");
  assert.equal(relayState(at("09:51").toISOString(), now).stale, false);
  assert.equal(relayState(at("09:50").toISOString(), now).stale, true);
  assert.deepEqual(relayState(null, now), { stale: true, minutes: null, key: "never" });
  const down = relayState(at("09:00").toISOString(), now);
  assert.equal(relayDecision(down, null), "down");
  assert.equal(relayDecision(down, down.key), null, "the same outage: no second alert");
  assert.equal(relayDecision(relayState(at("09:59").toISOString(), now), down.key), "up");
  assert.equal(relayDecision(relayState(at("09:59").toISOString(), now), null), null);
  assert.deepEqual(alertEmails(" Ops@T.test, bad, x@y.test;ops@t.test "), ["ops@t.test", "x@y.test"]);
  assert.deepEqual(alertEmails(""), []);
  assert.deepEqual(alertEmails(undefined), alertEmails(process.env.MEALS_ALERT_EMAIL));
  assert.ok(relayTexts.down(down, "מפעל").startsWith("🤖"));
});

test("a dead worker is noticed within one tick: one mail per outage, one 'back up' mail, and a new outage alerts again", async () => {
  process.env.MEALS_ALERT_EMAIL = "ops@t.test";
  sink.length = 0;
  try {
    const p = await plant("מפעל שומר");
    await seen(p.plantId, at("09:40"));
    const [l1] = await tick(at("10:00"));
    assert.ok(l1!.did.includes("relay_down"), JSON.stringify(l1));
    assert.equal(sink.length, 1);
    assert.deepEqual(sink[0]!.to, ["ops@t.test"]);
    assert.equal(sink[0]!.subject, relayTexts.downSubject);
    assert.match(sink[0]!.text, /20 דקות/);
    await tick(at("10:05"));
    await tick(at("10:30"));
    assert.equal(sink.length, 1, "once per outage, not on every tick");

    // ה־worker חוזר: פנייה אחת, והטיק הבא שולח "חזר" אחד — במייל ולבעלים בוואטסאפ
    await relay("jobs", at("10:31"));
    const [l2] = await tick(at("10:35"));
    assert.ok(l2!.did.includes("relay_up"));
    assert.equal(sink.length, 2);
    assert.equal(sink[1]!.subject, relayTexts.upSubject);
    const upJobs = await raw(`select chat, body from meal_wa_jobs where plant_id = $1 and idem like 'owner:relay-up:%'`, [p.plantId]);
    assert.equal(upJobs.length, 1);
    assert.equal((upJobs[0] as { chat: string }).chat, "owner@c.us");
    await relay("jobs", at("10:36"));
    await tick(at("10:40"));
    assert.equal(sink.length, 2, "one 'back up', not on every tick");

    // נפילה חדשה: התראה חדשה
    await tick(at("11:00"));
    assert.equal(sink.length, 3);
    assert.equal(sink[2]!.subject, relayTexts.downSubject);
  } finally {
    delete process.env.MEALS_ALERT_EMAIL;
  }
});

test("no MEALS_ALERT_EMAIL: nothing is mailed, a log line says so, once", async () => {
  delete process.env.MEALS_ALERT_EMAIL;
  sink.length = 0;
  const p = await plant("מפעל בלי נמען");
  await seen(p.plantId, at("09:00"));
  const log = captureLog();
  try {
    await tick(at("10:00"));
    await tick(at("10:05"));
  } finally {
    log.restore();
  }
  assert.equal(sink.length, 0);
  assert.equal(log.lines.filter((l) => /MEALS_ALERT_EMAIL is not set/.test(l)).length, 1, log.lines.join("\n"));
  assert.equal((await raw(`select count(*)::int as n from meal_auto_actions where plant_id = $1 and ref = 'relay'`, [p.plantId]))[0]!.n, 1);
});

test("the 07:30 watchdog no longer disappears: with WhatsApp down and no owner e-mail it goes to MEALS_ALERT_EMAIL", async () => {
  process.env.MEALS_ALERT_EMAIL = "ops@t.test";
  process.env.MEALS_AUTOMATION_DRY_RUN = "false";
  sink.length = 0;
  try {
    const p = await plant("מפעל כלב שמירה");
    await raw(`update meal_auto_settings set dry_run = false where plant_id = $1`, [p.plantId]);
    await seen(p.plantId, at("09:56", "2026-11-29"));
    await tick(at("09:35"));
    const watchdog = sink.find((m) => m.subject === "בוט הארוחות");
    assert.ok(watchdog, sink.map((m) => m.subject).join(" | "));
    assert.deepEqual(watchdog!.to, ["ops@t.test"]);
    assert.match(watchdog!.text, /עוד לא הגיעה תמונת תפריט/);
    assert.equal((await raw(`select count(*)::int as n from meal_wa_jobs where plant_id = $1 and idem like 'owner:watchdog:%'`, [p.plantId]))[0]!.n, 0, "not into a dead WhatsApp");
  } finally {
    delete process.env.MEALS_ALERT_EMAIL;
    delete process.env.MEALS_AUTOMATION_DRY_RUN;
  }
});

test("/api/health reports the worker's age while the automation is on, and nothing when it is off", async () => {
  const p = await plant("מפעל בריאות");
  await raw(`update meal_auto_settings set relay_seen_at = now() - interval '25 minutes' where plant_id = $1`, [p.plantId]);
  const age = (await jobAges()).mealsRelay;
  assert.ok(age !== null && age >= 24 && age <= 26, String(age));
  process.env.MEALS_AUTOMATION_ENABLED = "false";
  try {
    assert.equal((await jobAges()).mealsRelay, null);
  } finally {
    process.env.MEALS_AUTOMATION_ENABLED = "true";
  }
});

test("a job is handed out once: a second worker call skips it; after the 10-minute lease it comes back with verify; a second result is a no-op", async () => {
  const p = await plant("מפעל חכירה");
  const a = await job(p.plantId, { idem: "lease-a:2026-11-30", created: at("10:00") });
  const b = await job(p.plantId, { idem: "lease-b:2026-11-30", created: new Date(at("10:00").getTime() + 30_000) });
  const first = await relay("jobs", at("10:01"), { query: "?max=1" });
  const second = await relay("jobs", at("10:02"));
  const ids1 = first.jobs.map((j: { id: string }) => j.id);
  const ids2 = second.jobs.map((j: { id: string }) => j.id);
  assert.equal(ids1.length, 1);
  assert.ok(!ids2.includes(ids1[0]), "a taken job is not handed to a second call");
  assert.deepEqual([...ids1, ...ids2].sort(), [a, b].sort());
  // ה־worker נפל באמצע: אחרי 10 דקות המשימה חוזרת, עם verify — הוא בודק בצ׳אט לפני ששולח שוב
  const again = await relay("jobs", at("10:13"));
  assert.deepEqual(again.jobs.map((j: { id: string; verify: boolean }) => [j.id, j.verify]).sort(), [[a, true], [b, true]].sort());
  assert.equal((await relay("result", at("10:14"), { method: "POST", body: { id: a, ok: true, waMessageId: "m1" } })).ok, true);
  assert.deepEqual(await relay("result", at("10:15"), { method: "POST", body: { id: a, ok: true, waMessageId: "m2" } }), { ok: true, already: true });
  assert.equal((await row(a)).status, "done");
  // משימה שנלקחה ולא חזרה, והתיישנה בינתיים (שעה) — לא נשלחת שוב באיחור
  const late = await relay("jobs", at("11:20"));
  assert.ok(!late.jobs.some((j: { id: string }) => j.id === b));
  assert.equal((await row(b)).status, "failed");
  assert.match((await row(b)).error, /^expired: send older than/);
});

test("the restart after 29.11: the backlog of a finished day is closed, not sent — no second order, fax or message for 29.11; only the newest read of today goes out", async () => {
  const p = await plant("מפעל חזרה");
  const y = "2026-11-29";
  // 29.11 הושלם: ההזמנה יצאה והפקס נשלח
  await raw(`insert into meal_auto_actions (plant_id, ref, action, at) values ($1, $2, 'order', $3::timestamptz), ($1, $2, 'fax', $3::timestamptz)`, [p.plantId, y, at("11:00", y).toISOString()]);
  await raw(`insert into meal_auto_days (plant_id, day, cutoff_minute, order_sent_at) values ($1, $2::date, 660, $3::timestamptz)`, [p.plantId, y, at("11:01", y).toISOString()]);
  await raw(`insert into meal_bot_sent (plant_id, kind, ref) values ($1, 'order', $2)`, [p.plantId, y]).catch(() => undefined);
  // התור שחיכה ל־worker: 22 קריאות מ־29.11, הודעה שלא יצאה, והזמנה שנלקחה ולא חזרה
  const old: string[] = [];
  for (let i = 0; i < 22; i++) {
    const hm = `${String(12 + Math.floor(i / 6)).padStart(2, "0")}:${String((i % 6) * 10).padStart(2, "0")}`;
    old.push(await job(p.plantId, { kind: "read", chat: i % 2 ? TEAM : RESTAURANT, idem: `read:${i % 2 ? TEAM : RESTAURANT}:${y}:${i}`, created: at(hm, y) }));
  }
  old.push(await job(p.plantId, { idem: `orderupd:${y}:1`, chat: RESTAURANT, created: at("13:00", y) }));
  old.push(await job(p.plantId, { kind: "send_file", idem: `order:${y}`, chat: RESTAURANT, created: at("11:00", y), status: "taken", taken: at("11:00", y), attempts: 1 }));
  // היום: קריאות שהצטברו מ־09:30; ואחת בת יותר מ־6 שעות לצ׳אט אחר
  const r1 = await job(p.plantId, { kind: "read", chat: RESTAURANT, idem: "read:r:1", created: at("09:30") });
  const r2 = await job(p.plantId, { kind: "read", chat: RESTAURANT, idem: "read:r:2", created: at("09:40") });
  const r3 = await job(p.plantId, { kind: "read", chat: RESTAURANT, idem: "read:r:3", created: at("13:20") });
  const r6 = await job(p.plantId, { kind: "read", chat: "other@g.us", idem: "read:o:1", created: at("07:00") });

  const got = await relay("jobs", at("13:30"), { query: "?max=10" });
  assert.deepEqual(got.jobs.map((j: { id: string }) => j.id), [r3], "only the newest read of today");
  for (const id of old) {
    const r = await row(id);
    assert.equal(r.status, "failed");
    assert.match(r.error, /^expired: from an earlier day/);
  }
  assert.equal((await row(r1)).error, SUPERSEDED);
  assert.equal((await row(r2)).error, SUPERSEDED);
  assert.match((await row(r6)).error, /^expired: read older than 6 hours/);
  // הקריאה של היום נקראת כקריאה בלבד: לא יוצרת שליחה ליום קודם
  await relay("result", at("13:31"), { method: "POST", body: { id: r3, ok: true, messages: [{ id: "x1", fromMe: false, kind: "text", body: "בוקר טוב", at: at("10:00", y).toISOString() }] } });
  await tick(at("13:35"));
  await relay("jobs", at("13:36"));
  const sends29 = await raw(`select idem from meal_wa_jobs where plant_id = $1 and kind <> 'read' and idem like $2 and status <> 'failed'`, [p.plantId, `%${y}%`]);
  assert.deepEqual(sends29, [], "nothing new goes out for 29.11");
  assert.equal((await raw(`select count(*)::int as n from meal_wa_jobs where plant_id = $1 and idem = $2`, [p.plantId, `order:${y}`]))[0]!.n, 1, "no second order");
  assert.equal((await raw(`select count(*)::int as n from meal_auto_actions where plant_id = $1 and ref = $2 and action in ('order', 'fax')`, [p.plantId, y]))[0]!.n, 2, "no second order or fax claim");
  assert.equal((await raw(`select count(*)::int as n from meal_fax_log where plant_id = $1`, [p.plantId]))[0]!.n, 0, "no fax queued");
});

test("a send of today that waited more than an hour is not sent late; the owner gets one notice in WhatsApp now that the worker is back", async () => {
  const p = await plant("מפעל איחור");
  await seen(p.plantId, at("09:00"));
  const warn = await job(p.plantId, { idem: "warn:2026-11-30", body: "נשארו 5 דקות", created: at("10:55") });
  const fresh = await job(p.plantId, { idem: "fresh:2026-11-30", created: at("12:30") });
  const got = await relay("jobs", at("12:40"), { query: "?max=10" });
  const ids = got.jobs.map((j: { id: string }) => j.id);
  assert.ok(!ids.includes(warn));
  assert.ok(ids.includes(fresh));
  assert.match((await row(warn)).error, /^expired: send older than 60 minutes/);
  const notice = got.jobs.filter((j: { chat: string; text: string }) => j.chat === "owner@c.us" && /לא יצאה בזמן/.test(j.text));
  assert.equal(notice.length, 1, JSON.stringify(got.jobs));
  // פעם אחת: פנייה נוספת לא יוצרת עוד הודעה
  await relay("jobs", at("12:41"));
  assert.equal((await raw(`select count(*)::int as n from meal_wa_jobs where plant_id = $1 and idem like 'owner:expired-job:%'`, [p.plantId]))[0]!.n, 1);
});
