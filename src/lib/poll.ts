/**
 * רענון מסך כל כמה שניות — רק כשהמסך באמת מוצג.
 *
 * לשונית ברקע, חלון ממוזער או מחשב נעול לא שואלים את השרת (14.10.2026: מסכים פתוחים ברקע שאלו כל 8 שניות
 * כל הלילה, ויחד עם סוכן ההדפסה המסד לא נרדם והמכסה החודשית נגמרה). כשהמסך חוזר להיות מוצג —
 * טעינה מיד, ואז שוב כל ms.
 *
 * מחזיר פונקציה שעוצרת את הרענון (ל־useEffect).
 */
type Doc = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
type Timers = { setInterval: (fn: () => void, ms: number) => number; clearInterval: (id: number) => void };

/** מפרט 06 (Neon egress): לא פחות מ־30 שניות בין שתי טעינות של מסך — כל רענון הוא קריאה לשרת ותעבורה מהמסד, גם אם מי שקרא ביקש פחות */
export const MIN_POLL_MS = 30_000;

export function startPolling(load: () => void, ms: number, doc: Doc = document, timers: Timers = window): () => void {
  ms = Math.max(ms, MIN_POLL_MS);
  let timer: number | null = null;
  const tick = () => {
    if (doc.visibilityState === "visible") load();
  };
  const onVisibility = () => {
    if (doc.visibilityState === "visible") load();
  };
  load();
  timer = timers.setInterval(tick, ms);
  doc.addEventListener("visibilitychange", onVisibility);
  return () => {
    if (timer !== null) timers.clearInterval(timer);
    doc.removeEventListener("visibilitychange", onVisibility);
  };
}

/** מסכי זמן אמת (/live, /live/תחנה): כל 30 שניות (מפרט 06; היה 20, ולפניו 8): כל רענון הוא קריאה לשרת (ביצועים, בעלים 7.11) */
export const LIVE_POLL_MS = 30_000;
