/**
 * MES Medical (ח.פ. 519000103, "PO 26-6161xx") — תוכנית הקליטה P2, 18.11.2026. כללים על הזמנה שכבר נקראה (normalize בלבד:
 * קובצי ה־PDF לא היו בפיתוח).
 *
 * • תאריך אספקה לכל שורה (בעלים D1, 26-616165: 1.1.27 / 1.7.27 / 1.3.27): כשלשורות תאריכים שונים, תאריך "ראש ההזמנה" ששווה
 *   לאחד מהם אינו תאריך של ההזמנה — הקורא לקח אותו מהשורה הראשונה. הוא יורד, כדי ששורה בלי תאריך לא תקבל תאריך של שורה אחרת
 *   (היא מקבלת פתיחה + 20 ימי עבודה), וכדי ש"תאריך מבוקש" של ההזמנה לא יהיה תאריך אחד לכולן. תאריכי השורות לא משתנים.
 * • Box + Stage: לפי התוכנית כל שורה היא פקע Box ועוד פקע Stage (במה) בלי מחיר. מה שמבדיל ביניהן, והאם לכל שורה יש Stage,
 *   כתוב רק במסמך — לא מפצלים שורות על ניחוש. שורת Stage שכבר נקראה כשורה נשארת כמו שהיא (גם בלי מחיר); כשאין אף שורה כזו,
 *   הערה למי שפותח את ההזמנה.
 *
 * לא עושה: לא מוסיף ולא מוחק שורות, לא נוגע במחירים, ופעולה חוזרת לא משנה שוב.
 */
import type { PulledOrder } from "@/lib/mes/po-read";
import { withNote } from "./family-lines";
import type { PoTemplate } from "./types";

export const MES_TAX_ID = "519000103";

const STAGE = /(?<![A-Za-z])stage(?![A-Za-z])|(?<![א-ת])במה(?![א-ת])|(?<![א-ת])במות(?![א-ת])/i;
export const MES_STAGE_NOTE = "MES: לכל שורת Box נפתחת גם פקע Stage (במה) בלי מחיר. במסמך לא נקראה שורת Stage — להוסיף ידנית את שורות ה־Stage שבהזמנה";

export function normalizeMes(input: PulledOrder): PulledOrder {
  let order = input;
  const dues = [...new Set(order.lines.map((l) => l.due).filter(Boolean))];
  if (dues.length > 1 && order.dueDate && dues.includes(order.dueDate)) order = { ...order, dueDate: "" };
  const stage = order.lines.some((l) => STAGE.test(`${l.itemCode} ${l.description} ${l.details}`));
  return order.lines.length && !stage ? withNote(order, MES_STAGE_NOTE) : order;
}

export const mesTemplate: PoTemplate = { id: "mes", name: "MES Medical", taxIds: [MES_TAX_ID], normalize: (order) => normalizeMes(order) };
