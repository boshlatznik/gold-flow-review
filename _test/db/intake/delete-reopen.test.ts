// the owner 8.12.2026: an order that was deleted (cancelled) could not be opened again — "הזמנה … כבר קלוטה" — and the wrong customer the
// automatic opening took was never learned. Every delete path leaves a number that opens again; a really received order still blocks;
// and a delete + reopen with another customer is learned by the sender of the mail (the memory resolveCustomer already reads).
// All data here is made up (customers, addresses, numbers).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { loadPartners } from "@/lib/mes/mail/partners.server";
import { resolveCustomer } from "@/lib/mes/mail/customer-resolve.server";
import { existingOrderText } from "@/lib/mes/order-read.server";
import { customerCorrection } from "@/lib/mes/rules/customer-correction";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "expected a failure, got ok");
  assert.match((r as { error: string }).error, re);
}

const WRONG = "לקוח שגוי";
const RIGHT = "לקוח נכון";
const SENDER = "user126@example.com";

async function setup() {
  const owner = `dr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל מחיקה" })) as { plantId: string };
  for (const name of [WRONG, RIGHT]) await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3)`, [crypto.randomUUID(), p.plantId, name]);
  const boxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  let n = 0;
  const open = async (orderNo: string, customer: string, extra: Record<string, unknown> = {}, itemCode = `IT-${++n}`) => {
    const made = must(
      await api.createPurchaseOrder({
        customer, orderNo, dueDate: "2026-12-30", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, registerCustomer: false,
        lines: [{ itemCode, description: itemCode, qty: 100, unitPrice: "2", due: "", details: "" }], ...extra,
      } as never),
    ) as { orderCode: string; jobNos: string[] };
    const row = (await raw(`select id, job_no from orders where plant_id = $1 and order_code = $2 order by job_no`, [p.plantId, made.orderCode]))[0] as { id: string; job_no: string };
    return { ...made, orderId: row.id, jobNo: row.job_no };
  };
  /** a mail the pull proposed, carrying this order number with the customer the reader gave */
  const proposal = async (orderNo: string, readCustomer: string, from = SENDER, status = "pending") => {
    const mid = crypto.randomUUID();
    const id = crypto.randomUUID();
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, $5, $6, 'מצורפת', 'processed', '[]')`, [mid, p.plantId, boxId, `g-${mid}`, from, `הזמנה ${orderNo}`]);
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה מהמייל', $4, $5)`, [id, p.plantId, mid, JSON.stringify({ order: { customer: readCustomer, orderNo, lines: [] } }), status]);
    return id;
  };
  const text = async (orderNo: string, customer = "") => existingOrderText(await getSql(), p.plantId, orderNo, customer);
  const contacts = async () => (await raw(`select c.email, p.customer_name from partner_contacts c join partners p on p.id = c.partner_id where c.plant_id = $1 order by c.email`, [p.plantId])) as { email: string; customer_name: string }[];
  return { plantId: p.plantId, open, proposal, text, contacts };
}

test("a cancelled order (order book) does not block its number: same customer and another customer both open again", async () => {
  const t = await setup();
  const first = await t.open("PO-DEL-1", WRONG);
  assert.match(await t.text("PO-DEL-1", WRONG), /כבר קלוטה/, "received: blocks");
  must(await api.cancelOpenedOrder({ orderCode: first.orderCode, reason: "לקוח שגוי" } as never));
  assert.equal(await t.text("PO-DEL-1", WRONG), "", "cancelled: no longer blocks, same customer");
  assert.equal(await t.text("PO-DEL-1", RIGHT), "");
  assert.equal(await t.text("PO-DEL-1"), "", "no customer given: all customers, still nothing");
  must(await api.createPurchaseOrder({ customer: RIGHT, orderNo: "PO-DEL-1", dueDate: "2026-12-30", spec: {}, registerCustomer: false, lines: [{ itemCode: "IT-X", description: "x", qty: 5, unitPrice: "1", due: "", details: "" }] } as never));
  // the one that is received now blocks again
  assert.match(await t.text("PO-DEL-1", RIGHT), /כבר קלוטה/);
  fails(await api.createPurchaseOrder({ customer: RIGHT, orderNo: "PO-DEL-1", dueDate: "2026-12-30", spec: {}, registerCustomer: false, lines: [{ itemCode: "IT-Y", description: "y", qty: 5, unitPrice: "1", due: "", details: "" }] } as never), /כבר קלוטה/);
});

