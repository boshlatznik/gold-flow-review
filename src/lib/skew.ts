/**
 * Vercel Skew Protection ל־TanStack Start (מפרט 01, 22.11.2026): TanStack Start אינו ברשימת הפריימוורקים של Vercel, ולכן הנעיצה
 * לגרסה שהמסך נטען ממנה נעשית ידנית — העוגייה `__vdpl` על תשובת מסמך. כל בקשה באותו מקור (קבצי /assets, /_serverFn, fetch שלנו)
 * שנושאת אותה מנותבת לפריסה הנעוצה, אז קובץ קוד או פעולת שרת של הגרסה שנטענה ממשיכים להימצא אחרי העלאה.
 *
 * בלי VERCEL_SKEW_PROTECTION_ENABLED=1 (הבעלים מדליק בהגדרות Vercel) — כלום לא קורה. פונקציות טהורות: נבדקות בלי שרת (_test/db/skew.test.ts).
 * לא עושה: לא נוגע ב־/api/* (סוכנים ואפליקציית הנהג בלי עוגיות), ולא מחליט מה להציג לגולש (stale-chunk.ts).
 */

type EnvLike = { VERCEL_SKEW_PROTECTION_ENABLED?: string; VERCEL_DEPLOYMENT_ID?: string };
type HeadersLike = { get(name: string): string | null };

/** מזהה פריסה של Vercel (dpl_…): אותיות, ספרות, מקף וקו תחתון. כל דבר אחר לא נכנס לכותרת */
const DEPLOYMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * ערך Set-Cookie לנעיצה, או null. רק לתשובת מסמך (ניווט בדפדפן): sec-fetch-dest: document, ובדפדפן בלי הכותרת —
 * GET שמבקש text/html. לא ל־/api/*.
 */
export function skewCookie(env: EnvLike, headers: HeadersLike, pathname = "/", method = "GET"): string | null {
  if (env.VERCEL_SKEW_PROTECTION_ENABLED !== "1") return null;
  const id = (env.VERCEL_DEPLOYMENT_ID ?? "").trim();
  if (!DEPLOYMENT_ID.test(id)) return null;
  if (pathname === "/api" || pathname.startsWith("/api/")) return null;
  const dest = headers.get("sec-fetch-dest");
  const isDocument = dest != null ? dest === "document" : method.toUpperCase() === "GET" && /text\/html/i.test(headers.get("accept") ?? "");
  if (!isDocument) return null;
  return `__vdpl=${id}; Path=/; SameSite=Strict; Secure; HttpOnly`;
}

/** לקוח ישן קרא לפעולת שרת שהמזהה שלה כבר לא קיים בפריסה הנוכחית */
export function isSkewMessage(text: unknown): boolean {
  return /Server function info not found/i.test(typeof text === "string" ? text : text instanceof Error ? text.message : String(text ?? ""));
}

/** כשל רשת של הדפדפן (fetch שלא הגיע לשרת: Chrome "Failed to fetch", Safari "Load failed", Firefox "NetworkError…") — בדף ישן אחרי כמה פריסות זה נראה כך */
export function isNetworkErrorMessage(text: unknown): boolean {
  return /failed to fetch|load failed|networkerror|network request failed/i.test(typeof text === "string" ? text : text instanceof Error ? text.message : String(text ?? ""));
}

/** שגיאה שהפתרון שלה הוא טעינה מחדש של הדף: גרסה ישנה (פעולת שרת לא נמצאה) או בקשה שלא הגיעה לשרת */
export const needsReload = (error: unknown): boolean => isSkewMessage(error) || isNetworkErrorMessage(error);

// ───────────── תשובת "גרסה ישנה" של פעולת שרת (Sentry ARROW-E, H, K, M, N, P, Q, R, S, T) ─────────────
// מזהה פעולה שלא קיים בפריסה (מסך פתוח מגרסה קודמת) נזרק מתוך getServerFnById ויוצא כ־HTTP 500 {"unhandled":true,"message":"HTTPError"} — והלקוח
// מקבל JSON רגיל, כלומר "תשובה" שנראית כמו undefined, ולא שגיאה: isSkewMessage לא מופעל והמסכים קורסים על r.ok. לכן השרת עונה 409 מפורש, והלקוח
// (lib/skew-fetch.ts) הופך אותו לשגיאה "Server function info not found" ולטעינה מחדש אחת לגרסה.
export const SKEW_HEADER = "x-gf-skew";
export const SERVER_FN_PATH = "/_serverFn/";

export const isServerFnPath = (pathname: string): boolean => pathname.startsWith(SERVER_FN_PATH);

/** 409 JSON {"gfSkew":true}, בלי מטמון, עם הכותרת שהלקוח מזהה */
export function skewResponse(): Response {
  return new Response(JSON.stringify({ gfSkew: true }), { status: 409, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", [SKEW_HEADER]: "1" } });
}

let skewServed = 0;
/** כמה תשובות "גרסה ישנה" נשלחו בתהליך הזה (לוג, לא Sentry: זה לא תקלה) */
export const skewServedCount = (): number => skewServed;

/**
 * שגיאה מהמשך של בקשה: אם זו "Server function info not found" בנתיב של פעולת שרת — התשובה 409 (נספרת, נרשמת ביומן, לא ל־Sentry). אחרת null: השגיאה ממשיכה.
 */
export function skewResponseFor(pathname: string, error: unknown): Response | null {
  if (!isServerFnPath(pathname) || !isSkewMessage(error)) return null;
  skewServed++;
  console.warn(`[skew] unknown server function id, 409 sent (${skewServed} in this process)`);
  return skewResponse();
}

/** עוטף את ההמשך של בקשה (לבדיקות): שגיאת גרסה ישנה בפעולת שרת → 409, כל השאר כמו קודם */
export async function skewGuard<T>(pathname: string, next: () => Promise<T>): Promise<T | Response> {
  try {
    return await next();
  } catch (error) {
    const res = skewResponseFor(pathname, error);
    if (res) return res;
    throw error;
  }
}
