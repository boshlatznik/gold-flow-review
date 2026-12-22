/**
 * יומן המקור של כל שדה (P3), צד השרת: מה שהקורא נתן נשמר בשרת, והשמירה של ההזמנה משווה מולו (rules/order-audit.ts).
 *
 * מאיפה מגיע "מה שהקורא נתן", בלי לסמוך על הדפדפן:
 * • הזמנה מהמייל — מההצעה עצמה (mail_proposals.payload.order), לפי מזהה ההצעה שהמסך כבר שולח בשמירה.
 * • קובץ שנגרר למסך — saveOrderRead שומר את הקריאה בסיומה (order_read_snapshots) ומחזיר מזהה; המסך מחזיק רק אותו ושולח אותו בשמירה.
 * מזהה שאינו של המפעל לא נמצא; מזהה של קריאה אחרת באותו מפעל נותן לכל היותר השוואה לא נכונה ביומן — שום דבר לא נכתב להזמנה מכאן.
 *
 * auditSavedOrder לא זורק: כשל ביומן נרשם ב־console, וההזמנה נפתחת כרגיל. מפעל ניסיון — בלי יומן.
 */
import { getSql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import type { PulledOrder } from "@/lib/mes/po-read";
import { israelYmd } from "@/lib/mes/rules/dates";
import { auditFields, daysSince, emptyTally, type AuditOutcome, type FieldTally, type SavedOrder } from "@/lib/mes/rules/order-audit";
import { isMemoryReader, withoutMemory } from "@/lib/mes/rules/intake-item-memory";

/** כמה זמן קריאה של קובץ נשמרת (טיוטה יכולה לחכות) */
const READ_KEEP_DAYS = 90;

/** הקריאה של קובץ שנגרר למסך: נשמרת, והמזהה חוזר למסך. "" — לא נשמרה (לא נקרא כלום) */
export async function saveOrderRead(plantId: string, userId: string, pulled: PulledOrder, fileName: string): Promise<string> {
  if (!pulled.lines?.length && !pulled.customer && !pulled.orderNo) return "";
  const sql = await getSql();
  const id = crypto.randomUUID();
  await sql`insert into order_read_snapshots (id, plant_id, user_id, file_name, read) values (${id}, ${plantId}, ${userId}, ${fileName.slice(0, 180)}, ${JSON.stringify(pulled)}::jsonb)`;
  // קריאות ישנות של המפעל יורדות באותה הזדמנות
  await sql`delete from order_read_snapshots where plant_id = ${plantId} and created_at < now() - make_interval(days => ${READ_KEEP_DAYS})`.catch(() => []);
  return id;
}

type ReadSnapshot = { origin: "mail" | "file"; read: PulledOrder; at: Date | null };

function parsed<T>(value: unknown): T | null {
  if (value && typeof value === "object") return value as T;
  try {
    return JSON.parse(String(value ?? "")) as T;
  } catch {
    return null;
  }
}

async function snapshotFor(plantId: string, ref: AuditRef): Promise<ReadSnapshot | null> {
  const sql = await getSql();
  if (ref.mailProposalId) {
    const row = (await sql<{ payload: string; created_at: Date | string }>`select payload, created_at from mail_proposals where id = ${ref.mailProposalId} and plant_id = ${plantId}`)[0];
    const order = row ? parsed<{ order?: PulledOrder | null }>(row.payload)?.order : null;
    if (row && order && Array.isArray(order.lines)) return { origin: "mail", read: order, at: new Date(row.created_at) };
  }
  if (ref.readId) {
    const row = (await sql<{ read: unknown; created_at: Date | string }>`select read, created_at from order_read_snapshots where id = ${ref.readId} and plant_id = ${plantId}`)[0];
    const order = row ? parsed<PulledOrder>(row.read) : null;
    if (row && order && Array.isArray(order.lines)) return { origin: "file", read: order, at: new Date(row.created_at) };
  }
  return null;
}

/** היום לפי לוח ישראל, כמו israelToday */
function israelDay(at: Date): Date {
  const [y, m, d] = israelYmd(at).split("-").map(Number);
  return new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1);
}

/** השגיאה של עמודת format_key שעוד לא קיימת (הקוד עלה לפני מיגרציה 0308) */
export function missingFormatKey(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  return /format_key/.test(String(e?.message ?? "")) && (e?.code === "42703" || /does not exist/.test(String(e?.message ?? "")));
}

/** מה שהמסך שולח בשמירה: מזהה ההצעה מהמייל, או מזהה הקריאה של הקובץ שנגרר */
export type AuditRef = { mailProposalId: string; readId: string };

