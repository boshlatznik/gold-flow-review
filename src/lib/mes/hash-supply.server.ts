/**
 * הוזמן מול סופק — החלק של GOLD FLOW: הפקעות של הלקוח (גם מהישנה, גם מהחדשה) והתעודות שהופקו כאן. החשבון ב־rules/hash-supply.ts.
 * "כמה יוצר" לא נקרא: הדוח הוא הוזמן מול סופק, וקריאת התחנות של כל פקע של לקוח גדול הייתה עולה קריאות ל־Neon בלי שימוש.
 */
import { getSql } from "@/lib/db";
import { goldNotes } from "@/lib/mes/hash-balance.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { supplyReport, type HashSupply, type SupplyJob, type SupplyReport } from "@/lib/mes/rules/hash-supply";

const NOT_READ: SupplyJob["output"] = { produced: 0, inProcess: 0, finished: false, how: "none", moved: 0, figured: 0 };

export async function supplyFromGold(plantId: string, hash: HashSupply): Promise<SupplyReport> {
  if (!hash.account) return supplyReport(hash, [], []);
  const sql = await getSql();
  const lineIds = JSON.stringify(hash.lines.map((l) => String(l.id)));
  const rows = await sql<{ id: string; wo_no: string; legacy_no: string | null; job_no: string; status: string; order_id: string; item_code: string; description: string; order_no: string; order_code: string | null; qty_ordered: number; due_date: string; due_waiting: boolean; created_at: string | Date }>`
    select w.id, w.wo_no, w.legacy_no, o.job_no, w.status, w.order_id, o.item_code, o.description, o.order_no, o.order_code, o.qty_ordered, o.due_date::text as due_date, o.due_waiting, least(o.created_at, w.created_at) as created_at
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.sheet_ups = 0
      and (
        -- שורת הזמנה שחשבשבת החזירה, ולכן כבר בהיקף של המשתמש: פקע ישנה, או פקע שנפתחה כאן מקובץ של הישנה (lgo-)
        substring(w.legacy_no from '^[0-9]+') in (select jsonb_array_elements_text(${lineIds}::jsonb))
        or (o.id like 'lgo-%' and substring(o.job_no from '^[0-9]+') in (select jsonb_array_elements_text(${lineIds}::jsonb)))
        -- הזמנות של הלקוח בלי שורה בחשבשבת. פקע שבוטלה רלוונטית רק על שורה, והכלל מתעלם ממנה כאן. הזמנה בארכיון לא חוזרת לדוח
        or (${hash.full}::boolean and o.archived_at is null and w.status <> 'cancelled' and (o.customer = ${hash.account.name} or o.customer in (select c.name from customers c where c.plant_id = ${plantId} and c.customer_no = ${hash.account.key})))
      )
    order by w.created_at desc
    limit 3000
  `;
  const jobs: SupplyJob[] = rows.map((r) => ({
    woId: r.id,
    woNo: r.wo_no,
    legacyNo: r.legacy_no || (r.order_id.startsWith("lgo-") ? r.job_no : ""),
    orderId: r.order_id,
    customer: hash.account!.name,
    itemCode: r.item_code,
    description: r.description,
    orderNo: r.order_no,
    orderCode: r.order_code ?? "",
    orderDate: israelYmd(new Date(r.created_at)),
    ordered: Number(r.qty_ordered),
    status: r.status,
    stations: [],
    output: NOT_READ,
    due: String(r.due_date ?? "").slice(0, 10),
    dueWaiting: Boolean(r.due_waiting),
  }));
  return supplyReport(hash, jobs, await goldNotes(sql, plantId, rows.filter((r) => r.status !== "cancelled").map((r) => r.order_id)));
}
