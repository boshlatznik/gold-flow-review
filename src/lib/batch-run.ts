/** לולאת לקוח שקוראת לשרת פריט־פריט (בדיקת מיילים, השוואת מודלים…): כפתור עצור, ואישור לפני שמתחילים. פונקציות טהורות — נבדקות ב־batch-run.test.ts */

/** מעל כמה פריטים האישור אומר במפורש שזו כמות גדולה */
export const BIG_BATCH = 20;

export type BatchStop = { current: boolean };

export type BatchResult = { done: number; total: number; stopped: boolean };

/**
 * רץ על הפריטים לפי הסדר. דגל העצירה נבדק לפני כל פריט: הפריט שכבר רץ מסתיים, ושום דבר אחריו לא נשלח.
 * onItem מחזיר false כדי להפסיק (למשל אחרי שגיאה שמונעת את הקריאה הבאה).
 */
export async function runBatch<T>(items: readonly T[], stop: BatchStop, onItem: (item: T, index: number) => Promise<boolean | void>): Promise<BatchResult> {
  let done = 0;
  for (const [i, item] of items.entries()) {
    if (stop.current) break;
    const keep = await onItem(item, i);
    done += 1;
    if (keep === false) break;
  }
  return { done, total: items.length, stopped: done < items.length };
}

/** האם צריך חלון אישור, ואיזה מפתח טקסט (batch.confirm / batch.confirmMany) */
export function batchConfirmKey(n: number): "batch.confirm" | "batch.confirmMany" {
  return n > BIG_BATCH ? "batch.confirmMany" : "batch.confirm";
}