/**
 * אחרי שההזמנה נשמרה: כל שדה מול מה שהקורא נתן, ושורה לכל שדה ביומן. מחזיר כמה שורות נכתבו (0 — הזמנה בלי מסמך, או כשל).
 */
export async function auditSavedOrder(
  member: Pick<Member, "plantId" | "displayName" | "trial">,
  ref: AuditRef,
  saved: SavedOrder,
  order: { orderCode: string; orderNo: string },
): Promise<number> {
  try {
    if (member.trial || (!ref.mailProposalId && !ref.readId)) return 0;
    const snap = await snapshotFor(member.plantId, ref);
    if (!snap) return 0;
    const days = daysSince(snap.at ? israelDay(snap.at) : null, israelDay(new Date()));
    // an item code the memory filled is audited under its own reader (mail/item-memory.server.ts); here the reader answers for what it read
    const rows = auditFields(withoutMemory(snap.read), saved, days);
    if (!rows.length) return 0;
    const by = snap.read.readBy;
    const sql = await getSql();
    // שדה שכלל קבע (rules/intake-rules.ts) נרשם עם מזהה הכלל כקורא: הדיוק של הכלל נמדד בנפרד מזה של הקורא
    const byRule = new Map((snap.read.learned ?? []).filter((m) => !m.shadow).map((m) => [m.field as string, `rule:${m.ruleId}`]));
    const payload = rows.map((r) => ({ id: crypto.randomUUID(), line_no: r.lineNo, field: r.field, outcome: r.outcome, read_value: r.read, saved_value: r.saved, reader: (r.lineNo === 0 && byRule.get(r.field)) || (by?.source ?? "") }));
    // מפתח הפורמט כפי שהקריאה קבעה אותו (אותו מפתח של order_formats). קריאה בלי מפתח (ישנה, או גוף מייל בלי קובץ) — NULL
    const formatKey = by?.formatKey?.trim() || null;
    const json = JSON.stringify(payload);
    try {
      await sql`
        insert into order_field_audit (id, plant_id, order_code, order_no, origin, reader, template, confidence, line_no, field, outcome, read_value, saved_value, created_by_name, format_key)
        select x.id, ${member.plantId}, ${order.orderCode}, ${order.orderNo.slice(0, 80)}, ${snap.origin}, x.reader, ${by?.template ?? ""},
               ${typeof by?.confidence === "number" ? by.confidence : null}, x.line_no, x.field, x.outcome, x.read_value, x.saved_value, ${member.displayName}, ${formatKey}
        from jsonb_to_recordset(${json}::jsonb) as x(id text, line_no int, field text, outcome text, read_value text, saved_value text, reader text)
      `;
    } catch (error) {
      // הקוד עלה לפני המיגרציה (0308): העמודה עוד לא קיימת. היומן נכתב כמו קודם, בלי המפתח — לא הולך לאיבוד
      if (!missingFormatKey(error)) throw error;
      await sql`
        insert into order_field_audit (id, plant_id, order_code, order_no, origin, reader, template, confidence, line_no, field, outcome, read_value, saved_value, created_by_name)
        select x.id, ${member.plantId}, ${order.orderCode}, ${order.orderNo.slice(0, 80)}, ${snap.origin}, x.reader, ${by?.template ?? ""},
               ${typeof by?.confidence === "number" ? by.confidence : null}, x.line_no, x.field, x.outcome, x.read_value, x.saved_value, ${member.displayName}
        from jsonb_to_recordset(${json}::jsonb) as x(id text, line_no int, field text, outcome text, read_value text, saved_value text, reader text)
      `;
    }
    // קליטה שלומדת (שלב B): פגיעות / החטאות של כללים, וכלל בניסיון מכל תיקון. כבוי כברירת מחדל; לא זורק
    const { learnFromSave } = await import("@/lib/mes/mail/intake-rules.server");
    await learnFromSave(member, snap.read, saved, order, days);
    return rows.length;
  } catch (error) {
    console.error(`order field audit failed: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}

export type FieldAuditRow = { field: string } & FieldTally;
export type FieldAuditCustomer = { customer: string; orders: number; fields: FieldAuditRow[] };
export type FieldAuditReader = { reader: string; template: string; orders: number } & FieldTally;
export type FieldAudit = {
  days: number;
  /** הזמנות שנשמרו ממסמך בתקופה */
  orders: number;
  /** כל הלקוחות יחד, שורה לכל שדה */
  fields: FieldAuditRow[];
  customers: FieldAuditCustomer[];
  /** לפי מי שקרא (תבנית / טקסט / AI) */
  readers: FieldAuditReader[];
};

const OUTCOMES: AuditOutcome[] = ["same", "changed", "filled", "empty"];

/**
 * הסיכום: לכל לקוח ולכל שדה — כמה פעמים הקורא צדק, תוקן, מולא ביד או נשאר ריק, ולפי מי שקרא.
 * הלקוח מההזמנה עצמה (לא מהיומן), ולכן מיזוג לקוחות נראה כאן מיד. שתי שאילתות.
 */
export async function fieldAudit(plantId: string, days: number): Promise<FieldAudit> {
  const sql = await getSql();
  const span = Math.min(Math.max(Math.round(days) || 30, 1), 365);
  const [rows, counted] = await Promise.all([
    sql<{ customer: string | null; field: string; reader: string; template: string; outcome: string; n: number }>`
      select o.customer, a.field, a.reader, a.template, a.outcome, count(*)::int as n
      from order_field_audit a
      left join lateral (select x.customer from orders x where x.plant_id = a.plant_id and x.order_code = a.order_code order by x.job_no limit 1) o on true
      where a.plant_id = ${plantId} and a.created_at > now() - make_interval(days => ${span})
      group by o.customer, a.field, a.reader, a.template, a.outcome
    `,
    sql<{ customer: string | null; reader: string; template: string; orders: number }>`
      select o.customer, a.reader, a.template, count(distinct a.order_code)::int as orders
      from order_field_audit a
      left join lateral (select x.customer from orders x where x.plant_id = a.plant_id and x.order_code = a.order_code order by x.job_no limit 1) o on true
      where a.plant_id = ${plantId} and a.created_at > now() - make_interval(days => ${span})
      group by o.customer, a.reader, a.template
    `,
  ]);
  const add = (t: FieldTally, outcome: string, n: number) => {
    if ((OUTCOMES as string[]).includes(outcome)) t[outcome as AuditOutcome] += n;
  };
  const all = new Map<string, FieldAuditRow>();
  const perCustomer = new Map<string, Map<string, FieldAuditRow>>();
  const perReader = new Map<string, FieldAuditReader>();
  for (const r of rows) {
    const n = Number(r.n);
    const customer = r.customer ?? "";
    // the item memory is a reader of its own: its rows count only in the list by reader, not in the fields of the document's reader
    if (isMemoryReader(r.reader)) {
      const mine = perReader.get(`${r.reader}|${r.template}`) ?? { reader: r.reader, template: r.template, orders: 0, ...emptyTally() };
      add(mine, r.outcome, n);
      perReader.set(`${r.reader}|${r.template}`, mine);
      continue;
    }
    const total = all.get(r.field) ?? { field: r.field, ...emptyTally() };
    add(total, r.outcome, n);
    all.set(r.field, total);
    const fields = perCustomer.get(customer) ?? new Map<string, FieldAuditRow>();
    const mine = fields.get(r.field) ?? { field: r.field, ...emptyTally() };
    add(mine, r.outcome, n);
    fields.set(r.field, mine);
    perCustomer.set(customer, fields);
    const key = `${r.reader}|${r.template}`;
    const reader = perReader.get(key) ?? { reader: r.reader, template: r.template, orders: 0, ...emptyTally() };
    // "line" סופר שורות ולא שדות: לא נכנס לשיעור של הקורא
    if (r.field !== "line") add(reader, r.outcome, n);
    perReader.set(key, reader);
  }
  // הזמנה אחת = לקוח אחד וקורא אחד, ולכן הסכומים מדויקים
  const customerOrders = new Map<string, number>();
  const readerOrders = new Map<string, number>();
  let orders = 0;
  for (const c of counted) {
    const n = Number(c.orders);
    const key = `${c.reader}|${c.template}`;
    readerOrders.set(key, (readerOrders.get(key) ?? 0) + n);
    // an order the memory touched is already counted under the reader of its document
    if (isMemoryReader(c.reader)) continue;
    orders += n;
    customerOrders.set(c.customer ?? "", (customerOrders.get(c.customer ?? "") ?? 0) + n);
  }
  const byField = (a: FieldAuditRow, b: FieldAuditRow) => a.field.localeCompare(b.field);
  return {
    days: span,
    orders,
    fields: [...all.values()].sort(byField),
    customers: [...perCustomer.entries()]
      .map(([customer, fields]) => ({ customer, orders: customerOrders.get(customer) ?? 0, fields: [...fields.values()].sort(byField) }))
      .sort((a, b) => b.orders - a.orders || a.customer.localeCompare(b.customer, "he")),
    readers: [...perReader.values()].map((r) => ({ ...r, orders: readerOrders.get(`${r.reader}|${r.template}`) ?? 0 })).sort((a, b) => b.orders - a.orders),
  };
}
