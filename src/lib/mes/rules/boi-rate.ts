/**
 * השער היציג של בנק ישראל לתעודת חו״ל (בעלים 2.11.2026: "למה לא שער ביום החשבונית? מול בנק ישראל").
 *
 * התעודה יוצאת בשער האחרון שפורסם עד יום התעודה. בנק ישראל מפרסם בימי עסקים, אחר הצהריים: בסוף שבוע, בחג ובבוקר לפני הפרסום
 * זה השער של יום העסקים שלפני. במסמכי היצוא של איש ה־IT לשעבר אותו מקור, מעוגל (29.10.2026: 3.114, אצלו 3.11). טבלת Rates בחשבשבת נעצרה ב־2023.
 *
 * לא עושה: לא פונה לרשת (hash-sync.server.ts), ולא נוגע בחשבונית שאיש ה־IT לשעבר מפיק בחשבשבת.
 */
export type BoiRate = { date: string; rate: number };

export const boiRateUrl = (currency: string, from: string, to: string): string =>
  `https://edge.boi.gov.il/FusionEdgeServer/sdmx/v2/data/dataflow/BOI.STATISTICS/EXR/1.0/RER_${currency}_ILS?startperiod=${from}&endperiod=${to}&format=csv`;

/** התשובה של בנק ישראל: CSV עם שורת כותרת, התאריך ב־TIME_PERIOD והשער ב־OBS_VALUE. תשובה אחרת (דף שגיאה): אין שערים */
export function parseBoiRates(csv: string): BoiRate[] {
  const [head, ...rows] = csv.trim().split(/\r?\n/);
  const columns = (head ?? "").split(",");
  const dateAt = columns.indexOf("TIME_PERIOD");
  const rateAt = columns.indexOf("OBS_VALUE");
  if (dateAt < 0 || rateAt < 0) return [];
  return rows
    .map((row) => row.split(","))
    .map((cells) => ({ date: cells[dateAt] ?? "", rate: Number(cells[rateAt]) }))
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.rate > 0);
}

/** השער האחרון שפורסם עד היום הזה. לפני השער הראשון: אין */
export function rateOn(rates: BoiRate[], date: string): BoiRate | null {
  return rates.filter((r) => r.date <= date).reduce<BoiRate | null>((last, r) => (!last || r.date > last.date ? r : last), null);
}
