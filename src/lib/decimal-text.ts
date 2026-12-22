// מספר עשרוני מהטקסט שהוקלד (בעלים 29.11.2026, הזמנת רכש: "לא ניתן להכניס מחיר 0.5 רק שלמים"). שדה שמחזיק מספר ומציג אותו
// בלבד בולע את הנקודה ("0." → 0 → "0"). לכן השדה שומר את הטקסט והשורה מקבלת מספר מכאן.

/** המספר שבטקסט: "0." → 0, ".5" → 0.5, "12,5" → 12.5, ריק → 0; כל דבר אחר (אותיות, "1.2.3") → null */
export function parseDecimalText(text: string): number | null {
  const s = text.trim().replace(",", ".");
  if (s === "") return 0;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** כמו parseDecimalText, וטקסט שאינו מספר משאיר את המספר הקודם */
export function decimalOr(text: string, prev: number): number {
  return parseDecimalText(text) ?? prev;
}
