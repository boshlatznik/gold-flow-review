// מחסן סופרמרקט, שלב ב׳ (בעלים 22.11.2026): משיכות FIFO, ליקוט קרטונים, תקרת התעודה, סטטוס לפי התעודה, מסך המלאי, הצעות ו־CSV.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as box from "@/lib/mes/box-api";
import { waitingJobs } from "@/lib/mes/dispatch.server";
import { waitingPallets } from "@/lib/mes/driver-load.server";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { freeQty } from "@/lib/mes/stock-calloff.server";
import { stockCsv, suggestStockMode } from "@/lib/mes/stock-mode.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const fails = (r: R<unknown>, re: RegExp) => {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
};

async function plant() {
  const uid = `sc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל מחסן", `${uid}@x.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל סופרמרקט ב" }));
  return { owner: uid, plantId: p.plantId };
}
let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
/** הזמנה עם משטח לכל כמות (בממתין למשלוח), וקרטונים של 100. mode: stock = מועבר לסופרמרקט */
async function order(p: { plantId: string }, o: { customer?: string; item?: string; pallets: number[]; stock?: boolean; qtyOrdered?: number; dueDate?: string; labels?: boolean | number; unitPrice?: string }) {
  const jobNo = freshJobNo(660000, 20000);
  const total = o.pallets.reduce((a, b) => a + b, 0);
  const item = o.item ?? "SM-ITEM";
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: o.customer ?? "לקוח סופרמרקט", itemCode: item, description: "קופסה", qty: o.qtyOrdered ?? total, price: 2, dueDate: o.dueDate ?? israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${p.plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  if (o.labels) must(await box.createBoxLabels({ woId, totalQty: total, unitsPerBox: typeof o.labels === "number" ? o.labels : 100, spool: false } as never));
  if (o.unitPrice) await raw(`update orders set spec = $2 where id = $1`, [orderId, JSON.stringify({ unitPrice: o.unitPrice })]);
  const palletNos: string[] = [];
  for (const q of o.pallets) palletNos.push((must(await createPallet({ woId, qty: q, print: false } as never)) as { destWoNo: string }).destWoNo);
  if (o.stock) must(await api.setSupplyMode({ orderId, mode: "stock" } as never));
  const ids = ((await raw(`select id, wo_no from work_orders where plant_id = $1 and wo_no = any($2::text[])`, [p.plantId, palletNos])) as { id: string; wo_no: string }[]).sort((a, b) => palletNos.indexOf(a.wo_no) - palletNos.indexOf(b.wo_no));
  return { orderId, woId, jobNo, palletNos, palletIds: ids.map((r) => r.id), item };
}
const driverSees = async (plantId: string, orderNo: string) => (await waitingPallets({ plant_id: plantId } as never)).filter((r) => r.orderNo === orderNo).map((r) => r.woNo);
const jobsOf = async (plantId: string, orderId: string) => (await waitingJobs(await getSql(), plantId)).find((j) => j.orderId === orderId);
const calloffs = async (plantId: string) => (await raw(`select id, status, delivery_id, shipped_qty, qty from stock_calloffs where plant_id = $1 order by created_at`, [plantId])) as { id: string; status: string; delivery_id: string | null; shipped_qty: number; qty: number }[];

test("a call-off takes the oldest whole pallets first; those pallets (and only those) become day-to-day; too much is refused with what is left", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [12000, 12000, 12000], stock: true });
  assert.equal((await driverSees(p.plantId, `PO-${a.jobNo}`)).length, 0, "nothing is day-to-day before a call-off");
  fails(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 40000, needBy: "", customerRef: "" } as never), /עד 36,000/);
  const made = must(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 30000, needBy: "", customerRef: "קריאה 17" } as never));
  assert.equal(made.collected, 24000, "two whole pallets");
  assert.equal(made.toCut, 6000, "the rest is cut from the third by cartons");
  const line = ((await raw(`select qty, wo_ids from stock_calloff_lines where plant_id = $1`, [p.plantId])) as { qty: number; wo_ids: string[] }[]).find((l) => l.wo_ids.length === 2)!;
  assert.deepEqual(line.wo_ids, [a.palletIds[0], a.palletIds[1]], "oldest first");
  assert.deepEqual((await driverSees(p.plantId, `PO-${a.jobNo}`)).sort(), [a.palletNos[0], a.palletNos[1]].sort());
  assert.equal((await jobsOf(p.plantId, a.orderId))?.pallets.length, 2, "the truck plan counts the two collected pallets, not three");
  // מה שהובטח לא נמשך פעמיים
  fails(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 7000, needBy: "", customerRef: "" } as never), /עד 6,000/);
  // ביטול משיכה פתוחה מחזיר את המשטחים לסופרמרקט
  must(await api.cancelCalloff({ id: made.id, reason: "הלקוח ביטל" } as never));
  assert.equal((await driverSees(p.plantId, `PO-${a.jobNo}`)).length, 0);
  assert.equal(((await raw(`select count(*)::int as n from delivery_actions where plant_id = $1 and action in ('createCalloff', 'cancelCalloff')`, [p.plantId]))[0] as any).n, 2, "the creation and the cancellation are logged (the refusals are not)");
});

