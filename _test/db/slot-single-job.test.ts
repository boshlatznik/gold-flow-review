// בעלים 4.11: "שובץ ומיד נעלם - תקן את הבאג". שיבוץ שנתן לכל פקע גיליון משלה (193361 + 193362, 6 מקומות) החזיר אותן למסך הפתיחה,
// בלי התהליך והמאפיינים של האיחוד. עכשיו כל אחת היא פקע רגילה במסך השחרור.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(name: string) {
  const uid = `ss-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}
// a job number is never drawn twice in this file (CI 14.12: two random draws met, "מספר הפקע כבר קיים במפעל")
const usedNos = new Set<string>();
const order = async (itemCode: string, qty: number) => {
  let jobNo = "";
  do jobNo = String(700000 + Math.floor(Math.random() * 99999));
  while (usedNos.has(jobNo));
  usedNos.add(jobNo);
  return { id: must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode, description: "מוצר", qty, gross: qty, dueDate: "2036-12-01" })).id, jobNo };
};
const release = async () => must(await api.listRelease());
const waiting = async () => must(await api.listOpenOrders()).map((row) => row.id);

test("every job gets its own sheet (6,000 + 5,000 on 6 places): both stay on release as regular jobs, with sheets, places, the route and the sheet's attributes; the COMB stays in history", async () => {
  await plant("מפעל שיבוץ לגיליון שלם");
  const a = await order("WHOLE-A", 6000);
  const b = await order("WHOLE-B", 5000);
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b].map((row) => ({ orderId: row.id, qty: row === a ? 6000 : 5000, ups: 1 })) }));
  const detail = must(await api.getWo(merged.id));
  const afterFor = (itemCode: string) => (itemCode === "WHOLE-A" ? ["glue", "pack"] : ["pack"]);
  must(await api.saveRoute({ woId: merged.id, centers: ["print", "die"], parts: detail.parts.map((p) => ({ id: p.id, after: afterFor(p.itemCode) })) }));
  // מאפיין גיליון על האיחוד: צריך לעבור גם לפקע שלא ישבה על ההזמנה שלו
  const headOrder = ((await raw(`select order_id from work_orders where id = $1`, [merged.id]))[0] as { order_id: string }).order_id;
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ print: { note: "4 צבעים" } }), headOrder]);

  const res = must(await api.applySlotPlan({ woId: merged.id, slots: 6 }));
  assert.equal(res.plan.layouts.length, 2, "each on its own sheet");
  assert.ok(!res.combos.some((c) => c.includes("במסך הפתיחה")), res.combos.join(" · "));

  const rows = await release();
  assert.equal(rows.some((r) => r.id === merged.id), false, "the combination is gone from the list");
  const lineOf = (jobNo: string) => rows.find((r) => r.woNo === jobNo)!;
  assert.deepEqual([lineOf(a.jobNo).qty, lineOf(a.jobNo).perSheet, lineOf(a.jobNo).partCount], [1000, 6, 0]);
  assert.deepEqual([lineOf(b.jobNo).qty, lineOf(b.jobNo).perSheet, lineOf(b.jobNo).partCount], [834, 6, 0]);
  assert.deepEqual(lineOf(a.jobNo).centers, ["print", "die", "glue", "pack", "ship"], "the sheet's route, then its own");
  assert.deepEqual(lineOf(b.jobNo).centers, ["print", "die", "pack", "ship"]);
  const waitingNow = await waiting();
  assert.ok(!waitingNow.includes(a.id) && !waitingNow.includes(b.id), "not back on the open screen");

  const traits = (id: string) => raw(`select center_traits from orders where id = $1`, [id]) as Promise<{ center_traits: string }[]>;
  assert.equal(JSON.parse((await traits(a.id))[0]!.center_traits).print.note, "4 צבעים");
  assert.equal(JSON.parse((await traits(b.id))[0]!.center_traits).print.note, "4 צבעים", "the job that wasn't the sheet's head too");

  const head = (await raw(`select status, comb_code from work_orders where id = $1`, [merged.id]))[0] as { status: string; comb_code: string };
  assert.deepEqual([head.status, head.comb_code], ["cancelled", merged.code], "the COMB stays in history");

  // אפשר להמשיך: שחרור, והכמות ביחידות לפי הגיליונות
  must(await api.releaseWork([lineOf(a.jobNo).id]));
  const wo = must(await api.getWo(lineOf(a.jobNo).id));
  assert.deepEqual([wo.status, wo.qty, wo.perSheet], ["released", 1000, 6]);
});

test("one job alone, the others together: the sheet of two stays the combination, the third is a regular job next to it", async () => {
  await plant("מפעל פריסות");
  const rows = [await order("MIX-A", 12000), await order("MIX-B", 11000), await order("MIX-C", 900), await order("MIX-D", 800), await order("MIX-E", 300)];
  const qtys = [12000, 11000, 900, 800, 300];
  const merged = must(await api.mergeOrders({ name: "", parts: rows.map((row, i) => ({ orderId: row.id, qty: qtys[i]!, ups: 1 })) }));
  const res = must(await api.applySlotPlan({ woId: merged.id, slots: 8 }));
  const alone = res.plan.rows.filter((r) => res.plan.rows.filter((x) => x.layout === r.layout).length === 1);
  const list = await release();
  for (const r of alone) {
    const line = list.find((l) => l.woNo === r.label);
    assert.ok(line, `${r.label} is on release`);
    assert.deepEqual([line!.qty, line!.perSheet], [r.sheets, r.slots]);
  }
  const waitingNow = await waiting();
  for (const row of rows) assert.ok(!waitingNow.includes(row.id), `${row.jobNo} isn't back on the open screen`);
});

