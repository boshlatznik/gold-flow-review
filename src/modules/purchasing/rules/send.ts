/**
 * מודול הרכש, חלק 4: מתי מותר לשלוח הזמנה לספק במייל. כללים טהורים.
 * בעלים: "שום דבר לא יוצא לספק בלי אישור אדם" (הפרומפט), "קודם חשבשבת, ורק אחר כך הספק" (3.11/12.11), המייל מאחורי מתג כבוי,
 * הספק הראשון ג.ר (16.11). לכן: הזמנה מאושרת + נמצאה בחשבשבת וזהה + המתג דולק + הספק ברשימה + כתובת תקינה.
 */

export const SENT_VIA = ["mail", "phone", "whatsapp", "other"] as const;
export type SentVia = (typeof SENT_VIA)[number];
export const SENT_VIA_HE: Record<SentVia, string> = { mail: "נשלחה במייל", phone: "נמסרה בטלפון", whatsapp: "נמסרה ב־WhatsApp", other: "נמסרה בדרך אחרת" };

export type SendSettings = { mailOn: boolean; mailSuppliers: string[] };
export type SendOrder = { status: string; hashState: string; supplierKey: string };

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i;

/** כתובות מתוך טקסט חופשי (פסיק, נקודה־פסיק, רווח, שורה): תקינות, בלי כפילויות, עד 10 */
export function parseEmails(text: string): { ok: string[]; bad: string[] } {
  const ok: string[] = [];
  const bad: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const v = raw.trim().replace(/^<|>$/g, "").toLowerCase();
    if (!v) continue;
    if (!EMAIL.test(v)) bad.push(raw.trim());
    else if (!ok.includes(v)) ok.push(v);
  }
  return { ok: ok.slice(0, 10), bad };
}

/** למה אי אפשר לשלוח במייל (ריק — אפשר) */
export function mailBlockers(o: SendOrder, s: SendSettings, emails: string[]): string[] {
  const out: string[] = [];
  if (o.status !== "approved") out.push("ההזמנה לא מאושרת");
  if (o.hashState !== "verified")
    out.push(o.hashState === "mismatch" ? "ההזמנה בחשבשבת שונה ממה שאושר — מתקנים קודם" : "קודם חשבשבת: ההזמנה עוד לא נמצאה בחשבשבת (רענון ב\"רכש היום\" אחרי הקליטה)");
  if (!s.mailOn) out.push("שליחת מיילים לספקים כבויה (הבעלים מדליק בהגדרות הרכש)");
  else if (!s.mailSuppliers.map((k) => k.trim().toUpperCase()).includes(o.supplierKey.trim().toUpperCase()))
    out.push("הספק עוד לא ברשימת הספקים שמקבלים מייל (הבעלים מוסיף בהגדרות הרכש)");
  if (!emails.length) out.push("אין כתובת מייל לספק");
  return out;
}

/** מפתחות ספקים מטקסט (פסיק / שורה), בלי כפילויות */
export function parseKeys(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((k) => k.trim()).filter((k) => k && k.length <= 15))].slice(0, 100);
}

/**
 * יומן השליחה לספק (CTO 1.12, "quotes and supplier PO sending"): כל ניסיון — מתי, למי, מי לחץ, הצליח או נכשל.
 * נבנה מיומן ההזמנה (purchase_order_events): `sent` (מייל / טלפון / WhatsApp) ו־`send-failed` (המייל לא יצא). בלי טבלה חדשה.
 * שום דבר לא נשלח מכאן ולא לבד: שליחה קורית רק בלחיצת אדם על "שליחה" (sendOrderMail).
 */
export type SendAttempt = { at: string; by: string; ok: boolean; via: string; to: string[]; rejected: string[]; why: string };

export const SEND_FAILED = "send-failed";

/** events בסדר הכתיבה (הישן קודם, כמו orderEvents); התוצאה — החדש קודם */
export function sendLog(events: { at: string; by_name: string; action: string; detail: unknown }[]): SendAttempt[] {
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === "string" && v ? v.split(/,\s*/) : []);
  return events
    .filter((e) => e.action === "sent" || e.action === SEND_FAILED)
    .map((e) => {
      let d: Record<string, unknown> = {};
      try {
        d = (typeof e.detail === "string" ? JSON.parse(e.detail) : e.detail ?? {}) as Record<string, unknown>;
      } catch {
        d = {};
      }
      return { at: e.at, by: e.by_name, ok: e.action === "sent", via: String(d.via ?? "mail"), to: list(d.to), rejected: list(d.rejected), why: String(d.why ?? d.note ?? "") };
    })
    .reverse();
}

/** הניסיון האחרון נכשל ואין אחריו מסירה — זה מה ש־/ops מציג כ"שליחה לספק נכשלה" */
export function lastSendFailed(log: SendAttempt[]): boolean {
  return log.length > 0 && !log[0]!.ok;
}
