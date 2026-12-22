/**
 * לקוחות מחשבשבת שלא קיימים ב־GOLD FLOW נפתחים כאן (בעלים 25.11, 11717 "פיצה המשולש": "הלקוח לא מופיע. תתקן ותבדוק אם חסרים לקוחות נוספים").
 * פעם בשעה בשעות העבודה השרת מוסיף לבקשות של הסוכן בשרת חשבשבת (hash-query.server.ts) את "names" — קריאה בלבד, אותה שאילתה
 * שהסוכן כבר מריץ לבקשה החופשית. כשהתשובה מגיעה: rules/hash-customer-sync מחליט מה חסר, והוא נפתח עם המפתח והעיר; כרטיס קיים בשם
 * זהה בלי מספר לקוח מקבל את המפתח. משימה לאדמיניסטרציה אומרת מי נוסף. שום דבר לא נכתב לחשבשבת, והסוכן לא משתנה.
 */
import { randomUUID } from "node:crypto";
import { getSql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { shapeHashAnswer, type HashAnswers } from "@/lib/mes/rules/hash-query";
import { planCustomerSync, type CustomerSyncPlan } from "@/lib/mes/rules/hash-customer-sync";

/** מי ששאל: השרת עצמו (אף אחד לא מחכה לתשובה) */
export const SYSTEM_CUSTOMERS = "system:customers";
/** פעם בשעה */
export const CUSTOMERS_SYNC_EVERY_S = 3600;
/** בשעות העבודה (שעון ישראל): 6:00–21:00 */
const HOURS = [6, 21] as const;
export const CUSTOMERS_TASK = "לקוחות חדשים מחשבשבת";

/** כבוי: HASH_CUSTOMERS_SYNC=off (בבדיקות — כדי שבקשה של השרת לא תופיע בתור של בדיקה אחרת) */
export function customersSyncOn(): boolean {
  return (process.env.HASH_CUSTOMERS_SYNC ?? "on") !== "off";
}

export function inSyncHours(now: number): boolean {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", hour12: false }).format(new Date(now)));
  return hour >= HOURS[0] && hour < HOURS[1];
}

/** התשובה של הסוכן ל־"names": פותח מה שחסר. מחזיר מה נעשה */
export async function applyCustomersAnswer(plantId: string, raw: unknown, today = israelYmd()): Promise<CustomerSyncPlan> {
  const accounts = (shapeHashAnswer({ kind: "names" }, raw, today) as HashAnswers["names"]).accounts;
  // תשובה ריקה (שגיאה בשרת, הרשאה): לא פותחים ולא מסיקים כלום
  if (!accounts.length) return { create: [], fillKey: [] };
  const sql = await getSql();
  const ours = await sql<{ id: string; name: string; customer_no: string }>`select id, name, customer_no from customers where plant_id = ${plantId}`;
  const plan = planCustomerSync(ours.map((c) => ({ id: c.id, name: c.name, customerNo: c.customer_no ?? "" })), accounts, today);
  const created: CustomerSyncPlan["create"] = [];
  for (const a of plan.create) {
    const rows = await sql<{ id: string }>`
      insert into customers (id, plant_id, name, customer_no, city, created_by)
      values (${randomUUID()}, ${plantId}, ${a.name}, ${a.key}, ${a.city}, 'חשבשבת')
      on conflict (plant_id, name) do nothing
      returning id
    `;
    if (rows.length) created.push(a);
  }
  const filled: CustomerSyncPlan["fillKey"] = [];
  for (const f of plan.fillKey) {
    const rows = await sql<{ id: string }>`
      update customers set customer_no = ${f.key}
      where id = ${f.id} and plant_id = ${plantId} and customer_no = ''
        and not exists (select 1 from customers o where o.plant_id = ${plantId} and o.customer_no = ${f.key})
      returning id
    `;
    if (rows.length) filled.push(f);
  }
  if (created.length || filled.length) {
    const lines = [
      ...created.map((a) => `נפתח: ${a.name} · ${a.key}${a.city ? ` · ${a.city}` : ""}`),
      ...filled.map((f) => `מספר לקוח מחשבשבת: ${f.name} ← ${f.key}`),
    ];
    const description = `לקוחות שנפתחו בחשבשבת ולא היו ב־GOLD FLOW נוספו לרשימת הלקוחות (שם, מפתח ועיר; שאר הפרטים — הגדרות ← חשבשבת ← פרטי לקוחות מחשבשבת).\n${lines.join("\n")}`.slice(0, 4000);
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
      values (${randomUUID()}, ${plantId}, ${`${CUSTOMERS_TASK}: ${created.length + filled.length}`}, ${description}, 'todo', 'normal', 'admin', ${today}::date, ${today}::date, 'GOLD FLOW')
    `;
  }
  return { create: created, fillKey: filled };
}
