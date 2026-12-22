// Meals after closing (the owner 9.12.2026: "אתה תוסיף ואתה תאשר בקבוצה"). On 8.12 at 11:03 an addition was written in the group after closing, the restaurant
// answered "11 היום" at 12:37 and the system had 10. The automation keeps reading until the end of the Israel day, writes an addition from an owner / admin
// as an ordinary late meal and confirms it in the group, asks instead of writing when it is not safe, and posts the daily check against the restaurant's
// count. Fake names, groups and phones; nothing is really sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as meals from "@/modules/meals/api";
import { inWindow, react, runPlant, tick } from "@/modules/meals/server/automation.server";
import { dailyCheck, logNoCount } from "@/modules/meals/server/post-close.server";
import { orderView, monthReportOf } from "@/modules/meals/server/views.server";
import { duties, type DayState } from "@/modules/meals/rules/automation";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "expected failure, got ok");
  assert.match((r as { error: string }).error, re);
}

process.env.MEALS_AUTOMATION_ENABLED = "true";
process.env.MEALS_AUTOMATION_DRY_RUN = "false";

const DAY = "2026-12-08"; // Tuesday, a meal day; Israel = UTC+2
const RESTAURANT = "120363900000000004@g.us";
const TEAM = "120363900000000005@g.us";
const OWNER_PHONE = "972500000001";
const at = (hm: string, day = DAY) => new Date(`${day}T${hm}:00+02:00`);

