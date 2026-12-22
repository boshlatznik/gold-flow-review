// Migration 0363 (one-off revert, the owner 10.12.2026: closing at 11:30 was "today only"): meal_settings.cutoff_minute 690 → 660, only when it is
// still 690 and only once the Israel date is after 10.12. The clock is fixed per case by replacing now() in the file's text, so the test
// does not depend on the day it runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SQL = readFileSync(new URL("../../migrations/0363_meals_cutoff_back_11.sql", import.meta.url), "utf8");
/** run the migration as if it were this instant */
const runAt = (iso: string) => raw(SQL.replaceAll("now()", `'${iso}'::timestamptz`));

async function plant(cutoff: number) {
  const uid = `m63-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 0363" }));
  await raw(`insert into meal_settings (plant_id, cutoff_minute) values ($1, $2) on conflict (plant_id) do update set cutoff_minute = $2`, [p.plantId, cutoff]);
  await raw(`insert into meal_auto_days (plant_id, day, cutoff_minute) values ($1, '2026-12-10', 690), ($1, '2026-12-11', 690)`, [p.plantId]);
  return p.plantId as string;
}
const cutoff = async (plantId: string) => ((await raw(`select cutoff_minute from meal_settings where plant_id = $1`, [plantId]))[0] as { cutoff_minute: number }).cutoff_minute;
const days = async (plantId: string) => (await raw(`select day::text as day, cutoff_minute from meal_auto_days where plant_id = $1 order by day`, [plantId])) as { day: string; cutoff_minute: number }[];

test("0363 on 10.12 (Israel), even at 23:59: nothing changes — today stays 11:30", async () => {
  const p = await plant(690);
  await runAt("2026-12-10T21:59:00Z");
  assert.equal(await cutoff(p), 690);
  assert.deepEqual((await days(p)).map((d) => d.cutoff_minute), [690, 690]);
});

test("0363 on 11.12 (Israel, 00:01 is 22:01Z on 10.12): 690 → 660; the 11.12 automation row too; 10.12's row stays as history", async () => {
  const p = await plant(690);
  await runAt("2026-12-10T22:01:00Z");
  assert.equal(await cutoff(p), 660);
  assert.deepEqual(await days(p), [{ day: "2026-12-10", cutoff_minute: 690 }, { day: "2026-12-11", cutoff_minute: 660 }]);
  // twice = once
  await runAt("2026-12-11T05:00:00Z");
  assert.equal(await cutoff(p), 660);
});

test("0363 leaves any other closing alone (set by hand since)", async () => {
  const p = await plant(700);
  await runAt("2026-12-11T05:00:00Z");
  assert.equal(await cutoff(p), 700);
});