test("a two-sided combination: a job on its own sheet stays two-sided, with its side B", async () => {
  await plant("מפעל דו צדדי לגיליון");
  const a = await order("TWO-A", 6000);
  const b = await order("TWO-B", 5000);
  const merged = must(await api.mergeOrders({ name: "", twoSided: true, sideA: { woId: "", quoteId: "" }, sideB: { woId: "", quoteId: "" }, parts: [a, b].map((row) => ({ orderId: row.id, qty: row === a ? 6000 : 5000, ups: 1 })) }));
  const res = must(await api.applySlotPlan({ woId: merged.id, slots: 6 }));
  assert.equal(res.plan.layouts.length, 2);
  const list = await release();
  assert.equal(list.find((l) => l.woNo === a.jobNo)?.jobType, "דו צדדי");
  assert.ok(list.some((l) => l.woNo === `${a.jobNo}D`), "with its side B");
  assert.ok(list.some((l) => l.woNo === `${b.jobNo}D`));
  assert.equal(list.some((l) => l.woNo === `${merged.woNo}D`), false, "the combination's side B is gone with it");
});

test("a line cancelled in the order doesn't get a job from the plan, and says so", async () => {
  await plant("מפעל ביטול בשיבוץ");
  const a = await order("CAN-A", 6000);
  const b = await order("CAN-B", 5000);
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b].map((row) => ({ orderId: row.id, qty: row === a ? 6000 : 5000, ups: 1 })) }));
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'בדיקה' where id = $1`, [b.id]);
  const res = must(await api.applySlotPlan({ woId: merged.id, slots: 6 }));
  assert.ok(res.combos.includes(`פקע ${b.jobNo} בוטלה בהזמנה: יצאה מהאיחוד ולא חוזרת למסך הפתיחה`), res.combos.join(" · "));
  const list = await release();
  assert.equal(list.some((l) => l.woNo === b.jobNo), false);
  assert.ok(list.some((l) => l.woNo === a.jobNo));
});

test("two items, one of them cancelled in the order: nothing is assigned by itself, the manager decides", async () => {
  await plant("מפעל שיבוץ אוטומטי וביטול");
  const a = await order("AUTO-A", 4000);
  const b = await order("AUTO-B", 4000);
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b].map((row) => ({ orderId: row.id, qty: 4000, ups: 1 })) }));
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'בדיקה' where id = $1`, [b.id]);
  const res = await api.applySlotPlan({ woId: merged.id, slots: 4, oneLayout: true, auto: true });
  assert.equal(res.ok, false, "the automatic assignment refuses");
  assert.match(res.ok ? "" : res.error, new RegExp(b.jobNo));
  const row = (await raw<{ sheet_plan: string | null; status: string }>(`select sheet_plan, status from work_orders where id = $1`, [merged.id]))[0];
  assert.deepEqual([row?.status, row?.sheet_plan ?? ""], ["draft", ""], "the combination is as it was");
  must(await api.applySlotPlan({ woId: merged.id, slots: 4 }));
});