async function plant(name: string, orders = 10, dry = false) {
  const uid = `mpc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const plantId = p.plantId as string;
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [plantId]);
  await raw(`insert into meal_settings (plant_id, cutoff_minute) values ($1, 660) on conflict (plant_id) do update set cutoff_minute = 660`, [plantId]);
  await raw(`update meal_auto_settings set enabled = false`);
  await raw(`insert into meal_auto_settings (plant_id, enabled, dry_run, restaurant_chat, team_chat) values ($1, true, $4, $2, $3)`, [plantId, RESTAURANT, TEAM, dry]);
  await raw(`update members set phone = $2, roles = 'owner' where user_id = $1`, [uid, OWNER_PHONE]);
  const person = async (display: string) => {
    const id = `mpcp-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, display, `${id}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'operator', '')`, [id, plantId, display]);
    return id;
  };
  for (let i = 0; i < orders; i++) await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, $2, $3::date, $4, '[]'::jsonb)`, [plantId, `on-${i}-${crypto.randomUUID().slice(0, 6)}`, DAY, `עובד ${i}`]);
  return { owner: uid, plantId, person };
}

let seq = 0;
async function say(plantId: string, chat: string, sender: string, body: string, when: Date, over: { fromMe?: boolean; id?: string } = {}) {
  const id = over.id ?? `m-${++seq}-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into meal_wa_messages (plant_id, chat, msg_id, from_me, sender, sender_name, kind, body, at) values ($1, $2, $3, $4, $5, 'בדוי', 'text', $6, $7::timestamptz) on conflict (plant_id, chat, msg_id) do update set body = excluded.body`, [plantId, chat, id, over.fromMe === true, sender, body, when.toISOString()]);
  return id;
}
const rowsOf = (plantId: string) => raw(`select id, name, employee_user_id, note, status, line_id, ask_reason from meal_late_suggestions where plant_id = $1 order by created_at`, [plantId]) as Promise<{ id: string; name: string; employee_user_id: string; note: string; status: string; line_id: string; ask_reason: string }[]>;
const jobs = (plantId: string) => raw(`select chat, kind, body, idem, dry_run from meal_wa_jobs where plant_id = $1 and kind <> 'read' order by created_at, idem`, [plantId]) as Promise<{ chat: string; kind: string; body: string; idem: string; dry_run: boolean }[]>;
const total = async (plantId: string) => (await orderView(await getSql(), plantId, "מפעל", DAY, "2026-12-30")).total;
const LABEL = "🤖 הודעה אוטומטית מבוט הארוחות\n";
const TOM = "תוסיף גם לשרית שלא הספיקה להזמין. בגט שניצל, מעט חומוס, כרוב לבן. חציל מטוגן בצד, צ'יפס בצד";

test("8.12: the owner's addition is written as a late meal and confirmed in the group; the restaurant's 11 matches; a re-read adds nothing; undo", async () => {
  const p = await plant("מפעל ארוחות א");
  const sarit = await p.person("שרית");
  const sql = await getSql();
  const out = ((await raw(`select count(*)::int as n from print_jobs where plant_id = $1`, [p.plantId]))[0] as { n: number }).n;
  await say(p.plantId, RESTAURANT, OWNER_PHONE, TOM, at("11:03"), { id: "tom-1" });
  await say(p.plantId, RESTAURANT, OWNER_PHONE, "בוט, לטיפולך ברישום", at("11:03"));
  await say(p.plantId, RESTAURANT, "972500000999", "11 היום", at("12:37"));
  const did = await react(sql, p.plantId, at("12:40"));
  assert.ok(did.includes("late-added") && did.includes("restaurant-count") && did.includes("check-match"), did.join());

  // written through the late path: an ordinary late meal on her own card, in the log, counted in the day and the month
  const sg = await rowsOf(p.plantId);
  assert.equal(sg.length, 1);
  assert.equal(sg[0]!.status, "applied");
  assert.equal(sg[0]!.employee_user_id, sarit);
  assert.equal(await total(p.plantId), 11);
  const late = (await raw(`select user_id, late_for, note, approved_by from meal_orders where plant_id = $1 and late`, [p.plantId])) as { user_id: string; late_for: string; note: string; approved_by: string }[];
  assert.equal(late.length, 1);
  assert.equal(late[0]!.late_for, sarit);
  assert.match(late[0]!.note, /^בגט שניצל, מעט חומוס, כרוב לבן/);
  assert.equal(sg[0]!.line_id, late[0]!.user_id);
  assert.equal(((await raw(`select count(*)::int as n from meal_late_log where plant_id = $1 and action = 'add'`, [p.plantId]))[0] as { n: number }).n, 1);
  assert.equal((await monthReportOf(sql, p.plantId, "מפעל", "2026-12")).daily.find((d) => d.day === DAY)?.meals, 11, "the monthly report counts it");

  // the confirmation and the check, in the meals group, in the bot's label, never the restaurant
  let j = await jobs(p.plantId);
  assert.equal(j.length, 2);
  assert.ok(j.every((x) => x.chat === TEAM && x.chat !== RESTAURANT && x.body.startsWith(LABEL)));
  assert.match(j.find((x) => x.idem.startsWith("late-ok:"))!.body, /✅ נרשם אחרי סגירה: שרית — בגט שניצל, מעט חומוס, כרוב לבן.*צ'יפס בצד\. סה״כ היום: 11$/);
  assert.match(j.find((x) => x.idem.startsWith("check:"))!.body, /✅ תואם: 11$/);

  // nothing to the restaurant: what it is sent is unchanged, no print or fax
  assert.equal((await orderView(sql, p.plantId, "מפעל", DAY, "2026-12-30")).sendTotal, 10);
  assert.equal(((await raw(`select count(*)::int as n from print_jobs where plant_id = $1`, [p.plantId]))[0] as { n: number }).n, out);

  // a re-read of the same message (the worker reads the chat again): nothing is added twice
  await say(p.plantId, RESTAURANT, OWNER_PHONE, TOM, at("11:03"), { id: "tom-1" });
  await react(sql, p.plantId, at("12:55"));
  await react(sql, p.plantId, at("13:10"));
  assert.equal(await total(p.plantId), 11);
  assert.equal((await rowsOf(p.plantId)).length, 1);
  assert.equal((await jobs(p.plantId)).length, 2);

  // the screen: the undo is there; after it the total is 10, the row shows undone, the red line is on, one new check, never a second add
  asUser(p.owner);
  let v = must(await meals.mealsLate(DAY));
  assert.equal(v.lines.length, 1);
  assert.equal(v.restaurant.state, "match");
  v = must(await meals.undoLateMeal(v.lines[0]!.id));
  assert.equal((await rowsOf(p.plantId))[0]!.status, "undone");
  assert.deepEqual(v.restaurant, { count: 11, system: 10, state: "mismatch" });
  await react(sql, p.plantId, at("14:00"));
  assert.equal(await total(p.plantId), 10, "the re-read does not add her again");
  j = await jobs(p.plantId);
  assert.match(j.find((x) => x.idem.startsWith("check:mismatch"))!.body, /⚠️ המסעדה 11, במערכת 10$/);
  await react(sql, p.plantId, at("14:15"));
  assert.equal((await jobs(p.plantId)).filter((x) => x.idem.startsWith("check:")).length, 2, "one post per outcome per day");
});

test("not safe to write: a stranger with בוט, an ambiguous name, no name, an employee who already has a meal: nothing written, one question", async () => {
  const p = await plant("מפעל ארוחות ב");
  await p.person("דנה לוי");
  await p.person("דנה אברהם");
  const liad = await p.person("ליאור בר");
  const sql = await getSql();
  await say(p.plantId, TEAM, "972500000777", "בוט תוסיף לליאור בר שניצל", at("11:30"), { id: "s-1" });
  await say(p.plantId, TEAM, "972500000777", "תוסיף לליאור בר שניצל", at("11:31"), { id: "s-2" });
  await say(p.plantId, TEAM, OWNER_PHONE, "תוסיף לדנה פסטה", at("11:32"), { id: "a-1" });
  await say(p.plantId, TEAM, OWNER_PHONE, "בוט תוסיף חומוס", at("11:33"), { id: "a-2" });
  await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, $2, $3::date, 'ליאור בר', '[]'::jsonb)`, [p.plantId, liad, DAY]);
  await say(p.plantId, TEAM, OWNER_PHONE, "תוסיף לליאור בר סלט", at("11:34"), { id: "a-3" });
  await react(sql, p.plantId, at("12:00"));
  const sg = await rowsOf(p.plantId);
  assert.equal(sg.length, 4, "the stranger without בוט is chatter: no row");
  assert.ok(sg.every((x) => x.status === "asked"));
  assert.deepEqual(sg.map((x) => x.ask_reason).sort(), ["ambiguous", "no-name", "not-admin", "refused"]);
  assert.equal(await total(p.plantId), 11, "only the meal that already existed (10 + the one inserted above)");
  assert.equal(((await raw(`select count(*)::int as n from meal_orders where plant_id = $1 and late`, [p.plantId]))[0] as { n: number }).n, 0);
  const asks = (await jobs(p.plantId)).filter((x) => x.idem.startsWith("late-ask:"));
  assert.equal(asks.length, 4);
  assert.ok(asks.every((x) => x.chat === TEAM && x.body === `${LABEL}לא הבנתי למי / מה — תכתבו שוב`));
  await react(sql, p.plantId, at("12:15"));
  assert.equal((await jobs(p.plantId)).filter((x) => x.idem.startsWith("late-ask:")).length, 4, "a re-read asks nothing twice");
  // the screen flags them; a manager closes one
  asUser(p.owner);
  let v = must(await meals.mealsLate(DAY));
  assert.equal(v.questions.length, 4);
  const first = v.questions[0]!.id;
  v = must(await meals.dismissLateQuestion(first));
  assert.equal(v.questions.length, 3);
  fails(await meals.dismissLateQuestion(first), /כבר טופלה/);
});

