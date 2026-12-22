/**
 * שחזור סיסמה של קונה במפעל ניסיון (מודול trial_demo): הקובץ היחיד שמייל השחזור של הליבה (mail/recovery.server.ts) מייבא.
 * נפרד מ־trial-hook.ts בכוונה: recovery.server נטען מהשער (auth/server.ts), ו־trial-hook מגיע ל־API של הניסיון והרצפה —
 * ייבוא כזה היה סוגר מעגל עד hash-query.server (hash-bell.test.ts "no import in a cycle"). כאן רק מייל ופעולות סשן.
 */
export async function sendTrialRecoveryMail(user: { id: string; email: string; name?: string | null }, url: string): Promise<void> {
  return (await import("@/modules/trial_demo/server/recovery.server")).sendTrialReset(user, url);
}

export async function afterTrialPasswordReset(user: { id: string; email: string; name?: string | null }): Promise<void> {
  return (await import("@/modules/trial_demo/server/recovery.server")).afterTrialPasswordReset(user);
}
