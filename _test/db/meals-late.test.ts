// ארוחה שנוספה אחרי סגירה (הוראת CTO 2.12.2026): ארוחה שכבר הוגשה ונאכלה נרשמת ליום שעבר או להיום אחרי הסגירה.
// נספרת בסך היום (GET /api/meals-bot/order?day=) ובדוחות החודשיים; לא יוצאת למסעדה (לא PDF, לא פקס, לא וואטסאפ);
// אפשר לבטל, עם יומן; אדמיניסטרציה ובעלים בלבד. שמות בדויים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as meals from "@/modules/meals/api";
import { handleMealsBot } from "@/modules/meals/server/bot.server";
import { handleMealsRelay } from "@/modules/meals/server/relay.server";
import { tick } from "@/modules/meals/server/automation.server";
import { monthReportOf, orderView } from "@/modules/meals/server/views.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { isMealDay } from "@/modules/meals/rules/meals";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

const TOKEN = "t".repeat(40);
process.env.MEALS_AUTOMATION_ENABLED = "true";
delete process.env.MEALS_AUTOMATION_DRY_RUN;
process.env.MEALS_WA_RELAY_TOKEN = TOKEN;

const DAY = "2026-11-25";
/** 26.11.2026 (חמישי), שעון ישראל = UTC+2 */
const at = (hm: string, day = "2026-11-26") => new Date(`${day}T${hm}:00+02:00`);

async function plant(name: string) {
  const uid = `mlt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [p.plantId]);
  const userOf = async (who: string) => ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2 order by m.created_at desc limit 1`, [who, p.plantId]))[0] as any).user_id as string;
  const worker = async (who: string) => {
    asUser(uid);
    must(await api.createOperator({ name: who, username: `w${crypto.randomUUID().slice(0, 6)}`, password: "1234", role: "operator", machineIds: [`${p.plantId}-kba`] }));
    return userOf(who);
  };
  const manager = async (who: string, roles: string[]) => {
    asUser(uid);
    must(await api.createOperator({ name: who, email: `${crypto.randomUUID().slice(0, 8)}@t.test`, password: "12345678", role: "manager", roles: roles as never }));
    return userOf(who);
  };
  const cutoff = async (state: "open" | "closed") => {
    await raw(`insert into meal_settings (plant_id, cutoff_minute) values ($1, $2) on conflict (plant_id) do update set cutoff_minute = excluded.cutoff_minute`, [p.plantId, state === "open" ? 1440 : 0]);
  };
  return { owner: uid, plantId: p.plantId as string, worker, manager, cutoff };
}

const onTime = (plantId: string, user: string, name: string, day = DAY, note = "") =>
  raw(`insert into meal_orders (plant_id, user_id, day, user_name, items, note) values ($1, $2, $3, $4, $5::jsonb, $6)`, [plantId, user, day, name, JSON.stringify([{ id: "x", name: "שניצל", category: "עיקריות" }]), note]);

async function bot(key: string, action: string) {
  const res = await handleMealsBot(new Request(`http://local/api/meals-bot/${action}`, { headers: { authorization: `Bearer ${key}`, "content-type": "application/json" } }), action.split("?")[0]!);
  return { status: res.status, body: (await res.json()) as any };
}

const outbound = async (plantId: string) => ({
  wa: ((await raw(`select count(*)::int as n from meal_wa_jobs where plant_id = $1`, [plantId]))[0] as { n: number }).n,
  print: ((await raw(`select count(*)::int as n from print_jobs where plant_id = $1`, [plantId]))[0] as { n: number }).n,
  fax: ((await raw(`select count(*)::int as n from meal_fax_log where plant_id = $1`, [plantId]))[0] as { n: number }).n,
  sent: ((await raw(`select count(*)::int as n from meal_bot_sent where plant_id = $1`, [plantId]))[0] as { n: number }).n,
});

