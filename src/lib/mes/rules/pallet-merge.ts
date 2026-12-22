/**
 * איחוד משטחים בדיווח משטח: כשהעובד מדווח משטח גדול מהתת־פק״ע שלו, ההפרש נלקח מהתת־פק״עות
 * הבאות שעומדות באותה תחנה (אותה פק״ע אם ואותו מק״ט), לפי הסדר, ונוצר משטח אחד.
 *
 * לא עושה: לא ניגש למסד ולא שואל את העובד (pallet-api.ts, מסך התחנה).
 */

/** פק״ע אם: המספר בלי סיומות המשטחים ("245355/1/2" → "245355"; גם הכתיב הישן "245355/מ1/מ2") */
export function motherNo(woNo: string): string {
  return woNo.split(/\/מ?(?=\d)/)[0]!.trim();
}

/** מספר משטח / תת־פק״ע: "245353/2". עד 13.10.2026 נוצר "245353/מ2" — אותו משטח (ראו samePalletNo) */
export function palletNo(woNo: string, n: number): string {
  return `${woNo}/${n}`;
}

/** אותה פקע גם בכתיב הישן של המשטח: "245353/מ2" = "245353/2" (לסריקה ולהשוואה) */
export function samePalletNo(woNo: string): string {
  return woNo.trim().toUpperCase().replace(/\/מ(?=\d)/g, "/");
}

/** החלק של בן קומבינציה במשטח: לפי מה שנשאר בו, ביחס למשטח מתוך מה שבתחנה */
export function comboShare(childQty: number, palletQty: number, here: number): number {
  if (!(here > 0) || !(palletQty > 0)) return 0;
  return Math.min(childQty, Math.round((childQty * palletQty) / here));
}

export type MergeDonor = { id: string; woNo: string; qty: number };
export type MergeTake = MergeDonor & { take: number };

export type MergeQuestion = { index: number; need: number; take: MergeTake; lastShort: number };

/**
 * השאלות בתוך יצירת משטח אחד: על כל תת־פק״ע בנפרד, לפי הסדר, ורק אם עדיין חסר.
 * השאלה על הבאה קופצת רק אחרי אישור הקודמת; דחייה עוצרת שם, והמשטח נוצר ממה שנקלט + מה שכבר אושר.
 * לא לוקח כלום בעצמו — מחזיר את הכמות ואת רשימת המאושרות לשליחה לשרת (משטח אחד, מספר אחד).
 */
export async function askMergeSteps(
  own: number,
  wanted: number,
  takes: MergeTake[],
  short: number,
  ask: (q: MergeQuestion) => Promise<boolean>,
): Promise<{ qty: number; merge: string[]; taken: MergeTake[] }> {
  let need = Math.max(0, wanted - own);
  const taken: MergeTake[] = [];
  for (const [index, take] of takes.entries()) {
    if (need <= 0) break;
    const lastShort = index === takes.length - 1 ? short : 0;
    if (!(await ask({ index, need, take, lastShort }))) break;
    taken.push(take);
    need -= take.take;
  }
  return { qty: wanted - Math.max(0, need), merge: taken.map((t) => t.id), taken };
}

/**
 * כמה לוקחים מכל תת־פק״ע לפי הסדר עד שההפרש מתכסה. רק מי שנדרש נכנס לרשימה.
 * short: כמה עדיין חסר אחרי כל מי שזמין (0 = מתכסה).
 */
export function planMerge(need: number, donors: MergeDonor[]): { takes: MergeTake[]; short: number } {
  let left = Math.max(0, Math.round(need));
  const takes: MergeTake[] = [];
  for (const d of donors) {
    if (left <= 0) break;
    const take = Math.min(left, Math.max(0, d.qty));
    if (take <= 0) continue;
    takes.push({ ...d, take });
    left -= take;
  }
  return { takes, short: left };
}

/**
 * איחוד משטחי קומבינציה (בעלים 10.11: "המשטח מתפצל בדיווח במכונת השטאנץ ביציאה ממנו לא בכניסה, ולכן אין בעיה לאחד משטחים של קומבינציה").
 * לכל משטח כבר נפתחו בנים שממתינים לפיצול: הם מתאחדים איתו, בן מול הבן המקביל. ריק = אפשר לחבר.
 */
export type ComboMergePart = { id: string; orderId: string; ups: number; after: string; qty: number; kidId: string | null; kidNo: string; kidLinked: string; kidStatus: string; kidQty: number; kidGross: number };
export type ComboMergeSide = { route: string; leftDie: boolean; boxed: number; sheetUps: number; sheetCut: number; inSheets: boolean; cutDone: boolean; parts: ComboMergePart[] };

const partKey = (p: ComboMergePart) => `${p.orderId}|${p.ups}|${p.after}`;
const byPartKey = (parts: ComboMergePart[]) => [...parts].sort((a, b) => (partKey(a) < partKey(b) ? -1 : partKey(a) > partKey(b) ? 1 : 0));

/** הפקע הראשית של ההזמנה: המשטח האחרון של הגיליון לקח אותה (בעלים 10.11: "זה לא משנה לי מי מתאחד למי"). היא לא נסגרת באיחוד, גם כשהמשטח שלה נסגר */
export const isMainKid = (p: Pick<ComboMergePart, "kidNo">) => p.kidNo !== "" && !p.kidNo.includes("/");

export function comboMergeBlock(target: ComboMergeSide, donor: ComboMergeSide): string {
  const a = byPartKey(target.parts);
  const b = byPartKey(donor.parts);
  if (!a.length || a.length !== b.length || a.some((p, i) => partKey(p) !== partKey(b[i]!))) return "בנים אחרים על הגיליון — אי אפשר לחבר";
  if ([...a, ...b].some((p) => !p.kidId || p.kidStatus !== "held")) return "הבנים כבר יצאו לעבודה — אי אפשר לחבר";
  // הפקעות הראשיות של ההזמנה (1003329, בלי "/") נשארות תמיד, אז רק צד אחד יכול להחזיק אותן
  if (a.some((p, i) => isMainKid(p) && isMainKid(b[i]!))) return "שני המשטחים מחזיקים פקעות ראשיות — אי אפשר לחבר";
  // כבר יצאו ממנו משטחים מהשטאנץ: לא חוסם (בעלים 10.11: "איחוד מאחד רק את הבנים (מאותו הסוג)"). מה שיצא כבר בתחנה הבאה עם תת־פקע משלו,
  // ומה שנשאר בבן הממתין הוא מה שעוד על המשטח בשטאנץ. בן מול הבן המקביל, וסוג אחר לא מתחבר (למעלה)
  if (target.route !== donor.route) return "ניתוב אחר — אי אפשר לחבר";
  if (target.inSheets !== donor.inSheets) return "גיליונות מול יחידות — אי אפשר לחבר";
  if (target.cutDone !== donor.cutDone) return "לפני החיתוך מול אחרי — אי אפשר לחבר";
  if (target.sheetUps !== donor.sheetUps || target.sheetCut !== donor.sheetCut) return "גיליון אחר — אי אפשר לחבר";
  if (donor.boxed > 0) return "יש בה מיכלים עם תווית — אי אפשר לחבר";
  return "";
}

/** הבן המקביל בכל צד. רק אחרי comboMergeBlock ריק */
export function pairComboParts(target: ComboMergeSide, donor: ComboMergeSide): { t: ComboMergePart; d: ComboMergePart }[] {
  const b = byPartKey(donor.parts);
  return byPartKey(target.parts).map((t, i) => ({ t, d: b[i]! }));
}
