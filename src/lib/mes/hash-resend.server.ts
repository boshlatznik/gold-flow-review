/**
 * שליחה חוזרת של תעודה אחת לחשבשבת (תיקון חירום 23.11, D): מהמסך (בעלים / אדמיניסטרציה) ומ־/api/bot/hash/resend (מפתח עם scope "hash:write").
 * אין כאן שליחה בכמות: תעודה אחת בכל בקשה, והקלט מסרב לרשימה.
 *
 * מה הבקשה עושה: מחזירה את התעודה לתור ("ממתינה לחשבשבת") ומעירה את הסוכן. השליחה עצמה היא של הסוכן בריצה הבאה, ושם נבדק הקיום:
 * hash-sync.ps1 מחפש בחשבשבת מסמך מופק (Status<>0) במספר של התעודה, אצל אותו לקוח ובסוג שלה, ו־buildHashFiles עוצר אותה לעולם
 * ("כבר קיימת בחשבשבת", hard, בכל מצב של הבדיקה). לפני זה הבקשה עצמה מסרבת למה שהאתר כבר יודע: נקלטה (מזהה מסמך), או נשלחה לפני דקות.
 *
 * אידמפוטנטית: תעודה שכבר בתור — מחזירה "already-queued" בלי לשנות כלום. מוגבלת: HASH_RESEND_PER_HOUR לבקשות ביום־עבודה של מפעל, ו־
 * HASH_RESEND_PER_NOTE לתעודה ביממה. כל בקשה (גם סירוב) נרשמת: בקשה של אדם ב־delivery_actions דרך logUserAction, של הבוט דרך הרישום
 * של /api/bot, ושינוי המצב ביומן התעודה.
 */
import { getSql, withTransaction } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { logDeliveryEvent } from "@/lib/mes/api/delivery-desk";
import { type DeliveryActor } from "@/lib/mes/delivery-actions.server";
import { HASH_RESEND_IN_FLIGHT_MINUTES, HASH_RESEND_PER_HOUR, HASH_RESEND_PER_NOTE, type ResendInput, type ResendResult } from "@/lib/mes/rules/hash-resend";
import { wantHashSync } from "@/lib/mes/hash-sync-flag";

/** תחילת השורה ביומן התעודה: לפיה סופרים שליחות חוזרות למגבלה */
const RESEND_PREFIX = "שליחה חוזרת לחשבשבת";
type Row = { id: string; doc_no: string; status: string; kind: string; hash_sent_at: string | null; hash_status: string; hash_doc_id: number | null; hash_error: string; recent: boolean };

export async function resendNoteCore(actor: DeliveryActor, input: ResendInput): Promise<ResendResult> {
  const who = actor.displayName;
  const result = await withTransaction(async (sql) => {
    const rows = await sql<Row>`
      select id, doc_no, status, kind, hash_sent_at::text as hash_sent_at, hash_status, hash_doc_id, hash_error,
             coalesce(hash_sent_at > now() - make_interval(mins => ${HASH_RESEND_IN_FLIGHT_MINUTES}), false) as recent
      from deliveries
      where plant_id = ${actor.plantId} and kind = 'note' and (${input.id} <> '' and id = ${input.id} or ${input.docNo} <> '' and doc_no = ${input.docNo})
      for update
    `;
    if (rows.length === 0) throw new MesError("התעודה לא נמצאה");
    if (rows.length > 1) throw new MesError("יותר מתעודה אחת במספר הזה — שלחו id");
    const note = rows[0]!;
    if (note.status !== "issued" && note.status !== "shipped") throw new MesError(`רק תעודה שהונפקה נשלחת לחשבשבת (${note.doc_no} במצב ${note.status})`);
    // כבר בחשבשבת: לא שולחים שוב (כפילות במסמך)
    if (note.hash_status === "imported" || note.hash_doc_id) throw new MesError(`${note.doc_no} כבר נקלטה בחשבשבת (מזהה מסמך ${note.hash_doc_id ?? "?"}) — לא נשלחת שוב`);
    // כבר ממתינה בתור: הבקשה אידמפוטנטית ולא משנה כלום
    if (!note.hash_sent_at) return { note, state: "already-queued" as const };
    if (note.hash_status === "sent" && note.recent) throw new MesError(`${note.doc_no} נשלחה לקליטה לפני פחות מ־${HASH_RESEND_IN_FLIGHT_MINUTES} דקות והדיווח עוד לא חזר — לא שולחים שוב`);
    // מגבלות: לשעה (למפעל) ולתעודה ביממה
    const hour = Number((await sql<{ n: number }>`select count(*)::int as n from delivery_events where plant_id = ${actor.plantId} and action = 'חשבשבת' and detail like ${RESEND_PREFIX + '%'} and created_at > now() - interval '1 hour'`)[0]?.n ?? 0);
    if (hour >= HASH_RESEND_PER_HOUR) throw new MesError(`יותר מדי שליחות חוזרות בשעה האחרונה (${HASH_RESEND_PER_HOUR}) — נסו מאוחר יותר`);
    const day = Number((await sql<{ n: number }>`select count(*)::int as n from delivery_events where plant_id = ${actor.plantId} and delivery_id = ${note.id} and action = 'חשבשבת' and detail like ${RESEND_PREFIX + '%'} and created_at > now() - interval '1 day'`)[0]?.n ?? 0);
    if (day >= HASH_RESEND_PER_NOTE) throw new MesError(`${note.doc_no} נשלחה שוב ${day} פעמים ביממה האחרונה — בדקו למה היא נכשלת לפני שמנסים שוב`);
    await sql`
      update deliveries set hash_sent_at = null, hash_sent_by = '', hash_batch = '', hash_status = '', hash_error = '', hash_guard = '', hash_check = ''
      where plant_id = ${actor.plantId} and id = ${note.id} and hash_status <> 'imported' and hash_doc_id is null
    `;
    await logDeliveryEvent(actor.plantId, note.id, "חשבשבת", `${RESEND_PREFIX} בבקשת ${who}${note.hash_error ? ` (הכשל הקודם: ${note.hash_error.slice(0, 200)})` : ""}. הסוכן בודק שאין כבר מסמך כזה בחשבשבת לפני השליחה`, who, sql);
    return { note, state: "queued" as const };
  });
  // אחרי השמירה: הפעמון מעיר את hash-sync, שהיה מוריד את הדגל ולא מוצא כלום אילו היה לפניה
  if (result.state === "queued") await wantHashSync(actor.plantId);
  return {
    id: result.note.id,
    docNo: result.note.doc_no,
    state: result.state,
    note: result.state === "queued" ? "הוחזרה לתור. הסוכן בודק בחשבשבת שאין מסמך כזה, ושולח בריצה הקרובה" : "התעודה כבר בתור, לא שונה כלום",
  };
}

/** מי נתן שליחה חוזרת לבוט: scope hash:write על המפתח, בידי הבעלים */
export const HASH_WRITE_SCOPE = "hash:write";

export async function setHashScope(plantId: string, on: boolean): Promise<{ before: string[]; after: string[] }> {
  const sql = await getSql();
  const row = (await sql<{ scopes: string[] }>`select scopes from logistics_bot where plant_id = ${plantId}`)[0];
  if (!row) throw new MesError("עוד אין מפתח לבוט");
  const before = row.scopes ?? [];
  const rest = before.filter((s) => s !== HASH_WRITE_SCOPE);
  const after = on ? [...rest, HASH_WRITE_SCOPE] : rest;
  await sql`update logistics_bot set scopes = ${JSON.stringify(after)}::jsonb where plant_id = ${plantId}`;
  return { before, after };
}
