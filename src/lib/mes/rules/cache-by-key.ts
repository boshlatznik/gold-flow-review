/**
 * מטמון קצר בזיכרון של מופע השרת, לפי מפתח (ביצועים, בעלים 7.11: "Cache frequently accessed data").
 * ערך שנקרא לפני פחות מ־ttlMs חוזר בלי לקרוא שוב. null (לא נמצא) לא נשמר: מי שעוד אין לו מפעל נקרא שוב בכל פעם.
 * שתי קריאות במקביל לאותו מפתח חולקות קריאה אחת. מוגבל ל־max מפתחות: הישן יוצא.
 * כל מופע שרת (Vercel) מחזיק מטמון משלו — לא צריך שיתוף: הנתונים נקראים שוב תוך ttlMs.
 */
export function cacheByKey<T>(load: (key: string) => Promise<T | null>, ttlMs: number, opts: { max?: number; clock?: () => number } = {}) {
  const max = opts.max ?? 500;
  const clock = opts.clock ?? (() => Date.now());
  const hits = new Map<string, { at: number; value: T }>();
  const pending = new Map<string, Promise<T | null>>();
  return async (key: string): Promise<T | null> => {
    const hit = hits.get(key);
    if (hit && clock() - hit.at < ttlMs) return hit.value;
    const running = pending.get(key);
    if (running) return running;
    const p = load(key)
      .then((value) => {
        if (value != null) {
          hits.delete(key);
          hits.set(key, { at: clock(), value });
          while (hits.size > max) hits.delete(hits.keys().next().value as string);
        } else hits.delete(key);
        return value;
      })
      .finally(() => pending.delete(key));
    pending.set(key, p);
    return p;
  };
}
