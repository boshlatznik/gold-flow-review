/**
 * שלט ישן של משטח שאוחד לתוך משטח אחר (הבעלים 14.12.2026, 1003459/19/26 → 1003459/19/1/1): המשטח שעל השלט נסגר באיחוד
 * ("אוחד לתוך X ב…: N · נסגרה"), אבל הסחורה עצמה עדיין עומדת עם השלט הישן. הסריקה ממשיכה למשטח שאליו אוחד, כדי שלא יסורב
 * כ"לא בממתין למשלוח" / "נסגרה". רק כשהמשטח באמת סגור וריק, והאיחוד האחרון שלו לא בוטל; עוקב אחרי שרשרת (עד 5 צעדים).
 *
 * גם משטח שכל הכמות שלו דווחה הלאה כמשטח אחד (הבעלים 15.12.2026, 190453/2: בממתין למשלוח דווח ממנו משטח של 16,000 → 190453/2/1,
 * והשלט הישן — שאף הודפס שוב — נשאר על הסחורה): המשטח סגור וריק, ויש ממנו בדיוק משטח אחד שלא בוטל (שורת pallets, kind split).
 * שני משטחים או יותר: לא ברור לאן — הסריקה נשארת על המשטח הסגור, כמו קודם.
 *
 * לא עושה: לא כותב כלום, לא מחליט אם המשטח שאליו אוחד מותר לסריקה (זה נשאר לבדיקות הרגילות של כל מסך).
 */
import type { Sql } from "@/lib/db";
import { samePalletNo } from "@/lib/mes/rules/pallet-merge";

/** "אוחד לתוך 1003459/19/1/1 בממתין למשלוח: 33,600 · נסגרה" → "1003459/19/1/1" */
export function mergedIntoOf(kind: string, summary: string): string | null {
  if (kind !== "merge") return null;
  return /^אוחד לתוך (\S+) ב/.exec(String(summary ?? ""))?.[1] ?? null;
}

/** מספר המשטח שהשלט הזה מוביל אליו היום: המשטח שאליו אוחד, או null כשהמשטח לא אוחד (או לא קיים) */
export async function mergedPalletOf(sql: Sql, plantId: string, woNo: string): Promise<{ woNo: string; from: string } | null> {
  const from = samePalletNo(String(woNo ?? "").trim().toUpperCase());
  if (!from) return null;
  let cur = from;
  const seen = new Set<string>([cur]);
  for (let hop = 0; hop < 5; hop++) {
    const row = (await sql<{ kind: string; summary: string }>`
      select m.kind, m.summary from work_orders w
      join movements m on m.work_order_id = w.id and m.plant_id = w.plant_id
      where w.plant_id = ${plantId} and replace(upper(w.wo_no), '/מ', '/') = ${cur}
        and w.status = 'done' and coalesce(w.qty, 0) = 0 and m.undone_at is null
        and m.kind not in ('reprint', 'trait', 'mail', 'order')
      order by m.created_at desc limit 1
    `)[0];
    const into = (row ? mergedIntoOf(row.kind, row.summary) : null) ?? (await passedOnTo(sql, plantId, cur));
    if (!into) break;
    const next = samePalletNo(into.toUpperCase());
    if (seen.has(next)) break;
    seen.add(next);
    cur = next;
  }
  return cur !== from ? { woNo: cur, from } : null;
}

/**
 * המשטח הסגור והריק עבר כולו למשטח אחד (190453/2 → 190453/2/1): מספר המשטח הזה, אחרת null.
 * ביטול הדיווח מוחק את שורת pallets ומחזיר את הכמות, אז שורה קיימת = דיווח שלא בוטל.
 */
async function passedOnTo(sql: Sql, plantId: string, woNo: string): Promise<string | null> {
  const rows = await sql<{ wo_no: string }>`
    select d.wo_no from work_orders w
    join pallets p on p.source_wo_id = w.id and p.plant_id = w.plant_id and p.kind = 'split'
    join work_orders d on d.id = p.dest_wo_id and d.plant_id = w.plant_id and d.status <> 'cancelled'
    where w.plant_id = ${plantId} and replace(upper(w.wo_no), '/מ', '/') = ${woNo}
      and w.status = 'done' and coalesce(w.qty, 0) = 0
    limit 2
  `;
  return rows.length === 1 ? rows[0]!.wo_no : null;
}
