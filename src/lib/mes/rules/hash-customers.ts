/**
 * פרטי לקוחות ישירות מחשבשבת (בעלים 1.11: "אתה תמשוך את כל מה שצריך מהחשבשבת בעצמך" · "כל פרטי הלקוח כולל הסוכן / ח.פ.").
 * הקובץ gold-flow-hash-customers.csv נכתב בשרת חשבשבת בקריאה בלבד (public/hashavshevet/hash-customers.ps1): לכל כרטיס לקוח
 * (קוד מיון 1xx) — מפתח, שם, ח.פ., טלפון, אימייל, כתובת, עיר, תנאי התשלום והסוכן. נטען באותו מקום כמו האלפון (RTF):
 * הגדרות ← חשבשבת ← פרטי לקוחות מחשבשבת.
 *
 * לא עושה: לא קורא את הטלפון השני (SPhone) — בחשבשבת יש בו לרוב הערה או הנייד של הסוכן ("אורן-נייד: 054-…"), ולא את
 * "ארץ" — יש בה כתובות ות.ד.; לקוח חו״ל מסמנים בכרטיס.
 */
import { parseCsv } from "./hash-agents";
import type { IndexAccount } from "./hash-index";
import { cleanTerms } from "./payment-terms";

/** הכתובות של אות הזהב — חשבשבת שולח אליהן העתקים של המסמכים; הן לא האימייל של הלקוח */
const OUR_MAIL = /@plant\.example$/i;

/** האימיילים של הלקוח מהכרטיס בחשבשבת: בלי הכתובות שלנו, בלי כפולים */
export function customerEmails(raw: string): string {
  const all = raw
    .split(/[;,\s]+/)
    .map((e) => e.trim())
    .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && !OUR_MAIL.test(e));
  return [...new Set(all.map((e) => e.toLowerCase()))].map((low) => all.find((e) => e.toLowerCase() === low)!).join("; ");
}

/** תנאי התשלום כמו בכרטיס ב־GOLD FLOW: "שוטף + 60 יום" → "שוטף + 60", "מזומן !" → "מזומן"; כל השאר — הנוסח של חשבשבת */
export function hashTerms(raw: string): string {
  const text = raw.replace(/!/g, " ").replace(/\s+/g, " ").trim();
  const net = /^שוטף\s*\+\s*(\d+)\s*(?:יום|ימים)?$/.exec(text);
  return cleanTerms(net ? `שוטף + ${net[1]}` : text);
}

export function parseHashCustomersCsv(text: string): IndexAccount[] {
  const rows = parseCsv(text);
  const head = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const col = (name: string) => head.indexOf(name.toLowerCase());
  if (col("AccountKey") < 0 || col("FullName") < 0 || col("CreditTerms") < 0) throw new Error("זה לא קובץ הלקוחות מחשבשבת: חסרות בו העמודות AccountKey, FullName ו־CreditTerms");
  const at = (r: string[], name: string) => {
    const i = col(name);
    return i >= 0 ? (r[i] ?? "").trim() : "";
  };
  return rows
    .slice(1)
    .filter((r) => at(r, "AccountKey"))
    .map((r) => ({
      key: at(r, "AccountKey"),
      name: at(r, "FullName"),
      sort: at(r, "SortGroup"),
      city: at(r, "City"),
      address: at(r, "Address"),
      taxId: at(r, "TaxFileNum"),
      phone: at(r, "Phone"),
      email: customerEmails(at(r, "EMail")),
      paymentTerms: hashTerms(at(r, "CreditTerms")),
      agentNo: Math.max(0, Math.trunc(Number(at(r, "Agent")) || 0)),
      agentName: at(r, "AgentName"),
      agentActive: at(r, "AgentActive") !== "0",
    }));
}
