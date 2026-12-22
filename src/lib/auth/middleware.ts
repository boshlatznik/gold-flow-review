import { createMiddleware } from "@tanstack/react-start";
import { isTrialUserId } from "./trial-user";

/**
 * Auth middleware for server functions — the standard way to get the caller's
 * verified user id. When deployed the session cookie is same-origin and rides
 * along automatically. In the live preview the client also forwards the bearer
 * token (partitioned cookies) via the `.client` hook below — call sites do not
 * thread it themselves.
 *
 *   import { createServerFn } from "@tanstack/react-start";
 *   import { getSql } from "@/lib/db";
 *   import { authMiddleware } from "@/lib/auth/middleware";
 *
 *   export const listTodos = createServerFn({ method: "GET" })
 *     .middleware([authMiddleware])
 *     .handler(async ({ context }) => {
 *       const sql = await getSql();
 *       return sql`select * from todos where user_id = ${context.userId}`;
 *     });
 *
 * Signed out with auth on (live preview included) -> throws `UnauthorizedError`
 * (see `verify.server.ts`). With auth disabled (`VITE_AUTH_ENABLED=false`, the
 * shipped default) it resolves the shared dev user — but throws instead when a
 * `DATABASE_URL` is also set, so an app without sign-in must not use this at
 * all. On the auth-on path, use it on every server function that touches
 * per-user data and scope every query by `context.userId`.
 *
 * מפעלי ניסיון (קונה מבחוץ, משתמש "trial-…"): authMiddleware דוחה אותם כאן, לפני כל שאילתה — כל פעולה של המערכת סגורה
 * להם (מייל, מדפסות, מערכת ישנה, הגדרות, נתונים). רק פעולה שנפתחה לניסיון במפורש משתמשת ב־trialAuthMiddleware
 * (api/trial.ts, קריאת קובץ, טעינת המפעל), ושם requireMember({ trial: true }) והנעילה אחרי 30 יום.
 */
/**
 * gate: site login from the attendance clock (the owner 14.12.2026, rules/login-gate.ts). A member the gate applies to, with no permission, is
 * refused here ("LoginGate:<state>:<name>") before any handler. Off only for the calls a not-clocked-in session needs: the punch itself,
 * loading the profile (bootstrap reads the state for the screen), "להישאר מחובר" and the screen language (clockAuthMiddleware,
 * profileAuthMiddleware). No query for a member the gate doesn't apply to or who is allowed: the flag rides the cached member row.
 */
function sessionMiddleware(allowTrial: boolean, gate = true) {
  return createMiddleware({ type: "function" })
    .client(async ({ next }) => {
      // Live preview (partitioned iframe): the session rides a bearer token, not a
      // cookie, so forward it to the server. Null when deployed (cookie auth), so
      // this is a no-op there.
      const { getBearerToken } = await import("./client");
      return next({ sendContext: { bearerToken: getBearerToken() ?? undefined } });
    })
    .server(async ({ next, context }) => {
      // ONLY import `*.server` modules here. This file is dual client/server
      // (bearer hook on the client). A plain `./isolation` path was renamed to
      // `isolation.server.ts` — keep this import in sync so image `tsc` resolves
      // it, and so Vite does not ship `@tanstack/react-start/server` to the browser.
      const { assertSameSiteRequest } = await import("./isolation.server");
      // אסימון ה־OIDC של Vercel (לקריאות AI דרך ה־Gateway) — מגיע בכותרת של כל בקשה
      (await import("./oidc.server")).noteOidcFromRequest();
      // Reject scripted cross-site/sibling requests before touching per-user data.
      assertSameSiteRequest();
      const { requireSessionUser } = await import("./verify.server");
      const { userId, session } = await requireSessionUser(context.bearerToken);
      if (!allowTrial && isTrialUserId(userId)) throw new Error("Not available in the trial");
      if (gate && !isTrialUserId(userId)) await (await import("@/lib/mes/login-gate-hook")).assertLoginGate(userId, session);
      return next({ context: { userId, session } });
    });
}

export const authMiddleware = sessionMiddleware(false);

/** the punch, the phone's enrolment and "להישאר מחובר": open to a session with no clock permission (rules/login-gate.ts) */
export const clockAuthMiddleware = sessionMiddleware(false, false);

/** loading the profile (bootstrap): also a trial buyer's, and also with no clock permission — the screen shows the state it returns */
export const profileAuthMiddleware = sessionMiddleware(true, false);

/** פעולה שנפתחה למפעל ניסיון (וגם למשתמשי המפעל): api/trial.ts, readOrderStream, bootstrap */
export const trialAuthMiddleware = sessionMiddleware(true);

/**
 * פעולה ציבורית בלי התחברות (הדלת של מפעל הניסיון — startTrial): רק בדיקת אתר־אחות, וגיבוב כתובת ה־IP
 * להגבלת פתיחות ממקום אחד (הכתובת עצמה לא נשמרת).
 */
export const publicMiddleware = createMiddleware({ type: "function" }).server(async ({ next }) => {
  const { assertSameSiteRequest } = await import("./isolation.server");
  const { clientIpHash } = await import("./client-ip.server");
  assertSameSiteRequest();
  return next({ context: { ipHash: clientIpHash() } });
});

/**
 * דף התמחור לסוכן שטח (api/agent.ts): בלי התחברות — קוד הגישה בקישור הוא ההרשאה (נבדק בכל פעולה). כמו publicMiddleware,
 * ובנוסף אסימון ה־OIDC של Vercel מהבקשה — זיהוי הקופסה מתמונה עובר ב־AI Gateway.
 */
export const agentLinkMiddleware = createMiddleware({ type: "function" }).server(async ({ next }) => {
  const { assertSameSiteRequest } = await import("./isolation.server");
  const { clientIpHash } = await import("./client-ip.server");
  (await import("./oidc.server")).noteOidcFromRequest();
  assertSameSiteRequest();
  return next({ context: { ipHash: clientIpHash() } });
});
