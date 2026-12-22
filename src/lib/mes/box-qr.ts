/**
 * תוכן ה־QR של תווית מיכל: הקוד ופרטי המיכל העיקריים, טקסט קריא (UTF-8) כדי שכל סורק טלפון יציג אותו בעברית.
 * בלי היסטוריית התנועות (בעלים, 26.10: "הברקוד מורכב מידי ולא ברור, לא ניתן לסריקה" — עם ההיסטוריה הקוד היה
 * 117×117 מודולים של 0.3 מ״מ, והמדפסת התרמית מרחה אותם): ההיסטוריה בשאילתא לפי הקוד.
 */
import QRCode from "qrcode";
import { fmtDateTime } from "@/lib/mes/rules/dates";

export type BoxQrInfo = {
  code: string;
  woNo: string;
  itemCode: string;
  description: string;
  customer: string;
  orderNo: string;
  qty: number;
  unitsPerBox: number;
  boxNo: number;
  boxCount: number;
  center: string;
  /** פרטי ההזמנה מהפתיחה */
  details: string;
  printedAt: string;
};

/**
 * גרסה 8 = 49×49 מודולים. עם 4 מודולים שוליים בריבוע של 36 מ״מ: 0.63 מ״מ (כ־7.5 נקודות ב־300dpi) למודול —
 * נסרק בטלפון גם מתווית תרמית. רמת תיקון M (15%): שריטה או קו חלש של ראש ההדפסה לא מפילים את הקוד.
 */
export const QR_MAX_VERSION = 8;
export const QR_LEVEL = "M" as const;
/** שוליים לבנים סביב הקוד, במודולים (התקן: 4) */
export const QR_QUIET = 4;
/** הריבוע של הקוד בתווית (box-label.tsx) */
export const QR_LABEL_MM = 36;

/** זמן תנועה לפי שעון המפעל: 01.10.2026 13:54 */
export function shortTime(raw: string): string {
  return fmtDateTime(raw);
}

/** השורות: 0 — עם זמן ההדפסה; 1 — רק מה שמזהה את המיכל (מק״ט ארוך מאוד). הלקוח לא נכנס: בעברית כל אות 2 בתים */
function lines(info: BoxQrInfo, cut: number): string[] {
  const keep = (text: string, n: number) => text.replace(/\s+/g, " ").trim().slice(0, n);
  return [
    `קוד: ${info.code}`,
    `פקע: ${info.woNo} | מק״ט: ${keep(info.itemCode, cut < 1 ? 40 : 20)}`,
    `כמות: ${info.qty} | מיכל ${info.boxNo}/${info.boxCount} | ${info.unitsPerBox} יח׳ במיכל`,
    ...(cut < 1 ? [`הודפס: ${info.printedAt}`] : []),
  ];
}

/** הקוד נכנס לגרסה 8 (תווית מיכל ושלט משטח) */
export function qrFits(text: string): boolean {
  try {
    return QRCode.create(text, { errorCorrectionLevel: QR_LEVEL }).version <= QR_MAX_VERSION;
  } catch {
    return false;
  }
}

/** הטקסט לקוד: קצר וקבוע — התיאור, הפרטים וההזמנה כתובים בתווית עצמה */
export function boxQrText(info: BoxQrInfo): string {
  const text = lines(info, 0).join("\n");
  return qrFits(text) ? text : lines(info, 1).join("\n");
}

/** גודל מודול בתווית, במ״מ (עם השוליים) */
export function qrModuleMm(text: string): number {
  return QR_LABEL_MM / (qrRows(text).length + QR_QUIET * 2);
}

/** מטריצת הקוד: מחרוזת "0"/"1" לכל שורה. משמשת את המסך ואת קובץ הרסטר של המדפסת. */
export function qrRows(text: string): string[] {
  const qr = QRCode.create(text, { errorCorrectionLevel: QR_LEVEL });
  const size = qr.modules.size;
  const rows: string[] = [];
  for (let y = 0; y < size; y++) {
    let row = "";
    for (let x = 0; x < size; x++) row += qr.modules.get(y, x) ? "1" : "0";
    rows.push(row);
  }
  return rows;
}