test("test mode writes no meal; the question is a dry-run job", async () => {
  const p = await plant("מפעל ארוחות ג", 10, true);
  await p.person("שרית");
  const sql = await getSql();
  await say(p.plantId, RESTAURANT, OWNER_PHONE, TOM, at("11:03"));
  await react(sql, p.plantId, at("12:00"));
  assert.equal(await total(p.plantId), 10);
  assert.equal((await rowsOf(p.plantId))[0]!.status, "asked");
  assert.ok((await jobs(p.plantId)).every((x) => x.dry_run));
});

test("the daily check: match, mismatch, one post per outcome, the red line; no count = nothing posted, one log", async () => {
  const p = await plant("מפעל ארוחות ד");
  const sql = await getSql();
  const s = { plantId: p.plantId, plantName: "מפעל", enabled: true, dryRun: false, restaurantChat: RESTAURANT, teamChat: TEAM, photoSender: "", ownerChat: "", ownerEmail: "", relaySeenAt: "" };
  assert.equal(await dailyCheck(sql, s, DAY, 660, at("12:00")), null, "no count yet: nothing");
  assert.equal(await logNoCount(sql, s, DAY, at("23:40")), true);
  assert.equal(await logNoCount(sql, s, DAY, at("23:45")), false, "logged once");
  assert.equal((await jobs(p.plantId)).length, 0, "nothing posted");
  await raw(`insert into meal_restaurant_counts (plant_id, day, count) values ($1, $2::date, 12)`, [p.plantId, DAY]);
  assert.equal(await dailyCheck(sql, s, DAY, 660, at("12:00")), "check-mismatch");
  assert.equal(await dailyCheck(sql, s, DAY, 660, at("12:05")), null);
  assert.equal((await jobs(p.plantId)).length, 1);
  asUser(p.owner);
  assert.deepEqual(must(await meals.mealsLate(DAY)).restaurant, { count: 12, system: 10, state: "mismatch" });
  must(await meals.addLateMeal({ day: DAY, userId: "", name: "אורח בדוי", note: "" }));
  must(await meals.addLateMeal({ day: DAY, userId: "", name: "אורחת בדויה", note: "" }));
  assert.equal(must(await meals.mealsLate(DAY)).restaurant.state, "match", "cleared once the totals agree");
  assert.equal(await dailyCheck(sql, s, DAY, 660, at("13:00")), "check-match");
  assert.equal((await jobs(p.plantId)).filter((x) => x.idem.startsWith("check:")).length, 2);
  assert.equal((await jobs(p.plantId)).filter((x) => x.chat === RESTAURANT).length, 0);
});

