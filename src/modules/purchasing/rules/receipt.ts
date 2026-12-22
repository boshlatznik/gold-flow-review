/**
 * מודול הרכש, חלק 5: קבלת סחורה מספק (המחסנאי, בטלפון) — כללים טהורים.
 * בעלים 12.11: "תמונה שהמחסנאי קולט דרך הטלפון בודק אחד מול השני"; 16.11: "אם הגיע פחות משהוזמן התראה לאדמיניסטרציה ולבעלים
 * - ולמסך העובד שהזמין". חשבשבת עצמה (נבדק 16.11 על 26900021): קבלה על שורה שאין לה יתרה נדחית ("הכמות לסגירה לא יכולה להיות אפס"),
 * גם כש"גלישת כמות בסיס" דלוקה — לכן כמות לשורה בלי יתרה עוצרת כבר כאן.
 */
import { sameSupplier, type NoteRead } from "./doc-read";
import { pairNote, qtyByLine, type NoteLine } from "./note-memory";
import type { PurchaseLine } from "./status";
import { addDaysYmd } from "@/lib/mes/rules/dates";

/** הטווח שלנו לקבלות: YY 3 NNNNN (ההזמנות: YY 2 NNNNN) */
export const RECEIPT_BLOCK = 300_000;

export function receiptNumber(year: number, seq: number): number {
  if (!Number.isInteger(seq) || seq < 1 || seq > 99_999) throw new Error("נגמרו מספרי הקבלות לשנה");
  return (year % 100) * 1_000_000 + RECEIPT_BLOCK + seq;
}

/** 26300001 → "26/K00001" */
export function receiptNumberText(n: number | null | undefined): string {
  if (!n) return "";
  const rest = n % 1_000_000;
  if (n >= 10_000_000 && n < 100_000_000 && rest > RECEIPT_BLOCK && rest < RECEIPT_BLOCK + 100_000)
    return `${String(Math.floor(n / 1_000_000)).padStart(2, "0")}/K${String(rest - RECEIPT_BLOCK).padStart(5, "0")}`;
  return String(n);
}

/** הזמנה פתוחה כמו שהמחסנאי רואה אותה: ספק, מספר, שורות עם יתרה. בלי מחירים */
export type OpenPo = {
  number: number;
  docId: number;
  date: string | null;
  supplierKey: string;
  supplierName: string;
  due: string | null;
  lines: { lineId: number; line: number; itemKey: string; itemName: string; details: string; qty: number; open: number; received: number; due: string | null }[];
};

/** ההזמנות שיש בהן עוד משהו לקבל (מהקריאה האחרונה מחשבשבת), הקרובות לאספקה קודם */
export function openPos(lines: PurchaseLine[]): OpenPo[] {
  const by = new Map<string, OpenPo>();
  for (const l of lines) {
    if (!(l.open > 0)) continue;
    const key = `${l.accountKey}|${l.number}`;
    let po = by.get(key);
    if (!po) {
      po = { number: l.number, docId: l.docId, date: l.date, supplierKey: l.accountKey, supplierName: l.accountName, due: null, lines: [] };
      by.set(key, po);
    }
    po.lines.push({ lineId: l.lineId, line: l.line, itemKey: l.itemKey, itemName: l.itemName, details: l.details, qty: l.qty, open: l.open, received: l.received, due: l.due });
    if (l.due && (!po.due || l.due < po.due)) po.due = l.due;
  }
  return [...by.values()]
    .map((p) => ({ ...p, lines: p.lines.sort((a, b) => a.line - b.line) }))
    .sort((a, b) => (a.due ?? "9").localeCompare(b.due ?? "9") || (b.date ?? "").localeCompare(a.date ?? "") || b.number - a.number);
}

/**
 * בחשבשבת נשארות פתוחות שורות של שנה שלמה שאף אחד לא סגר (נראה באוויר 17.11: מאות הזמנות מ־2025). ברירת המחדל: הזמנות שנפתחו או שהצפי
 * שלהן בחצי השנה האחרונה ואילך (בעלים 17.11: "6 חודשים"); הישנות מאחורי כפתור, והחיפוש עובר על הכל.
 */
export const RECENT_DAYS = 183;
export function recentPo(p: Pick<OpenPo, "date" | "due">, today: string, days = RECENT_DAYS): boolean {
  const cut = addDaysYmd(today, -days);
  return (p.date ?? "") >= cut || (p.due ?? "") >= cut;
}

export type ReceiptLineInput = { lineId: number; qty: number };
export type ReceiptCheck = { stop: string[]; warn: string[]; short: { itemKey: string; missing: number }[] };

const fmt = (n: number) => n.toLocaleString("he-IL", { maximumFractionDigits: 3 });

