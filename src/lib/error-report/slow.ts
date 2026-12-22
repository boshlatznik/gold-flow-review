/**
 * פעולות שרת איטיות (מפרט 05A, 22.11.2026): שם קריא לכל פעולה, ומתי לכתוב ביומן ומתי לשלוח אזהרה ל־Sentry.
 *
 * מזהה פעולת שרת הוא גיבוב, ולכן ב־Vercel Observability רואים `/_serverFn/<hash>` ולא יודעים מה איטי. ה־middleware מקבל מ־TanStack
 * את שם הקובץ והפעולה (serverFnMeta), וכאן נבנה מהם שם קריא (hash-query.hashReport) — בלי לשנות את המזהים עצמם. את שינוי המזהים (generateFunctionId)
 * דוחים עד ש־Skew Protection חי (מפרט 01).
 *
 * טהור: בלי SDK ובלי מסד, נבדק בבדיקות השרת (_test/db/slow-fn.test.ts).
 */

/** מעל זה — שורת יומן אחת (console.warn, JSON) */
export const SLOW_LOG_MS = 3000;
/** מעל זה, ולא ברשימת ההמתנה — אזהרה ל־Sentry */
export const SLOW_REPORT_MS = 15_000;

/** שם קריא: קובץ.פעולה. בקובץ בשם api / index — עם שם התיקייה (purchasing.api.purchaseToday) */
export function fnLabel(meta: { filename: string; name: string }): string {
  const parts = meta.filename.replace(/\\/g, "/").split("/");
  const base = (parts.pop() ?? "").replace(/\.(server\.)?tsx?$/, "").replace(/[^A-Za-z0-9_-]/g, "_");
  const parent = (parts.pop() ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
  const file = (base === "api" || base === "index") && parent ? `${parent}.${base}` : base;
  const fn = meta.name.replace(/_createServerFn_handler$/, "").replace(/[^A-Za-z0-9_-]/g, "_");
  return `${file}.${fn}`;
}

/**
 * פעולות שמחכות בכוונה לתשובה מחשבשבת (עד 18–20 שניות; 05B יהפוך אותן לשאילתה חוזרת קצרה). לא נשלחות כאזהרה, כי הן לא איטיות
 * אלא ממתינות. עדיין נכתבות ביומן.
 */
const LONG_POLL = [/^hash-query\./, /^material-item\./, /^materials\.(requestMaterial|findMaterialItem)$/, /^mail\.hashCheckProposal$/, /^purchasing\.api\./];

export function isLongPoll(label: string): boolean {
  return LONG_POLL.some((re) => re.test(label));
}

export type SlowLevel = "none" | "log" | "report";

export function classifySlow(label: string, ms: number): SlowLevel {
  if (!Number.isFinite(ms) || ms < SLOW_LOG_MS) return "none";
  if (ms > SLOW_REPORT_MS && !isLongPoll(label)) return "report";
  return "log";
}

/** שורת היומן. plant: מזהה המפעל (לא סוד), status: ok / error */
export function slowLogLine(o: { id: string; label: string; ms: number; plant: string; status: "ok" | "error" }): string {
  return JSON.stringify({ t: "slow-fn", id: o.id, fn: o.label, ms: Math.round(o.ms), plant: o.plant, status: o.status });
}

/** אזהרה אחת לכל פעולה בכל חלון (ברירת מחדל 10 דקות) במופע שרת: פעולה איטית שחוזרת לא מציפה את Sentry */
export function createReportLimiter(windowMs = 10 * 60_000, clock: () => number = Date.now) {
  const last = new Map<string, number>();
  return (label: string): boolean => {
    const now = clock();
    const at = last.get(label);
    if (at !== undefined && now - at < windowMs) return false;
    last.set(label, now);
    if (last.size > 500) last.delete(last.keys().next().value as string);
    return true;
  };
}
