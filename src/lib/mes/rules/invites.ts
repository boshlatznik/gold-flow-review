/**
 * הזמנה לפתיחת מפעל (הבעלים 9.12.2026: "אני אשלח לינק ללקוח לפתיחה - זה יפתח הכל"; מיגרציה 0359). כללים טהורים, בלי מסד:
 * מצב ההזמנה, התוקף, צורת הקישור, ומתי חשבון שלא אושר במייל נחשב נטוש (המייל שלו חוזר להיות פנוי).
 */

/** תוקף ברירת המחדל של הזמנה, ובין מה למה מותר */
export const INVITE_DAYS_DEFAULT = 7;
export const INVITE_DAYS_MIN = 1;
export const INVITE_DAYS_MAX = 30;

/** חשבון ב־/start שלא אישר את המייל ולא פתח מפעל — אחרי כמה שעות המייל פנוי שוב (סגירת "תפיסת מייל") */
export const UNCONFIRMED_FREE_HOURS = 24;

export type InviteStatus = "active" | "used" | "revoked" | "expired";

export type InviteRowLike = {
  used_at: string | Date | null;
  revoked_at: string | Date | null;
  expires_at: string | Date;
};

/** מצב ההזמנה. ביטול גובר על הכל; אחר כך — נוצלה; אחר כך — פג תוקף */
export function inviteStatus(row: InviteRowLike, now: Date = new Date()): InviteStatus {
  if (row.revoked_at) return "revoked";
  if (row.used_at) return "used";
  if (new Date(row.expires_at).getTime() <= now.getTime()) return "expired";
  return "active";
}

/** ימי תוקף שנשלחו מהמסך: מספר שלם בטווח, אחרת ברירת המחדל */
export function inviteDays(value: unknown): number {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n) || n <= 0) return INVITE_DAYS_DEFAULT;
  return Math.min(INVITE_DAYS_MAX, Math.max(INVITE_DAYS_MIN, n));
}

/** הקישור: inv_ + 32 תווים (base64url של 24 בתים). רק צורה — לא אומר שההזמנה קיימת */
export const INVITE_TOKEN = /^inv_[A-Za-z0-9_-]{32}$/;
export function looksLikeInvite(token: unknown): token is string {
  return typeof token === "string" && INVITE_TOKEN.test(token);
}

/** הקישור שנשלח ללקוח */
export function inviteUrl(site: string, token: string): string {
  return `${site.replace(/\/+$/, "")}/start?invite=${encodeURIComponent(token)}`;
}

/** חשבון שלא אושר במייל, בלי מפעל, שנפתח לפני יותר מ־24 שעות — נטוש: מותר לפנות את המייל שלו */
export function unconfirmedAbandoned(j: { email_verified_at: string | Date | null; plant_id: string | null; started_at: string | Date }, now: Date = new Date()): boolean {
  if (j.email_verified_at || j.plant_id) return false;
  return now.getTime() - new Date(j.started_at).getTime() >= UNCONFIRMED_FREE_HOURS * 3600_000;
}

/** מפתח הודעת השגיאה לפי מצב ההזמנה (מה שהלקוח רואה ב־/start) */
export function inviteRefusal(status: InviteStatus | "missing"): "start.err.inviteOnly" | "start.err.inviteUsed" | "start.err.inviteExpired" {
  if (status === "used") return "start.err.inviteUsed";
  if (status === "expired") return "start.err.inviteExpired";
  return "start.err.inviteOnly";
}
