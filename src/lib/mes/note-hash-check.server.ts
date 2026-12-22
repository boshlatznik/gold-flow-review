/**
 * בדיקת התעודות שמחכות למשלוח מול חשבשבת (api/hash-query.ts checkNotesInHash): מי נבדקת, ומי מסומנת "נמסרה".
 * כאן רק GOLD FLOW: קריאה של תעודות. שום כתיבה לחשבשבת.
 *
 * POD-UNDO (בעלים 29.11, M00263/26: "להחזיר מנמסר, הוצאה תעודה אך לא נמסר עדיין"): תעודה שמנהל החזיר ל"הונפקה" (undoSignature)
 * לא מסומנת שוב לפי חשבשבת — אחרת הבדיקה הבאה (פעם בשעה, בכניסה לסידור היום) הייתה מחזירה אותה ל"נמסרה".
 * מנהל עדיין מסמן אותה ביד, וחתימה אמיתית עובדת כרגיל.
 *
 * בשרת, פעם בשעה (הבעלים 14.12: 1003654 ו־1003649 "כבר נשלחו" ועדיין "ממתין למשלוח" — "למה זה פוספס?"): הבדיקה רצה רק כשמישהו פתח את
 * סידור היום, וחיכתה 8 שניות; בין 3.12 ל־8.12 אף תעודה לא סומנה, ופקעות שיצאו נשארו במשלוח. עכשיו השרת שואל בעצמו (hash-query.server.ts
 * "next", כמו רשימת הלקוחות), והתשובה מסמנת (note-hash-check-apply.server.ts applyNotesAnswer). בדיקה שנכשלה חוזרת אחרי 10 דקות, לא אחרי שעה.
 *
 * הסימון עצמו (markChargedNotes, applyNotesAnswer) בקובץ נפרד: הוא מייבא את dispatch.server, שמגיע (דרך הרכש וחומרי הגלם) בחזרה לממסר
 * של חשבשבת. הממסר מייבא רק את הקובץ הזה, ולכן כאן אין שום import שמגיע אליו (hash-bell.test: "no import in a cycle").
 *
 * תעודה שמשובצת למשאית של היום או של יום שעוד לא הגיע לא מסומנת (14.12: שלוש תעודות של Custr חויבו לפני המשלוח וסומנו "נמסרה"
 * בזמן שהמשאית עוד בדרך, וירדו מהסידור). אם לא נחתמה, הבדיקה של אחרי יום המשאית מסמנת אותה.
 */
