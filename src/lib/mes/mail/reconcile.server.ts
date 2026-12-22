/**
 * התור מול ההזמנות שכבר נפתחו, חי (תוכנית הקליטה T1, 22.11.2026; הכלל ב־reconcile.ts): reconcileOpenProposals עובר על כל פריט
 * "הזמנה חדשה" שממתין או חסום, ובודק שוב אם ההזמנה כבר פתוחה ב־GOLD FLOW. נקרא אחרי כל שמירת הזמנה (בכל מסלול), אחרי כל משיכת
 * דואר, ומהכפתור "בדיקה מחדש" במסך האישורים.
 *
 * • התאמה ודאית, והמתג של המפעל דולק (plants.intake_auto_close_duplicates, כבוי כברירת מחדל — רק הבעלים מדליק): הפריט נדחה על ידי
 *   המערכת עם "כפילות – נפתח כ-<מספר ההזמנה אצלנו> (אוטומטי)", ושורה ביומן. מנהל יכול להחזיר אותו לתור (releaseDuplicate).
 * • המתג כבוי, או התאמה חלשה: רק הטקסט שעל הכרטיס מתעדכן (payload.reconcile). שום דבר לא נסגר.
 * • לא נוגעים: פריט שמנהל שחרר ("הזמנה חדשה בכל זאת") או סימן "זו הזמנה", ופריט שהנושא שלו אומר עדכון / ביטול / חוזר.
 * dryRun — אותה בדיקה בלי לכתוב כלום: מה היה נסגר.
 *
 * לא עושה: לא פותח, לא משנה ולא מבטל שום הזמנה.
 */
import { getSql } from "@/lib/db";
import { orderNumbers } from "@/lib/mes/mail/classify";
import { autoCloseOn } from "@/lib/mes/mail/content-match.server";
import { updateMarkers } from "@/lib/mes/mail/order-update";
import { reconcileOne, reconcileReason, type OpenRow, type Reconciled } from "@/lib/mes/mail/reconcile";
import type { PulledOrder } from "@/lib/mes/po-read";

export type ReconcileItem = {
  id: string;
  subject: string;
  status: string;
  sure: boolean;
  orderCode: string;
  text: string;
  closed: boolean;
  /** לבדיקה בלי סגירה (dryRun): מי שלח, מתי, איזו הזמנה נמצאה ולמה */
  sender: string;
  receivedAt: string;
  orderNo: string;
  customer: string;
  jobs: string[];
  /** במה תאם: מספר / לקוח / מק״ט (reconcile.ts) */
  matched: string[];
  /** המספר שהושווה ומאיפה: document / subject / body */
  number: string;
  numberFrom: string;
};
export type ReconcileResult = { checked: number; sure: number; weak: number; closed: number; /** כרטיסים שהטקסט שלהם עודכן (בלי אלה שנסגרו) */ written: number; autoClose: boolean; items: ReconcileItem[] };

type Pending = { id: string; kind: string; status: string; payload: string; message_id: string; mailbox_id: string; subject: string; excerpt: string; from_address: string; received_at: string | null };
type Stored = { order?: PulledOrder | null; dupReleased?: boolean; gate?: { reason?: string }; reconcile?: { text?: string; sure?: boolean } };

/** ההזמנות של המפעל שאפשר להתאים אליהן: שנה וחצי אחורה. מבוטלת, או שכל הפקעות שלה בוטלו — dead */
async function openRows(plantId: string): Promise<OpenRow[]> {
  const sql = await getSql();
  const rows = await sql<{ job_no: string; order_no: string; order_code: string | null; customer: string; tax_id: string | null; item_code: string; cancelled: boolean; wo_total: number; wo_live: number; wo_open: number }>`
    select o.job_no, o.order_no, o.order_code, o.customer, c.tax_id, o.item_code, (o.cancelled_at is not null) as cancelled,
           (select count(*) from work_orders w where w.order_id = o.id)::int as wo_total,
           (select count(*) from work_orders w where w.order_id = o.id and w.status <> 'cancelled')::int as wo_live,
           (select count(*) from work_orders w where w.order_id = o.id and w.status in ('draft', 'released', 'held'))::int as wo_open
    from orders o left join customers c on c.plant_id = o.plant_id and c.name = o.customer
    where o.plant_id = ${plantId} and not o.aux and o.order_no <> '' and o.created_at > now() - interval '540 days'
    order by o.created_at desc
    limit 8000
  `;
  return rows.map((r) => ({
    jobNo: r.job_no,
    orderNo: r.order_no,
    orderCode: String(r.order_code ?? ""),
    customer: r.customer,
    taxId: String(r.tax_id ?? ""),
    itemCode: r.item_code,
    dead: Boolean(r.cancelled) || (Number(r.wo_total) > 0 && Number(r.wo_live) === 0),
    finished: Number(r.wo_live) > 0 && Number(r.wo_open) === 0,
  }));
}

/**
 * writeWeak: האם גם התאמות חלשות נכתבות לכרטיס. ברירת המחדל כן (המסלולים האוטומטיים: אחרי שמירה ואחרי משיכה); המעבר הידני של
 * "החל" במסך מעביר false ורק אם סומנה "כלול גם התאמות חלשות" — true (מנהל הקליטה, 22.11).
 */
