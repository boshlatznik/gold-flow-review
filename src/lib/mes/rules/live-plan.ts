/**
 * DISPATCH-V2 — שינוי בזמן אמת (the owner 1.12, דרך ה־CTO): בזמן שהמסלול רץ, הבעלים או הסדרן משנים סדר, מעבירים או מבטלים תחנות שעוד לא הגיעו
 * אליהן, והנהג מקבל את השינוי מיד ("המסלול עודכן", לפי truck_day_plans.revision). תחנה שהגיעו אליה או שהסתיימה — נעולה.
 * "חי" = סידור מאושר שהטלפון של הנהג כבר קיבל: שינוי בו נשאר מאושר (לא חוזר לטיוטה ולא מחכה לאישור מחדש). טהור.
 */
import type { PlanStop } from "./route-plan";

export const isLivePlan = (row: { status: string; received_at?: string | null; receivedAt?: string | null }) => row.status === "approved" && Boolean(row.received_at ?? row.receivedAt);

/** התחנות שהסתיימו: כל התעודות שבהן נמסרו, וכל המשימות נסגרו (מזהה לא ידוע = לא הסתיים) */
export function doneKeys(stops: Pick<PlanStop, "key" | "noteIds">[], closedIds: Set<string>): string[] {
  return stops.filter((s) => s.noteIds.length > 0 && s.noteIds.every((id) => closedIds.has(id))).map((s) => s.key);
}

/** סדר חדש לסידור חי: כל תחנה שהסתיימה נשארת במקום שלה. מחזיר את הסיבה כשאסור, אחרת null */
export function liveOrderProblem(oldKeys: string[], newKeys: string[], done: string[]): string | null {
  const locked = new Set(done);
  for (let i = 0; i < oldKeys.length; i++) {
    if (locked.has(oldKeys[i]!) && newKeys[i] !== oldKeys[i]) return "תחנה שהנהג כבר סיים נשארת במקום שלה. מזיזים רק תחנות שעוד לא הגיעו אליהן";
  }
  return null;
}

/** תחנה יוצאת מסידור חי (הוצאה, העברה, ביטול): נשארות שאר התחנות בסדר שלהן; תחנה שהסתיימה לא יוצאת */
export function dropFromLive(stops: PlanStop[], keepIds: Set<string>, done: string[]): PlanStop[] {
  const locked = new Set(done);
  return stops
    .map((s) => (locked.has(s.key) ? s : { ...s, noteIds: s.noteIds.filter((id) => keepIds.has(id)) }))
    .filter((s) => s.noteIds.length > 0);
}
