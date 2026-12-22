/**
 * מודול הרכש, חלק 3: הזמנת רכש → IMOVEIN.DOC + IMOVEIN.PRM (קוד 34) לחלון "יבוא תנועות מלאי" של חשבשבת. כללים טהורים.
 *
 * המבנה הוכח בחברה האמיתית (OT2016) ב־15.11 (הזמנה 26900021 נקלטה עם המספר שלנו) וב־16.11 (קבלות 26900023/24 על אותו מבנה):
 * רשומה אחת לכל שורה, רוחב קבוע, ושורות ה־PRM הן "מ עד" לכל שורה במפרט (87 שורות; שורה לא בשימוש "0  0"; שורה 1 = אורך הרשומה).
 * המפרט: https://downloads.h-erp.co.il/files/mimshak/stockfromtext.pdf (עותק ב־netiv-test). מטבע: הכותרת תמיד ש"ח, מטבע השורה
 * בשורה 25 והשער בשורה 27 (כותרת במטבע חוץ נדחית: "מטבע המסמך חייב להיות זהה למטבע המוביל", 4.11).
 */

import { fileText, flag01 } from "@/lib/mes/hashavshevet";

export const SHEKEL = 'ש"ח';
/** קודי בנק ישראל למטבעות של חשבשבת */
export const BOI_CODE: Record<string, string> = { דולר: "USD", אירו: "EUR", ליש: "GBP" };

export type PoFileLine = {
  itemKey: string;
  itemName: string;
  qty: number;
  price: number;
  currency: string;
  unit: string;
  due: string | null;
  /** קבלה (קוד 23): השורה בהזמנה — StockMoves.ID (שורה 61) ומספר השורה (שורה 55). הוכח 15-16.11: הקבלה מורידה את היתרה בהזמנה */
  baseLineId?: number;
  baseLineNo?: number;
};
export type PoFileOrder = {
  /** 34 הזמנת רכש (ברירת מחדל) · 23 ת.מ. רכש · 7 חשבונית רכש (חלק 6, עוד לא נוסה בחשבשבת) */
  code?: 34 | 23 | 7;
  /** חשבונית רכש: מספר ההקצאה (שורה 87, מ־2023) */
  allocation?: string;
  supplierKey: string;
  number: number;
  /** YYYY-MM-DD — תאריך ההזמנה (ננעל באישור) */
  docDate: string;
  /** "פרטים" במסמך */
  details: string;
  /** תאריך אספקה לשורה שאין לה תאריך משלה */
  due: string | null;
  lines: PoFileLine[];
  /** שער לכל מטבע חוץ (בנק ישראל, ליום ההזמנה) */
  rates: Record<string, number>;
  /**
   * בלי שדה השער (שורה 27) — כל השורות בשקלים, כמו בתעודת משלוח מקומית. הקליטה האוטומטית (Masofon2) דחתה הזמנה עם שורה 27
   * "Stock100 מטבע המסמך חייב להיות זהה למטבע המוביל" גם בשקלים (22.11, 13:38); חלון הקליטה ביד מקבל אותה (15.11)
   */
  noRate?: boolean;
};

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const hDate = (ymd: string) => {
  const m = DATE.exec(ymd);
  if (!m) throw new Error(`תאריך לא תקין: ${ymd}`);
  return `${m[3]}/${m[2]}/${m[1]}`;
};
const flat = (s: string) => s.replace(/[\r\n\t]/g, " ").replace(/\s+/g, " ").trim();
// כמו fit של הליבה: חותכים ומרפדים אחרי שהטקסט הופך למה שיבוא בקובץ (תו אחד = בית אחד), אחרת ניקוד באמצע שם פריט מזיז כל שדה שאחריו
const fit = (v: string, n: number) => {
  const s = fileText(flat(v));
  return ([...s].length > n ? [...s].slice(0, n).join("") : s).padEnd(n, " ");
};
const num = (v: number, n: number) => {
  const s = String(Math.trunc(v));
  if (s.length > n) throw new Error(`מספר ארוך מדי: ${s}`);
  return s.padStart(n, " ");
};
/** מספר עשרוני ברוחב קבוע (שלם.שבר): 6.3 → "     2.000" */
const dec = (v: number, int: number, frac: number) => {
  const s = (Number.isFinite(v) ? v : 0).toFixed(frac);
  if (s.length > int + 1 + frac) throw new Error(`ערך גדול מדי לשדה: ${s}`);
  return s.padStart(int + 1 + frac, " ");
};

const lineDue = (o: PoFileOrder, l: PoFileLine) => l.due ?? o.due;

