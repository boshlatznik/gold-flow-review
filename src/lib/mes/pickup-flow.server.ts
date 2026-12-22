/**
 * The warehouse pickup in one flow (approved design "הזמנה אחת, שני יעדים", decisions 3 and 5): the keeper scans the order (or one pallet),
 * marks what the customer takes (nothing is marked in advance), writes the receiver's name, issues, and the receiver signs on the same phone —
 * with the customer's other open notes offered for the same signature (up to 20, sign-many's rule).
 * Built only from what exists: the scan draft (scanPalletCore), the issue (confirmScanCore → issueDeliveryCore, the regular file path to
 * Hashavshevet — nothing new is written there), and the signature (signNotesCore, pod_method 'warehouse'). The keeper never sees a day,
 * a truck or an address field: a part going by truck is shown disabled with its reason, and only the dispatcher changes it.
 */
import type { Sql } from "@/lib/db";
import { MesError, type Member } from "@/lib/mes/api/core";
import { jobPartMethod, palletsOfPart, partsOf, type WaitingJob } from "@/lib/mes/rules/job-parts";
import { parsePalletCode } from "@/lib/mes/rules/ship-scan";
import { MAX_SIGN_NOTES } from "@/lib/mes/rules/sign-many";
import { docLabel } from "@/lib/mes/rules/delivery-status";

/** a pallet the customer may take now */
export type PickPallet = { woNo: string; qty: number; jobNo: string; item: string };
/** what can't be taken now and why: still in production, and/or held for a truck (its name only; never a day or an address) */
export type PickBlocked = { jobNo: string; item: string; ready: number; inProduction: boolean; truck: string };
export type PickupPick = { customer: string; orderNo: string; pallets: PickPallet[]; blocked: PickBlocked[] };

const MAX_ORDERS = 20;

/** the orders of the scanned code: the customer's whole order (same order number), from a job number, an order number or a pallet */
async function ordersOf(sql: Sql, plantId: string, code: string): Promise<{ id: string; job_no: string; order_no: string; customer: string; description: string; delivery_method: string }[]> {
  const q = code.trim();
  if (!q) return [];
  const pallet = parsePalletCode(q);
  const seed = pallet && "woNo" in pallet
    ? (await sql<{ order_id: string }>`select order_id from work_orders where plant_id = ${plantId} and wo_no = ${pallet.woNo}`)[0]?.order_id ?? ""
    : "";
  return sql<{ id: string; job_no: string; order_no: string; customer: string; description: string; delivery_method: string }>`
    with hit as (
      select customer, coalesce(nullif(lower(trim(order_no)), ''), id) as k from orders
      where plant_id = ${plantId} and (id = ${seed} or job_no = ${q} or lower(trim(coalesce(order_no, ''))) = lower(${q}))
      limit 1
    )
    select o.id, o.job_no, coalesce(o.order_no, '') as order_no, o.customer, coalesce(o.description, '') as description, o.delivery_method
    from orders o join hit on hit.customer = o.customer and coalesce(nullif(lower(trim(o.order_no)), ''), o.id) = hit.k
    where o.plant_id = ${plantId}
    order by o.job_no limit ${MAX_ORDERS}
  `;
}

/** the eligible pallets of a job: those of its parts the customer collects (a part's own method, else the order's) */
export function pickupPalletsOf(job: Pick<WaitingJob, "pallets" | "parts" | "method">): string[] {
  return partsOf(job)
    .filter((part) => jobPartMethod(job, part) === "pickup")
    .flatMap((part) => palletsOfPart(job, part).map((p) => p.woId));
}

export async function pickupPick(sql: Sql, member: Member, code: string): Promise<PickupPick> {
  const orders = await ordersOf(sql, member.plantId, code);
  if (!orders.length) throw new MesError("לא נמצאה הזמנה");
  const ids = orders.map((o) => o.id);
  const ds = await import("@/lib/mes/dispatch.server");
  const [jobs, qty, planned] = await Promise.all([
    ds.waitingJobs(sql, member.plantId, { pickup: true }),
    sql<{ id: string; qty: number }>`select id, coalesce(qty, 0)::int as qty from work_orders where plant_id = ${member.plantId} and order_id = any(${ids}::text[])`,
    sql<{ order_id: string; part: number; truck: string | null; delivery_method: string | null }>`
      select p.order_id, p.part, d.name as truck, p.delivery_method from truck_planned_jobs p left join driver_devices d on d.id = p.device_id
      where p.plant_id = ${member.plantId} and p.order_id = any(${ids}::text[])
    `,
  ]);
  const qtyOf = new Map(qty.map((w) => [w.id, Number(w.qty)]));
  const pallets: PickPallet[] = [];
  const blocked: PickBlocked[] = [];
  for (const o of orders) {
    const job = jobs.find((j) => j.orderId === o.id);
    const method = o.delivery_method === "pickup" ? "pickup" : "delivery";
    const eligible = new Set(job ? pickupPalletsOf(job) : []);
    for (const p of job?.pallets ?? []) if (eligible.has(p.woId)) pallets.push({ woNo: p.woNo, qty: qtyOf.get(p.woId) ?? 0, jobNo: o.job_no, item: o.description });
    // the rest of the job, one disabled row: by truck (its truck), or still in production
    const truckParts = planned.filter((p) => p.order_id === o.id && (p.delivery_method ?? method) !== "pickup");
    const others = (job?.pallets ?? []).filter((p) => !eligible.has(p.woId)).length;
    const nothingYet = !job || job.pallets.length === 0;
    if (others > 0 || truckParts.length > 0 || nothingYet) {
      blocked.push({ jobNo: o.job_no, item: o.description, ready: others, inProduction: nothingYet, truck: truckParts.map((p) => p.truck).find(Boolean) ?? "" });
    }
  }
  return { customer: orders[0]!.customer, orderNo: orders[0]!.order_no, pallets, blocked };
}

