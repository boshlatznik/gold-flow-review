/**
 * Hand-typed orders teach too (design stage 6; docs/specs/intake-learning-build.md §5, CTO 26.11.2026).
 *
 * The case: the mail was read and its proposal waits in the queue, and the office typed the order on the order screen without opening
 * the proposal. `order_field_audit` never saw it, because the save did not start from the proposal. Here, right after such a save, the
 * order is matched to its mail and then audited exactly like an order saved from the proposal (`auditSavedOrder`), and the customer's
 * item memory learns from it (`rememberFromSave`).
 *
 * Only sure matches, by the rules the queue already uses:
 * - by number: the same order number (`baseOrderNo`, at least 4 characters, as `openedByNumber`) at the same customer
 *   (`sameCustomer`), the subject carries no update / cancel / repeat mark, and no manager said "a new order anyway".
 * - by content, when the typed order has no order number in its field ("a worker mail 12.11"): `contentKnown` on the jobs of this save
 *   only, and only its `sure` answer (the same items and quantities, and the free text points at this mail).
 * Several proposals match: the newest. No sure match: nothing is written.
 *
 * The window: the proposal was written in the last TYPED_WINDOW_DAYS days. 30 is the window `learnFromSaved` already uses to pair a
 * saved order with its stored reads (ai/compare.server.ts) and the one `closeSureDuplicates` sweeps; it is inside the 45 days in which
 * `auditFields` can still tell which due date the form would have offered (`daysSince`), and inside the 90 days `contentKnown` looks back.
 *
 * One row per proposal and field: the proposal is claimed first (`payload.typedAudit`, one atomic update), and a claimed proposal is
 * never audited again — not here, and not by the stage-1 capture when it is later closed as "already opened" (learning-capture).
 * Rows carry the origin "mail-typed". Behind the owner's switch `plants.intake_learning_capture`, off by default.
 *
 * It only records, after the order was saved: no proposal is closed or changed in any other way, and it never throws.
 */
import { getSql } from "@/lib/db";
import { hasOrderNumber } from "@/lib/mes/mail/content-match";
import { contentKnown } from "@/lib/mes/mail/content-match.server";
import { learningCaptureOn } from "@/lib/mes/mail/learning-capture.server";
import { baseOrderNo, updateMarkers } from "@/lib/mes/mail/order-update";
import { sameCustomer } from "@/lib/mes/mail/order-update.server";
import type { JobRow } from "@/lib/mes/mail/thread-jobs.server";
import type { PulledOrder } from "@/lib/mes/po-read";
import type { SavedOrder } from "@/lib/mes/rules/order-audit";

export const TYPED_WINDOW_DAYS = 30;
/** the origin of the audit rows of an order that was typed by hand and matched to its mail */
export const TYPED_ORIGIN = "mail-typed";
const MAX_PENDING = 200;
const MIN_NUMBER = 4;

type Waiting = { id: string; payload: string; subject: string; from_address: string; from_name: string; excerpt: string; received_at: string | null };
type Stored = { order?: PulledOrder | null; dupReleased?: boolean; gate?: { reason?: string }; typedAudit?: unknown };
export type TypedMatch = { proposalId: string; by: "number" | "content" };

function stored(payload: string): Stored | null {
  try {
    return JSON.parse(payload || "{}") as Stored;
  } catch {
    return null;
  }
}