test("a line cancelled on the open screen does not block; one cancelled line of two still leaves the order received", async () => {
  const t = await setup();
  const a = await t.open("PO-DEL-2", WRONG);
  must(await api.deleteOpenOrders({ ids: [a.orderId], reason: "בטעות" }));
  assert.equal(await t.text("PO-DEL-2", WRONG), "");
  // two lines, one cancelled: the other is still a received order
  const both = must(
    await api.createPurchaseOrder({
      customer: WRONG, orderNo: "PO-DEL-3", dueDate: "2026-12-30", spec: {}, registerCustomer: false,
      lines: [{ itemCode: "A-1", description: "a", qty: 1, unitPrice: "1", due: "", details: "" }, { itemCode: "B-1", description: "b", qty: 1, unitPrice: "1", due: "", details: "" }],
    } as never),
  ) as { jobNos: string[] };
  const first = (await raw(`select id from orders where plant_id = $1 and job_no = $2`, [t.plantId, both.jobNos[0]]))[0] as { id: string };
  must(await api.deleteOpenOrders({ ids: [first.id], reason: "שורה אחת" }));
  assert.match(await t.text("PO-DEL-3", WRONG), new RegExp(`פקעות: ${both.jobNos[1]}$`), "only the live line is listed");
});

test("a full delete (release screen) leaves nothing behind; a line whose every job was cancelled is not a received order", async () => {
  const t = await setup();
  const o = await t.open("PO-DEL-4", WRONG);
  const adv = must(await api.advanceOrder({ orderId: o.orderId, qty: 100, gross: 100 })) as { id: string };
  must(await api.removeDraft({ woId: adv.id, mode: "delete" } as never));
  assert.equal((await raw(`select count(*)::int as n from orders where order_no = 'PO-DEL-4'`))[0].n, 0);
  assert.equal(await t.text("PO-DEL-4", WRONG), "");
  // every job of the line cancelled (a dissolved combination): not received any more, like the mail duplicate checks
  const p = await t.open("PO-DEL-5", WRONG);
  const wo = must(await api.advanceOrder({ orderId: p.orderId, qty: 100, gross: 100 })) as { id: string };
  assert.match(await t.text("PO-DEL-5", WRONG), /כבר קלוטה/);
  await raw(`update work_orders set status = 'cancelled' where id = $1`, [wo.id]);
  assert.equal(await t.text("PO-DEL-5", WRONG), "");
});

test("archived and aux behave as before: an archived order still blocks; an aux-only order has no job list", async () => {
  const t = await setup();
  const o = await t.open("PO-ARC-1", WRONG);
  await raw(`update orders set archived_at = now() where id = $1`, [o.orderId]);
  assert.match(await t.text("PO-ARC-1", WRONG), /כבר קלוטה/, "archived was received: still blocks (unchanged)");
  const die = await t.open("PO-ARC-2", WRONG, {}, "SH03");
  assert.equal(await t.text("PO-ARC-2", WRONG), "הזמנה PO-ARC-2 כבר קלוטה.");
  assert.ok(die.jobNo);
});

test("a failure in the middle of opening still leaves nothing behind (the rollback)", async () => {
  const t = await setup();
  // the insert of the second line fails (a trigger stands in for any database error) after the first line went in
  await raw(`create or replace function dr_boom() returns trigger language plpgsql as $$ begin if new.item_code = 'R-2' then raise exception 'boom'; end if; return new; end $$`);
  await raw(`create trigger dr_boom_t before insert on orders for each row execute function dr_boom()`);
  fails(
    await api.createPurchaseOrder({
      customer: WRONG, orderNo: "PO-RB-1", dueDate: "2026-12-30", spec: {}, registerCustomer: false,
      lines: [{ itemCode: "R-1", description: "r", qty: 1, unitPrice: "1", due: "", details: "" }, { itemCode: "R-2", description: "r", qty: 1, unitPrice: "1", due: "", details: "" }],
    } as never),
    /./,
  );
  assert.equal((await raw(`select count(*)::int as n from orders where order_no = 'PO-RB-1'`))[0].n, 0, "the first line was taken back");
  assert.equal(await t.text("PO-RB-1", WRONG), "", "so the retry is not blocked");
  await raw(`drop trigger dr_boom_t on orders`);
});

