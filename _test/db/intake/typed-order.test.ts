// Hand-typed orders teach too (INTAKE-C part 2, design stage 6). The mail was read and its proposal waits in the queue; the office typed
// the order on the order screen without opening the proposal. With the owner's capture switch on, the save matches the order to its
// mail — only when sure — audits it like an order saved from the proposal (order_field_audit, origin "mail-typed") and feeds the
// customer's item memory. One row per proposal and field. All data here is made up; dates are relative to today.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { captureManualMatch } from "@/lib/mes/mail/learning-capture.server";
import { auditTypedOrder, matchTypedOrder, TYPED_WINDOW_DAYS } from "@/lib/mes/mail/typed-order.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const anyApi = api as any;
const capture = (on: boolean) => anyApi.intakeLearningCapture({ on }) as Promise<R<boolean>>;

const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** today in Israel as "d.m", the way the office writes it in the order field */
const todayDm = () => {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric" }).formatToParts(new Date());
  return `${parts.find((p) => p.type === "day")!.value}.${parts.find((p) => p.type === "month")!.value}`;
};

const CUSTOMER = "לקוח הקלדה";
type ReadLine = { itemCode: string; description: string; qty: string; unitPrice: string };
type SaveLine = { itemCode: string; description: string; qty: number; unitPrice: string };

