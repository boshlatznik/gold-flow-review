/**
 * תווית מיכל לפי בקשת הלקוח (בעלים 6.11): "לקוחות שמבקשים שלא יופיע שם הלקוח בתווית המיכל, והם מבקשים איזשהו תיאור
 * שהוא מיוחד עבורם, לפעמים אפילו עם ברקוד שהוא מיוחד עבורם". תבנית ללקוח + מק״ט + פרטים (בעלים 16.11, rules/special-key.ts).
 * ברקוד: מספר שהמערכת מציירת (EAN-13 כשזה 12–13 ספרות, אחרת Code 128), או תמונה של ברקוד שהודבקה.
 */

export type CustomLabel = {
  /** בלי שם הלקוח בראש התווית */
  hideCustomer: boolean;
  /** הכותרת הגדולה */
  title: string;
  /** עד 3 שורות נוספות */
  lines: string[];
  /**
   * איזה ברקוד (בעלים 6.11: "ברקוד ברירת המחדל הוא הברקוד הרגיל של תווית המיכל"): regular — הקוד של תווית המיכל הרגילה,
   * number — מספר של הלקוח שהמערכת מציירת, image — תמונה של ברקוד שהודבקה
   */
  barcodeSource: "regular" | "number" | "image";
  /** מספר הברקוד של הלקוח (barcodeSource = number) */
  barcode: string;
  barcodeKind: "auto" | "ean13" | "code128";
  /** ברקוד שהודבק כתמונה (data:image/png|jpeg|webp;base64) */
  barcodeImage: string;
  /** מספר הפקע ותאריך ההדפסה בקטן בצד, למעקב שלנו. הכמות ו"מיכל N מתוך M" — תמיד, כמו בתווית הרגילה */
  showOurs: boolean;
  /**
   * סוג הקרטון בתווית (בעלים 6.11: "להוסיף את סוג הקרטון", "סוג הקרטון הוא בחירה מרשימה"): "" — מנתוני האריזה של הפקע,
   * "none" — בלי, אחרת — הסוג שנבחר מרשימת סוגי הקרטון של המפעל
   */
  carton: string;
};

/** סוג הקרטון שיודפס: הבחירה בתבנית, ואם לא נבחר — מנתוני האריזה */
export function labelCarton(custom: Pick<CustomLabel, "carton">, fromPack: string | undefined): string {
  if (custom.carton === "none") return "";
  return custom.carton || fromPack || "";
}

/** סוג הקרטון מנתוני האריזה של ההזמנה (center_traits): של האריזה, ואם אין — של ההדבקה */
export function cartonOf(centerTraits: string | null | undefined): string {
  try {
    const t = JSON.parse(centerTraits || "{}") as Record<string, Record<string, unknown> | undefined>;
    const v = String(t.pack?.carton ?? t.glue?.carton ?? "").trim();
    return v === "לא" ? "" : v.slice(0, 40);
  } catch {
    return "";
  }
}

const MM_PER_PT = 0.3528;
/** גודל התווית פחות השוליים; רוחב העמודה ליד ה־QR הרגיל, וליד העמודה הצרה כשיש ברקוד של הלקוח */
const INNER_MM = 57;
const COLUMN_MM = { regular: 76, other: 86 };
const BASE = { title: 19, qty: 14 };
/** הכמות על כל התוויות באותו גודל, גם אם יש כאן ספרה פחות: מחושבת למספר עד 5 ספרות */
const WIDEST_QTY = "88,888";

