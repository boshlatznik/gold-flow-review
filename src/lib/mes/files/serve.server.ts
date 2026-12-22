/**
 * /api/files/<נתיב> — קובץ מה־Blob הפרטי. אין קישור ציבורי: כל בקשה עוברת כאן.
 *
 * מי רשאי (אחרי שהמשתמש מחובר, והנתיב plants/<מפעל>/<תיקייה>/… הוא של המפעל שלו; מפעל אחר — כאילו לא קיים):
 *   • מנהל: כל קובץ של המפעל.
 *   • עובד (operator): רק תיקיות שאינן רגישות. מיילים, תעודות חתומות, חשבוניות, קבלות, נייר, הצעות סוכן ותמונות נהג — לא.
 *   • סוכן מכירות מחובר: תיקיות שאינן רגישות, ובנוסף קובץ הצעה (agent-quotes) של קישור שמשויך אליו בלבד (agent_links.member_user_id = הוא). בקשות סוכן (agent-requests): לא.
 *   • ספק / גורם חיצוני (partnerId): רק קובץ של רשומה ששייכת לו: תעודה חתומה (pod/<תעודה>/…) של תעודה שהוא הספק שלה. כל השאר — לא.
 * לא מחובר — 401.
 *

 * כותרות: PNG / JPEG / WEBP / HEIC / PDF אמיתי (לפי ה־magic bytes, לא לפי הסוג שנשמר): inline עם nosniff, בלי sandbox. כל השאר (SVG, HTML ושאר): attachment, application/octet-stream, nosniff ו־CSP sandbox.
 * כך קובץ שהועלה בידי ספק לא יכול להריץ קוד בדומיין של האתר. הנתיב עצמו נבדק ב־safe-path.ts לפני כל הרשאה.
 */
import { loadMember, type Member } from "@/lib/mes/api/core";
import { getSql } from "@/lib/db";
import { BLOB_PREFIX, plantOfPath, readStored } from "@/lib/mes/files/blob.server";
import { sniffFileType } from "@/lib/mes/files/file-type";
import { decodeSafePath } from "@/lib/mes/files/safe-path";

export type FileDeps = {
  userId?: () => Promise<string>;
};

/** תיקיות שרק מנהל רואה (מיילים, הוכחות מסירה ומסמכים כספיים) */
export const SENSITIVE_FOLDERS = new Set(["mail", "pod", "purchase-invoices", "purchase-receipts", "paper", "agent-quotes", "agent-requests", "driver"]);

const isSensitive = (folder: string) => SENSITIVE_FOLDERS.has(folder);

/** תיקיות שהשרת עצמו כותב אליהן SVG שהוא מייצר (תוכנית שטאנץ): מוצג כתמונה. SVG שהועלה בידי משתמש בכל תיקייה אחרת יורד כקובץ */
const TRUSTED_SVG_FOLDERS = new Set(["die-layouts"]);

/** הרשאה לקובץ מסוים. pathname = plants/<מפעל>/<תיקייה>/… (כבר אומת שהמפעל הוא של המשתמש) */
export async function canReadFile(member: Member, pathname: string): Promise<boolean> {
  const parts = pathname.split("/");
  const folder = parts[2] ?? "";
  if (member.partnerId) {
    // ספק: רק תעודה חתומה של תעודה ששייכת לו
    if (folder !== "pod" || !parts[3]) return false;
    const hit = await (await getSql())<{ x: number }>`select 1 as x from deliveries where id = ${parts[3]} and plant_id = ${member.plantId} and partner_id = ${member.partnerId}`;
    return Boolean(hit[0]);
  }
  if (member.role === "manager" && !member.salesAgent) return true;
  // סוכן מכירות מחובר: אף פעם לא גישה רחבה למפעל. קובץ הצעה (agent-quotes) רק אם הוא של הצעה שנפתחה מקישור שמשויך אליו (agent_links.member_user_id), נבדק בשרת דרך הרשומה.
  // תמונות בקשה (agent-requests) לא שמורות ברשומה עם בעלים, ולכן נשארות סגורות עד שתהיה כזו
  if (member.salesAgent && folder === "agent-quotes") {
    const ref = `blob:${pathname}`;
    const hit = await (await getSql())<{ x: number }>`
      select 1 as x from agent_quotes q join agent_links l on l.id = q.link_id
      where q.plant_id = ${member.plantId} and q.share_pdf = ${ref} and l.member_user_id = ${member.userId}
    `;
    return Boolean(hit[0]);
  }
  return !isSensitive(folder);
}

export async function serveFile(splat: string, deps: FileDeps = {}): Promise<Response> {
  // פענוח אחד לכל קטע ובדיקה (safe-path.ts): . .. \\ % ? # תווי בקרה, / אחרי פענוח, או נתיב שמשתנה בנרמול URL = בקשה פגומה, לפני כל הרשאה ולפני החנות
  const pathname = decodeSafePath(splat);
  if (!pathname) return new Response("Bad path", { status: 400 });
  let userId: string;
  try {
    userId = await (deps.userId ?? (async () => (await import("@/lib/auth/verify.server")).requireUserId()))();
  } catch {
    return new Response("Unauthorized", { status: 401 });
  }
  const member = await loadMember(userId);
  const plantId = member?.plantId ?? "";
  // מפעל אחר — כאילו לא קיים
  if (!member || !plantId || plantOfPath(pathname) !== plantId) return new Response("Not found", { status: 404 });
  // אין הרשאה לרשומה הזו: גם כאן "לא נמצא", כדי שלא ללמוד אילו נתיבים קיימים
  if (!(await canReadFile(member, pathname))) return new Response("Not found", { status: 404 });
  const file = await readStored(`${BLOB_PREFIX}${pathname}`);
  if (!file) return new Response("Not found", { status: 404 });
  const safe = sniffFileType(file.bytes);
  const name = pathname.split("/").at(-1)!.replace(/[^\w.-]/g, "_").slice(0, 80) || "file";
  const trustedSvg = !safe && file.contentType === "image/svg+xml" && TRUSTED_SVG_FOLDERS.has(pathname.split("/")[2] ?? "");
  // PNG / JPEG / WEBP / HEIC / PDF אמיתי (לפי הבתים): מוצג בדפדפן, עם nosniff ובלי sandbox (sandbox שובר את מציג ה־PDF של Chrome).
  // כל השאר: קובץ להורדה, application/octet-stream, nosniff ו־CSP sandbox. SVG שהשרת מייצר (תוכנית שטאנץ) נשאר image/svg+xml כדי שיוצג ב־<img>, אבל גם הוא להורדה ב־sandbox
  const headers: Record<string, string> = safe
    ? { "Content-Type": safe.mime, "Content-Disposition": `inline; filename="${name}"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400" }
    : {
        "Content-Type": trustedSvg ? "image/svg+xml" : "application/octet-stream",
        "Content-Disposition": `attachment; filename="${name}"`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
        "Cache-Control": "private, max-age=86400",
      };
  return new Response(new Uint8Array(file.bytes), { headers });
}
