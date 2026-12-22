/**
 * ייבוא עבודות פתוחות מהמערכת הקודמת (/setup/import, לשונית "עבודות פתוחות"): כל שורה נהיית פקע אמיתית — הזמנה, פקע משוחררת,
 * וניתוב שמתחיל בתחנה שבה העבודה עומדת עכשיו (ואחריה "ממתין למשלוח"), כך שהרצפה סורקת אותה כמו כל פקע.
 *
 * • המפתח הוא המספר הישן (work_orders.legacy_no): שורה שכבר נקלטה — "כבר קיים", גם בהרצה חוזרת של אותו קובץ אחרי תקלה. המזהים של ההזמנה
 *   והפקע נגזרים מהמספר הישן, כך שגם שתי ריצות במקביל לא ייצרו כפילות.
 * • מספר הפקע בחדשה הוא המספר הישן כשהוא פנוי במפעל; תפוס — המספר הבא של המפעל, והישן נשאר ב־legacy_no (וכך מחפשים אותו).
 * • הלקוח חייב להיות קיים (לשונית לקוחות קודם); הפריט — לפי מק״ט, אחרת לפי תיאור אצל אותו לקוח, אחרת הטקסט נשאר כמו שהוא בהזמנה.
 * • עדכון קיימים: רק תאריך אספקה, מספר הזמנה והפרטים. כמות ותחנה לא משתנות — מרגע שהפקע ברצפה הרצפה היא הבעלים שלהן.
 *
 * לא עושה: לא יוצר פריטים ולקוחות, לא כותב לחשבשבת, ולא מדווח כלום בשם הרצפה (אין תנועות ייצור — רק שורת "יובאה" בהיסטוריה).
 */
import type { Sql } from "@/lib/db";
import { centerName, SHIP_STAGE } from "@/lib/mes/catalog";
import { descriptionKey } from "@/lib/mes/rules/items";
import { NAME_KEY_SQL, nameKey, type ImportRecord, type RowOutcome } from "@/lib/mes/rules/data-import";
import { MesError, type Member } from "./core";
import { skipInfoSteps } from "./info-steps";
import { itemByCode } from "./items";
import { bumpJobCounter, takeJobNos } from "./numbering";

type Out = Pick<RowOutcome, "status" | "reason" | "exists">;

/** לקוחות המפעל שהחבילה נוגעת בהם: שם מדויק או שם מנורמל ← השם בכרטיס */
export type WipCustomers = { exact: Map<string, string>; byKey: Map<string, string> };

export async function loadWipCustomers(sql: Sql, plantId: string, recs: ImportRecord[]): Promise<WipCustomers> {
  const names = [...new Set(recs.map((r) => r.customer ?? "").filter(Boolean))];
  const keys = [...new Set(names.map(nameKey).filter(Boolean))];
  const out: WipCustomers = { exact: new Map(), byKey: new Map() };
  if (!names.length) return out;
  const rows = await sql.query<{ name: string; k: string }>(
    `select name, ${NAME_KEY_SQL("name")} as k from customers where plant_id = $1 and (name = any($2) or ${NAME_KEY_SQL("name")} = any($3))`,
    [plantId, names, keys],
  );
  for (const r of rows) {
    out.exact.set(r.name, r.name);
    if (!out.byKey.has(r.k)) out.byKey.set(r.k, r.name);
  }
  return out;
}

