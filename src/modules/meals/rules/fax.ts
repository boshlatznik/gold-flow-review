/**
 * הזמנת הצהריים בפקס דרך "משרד ב" (Lexmark MX410de) וסוכן ההדפסה (בעלים 15.11.2026) — הכללים, בלי מסד.
 *
 * • האתר שולח לסוכן את ה־PDF ואת שורת הפקס. הסוכן (1.3.0) הופך את ה־PDF לתמונות, מדפיס אותן דרך הדרייבר של "משרד ב"
 *   לקובץ — בשפה של המדפסת — מוסיף את השורה לפני @PJL ENTER LANGUAGE ושולח לפורט 9100. לא דרך Windows Fax ולא ספק בענן.
 * • 15.11 (בדיקה ראשונה): PDF גולמי עם PJL הודפס כטקסט — המדפסת לא נכנסה ל־PDF, ו־"LFAX RESOLUTION" לא קיים.
 *   לפי המדריך של Lexmark: שורה אחת, @PJL LFAX PHONENUMBER="מספר", ורק בשפה שתומכת בפקס (פלט הדרייבר).
 * • השורות נשמרות בהגדרות (meal_settings.fax_pjl) כדי שאפשר יהיה לתקן אחרי בדיקה בלי גרסת סוכן.
 * • 15.11 ערב (סוכן 1.6.0): פקס מהמחשב עבר רק דרך הדרייבר "Lexmark Universal Fax" (PostScript של Lexmark, אותו פורט כמו
 *   משרד ב). mode "driver" + המדפסת הזו: הדרייבר כותב @PJL LFAX בעצמו והסוכן מחליף בה רק את המספר. ה־PostScript שהסוכן
 *   בונה (mode "ps") פירק את העבודה למאות פקסים שנכשלו (E-820) והדפיס דף שגיאה לכל אחד — הסוכן חוסם אותו מחוץ לבדיקה בלי שליחה.
 * • ניסיונות: עד 3, כל 3 דקות. אחרי השלישי — נכשל סופית, והבוט רואה את זה.
 */

export const FAX_MAX_ATTEMPTS = 3;
export const FAX_RETRY_MINUTES = 3;
/** כמה זמן עבודת פקס מחכה לסוכן לפני שהיא נכשלת (gold-server כבוי) */
export const FAX_EXPIRES_MINUTES = 60;

/** שורת הפקס של Lexmark (Technical Reference: @PJL LFAX PHONENUMBER="number" [STATIONID="name"]). {number} = המספר לחיוג */
export const DEFAULT_FAX_PJL = '@PJL LFAX PHONENUMBER="{number}"';

/**
 * mode "driver": תור הפקס של Lexmark ב־Windows של gold-server (אותו פורט כמו משרד ב) — הדרך שעבדה 15.11.
 * לא נכנס לרשימת המדפסות באתר בכוונה: מדפסת שבוחרים לשילוט הייתה שולחת פקסים.
 */
export const FAX_DRIVER_QUEUE = "Lexmark Universal Fax";

/** לאן עבודת הפקס הולכת: בדרך הדרייבר — לתור הפקס; אחרת (ובבדיקת מדפסת) — למדפסת שנבחרה */
export function faxTarget(mode: string, kind: string, printerTarget: string): string {
  return mode === "driver" && kind !== "probe" ? `win:${FAX_DRIVER_QUEUE}` : printerTarget;
}

export const FAX_STATUSES = ["queued", "sent_to_printer", "fax_ok", "fax_failed", "failed", "dry_run", "probe"] as const;
export type FaxStatus = (typeof FAX_STATUSES)[number];

export const FAX_STATUS_LABEL: Record<string, string> = {
  queued: "בתור",
  sent_to_printer: "נשלח למדפסת",
  fax_ok: "הפקס עבר",
  fax_failed: "הפקס נכשל",
  failed: "נכשל",
  dry_run: "בדיקה בלי שליחה",
  probe: "בדיקת מדפסת",
};

/** רק ספרות; קידומת היציאה לפני המספר. ריק כשאין מספר תקין */
export function dialNumber(prefix: string, number: string): string {
  const digits = number.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return "";
  return `${prefix.replace(/\D/g, "")}${digits}`;
}

/** תו בטוח בתוך מירכאות של PJL: בלי מירכאות, שורות חדשות ותווים מחוץ ל־ASCII */
const pjlSafe = (s: string) => s.replace(/[^\x20-\x7e]/g, "").replace(/"/g, "'").slice(0, 80);

/** השורות שנשלחות, אחרי הצבת המספר והשם */
export function pjlLines(template: string, number: string, title: string): string[] {
  return (template.trim() || DEFAULT_FAX_PJL)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("@PJL") && !/ENTER\s+LANGUAGE|\bEOJ\b/i.test(l))
    .map((l) => l.replace(/\{number\}/g, pjlSafe(number)).replace(/\{title\}/g, pjlSafe(title)));
}

/** אחרי ניסיון שנכשל: עוד ניסיון בעוד 3 דקות, או סופי */
export function nextAttempt(attempts: number, now: Date = new Date()): { retry: true; at: Date } | { retry: false } {
  if (attempts >= FAX_MAX_ATTEMPTS) return { retry: false };
  return { retry: true, at: new Date(now.getTime() + FAX_RETRY_MINUTES * 60_000) };
}

/** דפים בדף הניהול של Lexmark שבודקים בבדיקת המדפסת (יומן פקס / מצב עבודות). מה שעונה — נשמר לקריאה */
export const FAX_PROBE_PATHS = [
  "/",
  "/cgi-bin/dynamic/printer/config/reports/deviceinfo.html",
  "/cgi-bin/dynamic/printer/config/reports/FaxJobLog.html",
  "/cgi-bin/dynamic/printer/config/reports/faxjoblog.html",
  "/cgi-bin/dynamic/printer/config/reports/FaxCallLog.html",
  "/cgi-bin/dynamic/printer/config/secure/fax.html",
  "/cgi-bin/dynamic/printer/PrinterStatus.html",
];
