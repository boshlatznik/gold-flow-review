/**
 * כללי סינון לדואר שאינו הזמנה, כנתונים (תוכנית קליטת ההזמנות T3, 22.11.2026): כללים שמנהל מוסיף, עורך ומכבה, לצד הכללים
 * הקבועים שבקוד (pre-rules.ts). מהם באו: 51 מיילים שנדחו ידנית כ"לא הזמנה" — קובצי גרפיקה, הזמנות רכש שלנו ומסמכי ספקים,
 * תעודות משלוח וחשבוניות, דוחות וסטטוס, הצעות מחיר ודואר פנימי.
 *
 * כלל = קטגוריה + איפה מחפשים (נושא / שם קובץ / שולח / גוף) + תבנית. אין ביטוי רגולרי חופשי: "מכיל", "מתחיל ב", או glob
 * (* כל רצף, ? תו אחד, # ספרה) — תבנית של מנהל לא יכולה לתקוע את הקליטה. אורך התבנית והטקסט שנבדק מוגבלים.
 *
 * מתי כלל לא חל (כמו הכללים הרכים שבקוד): כשמצורף קובץ שנראה כמו הזמנת רכש של לקוח, או כשהנושא הוא הזמנה מה־ERP של לקוח.
 * כלל על שם קובץ תופס רק כשכל המסמכים המצורפים מתאימים לכלל של אותה קטגוריה — קובץ הזמנה ליד קובץ גרפיקה לא נסגר.
 * טעות לכיוון "לא הזמנה" גרועה מפריט מיותר בתור.
 *
 * טהור: לא ניגש למסד. הטעינה, הספירה והסימון: mail-rules.server.ts.
 */
import type { MailCategory } from "@/lib/mes/mail/catalog/categories";

export const RULE_CATEGORIES = ["our_purchase_order", "supplier_document", "delivery_invoice", "report_status", "graphics_prepress", "quote", "internal"] as const;
export type RuleCategory = (typeof RULE_CATEGORIES)[number];
export const RULE_SIGNALS = ["subject", "file", "sender", "body"] as const;
export type RuleSignal = (typeof RULE_SIGNALS)[number];
export const RULE_MATCHES = ["contains", "starts", "glob"] as const;
export type RuleMatch = (typeof RULE_MATCHES)[number];

export const isRuleCategory = (v: unknown): v is RuleCategory => typeof v === "string" && (RULE_CATEGORIES as readonly string[]).includes(v);
export const isRuleSignal = (v: unknown): v is RuleSignal => typeof v === "string" && (RULE_SIGNALS as readonly string[]).includes(v);
export const isRuleMatch = (v: unknown): v is RuleMatch => typeof v === "string" && (RULE_MATCHES as readonly string[]).includes(v);

/** הקטגוריה בקטלוג הדואר, וסוג המסמך כמו בשער */
export const RULE_CATEGORY: Record<RuleCategory, { he: string; catalog: MailCategory; docType: "our_purchase_order" | "supplier_document" | "other_topic" | "not_order" }> = {
  our_purchase_order: { he: "הזמנת רכש שלנו לספק", catalog: "supplier_po", docType: "our_purchase_order" },
  supplier_document: { he: "מסמך של ספק", catalog: "supplier_confirmation", docType: "supplier_document" },
  delivery_invoice: { he: "תעודת משלוח / חשבונית", catalog: "delivery_note", docType: "not_order" },
  report_status: { he: "דוח / סטטוס", catalog: "open_orders_report", docType: "other_topic" },
  graphics_prepress: { he: "גרפיקה / קדם דפוס", catalog: "graphics", docType: "other_topic" },
  quote: { he: "הצעת מחיר", catalog: "quote", docType: "other_topic" },
  internal: { he: "דואר פנימי", catalog: "other", docType: "other_topic" },
};

export const PATTERN_MAX = 120;
export const WILDCARD_MAX = 6;
/** כמה תווים מהטקסט נבדקים (נושא, שם קובץ, שולח — קצרים; מהגוף רק ההתחלה) */
const TEXT_MAX = 2000;

