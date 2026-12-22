/**
 * מחסן צבע פנטונים — כללים בלי מסד.
 * פנטון = מספר (186, 032) או שם (Warm Red, Black), ומצופה (C) / לא מצופה (U). הוא נקרא מהמאפיין "פנטונים"
 * בתחנת ההדפסה (טקסט חופשי: "PMS 186 C בלוגו", "פנטון ורוד 211", "ירוק 348 + 286U"). לעבודה יכולים להיות כמה, או אף אחד.
 * פורמולה = בסיסים באחוזים, סכום 100. יתרה בקילו, בקפיצות של חצי.
 */

export type PantoneRef = { code: string; coated: "C" | "U" | ""; label: string };
export type FormulaLine = { base: string; pct: number };

/** שמות פנטון בלי מספר שמופיעים בהזמנות (באנגלית) */
const NAMED = ["WARM RED", "RUBINE RED", "RHODAMINE RED", "REFLEX BLUE", "PROCESS BLUE", "PROCESS YELLOW", "PROCESS MAGENTA", "PROCESS CYAN", "PROCESS BLACK", "YELLOW", "ORANGE", "RED", "PURPLE", "VIOLET", "GREEN", "BLACK", "BLUE", "COOL GRAY", "WARM GRAY"];

/** מפתח אחיד: מספר בלי אפסים מיותרים מוביל ("032" נשאר — פנטון 032 הוא שם), שם באותיות גדולות */
export function pantoneLabel(p: { code: string; coated: string }): string {
  return `${p.code}${p.coated ? ` ${p.coated}` : ""}`;
}

/**
 * הפנטונים שכתובים בטקסט המאפיין. מספר של 3–4 ספרות (אחרי "PMS"/"פנטון"/"Pantone" או לבד), עם C/U אחריו;
 * שם באנגלית אחרי "Pantone"/"PMS". "כסף מטאלי", "שחור עשיר", "ללא" — לא פנטון (אין מספר).
 */
export function parsePantones(text: string | null | undefined): PantoneRef[] {
  const out: PantoneRef[] = [];
  const add = (code: string, coated: string) => {
    const c = (coated || "").toUpperCase().startsWith("U") ? "U" : (coated || "").toUpperCase().startsWith("C") ? "C" : "";
    if (!out.some((p) => p.code === code && p.coated === c)) out.push({ code, coated: c as PantoneRef["coated"], label: pantoneLabel({ code, coated: c }) });
  };
  const raw = String(text ?? "");
  // מספרים: 186, 186C, 186 C, PMS 4625, 032 U (לא חלק ממספר ארוך יותר, לא מידה כמו 70/100)
  for (const m of raw.matchAll(/(?<![\d/.,])(\d{3,4})(?![\d/.,])\s?(CP|UP|C|U)?(?![A-Za-z])/gi)) add(m[1]!, m[2] ?? "");
  // שמות אחרי Pantone / PMS: המילים באנגלית שאחריו; השם הארוך ביותר מהרשימה, ו־C/U בסוף
  for (const m of raw.matchAll(/(?:pantone|pms)\s+([A-Za-z]+(?:\s+[A-Za-z]+){0,3})/gi)) {
    const words = m[1]!.toUpperCase().split(/\s+/);
    const end = words[words.length - 1];
    const coated = end === "C" || end === "U" ? end : "";
    const name = (coated ? words.slice(0, -1) : words).join(" ");
    const hit = [...NAMED].sort((x, y) => y.length - x.length).find((n) => name === n || name.startsWith(`${n} `));
    if (hit) add(hit, coated);
  }
  return out;
}

/** שורה כמו שהיא כתובה בצילום: חלקים (10, 20, 1000), לא אחוזים */
export type FormulaParts = { base: string; parts: number };

/**
 * חלקים → אחוזים, לשמירה (פורמולה = אחוזים, סכום 100). 10 + 20 + 1000 → 0.97 / 1.94 / 97.09.
 * עיגול לשתי ספרות; ההפרש מ־100 (אם יש) הולך לשורה הגדולה. שורה בלי שם או בלי כמות חיובית — נשמטת.
 */
