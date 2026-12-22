// הזמנה שנפתחה בלי מחיר (CTO 24.11.2026, תוכנית B; הבעלים 12:42: "every line with no price goes to Hashavshevet at price 0. Nothing is held for a missing
// price"). שורת ייצור בלי מחיר שווה 0 ונשלחת ב־0; כאן ההתראה: משימה אחת להזמנה לאדמיניסטרציה, שנסגרת מעצמה כשהמחיר הושלם, ונשארת פתוחה כשתעודה
// כבר יצאה לחשבשבת במחיר 0. המחיר הריק נשאר ריק במסד: העתקה מהצעה ממלאת רק שדה ריק, ו־0 שהוקלד הוא שורה בחינם בכוונה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { markSentAtZero, syncPriceTask } from "@/lib/mes/order-price-alert.server";
import {
  noPrice,
  PRICE_TASK_KIND,
  PRICE_TASK_SENT_KIND,
  priceMissing,
  priceTaskRule,
  priceTaskText,
  SENT_AT_ZERO,
  sentLine,
  sentLines,
} from "@/lib/mes/rules/price-missing";
import { SIDE_B_MARK } from "@/lib/mes/rules/two-sided";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("rules: no price = nothing typed (or not a number); a typed 0 is a price (a free line on purpose); aux, side B and cancelled lines never raise it", () => {
  for (const blank of ["", "  ", "abc", "-1", null, undefined]) assert.equal(noPrice(blank), true, String(blank));
  for (const priced of ["0", "0.00", "0,5", "2.5", "0.0872", 3]) assert.equal(noPrice(priced), false, String(priced));
  const line = { itemCode: "A100", unitPrice: "", aux: false, cancelled: false };
  assert.equal(priceMissing(line), true);
  assert.equal(priceMissing({ ...line, unitPrice: "0" }), false, "typed 0: no alert");
  assert.equal(priceMissing({ ...line, aux: true }), false, "an aux line waits for a price and is not charged (owner 2.11)");
  assert.equal(priceMissing({ ...line, cancelled: true }), false);
  assert.equal(priceMissing({ ...line, itemCode: `A100${SIDE_B_MARK}` }), false, "side B is never supplied");
});

test("rules: the task text names each line, says it goes at 0 and where to fix it, and keeps the 'sent at 0' lines when it is written again", () => {
  const text = priceTaskText({ missing: [{ jobNo: "1003512", itemCode: "BOX1635", description: "קופסה", qty: 5000 }], openedBy: "דנה", agent: "סוכנת ב", sent: [] });
  assert.match(text, /פקע 1003512 · BOX1635 קופסה · 5,000/);
  assert.match(text, /במחיר 0/);
  assert.match(text, /שינוי הזמנה/);
  assert.match(text, /נפתחה ע״י דנה · סוכן: סוכנת ב/);
  const sent = sentLine("M00123/26", ["1003512"]);
  assert.ok(sent.startsWith(SENT_AT_ZERO));
  assert.deepEqual(sentLines(`${text}\n${sent}`), [sent]);
  const done = priceTaskText({ missing: [], openedBy: "", agent: "", sent: [sent] });
  assert.match(done, /המחיר הושלם ב־GOLD FLOW/);
  assert.match(done, /M00123\/26/);
  assert.match(priceTaskText({ missing: [{ jobNo: "1", itemCode: "—", description: "בלי מק״ט", qty: 1 }], openedBy: "", agent: "", sent: [] }), /פקע 1 · בלי מק״ט · 1/, "the no-code placeholder is not printed");
});

const CUSTOMER = "לקוח מחירים בע״מ";
let seq = 0;

