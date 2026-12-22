/**
 * שורת הזמנה בלי מחיר (CTO 24.11.2026; הבעלים 12:42: "every line with no price goes to Hashavshevet at price 0. Nothing is held for a missing price").
 * שורה שנפתחה בלי מחיר שווה 0 בכל סכום, ונשלחת לחשבשבת ב־0 (hashLinesFor: מחיר ריק = 0). כאן רק ההתראה: מי חסרה, ומה נכתב במשימה.
 *
 * המחיר הריק נשאר ריק במסד, ולא נכתב "0": העתקה מהצעה ממלאת מחיר רק בשדה ריק (copy.ts applyQuoteSpec), הצעות האיחוד ויומן הלמידה של
 * הקליטה רואים בריק "אין מחיר", ו־0 שהוקלד הוא מחיר אמיתי — שורה בחינם בכוונה, בלי התראה. טהור: בלי מסד, גם המסך טוען את הקובץ.
 */
import { heNum } from "@/lib/mes/catalog";
import { SIDE_B_MARK } from "./two-sided";

/** סוג המשימה (tasks.kind): מחיר חסר בהזמנה */
export const PRICE_TASK_KIND = "order_price";
/** אחרי שתעודה עם שורה כזו יצאה לחשבשבת במחיר 0: המשימה לא נסגרת מעצמה, גם כשהמחיר הושלם — מתקנים בחשבשבת וסוגרים ביד */
export const PRICE_TASK_SENT_KIND = "order_price_sent";
/** משימה אחת להזמנה (tasks.rule_id) */
export const priceTaskRule = (orderCode: string) => `order-price:${orderCode}`;
/** השורה ביומן המשימה שאומרת שתעודה כבר יצאה במחיר 0: נשמרת כשהטקסט נכתב מחדש */
export const SENT_AT_ZERO = "נשלחה לחשבשבת במחיר 0";

/** אין מחיר: לא הוקלד כלום, או מה שנשמר אינו מספר. 0 שהוקלד הוא מחיר */
export function noPrice(unitPrice: unknown): boolean {
  const text = String(unitPrice ?? "").trim().replace(",", ".");
  if (!text) return true;
  const n = Number(text);
  return !Number.isFinite(n) || n < 0;
}

export type PriceLine = { jobNo: string; itemCode: string; description: string; qty: number; unitPrice: string; aux: boolean; cancelled: boolean };

/** שורה שההתראה עליה: שורת ייצור (לא חומר עזר — הוא מחכה למחיר ולא מחויב; לא צד ב׳ — הוא לא מסופק), לא מבוטלת, בלי מחיר */
export const priceMissing = (line: Pick<PriceLine, "itemCode" | "unitPrice" | "aux" | "cancelled">): boolean =>
  !line.aux && !line.cancelled && !line.itemCode.includes(SIDE_B_MARK) && noPrice(line.unitPrice);

export const priceTaskTitle = (orderCode: string, customer: string) => `חסר מחיר בהזמנה ${orderCode} · ${customer}`;

const lineText = (l: Pick<PriceLine, "jobNo" | "itemCode" | "description" | "qty">) =>
  `• פקע ${l.jobNo} · ${[l.itemCode === "—" ? "" : l.itemCode, l.description].filter(Boolean).join(" ")} · ${heNum(l.qty)}`;

/** השורות "נשלחה לחשבשבת במחיר 0 …" מהטקסט הקודם של המשימה: הן נשארות כשהטקסט נכתב מחדש */
export function sentLines(description: string): string[] {
  return String(description ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith(SENT_AT_ZERO));
}

/**
 * הטקסט של המשימה. missing — השורות שעדיין בלי מחיר; sent — מה שכבר יצא לחשבשבת ב־0 (מהטקסט הקודם). בלי שורות חסרות ועם sent:
 * המחיר הושלם, ונשאר רק לתקן בחשבשבת
 */
export function priceTaskText(input: { missing: Pick<PriceLine, "jobNo" | "itemCode" | "description" | "qty">[]; openedBy: string; agent: string; sent: string[] }): string {
  const who = [input.openedBy ? `נפתחה ע״י ${input.openedBy}` : "", input.agent ? `סוכן: ${input.agent}` : ""].filter(Boolean).join(" · ");
  const parts = input.missing.length
    ? [
        "שורות בלי מחיר:",
        ...input.missing.map(lineText),
        "בלי מחיר השורה נשלחת לחשבשבת במחיר 0. משלימים את המחיר בחלון ההזמנה (שינוי הזמנה) לפני המשלוח; שורה בחינם — מקלידים 0.",
      ]
    : ["המחיר הושלם ב־GOLD FLOW. התעודה כבר בחשבשבת במחיר 0: מתקנים את המחיר שם (בחשבונית), וסוגרים את המשימה."];
  return [...parts, ...(who ? [who] : []), ...input.sent].join("\n");
}

/** השורה שנוספת למשימה כשתעודה יוצאת לחשבשבת עם שורה בלי מחיר */
export const sentLine = (docNo: string, jobNos: string[]) => `${SENT_AT_ZERO} בתעודה ${docNo} (פקע ${jobNos.join(", ")}) — לתקן את המחיר גם בחשבשבת.`;
