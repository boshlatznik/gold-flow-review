/**
 * "Unauthorized" מפעולת שרת או מ־loader (Sentry 5, 4, 8, J: נופל בזמן SSR ובמסכים כמו /centers כשהכניסה פגה): לא תקלה — שולחים ל־/login?next=…
 * טהור, בלי React ובלי השרת: נבדק בבדיקות השרת. ההודעה "Unauthorized" היא חוזה יציב (lib/auth/verify.server.ts UnauthorizedError), ועוברת בהמרה
 * בין שרת ללקוח גם כשהשם של השגיאה הופך ל־"Error".
 */
export function isUnauthorized(error: unknown): boolean {
  if (error instanceof Error) return error.message === "Unauthorized" || error.name === "UnauthorizedError" || (error as { status?: unknown }).status === 401;
  if (error && typeof error === "object") {
    const e = error as { message?: unknown; status?: unknown; statusCode?: unknown };
    return e.message === "Unauthorized" || e.status === 401 || e.statusCode === 401;
  }
  return error === "Unauthorized";
}

/** נתיב פנימי בלבד אחרי הכניסה: מתחיל ב־/ יחיד, בלי כתובת מלאה, בלי //, בלי \ ובלי תווי בקרה, לא חוזר ל־/login. אחרת "/" */
export function safeNext(raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || [...raw].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return "/";
  if (raw === "/login" || raw.startsWith("/login?") || raw.startsWith("/login/")) return "/";
  return raw;
}

/** לאן לשלוח מי שנתקל ב־Unauthorized: /login?next=<הכתובת שבה היה>. null — זו לא שגיאת כניסה */
export function unauthorizedRedirect(error: unknown, currentHref: string): string | null {
  if (!isUnauthorized(error)) return null;
  const next = safeNext(currentHref);
  return next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`;
}

export const AUTH_REDIRECT_KEY = "gf-auth-redirect";
/** מעבר לכניסה פעם אחת בכל 5 שניות: אם הכניסה עצמה מחזירה לאותו Unauthorized, לא נכנסים ללולאה — מציגים את המסך הרגיל. רושם את הרגע כשמותר */
export function mayRedirectToLogin(store: { getItem(k: string): string | null; setItem(k: string, v: string): void }, now = Date.now()): boolean {
  if (now - Number(store.getItem(AUTH_REDIRECT_KEY) || 0) < 5000) return false;
  store.setItem(AUTH_REDIRECT_KEY, String(now));
  return true;
}

/**
 * מסכים ציבוריים — בלי כניסה, ולכן "Unauthorized" שם הוא מצב רגיל ולא סיבה לשלוח ל־/login: חתימת לקוח על תעודה (/s/<token>, ובוואטסאפ /w/<token>), תעודה / משטח / מעקב / הודעה
 * ציבוריים (/c /p /t /n), הניסיון (/trial…), פתיחת מפעל (/start…), שחזור סיסמה, והכניסה עצמה. P0 23.11: בלי הבדיקה הזו, בקשה מוקדמת ל־bootstrap בלי סשן שלחה כל לקוח ל־/login.
 * כל קובץ בתיקיית src/routes מחוץ ל־_app ול־api חייב להתאים לכאן (מבחן מבטיח).
 */
export const PUBLIC_PATH = /^\/(login|reset-password|trial|start)(\/|\?|$)|^\/(s|c|p|t|n|w)\/[^/]+/;
export function isPublicPath(p: string): boolean {
  return PUBLIC_PATH.test(p);
}