async function plant() {
  const uid = `pa-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מחירים" }));
  must(await api.createItem({ code: "SH02", description: "מבלט", aux: true } as never));
  return { uid, plantId: p.plantId };
}

type Line = { itemCode: string; description?: string; qty: number; unitPrice?: string };
async function openOrder(lines: Line[]) {
  const orderNo = `PP-${++seq}-${crypto.randomUUID().slice(0, 6)}`;
  const made = must(
    await api.createPurchaseOrder({
      customer: CUSTOMER,
      orderNo,
      dueDate: "2027-01-10",
      orderSource: "הזמנת רכש",
      sourceRef: "",
      spec: {},
      lines: lines.map((l) => ({ due: "", details: "", unitPrice: "", description: `תיאור ${l.itemCode}`, ...l })),
    } as never),
  );
  const rows = (await raw(`select id, job_no, item_code, aux, spec from orders where order_no = $1 order by aux, job_no`, [orderNo])) as { id: string; job_no: string; item_code: string; aux: boolean; spec: string }[];
  return { ...made, orderNo, rows, line: (code: string) => rows.find((r) => r.item_code === code)! };
}

type TaskRow = { id: string; status: string; kind: string; assignee_role: string; title: string; description: string; priority: string; due_date: string; done_at: string | null; customer: string };
const tasksOf = async (plantId: string, orderCode: string) =>
  (await raw(`select id, status, kind, assignee_role, title, description, priority, due_date::text as due_date, done_at::text as done_at, customer from tasks where plant_id = $1 and rule_id = $2 order by created_at`, [plantId, priceTaskRule(orderCode)])) as TaskRow[];
const openTask = async (plantId: string, orderCode: string) => (await tasksOf(plantId, orderCode)).find((t) => t.status !== "done");

/** שינוי בחלון ההזמנה: רק השורה שמשתנה, כמו שהמסך שולח */
async function setPrice(orderCode: string, orderNo: string, row: { id: string; item_code: string }, unitPrice: string, action: "keep" | "delete" = "keep") {
  return api.updateOpenedOrder({
    orderCode,
    orderNo,
    contact: "",
    phone: "",
    email: "",
    address: "",
    city: "",
    reason: "מחיר",
    lines: [{ orderId: row.id, itemCode: row.item_code, description: `תיאור ${row.item_code}`, details: "", qty: 100, unitPrice, action, cancelReason: "" }],
    added: [],
    merged: [],
  } as never);
}

test("opening an order with a line that has no price opens one task for administration, naming that line only; the empty price stays empty in the order", async () => {
  const { plantId } = await plant();
  const o = await openOrder([
    { itemCode: "A100", qty: 100, unitPrice: "2.5" },
    { itemCode: "B200", qty: 300 },
    { itemCode: "C300", qty: 50, unitPrice: "0" },
    { itemCode: "SH02", qty: 1 },
  ]);
  const tasks = await tasksOf(plantId, o.orderCode);
  assert.equal(tasks.length, 1);
  const t = tasks[0]!;
  assert.deepEqual([t.status, t.kind, t.assignee_role, t.customer], ["todo", PRICE_TASK_KIND, "admin", CUSTOMER]);
  assert.match(t.title, new RegExp(`חסר מחיר בהזמנה ${o.orderCode.replace("/", "\\/")}`));
  const b = o.line("B200");
  assert.match(t.description, new RegExp(`פקע ${b.job_no} · B200`));
  assert.doesNotMatch(t.description, /A100|C300|SH02/, "priced, typed 0 and aux lines are not in it");
  assert.equal(t.due_date, "2027-01-10", "due before shipping: the line's delivery date");
  assert.equal(JSON.parse(b.spec).unitPrice, "", "no literal 0 is written: an empty price stays empty");
  assert.equal(JSON.parse(o.line("C300").spec).unitPrice, "0");
  // an order with every price typed opens nothing
  const priced = await openOrder([{ itemCode: "D400", qty: 10, unitPrice: "1" }]);
  assert.deepEqual(await tasksOf(plantId, priced.orderCode), []);
});

test("typing the price in the order window closes the task; a new line without a price opens it again; a typed 0 counts as a price", async () => {
  const { plantId } = await plant();
  const o = await openOrder([{ itemCode: "E500", qty: 100 }]);
  const e = o.line("E500");
  assert.ok(await openTask(plantId, o.orderCode));
  must(await setPrice(o.orderCode, o.orderNo, e, "3.25"));
  const closed = await tasksOf(plantId, o.orderCode);
  assert.deepEqual(closed.map((t) => t.status), ["done"]);
  assert.ok(closed[0]!.done_at, "closed with a time");
  // a line added without a price
  must(
    await api.updateOpenedOrder({
      orderCode: o.orderCode,
      orderNo: o.orderNo,
      contact: "",
      phone: "",
      email: "",
      address: "",
      city: "",
      reason: "שורה נוספת",
      lines: [],
      added: [{ itemCode: "F600", description: "שורה חדשה", details: "", qty: 40, due: "2027-01-20", unitPrice: "", aux: false }],
      merged: [],
    } as never),
  );
  const again = await openTask(plantId, o.orderCode);
  assert.ok(again, "a new open task");
  assert.match(again!.description, /F600/);
  assert.doesNotMatch(again!.description, /E500/, "the priced line is no longer in it");
  const f = ((await raw(`select id, item_code from orders where order_code = $1 and plant_id = $2 and item_code = 'F600'`, [o.orderCode, plantId])) as { id: string; item_code: string }[])[0]!;
  must(await setPrice(o.orderCode, o.orderNo, f, "0"));
  assert.equal(await openTask(plantId, o.orderCode), undefined, "a typed 0 is a free line on purpose: the task closes");
});

test("cancelling the line on the open screen closes the task, restoring it opens it again", async () => {
  const { plantId } = await plant();
  const o = await openOrder([{ itemCode: "G700", qty: 100 }, { itemCode: "H800", qty: 100, unitPrice: "1" }]);
  assert.ok(await openTask(plantId, o.orderCode));
  const g = o.line("G700");
  must(await api.deleteOpenOrders({ ids: [g.id], reason: "הלקוח ביטל" } as never));
  assert.equal(await openTask(plantId, o.orderCode), undefined);
  must(await api.restoreOpenOrders({ ids: [g.id] } as never));
  assert.match((await openTask(plantId, o.orderCode))!.description, /G700/);
  // deleted in the order window (a line with no job is deleted, not cancelled): closed as well
  must(await setPrice(o.orderCode, o.orderNo, g, "", "delete"));
  assert.equal(await openTask(plantId, o.orderCode), undefined);
});

test("the one-line manual order opens the same task; an order from the old system (no internal order number) never does", async () => {
  const { plantId } = await plant();
  const jobNo = String(700000 + Math.floor(Math.random() * 90000));
  must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: CUSTOMER, itemCode: "K900", description: "ידני", qty: 100, dueDate: "2027-02-01" } as never));
  const code = ((await raw(`select order_code from orders where plant_id = $1 and job_no = $2`, [plantId, jobNo])) as { order_code: string }[])[0]!.order_code;
  assert.match((await openTask(plantId, code))!.description, new RegExp(`פקע ${jobNo} · K900`));
  const sql = await getSql();
  assert.equal(await syncPriceTask(sql, plantId, ""), "none", "no internal order number: nothing");
});

async function hashCall(token: string, action: string, body: unknown) {
  const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
  return (await res.json()) as Record<string, any>;
}

async function shipped(plantId: string, orderId: string, qty: number) {
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10555') on conflict (plant_id, name) do update set customer_no = '10555'`, [crypto.randomUUID(), plantId, CUSTOMER]);
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }] } as never)).id as string;
  must(await api.issueDelivery({ id } as never));
  return id;
}

