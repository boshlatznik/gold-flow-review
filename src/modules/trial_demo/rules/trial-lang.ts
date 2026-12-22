/** שפת דף ניסיון מהכתובת. קובץ נפרד מהמילון (30KB): הכתובת נבדקת בקוד שכל מסך מוריד, והמילון צריך רק את דפי הניסיון */
export type TrialLang = "en" | "he";

export function trialLangOf(value: unknown): TrialLang {
  return value === "he" ? "he" : "en";
}
