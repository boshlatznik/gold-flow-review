/**
 * תיקון מק״טים שה־AI קרא לא נכון בגלל תווים דומים (Z↔2, S↔5, O↔0, I↔1, B↔8, G↔6).
 *
 * משווים "צורה קנונית" של הקוד: כל תו מבלבל מוחלף בנציג אחד. אם המק״ט שנקרא לא קיים אצלנו,
 * אבל יש בדיוק מק״ט קיים אחד עם אותה צורה — מחליפים אליו ומחזירים את התיקון להצגה.
 * אם יש כמה התאמות (לא ברור למה התכוונו) או אף אחת — לא נוגעים.
 */

const CONFUSABLE: Record<string, string> = {
  Z: "2",
  S: "5",
  O: "0",
  Q: "0",
  D: "0",
  I: "1",
  L: "1",
  "|": "1",
  B: "8",
  G: "6",
};

/** הצורה הקנונית של קוד: אותיות גדולות, מקפים אחידים, בלי רווחים, ותווים מבלבלים מאוחדים */
export function codeShape(code: string): string {
  return code
    .toUpperCase()
    .replace(/[‐-―−_]/g, "-")
    .replace(/\s+/g, "")
    .split("")
    .map((ch) => CONFUSABLE[ch] ?? ch)
    .join("");
}

export type CodeFix = { from: string; to: string };

export function fixCodes<T extends { itemCode: string }>(lines: T[], known: string[]): { lines: T[]; fixes: CodeFix[] } {
  const exact = new Set(known.map((k) => k.trim().toUpperCase()));
  const byShape = new Map<string, Set<string>>();
  for (const code of known) {
    const shape = codeShape(code);
    if (!shape) continue;
    const set = byShape.get(shape) ?? new Set<string>();
    set.add(code.trim());
    byShape.set(shape, set);
  }
  const fixes: CodeFix[] = [];
  const out = lines.map((line) => {
    const raw = line.itemCode.trim();
    if (!raw || raw === "—" || exact.has(raw.toUpperCase())) return line;
    const matches = [...(byShape.get(codeShape(raw)) ?? [])];
    if (matches.length !== 1) return line;
    const to = matches[0]!;
    if (to === raw) return line;
    fixes.push({ from: raw, to });
    return { ...line, itemCode: to };
  });
  return { lines: out, fixes };
}
