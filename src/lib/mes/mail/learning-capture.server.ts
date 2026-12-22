/**
 * לולאת הלמידה, צעד ראשון: איך הוזנה ידנית הזמנה שהמערכת כבר קראה (docs/intake-learning-loop.md).
 *
 * מקרה: המייל נקרא והצעה ממתינה בתור, והמשרד פתח את ההזמנה ביד (בלי המסך של ההצעה). ההצעה נסגרת אחר כך ככפילות — בלחיצה של אדם
 * או לבד (כפילות ודאית). order_field_audit לא רואה את זה, כי הוא נכתב רק בשמירה שמתחילה מההצעה. כאן משווים את מה שהקורא נתן להצעה
 * מול הפקעות שנפתחו — אותה השוואה שדה־שדה (rules/order-audit.ts auditFields) — ושומרים אותה עם מפתח הפורמט והלקוח.
 *
 * המתג (plants.intake_learning_capture): כבוי כברירת מחדל, בעלים בלבד. רק מתעד, אחרי שההחלטה כבר נעשתה: לא משנה סיווג, קריאה,
 * סגירה או שום החלטה אחרת, ולא זורק. הרצה חוזרת על אותה הצעה לא מכפילה שורות.
 */
import { getSql } from "@/lib/db";
import { formatKeyFromResult } from "@/lib/mes/ai/order-score";
import { parseSpec } from "@/lib/mes/catalog";
import type { PulledOrder } from "@/lib/mes/po-read";
import { israelYmd } from "@/lib/mes/rules/dates";
import { auditFields, daysSince, type SavedOrder } from "@/lib/mes/rules/order-audit";
import { PO_SPEC_KEYS } from "@/lib/mes/rules/po-spec";

export type CaptureHow = "manual-match" | "auto-match";

export async function learningCaptureOn(plantId: string): Promise<boolean> {
  const sql = await getSql();
  return Boolean((await sql<{ on: boolean }>`select intake_learning_capture as on from plants where id = ${plantId}`)[0]?.on);
}

export async function setLearningCapture(plantId: string, on: boolean): Promise<boolean> {
  const sql = await getSql();
  await sql`update plants set intake_learning_capture = ${on} where id = ${plantId}`;
  return on;
}

const specOf = (raw: unknown): Record<string, string | undefined> => {
  const spec = parseSpec(raw) as unknown as Record<string, string | undefined>;
  // גם שדות הראש שהיומן משווה (תאריך מבוקש, הזמנת לקוח של הלקוח, אסמכתה), לא רק מפרט המוצר
  return Object.fromEntries([...PO_SPEC_KEYS, "requestedDate", "customerPo", "reference"].map((k) => [k, spec[k]]));
};

/** היום לפי לוח ישראל */
function israelDay(at: Date): Date {
  const [y, m, d] = israelYmd(at).split("-").map(Number);
  return new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1);
}

type OrderRow = { job_no: string; order_no: string; order_code: string | null; customer: string; item_code: string; description: string; qty_ordered: number; due_date: string | null; spec: string };

/**
 * ההצעה (מה שהקורא נתן) מול הפקעות שנפתחו. מחזיר כמה שורות נכתבו: 0 — המתג כבוי, אין הצעה / קריאה / פקעות, או כבר נרשם.
 * jobNos — הפקעות שההצעה נמצאה אצלן (מהכפילות). who — מי סגר.
 */