test("the delivery is capped at what was collected, becomes 'noted' on issue and returns to 'open' when the note is cancelled; the office list shows only the collected quantity", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [5000, 5000], stock: true });
  must(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 5000, needBy: "", customerRef: "" } as never));
  const cand = must(await api.listShipCandidates()).find((c) => c.id === a.orderId)!;
  assert.equal(cand.limit, 5000, "the 'not issued' row carries only the call-off quantity");
  assert.equal(cand.bucket, "ready");
  fails(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 6000 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never) as never, /רק מה שנאסף/);
  const doc = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 5000 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  must(await api.issueDelivery({ id: doc.id } as never));
  const [noted] = await calloffs(p.plantId);
  assert.equal(noted!.status, "noted");
  assert.equal(noted!.delivery_id, doc.id);
  assert.equal(Number(noted!.shipped_qty), 5000);
  must(await api.cancelDelivery({ id: doc.id, reason: "טעות בכתובת" } as never));
  assert.equal((await calloffs(p.plantId))[0]!.status, "open", "cancelling the note reopens the call-off");
  assert.deepEqual(await driverSees(p.plantId, `PO-${a.jobNo}`), [a.palletNos[0]], "the collected pallet is back, the other stays in the supermarket");
});

test("cartons of a supermarket order: accepted without a call-off; with an office call-off they are scanned up to it, the cut part joins it, and the note marks it 'noted' with the carton quantity", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [1000], stock: true, labels: true });
  const codes = ((await raw(`select code from box_labels where work_order_id = $1 order by box_no`, [a.woId])) as { code: string }[]).map((r) => r.code);
  const qr = (code: string) => `קוד: ${code}\nפקע: 1 | מק״ט: X\nכמות: 100 | מיכל 1/10 | 100 יח׳ במיכל`;
  // LOGIX-PARTIAL (הבעלים 30.11): בלי משיכה מהמשרד הקרטון מתקבל (המחסנאי מושך בהנפקה). כאן מוציאים אותו, ובודקים את הדרך עם משיכה
  must((await api.scanCarton({ code: qr(codes[0]!) } as never)) as R<unknown>);
  const firstBox = (await raw(`select id from box_labels where code = $1`, [codes[0]]))[0] as { id: string };
  must((await api.removeScanCarton({ boxId: firstBox.id } as never)) as R<unknown>);
  must(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 300, needBy: "", customerRef: "" } as never));
  for (const c of codes.slice(0, 3)) must((await api.scanCarton({ code: qr(c) } as never)) as R<unknown>);
  fails((await api.scanCarton({ code: qr(codes[3]!) } as never)) as R<unknown>, /אין משיכה פתוחה עם יתרה/);
  const draft = (await raw(`select id from ship_scans where plant_id = $1 and mode = 'cartons'`, [p.plantId]))[0] as { id: string };
  const done = must(await api.confirmScanDraft({ scanId: draft.id, weights: { [a.item]: 5 } } as never)) as { kind: string; deliveryId: string };
  assert.equal(done.kind, "done");
  const lines = (await raw(`select wo_ids from stock_calloff_lines where plant_id = $1`, [p.plantId])) as { wo_ids: string[] }[];
  assert.equal(lines[0]!.wo_ids.length, 1, "the cut sub-pallet was added to the call-off");
  const cut = (await raw(`select wo_no, qty from work_orders where id = $1`, [lines[0]!.wo_ids[0]]))[0] as { wo_no: string; qty: number };
  assert.match(cut.wo_no, /\/1$/);
  assert.equal(Number(cut.qty), 300);
  const [c] = await calloffs(p.plantId);
  assert.equal(c!.status, "noted");
  assert.equal(c!.delivery_id, done.deliveryId);
  assert.equal(Number(c!.shipped_qty), 300);
  // המשטח שנחתך נשאר בסופרמרקט עם מה שנותר, באותו מקום
  const left = (await raw(`select qty, fg_location from work_orders where id = $1`, [a.palletIds[0]])) as { qty: number; fg_location: string }[];
  assert.equal(Number(left[0]!.qty) + 0, 700);
  assert.equal(left[0]!.fg_location, "תוצג");
});

