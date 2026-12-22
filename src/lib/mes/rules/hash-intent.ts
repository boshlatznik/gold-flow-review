/**
 * בקשה חופשית בדוחות חשבשבת (בעלים 1.11.2026: "בקשות בכתיבה חופשית (יתחבר לסוכן של קלוד) - יבין איזה דוח מבוקש ויבצע -
 * מתוך המידע שמאופשר וחשוף בלבד").
 *
 * ה־AI מקבל רק את הטקסט שהמשתמש הקליד ואת התאריך של היום, ומחזיר איזה דוח מהדף לפתוח (ai/hash-intent.server.ts).
 * הנתונים עצמם לא נשלחים אליו. הדוח נפתח במסלול הרגיל, עם ההרשאות הרגילות: סוכן רואה רק את שלו.
 * כאן: הצורה של התשובה, הניקוי שלה, והמעבר ממנה לכתובת בדף (?v=…). אין כאן רשת.
 */
import { DOC_GROUP_IDS, HISTORY_FROM, type DocGroup } from "./hash-query";

/** agent: דוח של סוכן, לבעלים בלבד. השם בשדה customer, כמו שנאמר; המסך מוצא אותו ברשימת הסוכנים */
export const INTENT_REPORTS = ["docs", "customer", "item", "balance", "supply", "debts", "customers", "search", "agent", "unclear"] as const;
export type IntentReport = (typeof INTENT_REPORTS)[number];
export const INTENT_TABS = ["orders", "notes", "invoices", "items", "debt"] as const;
export type IntentTab = (typeof INTENT_TABS)[number];

