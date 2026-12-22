/**
 * מצב טאבלט: כשהאתר נפתח באפליקציית "GOLD FLOW תחנה" (docs/gold-app/tablet-app.md, כללים ב־rules/tablet.ts).
 *
 * • TabletSwitch — "החלפת עובד" בכותרת: יציאה ומסך הכניסה, בלי לחפש תפריט.
 * אין יציאה אוטומטית כשלא נוגעים במסך (בעלים 22.11: "תבטל את ההודעה של הטאבלט על יציאה כי לא נגעו"). עובד מתחלף ב"החלפת עובד".
 * • TabletHomeButton — מנהל קובע את התחנה הזו כתחנת הבית של הטאבלט (נשמר בטאבלט עצמו).
 * בדפדפן רגיל, בטלפון ובמחשב — אף אחד מהם לא מוצג.
 */
import { useEffect, useState } from "react";
import { signOut } from "@/lib/auth/client";
import { useT } from "@/lib/i18n";
import { HOME_KEY, readHome, tabletInfo, type TabletHome } from "@/lib/mes/rules/tablet";
import { safeLocal } from "@/lib/safe-storage";

export function isTablet(): boolean {
  return typeof navigator !== "undefined" && tabletInfo(navigator.userAgent) !== null;
}

export function readTabletHome(): TabletHome | null {
  try {
    return readHome(safeLocal.getItem(HOME_KEY));
  } catch {
    return null;
  }
}

function writeTabletHome(home: TabletHome | null) {
  try {
    if (home) safeLocal.setItem(HOME_KEY, JSON.stringify(home));
    else safeLocal.removeItem(HOME_KEY);
  } catch {
    // בלי אחסון מקומי — אין תחנת בית, נפתחת רשימת התחנות
  }
}

/** בדפדפן בלבד (השרת לא יודע שזה טאבלט) — כדי שלא תהיה אי־התאמה בטעינה */
export function useTablet(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => setOn(isTablet()), []);
  return on;
}

export function TabletSwitch() {
  const T = useT();
  const on = useTablet();
  const [busy, setBusy] = useState(false);
  if (!on) return null;
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void signOut("/login").catch(() => setBusy(false));
      }}
      className="h-10 shrink-0 rounded-lg border border-line bg-card px-3 text-sm font-semibold text-title active:border-action"
    >
      {T.t("tablet.switch")}
    </button>
  );
}

export function TabletHomeButton({ centerId, machineId, manager }: { centerId: string; machineId: string; manager: boolean }) {
  const T = useT();
  const on = useTablet();
  const [home, setHome] = useState<TabletHome | null>(null);
  useEffect(() => setHome(readTabletHome()), []);
  if (!on || !manager) return null;
  const isHome = home?.centerId === centerId && home.machineId === machineId;
  return (
    <button
      type="button"
      aria-pressed={isHome}
      onClick={() => {
        const next = isHome ? null : { centerId, machineId };
        writeTabletHome(next);
        setHome(next);
      }}
      className={`h-12 shrink-0 rounded-xl border px-3 text-sm font-semibold ${isHome ? "border-action bg-action/10 text-action-ink" : "border-line bg-card text-title"}`}
    >
      {T.t(isHome ? "tablet.homeSet" : "tablet.home")}
    </button>
  );
}