test("moving to the supermarket proposes the location 'תוצג'; the screen groups by customer + item with stock, pallets, places, open call-offs and the surplus tag; a location can be changed", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [600, 400], stock: true, qtyOrdered: 1000, unitPrice: "2" });
  const places = (await raw(`select fg_location from work_orders where id = any($1::text[])`, [a.palletIds])) as { fg_location: string }[];
  assert.deepEqual(places.map((r) => r.fg_location), ["תוצג", "תוצג"]);
  must(await api.setPalletLocation({ woNo: a.palletNos[0], place: "גזיבו כחול" } as never));
  must(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 600, needBy: "", customerRef: "" } as never));
  const view = must(await api.stockView());
  const row = view.rows.find((r) => r.itemCode === a.item)!;
  assert.equal(row.onHand, 1000);
  assert.equal(row.pallets, 2);
  assert.deepEqual(row.locations.map((l) => `${l.place}×${l.n}`).sort(), ["גזיבו כחול×1", "תוצג×1"]);
  assert.equal(row.openCalloffs, 600);
  assert.equal(row.ageBucket, "0-30");
  assert.equal(row.value, 2000, "1000 units at the order price 2");
  assert.equal(row.surplus, 0);
  assert.equal(view.calloffs[0]!.collected, 600);
  // שם מקום למשטח שלא בסופרמרקט נדחה
  fails(await api.setPalletLocation({ woNo: "999999/9", place: "x" } as never), /לא נמצא/);
  // CSV: כותרת, BOM, שורה להזמנה, ותא שמתחיל ב־= לא מופעל כנוסחה
  const csv = stockCsv([{ ...row, customer: "=cmd", orders: [{ id: "x", jobNo: "J1", available: 5, surplus: 5 }] }]);
  assert.ok(csv.startsWith("﻿customer,item,job,pallets,location,qty,age_days,unit_price,value,last_pull,surplus"));
  assert.ok(csv.includes(`"'=cmd"`), "formula injection is neutralised");
  assert.ok(csv.includes(",5\r\n"), "the surplus quantity is in the last column");
});

test("suggestions: two signs make one (a big order with a program), nothing changes without a click, accept moves it to the supermarket, dismissed does not come back, and the night job only writes suggestions", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [8000, 8000, 8000], customer: "לקוח הצעות", item: "SG-1" });
  const sql = await getSql();
  assert.equal((await suggestStockMode(sql, p.plantId, israelYmd())).suggested, 0, "B alone (3 pallets) is one sign");
  must(await api.saveStockProgram({ customer: "לקוח הצעות", itemCode: "SG-1", minQty: 0, targetQty: 0, leadDays: 14 } as never));
  assert.equal((await suggestStockMode(sql, p.plantId, israelYmd())).suggested, 1, "B + R");
  assert.equal(((await raw(`select supply_mode from orders where id = $1`, [a.orderId]))[0] as any).supply_mode, "mto", "a suggestion changes nothing");
  assert.equal((await suggestStockMode(sql, p.plantId, israelYmd())).suggested, 0, "one pending suggestion per order");
  const view = must(await api.stockView());
  assert.equal(view.suggestions.length, 1);
  assert.deepEqual(view.suggestions[0]!.codes.sort(), ["B", "R"]);
  const dismissed = must(await api.decideSuggestions({ id: view.suggestions[0]!.id, customer: "", accept: false } as never));
  assert.deepEqual(dismissed, { accepted: 0, dismissed: 1, blocked: [] });
  assert.equal((await suggestStockMode(sql, p.plantId, israelYmd())).suggested, 0, "dismissed: quiet for 30 days");
  // אחרי 31 יום חוזרת
  await raw(`update stock_mode_suggestions set decided_at = now() - interval '31 days' where order_id = $1`, [a.orderId]);
  assert.equal((await suggestStockMode(sql, p.plantId, israelYmd())).suggested, 1);
  const again = must(await api.stockView()).suggestions[0]!;
  const accepted = must(await api.decideSuggestions({ id: "", customer: "לקוח הצעות", accept: true } as never));
  assert.equal(accepted.accepted, 1);
  const o = (await raw(`select supply_mode, supply_mode_source from orders where id = $1`, [a.orderId]))[0] as { supply_mode: string; supply_mode_source: string };
  assert.deepEqual(o, { supply_mode: "stock", supply_mode_source: "suggestion" });
  assert.equal(again.orderId, a.orderId);
  assert.equal(must(await api.stockCounts()).rows, 1);
});

