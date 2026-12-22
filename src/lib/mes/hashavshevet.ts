/**
 * קובץ קליטת מלאי לחשבשבת: IMOVEIN.DOC + IMOVEIN.PRM.
 * תעודת משלוח יוצאת כמסמך 21 (תעודת משלוח סוכן בטבלת קודי המסמכים של הממשק), או 135 ללקוח חו״ל, שורה לכל פריט, עם מחיר ההזמנה, בקידוד Windows-1255.
 * המפרט: "יבוא תנועות מלאי לחשבשבת H-ERP מקובץ טקסט" — https://downloads.h-erp.co.il/files/mimshak/stockfromtext.pdf
 */
import { dieInText } from "./rules/dies";
import { fileText, IMOVEIN as F, plainPrice, PRICE_FIELD_LEN, REF_DIGITS } from "./rules/hash-limits";

/** הגבולות והקידוד במקום אחד (rules/hash-limits.ts, CTO 24.11); כאן נשארים לייבוא הקיים */
export { clean, encode1255, fileText, plainPrice, PRICE_FIELD_LEN } from "./rules/hash-limits";

export type HashLine = {
  customerKey: string;
  customerName: string;
  address: string;
  city: string;
  phone: string;
  email: string;
  contact: string;
  docNo: number;
  orderRef: number;
  /** הזמנת הלקוח כמו שהיא ("סוכנת ב מייל 6.10", "PO-12345") — בחשבשבת "הזמנת לקוח:" (הערה נוספת 1 כותרת) */
  customerOrder: string;
  date: string;
  details: string;
  itemCode: string;
  /** מפתח חליפי של הפריט: מספר המבלט (בעלים 30.10: מפתח הפריט — "could be both": המק״ט, והמבלט כמפתח חליפי) */
  altKey: string;
  itemName: string;
  /** שם לכרטיס פריט חדש בחשבשבת, כשהוא לא תיאור השורה (חומר עזר: השם מכרטיס הפריט, לא מהזמנה אחת) */
  cardName?: string;
  qty: number;
  price: number;
  /** מטבע המחיר (rules/order-currency); בלי — שקלים */
  currency?: string;
  /** תעודה של לקוח חו״ל: מסמך 135. שורה במטבע חוץ היא תמיד כזו */
  foreign?: boolean;
  /** השער מול השקל: של בנק ישראל ליום התעודה (hash-sync, rules/boi-rate). בלי שער השדה ריק וחשבשבת מסרבת: לא ממציאים שער */
  rate?: number;
  /** מספר הפקע: לא נכתב בשורה (עד 25.11 נכתב בשורה 71, "פרטים") */
  jobNo: string;
  /** ה"פרטים" של השורה ב־GOLD FLOW (כמו בתעודה: delivery_lines.details, אחרת orders.lot) — לעמודת "פרטים" בשורה בחשבשבת (שורה 71, עד 20) */
  lineDetails?: string;
  /**
   * "מס' הזמנה פנימי" (סכום נוסף 2 כותרת, שורה 51): מספר הפקע כמספר (internalOrderNo). רק כשהמתג דולק (hashLinesFor, hash-guard internalOrderOn);
   * בלי השדה באף שורה — שורה 51 לא בקובץ והרשומה נשארת באורך שהקליטה האוטומטית מכירה. שדה כותרת: buildHashMove כותב בכל רשומה של התעודה את
   * הערך של הרשומה הראשונה שלה
   */
  internalOrder?: number;
  lineNo: number;
  /** מה שכבר תוקן בשורה בדרך (hashLinesFor: מק״ט מההזמנה כשבשורת התעודה אין): הערה על התעודה, לא נכתב לקובץ */
  remarks?: string[];
  /** מסירה חלקית שנמסרה ממנה 0 (LOGIX שלב 3): השורה לא נשלחת, עם הערה (rules/hash-fit) */
  deliveredZero?: boolean;
  /**
   * מחיר 0 בשורה: true — אין מחיר בהזמנה (ריק), יישלח ב־0 עם הערה ואחרי חיפוש המחיר בהזמנה בחשבשבת; false — 0 שהוקלד, מחיר אמיתי (שורה בחינם
   * בכוונה; CTO 24.11, M00199): לא מחפשים לו מחיר, בלי הערה ובלי משימת מחיר. בלי השדה — כמו ריק (התנהגות קודמת)
   */
  priceMissing?: boolean;
  /**
   * תעודת חו״ל בלבד (22.11.2026, "תעודת ייצוא → חשבון יצוא"): שורת הזמנת היצוא בחשבשבת (סוג 36) שהתעודה נסגרת מולה — StockMoves.ID שלה (שורה 61)
   * ומספר השורה (שורה 55). בלעדיהם התעודה לא מקושרת להזמנה ואיש ה־IT לשעבר לא יכול להפיק ממנה חשבון יצוא עם הקישור. 0 או חסר = לא קושרה: לא מנחשים.
   */
  baseMoveId?: number;
  baseLineNo?: number;
  /** מספר הזמנת היצוא בחשבשבת (DocNumber של סוג 36, כמו 140): "Internal Order" בתעודה של איש ה־IT לשעבר */
  exportOrderNo?: number;
  /** משקל כולל בק״ג כטקסט, בלי יחידות ("400"): Stock.ExtraText2 (שורה 46), נמצא בתעודה 80310 ובחשבונית 10344. תעודת חו״ל בלבד; ריק = לא משודר */
  weight?: string;
  /**
   * Inco Terms של התעודה ("EXW"): Stock.ExtraText3 (שורה 47, "הערה נוספת 3 כותרת", 50 תווים) — בלשונית "נתונים נוספים" של 80310 אחרי הזמנת הלקוח
   * (ExtraText1) והמשקל (ExtraText2) ולפני מקום האספקה (ExtraText4) והמשטחים (ExtraText5). החשבונית שאיש ה־IT לשעבר מפיק מהתעודה מעתיקה אותו (the owner 26.11:
   * "Inco terms לא עבר לחשבונית"). תעודת חו״ל בלבד; ריק = לא משודר
   */
  incoterms?: string;
  /** Ship To (שורה 74, "כתובת לייצוא"): נשלח רק כש־EXPORT_FIELDS.shipTo דולק */
  shipTo?: string;
  /** שורת חומר עזר (SH02): היא לא בהזמנת היצוא, ולכן אין אזהרה על קישור שחסר */
  aux?: boolean;
  /**
   * הפוטר של כל התעודה (חשבונית 10343: No of boxes / Quant. per box / No of pallets), זהה בכל שורה שלה, כי שדות הכותרת נקראים מהרשומה הראשונה: קרטונים → Stock.ExtraNum1
   * (שורה 81), יח׳ בקרטון → ExtraNum2 (82), משטחים → ExtraText5 (49). 0 = לא ידוע: השדה לא נשלח. תעודת חו״ל בלבד. המשקל נשאר ב־weight (שורה 46)
   */
  footer?: {
    boxes: number;
    perBox: number;
    pallets: number;
    /**
     * "Quant. per box" ריק (the owner 8.12 דרך ה־CTO, אפשרות ב׳): בתעודת יצוא מ־PALLET_NAME_FROM עם יותר מפריט אחד או יותר מכמות אחת בקרטון, שורה 82 נכתבת
     * ברווחים (13, אותו רוחב, שום בית לא זז) במקום "0.000", כדי שהחשבונית לא תדפיס 0. לא הוכח עדיין בקליטה אמיתית: הקליטה הראשונה היא הבדיקה
     */
    perBoxBlank?: boolean;
  };
  /**
   * ההחלטה מפתיחת ההזמנה על פריט שלא נמצא בחשבשבת (orders.spec.hashCard, rules/order-hash-checks.ts): "missing" — לא לפתוח לו כרטיס,
   * ושלב הכרטיסים האוטומטי לא פותח (hash-sync.server.ts). לא נכתב לקובץ: אף בית בקובץ לא תלוי בו
   */
  hashCard?: "open" | "missing";
};

