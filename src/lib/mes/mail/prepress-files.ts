/**
 * קובצי קדם דפוס / הגהה לאישור גרפיקה אינם הזמנה (בעלים 18.11.2026: "FIWA, FITZ, FICA prepress PDFs" נכנסו לתור כהזמנה חדשה).
 * מייל שכל קובצי ה־PDF שלו הם קדם דפוס — לפי שם הקובץ ("… prepress.pdf", "הגהה", proof, "לאישור גרפיקה") או לפי הטקסט
 * שבקובץ (כותרת של קדם דפוס / אישור גרפיקה, או סימני הפקה: צבעי CMYK, פנטון, מבלט, לכה, גלישה — בלי טבלת הזמנה) —
 * ובלי שום דבר שנראה כמו הזמנה: לא הזמנה חדשה. נסגר בכלל קבוע, בלי AI, ובקטלוג הדואר "גרפיקה / קדם דפוס".
 *
 * מה שעוצר את הכלל (טעות לכיוון "לא הזמנה" גרועה מפריט מיותר בתור):
 * • קובץ שהטקסט או השם שלו נראים כמו הזמנת רכש של לקוח, או טבלה של כמות ומחיר.
 * • מסמך מצורף אחר (Excel / Word, או PDF שאינו קדם דפוס) — אולי הוא ההזמנה.
 * • הגוף או הנושא מדברים על הזמנה: מספר הזמנה, "הזמנה" / "ביטול" בנושא, או כמות ("5,000 יח׳", "עדכון כמות").
 * תגובה בשרשור של עבודה שכבר נפתחה מדויקת יותר, ונבדקת קודם (pre-rules.server.ts hardRule).
 *
 * FIWA / FITZ / FICA אינם רשומים כאן כשמות: לא ידוע אם הם קידומת של קובץ, מק"ט או שם של לקוח. הכלל כללי.
 * טהור: לא ניגש למסד, לא קורא קבצים ולא שואל AI.
 */
import { ordersQuantity, replyOwnText } from "./approval-reply";
import { orderNumbers } from "./classify";
import { updateMarkers } from "./order-update";

const BIDI = /[‎‏‪-‮⁦-⁩]/g;
/** אות לטינית מיד לפני או אחרי: "proofreading" אינו proof */
const L = "(?<![a-z])";
const R = "(?![a-z])";

/** שם קובץ של קדם דפוס / הגהה לאישור */
const PREPRESS_NAME = new RegExp(
  [
    `${L}pre[\\s_.-]?press${R}`,
    `${L}pre[\\s_.-]?print${R}`,
    `${L}proofs?${R}`,
    `${L}soft[\\s_-]?proof`,
    `${L}(?:graphics?|artwork|art|design|layout)[\\s_-]*approval${R}`,
    `${L}for[\\s_-]*approval${R}`,
    `${L}(?:mock[\\s_-]?up|die[\\s_-]?line|keyline)s?${R}`,
    "קדם[\\s_-]?דפוס",
    "הגה(?:ה|ות)",
    "לאישור",
    "אישור[\\s_-]*(?:גרפיקה|גרפי|סקיצה)",
    "סקיצ(?:ה|ות)",
    "פריס(?:ה|ות)(?![א-ת])",
  ].join("|"),
  "i",
);
/** שם שאומר במפורש שזה מסמך אחר: הזמנה, חשבונית, תעודה, הצעת מחיר */
const OTHER_DOC_NAME = /(?:^|[^a-z])p\.?o[\W_]?\d|purchase[ _-]?order|tovin|הזמנ|invoice|חשבונית|packing|PKL[_ -]?\d|תעוד|quot|הצע(?:ת|ות)[ _-]?מחיר|confirm/i;

/** כותרת של דף קדם דפוס / אישור גרפיקה בטקסט של הקובץ */
const PREPRESS_TITLE = new RegExp(
  [
    `${L}pre[\\s-]?press${R}`,
    `${L}(?:graphics?|artwork|art|design|layout|colou?r)\\s+approval${R}`,
    `${L}proof\\s+(?:for\\s+)?approval${R}`,
    `${L}(?:artwork|digital|soft|contract|print)\\s+proof${R}`,
    `${L}approved?\\s+for\\s+print(?:ing)?${R}`,
    `${L}please\\s+(?:check|approve)\\s+(?:the\\s+)?(?:artwork|proof|layout)`,
    "קדם[\\s-]?דפוס",
    "הגהה\\s+(?:ל|מס|סופית|ראשונה|שנייה)",
    "(?:ל)?אישור\\s+(?:ה)?(?:גרפיקה|גרפי|סקיצה|הגהה)",
    "מאושר(?:ת)?\\s+ל(?:הדפסה|דפוס)",
  ].join("|"),
  "i",
);

/** סימני הפקה בדף גרפיקה. כל קבוצה נספרת פעם אחת */
const MARKS: RegExp[] = [
  // הפרדות צבע: ציאן, מג'נטה, ועוד אחד מצבעי התהליך
  /^(?=[\s\S]*(?<![a-z])cyan(?![a-z]))(?=[\s\S]*(?<![a-z])magenta(?![a-z]))(?=[\s\S]*(?<![a-z])(?:yellow|black)(?![a-z]))/i,
  /(?<![a-z])pantone(?![a-z])|(?<![a-z])PMS\s?\d{3,4}|פנטון/i,
  /(?<![a-z])(?:die[\s-]?(?:line|cut)|cut[\s-]?contour|kiss[\s-]?cut|crease|perforation)(?![a-z])|שטנץ|קו\s+(?:חיתוך|ביג|קיפול)/i,
  /(?<![a-z])(?:varnish|spot\s+uv|lamination|hot[\s-]?foil|emboss(?:ing)?)(?![a-z])|לכה|למינציה|פויל|הבלטה/i,
  /(?<![a-z])(?:bleed|trim\s+(?:size|box|line)|crop\s+marks?|registration\s+marks?|safe\s+(?:area|zone))(?![a-z])|גלישה|סימני\s+חיתוך/i,
  /(?<![a-z])(?:separations?|overprint|knock[\s-]?out|trapping|ink\s+coverage)(?![a-z])|הפרדות?\s+צבע/i,
];

