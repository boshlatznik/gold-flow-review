/**
 * סריקה שהתעודה שלה כבר לא טיוטה (the owner 2.12, CTO db-read: 26/M00319 בוטלה במשרד, והסריקה של המחסנאי עדיין החזיקה את 1003324/1/1/1/1).
 * עד התיקון בביטול (cancelDeliveriesCore) סריקה כזו נסגרה רק כשהמחסנאי פתח שוב את הטיוטות שלו (loadDraft), ועד אז המשטח לא היה פנוי:
 * לא לבחירה בתעודה, לא לרשימת ההעמסה ולא לסריקה של מישהו אחר. כאן היא נסגרת בקריאה של מי שמחפש משטחים פנויים — אותה סגירה כמו loadDraft:
 * הסריקה נמחקת (עם המשטחים והקרטונים שלה), ומשיכה שהסריקה עצמה רשמה יוצאת. לא נוגע במלאי, בתעודה או בחשבשבת.
 * סריקה בלי תעודה (טיוטה ישנה, או שהתרוקנה) לא נוגעים: היא לא מחזיקה כלום, או שהיא עוד פתוחה אצל המחסנאי.
 */
import type { Sql } from "@/lib/db";

export async function healClosedScans(sql: Sql, plantId: string): Promise<number> {
  const held = await sql<{ scan_id: string; wo_id: string }>`
    with s as (
      delete from ship_scans s
      where s.plant_id = ${plantId} and s.delivery_id is not null
        and exists (select 1 from deliveries d where d.id = s.delivery_id and d.status <> 'draft')
      returning s.id
    )
    select sp.scan_id, sp.wo_id from ship_scan_pallets sp where sp.plant_id = ${plantId} and sp.scan_id in (select id from s)
    union select sb.scan_id, sb.wo_id from ship_scan_boxes sb where sb.plant_id = ${plantId} and sb.scan_id in (select id from s)
  `;
  if (held.length) await (await import("@/lib/mes/stock-calloff.server")).releaseScanPulls(sql, plantId, held.map((h) => h.wo_id));
  return new Set(held.map((h) => h.scan_id)).size;
}
