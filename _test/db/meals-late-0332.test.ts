// Migration 0332 (one-off data, CTO + the owner 2.12.2026): two late meals on 2.12.2026 with exact-match guards.
// Each guard failure raises and changes nothing; the happy path writes the same fields addLateMeal writes, sends nothing, and counts 7 → 9.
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

const SQL = readFileSync(new URL("../../migrations/0332_meals_late_2_12.sql", import.meta.url), "utf8");
const DAY = "2026-12-02";

async function plant(name: string, orders: number) {
  const uid = `m32-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [p.plantId]);
  const people: Record<string, string> = {};
  for (const who of ["עובד ב", "סוכנת ב"]) {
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
  await raw(`update members set display_name = display_name || ' (x)' where plant_id <> $1 and display_name in ('עובד ב', 'סוכנת ב')`, [keep]);
}

test("0332 on a database without these people and without 2.12 orders does nothing and does not fail", async () => {
  await raw(`update members set display_name = display_name || ' (x)' where display_name in ('עובד ב', 'סוכנת ב')`);
  await raw(`delete from meal_orders where day = $1`, [DAY]);
  await run();
  assert.equal(((await raw(`select count(*)::int as n from meal_orders where day = $1`, [DAY]))[0] as { n: number }).n, 0);
});

test("0332 with the exact state (7 on time, two single people, no meal yet): both lines are written as the screen writes them, 9 in total, nothing sent", async () => {
  const p = await plant("מפעל נתונים א", 7);
  await isolate(p.plantId);
  const out = await outbound(p.plantId);
  await run();
  assert.equal(await count(p.plantId), 9);
  const lines = (await raw(`select user_name, late, late_for, approved_by, items::text as items, note from meal_orders where plant_id = $1 and day = $2 and late order by user_name`, [p.plantId, DAY])) as any[];
  assert.deepEqual(lines.map((l) => [l.user_name, l.late, l.late_for === p.people[l.user_name], l.approved_by, l.items, l.note]), [
    ["עובד ב", true, true, "CTO by the owner's approval", "[]", ""],
    ["סוכנת ב", true, true, "CTO by the owner's approval", "[]", ""],
  ]);
  const log = (await raw(`select action, name, by_name from meal_late_log where plant_id = $1 and day = $2 order by name`, [p.plantId, DAY])) as any[];
  assert.deepEqual(log, [{ action: "add", name: "עובד ב", by_name: "CTO by the owner's approval" }, { action: "add", name: "סוכנת ב", by_name: "CTO by the owner's approval" }]);
  assert.equal(await outbound(p.plantId), out, "nothing queued to the restaurant, fax, WhatsApp or print");
  // the screen sees them, marks them, and can undo one
  asUser(p.owner);
  const view = must(await meals.mealsLate(DAY));
  assert.deepEqual(view.lines.map((l) => l.name).sort(), ["עובד ב", "סוכנת ב"]);
  assert.equal(must(await meals.undoLateMeal(view.lines[0]!.id)).lines.length, 1);
  assert.equal(await count(p.plantId), 8);
  // and the December report counts the day
  const rep = await monthReportOf(await getSql(), p.plantId, "מפעל", "2026-12");
  assert.equal(rep.daily.find((d) => d.day === DAY)?.meals, 8);
});

for (const [title, orders, tweak] of [
  ["a total of 6", 6, async () => undefined],
  ["a total of 8", 8, async () => undefined],
  ["a person who already has a meal that day", 6, async (p: Awaited<ReturnType<typeof plant>>) => void (await raw(`insert into meal_orders (plant_id, user_id, day, user_name) values ($1, $2, $3, 'עובד ב')`, [p.plantId, p.people["עובד ב"], DAY]))],
  ["a name that is two members", 7, async (p: Awaited<ReturnType<typeof plant>>) => {
    asUser(p.owner);
    must(await api.createOperator({ name: "סוכנת ב", username: `w${crypto.randomUUID().slice(0, 6)}`, password: "1234", role: "operator", machineIds: [`${p.plantId}-kba`] }));
  }],
  ["a name that is missing", 7, async (p: Awaited<ReturnType<typeof plant>>) => void (await raw(`update members set display_name = 'מישהו אחר' where user_id = $1`, [p.people["סוכנת ב"]]))],
  ["a supplier user with the name", 7, async (p: Awaited<ReturnType<typeof plant>>) => void (await raw(`update members set partner_id = 'sup-1' where user_id = $1`, [p.people["עובד ב"]]))],
] as const) {
  test(`0332 refuses ${title}: it raises and changes nothing`, async () => {
    const p = await plant("מפעל נתונים ב", orders);
    await tweak(p as never);
    await isolate(p.plantId);
    const before = await raw(`select * from meal_orders where plant_id = $1 order by user_id`, [p.plantId]);
    await assert.rejects(run(), /0332/);
    assert.deepEqual(await raw(`select * from meal_orders where plant_id = $1 order by user_id`, [p.plantId]), before);
    assert.equal(((await raw(`select count(*)::int as n from meal_late_log where plant_id = $1`, [p.plantId]))[0] as { n: number }).n, 0);
  });
}

test("0332 refuses names found in two plants", async () => {
  const a = await plant("מפעל נתונים ג", 7);
  const b = await plant("מפעל נתונים ד", 7);
  await raw(`update members set display_name = display_name || ' (x)' where plant_id not in ($1, $2) and display_name in ('עובד ב', 'סוכנת ב')`, [a.plantId, b.plantId]);
  await assert.rejects(run(), /exactly one plant/);
  assert.equal(await count(a.plantId), 7);
  assert.equal(await count(b.plantId), 7);
});
