/**
 * "להתנתק?" — one question, two uses (the owner 14.12.2026):
 *  - an owner's session: "חיבור יוזר בעלים יעלה הודעה בכל פעם שאין תגובה באתר במשך 10 דק - היוזר ישאל האם להתנתק".
 *  - (next) a computer still signed in as a worker who clocked out: "התראה כמו אצל הבעלים - אותה שיטה", with the user's name.
 * No answer within ANSWER_MS = that computer signs out. Nothing here asks the server: the minutes are counted in the browser.
 * Pure, no imports, so node's own test runner reads it (sign-out-prompt.test.ts).
 */

/** an owner with no mouse, key, scroll or touch for 10 minutes, in any tab of the site: the question shows */
export const OWNER_IDLE_MS = 10 * 60_000;
/** the question waits 5 minutes for an answer; none = sign out (the plan the owner approved 14.12) */
export const ANSWER_MS = 5 * 60_000;
/** the last activity, shared by the site's tabs in this browser (one busy tab keeps the others signed in) */
export const ACTIVITY_KEY = "gf-last-activity";
/** activity is written to the shared key at most this often (a moving mouse would write on every pixel) */
export const ACTIVITY_WRITE_MS = 15_000;

export type AskStage = { stage: "none" } | { stage: "ask"; secondsLeft: number } | { stage: "signOut" };

/** where an owner's session stands, from the last activity (ms) */
export function ownerIdleStage(lastActiveMs: number, nowMs: number, idleMs = OWNER_IDLE_MS, answerMs = ANSWER_MS): AskStage {
  const quiet = Math.max(0, nowMs - lastActiveMs);
  if (quiet >= idleMs + answerMs) return { stage: "signOut" };
  if (quiet >= idleMs) return { stage: "ask", secondsLeft: Math.ceil((idleMs + answerMs - quiet) / 1000) };
  return { stage: "none" };
}

/** a question already on screen since askedAt: how long is left, or sign out */
export function answerStage(askedAtMs: number, nowMs: number, answerMs = ANSWER_MS): AskStage {
  const waited = Math.max(0, nowMs - askedAtMs);
  if (waited >= answerMs) return { stage: "signOut" };
  return { stage: "ask", secondsLeft: Math.ceil((answerMs - waited) / 1000) };
}

/** the latest activity: this tab's own, or what another tab wrote to the shared key (a broken value counts as none) */
export function latestActivity(shared: string | null | undefined, mine: number): number {
  const n = Number(shared);
  return Number.isFinite(n) && n > 0 ? Math.max(n, mine) : mine;
}

/** who gets the owner question: a manager with the owner role, in a regular plant (not a trial buyer, not a supplier's user) */
export function asksOwner(p: { role: string; roles: readonly string[]; trial?: unknown; partnerId?: string } | null | undefined): boolean {
  return Boolean(p && p.role === "manager" && p.roles.includes("owner") && !p.trial && !p.partnerId);
}

/**
 * the owner's private devices are never asked (the owner 16.12.2026: "אין צורך לנתק במכשיר הפרטי שלי הוא מוגן בסיסמה"):
 * - a phone (the site on a phone-sized screen, or the app on it): it is his own and locked by its own password.
 * - a computer or tablet marked "מכשיר פרטי" from the question itself (this browser remembers it, PRIVATE_DEVICE_KEY).
 */
export const PRIVATE_DEVICE_KEY = "gf-owner-private-device";
export function ownerAskedHere(device: { phone: boolean; privateMark: string | null | undefined }): boolean {
  return !device.phone && device.privateMark !== "1";
}

/** 287 → "4:47" (left to right in every language) */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
