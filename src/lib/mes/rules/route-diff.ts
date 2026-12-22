/**
 * שינוי ניתוב לפקע ברצפה (בעלים 23.11: "שינוי ניתוב החדש לא נותן להוסיף או להסיר תחנות - צריך לקחת את שינוי הניתוב הישן
 * ולבצע פונקציונליות מעורבת"): מה נשאר, מה נוסף ומה יוצא, בין השלבים שהפקע עוד לא עברה לבין הסדר החדש.
 *
 * שלב שנשאר שומר את השורה שלו (הריצות, הסטאפ, הסימונים ומקום בתור), ולכן מתאימים כמה שיותר שלבים לפי הסדר
 * (תת־הסדרה המשותפת הארוכה ביותר). שלב שלא הותאם יוצא; תחנה בסדר החדש שלא הותאמה נוספת.
 *
 * לא עושה: לא כותב (api/route-floor.ts) ולא מחליט מה נעול (rules/route-lock.ts).
 */

export type RouteRow = { id: string; centerId: string };

export type RouteDiff = {
  /** לכל מקום בסדר החדש: השורה הקיימת שנשארת בו, או null לשלב חדש */
  rows: (string | null)[];
  /** שורות שיוצאות מהניתוב */
  removed: string[];
};

/** התאמה לפי הסדר: כמה שיותר שלבים קיימים נשארים, באותו סדר ביניהם */
export function diffRoute(old: RouteRow[], next: string[]): RouteDiff {
  const n = old.length;
  const m = next.length;
  // len[i][j] = האורך של ההתאמה הטובה ביותר בין old[i..] לבין next[j..]
  const len: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i]![j] = old[i]!.centerId === next[j] ? len[i + 1]![j + 1]! + 1 : Math.max(len[i + 1]![j]!, len[i]![j + 1]!);
    }
  }
  const rows: (string | null)[] = new Array<string | null>(m).fill(null);
  const kept = new Set<string>();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (old[i]!.centerId === next[j]) {
      rows[j] = old[i]!.id;
      kept.add(old[i]!.id);
      i++;
      j++;
    } else if (len[i]![j + 1]! >= len[i + 1]![j]!) j++; // שוויון: השלב הקיים המוקדם (התחנה הנוכחית) נשאר
    else i++;
  }
  return { rows, removed: old.filter((r) => !kept.has(r.id)).map((r) => r.id) };
}

/**
 * איפה הפקע אחרי השינוי, כשהשלב שהיא בו (active) בתוך החלק שמשתנה:
 * נשארת — כשהשלב שלה נשאר ראשון; אחרת עוברת לשלב הראשון בסדר החדש (נוסף לפניו שלב, או שהשלב שלה יצא).
 */
export function staysAt(diff: RouteDiff, activeId: string): boolean {
  return diff.rows[0] === activeId;
}
