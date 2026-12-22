/**
 * איפה רצות הבדיקות של GitHub (הבעלים 14.12.2026, אחרי שתקציב GitHub Actions נגמר: "תבנה תוכנית בדיקות ב gold server").
 * משתנה המאגר CI_RUNS_ON קובע לאן הולכות העבודות בלי סודות (scripts/ci-runner-routing.mjs):
 *   • ["self-hosted","gold-ci"] — מריץ הבדיקות ב־GOLD SERVER (תפקיד ci בתוכנת השרת, מודול ci-runner)
 *   • "ubuntu-latest" — המריצים של GitHub, כמו קודם
 * הכלל: מריץ חי (hello ב־35 הדקות האחרונות ו־ci-runner במצב running) — לשרת; אין מריץ חי — חזרה ל־GitHub, תקלה ווואטסאפ להבעלים.
 * בלי מסד ובלי רשת: הקובץ הזה רק מחליט. הצד של השרת ב־runner-route.server.ts.
 */

export const RUNS_ON_SELF = '["self-hosted","gold-ci"]';
export const RUNS_ON_GITHUB = '"ubuntu-latest"';
/** hello כל 15 דקות (±15%) ופעמיים בלי תשובה = המחשב כבר לא נחשב חי; כמו serverState "late" */
export const RUNNER_HELLO_MINUTES = 35;

export type RunnerServer = { computer: string; revoked: boolean; lastHelloAt: string | null; ciState: string | null };

/** המחשבים שהמריץ שלהם חי עכשיו */
export function liveRunners(servers: readonly RunnerServer[], now: Date): string[] {
  return servers
    .filter((s) => !s.revoked && s.ciState === "running" && s.lastHelloAt && now.getTime() - Date.parse(s.lastHelloAt) <= RUNNER_HELLO_MINUTES * 60_000)
    .map((s) => s.computer);
}

/** הערך של המשתנה כפי ש־GitHub מחזיר אותו, מנורמל: self / github / other (ערך שמישהו כתב ביד — לא נוגעים בו) / unset */
export function readRunsOn(value: string | null): "self" | "github" | "other" | "unset" {
  if (value === null) return "unset";
  const v = value.replace(/\s+/g, "");
  if (v === RUNS_ON_SELF) return "self";
  if (v === RUNS_ON_GITHUB || v === "ubuntu-latest") return "github";
  return "other";
}

export type RouteDecision = { set: string | null; to: "self" | "github" | null; alert: "down" | null; resolve: boolean };

/**
 * מה לעשות עכשיו. ערך שנכתב ביד (other) — לא נוגעים, כדי שהבעלים או ה־CTO יוכלו לנעול ידנית. בלי מריץ חי ומשתנה שמצביע לשרת — חזרה
 * ל־GitHub והתראה; מריץ חי ומשתנה שלא מצביע אליו — מעבר לשרת וסגירת התקלה.
 */
export function decideRoute(current: string | null, live: readonly string[]): RouteDecision {
  const cur = readRunsOn(current);
  if (cur === "other") return { set: null, to: null, alert: null, resolve: false };
  if (live.length > 0) return cur === "self" ? { set: null, to: null, alert: null, resolve: true } : { set: RUNS_ON_SELF, to: "self", alert: null, resolve: true };
  if (cur === "self") return { set: RUNS_ON_GITHUB, to: "github", alert: "down", resolve: false };
  return { set: null, to: null, alert: null, resolve: false };
}