test("a suggestion that is blocked (a truck plan) stays open with the reason", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [9000, 9000, 9000], customer: "לקוח חסום", item: "SG-2" });
  must(await api.saveStockProgram({ customer: "לקוח חסום", itemCode: "SG-2", minQty: 0, targetQty: 0, leadDays: 14 } as never));
  await suggestStockMode(await getSql(), p.plantId, israelYmd());
  const device = crypto.randomUUID();
  await raw(`insert into driver_devices (id, plant_id, name, created_by) values ($1, $2, 'משאית 3', 'x')`, [device, p.plantId]);
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id) values ($1, $2::date, $3, $4)`, [p.plantId, israelYmd(), a.orderId, device]);
  const r = must(await api.decideSuggestions({ id: "", customer: "לקוח חסום", accept: true } as never));
  assert.equal(r.accepted, 0);
  assert.match(r.blocked[0]!, /משאית 3/);
  assert.equal(must(await api.stockView()).suggestions.length, 1, "still pending");
});

test("only a manager sees or changes the supermarket: a worker is refused; the night job and the stock files load the server modules inside handlers", async () => {
  const p = await plant();
  await order(p, { pallets: [100], stock: true });
  must(await api.createOperator({ name: "עובד סופרמרקט ב", username: `w${crypto.randomUUID().slice(0, 6)}`, password: "1234", role: "operator", machineIds: [`${p.plantId}-pack`] } as never));
  const worker = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = 'עובד סופרמרקט ב' and m.plant_id = $1`, [p.plantId]))[0] as any).user_id as string;
  asUser(worker);
  fails((await api.stockView()) as R<unknown>, /מנהל/);
  fails((await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: "SM-ITEM", qty: 10, needBy: "", customerRef: "" } as never)) as R<unknown>, /מנהל/);
  fails((await api.decideSuggestions({ id: "x", customer: "", accept: true } as never)) as R<unknown>, /מנהל/);
  for (const f of ["src/lib/mes/api/stock-calloff.ts", "src/lib/mes/api/delivery.ts", "src/lib/mes/api/delivery-desk.ts", "src/lib/mes/api/ship-scan.ts", "src/lib/mes/api/ship-cartons.ts", "src/lib/mes/control-api.ts"]) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /^import[^\n]*(stock-calloff|stock-mode)\.server/m, `${f} imports a .server module at the top`);
  }
});

const qrOf = (code: string) => `קוד: ${code}\nפקע: 1 | מק״ט: X\nכמות: 1000 | מיכל 1/36 | 1000 יח׳ במיכל`;
const boxCodes = async (woId: string) => ((await raw(`select code from box_labels where work_order_id = $1 order by box_no`, [woId])) as { code: string }[]).map((r) => r.code);
const noteRow = async (calloff: string) => (await raw(`select delivery_id, qty from stock_calloff_notes where calloff_id = $1 order by created_at`, [calloff])) as { delivery_id: string; qty: number }[];
const callRow = async (id: string) => (await raw(`select status, shipped_qty, delivery_id from stock_calloffs where id = $1`, [id]))[0] as { status: string; shipped_qty: number; delivery_id: string | null };
const lineIds = async (calloff: string) => ((await raw(`select wo_ids from stock_calloff_lines where calloff_id = $1`, [calloff])) as { wo_ids: string[] }[]).flatMap((l) => l.wo_ids);

