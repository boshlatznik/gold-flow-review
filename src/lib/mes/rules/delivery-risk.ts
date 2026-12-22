/**
 * סיכון אספקה: הערכת הימים שנותרו לפקע לפי ההיסטוריה של המערכת. בלי מודל שפה על המספרים.
 *
 * הערכה = (מה שנשאר בתחנה הנוכחית + חציון כל תחנה שנותרה) × תיקון לקוח + תיקון עומס.
 *   חציון תחנה: ימי העבודה בפועל בתחנה (מסיום התחנה הקודמת עד סיום התחנה) בעבודות שהסתיימו,
 *   לאותו מק״ט; אם אין 5 עבודות כאלה — לאותה משפחת מוצר; אחרת "מעט היסטוריה" (אין מספר ודאי).
 *   תיקון לקוח: חציון היחס בין זמן העבודה בפועל של הלקוח לבין חציון המשפחה (לפחות 3 עבודות ב־90 יום).
 *   תיקון עומס: פקעות לפניה בתור × זמן העבודה החציוני לפקע בתחנה (שעות ריצה / 8 שעות ליום עבודה).
 * דיוק: הסטייה החציונית בין הסיום שהוערך לבין הסיום בפועל, בהערכות של 30 הימים האחרונים.
 *
 * לא עושה: לא קורא למסד (risk-api.ts), לא משנה תאריכים ולא חוסם שחרור או ייצור.
 */

export const MIN_SAMPLE = 5;
export const MIN_CUSTOMER = 3;
export const HOURS_PER_DAY = 8;

export type DoneJob = {
  woId: string;
  itemCode: string;
  family: string;
  customer: string;
  doneDay: string;
  /** ימי עבודה בפועל לכל תחנה (בלי ממתין למשלוח) */
  stations: { centerId: string; days: number }[];
};

