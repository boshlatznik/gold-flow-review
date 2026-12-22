// WhatsApp alerts to managers (the owner 2.12.2026; docs/specs/whatsapp-notify.md), against the database: off by default (no row, the owner's
// switch, the server's switch, the module); only the chosen managers of the plant with a valid mobile get messages; test mode = dry-run
// jobs; dedupe across ticks; escalation; the relay hands out notification jobs by the notify module (not the meals one) and never sends
// the lunch owner notice for them; replies: "1" from the recipient acknowledges, the same text from another number is ignored and never
// answered, "stop" opts out; the screen: only the owner saves, only managers of the plant, the test button.
// A simulated clock; nothing is really sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleMealsRelay } from "@/modules/meals/server/relay.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TOKEN = "n".repeat(40);
process.env.MEALS_WA_RELAY_TOKEN = TOKEN;
process.env.NOTIFY_WA_ENABLED = "true";

/** Israel = UTC+2 in December. 2.12.2026 is a Wednesday */
const at = (hm: string, day = "2026-12-02") => new Date(`${day}T${hm}:00+02:00`);
const plus = (d: Date, min: number) => new Date(d.getTime() + min * 60_000);

const srv = () => import("@/modules/notify/server/notify.server");
const notifyApi = () => import("@/modules/notify/api");

async function plant(name: string) {
  const owner = `nt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "אורי", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name }));
  const plantId = p.plantId as string;
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'notify', true) on conflict do nothing`, [plantId]);
  await raw(`update members set phone = '050-0000101' where user_id = $1`, [owner]);
  const add = async (label: string, roles: string, phone: string) => {
    const id = `nt-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, label, `${id}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, phone) values ($1, $2, $3, 'manager', $4, $5)`, [id, plantId, label, roles, phone]);
    return id;
  };
  const ido = await add("עידו", "production", "050-0000103");
  const noa = await add("נועה", "admin", "050-0000102");
  const maya = await add("מאיה", "prepress", "");
  // an agent of this plant silent for 2 hours: the ops center's "agentOffline"
  await raw(`insert into print_agents (id, plant_id, name, token_hash, computer, last_seen) values ($1, $2, 'agent', $3, $4, $5)`, [crypto.randomUUID(), plantId, crypto.randomUUID(), `PACK-${name}`, at("08:00").toISOString()]);
  return { plantId, owner, ido, noa, maya };
}

const jobs = async (plantId: string) =>
  (await raw(`select id, kind, chat, body, idem, dry_run, status from meal_wa_jobs where plant_id = $1 and split_part(idem, ':', 1) = 'ntf' order by created_at, id`, [plantId])) as {
    id: string; kind: string; chat: string; body: string; idem: string; dry_run: boolean; status: string;
  }[];
const sends = async (plantId: string) => (await jobs(plantId)).filter((j) => j.kind === "send_text");

async function enable(plantId: string, opts: { dryRun?: boolean } = {}) {
  await raw(`insert into notify_settings (plant_id, enabled, dry_run) values ($1, true, $2) on conflict (plant_id) do update set enabled = true, dry_run = excluded.dry_run`, [plantId, opts.dryRun ?? false]);
}
const choose = (plantId: string, userId: string, category: string, level = "primary") =>
  raw(`insert into notify_recipients (plant_id, user_id, category, level) values ($1, $2, $3, $4) on conflict (plant_id, user_id, category) do update set level = excluded.level`, [plantId, userId, category, level]);

const relay = async (action: string, now: Date, init: { method?: string; body?: unknown; query?: string } = {}) => {
  const res = await handleMealsRelay(
    new Request(`http://x/api/meals-relay/${action}${init.query ?? ""}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
    action,
    now,
  );
  return { status: res.status, body: (await res.json()) as any };
};

async function onlyThisPlantPending(plantId: string) {
  // other test files' plants must not hand their jobs to this test's worker
  await raw(`update meal_wa_jobs set status = 'done' where plant_id <> $1 and status in ('pending', 'taken')`, [plantId]);
  await raw(`delete from meal_relay_workers`);
}

