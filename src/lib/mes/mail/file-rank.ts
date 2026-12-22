/**
 * איזה PDF במייל הוא ההזמנה ואיזה גרפיקה (T5, 22.11.2026; ביג בג 32799: נקרא קובץ הגרפיקה במקום HashDoc_2_240105.pdf).
 * order-files.ts כבר מוציא לוגו, קובצי גרפיקה לפי סיומת / גודל / שם, וקורא כל PDF שנשאר. כאן נוסף הדירוג של ה־PDF עצמם, לפי אותות
 * בעלי שם, וקודם קובצי ההזמנה:
 *
 *   שם מסמך הזמנה (HashDoc_ / NextERP / PO / הזמנה) ...... +3      שם של קדם דפוס / הגהה ..................... −3
 *   טקסט של הזמנה (כותרת הזמנת רכש, או כמות + מחיר) ...... +3      טקסט של דף גרפיקה (כותרת / סימני הפקה) ...... −3
 *   מספר הזמנה בראש הטקסט ................................ +1      קובץ גדול עם מעט טקסט (בלי שכבת הזמנה) ...... −1
 *
 * ציון ≥ 2 — הזמנה; ≤ −2 — גרפיקה; בין לבין — לא ברור (למשל סריקה בלי שכבת טקסט: נקראת). הכלל:
 *   • יש לפחות קובץ אחד שאינו גרפיקה — קובצי הגרפיקה לא נקראים, ונרשמים בהערה עם הסיבה.
 *   • קודם הקבצים עם הציון הגבוה; שווים — הסדר שבמייל.
 *   • כולם גרפיקה — לא משנים כלום (מייל בלי קובץ הזמנה: הכלל של קדם דפוס וגוף המייל כמו קודם).
 * מספר העמודים אינו אות: הזמנה יכולה להיות עמוד אחד או עשרה, וגם דף גרפיקה. כמות הטקסט משמשת במקומו.
 * טהור: לא קורא קבצים. הטקסט נקרא ב־file-rank.server.ts.
 */
import { orderNumbers } from "@/lib/mes/mail/classify";
import { orderDocText, prepressFileName, prepressText } from "@/lib/mes/mail/prepress-files";

/** שם של מסמך הזמנה / ERP: HashDoc_2_240105.pdf, NextERP_…, PO26000104, "הזמנה מס 5383", purchase order */
const ORDER_NAME = /^(?:hashdoc|nexterp|erp)[\s_.-]|(?:^|[^a-z])p\.?o[\W_]?\d|purchase[\s_-]?order|הזמנ(?:ה|ת)(?![א-ת])/i;
const BIG_FILE = 2_500_000;
const THIN_TEXT = 200;

export type PdfSignal = { name: string; score: number; kind: "order" | "artwork" | "unknown"; why: string[] };

const base = (name: string) => String(name ?? "").trim().replace(/\.[a-z0-9]{2,5}$/i, "");

/** האותות של קובץ אחד. text — הטקסט של ה־PDF (או "" כשאין שכבת טקסט), size — בבתים */
export function pdfSignal(f: { name: string; size: number }, text: string): PdfSignal {
  const why: string[] = [];
  let score = 0;
  const add = (n: number, label: string) => {
    score += n;
    why.push(label);
  };
  const name = base(f.name);
  if (prepressFileName(f.name)) add(-3, "שם של קדם דפוס / הגהה");
  else if (ORDER_NAME.test(name)) add(3, "שם של מסמך הזמנה");
  const t = String(text ?? "");
  const thin = t.replace(/\s+/g, "").length < THIN_TEXT;
  let orderish = false;
  if (t.replace(/\s+/g, "").length >= 8) {
    if (orderDocText(t)) {
      add(3, "טקסט של הזמנה");
      orderish = true;
      if (orderNumbers(t.slice(0, 1500)).length) add(1, "מספר הזמנה בראש הקובץ");
    } else if (prepressText(t)) add(-3, "טקסט של דף גרפיקה (כותרת או סימני הפקה)");
  }
  if (!orderish && f.size > BIG_FILE && thin) add(-1, `קובץ גדול (${(f.size / 1_000_000).toFixed(1)}MB) עם מעט טקסט`);
  return { name: f.name, score, kind: score >= 2 ? "order" : score <= -2 ? "artwork" : "unknown", why };
}

export type PdfRank<T> = {
  /** מה שנקרא, לפי הסדר: הציון הגבוה קודם, שווים — לפי הסדר שבמייל */
  read: T[];
  /** מה שלא נקרא, ולמה */
  skipped: { name: string; reason: string }[];
  signals: PdfSignal[];
};

/** הדירוג והבחירה. texts — לפי אותו סדר של files */
export function rankPdfs<T extends { name: string; size?: number; content?: { length: number } }>(files: T[], texts: string[]): PdfRank<T> {
  const signals = files.map((f, i) => pdfSignal({ name: f.name, size: Number(f.size ?? f.content?.length ?? 0) || 0 }, texts[i] ?? ""));
  const idx = files.map((_, i) => i);
  const keep = signals.some((s) => s.kind !== "artwork") ? idx.filter((i) => signals[i]!.kind !== "artwork") : idx;
  const read = [...keep].sort((a, b) => signals[b]!.score - signals[a]!.score || a - b).map((i) => files[i]!);
  const skipped = idx.filter((i) => !keep.includes(i)).map((i) => ({ name: files[i]!.name, reason: signals[i]!.why.join(", ") || "גרפיקה" }));
  return { read, skipped, signals };
}

/** ההערה לתור: מה נקרא ומה לא. "" כשלא דולג שום קובץ */
export function rankNote(rank: Pick<PdfRank<{ name: string }>, "read" | "skipped">): string {
  if (!rank.skipped.length) return "";
  const read = rank.read.map((f) => f.name).join(", ");
  const skipped = rank.skipped.map((s) => `${s.name} (${s.reason})`).join("; ");
  return `במייל כמה קובצי PDF: נקרא ${read}; לא נקרא (נראה כמו גרפיקה, לא הזמנה): ${skipped}`;
}
