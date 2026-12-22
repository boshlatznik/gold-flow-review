/**
 * כפתור החזרה בהדר (Shell): לאן חוזרים.
 *
 * • onBack של המסך — מנצח תמיד.
 * • המסך שממנו באת בתוך האפליקציה (lib/nav/trail — עם הלשונית שהייתה פתוחה בו) — משתמש, 15.10.2026:
 *   מסך הבית → "אנשים" → חזרה = מסך הבית, לא תפריט הניהול.
 * • backTo — יעד קבוע של המסך, כשאין מאיפה באת: כניסה מקישור / כתובת. יעד שלא בתפקיד
 *   של המשתמש (למשל רצפת הייצור למנהל מכירות) — מסך הבית שלו, לא "המסך הזה לא בתפקיד שלך".
 * • בלי backTo — צעד אחורה בהיסטוריה, עם רשת ביטחון: אם הכתובת לא זזה תוך רגע, או שחזרנו למסך הכניסה —
 *   ליעד ברירת המחדל (רצפת הייצור, ואם לא בתפקיד — מסך הבית).
 *
 * לחיצה ראשונה — הפעולה האחרונה; כל לחיצה נוספת — מסך אחד למטה בהיררכיה (בעלים 3.11.2026): Shell מרוקן את המסלול
 * בכל לחיצה, ולכן בלחיצה הבאה אין "מאיפה באת" והיעד הוא backTo של המסך.
 *
 * לא עושה: לא מחליט אם הכפתור מוצג — showsBack.
 */

export type BackPlan = "custom" | "came" | "target" | "history" | "none";

/** הכפתור מוצג רק כשיש לאן לחזור: יעד קבוע, או טיפול משלו */
export const showsBack = (o: { backTo?: string; onBack?: unknown }) => Boolean(o.backTo || o.onBack);

export function backPlan(o: { onBack?: unknown; cameFrom?: string | null; backTo?: string; canGoBack: boolean }): BackPlan {
  if (o.onBack) return "custom";
  if (o.cameFrom) return "came";
  if (o.backTo) return "target";
  if (o.canGoBack) return "history";
  return "none";
}

/** הכתובת בפועל של יעד עם פרמטרים ("/queue/$centerId" → "/queue/die") — לבדיקת התפקיד */
export function resolvePath(to: string, params?: Record<string, string>): string {
  return to.replace(/\$([A-Za-z_]\w*)/g, (_, name: string) => encodeURIComponent(params?.[name] ?? ""));
}

/** מסכים מחוץ לאפליקציה: לא חוזרים אליהם בכפתור החזרה */
const OUTSIDE = /^\/(login|reset-password)(\/|$)/;

/** צעד אחורה בהיסטוריה; אם הכתובת לא השתנתה תוך waitMs, או שהגענו למסך הכניסה — fallback */
export function backWithFallback(o: {
  back: () => void;
  href: () => string;
  path: () => string;
  fallback: () => void;
  waitMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
}): void {
  const before = o.href();
  o.back();
  (o.schedule ?? setTimeout)(() => {
    if (o.href() === before || OUTSIDE.test(o.path())) o.fallback();
  }, o.waitMs ?? 400);
}