async function setup(name = "מפעל הקלדה", on = true) {
  const owner = `to-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3), ($4, $2, 'לקוח אחר')`, [crypto.randomUUID(), p.plantId, CUSTOMER, crypto.randomUUID()]);
  const boxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  if (on) assert.equal(must(await capture(true)), true);
  /** a proposal that waits in the queue with what the reader gave */
  const proposal = async (orderNo: string, lines: ReadLine[], opts: { subject?: string; customer?: string; daysAgo?: number; extra?: Record<string, unknown>; status?: string } = {}): Promise<string> => {
    const mid = crypto.randomUUID();
    const id = crypto.randomUUID();
    await raw(
      `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, from_name, subject, excerpt, state, attachments, received_at)
       values ($1, $2, $3, $4, $4, 'user106@example.com', 'Dana Levi', $5, 'מצורפת הזמנה', 'processed', '[]', now() - make_interval(days => $6))`,
      [mid, p.plantId, boxId, `g-${mid}`, opts.subject ?? `הזמנה ${orderNo}`, opts.daysAgo ?? 0],
    );
    const order = { customer: opts.customer ?? CUSTOMER, taxId: "", orderNo, openedOn: "", dueDate: day(30), notes: "", lines: lines.map((l) => ({ ...l, barcode: "", due: day(30), details: "" })), readBy: { source: "ai", template: "", checks: [], confidence: 0.8 } };
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status, created_at) values ($1, $2, $3, 'new_order', 'הזמנה מהמייל', $4, $5, now() - make_interval(days => $6))`, [
      id,
      p.plantId,
      mid,
      JSON.stringify({ order, ...(opts.extra ?? {}) }),
      opts.status ?? "pending",
      opts.daysAgo ?? 0,
    ]);
    return id;
  };
  /** the office types the order on the order screen: no proposal, no dropped file */
  const type = async (orderNo: string, lines: SaveLine[], customer = CUSTOMER) =>
    must(await api.createPurchaseOrder({ customer, orderNo, dueDate: day(30), spec: {}, lines, registerCustomer: false } as never)) as { orderCode: string; jobNos: string[] };
  const audit = async (orderCode = "") =>
    (await raw(`select order_code, origin, reader, line_no, field, outcome, read_value, saved_value from order_field_audit where plant_id = $1 and ($2 = '' or order_code = $2) order by line_no, field, reader`, [p.plantId, orderCode])) as {
      order_code: string; origin: string; reader: string; line_no: number; field: string; outcome: string; read_value: string; saved_value: string;
    }[];
  const prop = async (id: string) => {
    const row = ((await raw(`select status, payload from mail_proposals where id = $1`, [id])) as { status: string; payload: string }[])[0]!;
    return { status: row.status, payload: JSON.parse(row.payload) as { typedAudit?: { orderCode: string; by: string } } };
  };
  const memory = async () => (await raw(`select match_kind, item_code, seen from customer_item_memory where plant_id = $1 order by match_kind, match_key`, [p.plantId])) as { match_kind: string; item_code: string; seen: number }[];
  return { plantId: p.plantId, owner, proposal, type, audit, prop, memory };
}

const READ: ReadLine[] = [
  { itemCode: "CUST-55010", description: "קופסת מתנה אדומה עם חלון", qty: "1000", unitPrice: "2.5" },
  { itemCode: "CUST-55020", description: "קופסת מתנה כחולה בלי חלון", qty: "500", unitPrice: "4" },
];
/** what the office typed: our item codes, and another quantity on the first line */
const TYPED: SaveLine[] = [
  { itemCode: "GL-55010", description: "קופסת מתנה אדומה עם חלון", qty: 1200, unitPrice: "2.5" },
  { itemCode: "GL-55020", description: "קופסת מתנה כחולה בלי חלון", qty: 500, unitPrice: "4" },
];

test("the switch is off (the default): a typed order is saved as always and nothing is recorded, although its mail waits in the queue", async () => {
  const f = await setup("מפעל הקלדה כבוי", false);
  const id = await f.proposal("TYP-70001", READ);
  const made = await f.type("TYP-70001", TYPED);
  assert.ok(made.orderCode);
  assert.deepEqual(await f.audit(), []);
  assert.equal((await f.prop(id)).payload.typedAudit, undefined);
  assert.deepEqual(await f.memory(), [], "and the item memory learns nothing from an order with no read");
});

test("on, the same order number at the same customer: audited like any other, field by field, under the origin 'mail-typed'; one row per field; the item memory learns; the proposal itself is not decided", async () => {
  const f = await setup();
  const id = await f.proposal("TYP-70002", READ);
  const made = await f.type("TYP-70002", TYPED);
  const rows = await f.audit(made.orderCode);
  assert.ok(rows.length > 10, `rows: ${rows.length}`);
  assert.deepEqual([...new Set(rows.map((r) => r.origin))], ["mail-typed"]);
  assert.deepEqual([...new Set(rows.map((r) => r.reader))], ["ai"]);
  const at = (line: number, field: string) => rows.find((r) => r.line_no === line && r.field === field)!;
  assert.deepEqual([at(1, "qty").outcome, at(1, "qty").read_value, at(1, "qty").saved_value], ["changed", "1000", "1200"]);
  assert.deepEqual([at(1, "itemCode").outcome, at(1, "itemCode").read_value, at(1, "itemCode").saved_value], ["changed", "CUST-55010", "GL-55010"]);
  assert.equal(at(2, "qty").outcome, "same");
  assert.equal(at(0, "orderNo").outcome, "same");
  const keys = rows.map((r) => `${r.line_no}|${r.field}`);
  assert.equal(new Set(keys).size, keys.length, "one row per field");
  // the proposal: still waiting for a person (or for the queue's own rules), only marked as used
  const p = await f.prop(id);
  assert.equal(p.status, "pending");
  assert.deepEqual([p.payload.typedAudit?.orderCode, p.payload.typedAudit?.by], [made.orderCode, "number"]);
  // the customer's item memory: the customer's code → ours, seen once, by code and by description
  const mem = await f.memory();
  assert.deepEqual(mem.filter((m) => m.match_kind === "code").map((m) => [m.item_code, m.seen]), [["GL-55010", 1], ["GL-55020", 1]]);
  assert.equal(mem.filter((m) => m.match_kind === "desc").length, 2);
});

test("one row per proposal and field: the same save reported again adds nothing, and closing the proposal later as 'already opened' does not record it again", async () => {
  const f = await setup();
  const id = await f.proposal("TYP-70003", READ);
  const first = await f.type("TYP-70003", TYPED);
  const before = (await f.audit()).length;
  assert.ok(before > 10);
  // the same save reported again (a retry), and a look for a match now: the proposal was already used
  const saved = { customer: CUSTOMER, taxId: "", orderNo: "TYP-70003", due: day(30), spec: {}, lines: TYPED.map((l) => ({ ...l, due: day(30), requested: "", customerPo: "", mergedFrom: "", spec: {} })) };
  assert.equal(await auditTypedOrder({ plantId: f.plantId, displayName: "בעלים" }, saved, { orderCode: first.orderCode, orderNo: "TYP-70003", jobNos: first.jobNos }), 0);
  assert.equal(await matchTypedOrder(f.plantId, saved, first.jobNos), null);
  assert.equal((await f.audit()).length, before);
  assert.equal(await captureManualMatch(f.plantId, id, first.jobNos, "manual-match", "בעלים"), 0, "stage 1 does not record the same proposal again");
  assert.equal(((await raw(`select count(*)::int as n from intake_learning where plant_id = $1`, [f.plantId])) as { n: number }[])[0]!.n, 0);
});

test("only sure matches: another customer, an update mark in the subject, a short number, a mail older than the window, a proposal a manager released, or one that is not waiting — nothing is recorded", async () => {
  const f = await setup();
  await f.proposal("TYP-70010", READ, { customer: "לקוח אחר" });
  await f.proposal("TYP-70011", READ, { subject: "עדכון הזמנה TYP-70011" });
  await f.proposal("711", READ);
  await f.proposal("TYP-70013", READ, { daysAgo: TYPED_WINDOW_DAYS + 1 });
  await f.proposal("TYP-70014", READ, { extra: { dupReleased: true } });
  await f.proposal("TYP-70015", READ, { status: "rejected" });
  for (const no of ["TYP-70010", "TYP-70011", "711", "TYP-70013", "TYP-70014", "TYP-70015", "TYP-79999"]) await f.type(no, TYPED);
  assert.deepEqual(await f.audit(), []);
  // one day inside the window is matched
  const inside = await f.proposal("TYP-70016", READ, { daysAgo: TYPED_WINDOW_DAYS - 1 });
  const made = await f.type("TYP-70016", TYPED);
  assert.ok((await f.audit(made.orderCode)).length > 10);
  assert.equal((await f.prop(inside)).payload.typedAudit?.by, "number");
});

test("no order number was typed: matched by content only when the same items and quantities were opened and the free text points at this mail; 'by phone' with the same lines is not sure", async () => {
  const f = await setup();
  const same: SaveLine[] = [
    { itemCode: "CUST-55010", description: "קופסת מתנה אדומה עם חלון", qty: 1000, unitPrice: "2.6" },
    { itemCode: "CUST-55020", description: "קופסת מתנה כחולה בלי חלון", qty: 500, unitPrice: "4" },
  ];
  const a = await f.proposal("4500099001", READ);
  const phone = await f.type("טלפוני", same);
  assert.deepEqual(await f.audit(phone.orderCode), [], "the same lines, but nothing says it is this mail");
  assert.equal((await f.prop(a)).payload.typedAudit, undefined);
  const byMail = await f.type(`Dana mail ${todayDm()}`, same);
  const rows = await f.audit(byMail.orderCode);
  assert.ok(rows.length > 10);
  assert.deepEqual([...new Set(rows.map((r) => r.origin))], ["mail-typed"]);
  assert.equal(rows.find((r) => r.line_no === 1 && r.field === "unitPrice")!.outcome, "changed");
  assert.equal((await f.prop(a)).payload.typedAudit?.by, "content");
  // another quantity: not the same content
  await f.proposal("4500099002", [{ itemCode: "CUST-55090", description: "מגש קרטון חום גדול", qty: "300", unitPrice: "1" }]);
  const other = await f.type("mail from Levi", [{ itemCode: "CUST-55090", description: "מגש קרטון חום גדול", qty: 350, unitPrice: "1" }]);
  assert.deepEqual(await f.audit(other.orderCode), []);
});

test("an order saved from the proposal's own screen is audited once, as before, under the origin 'mail'", async () => {
  const f = await setup();
  const id = await f.proposal("TYP-70020", READ);
  const made = must(await api.createPurchaseOrder({ customer: CUSTOMER, orderNo: "TYP-70020", dueDate: day(30), spec: {}, lines: TYPED, registerCustomer: false, mailProposalId: id } as never)) as { orderCode: string };
  const rows = await f.audit(made.orderCode);
  assert.deepEqual([...new Set(rows.map((r) => r.origin))], ["mail"]);
  const keys = rows.map((r) => `${r.line_no}|${r.field}|${r.reader}`);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal((await f.prop(id)).payload.typedAudit, undefined);
});

test("plants are isolated: the same customer and number wait in plant A; an order typed in plant B matches nothing, and A's proposal is untouched", async () => {
  const a = await setup("מפעל הקלדה א");
  const id = await a.proposal("TYP-70030", READ);
  const b = await setup("מפעל הקלדה ב");
  const made = await b.type("TYP-70030", TYPED);
  assert.deepEqual(await b.audit(made.orderCode), []);
  assert.equal(await matchTypedOrder(b.plantId, { customer: CUSTOMER, orderNo: "TYP-70030" }, made.jobNos), null);
  assert.equal((await a.prop(id)).payload.typedAudit, undefined);
  assert.deepEqual((await matchTypedOrder(a.plantId, { customer: CUSTOMER, orderNo: "TYP-70030" }, [])), { proposalId: id, by: "number" });
  assert.deepEqual(await a.audit(), []);
});

test("before migration 0309 ran (no memory table): a typed order is saved and audited all the same", async () => {
  const f = await setup("מפעל הקלדה לפני");
  await f.proposal("TYP-70040", READ);
  await raw(`alter table customer_item_memory rename to customer_item_memory_gone`);
  try {
    const made = await f.type("TYP-70040", TYPED);
    const rows = await f.audit(made.orderCode);
    assert.ok(rows.length > 10);
    assert.deepEqual([...new Set(rows.map((r) => r.origin))], ["mail-typed"]);
  } finally {
    await raw(`alter table customer_item_memory_gone rename to customer_item_memory`);
  }
});