import { getSql, type Sql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { parseHashParams, type DocWithState, type HashParams } from "@/lib/mes/rules/hash-query";

/** מי ששאל: השרת עצמו, ואף אחד לא מחכה לתשובה (hash-query.server.ts) */
export const SYSTEM_NOTES = "system:notes";
/** השם שנרשם על תעודה שהבדיקה של השרת סימנה ("סומנה ע״י", ביומן התעודה) */
export const SYSTEM_NOTES_NAME = "GOLD FLOW · בדיקה מול חשבשבת";
/** פעם בשעה */
export const NOTES_CHECK_EVERY_S = 3600;
/** תשובה עם שגיאה מחשבשבת: השרת שואל שוב אחרי 10 דקות */
export const NOTES_RETRY_S = 600;

/** כבוי: HASH_NOTES_CHECK=off (בבדיקות — כדי שבקשה של השרת לא תופיע בתור של בדיקה אחרת; הבדיקה שלו מדליקה) */
export function notesCheckOn(): boolean {
  return (process.env.HASH_NOTES_CHECK ?? "on") !== "off";
}

export type LastNoteCheck = { at: string; checked: number; marked: number; error: string; fresh: boolean };

/**
 * הבדיקה האחרונה מול חשבשבת, מהמסך או מהשרת. fresh: הצליחה בשעה האחרונה, או נכשלה ב־10 הדקות האחרונות.
 * עד 14.12 גם כישלון ("חשבשבת לא ענתה", "הסוכן לא מחובר") נחשב בדיקה לשעה שלמה, ואף אחד לא שאל שוב.
 */
export async function lastNoteCheck(sql: Sql, plantId: string): Promise<LastNoteCheck | null> {
  const row = (await sql<{ at: string; checked: number; marked: number; error: string; fresh: boolean }>`
    select at::text as at, checked, marked, error,
           at > now() - case when error = '' then interval '1 hour' else interval '10 minutes' end as fresh
    from note_hash_checks where plant_id = ${plantId}
  `)[0];
  return row ? { at: row.at, checked: Number(row.checked), marked: Number(row.marked), error: row.error, fresh: row.fresh === true } : null;
}

/** התוצאה של בדיקה (מוצגת בסידור היום: "חשבשבת: נבדק לפני …") */
export async function saveNoteCheck(sql: Sql, plantId: string, checked: number, marked: number, error: string): Promise<void> {
  await sql`
    insert into note_hash_checks (plant_id, at, checked, marked, error) values (${plantId}, now(), ${checked}, ${marked}, ${error})
    on conflict (plant_id) do update set at = now(), checked = excluded.checked, marked = excluded.marked, error = excluded.error
  `;
}

/** תעודות שחשבשבת מראה כמחויבות, כולן או חלקן (ולא מבוטלות): סופקו */
export function invoicedNotes(docs: DocWithState[]): { id: number; number: number }[] {
  return docs.filter((d) => !d.cancelled && (d.state?.label === "חויבה" || d.state?.label === "חויבה חלקית"));
}

/** הפעולה ביומן התעודה (delivery_events.action) של החזרה ל"הונפקה" */
export const UNSHIP_EVENT = "unship";
/** תחילת הפירוט של אותה שורה. לפני POD-UNDO השורה נכתבה כ־action 'note' עם אותה פתיחה, ולכן גם היא נחשבת */
export const UNSHIP_DETAIL = "ביטול קבלה:";

export type HashCheckNote = { id: string; doc_no: string; hash_doc_id: number | null; issued: string; taken_back: boolean; on_truck: boolean };

/**
 * תעודות שהונפקו, לא נחתמו ומחכות למשלוח (120 יום). taken_back: מנהל החזיר אותה ל"הונפקה".
 * תעודה כזו שעדיין "הונפקה" ובלי קבלה — הפעולה האחרונה על הקבלה שלה היא ההחזרה (סימון או חתימה אחריה היו מוציאים אותה מהרשימה).
 * on_truck: משובצת למשאית של היום (today, תאריך ישראל) או של יום אחריו — עוד לא יצאה, או שהמשאית בדרך.
 */
export async function notesForHashCheck(sql: Sql, plantId: string, today = israelYmd()): Promise<HashCheckNote[]> {
  return sql<HashCheckNote>`
    select d.id, d.doc_no, d.hash_doc_id, d.issued_at::date::text as issued,
           exists (
             select 1 from delivery_events e
             where e.delivery_id = d.id and e.plant_id = d.plant_id
               and (e.action = ${UNSHIP_EVENT} or (e.action = 'note' and e.detail like ${`${UNSHIP_DETAIL}%`}))
           ) as taken_back,
           exists (select 1 from truck_assignments a where a.delivery_id = d.id and a.plant_id = d.plant_id and a.day >= ${today}::date) as on_truck
    from deliveries d
    where d.plant_id = ${plantId} and d.status = 'issued' and d.pod_name = '' and d.issued_at > now() - interval '120 days'
  `;
}

/**
 * הבקשה של השרת: כל תעודות המשלוח בחשבשבת מהתאריך של הוותיקה שמחכה עד היום (כמו checkNotesInHash). null — אין מה לשאול:
 * אין תעודה שמחכה, או שבדיקה הצליחה בשעה האחרונה (גם מהמסך). כישלון מהמסך לא עוצר את השרת.
 */
export async function notesCheckParams(plantId: string, today: string): Promise<HashParams | null> {
  const sql = await getSql();
  const last = await lastNoteCheck(sql, plantId);
  if (last?.fresh && !last.error) return null;
  const from = (await notesForHashCheck(sql, plantId)).map((n) => n.issued).sort()[0];
  if (!from) return null;
  return parseHashParams("docs", { group: "notes", from: from > today ? today : from, to: today, key: "" });
}
