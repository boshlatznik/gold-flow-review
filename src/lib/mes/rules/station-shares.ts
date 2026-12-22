/**
 * פקע מהישנה שעומדת בכמה תחנות ייצור בבת אחת (בעלים 3.11, 192378: "בשטאנץ צריך להיות 7200 ובהדפסה 800 כמו במערכת הישנה").
 * בישנה מעבירים במנות, ולכל תחנה כמות משלה. בחדשה לפקע כמות אחת ושלב פעיל אחד: כל תחנה הציגה את כל הפקע, והעובד בתחנה השנייה לא הצליח להיכנס.
 * כאן: כמה עומד בכל תחנה, לפי ההעברות מהישנה. טהור, בלי מסד.
 *
 * תחנה בהמשך הדרך: מה שהגיע אליה, פחות מה שיצא ממנה. העברה בתוך התחנה ("שטאנץ → שטאנץ") לא משנה כמה יש בה.
 * התחנה הראשונה: הכמות בפקע, פחות מה שעבר ממנה (או ממה שלפניה) לתחנה שאחריה.
 * פחת שדווח בישנה לא יורד כאן, כמו בכל פקע מהישנה: הכמות בפקע היא מה שנפתח, ומה שיוצר בפועל מחושב במקום אחד (rules/hash-balance).
 *
 * null: אין פיצול, והפקע נשארת כמו שהיא:
 * • תחנה פעילה אחת;
 * • גם "ממתין למשלוח" פעיל (מסך המשלוחים מחשב אותו בעצמו מההעברות), או נייר / קדם דפוס, שלא מחזיקים כמות;
 * • התחנות משני צדי השטאנץ או של החיתוך שמכפיל: בכל צד יחידה אחרת, ואי אפשר לחסר ביניהן;
 * • העברה בלי כמות, או תחנה שלא רשום שהגיע אליה כלום: לא יודעים כמה יש בה.
 */
import { NOT_PRODUCING } from "./first-station";
import { legacyTransfer, oldStationName } from "./legacy-moves";
import { cutStepOf, splitStepOf } from "./rework";

const SHIP = "ship";

export type ShareStep = { id: string; seq: number; centerId: string; status: string; split?: boolean; cutMult?: boolean; /** שם התחנה, כמו בהעברות */ name: string };
export type StationShare = { stepId: string; centerId: string; qty: number };

export function stationShares(job: { qty: number; sheetCut?: number; steps: ShareStep[]; moves: string[] }): StationShare[] | null {
  const steps = [...job.steps].sort((a, b) => a.seq - b.seq);
  const active = steps.filter((s) => s.status === "active");
  const first = active[0];
  if (!first || active.length < 2) return null;
  if (active.some((s) => s.centerId === SHIP || NOT_PRODUCING.includes(s.centerId))) return null;
  const across = (barrier: ShareStep | undefined) => Boolean(barrier) && active.some((s) => s.seq <= barrier!.seq) && active.some((s) => s.seq > barrier!.seq);
  if (across(splitStepOf(steps))) return null;
  if ((job.sheetCut ?? 1) > 1 && across(cutStepOf(steps))) return null;
  const transfers = job.moves
    .flatMap((m) => legacyTransfer(m) ?? [])
    .map((t) => ({ from: oldStationName(t.from), to: oldStationName(t.to), qty: t.qty }))
    .filter((t) => t.from !== t.to);
  const sum = (list: { qty: number }[]) => list.reduce((n, t) => n + t.qty, 0);
  const later: StationShare[] = [];
  for (const s of active.slice(1)) {
    const name = oldStationName(s.name);
    const into = transfers.filter((t) => t.to === name);
    const out = transfers.filter((t) => t.from === name);
    if (!into.length || [...into, ...out].some((t) => !t.qty)) return null;
    later.push({ stepId: s.id, centerId: s.centerId, qty: Math.max(0, sum(into) - sum(out)) });
  }
  // מה שעבר את התחנה הראשונה: מכל מה שלפניה ("פתיחה" או תחנה שלא בניתוב — לפניה) אל מה שאחריה
  const seqOf = (name: string) => steps.find((s) => oldStationName(s.name) === name)?.seq;
  const crossed = transfers.filter((t) => {
    const to = seqOf(t.to);
    const from = seqOf(t.from);
    return to !== undefined && to > first.seq && (from === undefined || from <= first.seq);
  });
  return [{ stepId: first.id, centerId: first.centerId, qty: Math.max(0, job.qty - sum(crossed)) }, ...later];
}
