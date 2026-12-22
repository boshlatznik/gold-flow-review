/**
 * אותו מייל שהגיע כמה פעמים: כל תיבות ה־365 (office, gil, agenta...) מעבירות לתיבת ה־Gmail, ולכל העברה מזהה הודעה
 * וגוף משלה (שורות "מאת:/From:", הערה של המעביר). מזהים לפי התוכן:
 * • יש קובץ (לא תמונת חתימה) — הקבצים הם הזהות: שם וגודל. בלי הגוף והנושא — העברה מוסיפה להם שורות.
 * • בלי קובץ — נושא בלי FW/RE וגוף בלי כותרות/קישורים/חתימה שלנו.
 *
 * לא עושה: לא ניגש למסד ולא מחליט מה לעשות בכפילות (gmail.server.ts).
 */
import { createHash } from "node:crypto";
import { mailInstructions } from "@/lib/mes/scan-read";

/** כמה זמן אחורה מחפשים את אותו מייל (לקוח ששלח שוב אחרי כמה ימים, והעברה מאוחרת מתיבה אחרת) */
export const SAME_MAIL_DAYS = 14;

/** תמונה קטנה שמוטמעת בחתימה (image001.png, לוגו) — לא מזהה מייל */
export function signatureImage(f: { name: string; size: number }): boolean {
  return /\.(png|jpe?g|gif|bmp)$/i.test(f.name) && (f.size < 40_000 || /^image\d{3}\./i.test(f.name.trim()) || /^outlook-/i.test(f.name.trim()));
}

const REPLY_PREFIX = /^\s*((fwd?|fw|re|הועבר|השב|תשובה)\s*:\s*)+/i;

/** נושא השרשור: בלי FW / RE, רווחים אחידים, אותיות קטנות */
export function threadTopic(subject: string): string {
  return String(subject ?? "").replace(REPLY_PREFIX, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * תגובה / העברה בשרשור של הזמנה שכבר נקלטה (RE: הזמנת טובין:5321 אחרי "הזמנת טובין:5321" עם הקובץ):
 * הנושא מתחיל ב־RE / FW, אותו נושא שרשור כמו מייל שנקלט, ואין בה PDF חדש (קובץ שלא היה במייל שנקלט).
 * PDF חדש — אולי הזמנה מתוקנת, וזה לא נחשב תגובה.
 */
export function threadReply(subject: string, pdfNames: string[], earlier: { subject: string; attachments: string }[]): boolean {
  if (!REPLY_PREFIX.test(subject)) return false;
  const topic = threadTopic(subject);
  if (topic.length < 4) return false;
  return earlier.some((m) => {
    if (threadTopic(m.subject) !== topic) return false;
    let names: string[] = [];
    try {
      names = (JSON.parse(m.attachments || "[]") as { name?: string }[]).map((f) => String(f.name ?? "").trim().toLowerCase());
    } catch {
      names = [];
    }
    return pdfNames.every((n) => names.includes(n.trim().toLowerCase()));
  });
}

export function contentKey(subject: string, body: string, files: { name: string; size: number }[]): string {
  const attached = files
    .filter((f) => !signatureImage(f))
    .map((f) => `${f.name.trim().toLowerCase()}:${f.size}`)
    .sort()
    .join("|");
  if (attached) return createHash("sha1").update(`files\n${attached}`).digest("hex");
  const topic = subject
    .replace(/^\s*((fwd?|fw|re|הועבר|השב|תשובה)\s*:\s*)+/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  const text = mailInstructions(body).replace(/\s+/g, "");
  return createHash("sha1").update(`${topic}\n${text}`).digest("hex");
}