/** The waiting proposal this typed order came from, when it is sure. null — none */
export async function matchTypedOrder(plantId: string, saved: Pick<SavedOrder, "customer" | "orderNo">, jobNos: string[]): Promise<TypedMatch | null> {
  const sql = await getSql();
  const waiting = await sql<Waiting>`
    select p.id, p.payload, m.subject, m.from_address, m.from_name, m.excerpt, m.received_at::text as received_at
    from mail_proposals p join mail_messages m on m.id = p.message_id
    where p.plant_id = ${plantId} and p.kind = 'new_order' and p.status in ('pending', 'blocked')
      and p.created_at > now() - make_interval(days => ${TYPED_WINDOW_DAYS})
    order by p.created_at desc
    limit ${MAX_PENDING}
  `;
  const mine: { row: Waiting; order: PulledOrder }[] = [];
  for (const row of waiting) {
    const p = stored(row.payload);
    const order = p?.order;
    // a manager already said "a new order anyway" / "this is an order", or this proposal was already used
    if (!p || !order || !Array.isArray(order.lines) || !order.lines.length || p.dupReleased || p.typedAudit || /^המנהל סימן/.test(String(p.gate?.reason ?? ""))) continue;
    if (!sameCustomer(String(order.customer ?? ""), saved.customer)) continue;
    mine.push({ row, order });
  }
  if (!mine.length) return null;
  const no = baseOrderNo(saved.orderNo);
  if (hasOrderNumber(saved.orderNo) && no.length >= MIN_NUMBER) {
    const hit = mine.find(({ row, order }) => baseOrderNo(String(order.orderNo ?? "")) === no && !updateMarkers(row.subject, String(order.orderNo ?? "")).length);
    return hit ? { proposalId: hit.row.id, by: "number" } : null;
  }
  // no order number was typed: by content, on the jobs of this save only
  if (!jobNos.length) return null;
  const jobs = await sql<JobRow>`
    select o.job_no, o.order_no, o.customer, o.description, coalesce(nullif(o.lot, ''), o.details) as details, o.center_traits, o.item_code, o.qty_ordered,
           (o.created_at at time zone 'Asia/Jerusalem')::date::text as opened_on,
           (select count(*) from work_orders w where w.order_id = o.id and w.status in ('released', 'held'))::int as floor,
           (select count(*) from work_orders w where w.order_id = o.id and w.status = 'draft')::int as draft,
           (select count(*) from work_orders w where w.order_id = o.id and w.status <> 'cancelled')::int as any_wo
    from orders o
    where o.plant_id = ${plantId} and o.cancelled_at is null and not o.aux and o.job_no in (select jsonb_array_elements_text(${JSON.stringify(jobNos.slice(0, 60))}::jsonb))
  `;
  if (!jobs.length) return null;
  for (const { row, order } of mine) {
    const mail = { at: row.received_at ? new Date(row.received_at) : null, from: row.from_address, fromName: row.from_name, subject: row.subject, body: row.excerpt };
    const known = (await contentKnown(plantId, order, mail, jobs)).known;
    if (known && known.basis === "content" && known.sure === true && !updateMarkers(row.subject).length) return { proposalId: row.id, by: "content" };
  }
  return null;
}

/**
 * The hook of createPurchaseOrder for an order saved with no proposal and no dropped file (one line there). Returns how many audit
 * rows were written: 0 — the switch is off, a trial plant, no sure match, the proposal was already used, or a failure.
 */
export async function auditTypedOrder(
  member: { plantId: string; displayName: string; trial?: unknown },
  saved: SavedOrder,
  order: { orderCode: string; orderNo: string; jobNos: string[] },
): Promise<number> {
  try {
    if (member.trial || !saved.customer.trim() || !saved.lines.length) return 0;
    if (!(await learningCaptureOn(member.plantId))) return 0;
    const match = await matchTypedOrder(member.plantId, saved, order.jobNos);
    if (!match) return 0;
    const sql = await getSql();
    // one row per proposal and field: the proposal is claimed once
    const mark = { orderCode: order.orderCode, by: match.by, at: new Date().toISOString() };
    const claimed = await sql<{ id: string }>`
      update mail_proposals set payload = (coalesce(nullif(payload, ''), '{}')::jsonb || jsonb_build_object('typedAudit', ${JSON.stringify(mark)}::jsonb))::text
      where id = ${match.proposalId} and plant_id = ${member.plantId} and status in ('pending', 'blocked')
        and (coalesce(nullif(payload, ''), '{}')::jsonb -> 'typedAudit') is null
      returning id
    `;
    if (!claimed[0]) return 0;
    const { auditSavedOrder } = await import("@/lib/mes/order-audit.server");
    const rows = await auditSavedOrder(member as Parameters<typeof auditSavedOrder>[0], { mailProposalId: match.proposalId, readId: "" }, saved, order);
    const { rememberFromSave } = await import("@/lib/mes/mail/item-memory.server");
    await rememberFromSave(member, { mailProposalId: match.proposalId }, { customer: saved.customer, lines: saved.lines, spec: saved.spec }, order);
    // these rows are of a typed order: the office did not see the read when it typed
    await sql`update order_field_audit set origin = ${TYPED_ORIGIN} where plant_id = ${member.plantId} and order_code = ${order.orderCode} and origin = 'mail'`;
    return rows;
  } catch (error) {
    console.error(`typed order audit failed: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}