/** רוחב תו ביחס לגודל הגופן, ב־Arial מודגש; מעט בעודף, שלא ייחתך */
function charEm(c: string): number {
  if (c === " ") return 0.28;
  if (/[.,:'"]/.test(c)) return 0.33;
  if (/[0-9]/.test(c)) return 0.56;
  if (/[A-Z]/.test(c)) return 0.74;
  return 0.56;
}
const textEm = (text: string) => [...text].reduce((sum, c) => sum + charEm(c), 0);

/** כמה שורות תופס הטקסט ברוחב הזה, בירידת שורה בין מילים; מילה ארוכה מהשורה נשברת */
function wrappedLines(text: string, widthEm: number): number {
  let lines = 1;
  let used = 0;
  for (const word of text.split(" ").filter(Boolean)) {
    const w = textEm(word);
    const needed = used ? used + charEm(" ") + w : w;
    if (needed <= widthEm) {
      used = needed;
      continue;
    }
    if (used) lines++;
    lines += Math.ceil(w / widthEm) - 1;
    used = w % widthEm || widthEm;
  }
  return lines;
}

/**
 * גודל הכותרת והכמות (בעלים 9.11, 192893/1: "להגדיל כותרות פי 3"): עד פי 3 מהגודל הקודם, כל עוד הכל נכנס לתווית.
 * חישוב קבוע מהתבנית, בלי מדידה במסך: התווית הראשונה במנה מצוירת שלמה וממנה נגזרות השאר, אז הגודל חייב להיות זהה בכולן.
 * לא נכנס גם בגודל הקודם: נשאר הגודל הקודם.
 */
export function customLabelSizes(o: { title: string; lines: number; hideCustomer: boolean; regularCode: boolean; customerBarcode: boolean; carton: boolean; en: boolean }): { titlePt: number; qtyPt: number } {
  const width = o.regularCode ? COLUMN_MM.regular : COLUMN_MM.other;
  const qtyEm = textEm(`${o.en ? "Qty" : "כמות"}: ${WIDEST_QTY}`);
  const qtyMax = (width / qtyEm / MM_PER_PT) | 0;
  const fixed = (o.hideCustomer ? 0 : 8.5) + o.lines * 6.2 + (o.customerBarcode ? 18 : 0) + (o.carton ? 6.2 : 0);
  for (let s = 3; s > 1; s -= 0.05) {
    const titlePt = Math.round(BASE.title * s * 10) / 10;
    const qtyPt = Math.min(Math.round(BASE.qty * s * 10) / 10, qtyMax);
    const titleLines = o.title ? wrappedLines(o.title, width / (titlePt * MM_PER_PT)) : 0;
    if (titleLines > 2) continue;
    const used = fixed + (o.title ? titleLines * titlePt * MM_PER_PT * 1.05 + 1 : 0) + qtyPt * MM_PER_PT * 1.25;
    if (used <= INNER_MM) return { titlePt, qtyPt };
  }
  return { titlePt: BASE.title, qtyPt: BASE.qty };
}

export const CUSTOM_LINES = 3;
/** תמונת ברקוד עד כ־150KB: נשמרת עם כל מנת מדבקות */
export const IMAGE_MAX = 200_000;

/** שורה אחת: ירידות שורה וטאבים הופכים לרווח */
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** מה שהגיע מהמסך או מהמסד, נקי ובגבולות. לא תבנית (אין בה שום דבר להדפיס): null */
export function cleanCustomLabel(input: unknown): CustomLabel | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const lines = (Array.isArray(o.lines) ? o.lines : []).map((l) => text(l, 80)).slice(0, CUSTOM_LINES);
  while (lines.length && !lines.at(-1)) lines.pop();
  const image = typeof o.barcodeImage === "string" && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(o.barcodeImage) && o.barcodeImage.length <= IMAGE_MAX ? o.barcodeImage : "";
  const kind = o.barcodeKind === "ean13" || o.barcodeKind === "code128" ? o.barcodeKind : "auto";
  const barcode = text(o.barcode, 48).replace(/[^\x20-\x7e]/g, "");
  // בלי בחירה מפורשת (תבנית ישנה): מה שמולא קובע, וברירת המחדל — הקוד הרגיל
  const asked = o.barcodeSource === "number" || o.barcodeSource === "image" || o.barcodeSource === "regular" ? o.barcodeSource : image ? "image" : barcode ? "number" : "regular";
  // בחירה בלי מה שהיא צריכה: הקוד הרגיל
  const source = (asked === "image" && !image) || (asked === "number" && !barcode) ? "regular" : asked;
  const out: CustomLabel = {
    hideCustomer: o.hideCustomer !== false,
    title: text(o.title, 60),
    lines,
    barcodeSource: source,
    barcode: source === "number" ? barcode : "",
    barcodeKind: kind,
    barcodeImage: source === "image" ? image : "",
    showOurs: o.showOurs !== false,
    // תבנית מלפני הרשימה: showCarton false = בלי
    carton: typeof o.carton === "string" ? text(o.carton, 40) : o.showCarton === false ? "none" : "",
  };
  if (!out.title && !out.lines.length && source === "regular" && !out.hideCustomer) return null;
  return out;
}

/** איזה ברקוד יצויר למספר: 12–13 ספרות = EAN-13 (הספרה ה־13 היא ספרת הביקורת), אחרת Code 128 */
export function barcodeKindOf(label: Pick<CustomLabel, "barcode" | "barcodeKind">): "ean13" | "code128" | "" {
  const v = label.barcode.trim();
  if (!v) return "";
  if (label.barcodeKind === "code128") return "code128";
  if (/^\d{12,13}$/.test(v)) return "ean13";
  return label.barcodeKind === "ean13" ? "" : "code128";
}

/** ספרת הביקורת של EAN-13 ל־12 הספרות הראשונות */
export function ean13Check(first12: string): number {
  const sum = [...first12].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10;
}

/** EAN-13 מלא: 12 ספרות מקבלות ספרת ביקורת; 13 ספרות — רק אם הביקורת נכונה. אחרת "" */
export function ean13Digits(value: string): string {
  const v = value.trim();
  if (/^\d{12}$/.test(v)) return v + ean13Check(v);
  if (/^\d{13}$/.test(v) && ean13Check(v.slice(0, 12)) === Number(v[12])) return v;
  return "";
}

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

/** 95 מודולים של EAN-13 ("1" = קו). ספרות לא תקינות: "" */
export function ean13Bits(value: string): string {
  const d = ean13Digits(value);
  if (!d) return "";
  const parity = PARITY[Number(d[0])]!;
  let bits = "101";
  for (let i = 1; i <= 6; i++) bits += (parity[i - 1] === "L" ? L : G)[Number(d[i])]!;
  bits += "01010";
  for (let i = 7; i <= 12; i++) bits += R[Number(d[i])]!;
  return bits + "101";
}