test("2 whole pallets + 6,000 cartons = 30,000, cartons first: the call-off stays open on a partial note, the cap never grows with the cut, and cancelling the carton note restores the invariant", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [12000, 12000, 12000], stock: true, labels: 1000 });
  const call = must(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 30000, needBy: "", customerRef: "" } as never));
  assert.deepEqual([call.collected, call.toCut], [24000, 6000]);
  const codes = await boxCodes(a.woId);
  // קרטונים לפני המשטחים: 6 קרטונים של 1,000, והשביעי כבר מעבר למשיכה
  for (const c of codes.slice(0, 6)) must((await api.scanCarton({ code: qrOf(c) } as never)) as R<unknown>);
  fails((await api.scanCarton({ code: qrOf(codes[6]!) } as never)) as R<unknown>, /יתרה 0/);
  const draft = (await raw(`select id from ship_scans where plant_id = $1 and mode = 'cartons'`, [p.plantId]))[0] as { id: string };
  const done = must(await api.confirmScanDraft({ scanId: draft.id, weights: { [a.item]: 5 } } as never)) as { kind: string; deliveryId: string };
  const cutId = (await lineIds(call.id)).find((id) => !a.palletIds.includes(id))!;
  assert.ok(cutId, "the cut part joined the call-off");
  assert.equal(Number(((await raw(`select qty from work_orders where id = $1`, [cutId]))[0] as any).qty), 6000);
  // תעודה חלקית (6,000 מתוך 30,000): המשיכה נשארת פתוחה, ויש קישור לתעודה
  assert.deepEqual(await callRow(call.id), { status: "open", shipped_qty: 6000, delivery_id: done.deliveryId });
  assert.deepEqual((await noteRow(call.id)).map((n) => Number(n.qty)), [6000]);
  // מהמשטח השלישי נשארו 6,000 שלא נאספו, והם לא ברשימת השטח
  assert.equal(Number(((await raw(`select qty from work_orders where id = $1`, [a.palletIds[2]]))[0] as any).qty), 6000);
  assert.deepEqual((await driverSees(p.plantId, `PO-${a.jobNo}`)).sort(), [a.palletNos[0]!, a.palletNos[1]!].sort(), "only the two collected pallets");
  // התקרה: 24,000 (הפער שנותר במשיכה), לא יותר, גם שיש עוד 6,000 במשטח השלישי
  fails(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 24001 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never) as never, /רק מה שנאסף/);
  const second = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 24000 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  must(await api.issueDelivery({ id: second.id } as never));
  assert.equal((await callRow(call.id)).status, "noted", "all 30,000 are on notes");
  assert.equal(Number((await callRow(call.id)).shipped_qty), 30000);
  assert.equal((await noteRow(call.id)).length, 2, "every note is linked");
  const moved = (await raw(`select coalesce(sum(m.qty), 0)::int as q from delivery_stock_moves m where m.plant_id = $1 and m.order_id = $2`, [p.plantId, a.orderId]))[0] as { q: number };
  assert.equal(Number(moved.q), 30000, "the stock moves of the two notes add up to the call-off");
  // ביטול תעודת הקרטונים: המשיכה חוזרת לפתוחה עם 24,000, החלק שנחתך חוזר לממתין ובמשיכה, והתקרה לא גדלה
  must(await api.cancelDelivery({ id: done.deliveryId, reason: "טעות" } as never));
  assert.deepEqual(await callRow(call.id), { status: "open", shipped_qty: 24000, delivery_id: second.id });
  assert.deepEqual((await noteRow(call.id)).map((n) => n.delivery_id), [second.id]);
  assert.ok((await lineIds(call.id)).includes(cutId), "the cut part is still in the call-off");
  assert.ok((await driverSees(p.plantId, `PO-${a.jobNo}`)).length >= 1);
  fails(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 6001 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never) as never, /6,000/);
  must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 6000 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  // עוד קרטון אחרי שהמשיכה של המשרד נאספה כולה (30,000 מתוך 30,000): LOGIX-PARTIAL (הבעלים 30.11) — המחסנאי מושך בעצמו, הקרטון מתקבל (לפני: "יתרה 0")
  must((await api.scanCarton({ code: qrOf(codes[7]!) } as never)) as R<unknown>);
});