/** מה ה־AI מחזיר (הסכמה ב־ai/hash-intent.server.ts — אותם שדות) */
export type HashIntent = {
  report: IntentReport;
  group: DocGroup | null;
  from: string | null;
  to: string | null;
  /** הלקוח כמו שנכתב — שם או מפתח חשבון. התרגום למפתח נעשה בחשבשבת, בהיקף של המשתמש */
  customer: string | null;
  item: string | null;
  /** לחיפוש: מספר מסמך, הזמנת לקוח וכו׳ */
  query: string | null;
  tab: IntentTab | null;
  /** משפט קצר בעברית: מה יוצג */
  explanation: string;
  /** רק הזמנות פתוחות (מהאינדקס; ה־AI לא מחזיר את זה) */
  openOnly?: boolean;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const txt = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** ניקוי התשובה: ערכים לא מוכרים → null, תאריכים רק בפורמט, טווח בתוך 2020..היום */
export function cleanIntent(raw: unknown, today: string): HashIntent {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const report = (INTENT_REPORTS as readonly string[]).includes(String(o.report)) ? (o.report as IntentReport) : "unclear";
  const group = DOC_GROUP_IDS.includes(o.group as DocGroup) ? (o.group as DocGroup) : null;
  const tab = (INTENT_TABS as readonly string[]).includes(String(o.tab)) ? (o.tab as IntentTab) : null;
  let from = typeof o.from === "string" && DATE.test(o.from) ? o.from : null;
  let to = typeof o.to === "string" && DATE.test(o.to) ? o.to : null;
  if (from && to && from > to) [from, to] = [to, from];
  // תקופה שעוד לא התחילה, או לפני שיש נתונים: הודעה, ולא טווח הפוך שנראה כמו דוח
  const dated = report === "docs" || report === "agent";
  const future = dated && from !== null && from > today;
  const tooOld = dated && to !== null && to < HISTORY_FROM;
  if (from && from < HISTORY_FROM) from = HISTORY_FROM;
  if (to && to > today) to = today;
  if (future || tooOld) {
    return { report: "unclear", group: null, from: null, to: null, customer: null, item: null, query: null, tab: null, explanation: future ? "התקופה הזאת עוד לא התחילה" : "אין נתונים לפני 2020" };
  }
  return {
    report,
    group,
    from,
    to,
    customer: txt(o.customer, 80),
    item: txt(o.item, 40),
    query: txt(o.query, 60),
    tab,
    explanation: txt(o.explanation, 200) ?? "",
  };
}

/** מפתח חשבון בחשבשבת (10611) — אחרת שם שצריך לחפש */
export function looksLikeAccountKey(s: string): boolean {
  return /^\d{3,10}$/.test(s.trim());
}

/** הבקשה צריכה לקוח מסוים (דוח של לקוח, דוח תאריכים של לקוח, או יתרה לאספקה של פריט אצל לקוח) */
export function wantsCustomer(i: HashIntent): boolean {
  return Boolean(i.customer) && (i.report === "customer" || i.report === "docs" || i.report === "balance" || i.report === "supply");
}

/** התחלת החודש של היום */
export function monthStart(today: string): string {
  return `${today.slice(0, 7)}-01`;
}

export type IntentTarget = { search: Record<string, string>; explanation: string };

/**
 * לאן לפתוח: הכתובת בדף (?v=…) — או הודעה למה לא. key — מפתח הלקוח אחרי החיפוש בחשבשבת (null — לא נדרש / לא נמצא)
 */
export function intentTarget(i: HashIntent, today: string, key: string | null): IntentTarget | { message: string } {
  const say = i.explanation;
  switch (i.report) {
    case "docs": {
      const group = i.group ?? "notes";
      const from = i.from ?? monthStart(today);
      const to = i.to ?? today;
      if (i.customer && !key) return { message: `לא מצאתי את הלקוח "${i.customer}"` };
      return { search: { v: "reports", group, from, to, ...(key ? { key } : {}), ...(i.openOnly ? { open: "1" } : {}) }, explanation: say };
    }
    case "customer":
      if (!key) return { message: i.customer ? `לא מצאתי את הלקוח "${i.customer}"` : "לא הבנתי איזה לקוח" };
      return { search: { v: "customer", key, tab: i.tab ?? "orders" }, explanation: say };
    case "item":
      if (!i.item) return { message: "לא הבנתי איזה פריט" };
      return { search: { v: "item", item: i.item }, explanation: say };
    case "balance":
      if (!i.item) return { message: "כדי לחשב יתרה לאספקה צריך מק״ט" };
      if (i.customer && !key) return { message: `לא מצאתי את הלקוח "${i.customer}"` };
      return { search: { v: "balance", item: i.item, ...(key ? { key } : {}) }, explanation: say };
    // הוזמן מול סופק של לקוח (בעלים 5.11; בבקשה חופשית מ־7.11): בלי לקוח אין דוח
    case "supply":
      if (!key) return { message: i.customer ? `לא מצאתי את הלקוח "${i.customer}"` : "הוזמן מול סופק הוא דוח של לקוח. כתבו גם את שם הלקוח" };
      return { search: { v: "supply", key }, explanation: say };
    case "debts":
      return { search: { v: "debts" }, explanation: say };
    case "customers":
      return { search: { v: "customers" }, explanation: say };
    case "agent":
      return { search: { v: "agentSales", ...(i.customer ? { name: i.customer } : {}), group: i.group ?? "invoices", from: i.from ?? `${today.slice(0, 4)}-01-01`, to: i.to ?? today }, explanation: say };
    case "search": {
      const q = i.query ?? i.customer ?? i.item;
      if (!q || q.length < 2) return { message: "לא הבנתי מה לחפש" };
      return { search: { v: "search", q, all: "1" }, explanation: say };
    }
    default:
      return { message: say || "לא הבנתי את הבקשה. אפשר לבקש לקוח, הזמנות, תעודות משלוח, חשבוניות, פריט או חוב" };
  }
}

/**
 * מהלקוחות שחזרו מחשבשבת: אחד מתאים — המפתח; כמה — לבחירה; אף אחד — null.
 * שם מדויק בכמה חשבונות — הפעיל (בעלים 1.11: "תציג לקוח פעיל - שים לב שרק אחד מהם מזמין לאחרונה"): הסוכן ממיין לפי ההזמנה האחרונה, אז הראשון.
 */
export function pickCustomer(name: string, listed: { key: string; name: string; city: string }[]): { key: string } | { choices: { key: string; name: string; city: string }[] } | null {
  // אותו לקוח פעמיים (מהרשימה ומהטבלה) הוא בחירה אחת
  const accounts = [...new Map(listed.map((a) => [a.key, a])).values()];
  if (!accounts.length) return null;
  const norm = (s: string) => s.replace(/בע["״]?מ|[\s"'״׳.,\-()]/g, "");
  const want = norm(name);
  const exact = accounts.filter((a) => norm(a.name) === want);
  if (exact.length) return { key: exact[0]!.key };
  if (accounts.length === 1) return { key: accounts[0]!.key };
  return { choices: accounts.slice(0, 8) };
}
