/**
 * תנועות שדווחו במערכת הישנה (בעלים 1.11.2026): "רשום עוד לא דווחו כמויות אך בתנועות מופיעות תנועות שדווחו במערכת הקודמת - תציג אותם כתנועה".
 * "בהתנתקות מהמערכת הישנה ניתן יהיה לבטל תנועות ולחזור אחורה לפי הניתוב".
 * כאן: קריאת ההעברה מהתיעוד, והתחנה שאליה חוזרים. טהור, בלי מסד.
 */

export type LegacyTransfer = { from: string; to: string; qty: number };

/** "העברה: הדפסה → פויל · 1000 יח׳". תיעוד אחר מהישנה ("תחילת ייצור") — null */
export function legacyTransfer(summary: string): LegacyTransfer | null {
  const m = /^העברה: (.+?) → (.+?)(?: · ([\d,]+) יח׳)?$/.exec(String(summary ?? "").trim());
  return m ? { from: m[1]!.trim(), to: m[2]!.trim(), qty: Number((m[3] ?? "0").replace(/,/g, "")) || 0 } : null;
}

/**
 * כמה יצא מכל תחנה. בישנה מעבירים במנות: "הדפסה → שטאנץ" ארבע פעמים, כל משטח בנפרד, ו"שטאנץ → שטאנץ" על מה שנשאר. לכן סכום.
 * תחנה שעובדים בה פעמיים: הכל על המעבר הראשון, כמו דיווחי הכמות בייבוא (legacy/steps). שמות כמו שם.
 */
const ALIASES: Record<string, string> = { "פוייל": "פויל" };
export const oldStationName = (name: string) => ALIASES[name] ?? name;
const SHIP_NAME = "ממתין למשלוח";
export function movedByStation(summaries: string[]): Map<string, number> {
  const moves = summaries.flatMap((s) => {
    const t = legacyTransfer(s);
    return t?.qty ? [{ from: oldStationName(t.from), to: oldStationName(t.to), qty: t.qty }] : [];
  });
  const sum = (keep: (m: (typeof moves)[number]) => boolean) => moves.filter(keep).reduce((n, m) => n + m.qty, 0);
  const out = new Map<string, number>();
  for (const name of new Set(moves.map((m) => m.from))) {
    const left = sum((m) => m.from === name && m.to !== name);
    const came = sum((m) => m.to === name && m.from !== name);
    const inside = sum((m) => m.from === name && m.to === name);
    // העברה בתוך התחנה היא איחוד תת־פקעות, מעבר שני או אספקה חלקית, לא כמות נוספת (בעלים 9.11, 180918C: 2,000 "למינציה → למינציה" נספרו פעמיים).
    // היא נספרת רק על מה שהגיע ועוד לא יצא, או כשלא יצא מהתחנה שום דבר אחר. בממתין למשלוח זו אספקה, לא ייצור
    const total = name === SHIP_NAME ? left : left === 0 ? inside : left + (came > left ? Math.min(inside, came - left) : 0);
    if (total) out.set(name, total);
  }
  return out;
}

/** מנה מתוך כמה מנות באותה העברה, או העברה בתוך התחנה: הפקע נשארת איפה שהיא, ורק הכמות יורדת */
export function partialTransfer(move: LegacyTransfer, others: LegacyTransfer[]): boolean {
  return move.from === move.to || others.some((t) => t.from === move.from && t.to === move.to);
}

/** העברה שיצאה מהפתיחה (כך נרשמת העברה בלי תחנת מוצא) או מתחנה אינפורמטיבית: זה השחרור עצמו, ולפניו יש רק את מסך השחרור */
export function leftOpening(move: LegacyTransfer, infoNames: readonly string[]): boolean {
  return move.from === "פתיחה" || infoNames.includes(move.from);
}

type Step = { id: string; seq: number; centerId: string; status: string };

/**
 * ביטול העברה: לאיזו תחנה חוזרים, לפי הניתוב. התחנה שלפני הפעילה; פקע שנסגרה — התחנה האחרונה; פקע בכמה תחנות — מהאחרונה שהגיעה אליה.
 * תחנה אינפורמטיבית (נייר) מדולגת גם בדרך חזרה (בעלים 5.11: "תחנה נייר מדולגת לשני הכיוונים"), ואז היא ב־skipped.
 * back ריק: אין לפניה תחנה שעוצרים בה. null: לפקע אין ניתוב.
 */
export function legacyUndoTarget<T extends Step>(steps: T[], infoCenters: readonly string[]): { current: T | null; back: T | null; skipped: T[] } | null {
  const ordered = [...steps].sort((a, b) => a.seq - b.seq);
  if (!ordered.length) return null;
  const current = [...ordered].reverse().find((s) => s.status === "active") ?? null;
  const before = current ? ordered.filter((s) => s.seq < current.seq) : ordered;
  const back = [...before].reverse().find((s) => !infoCenters.includes(s.centerId)) ?? null;
  return { current, back, skipped: before.filter((s) => infoCenters.includes(s.centerId) && (!back || s.seq > back.seq)) };
}

/** מנותקים מהישנה: הסנכרון כבוי, אין סנכרון בכלל, או שהפקע כבר לא מסונכרנת. כל עוד הוא פועל, הוא היה מחזיר את התנועה */
export function legacyDisconnected(mode: string | null | undefined, jobSynced: boolean): boolean {
  return !mode || mode === "off" || mode === "standalone" || !jobSynced;
}
