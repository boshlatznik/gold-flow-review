/**
 * קבצים מצורפים של מיילים (mail_files.data), בשתי צורות בעמודה אחת (מפרט 04, שלב A):
 *   • base64 — כך נשמרו עד עכשיו (187MB במסד, 184 מהם TOAST);
 *   • הפניה "blob:plants/<מפעל>/mail/<הודעה>/<uuid>" — הקובץ ב־Vercel Blob הפרטי (files/blob.server.ts).
 * כל קורא עובר כאן (loadMailFile): אותה פונקציה מבינה את שתי הצורות, ולכן קוראים מתחלפים בזמנים שונים, בלי יום מעבר אחד.
 * כותבים: storeMailFile — Blob כשיש, ובלי Blob או בכשל base64 (לא מאבדים קובץ), כמו saveDataUrl.
 *
 * שלב ב (#91): הקליטה ב־mail/gmail.server.ts כותבת דרך storeMailFile, ובייצור חנות ה־Blob (gold-mes-blob, BLOB_STORE_ID) כבר מחוברת — מיילים חדשים נשמרים ב־Blob, והעמודה מחזיקה הפניה. base64 נשאר רק לשורות הישנות ולמקרה שה־Blob לא זמין. שלב ג — העברת הקיים.
 * הבדיקה scripts/check-mail-files-access.mjs מונעת מקורא חדש לפענח base64 בעצמו.
 */
import type { Sql } from "@/lib/db";
import { BLOB_PREFIX, readStored, removeStored, saveBytes } from "@/lib/mes/files/blob.server";

/** הקובץ → מה שנכתב לעמודה data: הפניה ל־Blob, או base64 */
export async function storeMailFile(plantId: string, messageId: string, bytes: Buffer, mime: string): Promise<string> {
  return (await saveBytes(plantId, `mail/${messageId}`, bytes, mime)) ?? bytes.toString("base64");
}

/** התוכן מערך העמודה data: מ־Blob (הפניה) או מ־base64. null — הפניה שהקובץ שלה לא נמצא ב־Blob */
export async function loadMailFile(data: string): Promise<Buffer | null> {
  if (data.startsWith(BLOB_PREFIX)) return (await readStored(data))?.bytes ?? null;
  return Buffer.from(data, "base64");
}

/** מחיקת הקבצים שב־Blob (מייל שנמחק, או העלאה שהעסקה שלה נכשלה). הפניות base64 — מדלג */
export async function deleteMailFileBlobs(refs: string[]): Promise<number> {
  return removeStored(refs);
}

export type MailFileContent = { id: string; messageId: string; name: string; mime: string; size: number; content: Buffer };

/**
 * הקבצים של כמה עותקים של אותו מייל, בלי כפילויות (שם + גודל), בסדר הרגיל (הודעה, שם).
 * קודם בוחרים בלי data (מי ייחודי, ב־SQL), ורק אז טוענים את התוכן של הייחודיים: לא קוראים את כל העותקים רק כדי לזרוק את רובם.
 */
export async function uniqueMailFiles(sql: Sql, messageIds: string[]): Promise<MailFileContent[]> {
  if (messageIds.length === 0) return [];
  const unique = await sql<{ id: string }>`
    select distinct on (name, size) id from mail_files where message_id = any(${messageIds}) order by name, size, message_id, id
  `;
  if (unique.length === 0) return [];
  const rows = await sql<{ id: string; message_id: string; name: string; mime: string; size: number; data: string }>`
    select id, message_id, name, mime, size, data from mail_files where id = any(${unique.map((u) => u.id)}) order by message_id, name
  `;
  const out: MailFileContent[] = [];
  for (const r of rows) {
    const content = await loadMailFile(r.data);
    if (content) out.push({ id: r.id, messageId: r.message_id, name: r.name, mime: r.mime, size: Number(r.size), content });
  }
  return out;
}