/**
 * מה שנקרא מתעודת הספק (חלק 6), מותאם לשורות ההזמנה: הכמות בתעודה לכל שורה, שורות בתעודה שלא בהזמנה, והאם זה הספק של ההזמנה.
 * הצעה בלבד — הכמות שנקלטת היא מה שהמחסנאי אישר.
 */
export type ReceiptNote = {
  noteNumber: string;
  date: string;
  supplierName: string;
  supplierOk: boolean | null;
  qty: Record<number, number>;
  extra: string[];
  /** כל שורה בתעודה והשורה בהזמנה שהיא שויכה אליה (זיכרון הספק / מק"ט ושם) — המחסנאי מאשר או מתקן, והזיכרון לומד */
  lines?: NoteLine[];
  /** התעודה כבר נקלטה (ספק + מספר): איפה */
  duplicate?: string;
};

/** תעודה שנקראה → מול ההזמנה. memory: הזיכרון של הספק (שורה בתעודה → המק"ט שלנו), לפני התאמת השם */
export function noteAgainstPo(po: OpenPo, read: NoteRead, memory: Map<string, string> = new Map()): ReceiptNote {
  const lines = pairNote(read.lines, po.lines, memory);
  const qty = qtyByLine(lines);
  const extra = lines.filter((l) => l.lineId === null);
  return {
    noteNumber: read.noteNumber,
    date: read.date,
    supplierName: read.supplierName,
    supplierOk: sameSupplier(read, { name: po.supplierName }),
    qty,
    extra: extra.map((d) => [d.code, d.name].filter(Boolean).join(" ") + (d.qty ? ` × ${fmt(d.qty)}` : "")).slice(0, 10),
    lines: lines.slice(0, 60),
  };
}

/** בדיקה מול ההזמנה: stop — מה שאסור (או שחשבשבת תדחה); warn — חסר או מעבר להזמנה, ומה שהתעודה אומרת אחרת — לאדמיניסטרציה */
export function checkReceipt(po: OpenPo, input: ReceiptLineInput[], photo: boolean, note: ReceiptNote | null = null): ReceiptCheck {
  const stop: string[] = [];
  const warn: string[] = [];
  const short: { itemKey: string; missing: number }[] = [];
  if (!photo) stop.push("חסר צילום של תעודת המשלוח של הספק");
  const taken = input.filter((x) => x.qty > 0);
  if (!taken.length) stop.push("לא הוזנה כמות שהגיעה");
  for (const x of input) {
    const l = po.lines.find((y) => y.lineId === x.lineId);
    if (!l) {
      stop.push("שורה שלא בהזמנה");
      continue;
    }
    if (!Number.isFinite(x.qty) || x.qty < 0) stop.push(`${l.itemKey}: כמות לא תקינה`);
    else if (x.qty > 999_999.999) stop.push(`${l.itemKey}: כמות גדולה מדי`);
    else if (x.qty > 0 && !(l.open > 0)) stop.push(`${l.itemKey}: אין יתרה בהזמנה — חשבשבת תדחה קבלה על שורה שהתקבלה כולה`);
    else if (x.qty > l.open + 1e-9) warn.push(`${l.itemKey}: הגיע ${fmt(x.qty)}, יותר מהיתרה (${fmt(l.open)}) — לאישור אדמיניסטרציה`);
    else if (x.qty < l.open - 1e-9) {
      short.push({ itemKey: l.itemKey, missing: l.open - x.qty });
      warn.push(`${l.itemKey}: הגיע ${fmt(x.qty)} מתוך ${fmt(l.open)} — חסרים ${fmt(l.open - x.qty)}`);
    }
  }
  // שורה שלא הוזנה בכלל — חסר כולה
  for (const l of po.lines) {
    if (input.some((x) => x.lineId === l.lineId)) continue;
    short.push({ itemKey: l.itemKey, missing: l.open });
    warn.push(`${l.itemKey}: לא הגיע (חסרים ${fmt(l.open)})`);
  }
  if (note) {
    if (note.supplierOk === false) warn.push(`הספק בתעודה (${note.supplierName}) אינו הספק של ההזמנה`);
    for (const l of po.lines) {
      const said = note.qty[l.lineId];
      if (said === undefined) continue;
      const got = input.find((x) => x.lineId === l.lineId)?.qty ?? 0;
      if (Math.abs(said - got) > 1e-9) warn.push(`${l.itemKey}: בתעודה ${fmt(said)}, הגיע ${fmt(got)}`);
    }
    for (const x of note.extra) warn.push(`בתעודה שורה שלא בהזמנה: ${x}`);
  }
  return { stop, warn, short };
}
