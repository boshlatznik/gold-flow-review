/**
 * שלב כרטיסי הפריט (תיקון חירום 23.11, B) לא מנסה שוב לבד: pending() מוריד את דגל השידור, ואם כל התעודות עדיין צריכות כרטיס,
 * buildHashFiles החזיר phase "cards" בלי להרים אותו מחדש — והסוכן שמע רק פעימות עד הריצה השעתית או תעודה חדשה (23.11 16:40, M00257).
 * כאן הכללים, בלי מסד: מתי מרימים את הדגל שוב (לכל היותר פעם בעשר דקות), ומתי שלב כרטיסים שלא נסגר בדיווח נחשב שנתקע.
 * המצב נשמר ב־hash_sync.last_report (cardsPhase): דיווח של הסוכן מחליף את last_report כולו, ולכן מוחק אותו — זה סוף ההמתנה.
 */

/** הרמה חוזרת של הדגל: לכל היותר פעם בעשר דקות לכל מפעל */
export const CARDS_RETRY_MS = 10 * 60 * 1000;
/** שלב כרטיסים בלי דיווח אחריו: אחרי רבע שעה הסיבה על המסך היא שהמחשב שמריץ את הקליטה לא הגיב */
export const CARDS_STALE_MS = 15 * 60 * 1000;

export const CARDS_STALE_TEXT = "קליטת כרטיסי פריט לא הסתיימה — המחשב שמריץ את הקליטה לא הגיב";

/** תחילת ההודעה ב־last_error כששלב כרטיסים נשלח (hash-sync.server.ts). רק טקסט שמתחיל בה מוחלף בהודעת התקיעה — שגיאה שהסוכן דיווח לא נדרסת */
export const CARDS_SENT_PREFIX = "כרטיסי פריט חדשים נשלחו לקליטה";

/**
 * שלב כרטיסי הלקוח (HESHIN לבדו, לפני התעודות; המעבר ל־MAIN_SERVER 23.11) משתמש באותו מצב ובאותם כללים: הרמה חוזרת של הדגל ותקיעה אחרי רבע שעה.
 * ההודעות שלו נפרדות, כדי שהמסך יגיד איזה כרטיס מחכה
 */
export const ACCOUNTS_SENT_PREFIX = "כרטיסי לקוח חדשים נשלחו לקליטה";
export const ACCOUNTS_STALE_TEXT = "קליטת כרטיסי לקוח לא הסתיימה — הסוכן בשרת חשבשבת לא דיווח";

/**
 * firstAt: מתי נשלח שלב הכרטיסים הראשון שעוד לא נענה בדיווח (נשמר לאורך כל הניסיונות החוזרים, עד דיווח או יציאה מהשלב) — ממנו נמדדים 15 הדקות ·
 * at: מתי נשלח האחרון · raisedAt: מתי הוגבה הדגל לאחרונה בגללו · expired: כבר נכתבה הודעת התקיעה
 */
export type CardsPhaseState = { firstAt: number; at: number; raisedAt: number; expired?: boolean };

export function readCardsPhase(value: unknown): CardsPhaseState | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const at = Number(v.at);
  const raisedAt = Number(v.raisedAt);
  const firstAt = Number(v.firstAt);
  if (!Number.isFinite(at) || at <= 0) return null;
  // מצב שנשמר לפני התיקון (#119) לא ידע firstAt: מתחילים ממנו מהשליחה האחרונה
  return { firstAt: Number.isFinite(firstAt) && firstAt > 0 ? Math.min(firstAt, at) : at, at, raisedAt: Number.isFinite(raisedAt) ? raisedAt : 0, ...(v.expired === true ? { expired: true } : {}) };
}

/** להרים את הדגל? פעם ראשונה — כן; אחר כך רק אחרי עשר דקות מההרמה הקודמת */
export function cardsRetryDue(prev: CardsPhaseState | null, now: number): boolean {
  return !prev || !prev.raisedAt || now - prev.raisedAt >= CARDS_RETRY_MS;
}

/** המצב אחרי שליחת שלב כרטיסים עכשיו */
export function nextCardsPhase(prev: CardsPhaseState | null, now: number): { state: CardsPhaseState; raise: boolean } {
  const raise = cardsRetryDue(prev, now);
  // firstAt ו־expired נשמרים לאורך הניסיונות החוזרים: רק דיווח (או יציאה מהשלב) מוחק את המצב
  return { raise, state: { firstAt: prev?.firstAt ?? now, at: now, raisedAt: raise ? now : (prev?.raisedAt ?? 0), ...(prev?.expired ? { expired: true } : {}) } };
}

/** שלב כרטיסים שנשלח לראשונה לפני יותר מרבע שעה ולא בא אחריו דיווח (גם כשהסוכן ממשיך לנסות), והודעת התקיעה עוד לא נכתבה */
export function cardsStale(state: CardsPhaseState | null, now: number): boolean {
  return Boolean(state && !state.expired && now - state.firstAt >= CARDS_STALE_MS);
}

/**
 * שלב כרטיסי לקוח שנכשל (13-14.12, חשבון 16001): Masofon2 לא קולטת HESHIN (Heshin.prm לא נמצא), הסוכן מדווח accounts-failed, והאתר
 * צלצל לריצה הבאה כל דקה (תעודות מסוג אחר בתור) — אותו קובץ נשלח לקליטה ~60 פעם בשעה. אחרי כישלון: המפתחות שנכשלו לא נשלחים שוב
 * שעה, התעודות שלהם מחכות עם הסבר, ושאר התעודות יוצאות כרגיל. אחרי השעה — ניסיון אחד, ושוב שעה אם נכשל.
 */
export const ACCOUNTS_FAILED_BACKOFF_MS = 60 * 60 * 1000;
/** the temporary-store key of the keys held after accounts-failed (hash-sync.server.ts sets it, hash-account.server.ts lifts it) */
export const accountsFailedKey = (plantId: string) => `hash-acct-failed:${plantId}`;
export type AccountsFailed = { keys: string[]; until: number };

/** המפתחות מהודעת הסוכן "כרטיסי לקוח לא נקלטו בחשבשבת: 16001, 16002 · ..." (hash-sync.ps1); בלי רשימה — מה שנשלח בשלב האחרון */
export function failedAccountKeys(text: string, sent: string[] = []): string[] {
  const m = /כרטיסי לקוח לא נקלטו בחשבשבת:\s*([0-9,\s]+)/.exec(String(text ?? ""));
  const keys = m ? m[1]!.split(/[,\s]+/).filter((k) => /^\d{3,9}$/.test(k)) : [];
  return [...new Set(keys.length ? keys : sent.filter((k) => /^\d{3,9}$/.test(k)))];
}

export function readAccountsFailed(value: unknown, now: number): AccountsFailed | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const until = Number(v.until);
  const keys = Array.isArray(v.keys) ? v.keys.map(String).filter((k) => /^\d{3,9}$/.test(k)) : [];
  return keys.length && Number.isFinite(until) && until > now ? { keys, until } : null;
}
