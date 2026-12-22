/**
 * שילוט משטח מיוחד — מה לא מודפס בשלט — לפי לקוח + מק״ט + פרטים (בעלים 16.11: "אם זה מדבקה, אם זה תווית מיוחדת או שילוט מיוחד,
 * זה צריך להיות זה, גם שם הלקוח, גם המקט וגם הפרטים, ואז זה שומר את הערך המיוחד"). customer_signs הוא המקור;
 * orders.sign_hide הוא העותק שהשלטים קוראים, ומתעדכן מכאן: בשמירה — בכל ההזמנות עם המפתח, ובפתיחת פקע (fillJobDefaults) — להזמנה שלה.
 *
 * לא עושה: העתקה מפקע לא מעבירה שילוט (המפתח של הפקע קובע — copy.ts).
 */
import type { Sql } from "@/lib/db";
import type { SpecialKey } from "@/lib/mes/rules/special-key";

/** השדות שמוסרים מהשלט למפתח ("" — שלט מלא) */
export async function keySign(sql: Sql, plantId: string, key: SpecialKey): Promise<string> {
  const row = (await sql<{ hide: string }>`
    select hide from customer_signs where plant_id = ${plantId} and customer = ${key.customer} and item_code = ${key.itemCode} and details = ${key.details}
  `)[0];
  return row?.hide ?? "";
}

/** שמירה למפתח, וכל ההזמנות עם אותו לקוח + מק״ט + פרטים מקבלות אותו. מחזיר כמה הזמנות עודכנו */
export async function saveKeySign(sql: Sql, plantId: string, key: SpecialKey, hide: string): Promise<number> {
  if (hide) {
    await sql`
      insert into customer_signs (plant_id, customer, item_code, details, hide)
      values (${plantId}, ${key.customer}, ${key.itemCode}, ${key.details}, ${hide})
      on conflict (plant_id, customer, item_code, details) do update set hide = excluded.hide, updated_at = now()
    `;
  } else {
    await sql`delete from customer_signs where plant_id = ${plantId} and customer = ${key.customer} and item_code = ${key.itemCode} and details = ${key.details}`;
  }
  const done = await sql<{ id: string }>`
    update orders set sign_hide = ${hide}
    where plant_id = ${plantId}
      and regexp_replace(btrim(customer), '\\s+', ' ', 'g') = ${key.customer}
      and regexp_replace(btrim(item_code), '\\s+', ' ', 'g') = ${key.itemCode}
      and regexp_replace(btrim(details), '\\s+', ' ', 'g') = ${key.details}
      and sign_hide <> ${hide}
    returning id
  `;
  return done.length;
}