export async function captureManualMatch(plantId: string, proposalId: string, jobNos: string[], how: CaptureHow, who: string): Promise<number> {
  try {
    if (!proposalId || !jobNos.length || !(await learningCaptureOn(plantId))) return 0;
    const sql = await getSql();
    const prop = (await sql<{ payload: string; created_at: Date | string }>`select payload, created_at from mail_proposals where id = ${proposalId} and plant_id = ${plantId}`)[0];
    if (!prop) return 0;
    let read: PulledOrder | null = null;
    try {
      const stored = JSON.parse(prop.payload || "{}") as { order?: PulledOrder | null; typedAudit?: unknown };
      // the order was typed by hand and already audited against this proposal when it was saved (mail/typed-order.server.ts): once is enough
      if (stored.typedAudit) return 0;
      read = stored.order ?? null;
    } catch {
      read = null;
    }
    if (!read || !Array.isArray(read.lines) || !read.lines.length) return 0;
    const rows = await sql<OrderRow>`
      select job_no, order_no, order_code, customer, item_code, description, qty_ordered, due_date::text as due_date, spec
      from orders
      where plant_id = ${plantId} and cancelled_at is null and not aux and job_no in (select jsonb_array_elements_text(${JSON.stringify(jobNos.slice(0, 40))}::jsonb))
      order by job_no
    `;
    if (!rows.length) return 0;
    const first = rows[0]!;
    const tax = (await sql<{ tax_id: string }>`select tax_id from customers where plant_id = ${plantId} and name = ${first.customer} limit 1`)[0]?.tax_id ?? "";
    const saved: SavedOrder = {
      customer: first.customer,
      taxId: tax,
      orderNo: first.order_no,
      due: String(first.due_date ?? "").slice(0, 10),
      spec: specOf(first.spec),
      lines: rows.map((r) => {
        const spec = parseSpec(r.spec) as unknown as Record<string, string | undefined>;
        return {
          itemCode: r.item_code,
          description: r.description,
          qty: Number(r.qty_ordered),
          unitPrice: spec.unitPrice ?? "",
          due: String(r.due_date ?? "").slice(0, 10),
          requested: spec.requestedDate ?? "",
          customerPo: spec.customerPo ?? "",
          mergedFrom: spec.mergedFrom ?? "",
          spec: specOf(r.spec),
        };
      }),
    };
    const audit = auditFields(read, saved, daysSince(new Date(prop.created_at), israelDay(new Date())));
    if (!audit.length) return 0;
    const by = read.readBy;
    const key = formatKeyFromResult(read, false);
    const payload = audit.map((r) => ({ id: crypto.randomUUID(), line_no: r.lineNo, field: r.field, outcome: r.outcome, read_value: r.read, saved_value: r.saved }));
    const inserted = await sql<{ id: string }>`
      insert into intake_learning (id, plant_id, proposal_id, how, format_key, customer, reader, template, confidence, order_code, order_no, line_no, field, outcome, read_value, saved_value, created_by_name)
      select x.id, ${plantId}, ${proposalId}, ${how}, ${key}, ${first.customer}, ${by?.source ?? ""}, ${by?.template ?? ""}, ${typeof by?.confidence === "number" ? by.confidence : null},
             ${first.order_code ?? ""}, ${first.order_no.slice(0, 80)}, x.line_no, x.field, x.outcome, x.read_value, x.saved_value, ${who}
      from jsonb_to_recordset(${JSON.stringify(payload)}::jsonb) as x(id text, line_no int, field text, outcome text, read_value text, saved_value text)
      on conflict (plant_id, proposal_id, line_no, field) do nothing
      returning id
    `;
    return inserted.length;
  } catch (error) {
    console.error(`learning capture failed: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}

export type LearningWeek = { customer: string; formatKey: string; week: string; reads: number; clean: number };

/**
 * ההתכנסות: לכל לקוח ופורמט ולכל שבוע — כמה הצעות נבדקו, וכמה מהן הקורא נתן נכון בלי תיקון אחד (אין שדה שתוקן או מולא ביד).
 * "line" שנוסף או הוסר נחשב תיקון. מהחדש לישן.
 */
export async function learningReport(plantId: string, weeks: number): Promise<LearningWeek[]> {
  const sql = await getSql();
  const span = Math.min(Math.max(Math.round(weeks) || 8, 1), 52);
  const rows = await sql<{ customer: string; format_key: string; week: string; reads: number; clean: number }>`
    select customer, format_key, to_char(date_trunc('week', created_at), 'YYYY-MM-DD') as week,
           count(distinct proposal_id)::int as reads,
           (count(distinct proposal_id) - count(distinct proposal_id) filter (where outcome in ('changed', 'filled')))::int as clean
    from intake_learning
    where plant_id = ${plantId} and created_at > now() - make_interval(weeks => ${span})
    group by customer, format_key, date_trunc('week', created_at)
    order by date_trunc('week', created_at) desc, customer
  `;
  return rows.map((r) => ({ customer: r.customer, formatKey: r.format_key, week: r.week, reads: Number(r.reads), clean: Number(r.clean) }));
}
