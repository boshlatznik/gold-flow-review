/**
 * החלק של השרת במשותף ל"פתיחת מפעל בעצמי" (ראו signup-shared.ts): מלכודת ובדיקת רובוט, מייל תפוס, יצירת משתמש עם סיסמה,
 * וקישור חד־פעמי לאישור מייל (נשמר רק הגיבוב). server-only.
 *
 * מה האשף של מפעל אמיתי (/start) מייבא:
 *   import { signupGate, emailInUse, hashSignupPassword, insertCredentialUser, newVerifyToken, verifyHash } from "@/lib/signup/signup-shared.server";
 *   import { signupFieldIssue, signupRateIssue, SIGNUP_TRAP_FIELD } from "@/lib/signup/signup-shared";
 */
import { createHash, randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";

/** המלכודת ואז בדיקת הרובוט (Vercel BotID). "trap" = מישהו מילא את השדה הסמוי; "bot" = BotID זיהה רובוט. null = עובר */
export async function signupGate(f: { trap: string }): Promise<"trap" | "bot" | null> {
  if (f.trap) return "trap";
  const { isBotRequest } = await import("@/lib/auth/bot-check.server");
  return (await isBotRequest()) ? "bot" : null;
}

/** המייל כבר רשום (כל משתמש, גם של מפעל רגיל) — לא מצטרפים אליו ולא משנים אותו */
export async function emailInUse(sql: Sql, email: string): Promise<boolean> {
  const taken = await sql<{ n: number }>`select count(*)::int as n from "user" where lower(email) = ${email.toLowerCase()}`;
  return Number(taken[0]?.n) > 0;
}

export async function hashSignupPassword(password: string): Promise<string> {
  const { hashPassword } = await import("better-auth/crypto");
  return hashPassword(password);
}

/** משתמש + חשבון סיסמה (better-auth). המייל לא מאומת עד הקישור. הקורא עוטף ב־transaction עם שאר השורות של המפעל */
export async function insertCredentialUser(tx: Sql, u: { userId: string; name: string; email: string; passwordHash: string }): Promise<void> {
  await tx`
    insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
    values (${u.userId}, ${u.name}, ${u.email}, ${false}, now(), now())
  `;
  await tx`
    insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
    values (${crypto.randomUUID()}, ${u.userId}, ${"credential"}, ${u.userId}, ${u.passwordHash}, now(), now())
  `;
}

/** קישור חד־פעמי חדש לאישור המייל: נשמר רק הגיבוב, הקישור הקודם מפסיק לעבוד */
export function newVerifyToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: verifyHash(token) };
}

export function verifyHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
