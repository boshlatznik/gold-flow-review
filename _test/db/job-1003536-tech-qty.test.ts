/**
 * 1003536 (בעלים 1.12.2026: "הדף טכני לא נכון הכמות רשומה היא כפולה!!"): פקע בן, אר-אל אריזות, 17201 מארז לבאו לבן א-900.
 * נייר → שטאנץ → הדבקה → ממתין למשלוח, 2 יח׳ במבלט. השטאנץ יצא 4,700 גיליונות, ושם הכמות נכתבה ביחידות (9,400),
 * אבל qty_in_sheets נשאר דלוק. הכרטיס הראה 9,400 יח׳ (≈4,700 גל׳); הדף הטכני הראה 18,800 / 9,400 גיליונות / 21 קרטונים.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { getTechSheet } from "@/lib/mes/api/tech-sheet";
import { asOfNow, plannedUnits, sheetsToPull, type TechLine } from "@/lib/mes/rules/tech-sheet";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("rule: past the die the quantity is units even with the sheets flag on; before the die it stays sheets", () => {
  const steps = [
    { id: "s1", centerId: "paper", seq: 1, status: "done" },
    { id: "s2", centerId: "die", seq: 2, status: "done" },
    { id: "s3", centerId: "glue", seq: 3, status: "active" },
  ];
  const w = { qty: 9400, grossQty: 9400, sheetUps: 0, perSheet: 2, qtyInSheets: true, sheetCut: 1, cutStepId: null, parts: [] as { qty: number }[], steps };
  const now = asOfNow(w, [{ seq: 2, good: 4700, scrap: 0 }]);
  assert.equal(sheetsToPull(now), 4700);
  assert.equal(plannedUnits(now), 9400);
  // השטאנץ עוד לא דווח: 9,400 גיליונות × 2
  const before = asOfNow({ ...w, steps: steps.map((s) => (s.centerId === "die" ? { ...s, status: "pending" } : s)) }, []);
  assert.equal(sheetsToPull(before), 9400);
  assert.equal(plannedUnits(before), 18800);
  // בן של גיליון (הדבקה ← משלוח): כבר ביחידות
  const kid = asOfNow({ ...w, steps: [{ id: "g", centerId: "glue", seq: 1, status: "active" }] }, []);
  assert.equal(plannedUnits(kid), 9400);
});

test("1003536 from the database: a child job past the die, 2 per die — 9,400 units, 4,700 sheets, 11 cartons (10×900 + 1×400)", async () => {
  const uid = `ts-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל בדיקה", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 1003536" }));
  const wo = (await raw(`select id, order_id from work_orders where plant_id = $1 order by wo_no limit 1`, [p.plantId]))[0] as { id: string; order_id: string };
  await raw(`delete from route_steps where work_order_id = $1`, [wo.id]);
  const ids: Record<string, string> = {};
  for (const [i, [center, status]] of ([["paper", "done"], ["die", "done"], ["glue", "active"], ["ship", "pending"]] as const).entries()) {
    ids[center] = crypto.randomUUID();
    await raw(`insert into route_steps (id, work_order_id, center_id, seq, status) values ($1, $2, $3, $4, $5)`, [ids[center], wo.id, center, i + 1, status]);
  }
  const traits = { paper: { material: "דופלקס גב לבן", gsm: "320", sheetSize: "230X330" }, die: { dot: "DOT 165443" }, pack: { carton: "N", perCarton: "900" } };
  await raw(`update orders set center_traits = $2, per_sheet = 2, qty_ordered = 9000 where id = $1`, [wo.order_id, JSON.stringify(traits)]);
  // מה שהשטאנץ כתב: 4,700 גיליונות × 2 = 9,400 יח׳, והסימון נשאר
  await raw(`update work_orders set wo_no = '1003536', qty = 9400, gross_qty = 9400, qty_in_sheets = true, linked = '1003535', sheet_ups = 0 where id = $1`, [wo.id]);
  const machine = (await raw(`select id from machines where plant_id = $1 limit 1`, [p.plantId]))[0] as { id: string };
  await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at, finished_at) values ($1, $2, $3, $4, $5, $6, 'done', 4700, now(), now())`, [crypto.randomUUID(), p.plantId, wo.id, ids.die, machine.id, uid]);
  const before = (await raw(`select qty, gross_qty, qty_in_sheets from work_orders where id = $1`, [wo.id]))[0];

  const sheet = must(await getTechSheet(wo.id));
  const key = (k: string) => sheet.keys.find((x) => x.k === k)?.v;
  assert.equal(sheet.tag, "פקע בן");
  assert.equal(key("כמות"), "9,400", "units, not 18,800");
  assert.equal(key("גיליונות"), "4,700", "sheets, not 9,400");
  assert.equal(key("יח׳ במבלט"), "2");
  const carton = sheet.rows.find((r) => r.label === "קרטון מאסטר") as TechLine;
  assert.equal(carton.s[0]!.v, "11 קרטונים", "not 21");
  assert.ok(carton.s.some((s) => s.v.includes("10×900") && s.v.includes("1×400")), JSON.stringify(carton.s));
  const paper = sheet.rows.find((r) => r.label === "נייר") as TechLine;
  assert.ok(JSON.stringify(paper).includes("4,700"), JSON.stringify(paper));
  assert.ok(!JSON.stringify(sheet).includes("18,800") && !JSON.stringify(sheet).includes("9,400 גיליונות"), "nothing doubled");
  assert.deepEqual((await raw(`select qty, gross_qty, qty_in_sheets from work_orders where id = $1`, [wo.id]))[0], before, "a print changes nothing");

  // the read-only query for the CTO (scripts/db-read/job-1003536-qty.sql) parses and lists this job with what the sheet showed
  const query = readFileSync("scripts/db-read/job-1003536-qty.sql", "utf8");
  const found = (await raw(query)) as { which: string; wo_no: string; sheet_showed_units: string; correct_sheets: string }[];
  const mine = found.find((r) => r.which === "job");
  assert.ok(mine, JSON.stringify(found));
  assert.deepEqual([Number(mine.sheet_showed_units), Number(mine.correct_sheets)], [18800, 4700]);
});

test("1003536 at an outside gluer: the subcontract draft line takes 9,400 units (or 4,700 sheets), not 18,800 / 9,400", async () => {
  const uid = `ts-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל בדיקה", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 1003536 ספק" }));
  const wo = (await raw(`select id, order_id from work_orders where plant_id = $1 order by wo_no limit 1`, [p.plantId]))[0] as { id: string; order_id: string };
  await raw(`delete from route_steps where work_order_id = $1`, [wo.id]);
  const ids: Record<string, string> = {};
  for (const [i, [center, status]] of ([["paper", "done"], ["die", "done"], ["glue", "active"], ["ship", "pending"]] as const).entries()) {
    ids[center] = crypto.randomUUID();
    await raw(`insert into route_steps (id, work_order_id, center_id, seq, status) values ($1, $2, $3, $4, $5)`, [ids[center], wo.id, center, i + 1, status]);
  }
  await raw(`update orders set per_sheet = 2 where id = $1`, [wo.order_id]);
  await raw(`update work_orders set qty = 9400, gross_qty = 9400, qty_in_sheets = true, linked = '1003535', sheet_ups = 0 where id = $1`, [wo.id]);
  const machine = (await raw(`select id from machines where plant_id = $1 limit 1`, [p.plantId]))[0] as { id: string };
  await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at, finished_at) values ($1, $2, $3, $4, $5, $6, 'done', 4700, now(), now())`, [crypto.randomUUID(), p.plantId, wo.id, ids.die, machine.id, uid]);
  const partner = crypto.randomUUID();
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'מדביק', 'supplier')`, [partner, p.plantId]);
  const sub = await import("@/modules/purchasing/server/subcontract.server");
  const sql = await getSql();
  for (const [basis, want] of [["unit", 9400], ["sheet", 4700]] as const) {
    await raw(`delete from purchase_subcontract_prices where plant_id = $1`, [p.plantId]);
    await raw(`insert into purchase_subcontract_prices (id, plant_id, partner_id, center_id, supplier_key, supplier_name, item_key, item_name, basis, price) values ($1, $2, $3, 'glue', '30009', 'מדביק', 'SRV-GLUE', 'הדבקה', $4, 0.05)`, [crypto.randomUUID(), p.plantId, partner, basis]);
    await raw(`delete from purchase_subcontract_jobs where plant_id = $1`, [p.plantId]);
    const r = await sub.subcontractLineFor(sql, p.plantId, { woId: wo.id, stepId: ids.glue!, centerId: "glue", partnerId: partner });
    assert.equal(r.result, "added", basis);
    const line = (await raw(`select qty from purchase_lines where id = $1`, [r.lineId]))[0] as { qty: string };
    assert.equal(Number(line.qty), want, basis);
  }
});
