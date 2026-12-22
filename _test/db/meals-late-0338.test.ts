// Migration 0338 (one-off data, CTO + the owner 6.12.2026): two late meals on 6.12.2026 with exact-match guards.
// Each guard failure raises and changes nothing; the happy path writes the same fields addLateMeal writes, sends nothing, and counts 5 → 7.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as meals from "@/modules/meals/api";
import { getSql } from "@/lib/db";
import { monthReportOf } from "@/modules/meals/server/views.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SQL = readFileSync(new URL("../../migrations/0338_meals_late_6_12.sql", import.meta.url), "utf8");
const DAY = "2026-12-06";

async function plant(name: string, orders: number) {
  const uid = `m38-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [p.plantId]);
  const people: Record<string, string> = {};
  for (const who of ["אורן", "שומט"]) {
    asUser(uid);
    must(await api.createOperator({ name: who, username: `w${crypto.randomUUID().slice(0, 6)}`, password: "1234", role: "operator", machineIds: [`${p.plantId}-kba`] }));
    people[who] = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2`, [who, p.plantId]))[0] as any).user_id;
  }
  for (let i = 0; i < orders; i++) await raw(`insert into meal_orders (plant_id, user_id, day, user_name) values ($1, $2, $3, $4)`, [p.plantId, `o${i}-${crypto.randomUUID().slice(0, 6)}`, DAY, `עובד ${i}`]);
  return { plantId: p.plantId as string, owner: uid, people };
}
const count = async (plantId: string) => ((await raw(`select count(*)::int as n from meal_orders where plant_id = $1 and day = $2`, [plantId, DAY]))[0] as { n: number }).n;
const run = () => raw(SQL);
const outbound = async (plantId: string) =>
  JSON.stringify([
    await raw(`select count(*)::int as n from meal_wa_jobs where plant_id = $1`, [plantId]),
    await raw(`select count(*)::int as n from print_jobs where plant_id = $1`, [plantId]),
    await raw(`select count(*)::int as n from meal_fax_log where plant_id = $1`, [plantId]),
    await raw(`select count(*)::int as n from meal_bot_sent where plant_id = $1`, [plantId]),
  ]);

// the test database holds only this file's plants plus whatever earlier test files left; a guard that counts "exactly one plant" needs
// the two names to be unique, so each test removes the other plants' people with these names first
async function isolate(keep: string) {
  await raw(`delete from meal_orders where day = $2 and plant_id <> $1`, [keep, DAY]);
  await raw(`update members set display_name = display_name || ' (x)' where plant_id <> $1 and display_name in ('אורן', 'שומט')`, [keep]);
}

test("0338 on a database without these people and without 6.12 orders does nothing and does not fail", async () => {
  await raw(`update members set display_name = display_name || ' (x)' where display_name in ('אורן', 'שומט')`);
  await raw(`delete from meal_orders where day = $1`, [DAY]);
  await run();
  assert.equal(((await raw(`select count(*)::int as n from meal_orders where day = $1`, [DAY]))[0] as { n: number }).n, 0);
});

test("0338 with the exact state (5 on time, two single people, no meal yet): both lines are written as the screen writes them, 7 in total, no delivery fee, nothing sent", async () => {
  const p = await plant("מפעל נתונים א", 5);
  await isolate(p.plantId);
  const out = await outbound(p.plantId);
  await run();
  assert.equal(await count(p.plantId), 7);
  const lines = (await raw(`select user_name, late, late_for, approved_by, items::text as items, note from meal_orders where plant_id = $1 and day = $2 and late order by user_name`, [p.plantId, DAY])) as any[];
  assert.deepEqual(lines.map((l) => [l.user_name, l.late, l.late_for === p.people[l.user_name], l.approved_by, l.items, l.note]), [
    ["אורן", true, true, "CTO by the owner's approval", "[]", ""],
    ["שומט", true, true, "CTO by the owner's approval", "[]", ""],
  ]);
  const log = (await raw(`select action, name, by_name from meal_late_log where plant_id = $1 and day = $2 order by name`, [p.plantId, DAY])) as any[];
  assert.deepEqual(log, [{ action: "add", name: "אורן", by_name: "CTO by the owner's approval" }, { action: "add", name: "שומט", by_name: "CTO by the owner's approval" }]);
  const fee = (await raw(`select portions, fee_nis, source, imported_by from meal_delivery_fees where plant_id = $1 and day = $2`, [p.plantId, DAY])) as any[];
  assert.deepEqual(fee, [{ portions: 7, fee_nis: 0, source: "import", imported_by: "איסוף עצמי - CTO by the owner's approval" }]);
  assert.equal(await outbound(p.plantId), out, "nothing queued to the restaurant, fax, WhatsApp or print");
  // the screen sees them, marks them, and can undo one
  asUser(p.owner);
  const view = must(await meals.mealsLate(DAY));
  assert.deepEqual(view.lines.map((l) => l.name).sort(), ["אורן", "שומט"]);
  assert.equal(must(await meals.undoLateMeal(view.lines[0]!.id)).lines.length, 1);
  assert.equal(await count(p.plantId), 6);
  // and the December report counts the day
  const rep = await monthReportOf(await getSql(), p.plantId, "מפעל", "2026-12");
  assert.equal(rep.daily.find((d) => d.day === DAY)?.meals, 6);
  assert.equal(rep.daily.find((d) => d.day === DAY)?.fee, 0, "self-pickup: no delivery fee in the daily report");
  assert.equal(rep.fees.days, 0, "and the day is not a delivery-fee day in the month");
  assert.equal(rep.daily.find((d) => d.day === DAY)?.feeFrom, "recorded");
});

