// END166 (CTO + הבעלים 29.11): הזמנת רכש בתבנית של תעודת המשלוח / הצעת המחיר, בלי שם הלקוח שלנו, וקטלוג פעולות לקבלני משנה
// (המק"ט = הפעולה, התיאור = מוצר · שם · פקע), מיובא מהרכש בחשבשבת (קריאה בלבד). ההגדרה (setup / routed / purchasing) — כמו ב־ext-po.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { routeExtCore } from "@/lib/mes/api/ext-route";
import * as mods from "@/modules/api";
import { loadMember } from "@/lib/mes/api/core";
import { getSql } from "@/lib/db";
import { learnFromOrder } from "@/modules/purchasing/server/subcontract.server";
import { importOperations, importPreview } from "@/modules/purchasing/server/operations.server";
import { orderPdf } from "@/modules/purchasing/server/send.server";
import { loadOrder } from "@/modules/purchasing/server/orders.server";
import { poDoc, withoutCustomer } from "@/modules/purchasing/rules/po-doc";
import { operationCandidates, operationDetails, pickOperation, type PurchaseOperation } from "@/modules/purchasing/rules/operations";
import type { PurchaseLine } from "@/modules/purchasing/rules/status";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

let seq = 0;
async function member(plantId: string, name: string, role: "operator" | "manager", extra: { roles?: string; machineId?: string; partnerId?: string } = {}) {
  const id = `es-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, $3, $4, $5, $6)`, [id, plantId, name, role, extra.roles ?? "", extra.partnerId ?? ""]);
  if (extra.machineId) await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [id, extra.machineId]);
  return id;
}