test("a manager adds a meal after closing: the day total and the month rise, nothing goes to the restaurant, undo is logged, non-managers are refused", async () => {
  const p = await plant("מפעל ארוחות מאוחרות");
  const dan = await p.worker("דן בדוי");
  const gil = await p.worker("איש ה־IT לשעבר בדוי");
  const lowManager = await p.manager("מנהל מכירות", ["sales"]);
  asUser(p.owner);
  must(await meals.setMealMember({ userId: dan, meals: true }));
  const { key } = must(await meals.createMealBotKey());
  await onTime(p.plantId, gil, "איש ה־IT לשעבר בדוי");
  const sql = await getSql();
  const month = async () => (await monthReportOf(sql, p.plantId, "מפעל", "2026-11")).totals;
  const before = await month();
  const out = await outbound(p.plantId);
  assert.equal((await bot(key, `order?day=${DAY}`)).body.total, 1);

  // refused: a worker, a manager without the administration role, a future day, today while orders are still open
  asUser(dan);
  fails(await meals.addLateMeal({ day: DAY, userId: "", name: "אורח בדוי", note: "" }), /./);
  asUser(lowManager);
  fails(await meals.addLateMeal({ day: DAY, userId: "", name: "אורח בדוי", note: "" }), /./);
  asUser(p.owner);
  fails(await meals.addLateMeal({ day: "2999-01-01", userId: "", name: "אורח בדוי", note: "" }), /עתידי/);
  fails(await meals.addLateMeal({ day: "2026-13-45", userId: "", name: "אורח בדוי", note: "" }), /תאריך/);
  await p.cutoff("open");
  // today while orders are open. On a day with no meals (Saturday, a holiday) orders are never open, so there is nothing to refuse:
  // the board then shows the next meal day, which is in the future (CI red on Saturday 5.12.2026 with the board's day)
  if (isMealDay(israelYmd())) fails(await meals.addLateMeal({ day: israelYmd(), userId: "", name: "אורח בדוי", note: "" }), /עדיין פתוחות/);
  fails(await meals.addLateMeal({ day: DAY, userId: "", name: "", note: "" }), /שם/);
  assert.deepEqual(await outbound(p.plantId), out, "refusals write nothing");

  // an employee from the list, and a free name, on a past day
  let view = must(await meals.addLateMeal({ day: DAY, userId: dan, name: "", note: "שניצל ואורז" }));
  assert.equal(view.lines.length, 1);
  assert.equal(view.lines[0]!.name, "דן בדוי");
  assert.equal(view.lines[0]!.note, "שניצל ואורז");
  assert.ok(view.lines[0]!.addedBy && view.lines[0]!.addedAt, "who added it, and when");
  view = must(await meals.addLateMeal({ day: DAY, userId: "", name: "אורח בדוי", note: "" }));
  assert.equal(view.lines.length, 2);
  fails(await meals.addLateMeal({ day: DAY, userId: dan, name: "", note: "" }), /כבר רשום/);
  fails(await meals.addLateMeal({ day: DAY, userId: "", name: "אורח בדוי", note: "" }), /כבר רשום/);
  fails(await meals.addLateMeal({ day: DAY, userId: gil, name: "", note: "" }), /כבר רשום/);

  // the day's total (bot) and the screens count them; the restaurant's text, csv and counts do not
  const order = (await bot(key, `order?day=${DAY}`)).body;
  assert.equal(order.total, 3, "1 on time + 2 after closing");
  assert.equal(order.sendTotal, 1);
  assert.equal(order.late.length, 2);
  assert.doesNotMatch(order.text + order.csv, /דן בדוי|אורח בדוי/, "never in what goes to the restaurant");
  assert.equal(order.byWorker.length, 1);
  const shown = await orderView(sql, p.plantId, "מפעל", DAY, DAY);
  assert.equal(shown.total, 3);

  // the monthly report: the employee counts on their own row once, the free name on a row of their own
  const after = await month();
  assert.equal(after.system, before.system + 2);
  assert.equal(after.total, before.total + 2);
  const rows = must(await meals.mealsMonth("2026-11")).rows;
  assert.deepEqual(rows.find((r) => r.name === "דן בדוי")?.days, [DAY]);
  assert.ok(rows.some((r) => r.name === "אורח בדוי"));
  const report = await monthReportOf(sql, p.plantId, "מפעל", "2026-11");
  assert.equal(report.daily.find((d) => d.day === DAY)?.meals, 3, "the restaurant's by-day report counts the served meals");

  // the board for today lists them apart and never prints them on the restaurant sheet
  assert.equal(must(await meals.mealsBoard()).orders.every((o) => !o.late), true);

  // nothing queued anywhere
  assert.deepEqual(await outbound(p.plantId), out, "no WhatsApp job, no print / fax job, nothing marked sent");

  // undo, with the trail
  asUser(dan);
  fails(await meals.undoLateMeal(view.lines[0]!.id), /./);
  asUser(p.owner);
  const lineId = view.lines.find((l) => l.name === "דן בדוי")!.id;
  view = must(await meals.undoLateMeal(lineId));
  assert.equal(view.lines.length, 1);
  assert.equal((await bot(key, `order?day=${DAY}`)).body.total, 2);
  assert.equal((await month()).total, before.total + 1);
  assert.deepEqual(view.log.map((l) => `${l.action}:${l.name}`), ["add:דן בדוי", "add:אורח בדוי", "undo:דן בדוי"]);
  assert.ok(view.log.every((l) => l.by && l.at));
  fails(await meals.undoLateMeal(lineId), /לא נמצאה/);
  fails(await meals.undoLateMeal("guest:x"), /./);
  // after the undo the employee can be recorded again
  view = must(await meals.addLateMeal({ day: DAY, userId: dan, name: "", note: "" }));
  assert.equal(view.lines.length, 2);
});

