import { useRouterState, type ErrorComponentProps } from "@tanstack/react-router";
import { isPublicPath, mayRedirectToLogin, unauthorizedRedirect } from "@/lib/auth/unauthorized";
import { safeSession } from "@/lib/safe-storage";
import { TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { isReloading, isStaleChunkError, reloadOnceForNewVersion } from "./stale-chunk";
import { reportError } from "./error-report/browser";
import { useT } from "@/lib/i18n";

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "";
}

export function AppErrorComponent({ error }: ErrorComponentProps) {
  const href = useRouterState({ select: (s) => s.location.href });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // כניסה שפגה (Unauthorized מפעולת שרת / loader / SSR): לא "משהו השתבש" אלא מעבר לכניסה, וחזרה לכאן אחריה.
  // לא במסך ציבורי (/s /c /p /t /n /trial /reset-password /login): שם אין כניסה, והמסך מציג את מה שיש לו
  const loginHref = isPublicPath(pathname) ? null : unauthorizedRedirect(error, href);
  const [loopBlocked, setLoopBlocked] = useState(false);
  useEffect(() => {
    if (!loginHref) return;
    if (mayRedirectToLogin(safeSession)) window.location.replace(loginHref);
    else setLoopBlocked(true);
  }, [loginHref]);
  // הדף בדרך להיטען מחדש (heal / גרסה חדשה) או שזו שגיאת גרסה ישנה: מסך "גרסה חדשה", בלי דיווח
  const stale = isReloading() || isStaleChunkError(error);
  // תקלה במסך עובד: המסך מוצג בתוך ספק השפה, אז בשפה של העובד. מעל הספק (תקלה בשורש) — עברית
  const { t, server, dir, lang } = useT();
  const message = errorMessage(error);
  useEffect(() => {
    if (loginHref && !loopBlocked) return;
    if (stale) reloadOnceForNewVersion();
    // "משהו השתבש": התקלה נתפסה כאן ולא מגיעה ל־window — מדווחים בעצמנו (בלי DSN — כלום)
    else {
      reportError(error);
      // מפעל לקוח (edition שאינו internal): גם פנייה לתמיכה. השרת מחליט; מפעל פנימי — כלום. במסך ציבורי אין משתמש
      if (!isPublicPath(pathname) || pathname.startsWith("/start"))
        void import("@/lib/mes/api/support")
          .then((m) => m.reportSupportEvent({ data: { kind: "client_error", screen: pathname, what: message.slice(0, 400), errorId: error instanceof Error ? error.name : "" } }))
          .catch(() => undefined);
    }
  }, [stale, error, loginHref, loopBlocked, pathname, message]);
  if (loginHref && !loopBlocked) return null;
  return (
    <main
      dir={dir}
      lang={lang}
      className={
        "flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center " +
        "bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-50"
      }
    >
      <span className="text-red-500" aria-hidden="true">
        <TriangleAlert className="size-10" strokeWidth={2} />
      </span>
      <h1 className="text-lg font-semibold">{stale ? t("err.newVersion") : t("err.title")}</h1>
      <p className="max-w-md text-sm break-words text-zinc-500 dark:text-zinc-400">
        {stale ? t("err.reloading") : message ? server(message) : t("err.fallback")}
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="mt-2 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-semibold text-white dark:bg-zinc-100 dark:text-zinc-900"
      >
        {t("err.reload")}
      </button>
    </main>
  );
}