/**
 * מה נוסף לקובץ של תעודת חו״ל מעבר למה שהוכח ב־1.11.
 *   refFromExportOrder — אסמכתא 2 (שורה 8) של שורה מקושרת היא מספר הזמנת היצוא בחשבשבת (בעלים, 23.11 13:49: "Yes, line 8 is the export order number").
 *     שורה שלא קושרה נשארת כמו שהייתה (hashOrderRef של הזמנת הלקוח). לעולם לא מספר הפקע (סקירת CTO, 23.11).
 *   shipTo — Ship To בשורה 74. כבוי: "מוסק" עד שדוח docfull של תעודה 80310 יראה ש־ExportAddr הוא שדה ה־Ship To בטופס.
 * קרטונים, יח׳ בקרטון ומשטחים לא נשלחים בכלל: אין להם שדה מאומת. אין כאן ניחוש.
 */
export const EXPORT_FIELDS = { refFromExportOrder: true, shipTo: false } as const;

/**
 * פירוט המשטחים בשם השורה של תעודת יצוא (the owner 8.12.2026: "תעשה שינוי בקוד להבא ... את תעודות אלה לא צריך לשנות, כבר הסתדרתי"): רק בתעודה שתאריכה
 * מהיום הזה והלאה. תעודה קודמת נבנית בדיוק כמו קודם — גם ב"הורדה שוב", בתצוגת הקובץ ובשליחה חוזרת. תעודה מקומית (21) לא משתנה בכלל:
 * הפירוט הזה מודפס רק ב־Packing List באנגלית. שדה קיים (שורה 28, 100 תווים): ה־PRM והרשומה לא משתנים
 */
