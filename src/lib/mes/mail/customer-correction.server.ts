/**
 * The intake learns from a delete + reopen with another customer (the owner 8.12.2026). Called once from createPurchaseOrder after the order
 * is saved. It reuses the sender memory the customer resolve already reads (resolveCustomer step 2): a mail contact of the partner that
 * carries the customer's card (partner_contacts, mail/partners.server.ts). No table of its own.
 *
 * Evidence (rules/customer-correction.ts): the same order number was opened before with another customer — a cancelled line of that number
 * (order book / open screen cancel), or a mail proposal whose order was opened and is gone (a full delete). Keyed by the exact address of
 * the mail that carried the order. An address of ours (the office forwarding) is not a key. A contact that a manager placed on a partner
 * is not moved. A reopen with the same customer teaches nothing, and neither does a stock build or a trial plant.
 *
 * Never throws and never changes the saved order: a failure is a line in the server log.
 */
import { getSql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import { isInternal, loadPartners } from "@/lib/mes/mail/partners.server";
import { customerCorrection, type EarlierOpening } from "@/lib/mes/rules/customer-correction";

const WINDOW_DAYS = 60;
const ACTION = "customer-learned";

export type CustomerLearned = { wrong: string; right: string; via: string; senders: string[]; moved: string[] };

type ProposalRow = { id: string; mailbox_id: string; message_id: string; payload: string; result: string; status: string; from_address: string };

/** the order number as the reader gave it, compared as typed (trimmed, case-insensitive) */
const same = (a: unknown, b: string) => String(a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

export async function learnCustomerCorrection(
  member: Pick<Member, "plantId" | "displayName" | "trial">,
  saved: { orderNo: string; customer: string; taxId?: string; orderCode: string; mailProposalId?: string },
): Promise<CustomerLearned | null> {
  try {
    const orderNo = saved.orderNo.trim();
    const customer = saved.customer.trim();
    if (member.trial || !orderNo || !customer) return null;
    const sql = await getSql();

    const earlier: EarlierOpening[] = [];
    // 1. cancelled lines of this number (the line stays, marked), with another customer
    const cancelled = await sql<{ customer: string }>`
      select distinct customer from orders
      where plant_id = ${member.plantId} and order_no = ${orderNo} and not aux and cancelled_at is not null
        and order_code is distinct from ${saved.orderCode} and created_at > now() - make_interval(days => ${WINDOW_DAYS})
    `;
    for (const c of cancelled) earlier.push({ via: "cancelled", customer: c.customer });

    // 2. mail proposals for this number: the reader's customer, and whether the order they opened is gone
    const like = `%${orderNo.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const proposals = await sql<ProposalRow>`
      select p.id, m.mailbox_id, p.message_id, p.payload, p.result, p.status, m.from_address
      from mail_proposals p join mail_messages m on m.id = p.message_id
      where p.plant_id = ${member.plantId} and p.kind = 'new_order' and p.status in ('pending', 'approved')
        and p.created_at > now() - make_interval(days => ${WINDOW_DAYS}) and (p.payload like ${like} or p.id = ${saved.mailProposalId ?? ""})
      order by p.created_at desc limit 20
    `;
    const mine: (ProposalRow & { read: string })[] = [];
    for (const p of proposals) {
      let order: { orderNo?: string; customer?: string } | null = null;
      try {
        order = (JSON.parse(p.payload || "{}") as { order?: { orderNo?: string; customer?: string } | null }).order ?? null;
      } catch {
        order = null;
      }
      if (!order || !same(order.orderNo, orderNo)) continue;
      mine.push({ ...p, read: String(order.customer ?? "").trim() });
      const code = /^נפתחה הזמנה (\S+)/.exec(p.result)?.[1] ?? "";
      if (p.status === "approved" && code && code !== saved.orderCode && order.customer) {
        const live = await sql<{ n: number }>`select count(*)::int as n from orders where plant_id = ${member.plantId} and order_code = ${code} and cancelled_at is null`;
        if (!Number(live[0]?.n)) earlier.push({ via: "removed", customer: String(order.customer) });
      }
    }

    const found = customerCorrection({ customer, taxId: saved.taxId }, earlier);
    if (!found) return null;

    // keyed by who sent it: the exact address of every mail that carried this order number
    const senders = [...new Set(mine.map((p) => p.from_address.trim().toLowerCase()).filter((a) => a.includes("@") && !isInternal(a)))];
    const moved: string[] = [];
    if (senders.length) {
      const book = await loadPartners(member.plantId);
      const partner = book.partners.find((p) => p.customerName === customer && p.role !== "supplier");
      if (partner) {
        for (const email of senders) {
          const current = book.contacts.find((c) => c.email === email);
          if (current?.partnerId === partner.id) continue;
          const holder = current ? book.partners.find((p) => p.id === current.partnerId) : null;
          if (holder?.decidedBy === "manager") continue;
          if (current) await sql`update partner_contacts set partner_id = ${partner.id}, last_seen = now() where plant_id = ${member.plantId} and email = ${email}`;
          else {
            await sql`
              insert into partner_contacts (id, plant_id, partner_id, email, mails, last_seen)
              values (${crypto.randomUUID()}, ${member.plantId}, ${partner.id}, ${email}, 1, now())
              on conflict (plant_id, email) do nothing
            `;
          }
          moved.push(email);
        }
      }
    }
    const learned: CustomerLearned = { wrong: found.wrong, right: customer, via: found.via, senders, moved };
    // the trace, on the mail it came from (the proposals screen's log)
    for (const p of mine.slice(0, 1)) {
      await sql`
        insert into mail_events (id, plant_id, mailbox_id, message_id, proposal_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${p.mailbox_id}, ${p.message_id}, ${p.id}, ${ACTION},
                ${`תיקון לקוח: ${found.wrong} → ${customer} (הזמנה ${orderNo}). נלמד לפי השולח: ${moved.join(", ") || "לא נלמד (אין כתובת חיצונית או שהמנהל קבע)"}`.slice(0, 600)}, ${member.displayName})
      `;
    }
    return learned;
  } catch (error) {
    console.error(`customer correction learning failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}
