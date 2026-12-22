/**
 * מדפסת אצל ספק או לקוח: קוד חיבור, כתובת היעד בתור, והתווית ברשימת המדפסות.
 * בלי מסד ובלי שרת — גם המסך וגם הבדיקות משתמשים כאן.
 *
 * כתובת יעד (print_jobs.target / printers.queue_name):
 *   remote:<מזהה הסוכן>:<שם המדפסת ב־Windows>
 * סוכן המפעל לא לוקח יעד כזה (העבודה קשורה למדפסת עם partner_id), והתוכנית במשרד הספק מדפיסה רק יעד שלה.
 */

/** גרסת תוכנית החיבור (public/supplier-connector/gold-flow-connector.ps1). לא גרסת סוכן המפעל */
export const CONNECTOR_VERSION = "1.2.0";

/** כמה זמן הקוד שהתוכנית מציגה תקף, עד שמדביקים אותו באתר */
export const CONNECTOR_CODE_HOURS = 72;

/** בלי 0/1/I/O — קל להקליד ולהקריא בטלפון */
export const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** קוד אחרי שמורידים רווחים ומקפים. לא תואם — null (לא מנחשים תו חסר) */
export function normalizePairingCode(input: string): string | null {
  const raw = input.toUpperCase().replace(/[\s-]/g, "");
  if (raw.length !== 8 || [...raw].some((ch) => !PAIRING_ALPHABET.includes(ch))) return null;
  return raw;
}

export function formatPairingCode(raw: string): string {
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function remoteTarget(agentId: string, printerName: string): string {
  return `remote:${agentId}:${printerName}`;
}

/**
 * מה שרואים ברשימת הבחירה.
 * מדפסת מפעל: השם כמו שהוא (הסיומת נשארת של המסך, למשל " · דף A4").
 * מדפסת מרוחקת: שם החברה, שם המדפסת, ומחובר / לא מחובר.
 */
export function printerOptionLabel(p: { name: string; remote?: boolean; online?: boolean; partnerName?: string }, suffix = ""): string {
  if (!p.remote) return `${p.name}${suffix}`;
  const who = p.partnerName ? `${p.partnerName} · ` : "";
  return `${who}${p.name} · ${p.online ? "מחובר" : "לא מחובר"}${suffix}`;
}
