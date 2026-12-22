/**
 * דיווח תקלות מהדפדפן (טאבלטים ברצפה, טלפונים, מסכי משרד) — החלק הקטן שבחבילה הראשית.
 *
 * בלי SENTRY_DSN / VITE_SENTRY_DSN בבנייה — לא עושה כלום (גם בשרת ה־dev, תמיד). עם DSN: ה־SDK (browser-sdk.ts) נטען
 * בקובץ נפרד אחרי שהמסך עלה (בזמן פנוי), לא על זמן הטעינה. תקלה שקרתה לפני כן נשמרת בתור ונשלחת כשהוא נטען.
 * בלי מעקב ביצועים ובלי הקלטת מסך; אין כאן שום בדיקה חוזרת (polling).
 */
import type { ReportTags } from "./scrub";

const DSN: string = import.meta.env.VITE_SENTRY_DSN ?? "";
const RELEASE: string = import.meta.env.VITE_SENTRY_RELEASE ?? "";
const ENVIRONMENT: string = import.meta.env.VITE_SENTRY_ENVIRONMENT ?? "";
const MAX_QUEUE = 20;

type Sdk = typeof import("./browser-sdk");

let tags: ReportTags = {};
let sdk: Sdk | null = null;
let started = false;
const queue: unknown[] = [];
const crumbs: [string, string][] = [];

function hold(error: unknown) {
  if (queue.length < MAX_QUEUE) queue.push(error);
}

/** פעם אחת, מהשורש: מאזין לתקלות עד שה־SDK נטען, וטוען אותו בזמן פנוי */
export function startErrorReporting(): void {
  if (!DSN || started || typeof window === "undefined") return;
  started = true;
  const onError = (e: ErrorEvent) => hold(e.error);
  const onRejection = (e: PromiseRejectionEvent) => hold(e.reason);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  const load = () => {
    import("./browser-sdk")
      .then((m) => {
        window.removeEventListener("error", onError);
        window.removeEventListener("unhandledrejection", onRejection);
        m.initBrowserSdk({ dsn: DSN, release: RELEASE, environment: ENVIRONMENT || "production", tags: () => tags });
        sdk = m;
        for (const [category, message] of crumbs.splice(0)) m.breadcrumb(category, message);
        for (const error of queue.splice(0)) m.report(error);
      })
      // ה־SDK לא נטען (רשת / גרסה חדשה) — המסך עובד בדיוק אותו דבר
      .catch(() => {});
  };
  const idle = () => (window.requestIdleCallback ? window.requestIdleCallback(load, { timeout: 5000 }) : window.setTimeout(load, 2000));
  if (document.readyState === "complete") idle();
  else window.addEventListener("load", idle, { once: true });
}

/** תקלה שנתפסה (מסך "משהו השתבש"): נשלחת, או נשמרת עד שה־SDK נטען */
export function reportError(error: unknown): void {
  if (!DSN) return;
  if (sdk) sdk.report(error);
  else if (started) hold(error);
}

/** נתיב עדין לסימון אירוע בלי לשלוח תקלה (למשל "טוענים מחדש בגלל גרסה חדשה"): נשמר כ־breadcrumb ונשלח עם התקלה האמיתית הבאה */
export function recordBreadcrumb(category: string, message: string): void {
  if (!DSN) return;
  if (sdk) sdk.breadcrumb(category, message);
  else if (started && crumbs.length < MAX_QUEUE) crumbs.push([category, message]);
}

/** מפעל ותפקיד של המשתמש המחובר (המסך נקבע ברגע התקלה) */
export function setReportTags(next: ReportTags): void {
  tags = { ...tags, ...next };
}
