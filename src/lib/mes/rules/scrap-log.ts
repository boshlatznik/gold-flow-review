/**
 * יומן הפחת של פקע (בעלים 6.11: "דיווח פחת … יכנס להערות לתחנה - ויאסוף תיעוד - ניתן לפתוח אותו ותראה LOG של כל הפחתים וסיבותיהם, ומי ביצע").
 * המקור: תנועות "דיווח פחת" (station.ts reportScrap). כאן רק קריאת השורה.
 */

export type ScrapEntry = {
  id: string;
  at: string;
  /** הפקע שבה דווח: הפקע עצמה, או פקע שממנה הגיעה (משטח, אב של קומבינציה) */
  woNo: string;
  qty: number;
  unit: string;
  center: string;
  /** "נובע משלב": ריק כשלא נבחר */
  reason: string;
  actor: string;
};

/** "דיווח פחת: 60 יח׳ בהדבקה · נובע משלב אחר · יתרה 60 → 0" → כמות, יחידה, תחנה, סיבה. שורה בפורמט אחר: null */
export function parseScrapSummary(summary: string): { qty: number; unit: string; center: string; reason: string } | null {
  const m = /^דיווח פחת: ([\d,.]+) (יח׳|גיליונות) ב(.+?)(?: · נובע משלב (.+?))?(?: · יתרה .*)?$/.exec(summary.trim());
  if (!m) return null;
  const qty = Number(m[1]!.replace(/,/g, ""));
  if (!Number.isFinite(qty)) return null;
  return { qty, unit: m[2]!, center: m[3]!.trim(), reason: (m[4] ?? "").trim() };
}

/** סך הפחת ביומן, לפי יחידה: "60 יח׳ · 12 גיליונות" */
export function scrapTotals(entries: Pick<ScrapEntry, "qty" | "unit">[]): { unit: string; qty: number }[] {
  const by = new Map<string, number>();
  for (const e of entries) by.set(e.unit, (by.get(e.unit) ?? 0) + e.qty);
  return [...by].map(([unit, qty]) => ({ unit, qty }));
}
