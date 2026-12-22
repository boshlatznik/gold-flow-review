/**
 * ציון הביטחון של הצעה מהמייל (T4, 22.11.2026): במקום הקבוע 0.8 / 0.3, ציון מחושב מרכיבים בעלי שם. כל רכיב נותן ערך 0..1, כל רכיב
 * שוקל חלק קבוע, והציון הוא הסכום המשוקלל. הרכיבים נשמרים עם ההצעה (payload.confidence) ומוצגים בתור, כדי שאדם יראה למה.
 *
 * המשקלים הם הנחה ראשונה, כאן במקום אחד וקלים לשינוי (סכומם 1). כשיצטברו דוגמאות (לולאת הלמידה) אפשר לכוונן אותם לפי כמה פעמים
 * הציון הגבוה אכן עבר בלי תיקון. הציון לא משנה מה מסווג ומה נפתח: הוא רק מראה, ממיין ומסנן.
 *
 * טהור: לא ניגש למסד. הקלט הוא מה שכבר נקרא (PulledOrder), מצב הכפילות והקובץ.
 */
import type { PulledOrder } from "@/lib/mes/po-read";

export const CONFIDENCE_WEIGHTS = {
  /** תבנית של הלקוח זיהתה את המסמך (po-templates) */
  template: 0.15,
  /** מי קרא: תבנית / מיקום / טקסט — מלא; מודל — חצי */
  source: 0.1,
  /** הלקוח זוהה לפי ח.פ. (מלא), לפי שם (חצי), או בכלל לא */
  customer: 0.15,
  /** נמצא מספר הזמנה */
  order_no: 0.1,
  /** סכום השורות מול הסכום שבמסמך: תואם — מלא; לא נבדק — ניטרלי; פער — 0 */
  totals: 0.15,
  /** כל השורות של המסמך נקלטו (rules/po-complete.ts) */
  lines: 0.15,
  /** השער והקורא מסכימים שזו הזמנת לקוח (אין אזהרה ואין אי־הסכמה) */
  agreement: 0.1,
  /** סוג הקובץ: PDF (שכבת טקסט) מול תמונה (קריאת תמונה) מול בלי קובץ (גוף המייל) */
  layer: 0.05,
  /** מצב הכפילות: אין / חשד חלש / כבר קיימת */
  duplicate: 0.05,
} as const;

export type ConfidenceId = keyof typeof CONFIDENCE_WEIGHTS;
export type ConfidenceComponent = { id: ConfidenceId; value: number; weight: number; note: string };
export type Confidence = { score: number; components: ConfidenceComponent[] };

/** מתחת — "נמוך" ; מעל — "גבוה". הסינון והצבע במסך */
export const LOW_CONFIDENCE = 0.5;
export const HIGH_CONFIDENCE = 0.8;
/** בלי שורות אין הזמנה לאשר: הציון לא עולה מעל זה, יהיה מה שיהיה בשאר */
export const NO_LINES_CAP = 0.3;

export type ConfidenceInput = {
  order: Pick<PulledOrder, "customer" | "taxId" | "orderNo" | "lines" | "readBy" | "totalsCheck" | "linesCheck" | "docTypeWarning" | "disagreement"> | null;
  /** שם הקובץ שנקרא ("" — גוף המייל) */
  file: string;
  /** ההזמנה כבר קיימת (known.kind = already_open / update) */
  known?: { kind: string } | null;
  /** כמה חשדות כפילות חלשים נמצאו (findOrderDuplicates) */
  duplicates?: number;
};

const IMAGE = /\.(jpe?g|png|webp|gif|bmp|tiff?|heic)(\s|$|\+)/i;
const PDF = /\.pdf(\s|$|\+)/i;

const round2 = (n: number) => Math.round(n * 100) / 100;

export function scoreOrder(input: ConfidenceInput): Confidence {
  const o = input.order;
  const parts: Omit<ConfidenceComponent, "weight">[] = [];
  const add = (id: ConfidenceId, value: number, note: string) => parts.push({ id, value, note });

  const by = o?.readBy;
  add("template", by?.source === "template" ? 1 : 0, by?.source === "template" ? `תבנית ${by.template}` : by?.template ? `כללי ${by.template} על קריאה כללית` : "אין תבנית ללקוח הזה");
  add("source", !by ? 0 : by.source === "ai" ? 0.5 : 1, !by ? "לא ידוע מי קרא" : by.source === "ai" ? "נקרא במודל" : by.source === "template" ? "תבנית" : by.source === "layout" ? "לפי מיקום בעמוד" : "מהטקסט, בלי מודל");
  add("customer", o?.taxId?.trim() ? 1 : o?.customer?.trim() ? 0.5 : 0, o?.taxId?.trim() ? `ח.פ. ${o.taxId.trim()}` : o?.customer?.trim() ? "לפי השם בלבד" : "לא זוהה לקוח");
  add("order_no", o?.orderNo?.trim() ? 1 : 0, o?.orderNo?.trim() ? `הזמנה ${o.orderNo.trim()}` : "אין מספר הזמנה");

  const totals = o?.totalsCheck;
  const checked = Boolean(totals && !totals.skipped && totals.docTotal !== null);
  add("totals", !checked ? 0.5 : totals!.ok ? 1 : 0, !checked ? "הסכום לא נבדק" : totals!.ok ? "הסכום תואם למסמך" : `פער ${totals!.gapPct ?? "?"}% מהסכום שבמסמך`);

  const lines = o?.lines?.length ?? 0;
  const lc = o?.linesCheck;
  add(
    "lines",
    !lines ? 0 : lc && lc.ok === false ? 0 : lc && lc.expected !== null ? 1 : 0.7,
    !lines ? "לא נקראו שורות" : lc && lc.ok === false ? `${lc.found} מתוך ${lc.expected} שורות` : lc && lc.expected !== null ? `כל ${lc.expected} השורות נקראו` : `${lines} שורות (המסמך לא אומר כמה יש)`,
  );

  const dis = o?.disagreement;
  add(
    "agreement",
    o?.docTypeWarning || dis?.confirmed ? 0 : dis ? 0.3 : 1,
    o?.docTypeWarning ? "הקורא אמר שזו לא הזמנת לקוח" : dis?.confirmed ? "גם הקריאה החוזרת אמרה שזו לא הזמנת לקוח" : dis ? "השער והקורא חלוקים (נקרא שוב)" : "השער והקורא מסכימים",
  );

  const file = input.file.trim();
  add("layer", !file ? 0.4 : IMAGE.test(file) ? 0.3 : PDF.test(file) ? 1 : 0.6, !file ? "גוף המייל, בלי קובץ" : IMAGE.test(file) ? "תמונה (קריאת תמונה)" : PDF.test(file) ? "PDF" : "סוג קובץ אחר");

  add("duplicate", input.known ? 0.2 : (input.duplicates ?? 0) > 0 ? 0.5 : 1, input.known ? "ההזמנה כבר קיימת" : (input.duplicates ?? 0) > 0 ? "חשד לכפילות" : "אין כפילות");

  const components = parts.map((p) => ({ ...p, weight: CONFIDENCE_WEIGHTS[p.id] }));
  let score = components.reduce((s, c) => s + c.value * c.weight, 0);
  if (!lines) score = Math.min(score, NO_LINES_CAP);
  return { score: round2(Math.max(0, Math.min(1, score))), components };
}

/** "low" / "mid" / "high" לפי הסף — לסינון ולצבע */
export function confidenceBand(score: number): "low" | "mid" | "high" {
  return score < LOW_CONFIDENCE ? "low" : score >= HIGH_CONFIDENCE ? "high" : "mid";
}
