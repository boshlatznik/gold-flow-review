/**
 * "פתח בוואטסאפ" בהצעת מחיר (the owner, 6.12): קישור wa.me עם המספר והודעה מוכנה. לא שולח כלום מהשרת — אדם לוחץ "שלח" בוואטסאפ שלו.
 * (שליחה אוטומטית ללקוח דורשת אישור של הבעלים: מתג wa_sign_settings הוא לחתימה בלבד.) המספר מנורמל כמו בוואטסאפ של חתימת התעודות.
 */
import { waMobile } from "@/lib/mes/rules/wa-sign";

/** אותם כללי הפעלה ככפתורי המייל: לא בוטלה, ויש נמען תקין */
export function quoteWaEnabled(o: { busy: boolean; cancelled: boolean; phone: string }): boolean {
  return !o.busy && !o.cancelled && waMobile(o.phone) !== null;
}

/** https://wa.me/9725XXXXXXXX?text=… — null כשהמספר לא נייד ישראלי תקין */
export function quoteWaUrl(phone: string, text: string): string | null {
  const m = waMobile(phone);
  return m ? `https://wa.me/${m}?text=${encodeURIComponent(text)}` : null;
}

/** נוסח ההודעה: ההודעה האישית (אם יש) ואז מספר ההצעה והלקוח. ה־PDF נשלח במייל (אין עמוד ציבורי להצעה), לכן אין קישור בגוף ההודעה */
export function quoteWaText(o: { quoteNo: string; customer: string; signer: string; toAgent: boolean; message?: string }): string {
  const head = (o.message ?? "").trim();
  const line = `הצעת מחיר ${o.quoteNo} · ${o.customer}`;
  if (o.toAgent) return head ? `${head}\n${line}` : line;
  return `${head || "שלום,"}\n${line}\n${o.signer}`;
}

/** ערוצי השליחה בחלון: לפחות אחד, ולכל ערוץ נמען תקין (מייל / נייד ישראלי); הנמענים — אנשי הקשר של הלקוח ו/או הסוכן (the owner 7.12) */
export function sendRecipientsError(o: { email: boolean; wa: boolean; emails: string[]; phones: string[] }, emailOk: (a: string) => boolean): "none" | "email" | "phone" | "" {
  if (!o.email && !o.wa) return "none";
  if (o.email && (!o.emails.length || o.emails.some((a) => !emailOk(a)))) return "email";
  if (o.wa && (!o.phones.length || o.phones.some((p) => waMobile(p) === null))) return "phone";
  return "";
}

export function sendChannelsError(o: { email: boolean; wa: boolean; emails: string[]; phone: string }, emailOk: (a: string) => boolean): "none" | "email" | "phone" | "" {
  return sendRecipientsError({ email: o.email, wa: o.wa, emails: o.emails, phones: [o.phone] }, emailOk);
}

/** ברירת המחדל של הסוכן בחלון: הסוכן של ההצעה, ואם אינו ברשימה (כבר לא סוכן) — לא נבחר סוכן */
export function defaultAgent(agentId: string, agents: { userId: string }[]): string {
  return agents.some((a) => a.userId === agentId) ? agentId : "";
}

/** idem של משימת הבוט: דקה אחת לכל הצעה ולמספר — לחיצה כפולה לא שולחת פעמיים, שליחה חוזרת אחרי דקה כן */
export function quoteWaJobIdem(quoteId: string, tail: string, nowMs: number): string {
  return `qwa:${quoteId}:${tail}:${Math.floor(nowMs / 60_000)}`;
}

const MAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
/** המייל של סוכן: מה שמולא אצלו (members.contact_email), אחרת מייל החשבון — ורק אם נכנס עם מייל (שם משתמש = אין מייל אמיתי) */
export function agentEmailOf(o: { contactEmail?: string | null; accountEmail?: string | null; username?: string | null }): string {
  const own = (o.contactEmail ?? "").trim().toLowerCase();
  if (MAIL.test(own)) return own;
  const acc = (o.accountEmail ?? "").trim().toLowerCase();
  return (o.username ?? "") === "" && MAIL.test(acc) ? acc : "";
}
