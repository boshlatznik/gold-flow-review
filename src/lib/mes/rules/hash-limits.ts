/**
 * מקור אחד לגבולות של קבצי הממשק של חשבשבת (CTO 24.11.2026, תוכנית A, סעיף 6): רוחב כל שדה לפי קובץ ושורה ב־PRM, גבולות המספרים,
 * טבלת הקידוד (Windows-1255) והפונקציות שמודדות טקסט כמו שהוא נכנס לקובץ. hashavshevet.ts (IMOVEIN) ו־hash-cards.ts (ITEMIN, HESHIN) בונים
 * את הרשומות מהרוחבים כאן; hash-fit.ts מתקן לפיהם לפני השליחה, hash-guard.ts עוצר רק מה שאי אפשר לשלוח, והמסכים והשרת מגבילים לפיהם בקליטה.
 *
 * המקור של המספרים: המבנה בקוד, שנבנה מהמפרט של H-ERP ("יבוא תנועות מלאי לחשבשבת H-ERP מקובץ טקסט", stockfromtext.pdf; תבניות heshin / itemin),
 * ונקלט בחשבשבת של המפעל (OT2016: תעודות מ־29.10, הזמנות רכש 15–16.11, תיקוני 23.11). _test/db/hash-layout.test.ts משווה כל רשומה למיקומים ב־PRM
 * בבתים. המבנה במאגר קובע אורכים בלבד, בלי רשימת תווים מותרים (נקרא בשרת 23.11): מה שמותר הוא מה שיש לו בית ב־Windows-1255.
 * טהור, בלי מסד ובלי יבוא כבד: גם המסך טוען את הקובץ.
 */

export type HashField = { readonly row: number; readonly len: number };

/** IMOVEIN (תנועות מלאי — תעודת משלוח): שורה ב־PRM ורוחב בתווים (= בתים) */
export const IMOVEIN = {
  customerKey: { row: 2, len: 15 },
  docNo: { row: 3, len: 9 },
  /** קוד בן 2 ספרות (21); בתעודת חו״ל 3 (135) */
  docType: { row: 4, len: 2 },
  exportDocType: { row: 4, len: 3 },
  customerName: { row: 5, len: 50 },
  address: { row: 6, len: 50 },
  city: { row: 7, len: 50 },
  /** אסמכתא 2: מספר בלבד */
  orderRef: { row: 8, len: 9 },
  date: { row: 9, len: 10 },
  valueDate: { row: 10, len: 10 },
  warehouse: { row: 12, len: 9 },
  details: { row: 13, len: 250 },
  vat: { row: 18, len: 5 },
  row19: { row: 19, len: 2 },
  /** מקומית: ש"ח. תעודת יצוא: מטבע ההזמנה ($), עם השער (21, 27) ומטבע / שער השערוך (73, 78) — Masofon2 דוחה מסמך יצוא במטבע המוביל (Stock.023, 25.11) */
  currency: { row: 20, len: 4 },
  /** תעודת יצוא: שער המסמך, 5.4 — של בנק ישראל ליום התעודה */
  rate: { row: 21, len: 10 },
  itemCode: { row: 22, len: 20 },
  /** 6 ספרות, נקודה, 3 ספרות */
  qty: { row: 23, len: 10 },
  /** כל הספרות שנכנסות ב־10 תווים (hashavshevet.ts hashPriceText, the owner 25.11); תעודת יצוא — 0 (row24Text) */
  price: { row: 24, len: 10 },
  lineCurrency: { row: 25, len: 4 },
  /** תעודת יצוא: שער השורה, 5.4 */
  lineRate: { row: 27, len: 10 },
  itemName: { row: 28, len: 100 },
  unit: { row: 29, len: 5 },
  /** מפתח חליפי: מספר המבלט */
  altKey: { row: 31, len: 20 },
  vatFree: { row: 34, len: 1 },
  phone: { row: 35, len: 30 },
  /** הערה נוספת 1 כותרת = "הזמנת לקוח:" */
  customerOrder: { row: 45, len: 50 },
  /**
   * סכום נוסף 2 כותרת (9.3) = "מס' הזמנה פנימי" בחברה של המפעל (לשונית "נתונים נוספים"; the owner 25.11): מספר הפקע. שדה כותרת — חשבשבת קוראת אותו
   * מהרשומה הראשונה של התעודה, ולכן בכל רשומה של התעודה אותו מספר (hashavshevet.ts buildHashMove). בסוף הרשומה, כדי שאף שדה אחר לא יזוז.
   * רק כש־HASH_INTERNAL_ORDER=1 (hash-guard internalOrderOn): הקליטה האוטומטית קוראת עד שהסוכן מעתיק את ה־PRM שלנו את H:\rep\imovein.prm הישן (854)
   */
  internalOrder: { row: 51, len: 13 },
  /** תעודת חו״ל בלבד, רק כשיש מה לשלוח (hashavshevet.ts extrasOf): המשקל — Stock.ExtraText2 */
  weight: { row: 46, len: 50 },
  /** תעודת חו״ל: Inco Terms — Stock.ExtraText3 ("הערה נוספת 3 כותרת") */
  incoterms: { row: 47, len: 50 },
  /** תעודת חו״ל: No. of Pallets — Stock.ExtraText5 */
  pallets: { row: 49, len: 50 },
  lineNo: { row: 54, len: 9 },
  /** תעודת חו״ל: הקישור לשורת הזמנת היצוא — מספר השורה בבסיס (55) ומזהה תנועת הבסיס (61) */
  baseLineNo: { row: 55, len: 9 },
  baseMoveId: { row: 61, len: 9 },
  email: { row: 62, len: 50 },
  contact: { row: 66, len: 50 },
  /** פרטים בתנועה (עמודת "פרטים" בשורת המסמך): ה"פרטים" של השורה ב־GOLD FLOW, כמו בתעודה (the owner 25.11). עד 25.11 נכתב כאן מספר הפקע */
  lineDetails: { row: 71, len: 20 },
  /** תעודת יצוא: מטבע השערוך (ש"ח, כמו במסמכי היצוא של גיל) והשער שלו, 1.3 */
  revalCurrency: { row: 73, len: 5 },
  revalRate: { row: 78, len: 5 },
  /** תעודת חו״ל: Ship To — Stock.ExportAddr */
  shipTo: { row: 74, len: 250 },
  /** תעודת חו״ל: Number of Boxes / Quantity per Box — Stock.ExtraNum1 / ExtraNum2, 9.3 */
  boxes: { row: 81, len: 13 },
  perBox: { row: 82, len: 13 },
} as const satisfies Record<string, HashField>;

