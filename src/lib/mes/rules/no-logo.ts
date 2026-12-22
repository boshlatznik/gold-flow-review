/**
 * "ללא לוגו" (הבעלים 1.12: "אם מכניס פרמטר ללא לוגו תווית מיכל + שילוט המשטח - יהיו ללא זיהוי"): שדה "לוגו" של המפעל
 * ב־orders.center_traits (בדרך כלל תחת pack) עם הערך "ללא לוגו" — השלט והתווית יוצאים בלי זיהוי, כמו בעבודות מ.מ.:
 * בשלט נסתרים הלוגו, הלקוח ושורת אות הזהב (והקוד נקצר, בלי כתובת האתר); בתווית המיכל נסתר שם הלקוח והקוד בלי כתובת.
 *
 * לא עושה: לא מצייר ולא ניגש למסד.
 */
import { parseSignHide, signHideText, type SignField } from "@/lib/mes/rules/pallet-sign";

/** הערך אחרי ניקוי: רווחים, מרכאות וסימני פיסוק, אותיות קטנות */
function norm(v: unknown): string {
  return String(v ?? "")
    .toLowerCase()
    .replace(/[֑-ׇ"'״׳.,:;!()\-_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "ללא לוגו" / "בלי לוגו" / "no logo" / "without logo" — שוויון מלא, לא הערה חופשית שמזכירה לוגו */
export function isNoLogoValue(v: unknown): boolean {
  const s = norm(v);
  return s === "ללא לוגו" || s === "בלי לוגו" || s === "ללא הלוגו" || s === "no logo" || s === "without logo" || s === "nologo";
}

/** לפקע יש "ללא לוגו" בנתוני ההוראות: בשדה ששמו logo (כל שלב), או בכל שדה שערכו הוא "ללא לוגו" */
export function isNoLogoTraits(centerTraits: string | null | undefined): boolean {
  try {
    const t = JSON.parse(centerTraits || "{}") as Record<string, Record<string, unknown> | undefined>;
    for (const group of Object.values(t)) {
      if (!group || typeof group !== "object") continue;
      for (const v of Object.values(group)) if (isNoLogoValue(v)) return true;
    }
  } catch {
    // לא JSON — אין פרמטר
  }
  return false;
}

/** הלוגו, הלקוח והחברה בשלט: מה ש"ללא לוגו" מסתיר, ביחד עם מה שהוגדר להזמנה */
export const NO_LOGO_HIDE: readonly SignField[] = ["logo", "customer", "company"];

export function withNoLogoHide(hide: readonly string[], noLogo: boolean): SignField[] {
  return noLogo ? parseSignHide(signHideText([...hide, ...NO_LOGO_HIDE])) : parseSignHide(signHideText(hide));
}
