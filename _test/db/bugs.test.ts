// בדיקות לבאגים שנמצאו בסקירת הקוד. כל בדיקה כאן נכשלה לפני התיקון ועוברת אחריו.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { releasePreviewQty } from "@/lib/mes/rules/release-qty";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 200)}`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

let seq = 0;
async function newPlant() {
  const uid = `bug${++seq}-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל באגים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל באגים" }));
}
let jobSeq = 800000;
async function newDraft(qty = 3000, centers = ["print", "die", "glue"]) {
  const jobNo = String(++jobSeq);
  const { id: orderId } = must(
    await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח באגים", itemCode: `IT-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: "2026-12-01" }),
  );
  const { id } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId: id, centers }));
  return { woId: id, orderId, jobNo };
}

// ───────── באג 1: שתי תעודות במקביל יכלו להוציא יותר ממה שיש במחסן
test("bug: two parallel delivery notes cannot take more than the warehouse holds", async () => {
  const p = await newPlant();
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  const available = must(await api.listShipCandidates()).find((c) => c.id === ord.id)!.qty;
  const take = Math.floor(available * 0.6);
  // טיוטות לא לוקחות מהמחסן — הכמות יוצאת בהנפקה. שתי הנפקות במקביל: רק אחת עוברת
  const d1 = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: take }] }));
  const d2 = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: take }] }));
  const both = await Promise.all([api.issueDelivery(d1.id), api.issueDelivery(d2.id)]);
  assert.equal(both.filter((r) => r.ok).length, 1, "only one note may take the stock");
  const taken = ((await raw(`select coalesce(sum(qty), 0)::int as n from delivery_stock_moves where order_id = $1`, [ord.id]))[0] as any).n;
  assert.ok(taken <= available, `taken ${taken} > available ${available}`);
});

// ───────── באג 2: ניתוב שנכשל באמצע השאיר פקע בלי שלבים
test("bug: a failed route save leaves the previous route intact", async () => {
  await newPlant();
  const job = await newDraft(1000, ["print", "die"]);
  const before = await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [job.woId]);
  await raw(`create or replace function _fail_rs() returns trigger language plpgsql as $$ begin if new.center_id = 'glue' then raise exception 'injected'; end if; return new; end $$`);
  await raw(`create trigger _fail_rs before insert on route_steps for each row execute function _fail_rs()`);
  try {
    fails(await api.saveRoute({ woId: job.woId, centers: ["print", "glue"] }));
  } finally {
    await raw(`drop trigger _fail_rs on route_steps`);
  }
  const after = await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [job.woId]);
  assert.deepEqual(after, before, "route must roll back");
});

// ───────── באג 3: איחוד (קומבינציה ממסך הפתיחה) שנכשל באמצע מחק את הפקעות המקוריות
test("bug: a failed combination keeps the original draft jobs", async () => {
  const p = await newPlant();
  const a = await newDraft(1000);
  const b = await newDraft(500);
  await raw(`create or replace function _fail_wp() returns trigger language plpgsql as $$ begin raise exception 'injected'; end $$`);
  await raw(`create trigger _fail_wp before insert on wo_parts for each row execute function _fail_wp()`);
  try {
    fails(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.orderId, qty: 1000, ups: 2 }, { orderId: b.orderId, qty: 500, ups: 1 }] }));
  } finally {
    await raw(`drop trigger _fail_wp on wo_parts`);
  }
  const left = await raw(`select wo_no, status from work_orders where plant_id = $1 and wo_no in ($2, $3) order by wo_no`, [p.plantId, a.jobNo, b.jobNo]);
  assert.deepEqual(left.map((r: any) => r.status), ["draft", "draft"], JSON.stringify(left));
  assert.equal(((await raw(`select count(*)::int as n from work_orders where plant_id = $1 and sheet_ups > 0`, [p.plantId]))[0] as any).n, 0);
});