/** ITEMIN (כרטיס פריט חדש) */
export const ITEMIN = {
  key: { row: 2, len: 20 },
  name: { row: 3, len: 100 },
  sortCode: { row: 5, len: 9 },
  unit: { row: 7, len: 5 },
} as const satisfies Record<string, HashField>;

/** HESHIN (כרטיס חשבון — לקוח חדש) */
export const HESHIN = {
  key: { row: 2, len: 15 },
  name: { row: 3, len: 50 },
  sortCode: { row: 4, len: 9 },
  phone: { row: 6, len: 30 },
  address: { row: 7, len: 50 },
  city: { row: 9, len: 20 },
  agent: { row: 27, len: 9 },
  /** עוסק מורשה: מספר זהות ישראלי בן 9 ספרות בלבד */
  vatNo: { row: 30, len: 9 },
  email: { row: 38, len: 50 },
  taxId: { row: 64, len: 11 },
} as const satisfies Record<string, HashField>;

/** כמות בשדה 6.3. הכמויות אצלנו שלמות (עמודות integer), ולכן עד 999,999 בשורה אחת; גדולה יותר מתפצלת לכמה שורות (hash-fit) */
export const QTY_MAX = 999_999.999;
export const QTY_LINE_MAX = 999_999;
/** מחיר ליחידה בשדה 6.3 */
export const PRICE_MAX = 999_999.999;
/**
 * רוחב שורה 24 (המחיר) עם הנקודה. מה שנכתב בה — hashavshevet.ts hashPriceText / row24Text בלבד (#185, the owner 25.11): כל הספרות שנכנסות ב־10
 * התווים, עיגול רגיל בספרה האחרונה, בלי שדה הנחה; תעודת יצוא — 0. אין כאן חישוב מחיר נוסף
 */
export const PRICE_FIELD_LEN = 10;
/** שער מטבע ההזמנה: ספרה אחת לפני הנקודה (שורה 78, 1.3). תעודת יצוא בלי שער, או בשער גדול מזה, נעצרת בכל מצב (hash-guard, hard) */
export const RATE_MAX = 9.999;
/** מספר מסמך ואסמכתא 2: 9 ספרות */
export const DOC_NO_MAX = 999_999_999;
export const REF_DIGITS = 9;