/** התחנה שנכתבה בקובץ (מזהה, או שם — "שטאנץ", "הדבקה") ← מזהה השלב של המפעל. שלב שהוסר מהמפעל — לא נקבל עבודה אליו */
export function stationOf(member: Pick<Member, "stages">, text: string): string | undefined {
  const k = text.trim().toLowerCase().replace(/["'׳״\s]/g, "");
  if (!k) return undefined;
  return member.stages.find((s) => s.id.toLowerCase() === k || s.name.toLowerCase().replace(/["'׳״\s]/g, "") === k)?.id;
}

const taken = async (sql: Sql, plantId: string, no: string) =>
  Number(
    (
      await sql<{ n: number }>`
        select (select count(*) from orders o where o.plant_id = ${plantId} and o.job_no = ${no})
             + (select count(*) from work_orders w where w.plant_id = ${plantId} and w.wo_no = ${no}) as n
      `
    )[0]?.n,
  ) > 0;

/** הפריט של השורה: לפי מק״ט, אחרת לפי תיאור אצל הלקוח; לא נמצא — הטקסט כמו שנכתב (ההזמנה לא תלויה בכרטיס פריט) */
async function itemOf(sql: Sql, plantId: string, customer: string, text: string): Promise<{ code: string; description: string }> {
  const byCode = await itemByCode(sql, plantId, text);
  if (byCode) return { code: byCode.code, description: byCode.description };
  const mine = await sql<{ item_code: string; description: string }>`
    select i.item_code, i.description from items i join customers c on c.id = i.customer_id and c.plant_id = i.plant_id
    where i.plant_id = ${plantId} and c.name = ${customer} and i.status <> 'merged'
  `;
  const hit = mine.find((r) => descriptionKey(r.description) === descriptionKey(text));
  return hit ? { code: hit.item_code, description: hit.description } : { code: text.slice(0, 40), description: text };
}

export async function wipRow(sql: Sql, member: Member, update: boolean, rec: ImportRecord, customers: WipCustomers): Promise<Out> {
  const plantId = member.plantId;
  const legacyNo = rec.legacyNo.trim();
  const found = (await sql<{ id: string; wo_no: string; order_id: string }>`select id, wo_no, order_id from work_orders where plant_id = ${plantId} and legacy_no = ${legacyNo} limit 1`)[0];
  if (found && !update) return { status: "skipped", reason: `כבר קיים: ${found.wo_no}`, exists: true };
  if (found) {
    await sql`
      update orders set due_date = ${rec.dueDate}::date, order_no = case when ${rec.orderNo} <> '' then ${rec.orderNo} else order_no end,
             lot = case when ${rec.details} <> '' then ${rec.details} else lot end
      where id = ${found.order_id} and plant_id = ${plantId}
    `;
    return { status: "updated" };
  }
  const customer = customers.exact.get(rec.customer) ?? customers.byKey.get(nameKey(rec.customer));
  if (!customer) throw new MesError(`הלקוח „${rec.customer}” לא נמצא — מייבאים קודם את הלקוחות`);
  const station = stationOf(member, rec.station);
  if (!station) throw new MesError(`התחנה „${rec.station}” לא קיימת במפעל. התחנות: ${member.stages.map((s) => s.name).join(", ")}`);
  const item = await itemOf(sql, plantId, customer, rec.item);
  const qty = Number(rec.qty);
  const no = !(await taken(sql, plantId, legacyNo)) ? legacyNo : String((await takeJobNos(sql, plantId, 1))[0]);
  const orderId = `impo-${plantId}-${legacyNo}`;
  const woId = `impw-${plantId}-${legacyNo}`;
  await sql`
    insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec, per_sheet, lot)
    values (${orderId}, ${plantId}, ${no}, ${rec.orderNo || no}, ${customer}, ${item.code}, ${item.description}, ${qty}, ${qty}, ${qty}, ${rec.dueDate}::date, ${member.userId}, '{}', 1, ${rec.details})
  `;
  await sql`
    insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, legacy_no, legacy_sync)
    values (${woId}, ${plantId}, ${no}, ${orderId}, ${qty}, ${qty}, 'released', ${member.userId}, ${legacyNo}, false)
  `;
  const route = station === SHIP_STAGE ? [SHIP_STAGE] : [station, SHIP_STAGE];
  for (let i = 0; i < route.length; i++) {
    await sql`insert into route_steps (id, work_order_id, seq, center_id, status) values (${crypto.randomUUID()}, ${woId}, ${i + 1}, ${route[i]!}, ${i === 0 ? "active" : "pending"})`;
  }
  await skipInfoSteps(sql, woId);
  await sql`
    insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
    values (${`imp-${woId}`}, ${plantId}, ${woId}, 'import', ${`יובאה מהמערכת הקודמת (פקע ${legacyNo}) · עומדת בתחנה ${centerName(station)}`}, ${member.userId}, '{}')
    on conflict (id) do nothing
  `;
  await bumpJobCounter(sql, plantId, [no]);
  return { status: "added" };
}
