/**
 * הזיכרון של התיקונים (בעלים 30.11: "אין לולאת למידה בין התמונה של העובד שאינה מזוהה לפעמים, לבין מה שבפועל אמרתי שצריך").
 * מקרה = מה נקרא מהצילום (התווית: מוצר, יצרן, קודים), מה המערכת ניחשה, ומה אדם קבע. בצילום הבא הזיכרון נבדק לפני ה־AI:
 * • בטוח (עונה, "זוהה"): אותו קוד מהתווית (ברקוד, קטלוג) בלי מספר מוצר סותר · אותו טקסט מוצר בכל כתיב · מק"ט שאדם קבע כתוב על התווית.
 * • קרוב (עונה בלי AI, "לבדיקה", אדם מאשר בלחיצה): לפחות 3 מילים ומספרים משותפים ו־60% מכולם, ואין מספר מוצר סותר.
 * • שני מקרים שאנשים קבעו להם מק"טים שונים: אין תשובה, ושניהם הולכים ל־AI כרמזים.
 * בלי מסד ובלי AI. המקרים נקראים בתוך מפעל אחד בלבד (material-item.server.ts).
 */
import type { MaterialLabel } from "./material-match";

export type MemoryCase = {
  requestId: string;
  centerId: string;
  name: string;
  /** מה נקרא מהצילום */
  label: MaterialLabel;
  /** מה המערכת ניחשה בפעם הראשונה ("" = כלום) */
  guess: string;
  /** מה אדם קבע */
  decided: string;
  at: string;
};

/** code: קוד משותף · text: אותו טקסט מוצר · item: המק"ט עצמו על התווית · near: קרוב, לבדיקה */
export type RecallHow = "code" | "text" | "item" | "near";
export type Recall = { key: string; how: RecallHow; sure: boolean; from: MemoryCase[] };

const tokens = (text: string): string[] =>
  String(text ?? "")
    .normalize("NFKC")
    .toUpperCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
const compact = (text: string) => tokens(text).join("");
const hasDigit = (t: string) => /\p{N}/u.test(t);
/** קוד שמזהה: יש בו ספרה ואורכו 4 ומעלה (240 לבד הוא גם גרמז) */
const isCode = (t: string) => hasDigit(t) && t.length >= 4;

type Features = { all: Set<string>; codes: Set<string>; text: string; nums: Set<string> };

function features(label: MaterialLabel): Features {
  const product = tokens(label.product);
  // רק מה שנקרא כקוד (מדבקה, קטלוג, ברקוד). מספר בשם המוצר (4197) נבדק עם הטקסט: אותו מספר אצל יצרן אחר הוא מוצר אחר
  const codes = new Set(label.codes.flatMap((c) => [compact(c), ...tokens(c)]).filter(isCode));
  return {
    all: new Set([...product, ...tokens(label.manufacturer), ...codes]),
    codes,
    text: product.join(""),
    // רצפי הספרות בלבד: "4197DD" הוא 4197
    nums: new Set(product.join(" ").match(/\p{N}+/gu) ?? []),
  };
}

/** מספרי המוצר לא סותרים: אחד מהם בתוך השני (4197 DD 240 מול 4197), או שבאחד אין מספרים. 4514 מול 4197: סותרים, גם כשהמדבקה 130196 משותפת */
const numsAgree = (a: Set<string>, b: Set<string>) => [...a].every((t) => b.has(t)) || [...b].every((t) => a.has(t));

const jaccard = (a: Set<string>, b: Set<string>) => {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  const union = a.size + b.size - shared;
  return { shared, score: union ? shared / union : 0 };
};

/** כמה צריך כדי שתווית תיחשב קרובה */
const NEAR = 0.6;

function howOf(q: Features, c: MemoryCase): RecallHow | null {
  const f = features(c.label);
  const key = compact(c.decided);
  if (key.length >= 4 && (q.codes.has(key) || q.all.has(key))) return "item";
  if (!numsAgree(q.nums, f.nums)) return null;
  if (q.text.length >= 4 && q.text === f.text) return "text";
  if ([...q.codes].some((t) => f.codes.has(t))) return "code";
  const { shared, score } = jaccard(q.all, f.all);
  return shared >= 3 && score >= NEAR ? "near" : null;
}

const RANK: Record<RecallHow, number> = { item: 0, text: 1, code: 2, near: 3 };

/**
 * מה הזיכרון אומר על התווית הזו. null: אין מקרה מתאים, או שאנשים קבעו למקרים המתאימים מק"טים שונים.
 * בטוח מנצח קרוב: מקרה קרוב שסותר מקרה בטוח לא מבטל אותו.
 */
export function recall(label: MaterialLabel | null, cases: MemoryCase[]): Recall | null {
  if (!label) return null;
  const q = features(label);
  if (!q.all.size) return null;
  const hits = cases.filter((c) => c.decided).map((c) => ({ c, how: howOf(q, c) })).filter((h): h is { c: MemoryCase; how: RecallHow } => h.how !== null);
  for (const sure of [true, false]) {
    const level = hits.filter((h) => (h.how !== "near") === sure);
    if (!level.length) continue;
    const keys = new Set(level.map((h) => h.c.decided.toUpperCase()));
    if (keys.size > 1) return null;
    const best = [...level].sort((a, b) => RANK[a.how] - RANK[b.how] || b.c.at.localeCompare(a.c.at))[0]!;
    return { key: best.c.decided, how: best.how, sure, from: level.map((h) => h.c) };
  }
  return null;
}

/** הרמזים ל־AI: המקרים הכי קרובים (עד n), החדש קודם בשוויון. מקרה בלי שום מילה משותפת לא נשלח */
export function closestCases(label: MaterialLabel | null, cases: MemoryCase[], n = 3): MemoryCase[] {
  if (!label) return [];
  const q = features(label).all;
  return cases
    .filter((c) => c.decided)
    .map((c) => ({ c, s: jaccard(q, features(c.label).all) }))
    .filter((x) => x.s.shared > 0)
    .sort((a, b) => b.s.score - a.s.score || b.c.at.localeCompare(a.c.at))
    .slice(0, n)
    .map((x) => x.c);
}

/** שורת רמז אחת ל־AI: מה נקרא → מה אדם קבע (ומה נוחש קודם, כשזה היה אחר) */
export function hintLine(c: MemoryCase): string {
  const read = [c.label.product, c.label.manufacturer, c.label.codes.join(", ")].filter(Boolean).join(" · ");
  const wrong = c.guess && c.guess.toUpperCase() !== c.decided.toUpperCase() ? ` (the system had guessed ${c.guess})` : "";
  return `Label: ${read} → a person chose ${c.decided}${wrong}`;
}

/** אחוז הבקשות שזוהו בלי תיקון של אדם. null כשאין בקשות */
export function accuracyPct(s: { total: number; accurate: number }): number | null {
  return s.total ? Math.round((s.accurate / s.total) * 100) : null;
}
