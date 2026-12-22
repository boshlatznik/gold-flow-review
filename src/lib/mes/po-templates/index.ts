/**
 * רישום התבניות ובחירתן (P2). הסדר ברשימה הוא סדר הבדיקה; תבנית עם ח.פ. נבחרת לפי הח.פ. שבמסמך, ואחרת לפי match.
 *
 * • readByTemplate — קריאה קבועה מהטקסט. מתקבלת רק כשהיא עומדת בבדיקות (checks.ts); אחרת null, והקריאה הרגילה ממשיכה.
 * • normalizeByTemplate — הכללים של הלקוח על הזמנה שכבר נקראה (גם כשקרא ה־AI): נבחרת לפי הח.פ. של הלקוח שזוהה.
 * • withReadBy — מי קרא ומה אמרו הבדיקות, על ההזמנה עצמה (לתור האישורים וליומן המקור של כל שדה).
 *
 * תבנית חדשה: קובץ משלה בתיקייה הזו, שורת import אחת מתחת להערה שלה, ושורה אחת במקום שלה ב־TEMPLATES.
 * ההערות המפרידות נשארות: כל משפחה נוגעת רק בשורות שלה, וכך ענפים של משפחות שונות מתמזגים בלי התנגשות.
 */
import type { PulledOrder } from "@/lib/mes/po-read";
import { withTotalsCheck } from "@/lib/mes/rules/po-totals";
import { normTaxId } from "@/lib/mes/rules/tax-id";
import { confidenceOf, readChecks, templateReadOk } from "./checks";
import type { PoDoc, PoTemplate, ReadBy } from "./types";

// ── לקוח ג (custc) ──
import { custcTemplate } from "./custc";

// ── לקוח א (custa) ──
import { custaTemplate } from "./custa";

// ── custr ──

// ── לקוח ב (custb) ──
import { custbTemplate } from "./custb";

// ── MES Medical ──
import { mesTemplate } from "./mes";

// ── לקוח ה (custe) ──
import { custeTemplate } from "./custe";

// ── לקוח יג (brody) ──
import { brodyTemplate } from "./brody";

// ── לקוח ד / NextERP (michlei-zahav) ──

// ── לקוח י / CUSTJ (custj) ──

// ── טבלה כללית: לקוח לז, פרומדיקו, לקוח ו (generic-table) ──

const SLOTS: (PoTemplate | null)[] = [
  // ── לקוח ג (custc) ──
  custcTemplate,
  // ── לקוח א (custa) ──
  custaTemplate,
  // ── custr ──
  null,
  // ── לקוח ב (custb) ──
  custbTemplate,
  // ── MES Medical ──
  mesTemplate,
  // ── לקוח ה (custe) ──
  custeTemplate,
  // ── לקוח יג (brody) ──
  brodyTemplate,
  // ── לקוח ד / NextERP (michlei-zahav) ──
  null,
  // ── לקוח י / CUSTJ (custj) ──
  null,
  // ── טבלה כללית: לקוח לז, פרומדיקו, לקוח ו (generic-table) ──
  null,
];

let extra: PoTemplate[] = [];
/** לבדיקות: תבניות נוספות לפני הרשומות. null — בלי */
export function setTestTemplates(list: PoTemplate[] | null) {
  extra = list ?? [];
}

export function templates(): PoTemplate[] {
  return [...extra, ...SLOTS.filter((t): t is PoTemplate => t !== null)];
}

/** התבנית של המסמך: ח.פ. שלה במסמך (והטקסט לא סותר), אחרת match בלבד לתבנית בלי ח.פ. */
export function templateFor(doc: PoDoc): PoTemplate | null {
  const ids = new Set(doc.taxIds.map(normTaxId).filter(Boolean));
  for (const t of templates()) {
    const byTax = t.taxIds.some((id) => ids.has(normTaxId(id)));
    if (byTax && (!t.match || !doc.text || t.match(doc))) return t;
    if (!byTax && !t.taxIds.length && t.match?.(doc)) return t;
  }
  return null;
}

export function withReadBy(order: PulledOrder, source: ReadBy["source"], template = ""): PulledOrder {
  const checks = readChecks(order);
  return { ...order, readBy: { source, template: template || order.readBy?.template || "", checks, confidence: confidenceOf(checks), ...keyOf(order) } };
}

/** מפתח הפורמט שכבר נרשם על הקריאה נשאר עליה */
const keyOf = (order: PulledOrder): { formatKey?: string } => (order.readBy?.formatKey ? { formatKey: order.readBy.formatKey } : {});

/** רושם על הקריאה את מפתח הפורמט שלה (order_formats). "" או קריאה בלי readBy — לא נוגע. לא משנה שום שדה של ההזמנה */
export function withFormatKey(order: PulledOrder, formatKey: string): PulledOrder {
  if (!formatKey || !order.readBy) return order;
  return { ...order, readBy: { ...order.readBy, formatKey: formatKey.slice(0, 120) } };
}

/** קריאה קבועה של תבנית מהטקסט. null — אין תבנית, אין לה parse, או שהתוצאה לא עומדת בבדיקות */
export function readByTemplate(doc: PoDoc): PulledOrder | null {
  if (!doc.text.trim()) return null;
  const t = templateFor(doc);
  if (!t?.parse) return null;
  let read: PulledOrder | null = null;
  try {
    read = t.parse(doc);
  } catch {
    read = null;
  }
  if (!read) return null;
  const checked = withTotalsCheck(t.normalize ? t.normalize(read, doc) : read, doc.text);
  if (!templateReadOk(readChecks(checked))) return null;
  return withReadBy(checked, "template", t.id);
}

/** הכללים של הלקוח על הזמנה שנקראה בדרך אחרת. הזמנה שתבנית קראה כבר עברה אותם */
export function normalizeByTemplate(order: PulledOrder, text = ""): PulledOrder {
  if (order.readBy?.source === "template") return order;
  const doc: PoDoc = { text, taxIds: [order.taxId].filter(Boolean), fileName: "" };
  const t = templateFor(doc);
  if (!t?.normalize) return order;
  const done = t.normalize(order, doc);
  return { ...done, readBy: { source: done.readBy?.source ?? "text", template: t.id, checks: done.readBy?.checks ?? [], confidence: done.readBy?.confidence ?? 0, ...keyOf(done) } };
}