// ───────── באג 4: מסך השחרור הציג כמות לייצור שונה ממה שנשמר
test("bug: the release screen shows the production quantity that is actually saved", async () => {
  await newPlant();
  const { releasePreviewQty } = await import("@/lib/mes/rules/release-qty");
  // פקע רגילה: הקלדה ידנית של כמות
  const job = await newDraft(5000, ["print", "pack"]);
  let line = must(await api.listRelease()).find((r) => r.id === job.woId)!;
  const shown = releasePreviewQty(line, "1", "6000");
  must(await api.saveReleaseLine({ woId: job.woId, qty: 6000, perSheet: 1 }));
  line = must(await api.listRelease()).find((r) => r.id === job.woId)!;
  assert.equal(shown, line.qty, "manual qty: shown = saved");

  // קומבינציה: "יח׳ בגליון" הוא סך הגיליון לפי ההרכב (2:1). שינוי ל־6 (4:2) — מה שמוצג הוא מה שנשמר
  const a = await newDraft(1000, ["print", "die"]);
  const b = await newDraft(500, ["print", "die"]);
  const merged = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.orderId, qty: 1000, ups: 2 }, { orderId: b.orderId, qty: 500, ups: 1 }] }));
  const combo = must(await api.listRelease()).find((r) => r.id === merged.id)!;
  const shownCombo = releasePreviewQty(combo, "6", String(1));
  must(await api.saveReleaseLine({ woId: merged.id, qty: 1, perSheet: 6 }));
  const saved = must(await api.listRelease()).find((r) => r.id === merged.id)!;
  assert.equal(shownCombo, saved.qty, "combo: shown = saved");
});

// ───────── באג 5: סיום שלב שנכשל ברישום התנועה השאיר את הפקע מקודמת בלי תנועה לביטול
test("bug: a failed step finish leaves the job where it was", async () => {
  const p = await newPlant();
  const job = await newDraft(1000, ["print", "die"]);
  must(await api.releaseWork([job.woId]));
  must(await api.startSetup({ woId: job.woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(job.woId));
  await raw(`create or replace function _fail_fin() returns trigger language plpgsql as $$ begin if new.kind = 'finish' then raise exception 'injected'; end if; return new; end $$`);
  await raw(`create trigger _fail_fin before insert on movements for each row execute function _fail_fin()`);
  try {
    fails(await api.finishStep({ woId: job.woId, good: 1000, scrap: 0 }));
  } finally {
    await raw(`drop trigger _fail_fin on movements`);
  }
  const steps = await raw(`select center_id, status from route_steps where work_order_id = $1 order by seq`, [job.woId]);
  assert.deepEqual(steps.map((s: any) => s.status), ["active", "pending", "pending"], JSON.stringify(steps));
  const run = (await raw(`select phase from runs where work_order_id = $1`, [job.woId]))[0] as any;
  assert.equal(run.phase, "run");
});

// ───────── באג 6: במסך השחרור "יח' בגליון" בפקע מאוחדת לא עדכן את "כ.בפקע", והשמירה פירשה אותו ככמות לכל סוג
test("bug: combination units per sheet follow the sheet composition on screen and when saved", async () => {
  await newPlant();
  const a = await newDraft(9000, ["print", "die"]);
  const b = await newDraft(2000, ["print", "die"]);
  // על הגיליון: 3 מסוג א׳, 1 מסוג ב׳
  const merged = must(await api.mergeOrders({ name: "קומבו 3:1", parts: [{ orderId: a.orderId, qty: 9000, ups: 3 }, { orderId: b.orderId, qty: 2000, ups: 1 }] }));
  let line = must(await api.listRelease()).find((r) => r.id === merged.id)!;
  assert.equal(line.perSheet, 4, "units per sheet = the whole sheet (3 + 1)");
  assert.deepEqual(line.parts.map((p) => p.ups), [3, 1]);
  // המסך: 8 יח' בגליון (6:2) → 1,500 גיליונות
  const shown = releasePreviewQty(line, "8", "1");
  assert.equal(shown, 1500);
  must(await api.saveReleaseLine({ woId: merged.id, qty: 1, perSheet: 8 }));
  line = must(await api.listRelease()).find((r) => r.id === merged.id)!;
  assert.equal(line.qty, shown, "after refresh: כ.בפקע = what the screen showed");
  assert.equal(line.perSheet, 8);
  const parts = await raw(`select p.ups, p.qty, w.qty as child_qty from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1 order by p.item_code`, [merged.id]);
  assert.deepEqual(parts.map((r: any) => `${r.ups}:${r.qty}:${r.child_qty}`), ["6:9000:9000", "2:3000:3000"], "composition kept 3:1; ב shows its excess");
  // ערך שלא תואם להרכב לא נשמר
  fails(await api.saveReleaseLine({ woId: merged.id, qty: 1, perSheet: 5 }), /3:1/);
  line = must(await api.listRelease()).find((r) => r.id === merged.id)!;
  assert.equal(line.perSheet, 8);
  assert.equal(line.qty, 1500);
});
