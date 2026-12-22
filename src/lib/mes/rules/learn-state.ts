/**
 * The four states of something the intake learned from the office (docs/specs/intake-learning-build.md §1.5–1.6, owner 26.11.2026:
 * "זה צריך להיות מנגנון משתפר מהפעם הראשונה"): a customer's item-memory entry (rules/intake-item-memory.ts), and a field rule (stage B).
 *
 * - trial: it acts from the first time, marked strongly. A correction while on trial replaces it at once (the caller does that:
 *   a trial has no misses).
 * - established: the office kept its value LEARN_ESTABLISH_AT times.
 * - flagged: established, and corrected once. Still used, and shown to the owner.
 * - off: corrected LEARN_STOP_AT times after it was established. Not used any more.
 *
 * Pure, and with no knowledge of what is being learned: hits are saves that kept the value, misses are corrections counted against
 * an established value.
 */
export type LearnState = "trial" | "established" | "flagged" | "off";

/** saves that kept the value before it is established */
export const LEARN_ESTABLISH_AT = 3;
/** corrections of an established value that turn it off (one flags it) */
export const LEARN_STOP_AT = 2;

export function learnState(hits: number, misses: number): LearnState {
  if (misses >= LEARN_STOP_AT) return "off";
  if (misses >= 1) return "flagged";
  return hits >= LEARN_ESTABLISH_AT ? "established" : "trial";
}

/** may it act on a read */
export const learnActs = (state: LearnState) => state !== "off";

/**
 * What a save does to the counters. kept — the office saved the value as it was offered. A correction on trial is not counted here:
 * `replace` tells the caller to take the saved value and start again (hits 0, misses 0).
 */
export function learnAfterSave(hits: number, misses: number, kept: boolean): { hits: number; misses: number; replace: boolean } {
  const state = learnState(hits, misses);
  if (state === "off") return { hits, misses, replace: false };
  if (kept) return { hits: hits + 1, misses, replace: false };
  if (state === "trial") return { hits: 0, misses: 0, replace: true };
  return { hits, misses: misses + 1, replace: false };
}
