/**
 * סף לתחנה תקועה, נלמד מהנתונים: כמה זמן סביר שתחנה בעבודה בלי להוציא משטח חדש.
 *
 * מדידה: בכל ריצה (מכניסה לתחנה ועד סיום), הזמן מתחילת הריצה עד המשטח הראשון, בין משטח למשטח,
 * ומהמשטח האחרון עד סיום הריצה. כל מרווח הוא דגימה של התחנה, בנפרד לעבודה קשה ולקלה.
 * הסף: אחוזון 90 של הדגימות מהחצי שנה האחרונה. מחושב מחדש בכל טעינה, אז הוא משתפר ככל שנאספים נתונים.
 * מעט מדי דגימות לתחנה ולקושי — לוקחים את כל הדגימות של התחנה; עדיין מעט — אין סף (לא ממציאים).
 *
 * לא עושה: לא קורא למסד (gantt-api.ts), לא מתריע ולא עוצר עבודה.
 */

/** כמה דגימות צריך לפני שסומכים על הסף */
export const MIN_SAMPLES = 8;
export const PERCENTILE = 0.9;
/** מרווח קצר מדקה הוא דיווח כפול, לא עבודה */
const MIN_GAP_MIN = 1;

/** המרווחים (בדקות) של ריצה אחת: מתחילתה עד המשטח הראשון, בין משטחים, ומהאחרון עד הסיום */
export function runGaps(startMs: number, outputsMs: number[], finishMs: number | null): number[] {
  const points = [startMs, ...outputsMs.filter((t) => t >= startMs && (finishMs === null || t <= finishMs)).sort((a, b) => a - b)];
  if (finishMs !== null && finishMs > points[points.length - 1]!) points.push(finishMs);
  const gaps: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const min = (points[i]! - points[i - 1]!) / 60_000;
    if (min >= MIN_GAP_MIN) gaps.push(min);
  }
  return gaps;
}

export function percentile(values: number[], p = PERCENTILE): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[at]!;
}

export type StallLimit = { minutes: number; samples: number; basis: "difficulty" | "station" };

export type StallSamples = Map<string, { hard: number[]; easy: number[] }>;

/** הסף לתחנה ולקושי. null כשאין מספיק נתונים */
export function stallLimit(samples: StallSamples, centerId: string, hard: boolean): StallLimit | null {
  const own = samples.get(centerId);
  if (!own) return null;
  const same = hard ? own.hard : own.easy;
  if (same.length >= MIN_SAMPLES) return { minutes: Math.round(percentile(same)), samples: same.length, basis: "difficulty" };
  const all = [...own.hard, ...own.easy];
  if (all.length >= MIN_SAMPLES) return { minutes: Math.round(percentile(all)), samples: all.length, basis: "station" };
  return null;
}

/** זמן בדקות (גאנט, תקיעה). בשעות — hoursText ב־rules/control */
export function minutesText(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} דק׳`;
  const h = minutes / 60;
  return `${h >= 10 ? Math.round(h) : Math.round(h * 10) / 10} שעות`;
}
