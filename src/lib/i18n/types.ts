/** שפות מסכי העובד. עברית מימין לשמאל; אנגלית, תאית והינדי משמאל לימין — הכיוון מתחלף עם השפה */
export type Lang = "he" | "en" | "th" | "hi";

export const LANGS: { id: Lang; label: string; dir: "rtl" | "ltr"; locale: string }[] = [
  { id: "he", label: "עברית", dir: "rtl", locale: "he-IL" },
  { id: "en", label: "English", dir: "ltr", locale: "en-GB" },
  { id: "th", label: "ไทย", dir: "ltr", locale: "th-TH" },
  { id: "hi", label: "हिन्दी", dir: "ltr", locale: "hi-IN" },
];

export function isLang(v: unknown): v is Lang {
  return v === "he" || v === "en" || v === "th" || v === "hi";
}

export function langInfo(lang: Lang) {
  return LANGS.find((l) => l.id === lang) ?? LANGS[0]!;
}