export const PALLET_NAME_FROM = "2026-12-10";

/** האם לתעודה בתאריך הזה (doc_date, או ISO שמתחיל בו) נכנס פירוט המשטחים לשם השורה */
export const palletsInName = (docDate: string): boolean => String(docDate ?? "").slice(0, 10) >= PALLET_NAME_FROM;

/**
 * סוג מסמך לפי "טבלת קודי מסמכים בחשבשבת" של הממשק (המפרט של H-ERP): 21 = תעודת משלוח סוכן.
 * בעלים 2.11: "משדרים רגיל תעודת סוכן ותעודת ייצוא סוכן" · "הסוכן במקרה הזה הוא GOLD FLOW - הכוונה בתעודת משלוח סוכן זה שחשבשבת
 * לא אחראית על המספור ש GOLD-FLOW משדרת לה". לכל לקוח, עם סוכן בכרטיס או בלי. במסמכים הרגילים המספר בא מהסדרה של חשבשבת.
 * הקודים של הממשק אינם המספרים בהגדרת המסמכים של החברה (שם 4 = תעודת משלוח, 20 = הוראת עבודה) — בממשק 4 = חשבונית ריכוז.
 * ב־29.10.2026 הוחלף כאן בטעות ל־4, וחשבשבת דחתה את הקליטה ("למסמך לא מוגדר סוג תנועה — חשבונית מס ריכוז"); לא נקלט כלום.
 */
export const DOC_TYPE = 21;
/**
 * תעודת משלוח יצוא סוכן: מסמך 135, בלי סדרה משלו בחברה (FixNumerator 0, נקרא 1.11). הקוד בן 3 ספרות, ולכן בקובץ של תעודות חו״ל
 * השדה רחב מ־2 שבמפרט. PRM אחד לקובץ, אז תעודות חו״ל ומקומיות לא באותו קובץ (buildHashFiles).
 */
export const EXPORT_DOC_TYPE = 135;

/**
 * קודי המטבע בטבלת Currencies של החברה (OT2016, נקרא 1.11.2026 ממסמכי Custr): הדולר הוא "$".
 * בהזמנה מחו״ל גם אין מע״מ, כמו במסמכי הייצוא שאיש ה־IT לשעבר מנפיק (VatPrc 0).
 */
const HASH_CURRENCY: Record<string, string> = { ILS: 'ש"ח', USD: "$", EUR: "אירו", GBP: "לש" };
const hashCurrency = (currency?: string) => HASH_CURRENCY[currency ?? "ILS"] ?? HASH_CURRENCY.ILS!;
export const isForeign = (line: Pick<HashLine, "foreign" | "currency">) => Boolean(line.foreign) || hashCurrency(line.currency) !== HASH_CURRENCY.ILS;

// שורה 24 (המחיר) ברוחב PRICE_FIELD_LEN = 10 תווים (rules/hash-limits). מ־24.11 23:31 תעודת יצוא נכתבת בש"ח ובמחיר 0, כמו כל הקובץ במטבע
// המוביל (the owner: "תשלח בשקלים זה ממילא תמיד במחיר 0"; Masofon2 דוחה מסמך במטבע חוץ, Stock.100) — ראו slots. plainPrice נשאר לנוסח של
// PriceDoesNotFit. (בקובץ בשקלים: כל הספרות שהשדה מקבל, hashPriceText — the owner 25.11.)

/** המחיר המדויק נכנס לשדה של 10 תווים בלי לאבד ספרה */
export const priceFitsRow24 = (price: number): boolean => plainPrice(price).length <= PRICE_FIELD_LEN;

/** מחיר שלא נכנס לשורה 24. הקובץ לא זורק אותו מאז 24.11 (תעודת יצוא במחיר 0); נשאר לקוד שתופס אותו (hash-export.ts, tryBuildHashMove) */
export class PriceDoesNotFit extends Error {
  readonly price: number;
  readonly itemCode: string;
  constructor(price: number, itemCode: string) {
    super(`המחיר ${plainPrice(price)} (${itemCode.trim() || "בלי מק״ט"}) לא נכנס לשדה המחיר בקובץ (שורה 24, עד ${PRICE_FIELD_LEN} תווים) — price does not fit row 24`);
    this.name = "PriceDoesNotFit";
    this.price = price;
    this.itemCode = itemCode;
  }
}

/** דגל 0 / 1 בקובץ: תמיד ספרה אחת, לעולם לא ריק ולא גרש */
export const flag01 = (on: boolean): "0" | "1" => (on ? "1" : "0");

export function fit(value: string, len: number, align: "left" | "right"): string {
  const cut = [...fileText(value)].slice(0, len).join("");
  return align === "right" ? cut.padStart(len, " ") : cut.padEnd(len, " ");
}