export type PickupIssued =
  | { kind: "need"; weights: { itemCode: string; description: string }[]; hsCode: boolean }
  | { kind: "done"; deliveryId: string; docNo: string; customer: string; receiver: string; others: { id: string; docNo: string }[] };

/**
 * Issues one pickup note of the marked pallets. Each pallet is checked again against what may be taken; the user's open draft of this order
 * must hold nothing else (a draft started in /ship-scan stays there). The note is pickup whatever the order says (its part is pickup).
 */
export async function pickupIssue(sql: Sql, member: Member, data: { code: string; woNos: string[]; receiver: string; weights: Record<string, number>; hsCode: string }): Promise<PickupIssued> {
  if (!data.receiver.trim()) throw new MesError("כותבים את שם המקבל");
  const woNos = [...new Set(data.woNos.map((w) => w.trim()).filter(Boolean))];
  if (!woNos.length) throw new MesError("מסמנים לפחות משטח אחד");
  const pick = await pickupPick(sql, member, data.code);
  const allowed = new Set(pick.pallets.map((p) => p.woNo));
  const wrong = woNos.filter((w) => !allowed.has(w));
  if (wrong.length) throw new MesError(`לא לאיסוף עכשיו: ${wrong.join(", ")}`);
  const ship = await import("@/lib/mes/api/ship-scan");
  // what the user already has in a draft of these orders: only the marked pallets, or nothing
  const mine = await sql<{ scan_id: string; wo_no: string }>`
    select s.id as scan_id, w.wo_no from ship_scans s join ship_scan_pallets sp on sp.scan_id = s.id join work_orders w on w.id = sp.wo_id
    where s.plant_id = ${member.plantId} and s.user_id = ${member.userId} and s.customer = ${pick.customer} and s.sent_at is null
  `;
  const extra = mine.filter((m) => !woNos.includes(m.wo_no));
  if (extra.length) throw new MesError(`יש לך טיוטה פתוחה עם ${extra.map((m) => m.wo_no).join(", ")} ב"תעודת משלוח בסריקה". מסיימים או מבטלים אותה שם`);
  const inDraft = new Set(mine.map((m) => m.wo_no));
  for (const woNo of woNos) {
    if (inDraft.has(woNo)) continue;
    const r = await ship.scanPalletCore(member, { code: woNo, samePlace: true });
    if (r.kind !== "added") throw new MesError(`${woNo}: לא נכנס לתעודה`);
  }
  const scan = (await sql<{ id: string; delivery_id: string | null }>`
    select s.id, s.delivery_id from ship_scans s join ship_scan_pallets sp on sp.scan_id = s.id join work_orders w on w.id = sp.wo_id
    where s.plant_id = ${member.plantId} and s.user_id = ${member.userId} and w.wo_no = ${woNos[0]!} limit 1
  `)[0];
  if (!scan) throw new MesError("הטיוטה לא נמצאה");
  if (scan.delivery_id) await sql`update deliveries set delivery_method = 'pickup' where id = ${scan.delivery_id} and plant_id = ${member.plantId} and status = 'draft'`;
  const reply = await ship.confirmScanCore(member, scan.id, { weights: data.weights, hsCode: data.hsCode });
  if (reply.kind === "need") return reply;
  // issued: a pickup note, never a truck stop (the confirm may have synced the method back from the orders)
  await sql`update deliveries set delivery_method = 'pickup' where id = ${reply.deliveryId} and plant_id = ${member.plantId}`;
  await sql`delete from truck_assignments where delivery_id = ${reply.deliveryId} and plant_id = ${member.plantId}`;
  return { kind: "done", deliveryId: reply.deliveryId, docNo: docLabel(reply.docNo), customer: pick.customer, receiver: data.receiver.trim(), others: await openNotesOf(sql, member.plantId, pick.customer, reply.deliveryId) };
}

/** the customer's other issued, unsigned notes: offered for the same signature, up to sign-many's 20 with the new one */
export async function openNotesOf(sql: Sql, plantId: string, customer: string, except: string): Promise<{ id: string; docNo: string }[]> {
  const rows = await sql<{ id: string; doc_no: string }>`
    select id, doc_no from deliveries where plant_id = ${plantId} and customer = ${customer} and status = 'issued' and coalesce(pod_name, '') = '' and id <> ${except}
    order by issued_at desc nulls last limit ${MAX_SIGN_NOTES - 1}
  `;
  return rows.map((r) => ({ id: r.id, docNo: docLabel(r.doc_no) }));
}
