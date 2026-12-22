/**
 * גרסה חדשה עלתה בזמן שהמסך פתוח: נטען מחדש בלי לקטוע עבודה (בעלים 9.11).
 * בדיקה מ־/api/version (קל, בלי מטמון; גיבוי: הקובץ הסטטי /version.json): כשחוזרים למסך, במעבר בין מסכים, וכל 10 דקות.
 * נמצאה גרסה: במעבר המסך הבא הדף נטען במלואו. במסכי הרצפה גם בלי מעבר, כשאין חלון פתוח, אין הקלדה ואין מגע שלוש דקות.
 * אותה גרסה לא נטענת פעמיים באותה לשונית, אז פער בין שרתים לא יוצר לולאה.
 */
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { isNewBuild, mayReloadInPlace, readLiveVersion, reloadHeld } from "@/lib/new-version";
import { safeSession } from "@/lib/safe-storage";

const TRIED_KEY = "gf-new-version";
const THROTTLE_MS = 5 * 60_000;
const EVERY_MS = 10 * 60_000;

const tried = (id: string) => {
  try {
    return safeSession.getItem(TRIED_KEY) === id;
  } catch {
    return false;
  }
};
const markTried = (id: string) => {
  try {
    safeSession.setItem(TRIED_KEY, id);
  } catch {
    // בלי sessionStorage: טעינה אחת, ובטעינה הבאה הגרסה כבר זהה
  }
};

export function NewVersionReload() {
  const router = useRouter();
  useEffect(() => {
    const current = (window as Window & { __gfBuildId?: string }).__gfBuildId ?? import.meta.env.VITE_BUILD_ID;
    if (!current || current === "dev") return;
    let stale = "";
    let checkedAt = 0;
    let touchedAt = Date.now();

    const tryInPlace = () => {
      if (!stale || tried(stale) || document.visibilityState !== "visible") return;
      const active = document.activeElement;
      const typing = active instanceof HTMLElement && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
      if (!mayReloadInPlace({ path: location.pathname, dialogOpen: Boolean(document.querySelector('[role="dialog"]')), typing, idleMs: Date.now() - touchedAt, held: reloadHeld() })) return;
      markTried(stale);
      location.reload();
    };

    const check = async (force = false) => {
      if (!force && Date.now() - checkedAt < THROTTLE_MS) return;
      checkedAt = Date.now();
      try {
        // /api/version: מזהה הגרסה החיה, בלי מטמון. נפל / אין פונקציה (פיתוח) — הקובץ הסטטי שנוצר בבנייה
        const remote = await readLiveVersion();
        if (isNewBuild(current, remote)) stale = remote as string;
      } catch {
        // בלי רשת: בפעם הבאה
      }
      tryInPlace();
    };

    const touch = () => {
      touchedAt = Date.now();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void check(true);
    };
    const offNavigate = router.subscribe("onBeforeNavigate", (event) => {
      if (stale && event.pathChanged && !tried(stale) && !reloadHeld()) {
        markTried(stale);
        window.location.assign(event.toLocation.href);
        return;
      }
      void check();
    });
    const timer = window.setInterval(() => void check(true), EVERY_MS);
    window.addEventListener("pointerdown", touch, { passive: true });
    window.addEventListener("keydown", touch);
    document.addEventListener("visibilitychange", onVisible);
    void check(true);
    return () => {
      offNavigate();
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("keydown", touch);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);
  return null;
}
