/**
 * תעודה אחת בחשבשבת = מסמך אחד כאן (בעלים 3.11.2026: "מופיע במערכת כשני מסמכים למרות שבפועל בחשבשבת מדובר בתעודה אחת עם שתי
 * שורות ... תאחד למסמך אחד את כל המסמכים המיותרים").
 *
 * התאמת הכמויות (api/hash-reconcile.ts) רשמה מסמך H<פקע> לכל פקע, אז תעודה 83482 עם מכסה ותחתית נרשמה פעמיים. כאן ההחלטה מה
 * מאחדים: רק כשכל מסמך נושא את המספר הזה בלבד, וכל שורה שלו מוצאת שורה משלה בתעודה בחשבשבת באותה כמות. כל השאר נשאר לבעלים:
 * מסמך עם כמה מספרים (H163491) אי אפשר לאחד בלי לפרק, ושתי פקעות על שורה אחת (83462) הן כמות שנרשמה פעמיים ולא שתי שורות.
 *
 * לא עושה: לא כותב ולא קורא מהמסד (api/hash-note-merge.ts) ולא פונה לחשבשבת.
 */

/** תעודה בחשבשבת כמו שנקראה משם: מספר, תאריך (YYYYMMDD) והשורות */
export type HashNote = { n: string; d: string; lines: HashNoteLine[] };
/** base: השורה בהזמנה שעליה יצאה השורה (StockMoves.BaseMoveID), והוא מספר הפקע בפקעות הישנות */
export type HashNoteLine = { key: string; qty: number; details: string; base: string };

export type MergeDocLine = { id: string; itemCode: string; jobNo: string; qty: number };
export type MergeDoc = { id: string; docNo: string; customer: string; internalNote: string; lines: MergeDocLine[]; attached: string };

/** merge: לאחד · alone: יש רק מסמך אחד, אין מה לאחד · blocked: לא חד־משמעי, נשאר לבעלים */
export type MergePlan =
  | { action: "merge"; docNo: string; note: string; lines: { id: string; details: string }[]; extra: HashNoteLine[] }
  | { action: "alone" | "blocked"; reason: string };

const NOTE_PREFIX = "יצא בחשבשבת: ";

/** "יצא בחשבשבת: 83481 (10,355, 02.11.26) · 83482 (10,475, 02.11.26)" → המספרים. הערה שנערכה ביד — לא מנחשים */
export function notesInText(text: string): { n: string; q: number; d: string }[] | null {
  if (!text.startsWith(NOTE_PREFIX)) return null;
  const parts = text.slice(NOTE_PREFIX.length).split(" · ");
  const out: { n: string; q: number; d: string }[] = [];
  for (const part of parts) {
    const m = /^(\d+) \(([\d,]+), (\d\d\.\d\d\.\d\d)\)$/.exec(part.trim());
    if (!m) return null;
    out.push({ n: m[1]!, q: Number(m[2]!.replace(/,/g, "")), d: m[3]! });
  }
  return out;
}

/** הערת הפנים של מסמך שמחזיק תעודה אחת, בסך הכמות שלו */
export function singleNoteText(n: string, qty: number, ymd: string): string {
  const dm = `${ymd.slice(6, 8)}.${ymd.slice(4, 6)}.${ymd.slice(2, 4)}`;
  return `${NOTE_PREFIX}${n} (${qty.toLocaleString("en-US")}, ${dm})`;
}

/** מספר הפקע בלי סיומת של גיליון מאוחד או חלק: 191990C, 187197Z1 ← 191990, 187197 */
const bareJob = (job: string) => job.replace(/[A-Za-z]+\d*$/, "");

/** אותו פריט: בחשבשבת המק״ט לפעמים ארוך יותר (IM#254872/524206), ובפקע מאוחדת כאן עם C בסוף */
function sameItem(code: string, key: string): boolean {
  const a = code.trim().toLowerCase();
  const b = key.trim().toLowerCase();
  return a === b || b.startsWith(`${a}/`) || a === `${b}c`;
}

/**
 * איזו שורה בחשבשבת שייכת לכל שורה כאן: קודם לפי הפקע, ואז לפי הפריט, תמיד באותה כמות, וכל שורה בחשבשבת פעם אחת.
 * מחזיר null אם שורה כאן נשארה בלי שורה משלה — לכן 83462 (שורה אחת של 3,660, ושתי פקעות שרשומות עליה) לא מתאחדת.
 */
export function matchLines(lines: MergeDocLine[], hash: HashNoteLine[]): { pairs: Map<string, HashNoteLine>; extra: HashNoteLine[] } | null {
  const free = [...hash];
  const pairs = new Map<string, HashNoteLine>();
  const take = (line: MergeDocLine, test: (h: HashNoteLine) => boolean) => {
    const i = free.findIndex((h) => h.qty === line.qty && test(h));
    if (i < 0) return false;
    pairs.set(line.id, free[i]!);
    free.splice(i, 1);
    return true;
  };
  const byJob = lines.filter((l) => !take(l, (h) => h.base === l.jobNo));
  const byBare = byJob.filter((l) => !take(l, (h) => h.base === bareJob(l.jobNo)));
  const left = byBare.filter((l) => !take(l, (h) => sameItem(l.itemCode, h.key)));
  return left.length ? null : { pairs, extra: free };
}

export function planNoteMerge(note: HashNote, docs: MergeDoc[], takenDocNo: boolean): MergePlan {
  if (docs.length === 0) return { action: "alone", reason: "אין מסמך כזה" };
  const blocked = (reason: string): MergePlan => ({ action: "blocked", reason });
  for (const doc of docs) {
    const numbers = notesInText(doc.internalNote);
    if (!numbers) return blocked(`${doc.docNo}: הערת הפנים נערכה ביד, אי אפשר לדעת מה רשום בה`);
    if (numbers.length > 1 || numbers[0]!.n !== note.n) return blocked(`${doc.docNo} מחזיק כמה תעודות בחשבשבת (${numbers.map((x) => x.n).join(", ")}), אי אפשר לאחד בלי לפרק אותו`);
    if (doc.attached) return blocked(`${doc.docNo}: ${doc.attached}`);
  }
  if (docs.length === 1) return { action: "alone", reason: "יש רק מסמך אחד" };
  if (new Set(docs.map((d) => d.customer)).size > 1) return blocked("המסמכים של לקוחות שונים");
  const docNo = `H${note.n}`;
  if (takenDocNo) return blocked(`המספר ${docNo} כבר תפוס במסמך אחר`);
  const lines = docs.flatMap((d) => d.lines);
  const match = matchLines(lines, note.lines);
  if (!match) {
    const here = lines.reduce((s, l) => s + l.qty, 0);
    const there = note.lines.reduce((s, l) => s + l.qty, 0);
    return blocked(`בחשבשבת ${note.lines.length} שורות (${there.toLocaleString("en-US")} יח׳) וכאן ${lines.length} שורות (${here.toLocaleString("en-US")} יח׳), לא כל שורה כאן מוצאת שורה משלה שם`);
  }
  return {
    action: "merge",
    docNo,
    note: singleNoteText(note.n, lines.reduce((s, l) => s + l.qty, 0), note.d),
    lines: lines.map((l) => ({ id: l.id, details: match.pairs.get(l.id)!.details.trim() })),
    extra: match.extra,
  };
}