export function partsToPct(lines: FormulaParts[]): FormulaLine[] {
  const ok = lines.map((l) => ({ base: String(l.base ?? "").trim().slice(0, 60), parts: Number(l.parts) })).filter((l) => l.base && l.parts > 0 && Number.isFinite(l.parts));
  const total = ok.reduce((s, l) => s + l.parts, 0);
  if (!total) return [];
  const out = ok.map((l) => ({ base: l.base, pct: Math.round((l.parts / total) * 10000) / 100 }));
  const gap = Math.round((100 - out.reduce((s, l) => s + l.pct, 0)) * 100) / 100;
  if (gap) {
    const big = out.reduce((a, b, i) => (b.pct > out[a]!.pct ? i : a), 0);
    out[big]!.pct = Math.round((out[big]!.pct + gap) * 100) / 100;
  }
  return out.slice(0, 20);
}

/** פורמולה תקינה: לפחות בסיס אחד, אחוזים חיוביים, סכום 100 (סטייה של עד 0.1 מעיגול). ריק = תקין */
export function formulaProblem(lines: FormulaLine[]): string {
  if (!lines.length) return "אין בסיסים בפורמולה";
  if (lines.some((l) => !l.base.trim())) return "לכל שורה צריך שם בסיס";
  if (lines.some((l) => !(l.pct > 0))) return "אחוז של כל בסיס צריך להיות גדול מאפס";
  const sum = Math.round(lines.reduce((s, l) => s + l.pct, 0) * 100) / 100;
  if (Math.abs(sum - 100) > 0.1) return `סכום האחוזים ${sum} ולא 100`;
  return "";
}

/** פורמולה מטקסט שמור (JSON). פגום — ריק */
export function readFormula(raw: unknown): FormulaLine[] {
  let v = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return [];
    try {
      v = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(v)) return [];
  return v
    .map((r) => ({ base: String((r as FormulaLine)?.base ?? "").trim().slice(0, 60), pct: Math.round(Number((r as FormulaLine)?.pct) * 100) / 100 }))
    .filter((r) => r.base && Number.isFinite(r.pct))
    .slice(0, 20);
}

/** שתי פורמולות שונות? (אותם בסיסים באותם אחוזים — זהות, בלי קשר לסדר) */
export function sameFormula(a: FormulaLine[], b: FormulaLine[]): boolean {
  const key = (l: FormulaLine[]) =>
    l
      .map((x) => `${x.base.toLowerCase()}:${x.pct}`)
      .sort()
      .join("|");
  return key(a) === key(b);
}

/** קילו בקפיצות של חצי: 1.26 → 1.5 לא מתקבל; רק 0, 0.5, 1, 1.5... */
/** הערכת הצריכה בהוראות: "186: 1.5 · 485 C: 0.5" ⇄ מפה לפי תווית הפנטון */
export function readUsage(text: string | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const part of String(text ?? "").split("·")) {
    const m = part.match(/^\s*(.+?)\s*:\s*([\d.]+)/);
    if (m && Number.isFinite(Number(m[2]))) out[m[1]!.trim()] = Number(m[2]);
  }
  return out;
}
export function writeUsage(usage: Record<string, number>): string {
  return Object.entries(usage).map(([label, kg]) => `${label}: ${kg}`).join(" · ");
}

export function isHalfKg(kg: number): boolean {
  return Number.isFinite(kg) && kg >= 0 && Math.abs(kg * 2 - Math.round(kg * 2)) < 1e-9;
}

/** בסיסים נפוצים (הצעה בהקלדה — לא רשימה סגורה) */
export const PANTONE_BASES = [
  "Yellow",
  "Yellow 012",
  "Orange 021",
  "Warm Red",
  "Red 032",
  "Rubine Red",
  "Rhodamine Red",
  "Purple",
  "Violet",
  "Blue 072",
  "Reflex Blue",
  "Process Blue",
  "Green",
  "Black",
  "Transparent White",
  "Opaque White",
];
