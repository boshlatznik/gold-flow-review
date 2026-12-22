/**
 * הדפסה בתחנה (מדבקות ושילוט) בלי SETUP ובלי ריצה — כדי שהעובדים יתרגלו:
 * מותר רק בתחנה שדורשת SETUP. אז קופץ "ממתי בעבודה", והתשובה נרשמת כאילו דווח SETUP באותה שעה.
 * קדם־דפוס (כפתור אחד), נייר (אינפורמטיבי) וממתין למשלוח — בלי SETUP, לא שואלים.
 */
import { kindOfCenter, type StageKind } from "@/lib/mes/catalog";

/**
 * כל הכללים כאן לפי סוג התחנה (catalog.ts StageKind), לא לפי המזהה. kind לא מועבר: הסוג של התחנה ברשימת המפעל בדפדפן, ואחרת של השלב המובנה
 * עם אותו מזהה. קוד שרת מעביר את הסוג של המפעל (plant-stages kindOfStage).
 */
const NO_SETUP: readonly StageKind[] = ["prepress", "info", "ship"];

export function needsSetup(centerId: string, kind: StageKind = kindOfCenter(centerId)): boolean {
  return Boolean(centerId) && !NO_SETUP.includes(kind);
}

/**
 * אריזה: אין בה מכונות ואין SETUP — רק דיווחים (בעלים 17.11: "באריזה אין מכונות - לא צריך SETUP וכו - רק דיווחים").
 * הדיווח הראשון (משטח, מדבקות, פחת, קידום) פותח לבד את העבודה על המכונה היחידה של התחנה, בלי לשאול "ממתי".
 * היא עדיין מדפיסה (needsSetup נשאר true: רשימת התחנות שמדפיסות בניהול)
 */
export function reportOnly(centerId: string, kind: StageKind = kindOfCenter(centerId)): boolean {
  return kind === "pack";
}

/**
 * ממתין למשלוח: לא עובדים בו על הפקע ולא סוגרים אותה בתחנה — המשטח יוצא בסריקה לתעודת משלוח
 * (בעלים 17.11, 190397C/3 נסגר ב"סיום שלב" כאילו נשלח למחסן: "לחסום גם אפשרות SETUP וכו"). משטח חדש עדיין אפשר (פקע ישנה שעומדת כולה במשלוח)
 */
export function shipWait(centerId: string, kind: StageKind = kindOfCenter(centerId)): boolean {
  return kind === "ship";
}
export const SHIP_WAIT_REFUSAL = "בממתין למשלוח אין SETUP ואין סיום שלב: המשטח יוצא בסריקה לתעודת משלוח";

/** שואלים "ממתי בעבודה" לפני הדפסה: תחנה שדורשת SETUP ואין עדיין דיווח (סטאפ / ריצה). באריזה — לא שואלים */
export function asksSinceWhen(centerId: string, hasRun: boolean, kind: StageKind = kindOfCenter(centerId)): boolean {
  return needsSetup(centerId, kind) && !reportOnly(centerId, kind) && !hasRun;
}

/** "ממתי בעבודה": לא בעתיד, ולא יותר מ־24 שעות אחורה */
export function sinceProblem(since: Date, now: Date = new Date()): string {
  if (Number.isNaN(since.getTime())) return "שעה לא תקינה";
  if (since.getTime() > now.getTime() + 60_000) return "השעה בעתיד";
  if (now.getTime() - since.getTime() > 24 * 3_600_000) return "יותר מ־24 שעות אחורה — דווחו SETUP רגיל";
  return "";
}

/**
 * הסליידר של "ממתי בעבודה" (בעלים 4.11.2026: "יהיה slider שישלוט על הזמנים זה יתן עד שעתיים לפני עד עכשיו"):
 * בקפיצות של 5 דקות: 25 עצירות, במרחק שאצבע תופסת בטלפון. כל הטווח בתוך מה שהשרת מקבל (sinceProblem). ברירת המחדל: שעה אחורה.
 */
export const SINCE_BACK_MAX = 120;
export const SINCE_STEP = 5;
export const SINCE_BACK_DEFAULT = 60;

const MINUTE = 60_000;

/** כמה דקות אחורה מ־now → הרגע, בלי שניות: מה שמוצג הוא מה שנשמר */
export function sinceAt(back: number, now: number): number {
  return Math.floor((now - back * MINUTE) / MINUTE) * MINUTE;
}

/** הרגע שנבחר כשהשעון ממשיך ללכת והחלון פתוח: נשאר כמו שהוא, עד שהוא יוצא מהטווח ונעצר בקצה. לעולם לא בעתיד */
export function sinceHeld(picked: number, now: number): number {
  return Math.min(Math.max(picked, sinceAt(SINCE_BACK_MAX, now)), now);
}

/** כמה דקות אחורה הרגע הזה */
export function sinceBack(at: number, now: number): number {
  return Math.max(0, Math.floor((now - at) / MINUTE));
}

/** מקום הסמן: 0 = שעתיים אחורה, SINCE_BACK_MAX = עכשיו. בין עצירות (השעון התקדם) — העצירה הקרובה */
export function sinceSlider(at: number, now: number): number {
  return SINCE_BACK_MAX - Math.min(SINCE_BACK_MAX, Math.round(sinceBack(at, now) / SINCE_STEP) * SINCE_STEP);
}
