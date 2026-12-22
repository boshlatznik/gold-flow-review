/**
 * גרסה חדשה עלתה בזמן שהמסך היה פתוח: קובץ קוד של הגרסה הקודמת לא נטען ("Failed to fetch dynamically imported module").
 * Vite מודיע על זה (vite:preloadError) — טוענים מחדש פעם אחת ומקבלים את הגרסה הנוכחית, במקום "משהו השתבש".
 */
import { useEffect } from "react";
import { cancelReloading, markReloading, noteChunkFailure, reloadOnceForNewVersion } from "@/lib/stale-chunk";

export function StaleChunkReload() {
  useEffect(() => {
    const onPreloadError = (event: Event) => {
      // הקובץ שנכשל נשמר אולי בדפדפן כ"לא נמצא": טעינה רגילה הייתה נכשלת שוב (lib/asset-heal)
      const failed = /https?:\S+\/assets\/\S+/.exec(String((event as Event & { payload?: unknown }).payload ?? ""))?.[0];
      const heal = (window as Window & { __gfHealAssets?: (url?: string) => boolean }).__gfHealAssets;
      // lazyRouteComponent ייפול ב־TypeError כשהייבוא יחזיר undefined: נרשם שזה כשל טעינה, ושהדף בדרך להיטען מחדש (מסך השגיאה לא מדווח)
      noteChunkFailure();
      if (heal?.(failed) || reloadOnceForNewVersion("chunk")) {
        markReloading();
        event.preventDefault();
      }
    };
    // דף שחוזר מ־bfcache (חזרה אחורה אחרי שהטעינה מחדש בוטלה או לא הסתיימה) — לא בדרך להיטען מחדש
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) cancelReloading();
    };
    window.addEventListener("vite:preloadError", onPreloadError);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("vite:preloadError", onPreloadError);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);
  return null;
}