const squash = (v: string | null | undefined) => String(v ?? "").replace(BIDI, "").replace(/\s+/g, " ");

/** שם קובץ של קדם דפוס / הגהה לאישור ("FIWA 250g prepress.pdf", "הגהה 2 לאישור.pdf"), ולא שם של הזמנה / חשבונית / הצעה */
export function prepressFileName(name: string | null | undefined): boolean {
  const n = squash(name).replace(/\.[a-z0-9]{2,5}$/i, "");
  return PREPRESS_NAME.test(n) && !OTHER_DOC_NAME.test(n);
}

/** טקסט של מסמך הזמנה: כותרת של הזמנת רכש / אישור הזמנה, או טבלה עם כמות ומחיר */
export function orderDocText(text: string | null | undefined): boolean {
  const t = squash(text);
  if (/הזמנת\s+(?:רכש|טובין|יי?צור)|purchase\s+order|\bP\.?O\.?\s*(?:#|No\b|number)|sales\s+order|order\s+confirmation|אישור\s+הזמנה/i.test(t.slice(0, 2500))) return true;
  const qty = /כמות|(?<![a-z])(?:qty|quantity)(?![a-z])/i.test(t);
  const price = /מחיר|סה["״']?כ|(?<![a-z])(?:unit\s+price|price|total|amount)(?![a-z])/i.test(t);
  return qty && price;
}

/** הטקסט של הקובץ הוא דף קדם דפוס / אישור גרפיקה: כותרת כזו, או שני סימני הפקה לפחות — ואין בו מסמך הזמנה */
export function prepressText(text: string | null | undefined): boolean {
  const t = squash(text);
  if (t.length < 8 || orderDocText(t)) return false;
  if (PREPRESS_TITLE.test(t)) return true;
  return MARKS.filter((m) => m.test(t)).length >= 2;
}

export type PrepressMail = { subject: string; body?: string; fileNames?: string[]; texts?: string[] };

/** תחילת הסיבה: לפיה קדם דפוס (catalog/prepress-tasks.server.ts) יודע שאלה קבצים, לא אישור של לקוח */
export const PREPRESS_FILES_REASON = "קובצי קדם דפוס / הגהה לאישור גרפיקה";

const isPdf = (n: string) => /\.pdf$/i.test(n);
const GRAPHIC_FILE = /\.(?:ai|eps|psd|tiff?|indd|cdr)$/i;
const otherDoc = (n: string) => /\.(?:xlsx?|xlsm|csv|docx?|rtf|txt|msg|eml|zip|rar|7z)$/i.test(n);

/**
 * המייל מביא רק קובצי קדם דפוס / הגהה, ושום דבר שנראה כמו הזמנה — הסיבה (עם שמות הקבצים), אחרת "".
 * texts — הטקסט של קובצי ה־PDF שנקראו (לא בהכרח באותו סדר כמו השמות, ולכן נבדקים יחד: כולם בשם, או כולם בטקסט).
 */
export function prepressOnly(mail: PrepressMail): string {
  const names = (mail.fileNames ?? []).map((n) => String(n ?? "").trim()).filter(Boolean);
  const pdfs = names.filter(isPdf);
  if (!pdfs.length || names.some(otherDoc)) return "";
  // תמונה מצורפת שאינה הגהה בשמה (אולי צילום של הזמנה): לא נסגר כאן. קובצי גרפיקה (ai / eps / psd…) לא מפריעים
  const rest = names.filter((n) => !isPdf(n) && !GRAPHIC_FILE.test(n));
  if (rest.some((n) => !prepressFileName(n))) return "";
  const texts = (mail.texts ?? []).map((t) => String(t ?? ""));
  if (texts.some(orderDocText)) return "";
  // הגוף (בלי הציטוט) או הנושא מדברים על הזמנה: לא נסגר כאן
  const own = replyOwnText(mail.body ?? "");
  const subject = squash(mail.subject);
  if (ordersQuantity(own) || ordersQuantity(subject) || orderNumbers(`${subject}\n${own}`).length > 0) return "";
  // הנושא אומר ביטול: נבדק מול ההזמנה הקיימת (order-update.ts). "הגהה מתוקנת" / "מעודכנת" בלי כמות ובלי מספר — עדיין הגהה
  if (updateMarkers(subject).includes("cancel")) return "";
  if (/הזמנ(?:ה|ת|ות)(?![א-ת])|purchase\s+order|\bP\.?\s?O\.?(?:\s*[#:-]|\s*\d)/i.test(subject)) return "";
  const byName = pdfs.every(prepressFileName);
  const read = texts.filter((t) => t.trim().length >= 8);
  const byText = read.length >= pdfs.length && read.every(prepressText);
  if (!byName && !byText) return "";
  const shown = pdfs.slice(0, 3).join(", ") + (pdfs.length > 3 ? ` ועוד ${pdfs.length - 3}` : "");
  return `${PREPRESS_FILES_REASON} (${shown})${byName ? "" : " — לפי הטקסט שבקובץ"} — לא הזמנה חדשה`;
}