/** מה עוצר את הקובץ (מעבר לבדיקות האישור): מספר ותאריך, תאריך אספקה לכל שורה, שער לכל מטבע חוץ */
export function checkPoFile(o: Omit<PoFileOrder, "rates"> & { rates?: Record<string, number> }): string[] {
  const stop: string[] = [];
  if (!o.number) stop.push("להזמנה אין מספר — אשרו אותה קודם");
  if (!DATE.test(o.docDate)) stop.push("להזמנה אין תאריך");
  if (!o.lines.length) stop.push("אין שורות");
  o.lines.forEach((l, i) => {
    const due = lineDue(o as PoFileOrder, l);
    if (!due) stop.push(`שורה ${i + 1}: חסר תאריך אספקה (בשורה או בכותרת)`);
    else if (!DATE.test(due)) stop.push(`שורה ${i + 1}: תאריך אספקה לא תקין`);
    if (l.currency !== SHEKEL && !(o.rates?.[l.currency] && o.rates[l.currency]! > 0)) stop.push(`שורה ${i + 1}: אין שער ל${l.currency} מבנק ישראל`);
    if (l.currency !== SHEKEL && !BOI_CODE[l.currency]) stop.push(`שורה ${i + 1}: מטבע לא נתמך בקובץ (${l.currency})`);
  });
  return stop;
}

type Field = [row: number, len: number, text: string];

/**
 * רוחב שדה סוג המסמך (שורה 4 ב־PRM). המפרט הרשמי של חשבשבת (stockfromtext.pdf) אומר 3 תווים; עד 22.11.2026 כתבנו 2, וזה המבנה שנקלט
 * ביד ב־15-16.11 (הזמנה 26900021, קבלות 26900023/24). בהזמנת רכש (קוד 34) — 3, לפי המפרט (בעלים 22.11). בקבלה (23) ובחשבונית (7) —
 * 2 כמו שהוכח. חזרה למה שהוכח בהזמנה: לשנות את הקבוע כאן ל־2.
 */
export const PO_TYPE_WIDTH = 3;
const typeWidth = (o: PoFileOrder) => ((o.code ?? 34) === 34 ? PO_TYPE_WIDTH : 2);

function fields(o: PoFileOrder, l: PoFileLine, lineNo: number): Field[] {
  const rate = l.currency === SHEKEL ? 1 : o.rates[l.currency]!;
  return [
    [2, 15, fit(o.supplierKey, 15)],
    [3, 9, num(o.number, 9)],
    [4, typeWidth(o), num(o.code ?? 34, typeWidth(o))],
    [9, 10, hDate(o.docDate)],
    [10, 10, hDate(o.docDate)],
    [12, 9, num(1, 9)],
    [13, 250, fit(o.details, 250)],
    [18, 5, dec(18, 2, 2)],
    [19, 2, num(1, 2)],
    [20, 4, fit(SHEKEL, 4)],
    [22, 20, fit(l.itemKey, 20)],
    [23, 10, dec(l.qty, 6, 3)],
    [24, 10, dec(l.price, 6, 3)],
    [25, 4, fit(l.currency, 4)],
    ...(o.noRate ? [] : ([[27, 10, dec(rate, 5, 4)]] as Field[])),
    [28, 100, fit(l.itemName, 100)],
    [29, 5, fit(l.unit || "יח", 5)],
    [34, 1, flag01(false)],
    [54, 9, num(lineNo, 9)],
    [55, 9, num(l.baseLineNo ?? 0, 9)],
    [61, 9, num(l.baseLineId ?? 0, 9)],
    [83, 10, hDate(lineDue(o, l)!)],
    // רק בחשבונית (קוד 7): מספר הקצאה. ההזמנה והקבלה נשארות במבנה שהוכח (513 תווים)
    ...(o.code === 7 ? ([[87, 20, fit(o.allocation ?? "", 20)]] as Field[]) : []),
  ];
}

/** הקבצים כטקסט (CRLF). הקידוד ל־cp1255 בצד השרת (encode1255) */
export function buildPoFile(o: PoFileOrder): { doc: string; prm: string; length: number } {
  const stop = checkPoFile(o);
  if (stop.length) throw new Error(stop.join(" · "));
  const recs = o.lines.map((l, i) => fields(o, l, i + 1));
  const prm = Array.from({ length: 87 }, () => "0  0");
  let pos = 1;
  for (const [row, len] of recs[0]!) {
    prm[row - 1] = `${pos} ${pos + len - 1}`;
    pos += len;
  }
  const length = pos - 1;
  prm[0] = String(length);
  const doc = recs.map((r) => {
    const text = r.map((f) => f[2]).join("");
    if ([...text].length !== length) throw new Error("אורך רשומה שגוי");
    return text;
  });
  return { doc: `${doc.join("\r\n")}\r\n`, prm: `${prm.join("\r\n")}\r\n`, length };
}
