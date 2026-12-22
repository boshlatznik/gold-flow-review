/**
 * לקוח ג (ח.פ. 519000053): התבנית של הלקוח (po-templates).
 *
 * • normalize — ההזמנה בגיליונות ולא ביחידות (החלטת הבעלים D3, rules/custc-sheets.ts). חל על כל הזמנה של לקוח ג, מי שלא קרא אותה.
 * • match — המסמך של ה־ERP של לקוח ג: "הזמנת רכש מספר PO26xxxx" (בטקסט, בכל אחד משני סדרי המילים של שכבת הטקסט).
 * • parse — קריאה קבועה מהטקסט: מספר ההזמנה, ושורות הטבלה. כל שורה נקראת לפי מה שכתוב בה ולא לפי מקום העמודה:
 *     שורת מוצר — מק״ט, כמות שצמודה ל"אלף" / "יח'", מחיר וסך שהחשבון ביניהם נסגר (כמות × מחיר = סך), ותאריך אספקה.
 *     שורת שירות — מק״ט 700xx, כמות שצמודה ל"פע'" / "יח'" (הגיליונות), וגודל הגיליון.
 *   ואז D3. הקריאה מתקבלת רק כשכל שורת טבלה נקראה, ההמרה לגיליונות הצליחה, וסכום השורות שווה לסכום שבמסמך.
 *   כל דבר אחר — null: הקריאה הרגילה ממשיכה, ואחריה ה־AI. קריאה שגויה לא יוצאת מכאן; במקרה הרע התבנית פשוט לא חלה.
 *
 * מה שלא ידוע (18.11.2026): קובצי ה־PDF של לקוח ג לא היו לפני מי שכתב את זה. הכללים והמספרים מהביקורת; פריסת הטקסט של המסמך —
 * לא. אם שכבת הטקסט מדביקה עמודות בלי רווח (כמו אצל לקוח א), parse יחזיר null עד שיותאם לטקסט האמיתי
 * (_test/fixtures/orders, order-samples.test.ts).
 */
import { pullPurchaseOrder, type PulledLine, type PulledOrder } from "@/lib/mes/po-read";
import { CUSTC_TAX_ID, custcSheets } from "@/lib/mes/rules/custc-sheets";
import { withTotalsCheck } from "@/lib/mes/rules/po-totals";
import { specLinesFromText } from "@/lib/mes/rules/po-spec";
import type { PoDoc, PoTemplate } from "./types";

export const CUSTC_NAME = 'לקוח ג בע"מ';

const HEAD = /הזמנת\s+רכש\s+מספר\s*:?\s*(PO\d{6})(?!\d)|(?<![A-Za-z0-9])(PO\d{6})\s*:?\s*מספר\s+רכש\s+הזמנת/;
/** שם הקובץ של ה־ERP: p<מספר ההזמנה>00622.pdf */
const FILE = /^p(\d{6})00622\.pdf$/i;

/** מספר ההזמנה: מהכותרת שבטקסט, ומשם הקובץ. שניהם קיימים ושונים — "" (לא ברור איזה מסמך זה) */
export function custcOrderNo(text: string, fileName = ""): string {
  const m = HEAD.exec(String(text ?? ""));
  const fromText = m ? (m[1] ?? m[2])! : "";
  const f = FILE.exec(String(fileName ?? "").trim());
  const fromFile = f ? `PO${f[1]}` : "";
  if (fromText && fromFile && fromText !== fromFile) return "";
  return fromText || fromFile;
}

const DATE = /(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?![\d/])/;
const SIZE = /(?<![\d.,*xX×])\d{2,3}\s*[*xX×]\s*\d{2,3}(?![\d.,*xX×])/;
const N = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const UNIT = String.raw`אלף|פע['׳]|יח['׳]`;
/** כמות שצמודה ליחידה: "2.500 אלף" / "אלף 2.500" / "2,688 פע'" */
const QTY = new RegExp(String.raw`(?<![\d.,*xX×/])(${N})\s*(${UNIT})(?![\u0590-\u05FF])|(?<![\u0590-\u05FF])(${UNIT})\s*(${N})(?![\d.,]*[*xX×/])`);
/** היחידה עם המספרים שצמודים אליה משני הצדדים (לא חלק מגודל גיליון או מתאריך) */
const AROUND = new RegExp(String.raw`(?:(?<![\d.,*xX×/])(${N})\s*)?(?<![\u0590-\u05FF])(${UNIT})(?![\u0590-\u05FF])(?:\s*(${N})(?![\d.,]*[*xX×/]))?`);
const amount = (text: string) => Number(text.replace(/,/g, ""));
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.02, Math.abs(b) * 0.0005);

