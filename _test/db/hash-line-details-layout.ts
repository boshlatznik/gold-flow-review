// the owner 25.11: "פרטים" של השורה (שורה 71) מקבל את ה"פרטים" מ־GOLD FLOW במקום מספר הפקע. מספר הפקע עובר ל"מס' הזמנה פנימי" (סכום נוסף 2 כותרת,
// שורה 51, 9.3) בסוף הרשומה — רק כשהמתג HASH_INTERNAL_ORDER דולק (בלעדיו הרשומה נשארת 854, ה־PRM שהקליטה האוטומטית מחילה היום).
// withLineDetails לוקח קובץ כמו שנבנה לפני השינוי ועושה בו רק את זה — כל שדה אחר נשאר באותם בתים — כדי שהבדיקות של הקבצים האמיתיים
// (M00222, M00101 ...) יראו שלא השתנה שום דבר אחר.

type File = { doc: string; prm: string };

/** "סכום נוסף 2 כותרת" כמו שהוא נכתב: 9 ספרות, נקודה, 3 ספרות, מוצמד לימין (13 תווים) */
export const internalText = (n: number) => `${Math.trunc(n)}.000`.padStart(13, " ");

/**
 * details: ה"פרטים" של כל רשומה (ריק — רווחים, כמו בשורה בלי פרטים). internal: "מס' הזמנה פנימי" של כל רשומה, כשהמתג דולק; בלי — שורה 51 לא
 * נוספת והרשומה באורך שלה
 */
export function withLineDetails(file: File, opts: { details?: string[]; internal?: number | number[] } = {}): File {
  const prm = file.prm.split("\r\n");
  const [from, to] = prm[70]!.trim().split(/\s+/).map(Number) as [number, number];
  if (!from || to - from + 1 !== 20) throw new Error(`row 71 is not a 20-character field: ${prm[70]}`);
  if (!/^0\s+0$/.test(prm[50]!.trim())) throw new Error(`row 51 is already in the file: ${prm[50]}`);
  const length = Number(prm[0]);
  const records = file.doc.split("\r\n");
  if (records[records.length - 1] === "") records.pop();
  const { details = [], internal } = opts;
  const doc = records.map((record, i) => {
    const text = (details[i] ?? "").padEnd(20, " ").slice(0, 20);
    const tail = internal === undefined ? "" : internalText(Array.isArray(internal) ? internal[i]! : internal);
    return `${record.slice(0, from - 1)}${text}${record.slice(to)}${tail}`;
  });
  const out = [...prm];
  if (internal !== undefined) {
    out[0] = String(length + 13);
    out[50] = `${length + 1} ${length + 13}`;
  }
  return { doc: `${doc.join("\r\n")}\r\n`, prm: out.join("\r\n") };
}
