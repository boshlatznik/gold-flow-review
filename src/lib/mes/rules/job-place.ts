/**
 * איפה הפקעות של הזמנה עכשיו, ולאן מובילים אליהן (בעלים 3.11.2026, 26/00028: "הפקע אינה נמצאת במסך הפתיחה למרות שנפתחה").
 * פקע שעברה לשחרור יורדת ממסך הפתיחה (בעלים 2.11: לא באותו זמן בשני המסכים), אז כפתור בחלון ההזמנה לא יכול להוביל תמיד לשם.
 * מסך השחרור פתוח רק לייצור ולבעלים (rules/roles.ts). מי שאין לו אותו מקבל את כרטיס הפקע, הפתוח לכל מנהל (canRelease).
 */
import { SIDE_B_MARK } from "./two-sided";

export type OrderJobsLine = { jobNo: string; itemCode: string; woId: string; woStatus: string; draftComboId: string; inLiveCombo: boolean; aux: boolean; cancelled: boolean };
export type JobLink = { label: string; to: "/open" | "/release" | "/lookup"; search: Record<string, string> };

const noJob = (line: OrderJobsLine) => !line.woStatus || line.woStatus === "cancelled";

/** אותו כלל כמו listOpenOrders (הבדיקה משווה ביניהם): שורה בלי פקע ולא באיחוד. איחוד, גם שלא שוחרר, הוא במסך השחרור (בעלים 4.11) */
const waitsOnOpen = (line: OrderJobsLine) => !line.draftComboId && !line.inLiveCombo && noJob(line);

/** הכפתור בחלון ההזמנה. null: אין לאן (רק חומר עזר, או שהכל בוטל ואין פקע) */
export function orderJobsLink(order: { orderNo: string; orderCode: string; archived: boolean; items: OrderJobsLine[] }, canRelease: boolean): JobLink | null {
  // שורה שבוטלה ועדיין יש לה פקע: הפקע נשארת, ויש לאן ללכת. צד ב׳ בלי פקע פעילה לא ממתין בשום מקום: הוא נפתח יחד עם צד א׳
  const lines = order.items.filter((line) => !line.aux && line.jobNo && !(noJob(line) && (line.cancelled || line.itemCode.includes(SIDE_B_MARK))));
  if (!lines.length) return null;
  const one = lines.length === 1;
  if (!order.archived && lines.every(waitsOnOpen)) {
    return { label: one ? "לפקע במסך הפתיחה" : "לפקעות במסך הפתיחה", to: "/open", search: { jobs: lines.map((line) => line.jobNo).join(","), q: order.orderNo || order.orderCode } };
  }
  // הזמנה בארכיון לא מוצגת במסך השחרור
  if (canRelease && !order.archived && lines.every((line) => line.draftComboId || line.woStatus === "draft")) {
    return { label: one ? "לפקע במסך השחרור" : "לפקעות במסך השחרור", to: "/release", search: { wo: lines[0]!.draftComboId || lines[0]!.woId } };
  }
  if (one && lines[0]!.woId) return { label: "לכרטיס הפקע", to: "/lookup", search: { wo: lines[0]!.woId } };
  // מעורב: הרשימה בשאילתא מראה איפה כל פקע
  return { label: "לפקעות של ההזמנה", to: "/lookup", search: { orderNo: order.orderCode } };
}

/** פקע שלא ממתינה במסך הפתיחה: מה לומר עליה, ואיך מגיעים אליה */
export function jobElsewhere(row: { id: string; woNo: string; status: string; draftCombo?: string }, canRelease: boolean): { text: string; link: JobLink | null } {
  const card: JobLink = { label: "לכרטיס הפקע", to: "/lookup", search: { wo: row.id } };
  if (row.draftCombo) return { text: `פקע ${row.woNo} באיחוד, במסך השחרור`, link: canRelease ? { label: "למסך השחרור", to: "/release", search: { wo: row.draftCombo } } : card };
  if (row.status === "draft") return { text: `פקע ${row.woNo} כבר במסך השחרור`, link: canRelease ? { label: "למסך השחרור", to: "/release", search: { wo: row.id } } : card };
  if (row.status === "released") return { text: `פקע ${row.woNo} כבר ברצפה`, link: card };
  if (row.status === "held") return { text: `פקע ${row.woNo} ממתינה לפיצול`, link: card };
  if (row.status === "done") return { text: `פקע ${row.woNo} הסתיימה`, link: card };
  return { text: `פקע ${row.woNo} בוטלה`, link: null };
}

/** מתוצאות החיפוש: הפקעות שביקשו ולא ממתינות כאן, כולן. בלי בקשה מפורשת (חיפוש שהוקלד): מה שלא ממתין, עד חמש, ועוד קישור לשאילתא */
export function elsewhereRows<T extends { woNo: string; status: string }>(found: T[], asked: string[]): T[] {
  const moved = found.filter((row) => row.status !== "open");
  return asked.length ? moved.filter((row) => asked.includes(row.woNo)) : moved.slice(0, 5);
}