export async function reconcileOpenProposals(plantId: string, opts: { dryRun?: boolean; mailboxId?: string; writeWeak?: boolean } = {}): Promise<ReconcileResult> {
  const writeWeak = opts.writeWeak !== false;
  const sql = await getSql();
  const autoClose = await autoCloseOn(plantId);
  const out: ReconcileResult = { checked: 0, sure: 0, weak: 0, closed: 0, written: 0, autoClose, items: [] };
  const pending = await sql<Pending>`
    select p.id, p.kind, p.status, p.payload, m.id as message_id, m.mailbox_id, m.subject, m.excerpt, m.from_address, m.received_at::text as received_at
    from mail_proposals p join mail_messages m on m.id = p.message_id
    where p.plant_id = ${plantId} and p.kind = 'new_order' and p.status in ('pending', 'blocked')
      and (${opts.mailboxId ?? ""} = '' or m.mailbox_id = ${opts.mailboxId ?? ""})
    order by p.created_at desc
    limit 300
  `;
  if (!pending.length) return out;
  const rows = await openRows(plantId);
  for (const p of pending) {
    let payload: Stored = {};
    try {
      payload = JSON.parse(p.payload || "{}") as Stored;
    } catch {
      continue;
    }
    const order = payload.order ?? null;
    // מנהל כבר אמר "הזמנה חדשה בכל זאת" / "זו הזמנה": ההחלטה שלו
    if (!order || payload.dupReleased || /^המנהל סימן/.test(String(payload.gate?.reason ?? ""))) continue;
    out.checked += 1;
    const found: Reconciled | null = reconcileOne(
      { orderNo: String(order.orderNo ?? ""), customer: String(order.customer ?? ""), taxId: String(order.taxId ?? ""), itemCodes: (order.lines ?? []).map((l) => String(l?.itemCode ?? "")) },
      rows,
      { subject: orderNumbers(p.subject), body: orderNumbers(String(p.excerpt ?? "").slice(0, 2000)) },
    );
    if (!found) {
      // ההזמנה שנמצאה קודם כבר לא שם (בוטלה): הטקסט יורד מהכרטיס
      if (payload.reconcile && !opts.dryRun && (writeWeak || payload.reconcile.sure)) await sql`update mail_proposals set payload = ${JSON.stringify({ ...payload, reconcile: undefined })} where id = ${p.id} and status in ('pending', 'blocked')`;
      continue;
    }
    // עדכון / ביטול / חוזר בנושא: לא כפילות שנסגרת — אדם מחליט
    const marked = updateMarkers(p.subject, String(order.orderNo ?? "")).length > 0;
    const sure = found.sure && !marked;
    if (sure) out.sure += 1;
    else out.weak += 1;
    const item: ReconcileItem = {
      id: p.id,
      subject: p.subject,
      status: p.status,
      sure,
      orderCode: found.orderCode,
      text: found.text,
      closed: false,
      sender: p.from_address,
      receivedAt: p.received_at ?? "",
      orderNo: found.orderNo,
      customer: found.customer,
      jobs: found.jobs,
      matched: found.matched,
      number: found.number,
      numberFrom: found.from,
    };
    out.items.push(item);
    if (opts.dryRun) continue;
    // התאמה חלשה בלי "כלול גם חלשות": לא נוגעים בכרטיס בכלל
    if (!sure && !writeWeak) continue;
    if (sure && autoClose) {
      const reason = reconcileReason(found.orderCode, found.orderNo);
      const done = await sql<{ id: string }>`
        update mail_proposals set status = 'rejected', decided_by_name = 'מערכת', decided_at = now(), reason = ${reason},
               payload = ${JSON.stringify({ ...payload, reconcile: { at: new Date().toISOString(), sure: true, text: found.text, orderCode: found.orderCode, jobs: found.jobs }, autoDuplicate: true })}
        where id = ${p.id} and plant_id = ${plantId} and status in ('pending', 'blocked') returning id
      `;
      if (!done[0]) continue;
      await sql`
        insert into mail_events (id, plant_id, mailbox_id, message_id, proposal_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${plantId}, ${p.mailbox_id}, ${p.message_id}, ${p.id}, 'duplicate', ${`נסגר לבד — ${reason} · ${found.text}`.slice(0, 600)}, 'מערכת')
      `;
      item.closed = true;
      out.closed += 1;
      continue;
    }
    // רק הטקסט שעל הכרטיס, וכותבים רק כשהוא השתנה
    if (payload.reconcile?.text !== found.text || payload.reconcile?.sure !== sure) {
      out.written += 1;
      await sql`
        update mail_proposals set payload = ${JSON.stringify({ ...payload, reconcile: { at: new Date().toISOString(), sure, text: found.text, orderCode: found.orderCode, jobs: found.jobs } })}
        where id = ${p.id} and status in ('pending', 'blocked')
      `;
    }
  }
  return out;
}

/** אחרי שמירת הזמנה, בכל מסלול: כשל כאן לא מפיל את השמירה */
export async function reconcileAfterSave(plantId: string): Promise<void> {
  await reconcileOpenProposals(plantId).catch((error: unknown) => {
    console.error(`queue reconcile failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}