test("a call-off that is partly shipped can be cancelled: the remainder is closed, the shipped part and its links stay; a pallet that was collected goes back to the supermarket", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [6000, 6000], stock: true, labels: 1000 });
  const call = must(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 8000, needBy: "", customerRef: "" } as never));
  assert.equal(call.collected, 6000);
  const codes = await boxCodes(a.woId);
  for (const c of codes.slice(0, 2)) must((await api.scanCarton({ code: qrOf(c) } as never)) as R<unknown>);
  const draft = (await raw(`select id from ship_scans where plant_id = $1 and mode = 'cartons'`, [p.plantId]))[0] as { id: string };
  must(await api.confirmScanDraft({ scanId: draft.id, weights: { [a.item]: 5 } } as never));
  assert.equal((await callRow(call.id)).status, "open", "2,000 of 8,000 shipped: still open");
  must(await api.cancelCalloff({ id: call.id, reason: "הלקוח ויתר על היתרה" } as never));
  const row = await callRow(call.id);
  assert.equal(row.status, "cancelled");
  assert.equal(Number(row.shipped_qty), 2000, "what already went out is kept");
  assert.equal((await noteRow(call.id)).length, 1);
  assert.equal((await driverSees(p.plantId, `PO-${a.jobNo}`)).length, 0, "the collected whole pallet is back in the supermarket");
});

test("free quantity counts what a call-off still owes (open, or noted and not fully out) and a call-off is never created short", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [5000, 5000], stock: true });
  const sql = await getSql();
  assert.deepEqual(await freeQty(sql, p.plantId, "לקוח סופרמרקט", a.item), { onHand: 10000, committed: 0, free: 10000 });
  const call = must(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 6000, needBy: "", customerRef: "" } as never));
  assert.deepEqual(await freeQty(sql, p.plantId, "לקוח סופרמרקט", a.item), { onHand: 10000, committed: 6000, free: 4000 });
  fails(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 4001, needBy: "", customerRef: "" } as never), /עד 4,000/);
  // תעודה על המשטח השלם (5,000): נשאר חייב 1,000, והמשטח שבתעודה יצא מהמלאי
  const doc = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 5000 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  must(await api.issueDelivery({ id: doc.id } as never));
  assert.equal((await callRow(call.id)).status, "open", "5,000 of 6,000: the call-off is still open");
  assert.deepEqual(await freeQty(sql, p.plantId, "לקוח סופרמרקט", a.item), { onHand: 5000, committed: 1000, free: 4000 });
  must(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 4000, needBy: "", customerRef: "" } as never));
  fails(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 1, needBy: "", customerRef: "" } as never), /אפשר למשוך עד 0|אין מלאי/);
});

test("every counter comes from the same server count: the tab, the screen rows and the suggestions", async () => {
  const p = await plant();
  await order(p, { pallets: [100], stock: true, item: "CNT-1" });
  await order(p, { pallets: [100], stock: true, item: "CNT-1" });
  await order(p, { pallets: [100], stock: true, item: "CNT-2" });
  const view = must(await api.stockView());
  const counts = must(await api.stockCounts());
  assert.equal(view.rows.length, 2, "two customer+item rows");
  assert.equal(counts.rows, view.rows.length);
  assert.equal(counts.suggestions, view.suggestions.length);
  assert.equal(view.rows.find((r) => r.itemCode === "CNT-1")!.orders.length, 2);
});

test("the night suggestion job stays within 3 queries (2 when it writes), however many orders there are", async () => {
  const p = await plant();
  await order(p, { pallets: [8000, 8000, 8000], customer: "לקוח תקציב", item: "BD-1" });
  await order(p, { pallets: [100], customer: "לקוח תקציב", item: "BD-2" });
  must(await api.saveStockProgram({ customer: "לקוח תקציב", itemCode: "BD-1", minQty: 0, targetQty: 0, leadDays: 14 } as never));
  const sql = await getSql();
  let queries = 0;
  const counted = Object.assign((...a: unknown[]) => (queries++, (sql as any)(...a)), { query: (...a: unknown[]) => (queries++, (sql as any).query(...a)) }) as typeof sql;
  const r = await suggestStockMode(counted, p.plantId, israelYmd());
  assert.equal(r.suggested, 1);
  assert.ok(queries <= 3, `used ${queries} queries`);
  queries = 0;
  assert.equal((await suggestStockMode(counted, p.plantId, israelYmd())).suggested, 0, "a pending suggestion is not written twice");
  assert.equal(queries, 1, "nothing to write: one query");
});

