// the owner 16.12: "ראה תיקונים שנעשו במערכת לפני שליחה. המערכת יכולה להגביל בזמן פתיחת ההזמנה את המגבלות של השידור" — on /ship?view=hash,
// P00017/26: "תוקן לחשבשבת: פרטי השורה (IM#311620/651328, פקע 1003658) קוצר ל־20 תווים (היו 25)", and M00477/26: "אסמכתא 2 נשלחה ריקה:
// מספר ההזמנה 4500047465 ארוך מ־9 ספרות". The line's details (orders.lot) stay whole — the note, the job and the station instructions read
// them — and what goes to Hashavshevet's "פרטים" column (row 71, 20 wide) is decided when the order is opened (spec.hashDetails), so the
// send has nothing left to cut. A 10-digit customer order can't be shortened (it is the customer's number): the screen says so in advance.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { hashLinesFor } from "@/lib/mes/api/delivery";
import { prepareNote } from "@/lib/mes/rules/hash-fit";
import { FIXED_PREFIX, IMOVEIN } from "@/lib/mes/rules/hash-limits";
import { detailsPrint, hashDetailsChoice, hashDetailsSpec, hashLineDetails, orderRefNote } from "@/lib/mes/rules/order-hash";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const LONG = "הדפסה ארבעה צבעים לכה מבריקה"; // 28

test("rules: details up to 20 need nothing; longer ones take what the office typed (up to 20, only characters Hashavshevet has) or the cut at a word", () => {
  assert.deepEqual(hashDetailsChoice("גרינברג מטוגנים", "x"), { text: "", issue: null });
  assert.deepEqual(hashDetailsChoice(LONG, ""), { text: "הדפסה ארבעה צבעים", issue: null }, "nothing typed: the cut the send would make");
  assert.deepEqual(hashDetailsChoice(LONG, "  4 צבעים + לכה "), { text: "4 צבעים + לכה", issue: null });
  const over = hashDetailsChoice(LONG, "הדפסה ארבעה צבעים לכה");
  assert.equal(over.issue?.hard, true);
  assert.match(over.issue!.text, /^פרטים לחשבשבת: עד 20 תווים \(עכשיו 21\) — מקצרים$/);
  assert.match(hashDetailsChoice(LONG, "לכה 🙂").issue!.text, /יש תווים שאין בחשבשבת \(🙂\)/);
});

test("rules: the send takes the saved choice only while the line's details are still the ones it was chosen for", () => {
  const spec = hashDetailsSpec(LONG, "4 צבעים + לכה");
  assert.equal(spec.hashDetailsOf, detailsPrint(LONG));
  assert.equal(hashLineDetails(` ${LONG} `, spec), "4 צבעים + לכה");
  assert.equal(hashLineDetails(`${LONG} חדש`, spec), `${LONG} חדש`, "changed since: the details themselves (hash-fit cuts and says so)");
  assert.equal(hashLineDetails("קצר", { hashDetails: "", hashDetailsOf: "" }), "קצר");
  assert.deepEqual(hashDetailsSpec("קצר", ""), { hashDetails: "", hashDetailsOf: "" });
});

test("rules: a customer order of more than 9 digits is said in advance (soft: it is the customer's number); 9 or fewer, or text with several numbers, say nothing", () => {
  const note = orderRefNote("4500047465");
  assert.equal(note?.hard, false);
  assert.match(note!.text, /^אסמכתא 2 בחשבשבת עד 9 ספרות: 4500047465 ארוך יותר/);
  assert.equal(orderRefNote("PO-450004746"), null);
  assert.equal(orderRefNote("סוכנת ב מייל 6.10"), null);
});

// ───────── opening an order, through to the lines the send writes ─────────

const CUSTOMER = 'ספק לו בע"מ';
let seq = 0;

async function plant() {
  const uid = `hd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל פרטים לחשבשבת" }));
  return { plantId: p.plantId };
}

const orderInput = (lines: { itemCode: string; details: string; hashDetails?: string }[], orderNo = `PH-${++seq}-${crypto.randomUUID().slice(0, 6)}`) => ({
  customer: CUSTOMER,
  orderNo,
  dueDate: "2027-01-10",
  orderSource: "הזמנת רכש",
  sourceRef: "",
  spec: {},
  lines: lines.map((l) => ({ due: "", unitPrice: "2", description: `קופסה ${l.itemCode}`, qty: 100, ...l })),
});

/**
 * the lines the send writes for these order lines: each line's lot and spec as the opening saved them, on a job that reached the warehouse
 * (the floor path of hash-line-details.test.ts; a job of its own carries the opened line's lot and spec onto the note)
 */
async function shipped(plantId: string, orderNo: string) {
  const opened = (await raw(`select lot, spec, item_code from orders where plant_id = $1 and order_no = $2 order by job_no`, [plantId, orderNo])) as { lot: string; spec: string; item_code: string }[];
  const ids: string[] = [];
  for (const o of opened) {
    const jobNo = String(1003507 + Math.floor(Math.random() * 90000) + ++seq);
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: "14696", customer: CUSTOMER, itemCode: o.item_code, description: "מארז", qty: 100, dueDate: "2027-01-10", spec: { unitPrice: "2" } } as never));
    await raw(`update orders set lot = $2, spec = $3 where id = $1`, [orderId, o.lot, o.spec]);
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
    must(await api.saveRoute({ woId, centers: ["pack"] } as never));
    must(await api.releaseWork([woId] as never));
    must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
    must(await api.startRun(woId as never));
    must(await createPallet({ woId, qty: 100, print: false } as never));
    ids.push(orderId);
  }
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '11318') on conflict (plant_id, name) do update set customer_no = '11318'`, [crypto.randomUUID(), plantId, CUSTOMER]);
  const id = must(await api.createDelivery({ lines: ids.map((orderId) => ({ orderId, qty: 100 })) } as never)).id as string;
  must(await api.issueDelivery({ id } as never));
  return prepareNote(await hashLinesFor(await getSql(), plantId, id));
}

