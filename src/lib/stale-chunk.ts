/** גרסה חדשה עלתה בזמן שהמסך פתוח — זיהוי וטעינה מחדש פעם אחת (בלי JSX: נבדק גם בבדיקות השרת) */
import { safeSession } from "@/lib/safe-storage";
import { isSkewMessage } from "@/lib/skew";

type GfWindow = Window & { __gfReloading?: number; __gfChunkFailedAt?: number };

/** כמה זמן "הדף בדרך להיטען מחדש" תקף. טעינה שבוטלה או שלא קרתה לא משתיקה דיווח תקלות לתמיד */
export const RELOADING_WINDOW_MS = 15_000;

let reloadingAt = 0;
let chunkFailedAt = 0;

/** רגע שבו נכשלה טעינת קובץ קוד (vite:preloadError): הקוד שמחכה לו נופל אחר כך ב־TypeError שאינו תקלה אמיתית */
export function noteChunkFailure(): void {
  chunkFailedAt = Date.now();
  if (typeof window !== "undefined") (window as GfWindow).__gfChunkFailedAt = chunkFailedAt;
}

/**
 * הדף נטען מחדש עכשיו (heal / גרסה חדשה): מה שנופל עד שהטעינה מסתיימת אינו תקלה. הדגל גם בחלון, כי הסקריפט שבתוך הדף
 * (asset-heal) מדליק אותו לפני שהקוד של האתר נטען.
 */
export function markReloading(): void {
  reloadingAt = Date.now();
  if (typeof window !== "undefined") (window as GfWindow).__gfReloading = reloadingAt;
}

/** הטעינה מחדש לא קרתה (בוטלה, או הדף חזר מ־bfcache): חוזרים לדווח תקלות */
export function cancelReloading(): void {
  reloadingAt = 0;
  if (typeof window !== "undefined") (window as GfWindow).__gfReloading = 0;
}

/** רק בתוך RELOADING_WINDOW_MS מהסימון. הדגל בחלון הוא זמן (ms): הסקריפט שבתוך הדף כותב לשם Date.now() */
export function isReloading(): boolean {
  const at = Math.max(reloadingAt, typeof window !== "undefined" && typeof (window as GfWindow).__gfReloading === "number" ? ((window as GfWindow).__gfReloading as number) : 0);
  return at > 0 && Date.now() - at < RELOADING_WINDOW_MS;
}

/** TypeError של lazyRouteComponent כשהייבוא החזיר undefined (Vite 8: preventDefault ב־vite:preloadError הופך כשל טעינה ל־undefined) */
const LAZY_UNDEFINED = /reading '(?:component|default)'|evaluating '[^']*(?:\?\?|\.)[^']*(?:component|default)[^']*'/;
const LAZY_STACK = /lazyRouteComponent|lazyInitializer/;

/**
 * קובץ קוד שלא נטען — כמעט תמיד כי עלתה גרסה חדשה בזמן שהמסך היה פתוח (הקבצים של הגרסה הקודמת כבר לא שם),
 * או שהבקשה נקטעה. טעינה מחדש מביאה את הגרסה הנוכחית. וגם: פעולת שרת שנמחקה בגרסה החדשה (Server function info not found),
 * וה־TypeError של lazyRouteComponent שנגרם מכשל כזה — רק כשהמחסנית מראה lazyRouteComponent, או שכשל טעינה נרשם ב־30 השניות האחרונות
 * (במחסנית של ייצור השמות מכווצים). הודעה לבדה רחבה מדי.
 */
export function isStaleChunkError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? "");
  if (/Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Unable to preload CSS/i.test(text)) return true;
  if (isSkewMessage(text)) return true;
  if (error instanceof TypeError && LAZY_UNDEFINED.test(error.message)) {
    const recentFailure = Date.now() - Math.max(chunkFailedAt, typeof window !== "undefined" ? ((window as GfWindow).__gfChunkFailedAt ?? 0) : 0) < 30_000;
    return LAZY_STACK.test(error.stack ?? "") || recentFailure;
  }
  return false;
}