for (const [title, orders, tweak] of [
  ["a total of 4", 4, async () => undefined],
  ["a total of 6", 6, async () => undefined],
  ["a person who already has a meal that day", 4, async (p: Awaited<ReturnType<typeof plant>>) => void (await raw(`insert into meal_orders (plant_id, user_id, day, user_name) values ($1, $2, $3, 'אורן')`, [p.plantId, p.people["אורן"], DAY]))],
  ["a name that is two members", 5, async (p: Awaited<ReturnType<typeof plant>>) => {
    asUser(p.owner);
    must(await api.createOperator({ name: "שומט", username: `w${crypto.randomUUID().slice(0, 6)}`, password: "1234", role: "operator", machineIds: [`${p.plantId}-kba`] }));
  }],
  ["a name that is missing", 5, async (p: Awaited<ReturnType<typeof plant>>) => void (await raw(`update members set display_name = 'מישהו אחר' where user_id = $1`, [p.people["שומט"]]))],
  ["a supplier user with the name", 5, async (p: Awaited<ReturnType<typeof plant>>) => void (await raw(`update members set partner_id = 'sup-1' where user_id = $1`, [p.people["אורן"]]))],
] as const) {
  test(`0338 refuses ${title}: it raises and changes nothing`, async () => {
    const p = await plant("מפעל נתונים ב", orders);
    await tweak(p as never);
    await isolate(p.plantId);
    const before = await raw(`select * from meal_orders where plant_id = $1 order by user_id`, [p.plantId]);
    await assert.rejects(run(), /0338/);
    assert.deepEqual(await raw(`select * from meal_orders where plant_id = $1 order by user_id`, [p.plantId]), before);
    assert.equal(((await raw(`select count(*)::int as n from meal_late_log where plant_id = $1`, [p.plantId]))[0] as { n: number }).n, 0);
  });
}

test("0338 refuses names found in two plants", async () => {
  const a = await plant("מפעל נתונים ג", 5);
  const b = await plant("מפעל נתונים ד", 5);
  await raw(`update members set display_name = display_name || ' (x)' where plant_id not in ($1, $2) and display_name in ('אורן', 'שומט')`, [a.plantId, b.plantId]);
  await assert.rejects(run(), /exactly one plant/);
  assert.equal(await count(a.plantId), 5);
  assert.equal(await count(b.plantId), 5);
});

test("0338 turns an automatic 10 NIS fee row of 6.12 into 0 (self-pickup) and refuses an imported fee above 0", async () => {
  const a = await plant("מפעל נתונים ה", 5);
  await isolate(a.plantId);
  await raw(`insert into meal_delivery_fees (plant_id, day, portions, fee_nis, source) values ($1, $2, 5, 10, 'auto')`, [a.plantId, DAY]);
  await run();
  assert.deepEqual(await raw(`select portions, fee_nis, source from meal_delivery_fees where plant_id = $1 and day = $2`, [a.plantId, DAY]), [{ portions: 7, fee_nis: 0, source: "import" }]);
  const b = await plant("מפעל נתונים ו", 5);
  await isolate(b.plantId);
  await raw(`insert into meal_delivery_fees (plant_id, day, portions, fee_nis, source) values ($1, $2, 5, 10, 'import')`, [b.plantId, DAY]);
  await assert.rejects(run(), /0338.*imported fee/);
  assert.equal(await count(b.plantId), 5);
});
