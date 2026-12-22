/**
 * הסימון "נמסרה" של תעודות שחשבשבת מראה כמחויבות: מהמסך (api/hash-query.ts checkNotesInHash, markChargedNotes) ומהבדיקה של השרת
 * פעם בשעה (applyNotesAnswer). מי נבדקת ומתי — note-hash-check.server.ts.
 * כאן רק GOLD FLOW: סימון "נמסרה" (deliverWithoutSignature). שום כתיבה לחשבשבת.
 *
 * בקובץ נפרד כי הוא מייבא את dispatch.server, שמגיע (דרך הרכש וחומרי הגלם) בחזרה לממסר של חשבשבת (hash-query.server.ts). הממסר לא
 * מייבא את הקובץ הזה: התשובה לבדיקה של השרת מגיעה לכאן דרך ה־hooks שהכתובת של הסוכן נותנת לו (hash-query-hooks.server.ts;
 * hash-bell.test: "no import in a cycle").
 */
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { deliverWithoutSignature, refreshTrucks } from "@/lib/mes/dispatch.server";
import { invoicedNotes, notesForHashCheck, saveNoteCheck, SYSTEM_NOTES, SYSTEM_NOTES_NAME, type HashCheckNote } from "@/lib/mes/note-hash-check.server";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { israelYmd } from "@/lib/mes/rules/dates";
import { shapeHashAnswer, type HashAnswers, type HashParams } from "@/lib/mes/rules/hash-query";
import { hashDocNumber } from "@/lib/mes/hashavshevet";

/**
 * מסמן "נמסרה" את התעודות שחשבשבת מראה כמחויבות (invoiced: מספר פנימי ומספר מסמך). sql = הטרנזקציה של הסימון.
 * skipped: מחויבת בחשבשבת, אבל מנהל החזיר אותה ל"הונפקה" — לא מסומנת. onTruck: מחויבת, אבל משובצת למשאית של היום או של
 * יום שעוד לא הגיע — לא מסומנת (חויבה לפני המשלוח; המשאית עוד לא יצאה או בדרך).
 */
export async function markChargedNotes(
  sql: Sql,
  member: { plantId: string; userId: string; displayName: string },
  notes: HashCheckNote[],
  invoiced: { id: number; number: number }[],
): Promise<{ marked: string[]; skipped: string[]; onTruck: string[]; trucks: { deviceId: string; day: string }[] }> {
  const byId = new Set(invoiced.map((d) => d.id));
  const byNo = new Set(invoiced.map((d) => d.number));
  const charged = notes.filter((n) => (n.hash_doc_id !== null && byId.has(Number(n.hash_doc_id))) || byNo.has(hashDocNumber(n.doc_no)));
  const marked: string[] = [];
  const trucks: { deviceId: string; day: string }[] = [];
  for (const n of charged) {
    if (n.taken_back || n.on_truck) continue;
    const r = await deliverWithoutSignature(sql, member, n.id, "סופק לפי חשבשבת", "hash");
    if (r) {
      marked.push(r.docNo);
      trucks.push(...r.trucks);
    }
  }
  return {
    marked,
    skipped: charged.filter((n) => n.taken_back).map((n) => docLabel(n.doc_no)),
    onTruck: charged.filter((n) => n.on_truck && !n.taken_back).map((n) => docLabel(n.doc_no)),
    trucks,
  };
}

/**
 * התשובה של הסוכן לבקשה של השרת: כל תעודה שמחכה ומחויבת בחשבשבת מסומנת "נמסרה" (כמו בכניסה לסידור היום), המשאיות מתעדכנות,
 * והתוצאה נשמרת. תעודה שמנהל החזיר ל"הונפקה" מדולגת (markChargedNotes).
 */
export async function applyNotesAnswer(
  plantId: string,
  params: HashParams,
  raw: unknown,
  today = israelYmd(),
): Promise<{ checked: number; marked: string[]; skipped: string[]; onTruck: string[] }> {
  if (params.kind !== "docs" || params.group !== "notes") return { checked: 0, marked: [], skipped: [], onTruck: [] };
  const docs = (shapeHashAnswer(params, raw, today) as HashAnswers["docs"]).docs;
  const sql = await getSql();
  const notes = await notesForHashCheck(sql, plantId, today);
  const invoiced = invoicedNotes(docs);
  const member = { plantId, userId: SYSTEM_NOTES, displayName: SYSTEM_NOTES_NAME };
  const { marked, skipped, onTruck, trucks } = notes.length && invoiced.length
    ? await withTransaction((tx) => markChargedNotes(tx, member, notes, invoiced))
    : { marked: [], skipped: [], onTruck: [], trucks: [] };
  if (trucks.length) await refreshTrucks(sql, plantId, trucks);
  await saveNoteCheck(sql, plantId, notes.length, marked.length, "");
  return { checked: notes.length, marked, skipped, onTruck };
}
