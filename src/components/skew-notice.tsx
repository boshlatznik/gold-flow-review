/**
 * "המערכת עודכנה, מרעננת…" — ההודעה שנראית רגע לפני הטעינה מחדש בגלל גרסה חדשה (stale-chunk.ts recoverFromSkew).
 * ברכיב ולא בקוד הטעינה, כדי שהטקסט יעבור דרך t() בשפה של המסך. שורש האפליקציה: גם מסך הכניסה והדפים הציבוריים.
 */
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { SKEW_NOTICE_EVENT } from "@/lib/stale-chunk";

export function SkewNotice() {
  const { t } = useT();
  const [on, setOn] = useState(false);
  useEffect(() => {
    const show = () => setOn(true);
    // דף שחוזר מ־bfcache: ההודעה לא נשארת
    const hide = (e: PageTransitionEvent) => {
      if (e.persisted) setOn(false);
    };
    window.addEventListener(SKEW_NOTICE_EVENT, show);
    window.addEventListener("pageshow", hide);
    return () => {
      window.removeEventListener(SKEW_NOTICE_EVENT, show);
      window.removeEventListener("pageshow", hide);
    };
  }, []);
  if (!on) return null;
  return (
    <div role="status" aria-live="polite" className="no-print pointer-events-none fixed inset-x-0 top-4 z-[100] mx-auto w-fit max-w-[calc(100vw-2rem)] rounded-lg bg-header px-4 py-2 text-center text-sm font-semibold text-card shadow-lg">
      {t("skew.updated")}
    </div>
  );
}
