/**
 * שלט משטח: מה נכנס לברקודים.
 * • QR — קצר (signQrText): היעד, פקע ומשטח, מק״ט, כמות ותאריך; סריקה בתחנה (jobFromScan) נכנסת מיד למשטח או לפקע.
 *   בלי כתובת אתר: גם בשלט בלי לוגו אין בברקוד פרט מזהה שלנו.
 * • Code 128 (קבוצה B) — מספר הפקע, לסורק ידני רגיל (קווי).
 *
 * לא עושה: לא מצייר (pallet-sign.tsx) ולא ניגש למסד.
 */
import { qrFits } from "@/lib/mes/box-qr";

/**
 * שדות שאפשר להסיר מהשלט (בעלים 15.11: "השלט יהיה מודולרי, כל פרמטר אפשר להסיר ב v"). נשמר להזמנה (orders.sign_hide),
 * וכל השלטים שלה יוצאים כך — גם שחזור. הכמות, מספר המשטח והברקודים נשארים תמיד: בלעדיהם אי אפשר לסרוק ולהעביר.
 * הלוגו ופרטי החברה — בחירה לכל משטח (with_logo), כמו קודם; ובנוסף לכל ההזמנה (בעלים 25.11: "חסר אפשרות להורדת הלוגו עליון ושורה
 * בתחתון אות הזהב"): "logo" מוריד את הלוגו למעלה, "company" את שורת אות הזהב למטה — וגם את הכתובת שלנו מה־QR (signBranded).
 */
export const SIGN_FIELDS = ["logo", "customer", "orderNo", "itemCode", "description", "lot", "company"] as const;
export type SignField = (typeof SIGN_FIELDS)[number];

export function parseSignHide(raw: string | null | undefined): SignField[] {
  const set = new Set(String(raw ?? "").split(",").map((s) => s.trim()));
  return SIGN_FIELDS.filter((f) => set.has(f));
}

export function signHideText(hide: readonly string[]): string {
  return SIGN_FIELDS.filter((f) => hide.includes(f)).join(",");
}

/** הלוגו למעלה: נבחר במשטח (with_logo) ולא הוסר בהזמנה */
export function signShowsLogo(slip: { withLogo: boolean; hide?: readonly string[] }): boolean {
  return slip.withLogo && !slip.hide?.includes("logo");
}

/** שורת אות הזהב למטה, והכתובת שלנו ב־QR: נבחר במשטח ולא הוסר בהזמנה */
export function signBranded(slip: { withLogo: boolean; hide?: readonly string[] }): boolean {
  return slip.withLogo && !slip.hide?.includes("company");
}

/** העתק: כל שחזור שלט, חוץ מההדפסה הראשונה של משטח שנרשם ממה שעומד במחסן (own_qty 0), שעוד לא יצא למדפסת */
export function signIsCopy(fresh: boolean, pallet?: { ownQty?: number | null; printerName?: string }): boolean {
  return !fresh && !(pallet?.ownQty === 0 && !pallet?.printerName);
}

export type SignData = {
  woNo: string;
  palletNo: string;
  qty: number;
  customer: string;
  itemCode: string;
  orderNo: string;
  description: string;
  lot: string;
  dest: string;
  from: string;
  date: string;
  /** תחנה סופית: "11 קרטונים × 100 = 1,050 (אחרון 50)" */
  cartons?: string;
};

/** תחנת היעד לפי הניתוב; מעבר למחסן (תחנה אחרונה / ממתין למשלוח) — בלי שם תחנה */
export function destStation(toCenter: string): string {
  const name = toCenter.trim();
  return !name || name === "מחסן" || name === "ממתין למשלוח" ? "" : name;
}

/**
 * הברקוד הרגיל (Code 128) של משטח: מספר המשטח — "245353/2". משטח בכתיב הישן ("245353/מ2") — בלי האות מ, שאין לה
 * קוד ב־Code 128; הסריקה מוצאת אותו גם כך. פקע בלי משטח — המספר כמו שהוא. (ה־QR — קצר, signQrText.)
 */
export function palletBarcode(woNo: string): string {
  return woNo.replace(/\/מ/g, "/");
}

/**
 * ה־QR של השלט: קצר וקבוע (בעלים 29.10, כמו בתווית המיכל — 0.41 מ״מ למודול לא נסרק במדפסת התרמית): הכותרת, היעד (מספר
 * המשטח: סריקה בתחנה נכנסת ישר לתת־הפק״ע — jobFromScan), פקע ומשטח, מק״ט וכמות, תאריך. הלקוח, התיאור, ההזמנה, הפרטים
 * והקרטונים כתובים בשלט עצמו. גרסה 8 לכל היותר (49×49) ברמה M: בריבוע של 30 מ״מ — 0.53 מ״מ למודול.
 * בעברית גם בשלט באנגלית: jobFromScan (rules/scan-code) מזהה את המילים "שילוט משטח", "יעד" ו"פקע" — תרגום כאן רק יחד איתו.
 */
export function signQrText(s: SignData): string {
  const keep = (v: string, n: number) => v.replace(/\s+/g, " ").trim().slice(0, n);
  const lines = (cut: number) =>
    [
      "שילוט משטח",
      ...(s.dest.trim() ? [`יעד: ${keep(s.dest, cut ? 24 : 40)}`] : []),
      `פקע: ${s.woNo}${s.palletNo ? ` | משטח: ${s.palletNo}` : ""}`,
      `${cut < 2 && s.itemCode.trim() ? `מק״ט: ${keep(s.itemCode, cut ? 20 : 40)} | ` : ""}כמות: ${s.qty}`,
      ...(cut < 2 && s.date.trim() ? [`תאריך: ${keep(s.date, 20)}`] : []),
    ].join("\n");
  for (const cut of [0, 1]) if (qrFits(lines(cut))) return lines(cut);
  return lines(2);
}

/** רוחבי הקווים והרווחים של Code 128 (6 רכיבים לכל תו, 7 לסיום), לפי הטבלה התקנית */
const PATTERNS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];
const START_B = 104;
const STOP = 106;

/**
 * Code 128B: רשימת רוחבים (במודולים) לסירוגין — קו, רווח, קו… מתחיל ומסתיים בקו.
 * תווים מחוץ ל־ASCII מודפס מוחלפים ברווח (מספרי פקע הם ספרות ואותיות לטיניות).
 */
export function code128(text: string): number[] {
  const values = [...text].map((ch) => {
    const code = ch.charCodeAt(0);
    return code >= 32 && code <= 126 ? code - 32 : 0;
  });
  const check = values.reduce((sum, v, i) => sum + v * (i + 1), START_B) % 103;
  return [START_B, ...values, check, STOP].flatMap((v) => [...PATTERNS[v]!].map(Number));
}
