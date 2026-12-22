/**
 * שם חברה באנגלית מול לקוח קיים בעברית: "Custt Electronics Ltd" = "לקוח כ אלקטרוניקה בע"מ".
 * משווים את העיצורים של המילה הראשונה (אותיות קול נשמטות, אותיות שנשמעות אותו דבר — אותו סימן): Custt → DNTK, לקוח כ → DNTK.
 * לא עושה: לא מתרגם; לא מחליט לבד כשיש יותר מלקוח אחד מתאים (אז אין התאמה).
 */

const HE: Record<string, string> = {
  ב: "B", ג: "G", ד: "D", ה: "", ו: "", ז: "Z", ח: "H", ט: "T", י: "", כ: "K", ך: "K", ל: "L", מ: "M", ם: "M", נ: "N", ן: "N",
  ס: "S", ע: "", פ: "P", ף: "P", צ: "C", ץ: "C", ק: "K", ר: "R", ש: "S", ת: "T", א: "",
};

/** עיצורי מילה בעברית */
export function hebrewSkeleton(word: string): string {
  return [...word].map((c) => HE[c] ?? "").join("");
}

/** עיצורי מילה באנגלית, באותם סימנים (ph/f → P, c/k/q → K, v/w/b → B, sh/s → S, tz/ts → C, אותיות קול ו־h, y נשמטות) */
export function latinSkeleton(word: string): string {
  return word
    .toLowerCase()
    .replace(/[^a-z]/g, "")
    .replace(/ph/g, "p")
    .replace(/sh/g, "s")
    .replace(/(?:tz|ts)/g, "C")
    .replace(/ch/g, "H")
    .replace(/kh/g, "H")
    .replace(/ck/g, "k")
    .replace(/x/g, "ks")
    .replace(/[aeiouyh]/g, "")
    .replace(/[ckq]/g, "K")
    .replace(/[fp]/g, "P")
    .replace(/[vwb]/g, "B")
    .replace(/(.)\1+/g, "$1")
    .toUpperCase();
}

const firstWord = (name: string) => name.trim().split(/[\s,.\-"'״׳()]+/).find(Boolean) ?? "";

/** הלקוח הקיים (בעברית) שמתאים לשם באנגלית — רק כשיש בדיוק אחד; אחרת null */
export function hebrewCustomerFor<T extends { name: string }>(english: string, customers: T[]): T | null {
  if (!english.trim() || /[\u0590-\u05FF]/.test(english)) return null;
  const want = latinSkeleton(firstWord(english));
  if (want.length < 3) return null;
  const hits = customers.filter((c) => /[\u0590-\u05FF]/.test(c.name) && hebrewSkeleton(firstWord(c.name)) === want);
  return hits.length === 1 ? hits[0]! : null;
}

/**
 * שם חברה בלי מה שלא מזהה אותה: בע"מ / Ltd, שנה או מספר בסוגריים ("(1989)", "1989"), מקפים, גרשיים ונקודות.
 * "תעשיות תמרוקים - שיק 1989 בע"מ" → "תעשיות תמרוקים שיק"
 */
export function companyCore(name: string): string {
  return String(name ?? "")
    .replace(/בע["״']?מ|בעמ|\b(?:ltd|inc|llc|corp)\b\.?/gi, " ")
    .replace(/\(\s*[\d\s]*\)|\b(?:19|20)\d{2}\b/g, " ")
    .replace(/[()"'״׳.,\-–]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * הלקוח הקיים לשם שנקרא (בעברית או באנגלית): אותו שם בלי תוספות; אחרת כל המילים של השם הקצר נמצאות בארוך (לפחות שתיים);
 * אחרת שם באנגלית מול לקוח בעברית (hebrewCustomerFor). רק כשיש בדיוק אחד — אחרת null.
 */
export function existingCustomerFor<T extends { name: string }>(name: string, customers: T[]): T | null {
  const want = companyCore(name);
  if (!want) return null;
  const same = customers.filter((c) => companyCore(c.name) === want);
  if (same.length === 1) return same[0]!;
  if (same.length > 1) return null;
  const words = (s: string) => new Set(s.split(" ").filter((w) => w.length > 1));
  const w = words(want);
  const contained = customers.filter((c) => {
    const cw = words(companyCore(c.name));
    const [small, big] = cw.size <= w.size ? [cw, w] : [w, cw];
    return small.size >= 2 && [...small].every((x) => big.has(x));
  });
  if (contained.length === 1) return contained[0]!;
  if (contained.length > 1) return null;
  return hebrewCustomerFor(name, customers);
}
