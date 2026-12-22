/**
 * יתרה לאספקה — החלק של GOLD FLOW: הפקעות של הפריט (גם מהישנה, גם מהחדשה) והתעודות שהופקו כאן. החשבון ב־rules/hash-balance.ts.
 * קריאה אחת למסד לכל דוח שמישהו ביקש, בלי סקר ברקע.
 */
import { getSql, type Sql } from "@/lib/db";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { jobOutputs } from "@/lib/mes/job-output.server";
import { balanceReport, type BalanceJob, type BalanceReport, type GoldNote, type HashBalance } from "@/lib/mes/rules/hash-balance";
import { dotKey, sameDie } from "@/lib/mes/rules/dies";
import { codeKey, type HashScope } from "@/lib/mes/rules/hash-query";
import { israelYmd } from "@/lib/mes/rules/dates";
import { hashDocNumber } from "@/lib/mes/hashavshevet";

const list = (values: string[]) => JSON.stringify([...new Set(values)]);

type JobRow = {
  id: string;
  wo_no: string;
  legacy_no: string | null;
  status: string;
  qty: number;
  qty_in_sheets: boolean;
  sheet_cut: number | null;
  order_id: string;
  customer: string;
  item_code: string;
  description: string;
  order_no: string;
  order_code: string | null;
  qty_ordered: number;
  per_sheet: number;
  created_at: string | Date;
  center_traits: string | null;
  parts: number;
};

/** כל הכתיבים של המק״ט שנבדקים מול orders.item_code: Dot166067 ו־166067 הם אותו פריט */
function codeVariants(values: string[]): string[] {
  return values.flatMap((v) => {
    const key = codeKey(v);
    if (!key) return [];
    const bare = key.replace(/^dot(?=\d)/, "");
    return /^\d+$/.test(bare) ? [bare, `dot${bare}`] : [key];
  });
}

/** המבלט של ההזמנה, כשהמק״ט שלה הוא משהו אחר ("GL-00012") */
function dieOf(traits: string | null): string {
  try {
    const parsed = JSON.parse(traits ?? "{}") as { die?: { dot?: string } };
    return String(parsed.die?.dot ?? "");
  } catch {
    return "";
  }
}

/** התעודות שהופקו ב־GOLD FLOW על ההזמנות האלה. תעודת H<פקע> היא העתק של תעודות שכבר בחשבשבת (התאמת הכמויות, 1.11): לא נספרת פעם שנייה */
export async function goldNotes(sql: Sql, plantId: string, orderIds: string[]): Promise<GoldNote[]> {
  const deliveries = await sql<{ id: string; doc_no: string; status: string; doc_date: string; hash_doc_id: number | null; order_id: string; qty: number }>`
    select d.id, d.doc_no, d.status, d.doc_date::text as doc_date, d.hash_doc_id, l.order_id, sum(l.qty)::int as qty
    from deliveries d join delivery_lines l on l.delivery_id = d.id
    where d.plant_id = ${plantId} and d.status in ('issued', 'shipped') and d.doc_no not like 'H%'
      and l.order_id in (select jsonb_array_elements_text(${list(orderIds)}::jsonb))
    group by d.id, d.doc_no, d.status, d.doc_date, d.hash_doc_id, l.order_id
  `;
  return deliveries.map((d) => ({
    id: d.id,
    docNo: d.doc_no,
    label: docLabel(d.doc_no),
    orderId: d.order_id,
    date: String(d.doc_date).slice(0, 10),
    qty: Number(d.qty),
    status: d.status,
    hashDocId: d.hash_doc_id === null ? null : Number(d.hash_doc_id),
    hashDocNo: hashDocNumber(d.doc_no),
  }));
}

export async function balanceFromGold(plantId: string, hash: HashBalance, account: string, scope: HashScope): Promise<BalanceReport> {
  const sql = await getSql();
  const agent = "all" in scope ? null : scope.agent;
  const lineIds = hash.lines.map((l) => String(l.id));
  const keys = codeVariants([hash.asked, ...hash.itemKeys]);
  const docNames = hash.docs.map((d) => d.accountName);
  const pick = (where: "code" | "die") => {
    const digits = hash.asked.replace(/\D/g, "");
    return sql<JobRow>`
      -- התאריך המוקדם: שורת הזמנה מהמערכת הישנה יכולה לשאת תאריך של עדכון, ולא של פתיחה
      select w.id, w.wo_no, w.legacy_no, w.status, (w.qty + w.boxed_here) as qty, w.qty_in_sheets, w.sheet_cut, w.order_id, least(o.created_at, w.created_at) as created_at,
             o.customer, o.item_code, o.description, o.order_no, o.order_code, o.qty_ordered, o.per_sheet, o.center_traits,
             (select count(*)::int from wo_parts p where p.parent_wo_id = w.id) as parts
      from work_orders w join orders o on o.id = w.order_id
      where w.plant_id = ${plantId} and w.status <> 'cancelled' and w.sheet_ups = 0
        and (
          -- שורת הזמנה שחשבשבת החזירה, ולכן כבר בהיקף של המשתמש: פקע ישנה, או פקע שנפתחה כאן מקובץ של הישנה (lgo-). מספר של פקע חדשה הוא רק מספר, ויכול להיות שווה לשורה של פריט אחר
          substring(w.legacy_no from '^[0-9]+') in (select jsonb_array_elements_text(${list(lineIds)}::jsonb))
          or (o.id like 'lgo-%' and substring(o.job_no from '^[0-9]+') in (select jsonb_array_elements_text(${list(lineIds)}::jsonb)))
          or (
            (
              (${where}::text = 'code' and regexp_replace(lower(o.item_code), '[^a-z0-9א-ת]', '', 'g') in (select jsonb_array_elements_text(${list(keys)}::jsonb)))
              or (${where}::text = 'die' and ${digits.length >= 4}::boolean and o.center_traits like ${`%${digits}%`})
            )
            and (${agent}::int is null or o.customer in (select c.name from customers c where c.plant_id = ${plantId} and c.hash_agent_no = ${agent}::int))
            and (${account}::text = '' or o.customer in (select jsonb_array_elements_text(${list(docNames)}::jsonb)) or o.customer in (select c.name from customers c where c.plant_id = ${plantId} and c.customer_no = ${account}))
          )
        )
      order by w.created_at desc
      limit 200
    `;
  };
  let rows = await pick("code");
  // המק״ט לא מוכר, אבל יש מבלט כזה: הזמנה שהמק״ט שלה אחר
  if (!rows.length) {
    const wanted = dotKey(hash.asked);
    rows = (await pick("die")).filter((r) => sameDie(dotKey(dieOf(r.center_traits)), wanted));
  }
  const outputs = await jobOutputs(sql, rows);
  const jobs: BalanceJob[] = rows.map((r) => {
    const done = outputs.get(r.id)!;
    return {
      woId: r.id,
      woNo: r.wo_no,
      legacyNo: r.legacy_no ?? "",
      orderId: r.order_id,
      customer: r.customer,
      itemCode: r.item_code,
      description: r.description,
      orderNo: r.order_no,
      orderCode: r.order_code ?? "",
      orderDate: israelYmd(new Date(r.created_at)),
      ordered: Number(r.qty_ordered),
      status: r.status,
      stations: done.stations,
      output: done.output,
    };
  });
  const notes = await goldNotes(sql, plantId, rows.map((r) => r.order_id));
  return balanceReport(hash, jobs, notes);
}