/** תווים שאינם עברית ואינם ASCII, ואיך הם נכתבים ב־Windows-1255 (cp1255). ניקוד וטעמים (0xC0–0xD3) לא נכתבים: מוסרים */
export const CP1255_EXTRA: Record<number, number> = {
  0x20ac: 0x80, // €
  0x201a: 0x82, // ‚
  0x0192: 0x83, // ƒ
  0x201e: 0x84, // „
  0x2026: 0x85, // …
  0x2020: 0x86, // †
  0x2021: 0x87, // ‡
  0x02c6: 0x88, // ˆ
  0x2030: 0x89, // ‰
  0x2039: 0x8b, // ‹
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x02dc: 0x98, // ˜
  0x2122: 0x99, // ™
  0x203a: 0x9b, // ›
  0x00a0: 0x20, // רווח קשיח: רווח רגיל
  0x00a1: 0xa1,
  0x00a2: 0xa2,
  0x00a3: 0xa3,
  0x20aa: 0xa4, // ₪
  0x00a5: 0xa5,
  0x00a6: 0xa6,
  0x00a7: 0xa7,
  0x00a8: 0xa8,
  0x00a9: 0xa9,
  0x00d7: 0xaa, // ×
  0x00ab: 0xab,
  0x00ac: 0xac,
  0x00ae: 0xae,
  0x00af: 0xaf,
  0x00b0: 0xb0, // °
  0x00b1: 0xb1, // ±
  0x00b2: 0xb2,
  0x00b3: 0xb3,
  0x00b4: 0xb4,
  0x00b5: 0xb5,
  0x00b6: 0xb6,
  0x00b7: 0xb7, // ·
  0x00b8: 0xb8,
  0x00b9: 0xb9,
  0x00f7: 0xba, // ÷
  0x00bb: 0xbb,
  0x00bc: 0xbc,
  0x00bd: 0xbd,
  0x00be: 0xbe,
  0x00bf: 0xbf,
  0x05f0: 0xd4, // װ
  0x05f1: 0xd5, // ױ
  0x05f2: 0xd6, // ײ
  0x05be: 0x2d, // מקף עברי ־ → -
  0x05f3: 0x27, // גרש ׳ → '
  0x05f4: 0x22, // גרשיים ״ → "
  0x200e: 0xfd,
  0x200f: 0xfe,
};

/** ניקוד וטעמים: אין להם בית בקובץ, ולכן הם מוסרים (לא הופכים לרווח) */
const isPoint = (code: number) => code >= 0x05b0 && code <= 0x05c7 && !(code in CP1255_EXTRA);
/**
 * סימנים שלא נראים: כיווניות (LRM/RLM, הטבעות ובידודים), רוחב אפס, מקף רך, BOM. הם מגיעים עם טקסט שהועתק מ־PDF או מחשבשבת, ובתוך מק״ט הם עושים
 * פריט אחר מאותו מק״ט שנראה זהה. מוסרים מכל שדה
 */
export const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/** תו בקרה (C0, DEL, C1): בקובץ ברוחב קבוע הוא היה נכתב כמו שהוא. טאב ושורה חדשה — גם הם רווח */
const isControl = (code: number) => code < 0x20 || (code >= 0x7f && code <= 0x9f);

/** בלי הסימנים שלא נראים, ותווי בקרה הופכים לרווח */
export function stripInvisible(value: string): string {
  let out = "";
  for (const ch of String(value ?? "").replace(INVISIBLE, "")) out += isControl(ch.codePointAt(0) ?? 0x20) ? " " : ch;
  return out;
}