test("delete + reopen with another customer is learned by the sender; the next mail from that sender gets the right customer", async () => {
  const t = await setup();
  const pid = await t.proposal("PO-LRN-1", WRONG);
  const first = await t.open("PO-LRN-1", WRONG, { mailProposalId: pid });
  must(await api.cancelOpenedOrder({ orderCode: first.orderCode, reason: "לקוח שגוי" } as never));
  assert.deepEqual(await t.contacts(), [], "nothing learned from the first opening or the delete alone");
  await t.open("PO-LRN-1", RIGHT);
  assert.deepEqual(await t.contacts(), [{ email: SENDER, customer_name: RIGHT }]);
  const log = (await raw(`select detail from mail_events where plant_id = $1 and action = 'customer-learned'`, [t.plantId])) as { detail: string }[];
  assert.equal(log.length, 1);
  assert.match(log[0]!.detail, new RegExp(`${WRONG} → ${RIGHT}`));
  // a following mail from the same sender, naming no customer
  const next = await resolveCustomer(t.plantId, { sender: SENDER });
  assert.deepEqual([next.name, next.by], [RIGHT, "sender"]);
});

test("a full delete (no line left) + reopen is learned from the mail's read; keeping the same customer teaches nothing", async () => {
  const t = await setup();
  const pid = await t.proposal("PO-LRN-2", WRONG, "user127@example.com", "pending");
  const first = await t.open("PO-LRN-2", WRONG, { mailProposalId: pid });
  const row = (await raw(`select result, status from mail_proposals where id = $1`, [pid]))[0] as { result: string; status: string };
  assert.equal(row.status, "approved", "the proposal records the first opening");
  // the office removes it completely
  const adv = must(await api.advanceOrder({ orderId: first.orderId, qty: 100, gross: 100 })) as { id: string };
  must(await api.removeDraft({ woId: adv.id, mode: "delete" } as never));
  // the same customer again: no correction
  await t.open("PO-LRN-2", WRONG);
  assert.deepEqual(await t.contacts(), []);
  await raw(`delete from orders where order_no = 'PO-LRN-2'`);
  // another customer: the reader was wrong
  await t.open("PO-LRN-2", RIGHT);
  assert.deepEqual(await t.contacts(), [{ email: "user127@example.com", customer_name: RIGHT }]);
});

test("not learned: our own address (the office forwarding); a contact a manager placed stays where it is", async () => {
  const t = await setup();
  const mine = await t.proposal("PO-LRN-3", WRONG, "user18@example.com");
  const a = await t.open("PO-LRN-3", WRONG, { mailProposalId: mine });
  must(await api.cancelOpenedOrder({ orderCode: a.orderCode, reason: "x" } as never));
  await t.open("PO-LRN-3", RIGHT);
  assert.deepEqual(await t.contacts(), [], "an address of ours is no key");
  // a contact a manager placed on a partner is not moved
  await loadPartners(t.plantId); // the customers' cards become partners the first time the book is read
  const book = (await raw(`select id from partners where plant_id = $1 and customer_name = $2`, [t.plantId, WRONG])) as { id: string }[];
  await raw(`update partners set decided_by = 'manager' where id = $1`, [book[0]!.id]);
  await raw(`insert into partner_contacts (id, plant_id, partner_id, email, mails) values ($1, $2, $3, 'user128@example.com', 1)`, [crypto.randomUUID(), t.plantId, book[0]!.id]);
  const pid = await t.proposal("PO-LRN-4", WRONG, "user128@example.com");
  const b = await t.open("PO-LRN-4", WRONG, { mailProposalId: pid });
  must(await api.cancelOpenedOrder({ orderCode: b.orderCode, reason: "x" } as never));
  await t.open("PO-LRN-4", RIGHT);
  assert.deepEqual((await t.contacts()).map((c) => c.customer_name), [WRONG], "the manager's mapping stays");
});

test("customerCorrection: another customer is a correction; the same one, in another spelling or by tax id, is not; no customer means nothing", () => {
  assert.deepEqual(customerCorrection({ customer: "לקוח נכון" }, [{ via: "cancelled", customer: "לקוח שגוי" }]), { wrong: "לקוח שגוי", via: "cancelled" });
  assert.equal(customerCorrection({ customer: "אלפא פלסטיק בע״מ" }, [{ via: "removed", customer: "אלפא פלסטיק" }]), null);
  assert.equal(customerCorrection({ customer: "חברה אחת", taxId: "510000003" }, [{ via: "removed", customer: "שם אחר לגמרי", taxId: "510000003" }]), null);
  assert.equal(customerCorrection({ customer: "" }, [{ via: "removed", customer: "לקוח שגוי" }]), null);
  assert.equal(customerCorrection({ customer: "לקוח נכון" }, []), null);
});