/** שלב outsource עם שלוש מכונות (ספק א׳, ספק ב׳, המפעל), משתמש לכל ספק, עובד מפעל, מנהל ייצור (גם המחסנאי הסורק) */
async function setup() {
  const owner = `es-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל ספקים" })).plantId;
  const stage = must(await api.createStage({ name: "ספק חיצוני", column: 1 })).id;
  must(await api.updateStage({ id: stage, outsource: true } as never));
  const mk = async (name: string, partner: string) => {
    let pid = "";
    if (partner) {
      pid = `part-${crypto.randomUUID().slice(0, 8)}`;
      await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, $3, 'supplier')`, [pid, plantId, partner]);
    }
    const id = `${plantId}-${name}`;
    await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, $4, $5)`, [id, plantId, stage, name, pid]);
    return { id, partnerId: pid };
  };
  const a = await mk("אמג'ד", "ג.ר אריזות");
  const b = await mk("ספק טז", "חברת ספק טז");
  const home = await mk("הקמה במפעל", "");
  const supA = await member(plantId, "אמג'ד", "operator", { partnerId: a.partnerId, machineId: a.id });
  const supB = await member(plantId, "משקם", "operator", { partnerId: b.partnerId, machineId: b.id });
  const prod = await member(plantId, "מנהל ייצור", "manager", { roles: "production" });
  const worker = await member(plantId, "עובד מפעל", "operator", { machineId: home.id });
  return { owner, plantId, stage, a, b, home, supA, supB, prod, worker };
}
type S = Awaited<ReturnType<typeof setup>>;

async function routed(s: S, parts: { m: { id: string }; qty: number; after?: "return" | "direct" }[]) {
  asUser(s.owner);
  const total = parts.reduce((n, p) => n + p.qty, 0);
  const jobNo = String(610000 + Math.floor(Math.random() * 60000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: `לקוח ${jobNo}`, itemCode: `IT-${jobNo}`, description: "קופסה", qty: total, gross: total, dueDate: "2026-12-01" }));
  await raw(`update orders set spec = $2 where id = $1`, [orderId, JSON.stringify({ unitPrice: 4.5 })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total }));
  must(await api.saveRoute({ woId, centers: [s.stage] }));
  must(await api.releaseWork([woId]));
  const route = ((await raw(`select id from ext_routes where wo_id = $1`, [woId])) as { id: string }[])[0]!;
  await routeExtCore((await loadMember(s.prod))!, { routeId: route.id, allocations: parts.map((p) => ({ machineId: p.m.id, qty: p.qty, after: p.after ?? "return" })) });
  const pallets = (await raw(`select a.pallet_wo_id as id, w.wo_no, a.partner_id, a.qty from ext_allocations a join work_orders w on w.id = a.pallet_wo_id where a.route_id = $1 and a.status <> 'cancelled' order by a.qty desc`, [route.id])) as { id: string; wo_no: string; partner_id: string; qty: number }[];
  return { woId, jobNo, orderId, routeId: route.id, pallets };
}

/** מודול הרכש דולק, ומחירון לשני הספקים (חשבון בחשבשבת + מחיר) */
async function purchasing(s: S) {
  asUser(s.owner);
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  for (const [m, key, price] of [[s.a, "30001", 0.05], [s.b, "30002", 0.07]] as const) {
    await raw(`insert into purchase_subcontract_prices (id, plant_id, partner_id, center_id, supplier_key, supplier_name, item_key, item_name, basis, price, currency) values ($1, $2, $3, $4, $5, 'ספק', 'SRV-EXT', 'שירות', 'unit', $6, 'ש"ח')`, [crypto.randomUUID(), s.plantId, m.partnerId, s.stage, key, price]);
  }
}

const subLines = async (plantId: string) =>
  (await raw(
    `select o.id as order_id, o.supplier_key, l.item_key, l.item_name, l.details, l.price, l.job_no from purchase_orders o join purchase_lines l on l.order_id = o.id
     where o.plant_id = $1 and o.auto = 'subcontract' order by o.supplier_key, l.line_no`,
    [plantId],
  )) as { order_id: string; supplier_key: string; item_key: string; item_name: string; details: string; price: number; job_no: string }[];

const op = (x: Partial<PurchaseOperation>): PurchaseOperation => ({ id: x.code ?? "x", code: "", name: "", supplierKeys: [], centerId: "", lastPrice: 0, currency: 'ש"ח', lastOrder: "", source: "manual", active: true, ...x });
const pl = (x: Partial<PurchaseLine>): PurchaseLine =>
  ({ lineId: 1, docId: 1, number: 1, date: "2026-10-01", accountKey: "", accountName: "", line: 1, itemKey: "", itemName: "", details: "", qty: 1, open: 0, closed: 0, received: 0, receivedAt: null, due: null, price: 0, currency: 'ש"ח', ...x }) as PurchaseLine;

test("the PO document: currency inside the cells (no currency column), due only when a line has one, totals per currency with 18% VAT", () => {
  const d = poDoc(
    [
      { itemKey: "A", itemName: "א", details: "", qty: 1000, unit: "יח", price: 0.05, currency: 'ש"ח', due: null },
      { itemKey: "B", itemName: "ב", details: "", qty: 2, unit: "", price: 10, currency: "דולר", due: null },
    ],
    (d) => d,
  );
  assert.equal(d.showDue, false, "no line has a due date: the column is hidden");
  assert.deepEqual(d.rows.map((r) => [r.price, r.total]), [["₪ 0.05", "₪ 50.00"], ["$ 10.00", "$ 20.00"]]);
  assert.deepEqual(d.totals, [
    { currency: 'ש"ח', net: "₪ 50.00", vat: "₪ 9.00", gross: "₪ 59.00" },
    { currency: "דולר", net: "$ 20.00", vat: "$ 3.60", gross: "$ 23.60" },
  ]);
  assert.equal(poDoc([{ itemKey: "A", itemName: "א", details: "", qty: 1, unit: "", price: 1, currency: 'ש"ח', due: "2026-12-03" }], (x) => `d:${x}`).rows[0]!.due, "d:2026-12-03");
});

test("our end customer never reaches a supplier PO: old lines that stored the customer in the details lose it (quotes and spaces ignored)", () => {
  assert.equal(withoutCustomer("פקע 1003374 · לקוח ד בע״מ · מגש", ['לקוח ד  אריזות בע"מ']), "פקע 1003374 · מגש");
  assert.equal(withoutCustomer("פקע 1003374 · מגש", []), "פקע 1003374 · מגש");
});

test("the operation for a line: only for a supplier on the catalog list, the exact stage before an any-stage operation, never an inactive one", () => {
  const ops = [op({ code: "הקמה", centerId: "" }), op({ code: "הדבקה", centerId: "glue" }), op({ code: "OLD", centerId: "glue", active: false }), op({ code: "ZZ", supplierKeys: ["99999"] })];
  assert.equal(pickOperation(ops, "20527", "glue", ["20527"])?.code, "הדבקה");
  assert.equal(pickOperation(ops, "20527", "fold", ["20527"])?.code, "הקמה");
  assert.equal(pickOperation(ops, "30001", "glue", ["20527"]), null, "a supplier not on the list keeps the product line");
  assert.equal(pickOperation([op({ code: "ZZ", supplierKeys: ["99999"] })], "20527", "", ["20527"]), null, "an operation of another supplier");
  assert.equal(operationDetails({ itemCode: "52247", description: "מגש אירוח", woNo: "1003389/1" }), "52247 · מגש אירוח · פקע 1003389/1");
});

test("import candidates from the Hashavshevet purchase lines (read-only): only the listed suppliers, name and price from the newest order, how many times, known codes last", () => {
  const lines = [
    pl({ accountKey: "20527", itemKey: "הקמה", itemName: "הקמה ישן", price: 0.1, number: 26200010, date: "2026-09-01" }),
    pl({ accountKey: "20527", itemKey: "הקמה", itemName: "הקמת קופסה", price: 0.12, number: 26200020, date: "2026-10-01" }),
    pl({ accountKey: "20527", itemKey: "הדבקה", itemName: "הדבקה", price: 0.3, number: 26200021, date: "2026-10-02" }),
    pl({ accountKey: "40000", itemKey: "קרטון", itemName: "קרטון", price: 5 }),
  ];
  const c = operationCandidates(lines, ["20527"], ["הדבקה"]);
  assert.deepEqual(
    c.map((x) => [x.code, x.name, x.lastPrice, x.times, x.known, x.lastOrder]),
    [
      ["הקמה", "הקמת קופסה", 0.12, 2, false, "26200020 · 2026-10-01"],
      ["הדבקה", "הדבקה", 0.3, 1, true, "26200021 · 2026-10-02"],
    ],
  );
});

test("a subcontract line never carries our customer; with a catalog operation for the supplier the item code is the operation and the description is product · name · job; approval learns by the product", async () => {
  const s = await setup();
  await purchasing(s);
  // B (30002) is on the catalog list with 'הקמה'; A (30001) is not
  await raw(`insert into purchase_op_suppliers (plant_id, supplier_key, name) values ($1, '30002', 'חברת ספק טז') on conflict do nothing`, [s.plantId]);
  await raw(`insert into purchase_operations (id, plant_id, code, name, last_price) values ($1, $2, 'הקמה', 'הקמת קופסה', 1.25)`, [crypto.randomUUID(), s.plantId]);
  const r = await routed(s, [{ m: s.a, qty: 600 }, { m: s.b, qty: 300 }]);
  const l = await subLines(s.plantId);
  assert.equal(l.length, 2);
  for (const x of l) assert.ok(!x.details.includes(`לקוח ${r.jobNo}`), `no customer in the line: ${x.details}`);
  const [a, b] = [l.find((x) => x.supplier_key === "30001")!, l.find((x) => x.supplier_key === "30002")!];
  assert.equal(a.item_key, "SRV-EXT", "a supplier off the list keeps the price-list item");
  assert.deepEqual([b.item_key, b.item_name, b.details, Number(b.price)], ["הקמה", "הקמת קופסה", `IT-${r.jobNo} · קופסה · פקע ${b.job_no}`, 0.07]);
  // approving B's order learns the price under the product, so the next job of the same product finds it
  await raw(`update purchase_orders set status = 'approved', number = 26200555, doc_date = '2026-11-29' where id = $1`, [b.order_id]);
  assert.equal(await learnFromOrder(await getSql(), s.plantId, b.order_id, "בדיקה"), 1);
  const learned = (await raw(`select item_key, price from purchase_subcontract_items where plant_id = $1 and partner_id = $2`, [s.plantId, s.b.partnerId])) as { item_key: string; price: number }[];
  assert.deepEqual(learned.map((x) => [x.item_key, Number(x.price)]), [[`IT-${r.jobNo}`, 0.07]]);
  // the PDF of the approved order renders (the shared template, no customer)
  const pdf = await orderPdf(await getSql(), s.plantId, await loadOrder(await getSql(), s.plantId, b.order_id));
  assert.ok(pdf.byteLength > 5000 && Buffer.from(pdf.slice(0, 5)).toString() === "%PDF-");
});

test("import from the purchase history: preview reads only the snapshot already read from Hashavshevet, import adds the picked codes and refreshes the price of a known one", async () => {
  const s = await setup();
  await purchasing(s);
  const sql = await getSql();
  await raw(`insert into purchase_op_suppliers (plant_id, supplier_key, name) values ($1, '20527', 'חברת ספק טז') on conflict do nothing`, [s.plantId]);
  const snap = [
    pl({ accountKey: "20527", itemKey: "הקמה", itemName: "הקמת קופסה", price: 0.12, number: 26200020 }),
    pl({ accountKey: "20527", itemKey: "הדבקה", itemName: "הדבקה", price: 0.3, number: 26200021 }),
    pl({ accountKey: "40000", itemKey: "קרטון", itemName: "קרטון", price: 5 }),
  ];
  await raw(`insert into purchase_snapshot (plant_id, lines) values ($1, $2::jsonb) on conflict (plant_id) do update set lines = excluded.lines`, [s.plantId, JSON.stringify(snap)]);
  const p = await importPreview(sql, s.plantId);
  assert.deepEqual(p.candidates.map((c) => c.code).sort(), ["הדבקה", "הקמה"]);
  assert.equal(await importOperations(sql, s.plantId, "בדיקה", ["הקמה"]), 1);
  const ops = (await raw(`select code, name, last_price, source, supplier_keys from purchase_operations where plant_id = $1`, [s.plantId])) as { code: string; name: string; last_price: number; source: string; supplier_keys: string[] }[];
  assert.deepEqual(ops.map((o) => [o.code, o.name, Number(o.last_price), o.source, o.supplier_keys]), [["הקמה", "הקמת קופסה", 0.12, "import", ["20527"]]]);
  // a renamed operation keeps its name on a second import; only the price follows Hashavshevet
  await raw(`update purchase_operations set name = 'הקמה (ידני)' where plant_id = $1`, [s.plantId]);
  await raw(`update purchase_snapshot set lines = $2::jsonb where plant_id = $1`, [s.plantId, JSON.stringify([pl({ accountKey: "20527", itemKey: "הקמה", itemName: "הקמה", price: 0.15, number: 26200030 })])]);
  assert.equal(await importOperations(sql, s.plantId, "בדיקה", ["הקמה"]), 1);
  const again = (await raw(`select name, last_price from purchase_operations where plant_id = $1`, [s.plantId]))[0] as { name: string; last_price: number };
  assert.deepEqual([again.name, Number(again.last_price)], ["הקמה (ידני)", 0.15]);
});