export type MailRule = { id: string; no: number; category: RuleCategory; signal: RuleSignal; match: RuleMatch; pattern: string; enabled: boolean };
export type RuleMail = { subject: string; body?: string; from?: string; fileNames?: string[] };

const BIDI = /[‎‏‪-‮⁦-⁩]/g;
const clean = (v: string | null | undefined) => String(v ?? "").replace(BIDI, "").replace(/\s+/g, " ").trim().toLowerCase();

/** מה לא בסדר בתבנית. "" — תקינה */
export function patternProblem(match: RuleMatch, pattern: string): string {
  const p = String(pattern ?? "").trim();
  if (p.length < 3) return "התבנית קצרה מדי (3 תווים לפחות)";
  if (p.length > PATTERN_MAX) return `התבנית ארוכה מדי (עד ${PATTERN_MAX} תווים)`;
  if (match !== "glob") return "";
  if ((p.match(/\*/g) ?? []).length > WILDCARD_MAX) return `יותר מדי כוכביות (עד ${WILDCARD_MAX})`;
  // תבנית שתופסת הכל: צריך לפחות 3 תווים שאינם תו כללי
  if (p.replace(/[*?#]/g, "").trim().length < 3) return "התבנית רחבה מדי: צריך לפחות 3 תווים קבועים";
  return "";
}

/**
 * glob בלי ביטוי רגולרי: * כל רצף, ? תו אחד, # ספרה. ההתאמה על כל הטקסט (לא חלק ממנו) — כוכבית בהתחלה ובסוף ל"מכיל".
 * לולאה עם נקודת חזרה אחת (האלגוריתם הרגיל של wildcard): לכל היותר אורך הטקסט כפול אורך התבנית, בלי התפוצצות.
 */
export function globMatch(pattern: string, text: string): boolean {
  const p = [...clean(pattern)];
  const t = [...text];
  let pi = 0;
  let ti = 0;
  let star = -1;
  let mark = 0;
  const one = (pc: string, tc: string) => pc === "?" || (pc === "#" ? /\d/.test(tc) : pc === tc);
  while (ti < t.length) {
    if (pi < p.length && p[pi] !== "*" && one(p[pi]!, t[ti]!)) {
      pi += 1;
      ti += 1;
    } else if (pi < p.length && p[pi] === "*") {
      star = pi;
      mark = ti;
      pi += 1;
    } else if (star >= 0) {
      pi = star + 1;
      mark += 1;
      ti = mark;
    } else return false;
  }
  while (pi < p.length && p[pi] === "*") pi += 1;
  return pi === p.length;
}

function textMatches(rule: Pick<MailRule, "match" | "pattern">, raw: string): boolean {
  const text = clean(raw).slice(0, TEXT_MAX);
  const pattern = clean(rule.pattern);
  if (!text || !pattern) return false;
  if (rule.match === "contains") return text.includes(pattern);
  if (rule.match === "starts") return text.startsWith(pattern);
  return globMatch(pattern, text);
}

const REPLY_PREFIX = /^\s*((fwd?|fw|re|הועבר|השב|תשובה)\s*:\s*)+/i;
const DOC_FILE = /\.(pdf|xlsx?|docx?|ai|eps|psd|tiff?|jpe?g|png)$/i;

/** הכלל תופס את המייל? כלל על שם קובץ: רק כשכל המסמכים המצורפים מתאימים לכלל כלשהו של אותה קטגוריה (others) */
export function ruleMatches(rule: MailRule, mail: RuleMail, others: MailRule[] = []): boolean {
  if (!rule.enabled || patternProblem(rule.match, rule.pattern)) return false;
  if (rule.signal === "subject") return textMatches(rule, String(mail.subject ?? "").replace(REPLY_PREFIX, ""));
  if (rule.signal === "sender") return textMatches(rule, mail.from ?? "");
  if (rule.signal === "body") return textMatches(rule, mail.body ?? "");
  const docs = (mail.fileNames ?? []).map((n) => n.trim()).filter((n) => DOC_FILE.test(n));
  if (!docs.length || !docs.some((n) => textMatches(rule, n))) return false;
  const family = [rule, ...others.filter((o) => o.enabled && o.signal === "file" && o.category === rule.category && !patternProblem(o.match, o.pattern))];
  return docs.every((n) => family.some((r) => textMatches(r, n)));
}

/** הכלל הראשון שתופס, לפי המספר שלו */
export function firstRule(rules: MailRule[], mail: RuleMail): MailRule | null {
  for (const rule of [...rules].sort((a, b) => a.no - b.no)) if (ruleMatches(rule, mail, rules)) return rule;
  return null;
}

/** הסיבה שנכתבת על המייל. המספר שבה הוא הקשר בין המייל לכלל ("זו הזמנה, פספסת" מסמן את הכלל) */
export function ruleReason(rule: Pick<MailRule, "no" | "category" | "pattern">): string {
  return `כלל סינון #${rule.no} (${RULE_CATEGORY[rule.category].he}): "${rule.pattern}" — לא הזמנה`;
}
export function ruleNoInReason(reason: string | null | undefined): number {
  const m = /כלל סינון #(\d+)/.exec(String(reason ?? ""));
  return m ? Number(m[1]) : 0;
}

export type SeedRule = { key: string; category: RuleCategory; signal: RuleSignal; match: RuleMatch; pattern: string; note: string };

/**
 * מה שהכללים הקבועים שבקוד לא תופסים, מתוך 51 הדחיות (22.11.2026). נכנסים פעם אחת לכל מפעל, ואפשר לערוך ולכבות אותם.
 * מה שכבר בקוד לא חוזר כאן: "מאות הזהב", PKL / Invoice / חשבונית, הזמנות פתוחות / OPEN ORDERS, מוכן למשלוח, אישור גרפיקה,
 * מאושרת להדפסה, קובצי קדם דפוס, הצעת מחיר, אישור הזמנה של ספק, מייל יוצא של איש צוות.
 */
export const SEED_RULES: SeedRule[] = [
  { key: "hashdoc-5", category: "our_purchase_order", signal: "file", match: "glob", pattern: "HashDoc_5_*", note: "הזמנת רכש שיצאה מחשבשבת שלנו (HashDoc_5)" },
  // לקוח א: 123456-0012_xxx UV / 123456-0012#xxx Foil. ה־? במקום ה־_ / #: הביטוי המקורי ^\d{6}-\d{4}[_#].*(UV|Foil); # בתבנית הוא ספרה
  { key: "custa-art-uv", category: "graphics_prepress", signal: "file", match: "glob", pattern: "######-####?*UV*", note: "קובץ גרפיקה של לקוח א (UV)" },
  { key: "custa-art-foil", category: "graphics_prepress", signal: "file", match: "glob", pattern: "######-####?*Foil*", note: "קובץ גרפיקה של לקוח א (Foil)" },
  { key: "fiwa", category: "graphics_prepress", signal: "file", match: "glob", pattern: "FIWA*", note: "קובץ קדם דפוס (FIWA)" },
  { key: "fitz", category: "graphics_prepress", signal: "file", match: "glob", pattern: "FITZ*", note: "קובץ קדם דפוס (FITZ)" },
  { key: "fica", category: "graphics_prepress", signal: "file", match: "glob", pattern: "FICA*", note: "קובץ קדם דפוס (FICA)" },
  { key: "sketch-subject", category: "graphics_prepress", signal: "subject", match: "contains", pattern: "סקיצה", note: "סקיצה בנושא" },
  { key: "next-shipment", category: "report_status", signal: "subject", match: "contains", pattern: "priority for next shipment", note: "עדיפויות למשלוח הבא" },
  { key: "delivery-note-subject", category: "delivery_invoice", signal: "subject", match: "starts", pattern: "תעודת משלוח", note: "תעודת משלוח בנושא" },
];
