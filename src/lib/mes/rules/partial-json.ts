/**
 * JSON שעוד נכתב (תשובת AI בזרימה): מחזיר את מה שכבר שלם, בלי ערכים שנקטעו באמצע.
 *
 * חותך בנקודה הבטוחה האחרונה (אחרי ערך שלם, או מיד אחרי { / [) וסוגר את הסוגריים שנשארו פתוחים.
 * מחרוזת שעוד לא נסגרה לא נכנסת — שם לקוח לא יופיע חצוי ואחר כך יתוקן.
 *
 * לא עושה: לא מנחש ערכים ולא מתקן JSON שבור באמצע (רק את הסוף שעוד לא הגיע).
 */
export function partialJson(src: string): Record<string, unknown> | null {
  const start = src.indexOf("{");
  if (start < 0) return null;
  const s = src.slice(start);
  const stack: string[] = [];
  const cuts: { at: number; stack: string[] }[] = [];
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{" || ch === "[") {
      stack.push(ch);
      cuts.push({ at: i + 1, stack: [...stack] });
    } else if (ch === "}" || ch === "]") {
      stack.pop();
      if (!stack.length) {
        try {
          return JSON.parse(s.slice(0, i + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
      cuts.push({ at: i + 1, stack: [...stack] });
    } else if (ch === ",") {
      cuts.push({ at: i, stack: [...stack] });
    }
  }
  for (let k = cuts.length - 1; k >= 0; k--) {
    const cut = cuts[k]!;
    const close = [...cut.stack].reverse().map((c) => (c === "{" ? "}" : "]")).join("");
    try {
      const value = JSON.parse(s.slice(0, cut.at) + close) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      // נקודה מוקדמת יותר
    }
  }
  return null;
}