export function num(value: number, len: number): string {
  const digits = String(Math.max(0, Math.trunc(value))).replace(/\D/g, "").slice(0, len);
  return digits.padStart(len, " ");
}

function dec(value: number, intDigits: number, frac: number): string {
  const len = intDigits + 1 + frac;
  const fixed = Math.abs(Number.isFinite(value) ? value : 0).toFixed(frac);
  const [whole, fraction] = fixed.split(".");
  return `${whole.slice(0, intDigits)}.${fraction}`.padStart(len, " ").slice(-len);
}

function hDate(iso: string): string {
  // תאריך טהור (YYYY-MM-DD) לא עובר דרך Date, כדי שאזור הזמן של השרת לא יזיז אותו יום.
  const plain = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (plain) return `${plain[3]}/${plain[2]}/${plain[1]}`;
  const date = new Date(iso.includes("T") ? iso : iso.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
  if (Number.isNaN(date.getTime())) return " ".repeat(10);
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
  return parts;
}

type Slot = { row: number; len: number; text: string };

/**
 * תעודה בשקלים: המחיר נכתב בכל הספרות ששדה המחיר (שורה 24, PRICE_FIELD_LEN תווים) מקבל, מעוגל רגיל בספרה האחרונה, ובלי שדה הנחה (שורה 26)
 * לעולם (the owner 25.11: "מחיר צריך להיות מקסימום שדות שחשבשבת מאפשרת"). עד 25.11: 3 ספרות אחרי הנקודה בלבד (תיקון חירום 23.11, אחרי שמחיר
 * מעוגל מעלה + הנחה מ־10.11 יצר רשומה של 859 תווים במקום 854 שנדחתה בקליטה) — ומחיר כמו 0.466498 זז ל־0.466. אורך השדה לא משתנה, רק
 * מה שנכנס בו. ההפרש שעוד נשאר נרשם ביומן התעודה (localPriceLoss). תעודת חו״ל (מסמך 135): המחיר המדויק, בלי הנחה (plainPrice)
 */
function localSale(price: number): { price: number; discount: number } {
  return { price: hashPrice(price), discount: 0 };
}

/**
 * המחיר כמו שהוא נכתב בשורה 24, ברוחב PRICE_FIELD_LEN. מחיר עם עד 3 ספרות אחרי הנקודה — בדיוק כמו קודם ("     0.467", ותעודת יצוא
 * במחיר 0 — "     0.000"), כך שהקובץ לא משתנה בבית אחד. מחיר ארוך יותר — כמה שיותר ספרות אחרי הנקודה בתוך השדה, עיגול רגיל בספרה האחרונה,
 * בלי אפסים בסוף (0.466498 → "  0.466498", 0.46649838 → "0.46649838", 1234.567891 → "1234.56789"). חלק שלם שממלא את השדה — בלי שבר.
 */
export function hashPriceText(price: number): string {
  const n = Math.abs(Number.isFinite(price) ? price : 0);
  if (Number(n.toFixed(3)) === n) return dec(n, 6, 3);
  let frac = Math.max(0, PRICE_FIELD_LEN - 1 - String(Math.trunc(n)).length);
  let text = frac > 0 ? n.toFixed(frac) : String(Math.round(n));
  // עיגול שמוסיף ספרה לחלק השלם (999999.99996 → 7 ספרות שלמות): ספרה אחת פחות אחרי הנקודה
  while (text.length > PRICE_FIELD_LEN && frac > 0) {
    frac -= 1;
    text = frac > 0 ? n.toFixed(frac) : String(Math.round(n));
  }
  // בלי אפסים בסוף, אבל לפחות 3 ספרות אחרי הנקודה כמו מחיר קצר — כל עוד זה נכנס בשדה
  if (text.includes(".")) {
    const [whole, fraction] = text.replace(/0+$/, "").split(".") as [string, string];
    text = `${whole}.${fraction.padEnd(Math.min(3, PRICE_FIELD_LEN - 1 - whole.length), "0")}`.replace(/\.$/, "");
  }
  return text.padStart(PRICE_FIELD_LEN, " ");
}

/** המחיר שחשבשבת מקבלת מהקובץ, כמספר */
export const hashPrice = (price: number): number => Number(hashPriceText(price).trim());

/**
 * שורה 24 (המחיר) בדיוק כמו שהיא נכתבת בקובץ, PRICE_FIELD_LEN תווים: תעודה בשקלים — hashPriceText (כל הספרות שהשדה מקבל, the owner 25.11),
 * תעודת יצוא — 0 (the owner 24.11 23:31). מקור אחד לקובץ (slots) ולמסך פתיחת ההזמנה (rules/order-hash-checks: "מה יישלח לחשבשבת")
 */
export function row24Text(price: number, foreign = false): string {
  return hashPriceText(foreign ? 0 : price);
}

/**
 * ההפרש בסכום השורה כשמחיר ארוך מהשדה נכתב מעוגל, בלי הנחה: כמות × (המחיר המדויק − המחיר בקובץ). שלילי = הסכום בקובץ נמוך מהמדויק.
 * רק לתעודה בשקלים; בתעודת חו״ל (מחיר + הנחה) — 0
 */
export function localPriceLoss(line: Pick<HashLine, "qty" | "price" | "foreign" | "currency">): number {
  if (isForeign(line)) return 0;
  return Number((line.qty * (line.price - hashPrice(line.price))).toFixed(2));
}

/** שורה ליומן התעודה: אילו שורות עוגלו ובכמה זז הסכום. ריק כשאין מה לדווח */
export function localPriceLossText(lines: Pick<HashLine, "itemCode" | "qty" | "price" | "foreign" | "currency">[]): string {
  const rows = lines
    .map((l) => ({ l, loss: localPriceLoss(l) }))
    // תעודת יצוא נכתבת במחיר 0 (the owner 24.11), לא ב־3 ספרות: אין לה שורה כאן
    .filter((r) => !isForeign(r.l) && (Math.abs(r.loss) >= 0.005 || hashPrice(r.l.price) !== r.l.price));
  if (!rows.length) return "";
  const total = Number(rows.reduce((sum, r) => sum + r.loss, 0).toFixed(2));
  const each = rows.map((r) => `${r.l.itemCode.trim()}: ${r.l.price} → ${hashPriceText(r.l.price).trim()} (הפרש ${r.loss.toFixed(2)} ₪)`).join(" · ");
  return `מחיר עוגל לשדה של ${PRICE_FIELD_LEN} תווים, בלי הנחה: ${each} · סה״כ הפרש בתעודה ${total.toFixed(2)} ₪`;
}

/** שדות שיש רק בקובץ של תעודת חו״ל שיש בו מה לשלוח (ה־PRM אחד לקובץ, ולכן השדות נכנסים לכל שורה בו). קובץ בלי אף אחד מהם נשאר בדיוק כמו שהיה */
type ExportExtras = { link: boolean; weight: boolean; incoterms: boolean; shipTo: boolean; boxes: boolean; pallets: boolean };
const NO_EXTRAS: ExportExtras = { link: false, weight: false, incoterms: false, shipTo: false, boxes: false, pallets: false };
const extrasOf = (lines: HashLine[]): ExportExtras =>
  lines.some((line) => isForeign(line))
    ? { link: lines.some((l) => Number(l.baseMoveId) > 0), weight: lines.some((l) => (l.weight ?? "").trim() !== ""), incoterms: lines.some((l) => (l.incoterms ?? "").trim() !== ""), shipTo: lines.some((l) => (l.shipTo ?? "").trim() !== ""), boxes: lines.some((l) => Number(l.footer?.boxes) > 0), pallets: lines.some((l) => Number(l.footer?.pallets) > 0) }
    : NO_EXTRAS;

/**
 * "מס' הזמנה פנימי" (סכום נוסף 2 כותרת, שורה 51, 9.3): מספר פקע של ספרות בלבד, עד 9 ספרות. פקע עם אות (מהמערכת הישנה, 190397c) או בלי פקע — 0
 */
export function internalOrderNo(jobNo: string | null | undefined): number {
  const text = String(jobNo ?? "").trim();
  return /^\d{1,9}$/.test(text) ? Number(text) : 0;
}

/** לכל תעודה בקובץ: "מס' הזמנה פנימי" של הרשומה הראשונה שלה. שדה כותרת נקרא מהרשומה הראשונה, אז כך כל הרשומות של התעודה אומרות אותו דבר */
function internalOrders(lines: HashLine[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const line of lines) if (!out.has(line.docNo)) out.set(line.docNo, line.internalOrder ?? 0);
  return out;
}

/** internal: "מס' הזמנה פנימי" של התעודה; undefined — שורה 51 לא בקובץ (המתג כבוי) */
function slots(line: HashLine, iso: string, extras: ExportExtras = NO_EXTRAS, internal?: number): Slot[] {
  // תאריך התעודה של השורה (קובץ אחד לכמה תעודות — כל אחת בתאריך שלה); בלי — התאריך של הקובץ
  const date = hDate(line.date || iso);
  const foreign = isForeign(line);
  // תעודה מקומית: ש"ח. תעודת יצוא (מסמך 135): מטבע ההזמנה (orderCurrency: מההזמנה, אחרת מכרטיס הלקוח) והשער של בנק ישראל ליום התעודה (rateOn)
  // בכותרת (21) ובשורה (27), ומטבע השערוך ש"ח (73) עם אותו שער (78) — כמו במסמכי היצוא של איש ה־IT לשעבר. Masofon2 דוחה מסמך יצוא במטבע המוביל:
  // "Stock.023 במסמך יבוא או יצוא מטבע המסמך לא יכול להיות זהה למטבע המוביל בחברה" (26/P00005, 25.11 19:55:40). ה־Stock.100 של 24.11–25.11
  // לא היה המטבע: Masofon2 קראה אז את ה־PRM הישן מתיקיית הממשקים (#208). המחיר בתעודת יצוא — 0 (the owner 24.11 23:31: "ממילא תמיד במחיר 0").
  // בלי שער אין קובץ: הבדיקה עוצרת את התעודה (hash-guard, hard), ולעולם לא שער 1. בלי הנחה באף אחת מהן (שורה 26 ריקה)
  const money = foreign ? hashCurrency(line.currency) : HASH_CURRENCY.ILS!;
  const rate = Number(line.rate) > 0 ? Number(line.rate) : 0;
  const rateText = (intDigits: number, frac: number) => (rate > 0 ? dec(rate, intDigits, frac) : " ".repeat(intDigits + 1 + frac));
  return [
    { ...F.customerKey, text: fit(line.customerKey, F.customerKey.len, "left") },
    { ...F.docNo, text: num(line.docNo, F.docNo.len) },
    // סוג מסמך — 2 תווים לפי מפרט ממשק קלט תנועות מלאי של חשבשבת; קוד בן 3 ספרות נכנס בשדה רחב יותר (נבדק 2.11)
    foreign ? { ...F.exportDocType, text: num(EXPORT_DOC_TYPE, F.exportDocType.len) } : { ...F.docType, text: num(DOC_TYPE, F.docType.len) },
    { ...F.customerName, text: fit(line.customerName, F.customerName.len, "left") },
    { ...F.address, text: fit(line.address, F.address.len, "left") },
    { ...F.city, text: fit(line.city, F.city.len, "left") },
    { ...F.orderRef, text: num(line.orderRef, F.orderRef.len) },
    { ...F.date, text: date },
    { ...F.valueDate, text: date },
    { ...F.warehouse, text: num(1, F.warehouse.len) },
    { ...F.details, text: fit(line.details, F.details.len, "left") },
    { ...F.vat, text: dec(foreign ? 0 : 18, 2, 2) },
    { ...F.row19, text: num(1, F.row19.len) },
    { ...F.currency, text: fit(money, F.currency.len, "left") },
    ...(foreign ? [{ ...F.rate, text: rateText(5, 4) }] : []),
    { ...F.itemCode, text: fit(line.itemCode, F.itemCode.len, "left") },
    { ...F.qty, text: dec(line.qty, 6, 3) },
    { ...F.price, text: row24Text(line.price, foreign) },
    { ...F.lineCurrency, text: fit(money, F.lineCurrency.len, "left") },
    ...(foreign ? [{ ...F.lineRate, text: rateText(5, 4) }] : []),
    { ...F.itemName, text: fit(line.itemName, F.itemName.len, "left") },
    // מפתח חליפי (שורה 31, 20 תווים, מוצמד לשמאל) — מספר המבלט
    { ...F.altKey, text: fit(line.altKey, F.altKey.len, "left") },
    { ...F.unit, text: fit(MOVE_UNIT, F.unit.len, "left") },
    // פטור ממע"מ בשורה: ספרה אחת, 0 או 1 בלבד (Masofon2: "פטור ממעמ חייב להיות 1 או 0 בלבד" כשהשדה נקרא מתו אחר אחרי הזזה ברשומה)
    { ...F.vatFree, text: flag01(false) },
    { ...F.phone, text: fit(line.phone, F.phone.len, "left") },
    // הערה נוספת 1 כותרת = Stock.ExtraText1, שבחברה של המפעל כותרתו "הזמנת לקוח:" — שם איש ה־IT לשעבר רושם את הזמנת הלקוח (בעלים 29.10)
    { ...F.customerOrder, text: fit(line.customerOrder, F.customerOrder.len, "left") },
    // הערה נוספת 2 = Stock.ExtraText2: המשקל הכולל (תעודה 80310: "400"). 50 תווים לפי המפרט
    ...(extras.weight ? [{ ...F.weight, text: fit(line.weight ?? "", F.weight.len, "left") }] : []),
    // הערה נוספת 3 = Stock.ExtraText3: Inco Terms (the owner 26.11). 50 תווים, טקסט
    ...(extras.incoterms ? [{ ...F.incoterms, text: fit(line.incoterms ?? "", F.incoterms.len, "left") }] : []),
    // הערה נוספת 5 = Stock.ExtraText5: "No. of Pallets", טקסט (לפי מעצב הטופס של ה־Packing List, 24.11). 50 תווים
    ...(extras.pallets ? [{ ...F.pallets, text: fit(String(Math.max(0, Math.trunc(line.footer?.pallets ?? 0)) || ""), F.pallets.len, "left") }] : []),
    { ...F.lineNo, text: num(line.lineNo, F.lineNo.len) },
    // הקישור לשורת הזמנת היצוא: מספר שורה בבסיס (55) ומזהה תנועת הבסיס (61), בדיוק כמו בקובץ הקבלה של הזמנת הרכש שהוכח ב־15–16.11. שורה שלא קושרה: 0
    ...(extras.link ? [{ ...F.baseLineNo, text: num(line.baseLineNo ?? 0, F.baseLineNo.len) }, { ...F.baseMoveId, text: num(line.baseMoveId ?? 0, F.baseMoveId.len) }] : []),
    { ...F.email, text: fit(line.email, F.email.len, "left") },
    { ...F.contact, text: fit(line.contact, F.contact.len, "left") },
    // פרטים בתנועה: ה"פרטים" של השורה (the owner 25.11: "את הפרטים מ־GOLD FLOW צריך לקלוט למקומם"). עד אז נכתב כאן מספר הפקע — הוא בשורה 51
    { ...F.lineDetails, text: fit(line.lineDetails ?? "", F.lineDetails.len, "left") },
    // מטבע השערוך ושערו (המפרט: שורה 78 ברוחב 5, "3.140"; הניסיון של 2.11 שלח 6 ונדחה ב־Stock.021)
    ...(foreign ? [{ ...F.revalCurrency, text: fit(HASH_CURRENCY.ILS!, F.revalCurrency.len, "left") }, { ...F.revalRate, text: rateText(1, 3) }] : []),
    // מספר נוסף 1 / 2 כותרת = Stock.ExtraNum1 / ExtraNum2: "Number of Boxes" ו־"Quantity per Box" (מעצב הטופס, 24.11). עשרוני, 13 תווים (9.3), כמו שדות הסכום
    ...(extras.boxes ? [{ ...F.boxes, text: dec(line.footer?.boxes ?? 0, 9, 3) }, { ...F.perBox, text: line.footer?.perBoxBlank ? " ".repeat(F.perBox.len) : dec(line.footer?.perBox ?? 0, 9, 3) }] : []),
    // כתובת לייצוא (Stock.ExportAddr → ExportAdress): Ship To. 250 תווים
    ...(extras.shipTo ? [{ ...F.shipTo, text: fit(line.shipTo ?? "", F.shipTo.len, "left") }] : []),
    // סכום נוסף 2 כותרת = "מס' הזמנה פנימי": מספר הפקע של התעודה (internalOrders), רק כשהמתג דולק. אחרון ברשומה — כל שדה אחר נשאר באותם בתים
    ...(internal !== undefined ? [{ ...F.internalOrder, text: dec(internal, 9, 3) }] : []),
  ];
}

/** מה הסוכן בשרת מצא לשורה בהזמנת היצוא: שורה אחת חד־משמעית שהיתרה שלה מספיקה (baseId > 0), או למה לא (why) */
export type ExportBaseLink = { id: string; code: string; jobNo: string; baseId: number; baseLine: number; orderNo: number; why?: string };

const linkKey = (id: string, code: string, jobNo: string) => `${id}|${code.trim().toLowerCase()}|${jobNo.trim()}`;

/**
 * תעודת חו״ל: מצמיד לכל שורה את שורת הזמנת היצוא שנמצאה לה, ואת מספר ההזמנה. בלי התאמה חד־משמעית השורה נשארת בלי קישור (baseMoveId 0): לא מנחשים.
 * אסמכתא 2 (orderRef) של שורה מקושרת היא מספר הזמנת היצוא כש־fields.refFromExportOrder דולק; שורה שלא קושרה שומרת על orderRef כמו שהוא, ולעולם לא
 * נעשית מספר פקע. תעודה מקומית ושורת חומר עזר לא נוגעים בהן.
 */
export function applyExportLinks(noteId: string, lines: HashLine[], links: ExportBaseLink[], fields: { refFromExportOrder: boolean } = EXPORT_FIELDS): HashLine[] {
  const byKey = new Map(links.filter((l) => Number(l.baseId) > 0).map((l) => [linkKey(l.id, l.code, l.jobNo), l]));
  return lines.map((line) => {
    if (!isForeign(line) || line.aux) return line;
    const hit = byKey.get(linkKey(noteId, line.itemCode, line.jobNo));
    if (!hit) return line;
    const orderNo = Math.max(0, Math.trunc(Number(hit.orderNo) || 0));
    const linked: HashLine = { ...line, baseMoveId: Math.trunc(Number(hit.baseId)), baseLineNo: Math.max(0, Math.trunc(Number(hit.baseLine) || 0)), exportOrderNo: orderNo };
    return fields.refFromExportOrder && orderNo > 0 ? { ...linked, orderRef: orderNo } : linked;
  });
}

/** יחידת המידה שנכתבת בכל שורת תנועה (שורה 29). פריט שהקליטה פותחת בעצמה (items_auto_open) מקבל אותה */
export const MOVE_UNIT = "יח";

export function buildHashMove(lines: HashLine[], iso: string): { doc: string; prm: string } {
  if (lines.some((line) => isForeign(line) !== isForeign(lines[0]!))) throw new Error("תעודות חו״ל ותעודות מקומיות לא באותו קובץ");
  const extras = extrasOf(lines);
  // שורה 51 רק כשלשורה כלשהי בקובץ יש "מס' הזמנה פנימי" (hashLinesFor, כשהמתג דולק). PRM אחד לקובץ: או בכל הרשומות או באף אחת
  const withInternal = lines.some((line) => line.internalOrder !== undefined);
  const internal = internalOrders(lines);
  const layout = slots(lines[0] ?? emptyLine(), iso, extras, withInternal ? 0 : undefined);
  let pos = 1;
  const prm = Array.from({ length: 87 }, () => "0  0");
  // כל שדה ב־PRM: מיקום התחלה ומיקום סוף (לא אורך). חשבשבת עוצרת על "16 9" ב"חפיפת שדות 1-15, 16-9" (קליטה ראשונה, 29.10.2026)
  for (const field of layout) {
    prm[field.row - 1] = `${pos} ${pos + field.len - 1}`;
    pos += field.len;
  }
  prm[0] = String(pos - 1);
  const doc = (lines.length ? lines : [emptyLine()]).map((line) => slots(line, iso, extras, withInternal ? (internal.get(line.docNo) ?? 0) : undefined).map((field) => field.text).join(""));
  return { doc: `${doc.join("\r\n")}\r\n`, prm: `${prm.join("\r\n")}\r\n` };
}

/** buildHashMove, אבל מחיר יצוא שלא נכנס לשורה 24 מחזיר null (המסך / ההנפקה לא נופלים; השליחה נעצרת בבדיקה, hash-guard) */
export function tryBuildHashMove(lines: HashLine[], iso: string): { doc: string; prm: string } | null {
  try {
    return buildHashMove(lines, iso);
  } catch (error) {
    if (error instanceof PriceDoesNotFit) return null;
    throw error;
  }
}

function emptyLine(): HashLine {
  return {
    customerKey: "",
    customerName: "",
    address: "",
    city: "",
    phone: "",
    email: "",
    contact: "",
    docNo: 0,
    orderRef: 0,
    customerOrder: "",
    date: "",
    details: "",
    itemCode: "",
    altKey: "",
    itemName: "",
    qty: 0,
    price: 0,
    jobNo: "",
    lineNo: 1,
  };
}

/**
 * אסמכתא 2 (נומרית, 9 ספרות): מספר הזמנת הלקוח של השורה — רק כשהוא מספר אחד ("PO-12345" → 12345, "5282").
 * טקסט עם כמה מספרים ("סוכנת ב מייל 6.10") — 0: הספרות שלו (610) אינן מספר הזמנה. הוא עובר במלואו ל"הזמנת לקוח:" (customerOrder).
 */
export function hashOrderRef(orderNo: string | null | undefined): number {
  const runs = String(orderNo ?? "").match(/\d+/g) ?? [];
  // מספר ארוך מ־9 ספרות (4500048562) לא נחתך לחצי מספר (450004856): 0, והמספר המלא ב"הזמנת לקוח:" (CTO 24.11, hash-fit מוסיף הערה)
  return runs.length === 1 && runs[0]!.length <= REF_DIGITS ? Number(runs[0]) : 0;
}

/**
 * מפתח חליפי לפריט: המבלט מתיאור הפריט, בכתיב של איש ה־IT לשעבר בחשבשבת — מבלט DOT כ־"Dot160789" ("מארז 150/150/40 - Dot160789");
 * מבלט עם אותיות (DGLW6583, MY123456) כמו שהוא; אין מבלט — ריק.
 */
export function hashDieKey(description: string): string {
  const die = dieInText(description);
  return /^\d+$/.test(die) ? `Dot${die}` : die;
}

/**
 * אסמכתא בחשבשבת: הספרות של מספר התעודה (26/M00012 → 2600012).
 * תעודה באנגלית (26/P00012) → 26100012: שנה, 1, מונה. בלי ה־1 היא הייתה מקבלת אותו מספר כמו 26/M00012.
 */
export function hashDocNumber(docNo: string): number {
  const p = /^(\d{2})\/P(\d+)$/.exec(docNo.trim());
  if (p) return Number(`${p[1]}1${p[2]!.padStart(5, "0")}`.slice(0, 9));
  // חיוב חומר עזר בלי תעודה (26/A00012) → 26200012: שנה, 2, מונה
  const a = /^(\d{2})\/A(\d+)$/.exec(docNo.trim());
  if (a) return Number(`${a[1]}2${a[2]!.padStart(5, "0")}`.slice(0, 9));
  const digits = docNo.replace(/\D/g, "").slice(0, 9);
  return Number(digits || "0");
}
