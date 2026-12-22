/**
 * תעודת משלוח מול חשבשבת לפי מספר וחשבון (CTO 24.11.2026, 13:17: M00008 קיימת בחשבשבת כמסמך 10 מספר 2600008, מזהה 98747, חשבון 11310,
 * וב־GOLD FLOW אין לה מזהה מסמך; חיפוש טקסט "M00008" לא מוצא אותה — שדה הפרטים לא מאונדקס, והמספר שמור כמספר שלם).
 *
 * אותו כלל של hash-evidence.ps1 (#138) ושל בדיקת הקיום בסוכן (hash-sync.ps1): התעודה נמצאה (found) רק כשהמספר (26/M000NN → 26000NN,
 * hashDocNumber), מפתח החשבון וסוג תעודה (4 / 10 / 119 / 135) מתאימים, במסמך מופק (מסמך זמני, Status 0, לא מגיע מהסוכן בכלל).
 * מספר שקיים בלי החשבון — mismatch: בודקים ביד, לא שולחים ולא מסמנים. אין מסמך במספר הזה — missing. אף פעם לא לפי טקסט.
 * טהור: בלי מסד
 */

/** סוגי תעודת המשלוח בחשבשבת (DOC_GROUPS.notes): 4 תעודה, 10 ת.מ. סוכן, 119, 135 ת.מ. יצוא סוכן */
export const NOTE_DOC_TYPES: readonly number[] = [4, 10, 119, 135];

/** מסמך כמו שהסוכן מחזיר אותו (rules/hash-query HashDoc) — רק מה שההתאמה צריכה */
export type DocLite = { id: number; type: number; number: number; accountKey: string; date?: string; cancelled?: boolean };

export type NoteDocMatch = { state: "found"; doc: DocLite } | { state: "mismatch"; docs: DocLite[] } | { state: "missing" };

export function matchNoteDoc(note: { docNumber: number; customerKey: string }, docs: DocLite[]): NoteDocMatch {
  if (!(note.docNumber > 0)) return { state: "missing" };
  const same = docs.filter((d) => Number(d.number) === note.docNumber && NOTE_DOC_TYPES.includes(Number(d.type)));
  if (!same.length) return { state: "missing" };
  const key = note.customerKey.trim();
  // בלי מפתח חשבון אי אפשר לקבל found (כמו #138): מספר לבד הוא mismatch
  const own = key ? same.filter((d) => String(d.accountKey ?? "").trim() === key) : [];
  if (own.length) return { state: "found", doc: [...own].sort((a, b) => b.id - a.id)[0]! };
  return { state: "mismatch", docs: same };
}