test("a note that went to Hashavshevet with the line at price 0 keeps the task open (fix it there too), also after the price is typed; a price from the Hashavshevet order is not 'at 0'", async () => {
  const { plantId } = await plant();
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const o = await openOrder([{ itemCode: "M100", qty: 100 }, { itemCode: "N200", qty: 100 }]);
  const m = o.line("M100");
  const n = o.line("N200");
  await shipped(plantId, m.id, 100);
  const note = ((await raw(`select d.id, d.doc_no from deliveries d join delivery_lines l on l.delivery_id = d.id where l.order_id = $1`, [m.id])) as { id: string; doc_no: string }[])[0]!;
  const sent = await hashCall(token, "files", { ids: [note.id], items: ["M100"], prices: [] });
  assert.equal(sent.notes.length, 1, "the note goes (nothing is held for a missing price)");
  const t = (await openTask(plantId, o.orderCode))!;
  assert.equal(t.kind, PRICE_TASK_SENT_KIND);
  assert.equal(t.priority, "high");
  assert.match(t.description, new RegExp(`${SENT_AT_ZERO} בתעודה ${note.doc_no.replace("/", "\\/")} \\(פקע ${m.job_no}\\)`));
  // the price is typed now: the task stays open, it says what is left
  must(await setPrice(o.orderCode, o.orderNo, m, "2.5"));
  must(await setPrice(o.orderCode, o.orderNo, n, "2.5"));
  const still = (await openTask(plantId, o.orderCode))!;
  assert.ok(still, "not closed by itself");
  assert.match(still.description, /המחיר הושלם ב־GOLD FLOW/);
  assert.match(still.description, new RegExp(note.doc_no.replace("/", "\\/")));

  // another order: the Hashavshevet order had a price for the line, so it did not go at 0 — the task is not marked
  const p = await openOrder([{ itemCode: "P300", qty: 100 }]);
  const pl = p.line("P300");
  await shipped(plantId, pl.id, 100);
  const pNote = ((await raw(`select d.id from deliveries d join delivery_lines l on l.delivery_id = d.id where l.order_id = $1`, [pl.id])) as { id: string }[])[0]!;
  const out = await hashCall(token, "files", { ids: [pNote.id], items: ["P300"], prices: [{ order: p.orderNo, code: "P300", price: 4.2 }] });
  assert.equal(out.notes.length, 1);
  assert.equal((await openTask(plantId, p.orderCode))!.kind, PRICE_TASK_KIND, "priced from Hashavshevet: not marked 'sent at 0'");
  // markSentAtZero with no open task does nothing
  const sql = await getSql();
  assert.equal(await markSentAtZero(sql, plantId, pNote.id, "26/M99999", []), 0);
});