test("plant scope: another plant's messages, counts, rows and questions never mix", async () => {
  const a = await plant("מפעל ארוחות ה");
  const b = await plant("מפעל ארוחות ו", 3);
  await b.person("שרית");
  await raw(`update meal_auto_settings set enabled = true where plant_id in ($1, $2)`, [a.plantId, b.plantId]);
  const sql = await getSql();
  await say(b.plantId, RESTAURANT, OWNER_PHONE, "תוסיף גם לשרית סלט", at("11:10"));
  await say(b.plantId, RESTAURANT, "972500000999", "5 היום", at("12:00"));
  await react(sql, a.plantId, at("12:10"));
  assert.equal((await rowsOf(a.plantId)).length, 0);
  assert.equal((await jobs(a.plantId)).length, 0);
  asUser(a.owner);
  assert.deepEqual(must(await meals.mealsLate(DAY)).restaurant, { count: null, system: 10, state: "unknown" });
  await react(sql, b.plantId, at("12:10"));
  assert.equal((await rowsOf(b.plantId))[0]!.status, "applied");
  assert.equal(await total(a.plantId), 10, "plant A is untouched");
  assert.equal(await total(b.plantId), 4);
  const j = await jobs(b.plantId);
  assert.ok(j.some((x) => /המסעדה 5, במערכת 4$/.test(x.body)));
});

test("reading after closing: every 15 minutes until the end of the day, only reads late in the evening, one tick in a quarter-hour at night", async () => {
  const base: DayState = { mealDay: true, minute: 0, cutoff: 660, menuToday: true, sinceRead: null, watchdogDone: true, warnDone: true, orderSent: true, sinceFax: null, faxSettled: true, sinceChanges: 0, questionOpen: false, sinceQuestion: null, lastWorkday: false, monthSent: false, sinceMonthTry: null };
  assert.deepEqual(duties({ ...base, minute: 11 * 60 + 5, sinceRead: 10 }), [], "after closing: not yet at 10 minutes");
  assert.deepEqual(duties({ ...base, minute: 11 * 60 + 15, sinceRead: 15 }), ["read"]);
  assert.deepEqual(duties({ ...base, minute: 11 * 60 + 15, sinceRead: 14 }), ["read"], "a read created seconds after its tick is not pushed a whole tick");
  assert.deepEqual(duties({ ...base, minute: 9 * 60 + 40, cutoff: 660, sinceRead: 10 }), ["read"], "before closing: still every 10 minutes");
  assert.deepEqual(duties({ ...base, minute: 15 * 60, sinceRead: 15 }), ["read"], "after the old 14:00 limit");
  assert.deepEqual(duties({ ...base, minute: 23 * 60 + 45, sinceRead: 15 }), ["read"]);
  assert.deepEqual(duties({ ...base, minute: 24 * 60 - 1, sinceRead: 30 }), ["read"], "23:59 is still read");
  assert.deepEqual(duties({ ...base, orderSent: false, questionOpen: true, minute: 20 * 60, sinceRead: 30, sinceQuestion: 60 }), ["read"], "in the evening no order, question or month duty");
  assert.deepEqual(duties({ ...base, mealDay: false, minute: 20 * 60, sinceRead: null }), []);
  // the cheap gate before the database: all day 07:00–18:30, then one tick per quarter-hour until midnight
  assert.equal(inWindow(at("06:55")), false);
  assert.equal(inWindow(at("18:20")), true);
  assert.equal(inWindow(at("20:00")), true);
  assert.equal(inWindow(at("20:05")), false);
  assert.equal(inWindow(at("20:15")), true);
  assert.equal(inWindow(at("23:50")), false);
  assert.equal(inWindow(at("23:45")), true);
  assert.equal(inWindow(at("20:00", "2026-12-11")), false, "Friday: not a meal day");
  // after midnight the meal day that just ended gets two more ticks (00:00 and 00:15); not after a day with no meals
  assert.equal(inWindow(at("00:02", "2026-12-09")), true);
  assert.equal(inWindow(at("00:16", "2026-12-09")), true);
  assert.equal(inWindow(at("00:07", "2026-12-09")), false);
  assert.equal(inWindow(at("00:31", "2026-12-09")), false);
  assert.equal(inWindow(at("00:02", "2026-12-12")), false, "after Friday: nothing to catch up");
});