/** שורה שנראית כמו שורת טבלה (יש בה כמות צמודה ליחידה). כל שורה כזו חייבת להיקרא, אחרת כל הקריאה נפסלת */
export function custcTableRow(row: string): boolean {
  return QTY.test(row);
}

/**
 * שורת טבלה אחת → שורה שנקראה. null — לא נקראה בוודאות (החשבון לא נסגר, אין מק״ט אחד ברור, יותר מדי מספרים).
 */
export function custcRow(raw: string): PulledLine | null {
  let row = ` ${String(raw ?? "").replace(/[\u200e\u200f]/g, "").replace(/\s+/g, " ").trim()} `;
  // היחידה והמספר שצמוד אליה. מספר משני הצדדים ("780.00 אלף 2.500" בשכבת טקסט הפוכה): הכמות היא זה שאינו סכום כסף
  // (לא שתי ספרות אחרי הנקודה); שניהם כאלה, או אף אחד — לא ברור
  const u = AROUND.exec(row);
  if (!u) return null;
  const [whole, before = "", unitWord = "", after = ""] = u;
  const sides = [before, after].filter(Boolean);
  const notMoney = sides.filter((t) => !/\.\d{2}$/.test(t));
  const qtyText = sides.length === 1 ? sides[0]! : notMoney.length === 1 ? notMoney[0]! : "";
  if (!qtyText) return null;
  // רק הכמות והיחידה יוצאות מהשורה; המספר שבצד השני (אם יש) נשאר בה
  const other = sides.length === 2 ? (before === qtyText ? after : before) : "";
  row = `${row.slice(0, u.index)} ${other} ${row.slice(u.index + whole.length)}`.replace(/\s+/g, " ");
  const d = DATE.exec(row);
  const due = d ? `${d[3]!.length === 2 ? `20${d[3]}` : d[3]}-${d[2]!.padStart(2, "0")}-${d[1]!.padStart(2, "0")}` : "";
  if (d) row = `${row.slice(0, d.index)} ${row.slice(d.index + d[0].length)}`;
  const size = SIZE.exec(row)?.[0] ?? "";
  if (size) row = row.replace(size, " ");
  const tokens = row.trim().split(" ").filter(Boolean);
  const isNum = (t: string) => new RegExp(`^(?:${N})$`).test(t);
  // סכום כסף: מספר עם 2 עד 4 ספרות אחרי הנקודה (780.00, 0.7800)
  const money = tokens.filter((t) => isNum(t) && /\.\d{2,4}$/.test(t));
  // מספר השורה בטבלה: מספר שלם קצר בקצה השורה
  const edge = (t: string | undefined) => (t && /^\d{1,2}$/.test(t) ? t : "");
  const index = edge(tokens[0]) || edge(tokens.at(-1));
  const free = tokens.filter((t) => t !== index && !money.includes(t));
  // מועמדים למק״ט: מילה באותיות לטיניות / ספרות (לא מספר קצר). התיאור בעברית אינו מק״ט
  const latin = free.filter((t) => /^[A-Za-z0-9][\w\-/.#]*$/.test(t) && !(isNum(t) && t.length < 4));
  const describe = (code: string) => [free.filter((t) => t !== code).join(" "), size.replace(/\s+/g, "")].filter(Boolean).join(" ");
  const base = { barcode: "", due, details: "" };

  const service = latin.filter((c) => /^700\d{2}$/.test(c));
  if (service.length) {
    // שורת שירות: מק״ט 700xx אחד, כמות שלמה בגיליונות, בלי כסף
    const sheets = amount(qtyText);
    if (service.length !== 1 || unitWord === "אלף" || !Number.isInteger(sheets) || sheets <= 0 || money.length) return null;
    return { ...base, itemCode: service[0]!, description: describe(service[0]!), qty: String(sheets), unitPrice: "", unit: "sheets" };
  }

  // שורת מוצר: מק״ט אחד ברור (היחיד שיש בו ספרה; בלי ספרות — המילה הלטינית היחידה), ושני סכומים שהחשבון ביניהם ובין הכמות נסגר
  const digits = latin.filter((t) => /\d/.test(t));
  const code = digits.length === 1 ? digits[0]! : !digits.length && latin.length === 1 ? latin[0]! : "";
  const description = describe(code);
  if (!code || money.length !== 2 || unitWord.startsWith("פע")) return null;
  const qty = amount(qtyText);
  const [a, b] = money.map(amount) as [number, number];
  if (!(qty > 0) || !(a > 0) || !(b > 0)) return null;
  const thousand = unitWord === "אלף";
  // כמות באלפים במחיר לאלף, או יחידות במחיר ליחידה: כמות × מחיר = סך. יחידות במחיר לאלף: חלקי 1,000
  const fits = (price: number, total: number) => (near(qty * price, total) ? 1 : !thousand && near((qty * price) / 1000, total) ? 1000 : 0);
  const options = ([[a, b], [b, a]] as const).map(([price, total]) => ({ price, total, per: fits(price, total) })).filter((o) => o.per);
  if (options.length !== 1) return null;
  const { price, total, per } = options[0]!;
  return {
    ...base,
    itemCode: code,
    description,
    qty: String(qty),
    unitPrice: String(price),
    unit: thousand ? "thousand" : "units",
    priceUnit: thousand || per === 1000 ? 1000 : 1,
    lineTotal: String(total),
  };
}

/** הקריאה הקבועה. null — לא המסמך, או שמשהו בו לא נקרא בוודאות */
export function parseCustc(doc: PoDoc): PulledOrder | null {
  const orderNo = custcOrderNo(doc.text, doc.fileName);
  if (!orderNo || !HEAD.test(doc.text)) return null;
  const lines: PulledLine[] = [];
  for (const row of doc.text.split("\n")) {
    if (!custcTableRow(row)) continue;
    const line = custcRow(row);
    if (!line) return null;
    lines.push(line);
  }
  if (!lines.some((l) => l.unit === "sheets") || !lines.some((l) => l.unit !== "sheets")) return null;
  // פרטי הכותרת הכלליים (תאריך ההזמנה, איש קשר, הערות) מהקורא הרגיל; הלקוח, המספר והשורות — מכאן
  const head = pullPurchaseOrder(doc.text);
  const read: PulledOrder = {
    ...head,
    customer: CUSTC_NAME,
    taxId: CUSTC_TAX_ID,
    orderNo,
    // שורת המפרט שמתחת לשורת המוצר ("DP400-W+PE KRAFTBACK") → הפרטים של השורה (בעלים 18.11, rules/po-spec.ts)
    lines: specLinesFromText(lines, doc.text),
    // התאריך של השורות; שורות בלי תאריך — "ת. אספקה" שבראש המסמך (rules/doc-due.ts, דרך הקורא הרגיל)
    dueDate: lines.map((l) => l.due).filter(Boolean).sort()[0] ?? head.dueDate,
    docTitle: "",
    layoutNotes: [],
  };
  const sheets = custcSheets(read);
  if (!sheets.lines.length || sheets.lines.some((l) => l.unit !== "sheets" || !l.mergedFrom)) return null;
  // הסכום שבמסמך חייב להימצא ולהתאים לשורות: בלי זה אין הוכחה שהשורות נקראו נכון
  const checked = withTotalsCheck(sheets, doc.text);
  if (!checked.totalsCheck?.ok || checked.totalsCheck.docTotal === null || checked.totalsCheck.skipped) return null;
  return checked;
}

export const custcTemplate: PoTemplate = {
  id: "custc",
  name: "לקוח ג",
  taxIds: [CUSTC_TAX_ID],
  match: (doc) => HEAD.test(doc.text),
  parse: parseCustc,
  normalize: (order) => custcSheets(order),
};
