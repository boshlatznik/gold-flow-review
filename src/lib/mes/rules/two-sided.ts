/**
 * פק״ע דו־צדדית: צד א׳ הוא הפק״ע המקורית (מספר, מק״ט ותיאור), צד ב׳ הוא אותו מספר עם D בסוף,
 * עם «צד B» במק״ט ובתיאור. צד ב׳ רץ כגיליון נפרד עד ההדבקה/ההצמדה ומתחבר שם לצד א׳.
 * צד ב׳ הוא לא פק״ע עצמאית: לא מעתיקים ממנו ולא מקשרים אליו — הקישור היחיד שלו הוא לצד א׳.
 *
 * לא עושה: לא ניגש למסד.
 */

import { kindOfCenter, type StageKind } from "@/lib/mes/catalog";

export const TWO_SIDED = "דו צדדי";

/** הסימון במק״ט ובתיאור של צד ב׳ (כמו בישנה: "Dot163005 - B צד") */
export const SIDE_B_MARK = " - B צד";

/**
 * צד B: אותו ניתוב עד הצמדה ועד בכלל. אחרי ההצמדה נשאר רק צד A, ולצד B אין ממתין למשלוח
 * (בעלים 11.11, 1003323D: "צד b לא מגיע לממתין למשלוח, אלא מתחבר לצד A"). השרת שומר כך, ומסך הניתוב מציג כך.
 */
export function sideBRoute(centers: string[], kindOf: (id: string) => StageKind = kindOfCenter): string[] {
  // נקודת החיבור: תחנה מסוג הצמדה (mount, migration 0353), בכל שם שהמפעל נתן לה
  const at = centers.findIndex((id) => kindOf(id) === "mount");
  const kept = at < 0 ? centers.filter((id) => id !== "ship") : centers.slice(0, at + 1);
  return kept.filter((id, index) => kept.indexOf(id) === index && id !== "ship");
}

/**
 * צד B שנשלח ללקוח בעצמו (the owner 7.12, BOX10012: "צריך לספק גם צד B. זה לא ברירת המחדל, אבל לפעמים צריך"):
 * בחירה מפורשת בניתוב, אף פעם לא ברירת מחדל. כל הכמות של צד B נשלחת — הוא פקע גמורה משלו, נגמר בממתין למשלוח,
 * ולא מוצמד לצד A (ההצמדה של צד A לא מחכה לו ולא צורכת אותו). אין חלוקה של חלק נשלח וחלק מוצמד.
 * הסימון הוא הניתוב עצמו: ממתין למשלוח בניתוב של צד B.
 */
export function sideBShipRoute(centers: string[]): string[] {
  return [...centers.filter((id) => id !== "ship"), "ship"];
}

/**
 * צד B שבחרו לשלוח ללקוח: ממתין למשלוח בניתוב שלו (בלי הבחירה הוא אף פעם לא שם — sideBRoute).
 * legacy: פקע מהמערכת הישנה — הניתוב שלה הועתק משם כמו שהוא, וממתין למשלוח בו הוא לא בחירה. לא נחשב
 */
export function sideBShips(centers: readonly string[], legacy = false): boolean {
  return !legacy && centers.includes("ship");
}

export type Side = "a" | "b" | "";

/** איזה צד: ב׳ לפי הסימון במק״ט/בתיאור או מספר עם D בפק״ע דו־צדדית; א׳ — פק״ע דו־צדדית אחרת */
export function sideOf(j: { woNo: string; itemCode?: string | null; description?: string | null; jobType?: string | null }): Side {
  const marked = (j.itemCode ?? "").includes(SIDE_B_MARK) || (j.description ?? "").includes(SIDE_B_MARK);
  const twoSided = (j.jobType ?? "") === TWO_SIDED;
  if (marked || (twoSided && /\dD$/i.test(j.woNo.trim()))) return "b";
  return twoSided ? "a" : "";
}

/** "פרטים" שהם רק סימון צד ("צד B", "צד א׳") — מוחלפים בתג הצד ולא מוצגים כפרט */
export function isSideLot(lot: string | null | undefined): boolean {
  return /^\s*צד\s*(?:A|B|א|ב)\s*['׳]?\s*$/i.test(lot ?? "");
}

/**
 * מספר צד ב׳ בישנה: צד א׳ + D ("191622D" → "191622", "82741CD" → "82741C", "120101BD" → "120101B").
 * לא נגמר ב־D → "". צד ב׳ רק אם צד א׳ באמת קיים — הבדיקה אצל מי שקורא.
 */
export function legacySideBase(poid: string): string {
  const m = /^(.+)D$/.exec((poid ?? "").trim());
  return m ? m[1]! : "";
}
