/** חיפוש במסך מחסן הסופרמרקט: כל המילים חייבות להופיע באחד השדות (לקוח, מק״ט, תיאור…). בלי שרת, לשימוש משותף לטבלאות. */
export const searchWords = (query: string): string[] => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

export function matchesWords(words: string[], parts: (string | undefined | null)[]): boolean {
  if (!words.length) return true;
  const hay = parts.join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}