export function clean(value: string): string {
  return stripInvisible(value).replace(/[\r\n\t]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * הטקסט כמו שהוא נכנס לקובץ: תו אחד = בית אחד. ניקוד וטעמים מוסרים; כל תו אחר שאין לו בית ב־Windows-1255 הופך לרווח אחד. slice / padEnd
 * סופרים יחידות UTF-16, ולכן חותכים ומרפדים אחרי הנרמול (hotfix-2, 23.11: תיאור עם ניקוד או אימוג'י הזיז את כל השדות שאחריו)
 */
export function fileText(value: string): string {
  let out = "";
  for (const ch of clean(value)) {
    const code = ch.codePointAt(0) ?? 0x20;
    if (isPoint(code)) continue;
    out += code < 128 || (code >= 0x05d0 && code <= 0x05ea) || code in CP1255_EXTRA ? ch : " ";
  }
  return out;
}

/** אורך הטקסט בקובץ (בבתים) */
export const fileLength = (value: string): number => fileText(value).length;

/** התווים שלא עוברים לקובץ (הופכים בו לרווח), כל אחד פעם אחת */
export function lostChars(value: string): string[] {
  const out: string[] = [];
  for (const ch of clean(value)) {
    const code = ch.codePointAt(0) ?? 0x20;
    if (isPoint(code) || code < 128 || (code >= 0x05d0 && code <= 0x05ea) || code in CP1255_EXTRA) continue;
    if (!out.includes(ch)) out.push(ch);
  }
  return out;
}

/** Windows-1255: הבתים של טקסט שכבר עבר את fileText (או של רשומה שלמה עם CRLF) */
export function encode1255(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0x20;
    if (code < 128) bytes.push(code);
    else if (code >= 0x05d0 && code <= 0x05ea) bytes.push(0xe0 + (code - 0x05d0));
    else if (isPoint(code)) continue; // ניקוד וטעמים: מוסרים, לא הופכים לרווח
    else if (code in CP1255_EXTRA) bytes.push(CP1255_EXTRA[code] as number);
    else bytes.push(0x20);
  }
  return Uint8Array.from(bytes);
}

/**
 * חיתוך בטוח לשדה: הטקסט כמו שהוא בקובץ, עד len תווים, בגבול מילה כשיש רווח ב־40% האחרונים של השדה (אחרת חיתוך במקום), בלי רווח בסוף.
 * תו אחד = בית אחד, כך ששום שדה שאחריו לא זז
 */
export function safeCut(value: string, len: number): string {
  const text = fileText(value);
  if (text.length <= len) return text;
  const cut = text.slice(0, len);
  const space = cut.lastIndexOf(" ");
  return (space >= Math.floor(len * 0.6) ? cut.slice(0, space) : cut).trimEnd();
}

/** תחילת כל הערה על מה שתוקן בדרך לחשבשבת (rules/hash-fit): כך היא נפרדת ממה שעוצר במה שנשמר על התעודה (hash-zero-price splitGuardText) */
export const FIXED_PREFIX = "תוקן לחשבשבת: ";

/** מה שנשמר בשורת הזמנה בלי מק״ט (openPurchaseOrder, updateOpenedOrder, convertQuote) */
export const NO_ITEM = "—";

/** אין מק״ט: ריק, "—" שלנו, או אפסים בלבד (חשבשבת דוחה; Stock.0xx) */
export function isNoItemCode(code: string): boolean {
  const c = clean(code);
  return !c || c === NO_ITEM || /^0+$/.test(c);
}

export type KeyIssue = "" | "empty" | "long" | "chars";

/**
 * מפתח שאסור לחתוך או לשנות: מק״ט (20) או מס׳ לקוח (15). ריק, ארוך מהשדה (חיתוך = פריט / חשבון אחר), או תו שאין לו בית בקובץ (רווח במקומו =
 * מפתח אחר). הסימנים שלא נראים כבר לא נחשבים: הם מוסרים
 */
export function keyIssue(kind: "itemCode" | "customerKey", value: string): KeyIssue {
  const v = clean(value);
  if (kind === "itemCode" ? isNoItemCode(v) : !v || /^0+$/.test(v)) return "empty";
  if (lostChars(v).length) return "chars";
  if (fileLength(v) > (kind === "itemCode" ? IMOVEIN.itemCode.len : IMOVEIN.customerKey.len)) return "long";
  return "";
}

/** המחיר המדויק כטקסט פשוט, בלי חזקה ובלי מפריד אלפים (priceFitsRow24 והנוסח של PriceDoesNotFit; לא מה שנכתב בשורה 24) */
export function plainPrice(price: number): string {
  const n = Math.abs(Number.isFinite(price) ? price : 0);
  const text = String(n);
  const m = /^(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!m) return text;
  const digits = `${m[1]}${m[2] ?? ""}`;
  const point = m[1]!.length + Number(m[3]);
  const out = point <= 0 ? `0.${"0".repeat(-point)}${digits}` : point >= digits.length ? `${digits}${"0".repeat(point - digits.length)}` : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return out.includes(".") ? out.replace(/0+$/, "").replace(/\.$/, "") : out;
}

export type PriceIssue = "" | "negative" | "max";

/**
 * מחיר ליחידה שאי אפשר לכתוב בקובץ: שלילי או מעל 999,999.999. 0 וחסר אינם בעיה: יוצאים ב־0. מחיר עם הרבה ספרות אחרי הנקודה אינו בעיה:
 * שורה 24 מקבלת את כל הספרות שנכנסות בה (hashPriceText, #185), ותעודת יצוא יוצאת במחיר 0 (the owner 24.11 23:31)
 */
export function priceIssue(price: number): PriceIssue {
  if (!Number.isFinite(price) || price < 0) return "negative";
  if (price > PRICE_MAX) return "max";
  return "";
}
