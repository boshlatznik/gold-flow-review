/**
 * פקע שלא עוברת בתחנת אריזה: מאפייני האריזה מופיעים בתחנה האחרונה שלה, כי שם אורזים
 * (בעלים 4.11.2026: "בבחירת תחנה אחרונה שלא מסתיימת באריזה - כל מאפייני תחנת אריזה יופיעו בה. לדוגמא תחנת ההדבקה
 * היא תחנה אחרונה לעיתים קרובות - צריך לדעת כמה נכנס בקרטון - והוראות אריזה נוספות").
 *
 * הערכים נשארים במקום אחד (traits.pack), שממנו קוראים השלטים, התוויות, התעודות וברירות המחדל לפי DOT.
 * לא עושה: לא מוסיף תחנת אריזה לניתוב, ולא קורא מהמסד (מה שרק המסד יודע — api/pack-host.ts).
 */

/** לא תחנה שאורזים בה: ממתין למשלוח, והתחנות שלפני הייצור */
const NOT_PACKED_AT = new Set(["prepress", "paper", "recv"]);

/**
 * התחנה שמציגה את מאפייני האריזה, או "" כשיש תחנת אריזה בניתוב או שאין תחנת ייצור.
 * after: המשך הניתוב של פקע מאוחדת (afterRoute) — שם, ולא בשטאנץ, נגמרת העבודה.
 * sideB: צד ב׳ לא אורז: הוא מצטרף לצד א׳ בהצמדה, ושם הניתוב שלו נגמר.
 * combo: איחוד נסגר בשטאנץ, וכל בן אורז בניתוב שלו (גם כשאין המשך משותף) — השטאנץ לא מחזיק.
 */
export function packHost(route: readonly string[], after: readonly string[] = [], job: { sideB?: boolean; combo?: boolean } = {}): string {
  if (job.sideB) return "";
  const all = [...route, ...after.filter((id) => !route.includes(id))].filter((id) => id !== "ship");
  if (all.includes("pack")) return "";
  const last = all[all.length - 1] ?? "";
  if (job.combo && last === "die") return "";
  return NOT_PACKED_AT.has(last) ? "" : last;
}
