/**
 * הגדרות TanStack Start לכל הבקשות: תקלה שעוברת את פעולת השרת / ה־API (לא נתפסה ב־settle) נשלחת לדיווח התקלות
 * ונזרקת הלאה כמו קודם. בלי SENTRY_DSN — לא קורה כלום. הכללים: lib/error-report.
 */
import { createMiddleware, createStart } from "@tanstack/react-start";
import { timeServerFns } from "@/lib/error-report/slow-fn";
import { isPublicPath, isUnauthorized, mayRedirectToLogin, unauthorizedRedirect } from "@/lib/auth/unauthorized";
import { safeSession } from "@/lib/safe-storage";
import { skewAwareFetch } from "@/lib/skew-fetch";
import { isSkewMessage, skewCookie, skewResponseFor } from "@/lib/skew";
import { reloadOnceForNewVersion } from "@/lib/stale-chunk";
import { readGateMessage } from "@/lib/mes/rules/login-gate";

async function report(error: unknown) {
  // רק בשרת: ה־.server נטען מתוך ה־handler, כך שלא נכנס לדפדפן
  const { reportServerError } = await import("@/lib/error-report/report.server");
  await reportServerError(error);
}

const reportFunctionErrors = createMiddleware({ type: "function" }).server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    await report(error);
    throw error;
  }
});

/**
 * ההיקף של כל בקשה (lib/db-scope.ts): המפעל של המשתמש (requireMember קובע) — ל־RLS כשהמתג DB_RLS=on (מיגרציה 0360) ולמדידת
 * העלות לכל מפעל (lib/metering.server.ts: בקשה, זמן, שאילתות וזמן מסד). הקבצים נטענים רק בשרת, מתוך ה־handler.
 */
const scopeRequests = createMiddleware({ type: "request" }).server(async ({ next, pathname }) => {
  // a module that fails to load must not fail every request (release-1210 review): the request then runs as before, unscoped and unmetered
  let scope: typeof import("@/lib/db-scope.server");
  let meter: typeof import("@/lib/metering.server");
  try {
    scope = await import("@/lib/db-scope.server");
    meter = await import("@/lib/metering.server");
  } catch (e) {
    console.error(`[db-scope] ${e instanceof Error ? e.message : String(e)}`);
    return next();
  }
  const store = scope.newScope();
  const started = Date.now();
  try {
    return await scope.runScoped(() => next(), store);
  } finally {
    if (!pathname.startsWith("/assets/")) {
      meter.recordRequest(store, Date.now() - started);
      void meter.maybeFlush().catch(() => undefined);
    }
  }
});

const reportRequestErrors = createMiddleware({ type: "request" }).server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    await report(error);
    throw error;
  }
});

/**
 * Skew Protection (מפרט 01): תשובת מסמך נושאת את העוגייה __vdpl עם מזהה הפריסה, וכל בקשה באותו מקור שאחריה (קבצי /assets,
 * /_serverFn) מנותבת לאותה פריסה — מסך פתוח ממשיך לעבוד על הגרסה שנטען ממנה גם אחרי העלאה. בלי VERCEL_SKEW_PROTECTION_ENABLED=1 — כלום.
 */
const pinToDeployment = createMiddleware({ type: "request" }).server(async ({ next, request, pathname }) => {
  const result = await next();
  const cookie = skewCookie(process.env, request.headers, pathname, request.method);
  if (!cookie) return result;
  try {
    result.response.headers.append("set-cookie", cookie);
  } catch {
    // כותרות של תשובה קפואה (redirect מוכן): בונים תשובה זהה עם העוגייה
    const headers = new Headers(result.response.headers);
    headers.append("set-cookie", cookie);
    return { ...result, response: new Response(result.response.body, { status: result.response.status, statusText: result.response.statusText, headers }) };
  }
  return result;
});

/**
 * Unauthorized מפעולת שרת שנקראה מחוץ ל־loader (Sentry ARROW-8, ARROW-J): הכניסה פגה — שולחים ל־/login?next=… (פעם אחת בכל 5 שניות, ולא ממסך ציבורי: הכניסה, חתימת לקוח /s /c /p /t /n, /trial, שחזור סיסמה).
 * בתוך loader הטיפול הוא של מסך השגיאה (lib/error-component.tsx). השגיאה ממשיכה הלאה בכל מקרה.
 */
function redirectIfUnauthorized(error: unknown) {
  if (typeof window === "undefined" || !isUnauthorized(error) || isPublicPath(window.location.pathname)) return;
  const to = unauthorizedRedirect(error, `${window.location.pathname}${window.location.search}${window.location.hash}`);
  if (to && mayRedirectToLogin(safeSession)) window.location.replace(to);
}

/** לקוח ישן קורא לפעולת שרת שכבר לא קיימת בפריסה: טוענים מחדש פעם אחת (ובכל מקרה השגיאה ממשיכה) */
const recoverFromSkew = createMiddleware({ type: "function" }).client(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    // site login from the clock (rules/login-gate.ts): the screen asks "להישאר מחובר?" or shows "לא החתמת כניסה" (components/login-gate.tsx)
    const gate = typeof window === "undefined" ? null : readGateMessage(error);
    if (gate) window.dispatchEvent(new CustomEvent("gf-login-gate", { detail: gate }));
    if (isSkewMessage(error)) reloadOnceForNewVersion();
    else redirectIfUnauthorized(error);
    throw error;
  }
});

/**
 * מזהה פעולת שרת שלא קיים בפריסה הזו (מסך פתוח מגרסה קודמת) נזרק מתוך getServerFnById, בתוך ההמשך של בקשת הפעולה. כאן — האחרון ברשימה, כלומר הקרוב
 * ביותר לפעולה (הפנימי): הוא תופס את השגיאה לפני reportRequestErrors, שהיה מדווח אותה ל־Sentry, והופך אותה ל־409 {"gfSkew":true} עם x-gf-skew: 1.
 * "הראשון" שרואה את השגיאה, לא הראשון ברשימה: ראשון ברשימה היה חיצוני, אחרי שהדיווח כבר קרה. בלי זה — HTTP 500 "HTTPError" והלקוח קורא undefined.
 */
const skewServerFn = createMiddleware({ type: "request" }).server(async ({ next, pathname }) => {
  try {
    return await next();
  } catch (error) {
    const res = skewResponseFor(pathname, error);
    if (res) return res;
    throw error;
  }
});

export const startInstance = createStart(() => ({
  functionMiddleware: [recoverFromSkew, timeServerFns, reportFunctionErrors],
  requestMiddleware: [pinToDeployment, scopeRequests, reportRequestErrors, skewServerFn],
  // התשובה 409 של השרת הופכת לשגיאה + טעינה מחדש אחת (lib/skew-fetch.ts); לעולם לא "תשובה" ריקה
  serverFns: { fetch: skewAwareFetch },
}));