test("a tick at night queues the reads of both groups, once per quarter-hour", async () => {
  const p = await plant("מפעל ארוחות ז");
  const lines = await tick(at("20:00"));
  assert.ok(lines.some((l) => l.plantId === p.plantId && l.did.includes("read")), JSON.stringify(lines));
  const reads = async () => ((await raw(`select count(*)::int as n from meal_wa_jobs where plant_id = $1 and kind = 'read'`, [p.plantId]))[0] as { n: number }).n;
  assert.equal(await reads(), 2);
  await tick(at("20:15"));
  assert.equal(await reads(), 4);
  await tick(at("20:15"));
  assert.equal(await reads(), 4, "the same tick again: nothing");
  assert.equal(((await raw(`select count(*)::int as n from meal_wa_jobs where plant_id = $1 and kind <> 'read'`, [p.plantId]))[0] as { n: number }).n, 0, "no order, no message in the evening");
});

test("the restaurant's day count is not the answer to an old menu question (release-1209)", async () => {
  const p = await plant("מפעל ארוחות שאלה");
  const sql = await getSql();
  await raw(`insert into meal_pending_questions (id, plant_id, day, category, before_dish, asked_at, status) values ($1, $2, $3::date, 'עיקריות', 'שניצל', $4::timestamptz, 'expired')`, [
    `q-${crypto.randomUUID().slice(0, 8)}`,
    p.plantId,
    DAY,
    at("10:00").toISOString(),
  ]);
  await say(p.plantId, RESTAURANT, "972500000999", "11 היום", at("12:37"));
  const did = await react(sql, p.plantId, at("12:40"));
  assert.ok(!did.includes("answer"), did.join());
  assert.ok(did.includes("restaurant-count"), did.join());
  const c = (await raw(`select count from meal_restaurant_counts where plant_id = $1 and day = $2::date`, [p.plantId, DAY])) as { count: number }[];
  assert.equal(Number(c[0]?.count), 11);
});

test("an addition written after the last evening read is still handled after midnight (release-1210)", async () => {
  const p = await plant("מפעל ארוחות חצות");
  const sarit = await p.person("שרית");
  const sql = await getSql();
  await say(p.plantId, RESTAURANT, OWNER_PHONE, TOM, at("23:52"), { id: "late-night-1" });
  // the next day's tick at 00:02: one more read of both groups for the day that ended, and its messages are sorted
  const line = await runPlant(sql, p.plantId, at("00:02", "2026-12-09"));
  assert.equal(line.day, DAY);
  assert.ok(line.did.includes("late-added"), line.did.join());
  const reads = (await raw(`select idem from meal_wa_jobs where plant_id = $1 and kind = 'read' and idem like '%after-midnight'`, [p.plantId])) as { idem: string }[];
  assert.equal(reads.length, 2);
  assert.equal(await total(p.plantId), 11);
  const late = (await raw(`select late_for from meal_orders where plant_id = $1 and day = $2::date and late`, [p.plantId, DAY])) as { late_for: string }[];
  assert.deepEqual(late.map((r) => r.late_for), [sarit]);
  // 00:17: sorted again, nothing twice
  await runPlant(sql, p.plantId, at("00:17", "2026-12-09"));
  assert.equal(await total(p.plantId), 11);
});