export function median(values: number[]): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** משפחת מוצר: "סוג מוצר" מהמפרט, מנורמל (רווחים, גרשיים). ריק = אין משפחה */
export function familyOf(kind: string): string {
  return kind.replace(/["״'׳]/g, "").replace(/\s+/g, " ").trim();
}

export type Pool = { basis: "item" | "family" | null; jobs: DoneJob[] };

/** העבודות הדומות: אותו מק״ט (5 ומעלה), אחרת אותה משפחה (5 ומעלה) */
export function similar(history: DoneJob[], itemCode: string, family: string): Pool {
  const byItem = history.filter((j) => j.itemCode === itemCode);
  if (byItem.length >= MIN_SAMPLE) return { basis: "item", jobs: byItem };
  if (family) {
    const byFamily = history.filter((j) => j.family === family);
    if (byFamily.length >= MIN_SAMPLE) return { basis: "family", jobs: byFamily };
  }
  return { basis: null, jobs: [...byItem, ...(family ? history.filter((j) => j.family === family && j.itemCode !== itemCode) : [])] };
}

export type StationPart = { centerId: string; days: number; samples: number; elapsed?: number; overrun?: boolean };

export type Estimate = {
  /** null = מעט היסטוריה: אין מספר ודאי */
  days: number | null;
  basis: Pool["basis"];
  sample: number;
  stations: StationPart[];
  /** תחנות שאין להן אף מדידה (גם לא בכלל המפעל) */
  missing: string[];
  customerFactor: number;
  customerSample: number;
  loadDays: number;
  ahead: number;
};

function stationMedian(jobs: DoneJob[], centerId: string): { days: number; samples: number; values: number[] } {
  const values = jobs.flatMap((j) => j.stations.filter((s) => s.centerId === centerId).map((s) => s.days));
  return { days: median(values), samples: values.length, values };
}

/**
 * מה נשאר בתחנה הנוכחית. בזמן: החציון פחות מה שכבר עבר. בחריגה (עבר יותר מהחציון) — לא "נגמר היום":
 * חציון העבודות שגם הן נמשכו יותר מזה, פחות מה שעבר; אם אף אחת לא נמשכה כל כך — יום עבודה אחד.
 * (the owner 13.12.2026, "האם המסך לומד?": פקע שחרגה קיבלה 0 כל יום, וההערכה רק זזה אחרי הסיום בפועל)
 */
export function leftAtCurrent(values: number[], elapsed: number): number {
  const typical = median(values);
  if (!(elapsed > typical)) return Math.max(0, typical - elapsed);
  const longer = values.filter((v) => v > elapsed);
  return longer.length ? Math.max(1, median(longer) - elapsed) : 1;
}

/** סך ימי העבודה של עבודה (בלי משלוח) */
function total(job: DoneJob): number {
  return job.stations.reduce((n, s) => n + s.days, 0);
}

/** תיקון לקוח: חציון (בפועל ÷ חציון המשפחה) בעבודות הלקוח מהתקופה; פחות מ־3 — 1 */
export function customerFactor(history: DoneJob[], customer: string, since: string): { factor: number; sample: number } {
  const ratios: number[] = [];
  for (const job of history) {
    if (job.customer !== customer || job.doneDay < since) continue;
    const peers = history.filter((j) => j.family === job.family && j.woId !== job.woId);
    const typical = median(peers.map(total));
    if (!(typical > 0)) continue;
    ratios.push(total(job) / typical);
  }
  if (ratios.length < MIN_CUSTOMER) return { factor: 1, sample: ratios.length };
  return { factor: Math.min(1.6, Math.max(0.7, median(ratios))), sample: ratios.length };
}

/**
 * תיקון לקוח אחד לכל לקוח בריצה: הוא עובר על כל ההיסטוריה (וחציון משפחה לכל עבודה שלו), ולכל הפקעות של הלקוח אותה תשובה.
 * המפתח הוא מערך ההיסטוריה של הריצה (computeRisk קוראת אותו פעם אחת), והזיכרון נעלם איתו. נמדד מקומית 4.11: זה 80–96% מזמן ההערכות.
 */
const factorsOfRun = new WeakMap<DoneJob[], Map<string, ReturnType<typeof customerFactor>>>();
function runFactor(history: DoneJob[], customer: string, since: string): ReturnType<typeof customerFactor> {
  let run = factorsOfRun.get(history);
  if (!run) factorsOfRun.set(history, (run = new Map()));
  const key = `${since}|${customer}`;
  let found = run.get(key);
  if (!found) run.set(key, (found = customerFactor(history, customer, since)));
  return found;
}

export function estimateRemaining(input: {
  itemCode: string;
  family: string;
  customer: string;
  /** התחנות שנותרו (כולל הנוכחית), בלי ממתין למשלוח */
  remaining: string[];
  /** ימי עבודה שהפקע כבר בתחנה הנוכחית */
  elapsedAtCurrent: number;
  ahead: number;
  /** שעות ריצה חציוניות לפקע בתחנה הנוכחית */
  handsOnHours: number;
  history: DoneJob[];
  customerSince: string;
}): Estimate {
  const pool = similar(input.history, input.itemCode, input.family);
  const cust = runFactor(input.history, input.customer, input.customerSince);
  const stations: StationPart[] = [];
  const missing: string[] = [];
  input.remaining.forEach((centerId, i) => {
    let m = stationMedian(pool.jobs, centerId);
    // למשפחה אין מדידה בתחנה הזו: כל המפעל
    if (!(m.samples > 0)) m = stationMedian(input.history, centerId);
    if (!(m.samples > 0)) {
      missing.push(centerId);
      return;
    }
    if (i === 0) {
      const left = leftAtCurrent(m.values, input.elapsedAtCurrent);
      stations.push({ centerId, days: left, samples: m.samples, elapsed: input.elapsedAtCurrent, overrun: input.elapsedAtCurrent > m.days });
    } else stations.push({ centerId, days: m.days, samples: m.samples });
  });
  const loadDays = input.ahead > 0 && input.handsOnHours > 0 ? (input.ahead * input.handsOnHours) / HOURS_PER_DAY : 0;
  const base = stations.reduce((n, s) => n + s.days, 0);
  // לא נשארה תחנה (ממתינה למשלוח): הייצור נגמר, אין מה להעריך
  const days = !input.remaining.length ? 0 : pool.basis ? Math.round((base * cust.factor + loadDays) * 2) / 2 : null;
  return { days, basis: pool.basis, sample: pool.jobs.length, stations, missing, customerFactor: cust.factor, customerSample: cust.sample, loadDays: Math.round(loadDays * 10) / 10, ahead: input.ahead };
}

export type RiskLevel = "late" | "risk" | "ok" | "unknown";

/**
 * רמה ופער בימי עבודה. באיחור: הנדרש כבר עבר. בסיכון: ההערכה גדולה מהימים שנותרו. בזמן: אחרת.
 * בלי הערכה (מעט היסטוריה) ועוד לא עבר: לא ידוע — לא ממציאים.
 */
export function riskOf(daysLeft: number, estimate: number | null): { level: RiskLevel; gap: number | null } {
  if (daysLeft < 0) return { level: "late", gap: estimate === null ? -daysLeft : Math.ceil(estimate - daysLeft) };
  if (estimate === null) return { level: "unknown", gap: null };
  const gap = Math.ceil(estimate - daysLeft);
  return gap > 0 ? { level: "risk", gap } : { level: "ok", gap };
}

/**
 * הערכה אחת לכל פקע לדיוק: הראשונה בתקופה (הרחוקה ביותר מהסיום). הערכה נשמרת כל יום, והאחרונות (יום לפני הסיום) כמעט תמיד צודקות —
 * כשכל אחת נספרה, פקע אחת עם 16 ימים "קנתה" את החציון. (the owner 13.12.2026: "33 הערכות" היו 9 פקעות)
 */
export function firstPerJob<T extends { woId: string; estDay: string }>(rows: T[]): T[] {
  const first = new Map<string, T>();
  for (const r of rows) {
    const had = first.get(r.woId);
    if (!had || r.estDay < had.estDay) first.set(r.woId, r);
  }
  return [...first.values()];
}

/** דיוק: חציון הסטייה המוחלטת (ימי עבודה) בין הסיום שהוערך לסיום בפועל */
export function accuracy(errors: number[]): { days: number | null; sample: number } {
  if (errors.length < MIN_SAMPLE) return { days: null, sample: errors.length };
  return { days: Math.round(median(errors.map(Math.abs)) * 10) / 10, sample: errors.length };
}

/** ימי עבודה בלי תנועה בתחנה שמהם פקע "תקועה" (ברירת המחדל במסך; אפשר לבחור אחר) */
export const STUCK_DAYS = 3;
/** תנועה בימים האלה (ימי עבודה) — "מתקדמת", גם אם באיחור */
export const MOVING_DAYS = 2;

export type CauseKind = "draft" | "opened_late" | "no_reports" | "stuck" | "overrun" | "slip" | "moving" | "";
export type Cause = { kind: CauseKind; text: string };

/**
 * הסיבה העיקרית לשורה — אחת, לפי הסדר: לא שוחררה; נפתחה אחרי האספקה (האיחור לא נוצר ברצפה); אין דיווח באף תחנה;
 * תקועה X ימים בתחנה בלי תנועה; חריגה מהזמן הרגיל של התחנה; סיבת הזזת התאריך האחרונה; ואם יש תנועה אחרונה — מתקדמת.
 */
export function causeOf(f: {
  status: string;
  openedAfterDue: boolean;
  reported: boolean;
  stuckDays: number;
  stuckLimit: number;
  station: string;
  overrunAt: string;
  lastReason: string;
}): Cause {
  if (f.status === "draft") return { kind: "draft", text: "עדיין לא שוחררה לרצפה" };
  if (f.openedAfterDue) return { kind: "opened_late", text: "נפתחה אחרי תאריך האספקה" };
  if (!f.reported) return { kind: "no_reports", text: `אין דיווח בתחנות · עכשיו ב${f.station}` };
  if (f.stuckDays >= f.stuckLimit) return { kind: "stuck", text: `תקועה ${f.stuckDays} ימי עבודה ב${f.station} בלי תנועה` };
  if (f.overrunAt) return { kind: "overrun", text: `חריגה מהזמן הרגיל ב${f.overrunAt}` };
  if (f.lastReason) return { kind: "slip", text: `הזזת תאריך: ${f.lastReason}` };
  if (f.stuckDays <= MOVING_DAYS) return { kind: "moving", text: `מתקדמת · תנועה אחרונה לפני ${f.stuckDays ? `${f.stuckDays} ימי עבודה` : "היום"}` };
  return { kind: "", text: "" };
}

/** טקסט האיחור: עם הערכה — פער מול ההערכה; בלי הערכה — רק כמה ימי עבודה עברו מהאספקה (לא "פער") */
export function lateText(r: { daysLate: number; gap: number | null; hasEstimate: boolean }): string {
  if (r.hasEstimate && r.gap !== null) return `פער ${r.gap > 0 ? `+${r.gap}` : r.gap} ימי עבודה מול ההערכה`;
  if (r.daysLate > 0) return `${r.daysLate} ימי עבודה אחרי האספקה`;
  return "";
}

/** פקע מהמערכת הישנה שתאריך האספקה שלה עבר לפני יותר מזה — "ישנה", לא סיכון של היום */
export const STALE_DAYS = 60;

/**
 * מה לא שייך לדף סיכון האספקה (מוסתר כברירת מחדל, עם ספירה):
 * • "ship" — הייצור הסתיים והפקע ממתינה למשלוח; היא במסך המשלוחים, לא בסיכון ייצור.
 * • "stale" — פקע שיובאה מהמערכת הישנה ותאריך האספקה שלה עבר מזמן (יותר מ־STALE_DAYS) — יושבת שם שנים, לא סיכון של היום.
 * staleBefore: היום פחות STALE_DAYS (מחושב אצל הקורא). null — רלוונטית.
 */
export function hiddenReason(row: { stationId: string; legacy: boolean; due: string }, staleBefore: string): "ship" | "stale" | null {
  if (row.stationId === "ship") return "ship";
  if (row.legacy && row.due && row.due < staleBefore) return "stale";
  return null;
}

/**
 * מה נכנס למייל היומי: מה שנבחר במסך (אם נבחר), אחרת רק התקועות — STUCK_DAYS ימי עבודה ומעלה בלי תנועה.
 * פקע באיחור שמתקדמת לא נכנסת: אין מה לעשות איתה היום.
 */
export function mailRows<T extends { woId: string; status: string; stuckDays: number }>(rows: T[], woIds?: string[]): T[] {
  if (woIds?.length) {
    const want = new Set(woIds);
    return rows.filter((r) => want.has(r.woId));
  }
  return rows.filter((r) => r.status === "released" && r.stuckDays >= STUCK_DAYS);
}