test("an order opened with long details: the office's 20 characters go to Hashavshevet as they are, nothing is cut at the send; the order keeps the full details", async () => {
  const { plantId } = await plant();
  const input = orderInput([
    { itemCode: `T${++seq}`, details: LONG, hashDetails: "4 צבעים + לכה" },
    { itemCode: `T${++seq}`, details: `${LONG} מט` },
  ]);
  must(await api.createPurchaseOrder(input as never));
  const lots = (await raw(`select lot from orders where order_no = $1 order by job_no`, [input.orderNo])) as { lot: string }[];
  assert.deepEqual(lots.map((r) => r.lot), [LONG, `${LONG} מט`], "the line's details stay whole");
  const sent = await shipped(plantId, input.orderNo);
  assert.deepEqual(sent.lines.map((l) => l.lineDetails).sort(), ["4 צבעים + לכה", "הדפסה ארבעה צבעים"].sort(), "typed / the cut decided at opening");
  assert.equal(sent.fixed.filter((f) => f.startsWith(`${FIXED_PREFIX}פרטי השורה`)).length, 0, "no 'פרטי השורה קוצר' at the send");
  assert.ok(sent.lines.every((l) => l.lineDetails.length <= IMOVEIN.lineDetails.len));
});

test("the server refuses Hashavshevet details over 20 at opening and in the order window, with the line and what to do", async () => {
  await plant();
  const bad = orderInput([{ itemCode: `B${++seq}`, details: LONG, hashDetails: "הדפסה ארבעה צבעים לכה" }]);
  const res = await api.createPurchaseOrder(bad as never);
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.error, "שורה 1: פרטים לחשבשבת: עד 20 תווים (עכשיו 21) — מקצרים");
  const ok = orderInput([{ itemCode: `B${++seq}`, details: "קצר" }]);
  const made = must(await api.createPurchaseOrder(ok as never));
  const r = ((await raw(`select id, job_no, spec from orders where order_no = $1`, [ok.orderNo])) as { id: string; job_no: string; spec: string }[])[0]!;
  const change = (lines: Record<string, unknown>[], added: Record<string, unknown>[] = []) =>
    api.updateOpenedOrder({ orderCode: made.orderCode, orderNo: ok.orderNo, contact: "", phone: "", email: "", address: "", city: "", reason: "בדיקה", lines, added, merged: [] } as never);
  const keep = { orderId: r.id, itemCode: `B${seq}`, description: `קופסה B${seq}`, details: LONG, qty: 100, unitPrice: "2", action: "keep", cancelReason: "" };
  const refused = await change([{ ...keep, hashDetails: "הדפסה ארבעה צבעים לכה" }]);
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.error, `פקע ${r.job_no}: פרטים לחשבשבת: עד 20 תווים (עכשיו 21) — מקצרים`);
  must(await change([{ ...keep, hashDetails: "4 צבעים" }]));
  const spec = JSON.parse(((await raw(`select spec from orders where id = $1`, [r.id])) as { spec: string }[])[0]!.spec) as Record<string, string>;
  assert.equal(hashLineDetails(LONG, spec), "4 צבעים", "saved in the window too");
  // a window left open from before (no hashDetails sent) with untouched details: the saved choice stays
  must(await change([{ ...keep, qty: 110 }]));
  const again = JSON.parse(((await raw(`select spec from orders where id = $1`, [r.id])) as { spec: string }[])[0]!.spec) as Record<string, string>;
  assert.equal(hashLineDetails(LONG, again), "4 צבעים");
  const added = await change([], [{ itemCode: `B${++seq}`, description: "שורה חדשה", details: LONG, hashDetails: "x".repeat(21), qty: 5, due: "2027-01-20", unitPrice: "1", aux: false }]);
  assert.equal(added.ok, false);
  if (!added.ok) assert.match(added.error, /^השורה החדשה 1: פרטים לחשבשבת: עד 20 תווים \(עכשיו 21\)/);
});
