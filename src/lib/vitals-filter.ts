/**
 * מה נספר בציון המהירות של Vercel (Speed Insights): ביקור של אדם שרואה את המסך.
 * חלון ממוזער לא מצייר, אז הציור הראשון נרשם אחרי דקות (נמדד 2.11: 55 שניות; בנתונים עד 159 שניות). בדיקות אוטומטיות רצות כך,
 * והן הורידו את הציון על זמנים שאף עובד לא חווה. משתמש שממזער חלון לא נפסל: אצלו הדפדפן מדווח "מוסתר".
 * `gf-no-vitals` בדפדפן: מחשב שאף אחד לא יושב מולו (GOLD-SERVER: בלי חיבור הוא מצייר פריים בשנייה).
 * לא מסתיר ביקור איטי של עובד אמיתי.
 */
type View = {
  navigator: { webdriver?: boolean };
  document: { visibilityState: string };
  screenX: number;
  screenY: number;
  localStorage: { getItem: (key: string) => string | null };
};

/** Windows מזיז חלון ממוזער ל־(‎-32000, ‎-32000) */
const MINIMIZED = -32000;

export function countsAsVisit(view: View): boolean {
  if (view.navigator.webdriver) return false;
  if (view.document.visibilityState === "visible" && view.screenX <= MINIMIZED && view.screenY <= MINIMIZED) return false;
  try {
    if (view.localStorage.getItem("gf-no-vitals")) return false;
  } catch {
    // אחסון חסום: נספר
  }
  return true;
}