/** מזהה הגרסה שהדפדפן הזה נטען ממנה (נכתב לחלון על ידי סקריפט הדף, ובבנייה — VITE_BUILD_ID). "dev" / ריק: אין מה להשוות */
export function clientBuildId(): string {
  const fromWindow = typeof window !== "undefined" ? (window as Window & { __gfBuildId?: string }).__gfBuildId : undefined;
  const fromBuild = import.meta.env ? import.meta.env.VITE_BUILD_ID : undefined;
  return String(fromWindow || fromBuild || "");
}

/** מפתח האחסון: מזהה הגרסה שכבר ניסינו לעבור ממנה בטעינה מחדש */
export const SKEW_RELOAD_KEY = "gf-skew-reloaded";
/** כמה זמן ההודעה "המערכת עודכנה" נראית לפני הטעינה */
export const SKEW_NOTICE_MS = 900;
export const SKEW_NOTICE_EVENT = "gf-skew-updating";

export type SkewDeps = {
  buildId: () => string;
  store: { getItem(k: string): string | null; setItem(k: string, v: string): void };
  reload: () => void;
  /** מציג את ההודעה (טקסט דרך t() ברכיב SkewNotice) */
  notify: () => void;
  breadcrumb: (reason: string) => void;
  /** המתנה בין הודעה לטעינה */
  wait: (ms: number) => Promise<void>;
};

const defaultDeps = (): SkewDeps => ({
  buildId: clientBuildId,
  store: safeSession,
  reload: () => {
    markReloading();
    window.location.reload();
  },
  notify: () => {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SKEW_NOTICE_EVENT));
  },
  breadcrumb: (reason) => void import("@/lib/error-report/browser").then((m) => m.recordBreadcrumb("skew", `reload: ${reason}`)).catch(() => {}),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

/**
 * הטיפול האחד בכל כשל של גרסה ישנה (פעולת שרת שנמחקה, קובץ קוד שלא נטען, TypeError של lazyRouteComponent): טעינה מחדש קשה אחת **לכל מזהה גרסה**.
 * המזהה של הגרסה הנוכחית נשמר באחסון (safeSession: בלי אחסון — בזיכרון הדף), ולכן אם הטעינה מחדש לא עזרה (אותה גרסה, אותו כשל) לא נכנסים ללולאה.
 * עלתה גרסה נוספת אחר כך — המזהה אחר, ומותרת עוד טעינה אחת. מחזיר true אם נטענה מחדש.
 */
export async function recoverFromSkew(reason: string, deps: SkewDeps = defaultDeps()): Promise<boolean> {
  const id = deps.buildId() || "unknown";
  if (deps.store.getItem(SKEW_RELOAD_KEY) === id) return false;
  deps.store.setItem(SKEW_RELOAD_KEY, id);
  deps.breadcrumb(reason);
  deps.notify();
  await deps.wait(SKEW_NOTICE_MS);
  deps.reload();
  return true;
}

/**
 * תאימות לקוד הקיים: טעינה מחדש אחת לכל גרסה. מחזיר true אם הטעינה התחילה (ההודעה, ואחרי SKEW_NOTICE_MS הטעינה), או נדחתה לחזרת הרשת.
 * ייבוא שנכשל לא ניתן לניסיון חוזר: הדפדפן שומר את הכשל לכתובת הזו. לכן "ניסיון נוסף" הוא אחרי טעינה מחדש, ובלי רשת — לא טוענים לעמוד "אין חיבור",
 * אלא מחכים לאירוע online וטוענים אז (עדיין פעם אחת לגרסה).
 */
export function reloadOnceForNewVersion(reason = "stale"): boolean {
  const id = clientBuildId() || "unknown";
  if (safeSession.getItem(SKEW_RELOAD_KEY) === id) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false && typeof window !== "undefined") {
    window.addEventListener("online", () => void recoverFromSkew(`${reason}-online`), { once: true });
    return false;
  }
  markReloading();
  void recoverFromSkew(reason);
  return true;
}
