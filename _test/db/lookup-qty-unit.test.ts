/**
 * רשימת הפקעות בשאילתא (הבעלים 1.12.2026, "…ק וקליה 2021", X3050 במה למזוודה, 26/00147): "עכשיו בשטאנץ 1,900 יח׳" — הכמות בשלב הזה בגיליונות
 * (qty_in_sheets דלוק, השטאנץ עוד לא נסגר), והכרטיס ברשימה כתב "יח׳" קבוע. אותו כלל כמו כרטיס הפקע (jobQtyUnit): עד השטאנץ גיליונות,
 * אחרי שהשטאנץ דווח ביחידות. הערה: הכמות אחרי השטאנץ נכתבת ביחידות אבל qty_in_sheets נשאר דלוק (PR #281), אז הסימון לבדו לא מספיק.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function jobAt(plantName: string, woNo: string, dieStatus: "active" | "done", qty: number, withDieReport: boolean) {
  const uid = `lq-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל בדיקה", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName }));
  const wo = (await raw(`select id, order_id from work_orders where plant_id = $1 order by wo_no limit 1`, [p.plantId]))[0] as { id: string; order_id: string };
  await raw(`delete from route_steps where work_order_id = $1`, [wo.id]);
  const ids: Record<string, string> = {};
  const route: [string, string][] = dieStatus === "active"
    ? [["paper", "done"], ["die", "active"], ["glue", "pending"], ["ship", "pending"]]
    : [["paper", "done"], ["die", "done"], ["glue", "active"], ["ship", "pending"]];
  for (const [i, [center, status]] of route.entries()) {
    ids[center] = crypto.randomUUID();
    await raw(`insert into route_steps (id, work_order_id, center_id, seq, status) values ($1, $2, $3, $4, $5)`, [ids[center], wo.id, center, i + 1, status]);
  }
  await raw(`update orders set per_sheet = 2 where id = $1`, [wo.order_id]);
  await raw(`update work_orders set wo_no = $2, qty = $3, gross_qty = $3, qty_in_sheets = true, sheet_ups = 0 where id = $1`, [wo.id, woNo, qty]);
  if (withDieReport) {
    const machine = (await raw(`select id from machines where plant_id = $1 limit 1`, [p.plantId]))[0] as { id: string };
    await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at, finished_at) values ($1, $2, $3, $4, $5, $6, 'done', $7, now(), now())`, [crypto.randomUUID(), p.plantId, wo.id, ids.die, machine.id, uid, qty / 2]);
  }
  return { woNo, uid };
}

test("list card: a job at the die with qty_in_sheets shows sheets and ≈ units (X3050, 1,900 sheets × 2)", async () => {
  const { woNo, uid } = await jobAt("מפעל רשימה גיליונות", "1003777", "active", 1900, false);
  asUser(uid);
  const row = must(await api.searchJobs({ q: woNo })).rows.find((r) => r.woNo === woNo)!;
  assert.equal(row.qty, 1900);
  assert.equal(row.unit, "sheets", "before the die the quantity is sheets, not units");
  assert.equal(row.perSheet, 2);
});

test("list card: past the die (flag still on, quantity written in units) shows units — a sibling card stays '3,400 יח׳'", async () => {
  const { woNo, uid } = await jobAt("מפעל רשימה יחידות", "1003778", "done", 3400, true);
  asUser(uid);
  const row = must(await api.searchJobs({ q: woNo })).rows.find((r) => r.woNo === woNo)!;
  assert.equal(row.qty, 3400);
  assert.equal(row.unit, "units");
});

test("list card: a job that never held sheets has unit units", async () => {
  const uid = `lq-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל בדיקה", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל רשימה רגיל" }));
  const wo = (await raw(`select wo_no from work_orders where plant_id = $1 order by wo_no limit 1`, [p.plantId]))[0] as { wo_no: string };
  await raw(`update work_orders set qty_in_sheets = false, sheet_ups = 0 where plant_id = $1`, [p.plantId]);
  const row = must(await api.searchJobs({ q: wo.wo_no })).rows.find((r) => r.woNo === wo.wo_no)!;
  assert.equal(row.unit ?? "units", "units");
});
