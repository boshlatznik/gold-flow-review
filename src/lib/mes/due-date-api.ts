/**
 * תאריך אספקה: שינוי עם סיבה, בלי לדרוס את התאריך המקורי.
 *
 * • previewDueChange: "בדיקה" — מה יתעדכן, מה לא, ומה יקרה להתראה.
 * • changeDueDate / rescheduleDelivery: שמירה (אותה פעולה, משני מסכים).
 *
 * לא עושה: לא נוגע בתעודות שהופקו, בפקעות שסופקו או בכמות שנשלחה; לא שולח מייל ללקוח.
 */
import { createServerFn } from "@tanstack/react-start";
// trialAuthMiddleware: פעולות שנפתחו גם למפעלי ניסיון (בעלים 24.10, רצפת הניסיון) — הבידוד לפי plant_id, הנעילה ב־assertTrialOpen
import { authMiddleware, trialAuthMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { scoreJob, DELAY_REASONS, DUE_REASONS } from "@/lib/mes/brief";
import { BriefError, iso, managerPlant, openJobs, plantDay, settle } from "@/lib/mes/brief-api";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { parseSpec, heDate } from "@/lib/mes/catalog";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { stockByOrder } from "@/lib/mes/api/stock";
import { assertTrialOpen, type Result } from "@/lib/mes/api/core";
import { dueLabel } from "@/lib/mes/rules/due-waiting";
import { TWO_SIDED } from "@/lib/mes/rules/two-sided";

/* ───────────── שינוי תאריך אספקה ─────────────
 * התאריך שייך להזמנה (orders.due_date — המעודכן). original_due_date ננעל בפתיחה (טריגר במיגרציה 0032).
 * שינוי: תאריך חדש (לא ריק, לא לפני היום, יום עבודה), סיבה (בקשת לקוח / עיכוב ייצור / חומר חסר / תחנה תפוסה / אחר + פירוט).
 * או "ממתין ללא תאריך" (waiting, בעלים 29.10.2026): orders.due_waiting, התאריך האחרון נשאר מתחת; בחירת תאריך מנקה.
 * מעדכן את ההזמנה — ולכן את הפקעות הפתוחות שלה ואת יתרת "ממתינות למשלוח". לא נוגע בתעודות שהופקו,
 * בפקעות שסופקו או בכמות שכבר נשלחה — ומציג מה לא עודכן. נרשם ב־delivery_slips ובתנועות של כל פקע פתוחה.
 */

export type DueChangeInput = { woId: string; orderId: string; dueDate: string; waiting: boolean; reason: string; note: string };

export type DuePreview = {
  orderId: string;
  woNo: string;
  customer: string;
  original: string;
  current: string;
  /** ההזמנה ממתינה עכשיו ללא תאריך (current = התאריך האחרון שמתחת) */
  currentWaiting: boolean;
  /** "" כשהשינוי הוא אל "ממתין ללא תאריך" */
  next: string;
  nextWaiting: boolean;
  /** פער בימים: חדש מול המקור */
  gapDays: number;
  /** יתעדכנו (בדו־צדדית — גם פקעות הצד השני) */
  openJobs: string[];
  /** פקע דו־צדדית: ההזמנה של הצד השני, שמשתנה יחד (בעלים 30.10) */
  twin: { orderId: string; jobNo: string; current: string; currentWaiting: boolean } | null;
  waitingQty: number;
  /** לא יתעדכנו */
  untouched: string[];
  /** ההתראה אחרי השינוי */
  alertAfter: string;
};

function dueInput(input: unknown): DueChangeInput {
  const row = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const s = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");
  const waiting = row.waiting === true;
  return { woId: s(row.woId, 80), orderId: s(row.orderId, 80), dueDate: waiting ? "" : s(row.dueDate, 10), waiting, reason: s(row.reason, 80), note: s(row.note, 240) };
}

function dayGap(from: string, to: string): number {
  const a = Date.parse(`${from}T12:00:00Z`);
  const b = Date.parse(`${to}T12:00:00Z`);
  return Number.isNaN(a) || Number.isNaN(b) ? 0 : Math.round((b - a) / 86400000);
}

async function analyzeDue(plantId: string, data: DueChangeInput): Promise<DuePreview> {
  if (!data.waiting) {
    if (!data.dueDate) throw new BriefError("בחרו תאריך אספקה חדש, או \"ממתין ללא תאריך\"");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.dueDate)) throw new BriefError("בחרו תאריך ביומן");
    if (data.dueDate < plantDay()) throw new BriefError("התאריך החדש צריך להיות מהיום והלאה");
    const [dy, dm, dd] = data.dueDate.split("-").map(Number);
    const picked = new Date(dy ?? 0, (dm ?? 1) - 1, dd ?? 1);
    if (picked.getFullYear() !== dy || picked.getMonth() !== (dm ?? 1) - 1 || picked.getDate() !== dd) throw new BriefError("התאריך לא קיים ביומן");
    if (!isBusinessDay(picked)) throw new BriefError("בחרו יום עבודה: ראשון עד חמישי, לא חג");
  }
  const known = [...DUE_REASONS, ...DELAY_REASONS] as readonly string[];
  if (!data.reason || !known.includes(data.reason)) throw new BriefError("בחרו סיבה לשינוי התאריך");
  if (data.reason === "אחר" && data.note.length < 2) throw new BriefError("פרטו את הסיבה");
  const sql = await getSql();
  const orders = await sql<{ id: string; job_no: string; customer: string; due_date: unknown; due_waiting: boolean; original_due_date: unknown }>`
    select o.id, o.job_no, o.customer, o.due_date, o.due_waiting, o.original_due_date from orders o
    where o.plant_id = ${plantId}
      and (o.id = ${data.orderId} or o.id = (select w.order_id from work_orders w where w.id = ${data.woId} and w.plant_id = ${plantId}))
    limit 1
  `;
  const order = orders[0];
  if (!order) throw new BriefError("ההזמנה לא נמצאה");
  const current = iso(order.due_date);
  const currentWaiting = Boolean(order.due_waiting);
  // פקע דו־צדדית (בעלים 30.10: "כן" — השינוי חל על שני הצדדים): הצד השני הוא אותו מספר עם D / בלי D, בהזמנה משלו
  const twins = await sql<{ id: string; job_no: string; due_date: unknown; due_waiting: boolean }>`
    select distinct o.id, o.job_no, o.due_date, o.due_waiting
    from work_orders w
    join work_orders t on t.plant_id = w.plant_id and t.order_id <> w.order_id and t.job_type = ${TWO_SIDED}
      and (t.wo_no = w.wo_no || 'D' or w.wo_no = t.wo_no || 'D')
    join orders o on o.id = t.order_id and o.cancelled_at is null
    where w.order_id = ${order.id} and w.plant_id = ${plantId} and w.job_type = ${TWO_SIDED}
  `;
  const twin = twins[0] ? { orderId: twins[0].id, jobNo: twins[0].job_no, current: iso(twins[0].due_date), currentWaiting: Boolean(twins[0].due_waiting) } : null;
  // כבר במצב המבוקש — רק כשגם הצד השני כבר שם
  const twinThere = !twin || (data.waiting ? twin.currentWaiting : !twin.currentWaiting && twin.current === data.dueDate);
  if (data.waiting && currentWaiting && twinThere) throw new BriefError("ההזמנה כבר ממתינה ללא תאריך");
  // ממתינה: גם התאריך האחרון שמתחת הוא בחירה חדשה (מנקה את ההמתנה)
  if (!data.waiting && !currentWaiting && current === data.dueDate && twinThere) throw new BriefError("זה כבר תאריך האספקה של הפקע");
  const jobs = await sql<{ id: string; wo_no: string; status: string; sheet_ups: number }>`
    select id, wo_no, status, sheet_ups from work_orders where order_id = ${order.id} and plant_id = ${plantId} order by wo_no
  `;
  const twinOpen = twin
    ? await sql<{ id: string; wo_no: string }>`
        select id, wo_no from work_orders
        where order_id = ${twin.orderId} and plant_id = ${plantId} and status in ('draft', 'released', 'held') and sheet_ups = 0
        order by wo_no
      `
    : [];
  const open = jobs.filter((j) => ["draft", "released", "held"].includes(j.status) && Number(j.sheet_ups) === 0);
  const done = jobs.filter((j) => j.status === "done" && Number(j.sheet_ups) === 0);
  const notes = await sql<{ doc_no: string; status: string; qty: number }>`
    select d.doc_no, d.status, sum(l.qty)::int as qty from deliveries d join delivery_lines l on l.delivery_id = d.id
    where l.order_id = ${order.id} and d.plant_id = ${plantId} and d.status <> 'cancelled'
    group by d.doc_no, d.status order by d.doc_no
  `;
  // יתרה בתור המשלוח (אותו חישוב כמו "במחסן X")
  const waitingQty = (await stockByOrder(plantId, [order.id], sql)).get(order.id)?.available ?? 0;
  if (!open.length && !waitingQty) throw new BriefError("ההזמנה סופקה במלואה — אין פקע פתוחה או יתרה לעדכן");
  const untouched = [
    ...notes.map((n) => `תעודה ${docLabel(n.doc_no)} (${Number(n.qty).toLocaleString("he-IL")} יח׳ ${n.status === "shipped" ? "שכבר נמסרו" : n.status === "issued" ? "שכבר יצאו" : "בטיוטה"}) — לא משתנה`),
    ...done.map((j) => `פקע ${j.wo_no} — כבר סופקה, לא משתנה`),
  ];
  // ההתראה אחרי השינוי: אותו חישוב של מסך ההתראות, עם התאריך החדש (ממתין ללא תאריך — אין התראות איחור)
  const after = data.waiting
    ? []
    : (await openJobs(plantId))
        .filter((j) => open.some((o) => o.id === j.woId) || twinOpen.some((o) => o.id === j.woId))
        .map((j) => scoreJob({ ...j, dueDate: data.dueDate, dueWaiting: false }, new Date(), isBusinessDay));
  const late = after.filter((a) => a && a.level === "late");
  const alertAfter = data.waiting
    ? "ממתין ללא תאריך: אין התראות איחור עד שייבחר תאריך חדש"
    : late.length
      ? `גם עם התאריך החדש צפוי איחור (${late.map((a) => a!.woNo).join(", ")}). ההתראה תישאר עם התאריך החדש`
      : after.some(Boolean)
        ? "ההתראה תישאר כמעקב (לא איחור)"
        : "עם התאריך החדש אין צפי לאיחור — ההתראה תרד מהמסך";
  const original = iso(order.original_due_date) || current;
  return {
    orderId: order.id,
    woNo: order.job_no,
    customer: order.customer,
    original,
    current,
    currentWaiting,
    next: data.dueDate,
    nextWaiting: data.waiting,
    gapDays: data.waiting ? 0 : dayGap(original, data.dueDate),
    openJobs: [...open, ...twinOpen].map((j) => j.wo_no),
    twin,
    waitingQty,
    untouched,
    alertAfter,
  };
}