test("the bell closes a task whose price came another way (copy from a quote writes the spec directly); the shipping list marks a line with no price", async () => {
  const { plantId } = await plant();
  const o = await openOrder([{ itemCode: "Q400", qty: 100 }, { itemCode: "R500", qty: 100, unitPrice: "1.5" }]);
  const q = o.line("Q400");
  assert.ok(await openTask(plantId, o.orderCode));
  await raw(`update orders set spec = jsonb_set(spec::jsonb, '{unitPrice}', '"6.4"')::text where id = $1`, [q.id]);
  must(await api.taskBadge());
  assert.equal(await openTask(plantId, o.orderCode), undefined, "closed by the bell's sweep");

  // shipping list: a line with no price carries the flag, a priced one doesn't
  const s = await openOrder([{ itemCode: "S600", qty: 100 }, { itemCode: "T700", qty: 100, unitPrice: "2" }]);
  for (const code of ["S600", "T700"]) {
    const row = s.line(code);
    const { id: woId } = must(await api.advanceOrder({ orderId: row.id, qty: 100, gross: 100 } as never));
    must(await api.saveRoute({ woId, centers: ["pack"] } as never));
    must(await api.releaseWork([woId] as never));
    must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
    must(await api.startRun(woId as never));
    must(await createPallet({ woId, qty: 100, print: false } as never));
  }
  const rows = must(await api.listShipCandidates());
  assert.equal(rows.find((r) => r.itemCode === "S600")?.noPrice, true);
  assert.equal(rows.find((r) => r.itemCode === "T700")?.noPrice, false);
});

test("the bell's sweep does not rewrite a price task that did not change (code review 13.12: up to 50 writes on every screen)", async () => {
  const { plantId } = await plant();
  const o = await openOrder([{ itemCode: "U800", qty: 100 }]);
  const before = (await raw(`select id, updated_at::text as at from tasks where plant_id = $1 and rule_id = $2 and status <> 'done'`, [plantId, `order-price:${o.orderCode}`])) as { id: string; at: string }[];
  assert.equal(before.length, 1);
  await raw(`update tasks set updated_at = '2026-01-01T00:00:00Z' where id = $1`, [before[0]!.id]);
  const sql = await getSql();
  assert.equal(await syncPriceTask(sql, plantId, o.orderCode), "none", "nothing changed: nothing written");
  const after = (await raw(`select updated_at::text as at from tasks where id = $1`, [before[0]!.id])) as { at: string }[];
  assert.match(after[0]!.at, /^2026-01-01/, "updated_at untouched");
});
