// Migration 0350 (one-off data, CTO + the owner 9.12.2026): Sharit's late meal on 8.12.2026, with exact-match guards. Each guard failure raises and changes
// nothing; the happy path writes what addLateMeal writes (10 → 11), a log row by the CTO, one queued group confirmation, and nothing to the restaurant.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as meals from "@/modules/meals/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SQL = readFileSync(new URL("../../migrations/0350_meals_late_8_12.sql", import.meta.url), "utf8");
const DAY = "2026-12-08";
const run = () => raw(SQL);

async function home(orders: number, people = ["שרית"]) {
  // the migration works on the home plant (the first non-trial plant): make this plant the only one
  await raw(`delete from plants`);
  const uid = `m50-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בית" }));
  const plantId = p.plantId as string;
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [plantId]);
  const ids: string[] = [];
  for (const who of people) {
    const id = `m50p-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, who, `${id}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'operator', '')`, [id, plantId, who]);
    ids.push(id);
  }
  for (let i = 0; i < orders; i++) await raw(`insert into meal_orders (plant_id, user_id, day, user_name) values ($1, $2, $3, $4)`, [plantId, `o${i}-${crypto.randomUUID().slice(0, 6)}`, DAY, `עובד ${i}`]);
  return { plantId, owner: uid, ids };
}
const count = async (plantId: string) => ((await raw(`select count(*)::int as n from meal_orders where plant_id = $1 and day = $2`, [plantId, DAY]))[0] as { n: number }).n;
const outbound = async (plantId: string) =>
  JSON.stringify([await raw(`select count(*)::int as n from print_jobs where plant_id = $1`, [plantId]), await raw(`select count(*)::int as n from meal_fax_log where plant_id = $1`, [plantId]), await raw(`select count(*)::int as n from meal_bot_sent where plant_id = $1`, [plantId])]);

test("0350 on a database with no plant, or no such person and no 8.12 orders, does nothing and does not fail", async () => {
  await raw(`delete from plants`);
  await run();
  await home(0, ["מישהו אחר"]);
  await run();
  assert.equal(((await raw(`select count(*)::int as n from meal_orders`))[0] as { n: number }).n, 0);
});

test("0350 with the exact state (10 meals, one שרית, no meal for her): written as the late screen writes, 11, logged by the CTO, one group confirmation, nothing else sent", async () => {
  const p = await home(10);
  const out = await outbound(p.plantId);
  await run();
  assert.equal(await count(p.plantId), 11);
  const line = (await raw(`select user_name, late, late_for, approved_by, items::text as items, note from meal_orders where plant_id = $1 and day = $2 and late`, [p.plantId, DAY])) as any[];
  assert.deepEqual(line, [{ user_name: "שרית", late: true, late_for: p.ids[0], approved_by: "CTO (the owner approved 9.12)", items: "[]", note: "בגט שניצל, מעט חומוס, כרוב לבן, חציל מטוגן בצד, צ׳יפס בצד" }]);
  const log = (await raw(`select action, name, by_name from meal_late_log where plant_id = $1 and day = $2`, [p.plantId, DAY])) as any[];
  assert.deepEqual(log, [{ action: "add", name: "שרית", by_name: "CTO (the owner approved 9.12)" }]);
  const jobs = (await raw(`select kind, chat, body, idem from meal_wa_jobs where plant_id = $1`, [p.plantId])) as any[];
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].idem, "late:2026-12-08:sharit");
  assert.match(jobs[0].body, /^🤖 הודעה אוטומטית מבוט הארוחות\n✅ נרשם אחרי סגירה: שרית — בגט שניצל.*סה״כ היום: 11$/);
  assert.equal(await outbound(p.plantId), out, "nothing to the restaurant: no print, fax or sent mark");
  // the screen shows it and the undo works
  asUser(p.owner);
  const view = must(await meals.mealsLate(DAY));
  assert.deepEqual(view.lines.map((l) => l.name), ["שרית"]);
  assert.equal(must(await meals.undoLateMeal(view.lines[0]!.id)).lines.length, 0);
});

test("0350 guards: a wrong total, two שרית, a non-home plant raise and change nothing; a meal already there is a no-op", async () => {
  for (const orders of [9, 11]) {
    const p = await home(orders);
    await assert.rejects(run(), /total must be 10/);
    assert.equal(await count(p.plantId), orders);
  }
  const two = await home(10, ["שרית", "שרית"]);
  await assert.rejects(run(), /exactly one active member/);
  assert.equal(await count(two.plantId), 10);
  const has = await home(9);
  await raw(`insert into meal_orders (plant_id, user_id, day, user_name) values ($1, $2, $3, 'שרית')`, [has.plantId, has.ids[0], DAY]);
  // already there: a no-op notice, not an error — it must not block the migrations after it (release-1209)
  await run();
  assert.equal(await count(has.plantId), 10);
  const late = await home(10);
  await raw(`insert into meal_orders (plant_id, user_id, day, user_name, late, late_for) values ($1, 'late:x', $2, 'שרית', true, $3)`, [late.plantId, DAY, late.ids[0]]);
  await run();
  assert.equal(await count(late.plantId), 11, "added by hand on the late screen (total 11): left as it is");
  // a plant that is not the home plant: an older plant is the home plant, this one is left alone
  const other = await home(10);
  await raw(`insert into plants (id, name, created_at) values ('p-home-older', 'בית ישן', now() - interval '2 days')`);
  await run();
  assert.equal(await count(other.plantId), 10, "nothing written to a plant that is not the home plant");
  assert.equal(((await raw(`select count(*)::int as n from meal_late_log where plant_id = $1`, [other.plantId]))[0] as { n: number }).n, 0);
});
