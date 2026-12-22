/**
 * ה־SDK של Sentry לדפדפן — קובץ נפרד, נטען רק כשיש DSN (browser.ts). רק מה שצריך לתקלות:
 * בלי הקלטת מסך (replay), בלי משוב, בלי session לכל טעינת דף, בלי הודעות קונסול (בגרסה 11 הן ב־consoleIntegration, שלא נכלל).
 * מעקב ביצועים (מפרט 05A, 22.11.2026): רק ב־production ורק ל־5% מההפעלות — טעינת דף, ניווט וקריאות fetch לפעולות שרת עם הזמן שהדפדפן ראה.
 * בלי כותרות מעקב לשום כתובת (tracePropagationTargets ריק), ועם ניקוי כתובות הטווחים (scrubTransaction).
 */
import {
  addBreadcrumb,
  breadcrumbsIntegration,
  browserApiErrorsIntegration,
  captureException,
  dedupeIntegration,
  eventFiltersIntegration,
  globalHandlersIntegration,
  httpContextIntegration,
  init,
  linkedErrorsIntegration,
  browserTracingIntegration,
} from "@sentry/browser";
import { isReloading, isStaleChunkError } from "@/lib/stale-chunk";
import { DATA_COLLECTION, onlyAnonymousFrames, redactPath, scrubBreadcrumb, scrubEvent, scrubTransaction, shouldReport, type ReportTags } from "./scrub";

/** חלק ההפעלות שנמדדות. אם מכסת ה־spans ב־Sentry נגמרת — 0.02 */
export const TRACES_SAMPLE_RATE = 0.05;

let staleDrops = 0;

export function initBrowserSdk(o: { dsn: string; release: string; environment: string; tags: () => ReportTags }): void {
  const tracing = o.environment === "production";
  init({
    dsn: o.dsn,
    release: o.release || undefined,
    environment: o.environment,
    dataCollection: DATA_COLLECTION,
    // כל התקלות; מעקב ביצועים ל־5% מההפעלות, ב־production בלבד
    sampleRate: 1,
    tracesSampleRate: tracing ? TRACES_SAMPLE_RATE : 0,
    tracePropagationTargets: [],
    defaultIntegrations: false,
    integrations: [
      eventFiltersIntegration(),
      browserApiErrorsIntegration(),
      breadcrumbsIntegration(),
      globalHandlersIntegration(),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      httpContextIntegration(),
      ...(tracing ? [browserTracingIntegration({ enableLongTask: false, enableInp: false, linkPreviousTrace: "off" })] : []),
    ],
    maxBreadcrumbs: 30,
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
    beforeSendTransaction: (event) => scrubTransaction(event, { ...o.tags(), screen: redactPath(window.location.pathname) }),
    beforeSend: (event, hint) => {
      // הדף בדרך להיטען מחדש בגלל גרסה חדשה: התקלה שנופלת עד אז לא נשלחת. נספרת, ונרשמת כתגית על התקלה האמיתית הבאה (stale_reload)
      if (isReloading()) {
        staleDrops++;
        return null;
      }
      // גרסה ישנה מול גרסה חדשה (פעולת שרת שנמחקה, קובץ קוד שנעלם, TypeError של lazyRouteComponent): לא רעש ב־Sentry. נספרת כ־stale_reload
      // ונרשמת כ־breadcrumb, ונטענת מחדש לבד (stale-chunk.ts). אותה הודעה כשלא קדם לה כשל טעינה (מחסנית אחרת) כן מדווחת
      if (isStaleChunkError(hint.originalException)) {
        staleDrops++;
        addBreadcrumb({ category: "skew", level: "info", message: "stale version: error not sent" });
        return null;
      }
      if (!shouldReport(hint.originalException)) return null;
      // eval / קונסול / תוסף: כל המסגרות "<anonymous>", אין שם קובץ של האתר (ARROW-7)
      if (onlyAnonymousFrames(event)) return null;
      const tags: ReportTags = { ...o.tags(), screen: redactPath(window.location.pathname) };
      return scrubEvent(event, staleDrops ? { ...tags, stale_reload: String(staleDrops) } : tags);
    },
  });
}

export function breadcrumb(category: string, message: string): void {
  addBreadcrumb({ category, level: "info", message });
}

export function report(error: unknown): void {
  captureException(error);
}