test("the first batch is marked 'migration', only administration and the owner decide, the owner reverts it with one click, the location is open to production but not to sales", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [8000, 8000, 8000], customer: "לקוח הגירה", item: "MG-1", stock: false });
  must(await api.saveStockProgram({ customer: "לקוח הגירה", itemCode: "MG-1", minQty: 0, targetQty: 0, leadDays: 14 } as never));
  assert.equal(must(await api.computeSuggestions()).suggested, 1);
  assert.equal(must(await api.stockView()).suggestions[0]!.batch, "migration");
  const setRoles = (roles: string) => raw(`update members set roles = $2 where user_id = $1`, [p.owner, roles]);

  await setRoles("production");
  fails((await api.decideSuggestions({ id: "", customer: "לקוח הגירה", accept: true } as never)) as R<unknown>, /לא בתפקיד/);
  fails((await api.computeSuggestions()) as R<unknown>, /לא בתפקיד/);
  // המיקום פתוח לייצור, והפעולה נרשמת
  const pal = await order(p, { pallets: [100], customer: "לקוח מיקום", item: "LC-1", stock: true });
  must(await api.setPalletLocation({ woNo: pal.palletNos[0], place: "מדף 4" } as never));
  assert.equal(((await raw(`select count(*)::int as n from delivery_actions where plant_id = $1 and action = 'setPalletLocation'`, [p.plantId]))[0] as any).n, 1);
  await setRoles("sales");
  fails((await api.setPalletLocation({ woNo: pal.palletNos[0], place: "מדף 5" } as never)) as R<unknown>, /לא בתפקיד/);

  await setRoles("admin");
  assert.equal(must(await api.decideSuggestions({ id: "", customer: "לקוח הגירה", accept: true } as never)).accepted, 1);
  assert.deepEqual(((await raw(`select supply_mode, supply_mode_source from orders where id = $1`, [a.orderId]))[0] as any), { supply_mode: "stock", supply_mode_source: "migration" });
  assert.equal(must(await api.stockView()).migrationCount, 1);
  fails((await api.revertMigration()) as R<unknown>, /בעלים/);

  await setRoles("owner");
  const back = must(await api.revertMigration());
  assert.equal(back.reverted, 1);
  assert.equal(((await raw(`select supply_mode from orders where id = $1`, [a.orderId]))[0] as any).supply_mode, "mto");
  assert.equal(must(await api.stockView()).migrationCount, 0);
  assert.equal(((await raw(`select count(*)::int as n from delivery_actions where plant_id = $1 and action = 'revertMigration'`, [p.plantId]))[0] as any).n, 1);
});

test("the screen lists each row's pallets (number, place, age), falls back to an earlier order's price, and the CSV keeps pallets once per customer + item and neutralises tab, CR and formulas", async () => {
  const p = await plant();
  await order(p, { pallets: [100], customer: "לקוח מחיר", item: "PR-1", unitPrice: "3" });
  const b = await order(p, { pallets: [400, 600], customer: "לקוח מחיר", item: "PR-1", stock: true });
  must(await api.setPalletLocation({ woNo: b.palletNos[1], place: "גזיבו" } as never));
  const row = must(await api.stockView()).rows.find((r) => r.itemCode === "PR-1")!;
  assert.deepEqual(row.palletList.map((x) => [x.woNo, x.place, x.qty]).sort(), [[b.palletNos[0], "תוצג", 400], [b.palletNos[1], "גזיבו", 600]].sort());
  assert.equal(row.palletList[0]!.collected, false);
  assert.equal(row.unitPrice, 3, "no price on this order: the price of the earlier order of the same customer and item");
  assert.equal(row.value, 3000);
  const two = { ...row, customer: "x\ty", orders: [{ id: "a", jobNo: "\rJ1", available: 5, surplus: 0 }, { id: "b", jobNo: "J2", available: 6, surplus: 0 }] };
  const lines = stockCsv([two]).split("\r\n");
  assert.ok(lines[1]!.startsWith("x\ty,"), "a tab inside a cell is kept as is: only a leading one is dangerous");
  const csv = stockCsv([{ ...two, customer: "\tfoo" }]);
  assert.ok(csv.includes(`"'\tfoo"`) && csv.includes(`"'\rJ1"`), "a leading tab or CR is neutralised");
  const rows = stockCsv([two]).split("\r\n").slice(1, 3);
  assert.match(rows[0]!, /,2,/, "the pallet count on the first row of the customer + item");
  assert.doesNotMatch(rows[1]!, /,2,/, "and not repeated on the next order");
});

