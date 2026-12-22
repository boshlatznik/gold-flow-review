/**
 * The hours page asks "להישאר מחובר?" before it leaves (the owner 13.12.2026: "תעלה הודעה האם להישאר - אם לא עונים יוצא
 * ממסך זה"). Signing in on every visit stays as it is. Pure, no imports, so node's own test runner reads it.
 */

/** no touch, key or click for 4 minutes: the question shows */
export const IDLE_WARN_MS = 4 * 60_000;
/** one more minute with no answer: the page leaves */
export const IDLE_EXIT_MS = 5 * 60_000;

export type IdleStage = { stage: "active" } | { stage: "warn"; secondsLeft: number } | { stage: "exit" };

/** where the page stands, from the last time the person did something on it */
export function idleStage(lastActiveMs: number, nowMs: number, warnMs = IDLE_WARN_MS, exitMs = IDLE_EXIT_MS): IdleStage {
  const idle = Math.max(0, nowMs - lastActiveMs);
  if (idle >= exitMs) return { stage: "exit" };
  if (idle >= warnMs) return { stage: "warn", secondsLeft: Math.ceil((exitMs - idle) / 1000) };
  return { stage: "active" };
}
