/**
 * ממתין למשלוח מול חשבשבת (the owner 1.12.2026) — החלק של GOLD FLOW: הפקעות שעומדות בתחנת המשלוח, ומה שכבר נרשם על ההזמנות שלהן.
 * קריאה בלבד, בעלים בלבד. חשבשבת נקראת מהמסך דרך הסוכן (hashAsk balance, אותו דוח "יתרה לאספקה"), החשבון ב־rules/ship-hash-recon.ts,
 * והסגירה של מה שבטוח היא ההתאמה הקיימת (api/hash-reconcile.ts), עם שמירה שהפקע עוד בתחנה ועם אותה כמות.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { notesInText } from "@/lib/mes/rules/hash-note-merge";
import type { OrderFacts, ShipJob } from "@/lib/mes/rules/ship-hash-recon";
import { requireMember, requireRole, settle, type Result } from "./core";

export type ShipHashJobs = { jobs: ShipJob[]; facts: OrderFacts[] };

export async function shipHashJobsOf(sql: Sql, plantId: string): Promise<ShipHashJobs> {
  const jobs = await sql<{ wo_id: string; wo_no: string; legacy_no: string; order_id: string; qty: number; item_code: string; customer: string; customer_key: string; order_no: string; job_no: string }>`
    select w.id as wo_id, w.wo_no, coalesce(w.legacy_no, '') as legacy_no, w.order_id, (w.qty + w.boxed_here)::int as qty,
           o.item_code, o.customer, o.order_no, o.job_no,
           coalesce((select c.customer_no from customers c where c.plant_id = w.plant_id and c.name = o.customer order by c.created_at limit 1), '') as customer_key
    from work_orders w
    join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status = 'released'
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
    order by o.customer, w.wo_no
  `;
  const orderIds = JSON.stringify([...new Set(jobs.map((j) => j.order_id))]);
  // כל הפקעות של אותן הזמנות בחשבשבת יכולות להיות על הזמנות אחרות כאן (פקע ישנה = הזמנה משלה): העובדות לכל ההזמנות של הפריטים
  const notes = await sql<{ order_id: string; doc_no: string; hash_note_no: string; internal_note: string }>`
    select l.order_id, d.doc_no, coalesce(d.hash_note_no, '') as hash_note_no, d.internal_note
    from deliveries d join delivery_lines l on l.delivery_id = d.id
    where d.plant_id = ${plantId} and d.status in ('issued', 'shipped') and coalesce(d.kind, 'note') = 'note'
      and l.order_id in (
        select o2.id from orders o2 where o2.plant_id = ${plantId}
          and o2.item_code in (select o.item_code from orders o where o.id in (select jsonb_array_elements_text(${orderIds}::jsonb)))
      )
  `;
  const facts = new Map<string, OrderFacts>();
  for (const n of notes) {
    const f = facts.get(n.order_id) ?? { orderId: n.order_id, recorded: [], hasNote: false };
    f.hasNote = true;
    if (n.doc_no.startsWith("H")) {
      const nums = [n.hash_note_no, ...(notesInText(n.internal_note) ?? []).map((x) => x.n)].map(Number).filter((x) => Number.isInteger(x) && x > 0);
      for (const x of nums) if (!f.recorded.includes(x)) f.recorded.push(x);
    }
    facts.set(n.order_id, f);
  }
  // טיוטות: רק לתצוגה. טיוטה אף פעם לא נחשבת כסופק (CTO 1.12)
  const drafts = await sql<{ order_id: string; qty: number }>`
    select l.order_id, sum(l.qty)::int as qty
    from deliveries d join delivery_lines l on l.delivery_id = d.id
    where d.plant_id = ${plantId} and d.status = 'draft' and l.order_id in (select jsonb_array_elements_text(${orderIds}::jsonb))
    group by l.order_id
  `;
  for (const d of drafts) {
    const f = facts.get(d.order_id) ?? { orderId: d.order_id, recorded: [], hasNote: false };
    f.draftQty = Number(d.qty);
    facts.set(d.order_id, f);
  }
  return {
    jobs: jobs.map((j) => ({
      woId: j.wo_id,
      woNo: j.wo_no,
      legacyNo: j.legacy_no,
      orderId: j.order_id,
      qty: Number(j.qty),
      itemCode: j.item_code,
      customer: j.customer,
      customerKey: j.customer_key,
      orderNo: j.order_no,
      jobNo: j.job_no,
    })),
    facts: [...facts.values()],
  };
}

export const shipHashJobs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ShipHashJobs>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // בעלים בלבד, כמו ההתאמה
      requireRole(member);
      return shipHashJobsOf(await getSql(), member.plantId);
    });
  });
