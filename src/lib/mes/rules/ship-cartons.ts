/**
 * סריקת קרטונים בלי שלט משטח (בעלים 16.11.2026: "אני רוצה לסרוק ארגזים ללא שילוט משטח לתעודת משלוח, מצב זה יסרוק את כל הקרטונים לתעודה אחת").
 * החלק שלא ניגש למסד: איזה קוד נסרק, ואיזה משטח בממתין למשלוח מחזיק את הקרטון.
 * • רק הקוד שלנו (בעלים: "רק הקוד שלנו"): BX ו־8 תווים, בתווית המיכל (box-api). ברקוד של לקוח מזהה פריט, לא קרטון, ולכן נדחה.
 * • הקרטון על משטח שכבר בממתין למשלוח (בעלים: "לוקחים כמות מתוך משטח קיים - זה מוריד את הכמות במשטח").
 * • תעודה אחת לכל הקרטונים של הלקוח, גם מכמה הזמנות (בעלים: "תעודה אחת לכולן"). לקוח אחר נדחה.
 */

const BOX = /\bBX[A-HJ-NP-Z2-9]{8}\b/i;

/** קוד הקרטון מתוך מה שנסרק: ה־QR של התווית ("קוד: BX…" ושורות נוספות) או הקוד לבדו. "" = לא קרטון שלנו */
export function parseBoxCode(text: string): string {
  const hit = BOX.exec(String(text ?? ""));
  return hit ? hit[0]!.toUpperCase() : "";
}

/** מה הקוד שנסרק במסך הסריקה: קרטון, תעודה (לחתימה) או משטח. התעודה לפי הכתובת שב־QR שלה */
export function scanKind(text: string): "box" | "note" | "pallet" {
  const t = String(text ?? "").trim();
  if (parseBoxCode(t)) return "box";
  if (/\/n\/[A-HJ-NP-Z2-9]{12}\b/i.test(t) || /^[A-HJ-NP-Z2-9]{12}$/.test(t)) return "note";
  return "pallet";
}

export type PalletRoom = { woId: string; woNo: string; content: number; inDrafts: number; ownLabel: boolean; fromJob: boolean };

/**
 * המשטח שממנו לוקחים את הקרטון: יש בו מקום (התוכן פחות קרטונים שכבר בטיוטות) לכמות הקרטון.
 * קודם המשטח שהתווית הודפסה עליו, אחר כך משטח שיצא מהפקע של התווית, אחר כך הוותיק (סחורה עם תווית יוצאת ראשונה על משטח).
 */
export function pickPallet(rooms: PalletRoom[], qty: number): PalletRoom | null {
  const fit = rooms.filter((r) => r.content - r.inDrafts >= qty);
  return fit.find((r) => r.ownLabel) ?? fit.find((r) => r.fromJob) ?? fit[0] ?? null;
}

/** איך יורד המשטח כשנלקחים ממנו קרטונים: קודם מה שקיבל תווית (boxed_here), אחר כך השאר */
export function takeFromPallet(qty: number, boxedHere: number, take: number): { qty: number; boxedHere: number } {
  const fromBoxed = Math.min(Math.max(0, boxedHere), take);
  return { boxedHere: Math.max(0, boxedHere) - fromBoxed, qty: qty - (take - fromBoxed) };
}