test("the supermarket screen and its panel never import a .server module (types come from rules/stock-view)", () => {
  for (const f of ["src/components/stock-panel.tsx", "src/routes/_app/ship.tsx"]) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /from "@\/lib\/mes\/[^"]*\.server"/, `${f} imports a .server module`);
  }
  assert.doesNotMatch(readFileSync("src/lib/mes/rules/stock-view.ts", "utf8"), /from "[^"]*\.server"/);
  const ship = readFileSync("src/routes/_app/ship.tsx", "utf8");
  assert.match(ship, /stockCounts/);
});

test("returning an order to a regular one cancels its open call-offs (and the other orders' lines of a shared call-off stay); a call-off with a note blocks it", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [1000], stock: true, item: "RV-1" });
  const b = await order(p, { pallets: [1000], stock: true, item: "RV-1" });
  const call = must(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: "RV-1", qty: 1500, needBy: "", customerRef: "" } as never));
  assert.equal(((await raw(`select count(*)::int as n from stock_calloff_lines where calloff_id = $1`, [call.id]))[0] as any).n, 2, "a shared call-off over two orders");
  must(await api.setSupplyMode({ orderId: b.orderId, mode: "mto" } as never));
  const shared = (await raw(`select status, qty from stock_calloffs where id = $1`, [call.id]))[0] as { status: string; qty: number };
  assert.deepEqual([shared.status, Number(shared.qty)], ["open", 1000], "the line of the returned order is gone, the call-off keeps the rest");
  must(await api.setSupplyMode({ orderId: a.orderId, mode: "mto" } as never));
  const last = (await raw(`select status, cancel_reason from stock_calloffs where id = $1`, [call.id]))[0] as { status: string; cancel_reason: string };
  assert.equal(last.status, "cancelled");
  assert.match(last.cancel_reason, /הוחזרה להזמנה רגילה/);
  assert.equal((await driverSees(p.plantId, `PO-${a.jobNo}`)).length >= 1, true, "a regular order is day-to-day again");
  // משיכה שהונפקה עליה תעודה חוסמת
  const c = await order(p, { pallets: [500], stock: true, item: "RV-2" });
  must(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: "RV-2", qty: 500, needBy: "", customerRef: "" } as never));
  const doc = must(await api.createDelivery({ lines: [{ orderId: c.orderId, qty: 500 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  must(await api.issueDelivery({ id: doc.id } as never));
  fails(await api.setSupplyMode({ orderId: c.orderId, mode: "mto" } as never), /הונפקה עליה תעודה/);
});

test("'migration' marks only the first batch made by hand: the night job never does", async () => {
  const p = await plant();
  await order(p, { pallets: [8000, 8000, 8000], customer: "לקוח לילה", item: "NT-1" });
  must(await api.saveStockProgram({ customer: "לקוח לילה", itemCode: "NT-1", minQty: 0, targetQty: 0, leadDays: 14 } as never));
  assert.equal((await suggestStockMode(await getSql(), p.plantId, israelYmd())).suggested, 1, "the night job");
  assert.equal(must(await api.stockView()).suggestions[0]!.batch, "", "not a migration batch");
});

test("the price: what Hashavshevet returned first, then the order's own, then an earlier order of the same customer and item", async () => {
  const p = await plant();
  const earlier = await order(p, { pallets: [100], customer: "לקוח מחיר ב", item: "HP-1", unitPrice: "3" });
  const b = await order(p, { pallets: [200], customer: "לקוח מחיר ב", item: "HP-1", stock: true });
  assert.equal(must(await api.stockView()).rows.find((r) => r.itemCode === "HP-1")!.unitPrice, 3, "earlier order");
  await raw(`update orders set spec = $2 where id = $1`, [b.orderId, JSON.stringify({ unitPrice: "3.5" })]);
  assert.equal(must(await api.stockView()).rows.find((r) => r.itemCode === "HP-1")!.unitPrice, 3.5, "the order's own price");
  const doc = must(await api.createDelivery({ lines: [{ orderId: earlier.orderId, qty: 100 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  await raw(`insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name) values ($1, $2, $3, 'חשבשבת', $4, 'x')`, [crypto.randomUUID(), p.plantId, doc.id, "מחיר מההזמנה בחשבשבת — HP-1: 4.25 (הזמנה PO-1)"]);
  const row = must(await api.stockView()).rows.find((r) => r.itemCode === "HP-1")!;
  assert.deepEqual([row.unitPrice, row.value], [4.25, 850], "Hashavshevet first");
});