test("off by default: no settings row, the owner's switch off, the server switch off, or the module off → nothing is queued", async () => {
  const p = await plant("כבוי");
  await choose(p.plantId, p.ido, "fault");
  const { notifyTick, notifyPlant } = await srv();
  const sql = await getSql();
  assert.equal(await notifyPlant(sql, p.plantId, at("10:00")), "off", "no notify_settings row");
  await raw(`insert into notify_settings (plant_id) values ($1)`, [p.plantId]);
  const row = (await raw(`select enabled, dry_run from notify_settings where plant_id = $1`, [p.plantId]))[0] as { enabled: boolean; dry_run: boolean };
  assert.deepEqual(row, { enabled: false, dry_run: true }, "the table's defaults: off, and test mode");
  assert.equal(await notifyPlant(sql, p.plantId, at("10:00")), "off");
  await enable(p.plantId);
  process.env.NOTIFY_WA_ENABLED = "false";
  assert.deepEqual(await notifyTick(at("10:00")), {}, "the server switch off: the tick does nothing");
  process.env.NOTIFY_WA_ENABLED = "true";
  await raw(`update plant_modules set enabled = false where plant_id = $1 and module_id = 'notify'`, [p.plantId]);
  const out = await notifyTick(at("10:00"));
  assert.equal(out[p.plantId], undefined, "the module off: the plant is skipped");
  assert.deepEqual(await sends(p.plantId), []);
});