test("today after the cutoff: a late meal is allowed, joins the day, and an order already sent to the restaurant is not sent again", async () => {
  const p = await plant("מפעל אחרי שליחה");
  await raw(`insert into meal_settings (plant_id, cutoff_minute, menu_day) values ($1, 660, '2026-11-26') on conflict (plant_id) do update set cutoff_minute = 660, menu_day = '2026-11-26'`, [p.plantId]);
  await raw(`update meal_auto_settings set enabled = false`);
  await raw(`insert into meal_auto_settings (plant_id, enabled, owner_chat, dry_run) values ($1, true, 'owner@c.us', false)`, [p.plantId]);
  process.env.MEALS_AUTOMATION_DRY_RUN = "false";
  try {
    await onTime(p.plantId, "w1", "יוסי בדוי", "2026-11-26");
    const relayJson = async (action: string, now: Date, body?: unknown) =>
      (await (await handleMealsRelay(new Request(`http://x/api/meals-relay/${action}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), action, now)).json()) as any;
    const jobs = async () => (await raw(`select id, idem, kind from meal_wa_jobs where plant_id = $1 order by created_at, idem`, [p.plantId])) as { id: string; idem: string; kind: string }[];
    await relayJson("jobs", at("10:50"));
    await tick(at("11:00"));
    const sent = (await jobs()).find((j) => j.idem.startsWith("order:"))!;
    await relayJson("result", at("11:01"), { id: sent.id, ok: true, waMessageId: "wa-1" });
    const fees = await raw(`select portions, fee_nis from meal_delivery_fees where plant_id = $1`, [p.plantId]);
    assert.deepEqual(fees, [{ portions: 1, fee_nis: 10 }]);
    const out = await outbound(p.plantId);
    const sendsBefore = (await jobs()).filter((j) => j.kind !== "read").map((j) => j.idem);

    asUser(p.owner);
    const view = must(await meals.addLateMeal({ day: "2026-11-26", userId: "", name: "אורח בדוי", note: "מנה אחרונה" }));
    assert.equal(view.lines.length, 1);
    await tick(at("11:22"));
    await tick(at("11:40"));
    await tick(at("12:30"));
    assert.deepEqual((await jobs()).filter((j) => j.kind !== "read").map((j) => j.idem), sendsBefore, "nothing is sent to anyone: no update to the restaurant, no message of any kind (reads of the groups are not sends)");
    assert.equal((await jobs()).filter((j) => j.idem.startsWith("orderupd:")).length, 0);
    const { wa: _wa, ...rest } = await outbound(p.plantId);
    const { wa: _wa0, ...restBefore } = out;
    assert.deepEqual(rest, restBefore, "no fax, no print job, nothing newly marked sent");
    assert.deepEqual(await raw(`select portions, fee_nis from meal_delivery_fees where plant_id = $1`, [p.plantId]), fees, "the delivery fee stays as sent");
    const sql = await getSql();
    const shown = await orderView(sql, p.plantId, "מפעל", "2026-11-26", "2026-11-26");
    assert.equal(shown.total, 2);
    assert.equal(shown.sendTotal, 1);
    assert.doesNotMatch(shown.text, /אורח בדוי/);
  } finally {
    delete process.env.MEALS_AUTOMATION_DRY_RUN;
  }
});