async function memberName(plantId: string, userId: string): Promise<string> {
  const sql = await getSql();
  return (await sql<{ n: string }>`select display_name as n from members where user_id = ${userId} and plant_id = ${plantId}`)[0]?.n ?? "";
}

async function applyDue(plantId: string, userId: string, data: DueChangeInput): Promise<DuePreview> {
  const preview = await analyzeDue(plantId, data);
  const sql = await getSql();
  const by = await memberName(plantId, userId);
  const order = (await sql<{ spec: string }>`select spec from orders where id = ${preview.orderId} and plant_id = ${plantId}`)[0]!;
  const oldSpec = order.spec;
  const spec = parseSpec(order.spec);
  spec.promisedDate = data.dueDate;
  // ממתין ללא תאריך: התאריך האחרון נשאר ב־due_date (not null), ההמתנה בדגל
  const toDate = data.waiting ? preview.current : data.dueDate;
  // הצד השני של פקע דו־צדדית: אותו שינוי, התאריך שלו נשאר מתחת כשממתין
  const twin = preview.twin;
  const twinOldSpec = twin ? ((await sql<{ spec: string }>`select spec from orders where id = ${twin.orderId} and plant_id = ${plantId}`)[0]?.spec ?? "{}") : "";
  const twinSpec = parseSpec(twinOldSpec || "{}");
  twinSpec.promisedDate = data.dueDate;
  const twinJobs = twin
    ? await sql<{ id: string }>`
        select id from work_orders where order_id = ${twin.orderId} and plant_id = ${plantId} and status in ('draft', 'released', 'held') and sheet_ups = 0
      `
    : [];
  const jobs = await sql<{ id: string; status: string }>`
    select id, status from work_orders where order_id = ${preview.orderId} and plant_id = ${plantId} and sheet_ups = 0
      and status in ('draft', 'released', 'held', 'done')
    order by case when id = ${data.woId} then 0 when status <> 'done' then 1 else 2 end, wo_no
  `;
  // הרישום העיקרי (ניתן לביטול צעד אחד) על הפקע שממנה שינו; שאר הפקעות הפתוחות של ההזמנה מקבלות רישום מידע
  const primary = jobs[0];
  const siblings = jobs.slice(1).filter((j) => j.status !== "done");
  const reasonText = data.note ? `${data.reason} · ${data.note}` : data.reason;
  const text = `שינוי תאריך אספקה: ${dueLabel(preview.current, preview.currentWaiting)} → ${dueLabel(preview.next, preview.nextWaiting)} · ${reasonText}${preview.original !== preview.current ? ` · במקור ${heDate(preview.original)}` : ""}`;
  await withTransaction(async (tx) => {
    // התנאי על התאריך הנוכחי: שני שינויים במקביל לא דורסים זה את זה
    const upd = await tx<{ id: string }>`
      update orders set due_date = ${toDate}, due_waiting = ${data.waiting}, spec = ${JSON.stringify(spec)}
      where id = ${preview.orderId} and plant_id = ${plantId} and due_date = ${preview.current}::date and due_waiting = ${preview.currentWaiting} returning id
    `;
    if (!upd[0]) throw new BriefError("תאריך האספקה השתנה בינתיים. רעננו ונסו שוב");
    // שינוי חדש חל על כל הפקעות הפתוחות של ההזמנה: פקע שחזרה לתאריך משלה בביטול חוזרת ללכת לפי ההזמנה
    await tx`
      update work_orders set due_date = null
      where order_id = ${preview.orderId} and plant_id = ${plantId} and status in ('draft', 'released', 'held')
    `;
    if (twin) {
      const other = await tx<{ id: string }>`
        update orders set due_date = ${data.waiting ? twin.current : data.dueDate}, due_waiting = ${data.waiting}, spec = ${JSON.stringify(twinSpec)}
        where id = ${twin.orderId} and plant_id = ${plantId} and due_date = ${twin.current}::date and due_waiting = ${twin.currentWaiting} returning id
      `;
      if (!other[0]) throw new BriefError("תאריך האספקה השתנה בינתיים. רעננו ונסו שוב");
      await tx`
        update work_orders set due_date = null
        where order_id = ${twin.orderId} and plant_id = ${plantId} and status in ('draft', 'released', 'held')
      `;
      for (const job of twinJobs) {
        await tx`
          insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
          values (${crypto.randomUUID()}, ${plantId}, ${job.id}, 'due', ${`${text} (שני הצדדים, מפקע ${preview.woNo})`}, ${userId}, '{}')
        `;
      }
    }
    if (primary) {
      const slipId = crypto.randomUUID();
      await tx`
        insert into delivery_slips (id, plant_id, work_order_id, order_id, from_date, to_date, from_waiting, to_waiting, reason, note, changed_by_name)
        values (${slipId}, ${plantId}, ${primary.id}, ${preview.orderId}, ${preview.current}, ${toDate}, ${preview.currentWaiting}, ${data.waiting}, ${data.reason}, ${data.note}, ${by})
      `;
      await tx`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
        values (${crypto.randomUUID()}, ${plantId}, ${primary.id}, 'slip', ${text}, ${userId},
                ${JSON.stringify({
                  orderId: preview.orderId,
                  slipId,
                  fromDate: preview.current,
                  toDate,
                  fromWaiting: preview.currentWaiting,
                  toWaiting: data.waiting,
                  reason: data.reason,
                  oldSpec,
                  // הביטול מחזיר גם את הצד השני
                  twin: twin ? { orderId: twin.orderId, jobNo: twin.jobNo, fromDate: twin.current, fromWaiting: twin.currentWaiting, oldSpec: twinOldSpec } : undefined,
                })})
      `;
    }
    for (const job of siblings) {
      await tx`
        insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
        values (${crypto.randomUUID()}, ${plantId}, ${job.id}, 'due', ${`${text} (לכל ההזמנה)`}, ${userId}, '{}')
      `;
    }
  });
  return preview;
}

export const previewDueChange = createServerFn({ method: "POST" })
  .validator(dueInput)
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<DuePreview>> => {
    return settle(async () => analyzeDue(await managerPlant(context.userId), data));
  });

export const changeDueDate = createServerFn({ method: "POST" })
  .validator(dueInput)
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<DuePreview>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      await assertTrialOpen(plantId);
      return applyDue(plantId, context.userId, data);
    });
  });

/** מסך ההתראות (הממשק הישן) — אותה פעולה בדיוק */
export const rescheduleDelivery = createServerFn({ method: "POST" })
  .validator(dueInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      await applyDue(await managerPlant(context.userId), context.userId, data);
      return true;
    });
  });