test("a fault goes only to the chosen managers with a valid mobile, once (dedupe across ticks), in test mode as dry runs", async () => {
  const p = await plant("תקלה");
  await choose(p.plantId, p.ido, "fault");
  await choose(p.plantId, p.maya, "fault"); // no phone: gets nothing
  await enable(p.plantId, { dryRun: true });
  const { notifyPlant } = await srv();
  const sql = await getSql();
  await notifyPlant(sql, p.plantId, at("10:00"));
  const first = await sends(p.plantId);
  assert.ok(first.length >= 1, "at least the agent fault");
  assert.ok(first.every((j) => j.chat === "972500000103@c.us"), "only עידו's chat — not the owner, not נועה, not מאיה (no phone)");
  assert.ok(first.every((j) => j.dry_run), "test mode: dry runs");
  const agent = first.find((j) => j.body.includes(`PACK-תקלה`))!;
  assert.match(agent.body, /^🔔 GOLD FLOW · תקלה\n/);
  assert.match(agent.body, /סוכן במפעל לא מחובר: PACK-תקלה/);
  assert.match(agent.body, /#[A-HJ-NP-Z2-9]{3}$/, "ends with the request code");
  await notifyPlant(sql, p.plantId, at("10:05"));
  assert.equal((await sends(p.plantId)).length, first.length, "the same open fault is not sent again");
  const log = (await raw(`select status, chat_tail from notify_sends where plant_id = $1 and kind = 'event'`, [p.plantId])) as { status: string; chat_tail: string }[];
  assert.ok(log.every((r) => r.status === "dry_run" && r.chat_tail === "0103"), "the log keeps the last 4 digits only");
});

test("quiet hours hold the message, and it goes out when they end; no answer → escalation after 60 awake minutes", async () => {
  const p = await plant("שקט");
  await choose(p.plantId, p.ido, "fault");
  await choose(p.plantId, p.owner, "fault", "escalation");
  await enable(p.plantId);
  await raw(`update print_agents set last_seen = $2 where plant_id = $1`, [p.plantId, at("19:00").toISOString()]);
  const { notifyPlant } = await srv();
  const sql = await getSql();
  await notifyPlant(sql, p.plantId, at("21:00"));
  assert.deepEqual(await sends(p.plantId), [], "20:00–06:30 is quiet for faults");
  const held = (await raw(`select count(*)::int as n from notify_sends where plant_id = $1 and status = 'held'`, [p.plantId]))[0] as { n: number };
  assert.ok(held.n >= 1, "held, and shown in the log");
  const morning = at("06:35", "2026-12-03");
  await notifyPlant(sql, p.plantId, morning);
  const out = await sends(p.plantId);
  assert.ok(out.length >= 1 && out.every((j) => j.chat === "972500000103@c.us"), "sent to עידו when the quiet ends");
  assert.equal(((await raw(`select count(*)::int as n from notify_sends where plant_id = $1 and status = 'held'`, [p.plantId]))[0] as { n: number }).n, 0, "the held rows became the sends");
  await notifyPlant(sql, p.plantId, plus(morning, 30));
  assert.ok((await sends(p.plantId)).every((j) => j.chat === "972500000103@c.us"), "not yet");
  await notifyPlant(sql, p.plantId, plus(morning, 65));
  const esc = (await sends(p.plantId)).filter((j) => j.chat === "972500000101@c.us");
  assert.ok(esc.length >= 1, "the owner gets it after 60 minutes with no answer");
  assert.match(esc[0]!.body, /הועבר אליך: עידו לא ענה/);
});

test("the relay hands notification jobs by the notify module, not the meals one; a failure retries once and never sends the lunch owner notice", async () => {
  const p = await plant("ממסר");
  await choose(p.plantId, p.ido, "fault");
  await enable(p.plantId);
  const { notifyPlant } = await srv();
  await notifyPlant(await getSql(), p.plantId, at("10:00"));
  await onlyThisPlantPending(p.plantId);
  // the meals module is off in this plant: the notification still goes
  const got = await relay("jobs", at("10:01"), { query: "?max=10&worker=bot-box&wa=connected" });
  const mine = (got.body.jobs as { id: string; kind: string; chat: string }[]).filter((j) => j.kind === "send_text");
  assert.ok(mine.length >= 1 && mine.every((j) => j.chat === "972500000103@c.us"));
  const id = mine[0]!.id;
  await relay("result", at("10:02"), { method: "POST", body: { id, ok: false, error: "boom" } });
  assert.equal(((await raw(`select status from meal_wa_jobs where id = $1`, [id]))[0] as { status: string }).status, "pending", "one retry");
  await relay("jobs", at("10:03"), { query: "?max=10&worker=bot-box&wa=connected" });
  await relay("result", at("10:04"), { method: "POST", body: { id, ok: false, error: "boom" } });
  assert.equal(((await raw(`select status from meal_wa_jobs where id = $1`, [id]))[0] as { status: string }).status, "failed");
  const owner = await raw(`select 1 from meal_wa_jobs where plant_id = $1 and split_part(idem, ':', 1) = 'owner'`, [p.plantId]);
  assert.equal(owner.length, 0, "no lunch-bot owner notice for a notification");
  // the module off: nothing more is handed out
  await raw(`update meal_wa_jobs set status = 'pending' where plant_id = $1 and split_part(idem, ':', 1) = 'ntf'`, [p.plantId]);
  await raw(`update plant_modules set enabled = false where plant_id = $1 and module_id = 'notify'`, [p.plantId]);
  const none = await relay("jobs", at("10:05"), { query: "?max=10&worker=bot-box&wa=connected" });
  assert.deepEqual(none.body.jobs, []);
});

test("replies: '1' from the recipient acknowledges; the same from another number is ignored and not answered; 'stop' opts out", async () => {
  const p = await plant("תשובה");
  await choose(p.plantId, p.ido, "fault");
  await enable(p.plantId);
  const { notifyPlant } = await srv();
  const sql = await getSql();
  await notifyPlant(sql, p.plantId, at("10:00"));
  await notifyPlant(sql, p.plantId, at("10:01")); // queues the read of עידו's chat
  await onlyThisPlantPending(p.plantId);
  const handed = await relay("jobs", at("10:02"), { query: "?max=10&worker=bot-box&wa=connected" });
  const read = (handed.body.jobs as { id: string; kind: string; chat: string }[]).find((j) => j.kind === "read");
  assert.ok(read, "a read of the recipient's chat");
  assert.equal(read!.chat, "972500000103@c.us");
  const before = (await sends(p.plantId)).length;
  const events = (await raw(`select id, code from notify_events where plant_id = $1 and state = 'open' order by opened_at`, [p.plantId])) as { id: string; code: string }[];
  const code = events[0]!.code;
  const r = await relay("result", at("10:03"), {
    method: "POST",
    body: {
      id: read!.id,
      ok: true,
      messages: [
        { id: "m-stranger", fromMe: false, sender: "972509999999@c.us", kind: "text", body: `1 ${code}`, at: at("10:02").toISOString() },
        { id: "m-ours", fromMe: true, sender: "", kind: "text", body: "1", at: at("10:02").toISOString() },
        { id: "m-ido", fromMe: false, sender: "972500000103@c.us", kind: "text", body: `1 ${code}`, at: at("10:02").toISOString() },
      ],
    },
  });
  assert.deepEqual(r.body.wantMedia, [], "never an image upload from a manager's chat");
  const ev = (await raw(`select answered_by, answer from notify_events where code = $1 and plant_id = $2 and state = 'open'`, [code, p.plantId]))[0] as { answered_by: string; answer: string };
  assert.equal(ev.answered_by, "עידו");
  assert.equal(ev.answer, "ack");
  const replies = (await raw(`select action, result, user_id from notify_replies where plant_id = $1 order by created_at, msg_id`, [p.plantId])) as { action: string; result: string; user_id: string | null }[];
  assert.ok(replies.some((x) => x.action === "ignored" && x.result === "unknown sender" && x.user_id === null), "the stranger is logged as ignored");
  assert.ok(replies.some((x) => x.action === "ack" && x.result === "acknowledged"));
  const after = await sends(p.plantId);
  assert.equal(after.length, before + 1, "one answer — to עידו only, none to the stranger");
  assert.equal(after.at(-1)!.chat, "972500000103@c.us");
  assert.match(after.at(-1)!.body, new RegExp(`נרשם שראית #${code}`));

  // stop
  await raw(`update meal_wa_jobs set status = 'done' where plant_id = $1 and kind = 'read'`, [p.plantId]);
  await raw(`insert into meal_wa_jobs (id, plant_id, kind, chat, idem, dry_run) values ($1, $2, 'read', '972500000103@c.us', $3, false)`, [crypto.randomUUID(), p.plantId, `ntf:read:${crypto.randomUUID()}`]);
  const h2 = await relay("jobs", at("10:10"), { query: "?max=10&worker=bot-box&wa=connected" });
  const read2 = (h2.body.jobs as { id: string; kind: string }[]).find((j) => j.kind === "read")!;
  await relay("result", at("10:11"), { method: "POST", body: { id: read2.id, ok: true, messages: [{ id: "m-stop", fromMe: false, sender: "", kind: "text", body: "הפסק", at: at("10:10").toISOString() }] } });
  const opted = (await raw(`select opted_out_at from notify_members where plant_id = $1 and user_id = $2`, [p.plantId, p.ido]))[0] as { opted_out_at: string | null };
  assert.ok(opted.opted_out_at, "opted out");
  const n = (await sends(p.plantId)).length;
  await raw(`update print_agents set computer = 'OTHER' where plant_id = $1`, [p.plantId]);
  await notifyPlant(sql, p.plantId, at("10:20"));
  assert.equal((await sends(p.plantId)).length, n, `a new fault: nothing to someone who opted out: ${JSON.stringify((await sends(p.plantId)).slice(n))}`);
});

test("the screen: admin sees, only the owner saves; only managers of this plant; the test button is real, one a minute", async () => {
  const p = await plant("מסך");
  const other = await plant("מפעל אחר");
  const n = await notifyApi();
  asUser(p.noa);
  const v = must(await n.getNotify());
  assert.equal(v.canEdit, false);
  assert.equal(v.settings.enabled, false, "off by default");
  assert.ok(v.people.some((x) => x.userId === p.ido && x.phoneOk && x.phoneTail === "0103"));
  assert.ok(v.people.some((x) => x.userId === p.maya && !x.phoneOk));
  const body = { enabled: true, dryRun: true, dailyCap: 100, digestAt: "07:30", categories: [], cells: [{ userId: p.ido, category: "fault", level: "primary", kinds: [] }], langs: [] };
  const refused = await n.saveNotify(body as never);
  assert.equal(refused.ok, false, "the administration manager cannot save");
  asUser(p.owner);
  const saved = must(await n.saveNotify(body as never));
  assert.equal(saved.settings.enabled, true);
  assert.equal(saved.people.find((x) => x.userId === p.ido)!.cells.fault.level, "primary");
  const foreign = await n.saveNotify({ ...body, cells: [{ userId: other.ido, category: "fault", level: "primary", kinds: [] }] } as never);
  assert.equal(foreign.ok, false, "a manager of another plant is refused");
  assert.match((foreign as { error: string }).error, /רק מנהלים של המפעל/);
  must(await n.testNotify({ userId: p.ido } as never));
  const t = (await sends(p.plantId)).at(-1)!;
  assert.equal(t.chat, "972500000103@c.us");
  assert.equal(t.dry_run, false, "a test is real even in test mode");
  assert.match(t.body, /הודעת ניסיון · \d{2}:\d{2}$/);
  const again = await n.testNotify({ userId: p.ido } as never);
  assert.equal(again.ok, false, "one a minute");
  const noPhone = await n.testNotify({ userId: p.maya } as never);
  assert.equal(noPhone.ok, false);
  const log = must(await n.getNotifyLog());
  assert.ok(log.some((r) => r.type === "send" && r.kind === "test" && r.tail === "0103"));
});

test("kinds per cell, saved from the screen: printStuck only → an agentOffline event doesn't reach that person; foreign kinds are dropped", async () => {
  const p = await plant("סוגים");
  const n = await notifyApi();
  asUser(p.owner);
  const body = {
    enabled: true,
    dryRun: true,
    dailyCap: 100,
    digestAt: "07:30",
    categories: [],
    cells: [
      { userId: p.ido, category: "fault", level: "primary", kinds: ["printStuck", "draft"] },
      { userId: p.noa, category: "fault", level: "primary", kinds: [] },
    ],
    langs: [],
  };
  const saved = must(await n.saveNotify(body as never));
  assert.deepEqual(saved.people.find((x) => x.userId === p.ido)!.cells.fault.kinds, ["printStuck"], "an approval kind is dropped from a fault cell");
  assert.deepEqual(saved.people.find((x) => x.userId === p.noa)!.cells.fault.kinds, [], "none chosen = all kinds");
  const { notifyPlant } = await srv();
  const sql = await getSql();
  await notifyPlant(sql, p.plantId, at("10:00")); // the plant's only open problem is the silent agent
  const chats = (await sends(p.plantId)).map((j) => j.chat);
  assert.ok(chats.includes("972500000102@c.us"), "נועה (all kinds) gets the agentOffline fault");
  assert.ok(!chats.includes("972500000103@c.us"), "עידו (printStuck only) does not");
});

test("the daily cap: when it stops a message, ONE mail per plant per Israeli day goes to the owner; none in test mode; the next day mails again", async () => {
  const mails: { to: string[]; subject: string; text: string }[] = [];
  (globalThis as { __nativMailSink__?: unknown[] }).__nativMailSink__ = mails;
  const { sealSecret } = await import("@/lib/mes/mail/secret.server");
  const { notifyPlant } = await srv();
  const sql = await getSql();
  const capped = async (name: string, dryRun: boolean) => {
    const p = await plant(name);
    await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
    await choose(p.plantId, p.ido, "fault");
    await choose(p.plantId, p.noa, "fault");
    await raw(`insert into notify_settings (plant_id, enabled, dry_run, daily_cap) values ($1, true, $2, 1)`, [p.plantId, dryRun]);
    return p;
  };
  const test = await capped("תקרה בניסיון", true);
  await notifyPlant(sql, test.plantId, at("10:00"));
  assert.equal(mails.length, 0, "test mode: nothing real is mailed");

  const p = await capped("תקרה", false);
  await notifyPlant(sql, p.plantId, at("10:00"));
  assert.equal((await sends(p.plantId)).length, 1, "the cap is 1: one message went out");
  assert.equal(mails.length, 1, "the second message was stopped by the cap → one mail");
  assert.deepEqual(mails[0]!.to, [`${p.owner}@t.test`], "to the owner");
  assert.match(mails[0]!.subject, /תקרה היומית/);
  await notifyPlant(sql, p.plantId, at("10:05"));
  await notifyPlant(sql, p.plantId, at("15:00"));
  assert.equal(mails.length, 1, "later ticks the same day: no second mail");
  await notifyPlant(sql, p.plantId, at("10:00", "2026-12-03"));
  assert.equal(mails.length, 2, "a new Israeli day: the cap stops a message again → one more mail");
  const rows = (await raw(`select count(*)::int as n from notify_sends where plant_id = $1 and reason = 'daily cap'`, [p.plantId])) as { n: number }[];
  assert.ok(rows[0]!.n >= 2);
});

test("the daily summary carries the late jobs (count + the worst three), and a board that can't be read leaves the section out", async () => {
  const p = await plant("איחורים");
  await choose(p.plantId, p.noa, "digest");
  await enable(p.plantId, { dryRun: true });
  const { notifyPlant } = await srv();
  const sql = await getSql();
  const late = async () => ({
    count: 4,
    rows: [
      { woNo: "70001", customer: "לקוח א", daysLate: 3 },
      { woNo: "70002", customer: "לקוח ב", daysLate: 11 },
    ],
  });
  await notifyPlant(sql, p.plantId, at("07:35"), late);
  const daily = (await sends(p.plantId)).find((j) => j.body.includes("סיכום"));
  assert.ok(daily, "the summary was queued");
  assert.match(daily.body, /באיחור \(4\)/);
  assert.match(daily.body, /70002 · לקוח ב · 11 ימים\n• 70001 · לקוח א · 3 ימים/, "worst first");

  const q = await plant("איחורים 2");
  await choose(q.plantId, q.noa, "digest");
  await enable(q.plantId, { dryRun: true });
  await notifyPlant(sql, q.plantId, at("07:35"), async () => {
    throw new Error("board down");
  });
  const d2 = (await sends(q.plantId)).find((j) => j.body.includes("סיכום"));
  assert.ok(d2, "the summary still goes out");
  assert.doesNotMatch(d2.body, /באיחור/);
});

test("a manager's own opt-out: writes only the signed-in member's row, keeps the first time, stops their messages, only the owner turns it back on; a non-manager is refused", async () => {
  const p = await plant("יציאה");
  await choose(p.plantId, p.noa, "fault");
  await choose(p.plantId, p.ido, "fault");
  await enable(p.plantId, { dryRun: true });
  const n = await notifyApi();
  asUser(p.noa);
  const before = must(await n.getMyNotify());
  assert.deepEqual(before, { recipient: true, optedOutAt: null });
  const first = must(await n.optOutMyNotify());
  assert.ok(first.optedOutAt, "opted out");
  const again = must(await n.optOutMyNotify());
  assert.equal(again.optedOutAt, first.optedOutAt, "the first time is kept");
  const rows = (await raw(`select user_id from notify_members where plant_id = $1 and opted_out_at is not null`, [p.plantId])) as { user_id: string }[];
  assert.deepEqual(rows.map((r) => r.user_id), [p.noa], "only the signed-in member's own row");
  asUser(p.ido);
  assert.equal(must(await n.getMyNotify()).optedOutAt, null, "another manager is not affected");
  const { notifyPlant } = await srv();
  const sql = await getSql();
  await notifyPlant(sql, p.plantId, at("10:00"));
  const chats = (await sends(p.plantId)).map((j) => j.chat);
  assert.ok(chats.includes("972500000103@c.us"), "עידו still gets the fault");
  assert.ok(!chats.includes("972500000102@c.us"), "נועה, who opted out, does not");
  asUser(p.maya);
  assert.equal(must(await n.getMyNotify()).recipient, false, "a manager nobody chose is not a recipient");
  asUser(p.owner);
  must(await n.resumeNotify({ userId: p.noa } as never));
  asUser(p.noa);
  assert.equal(must(await n.getMyNotify()).optedOutAt, null, "the owner's re-enable stays as it was");
  // a worker (not a manager) has no such switch
  const worker = `nt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'עובד', $2, true)`, [worker, `${worker}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, phone) values ($1, $2, 'עובד', 'operator', '', '050-0000199')`, [worker, p.plantId]);
  asUser(worker);
  assert.equal((await n.optOutMyNotify()).ok, false);
  assert.equal((await n.getMyNotify()).ok, false);
});

test("a job waiting for release and a delivery note over its order reach an approval recipient, with their own texts", async () => {
  const p = await plant("שחרור");
  await choose(p.plantId, p.ido, "approval");
  await enable(p.plantId, { dryRun: true });
  await raw(`delete from print_agents where plant_id = $1`, [p.plantId]);
  await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by) values ('nr-o', $1, '88001', '88001', 'לקוח ה', 'X1', 'פריט', 1000, 1000, 1000, '2026-12-20', 't')`, [p.plantId]);
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, created_at) values ('nr-w', $1, '88001', 'nr-o', 100, 100, 'draft', 't', $2)`, [p.plantId, plus(at("10:00"), -3000).toISOString()]);
  await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ('nr-s', 'nr-w', 1, 'print', 'pending')`);
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, created_at) values ('nr-d', $1, 'M88', 'לקוח ה', 'draft', $2)`, [p.plantId, plus(at("10:00"), -300).toISOString()]);
  await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty) values ('nr-l', 'nr-d', 'nr-o', 'X1', 'פריט', 1300)`);
  const { notifyPlant } = await srv();
  const sql = await getSql();
  await notifyPlant(sql, p.plantId, at("10:00"));
  const bodies = (await sends(p.plantId)).map((j) => j.body).join("\n---\n");
  assert.match(bodies, /פקע מחכה לשחרור: 88001 · לקוח ה/);
  assert.match(bodies, /הפרש בתעודת משלוח מול ההזמנה: M88 · לקוח ה/);
  assert.match(bodies, /\/release\?wo=88001/, "the link opens the release screen on that job");
});
