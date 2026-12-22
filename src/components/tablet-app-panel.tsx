/**
 * ניהול → טאבלטים (בעלים 29.10.2026: "כפתור בניהול שמוריד ומתקין בטאבלט"), docs/gold-app/tablet-app.md §12.
 * "הורדה והתקנה" לפי איפה המסך פתוח (rules/tablet.installAction):
 * באפליקציה — GoldTablet.update() (הורדה, בדיקת sha256, אישור של אנדרואיד); בדפדפן רגיל — הורדת ה־APK להתקנה ראשונה.
 * TabletInstallCard — אותה הורדה במסך הכניסה, לטאבלט בלי האפליקציה (בעלים 29.10: "נכנסים לאתר, לוחצים על הכפתור,
 * מוריד קובץ, מתקין, עובד בטאבלט"). ה־APK קובץ ציבורי באתר — אין בו סודות, רק את כתובת האתר.
 */
import { useEffect, useState } from "react";
import { androidTooOld, installAction, MIN_ANDROID, offerTabletInstall, readRelease, RELEASE_URL, tabletInfo, type TabletRelease } from "@/lib/mes/rules/tablet";
import { useT } from "@/lib/i18n";

function loadRelease(): Promise<TabletRelease | null> {
  return fetch(RELEASE_URL, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((v) => readRelease(v))
    .catch(() => null);
}

const BIG = "inline-flex min-h-14 items-center justify-center rounded-xl bg-action px-6 text-lg font-semibold text-title hover:bg-action-deep";
// במסך הכניסה "כניסה" נשאר הכפתור הראשי: כאן כפתור משני בגובה שלו (44, BarButton ghost) והשלבים בשקט (עיצוב 29.10)
const QUIET = "inline-flex min-h-11 items-center justify-center rounded-lg border border-line bg-card px-4 text-sm font-semibold text-title hover:bg-paper";

function DownloadSteps({ release, quiet = false }: { release: TabletRelease; quiet?: boolean }) {
  const { t } = useT();
  return (
    <>
      <a className={quiet ? QUIET : BIG} href={release.url} download={`gold-flow-tablet-${release.versionName}.apk`}>
        {t("tablet.install")}
      </a>
      <ol className={`grid list-decimal gap-1 ps-5 ${quiet ? "text-xs text-muted" : "text-sm text-ink"}`}>
        <li>{t("tablet.step1")}</li>
        <li>{t("tablet.step2")}</li>
        <li>{t("tablet.step3")}</li>
      </ol>
    </>
  );
}

/** טאבלט ישן מדי: במקום קובץ שאנדרואיד עונה עליו רק "Parse error" */
function TooOld({ android }: { android: string }) {
  const { t } = useT();
  return <p className="text-sm text-ink">{t("tablet.tooOld", { android, min: String(MIN_ANDROID) })}</p>;
}

/** מוצג רק בטאבלט אנדרואיד בדפדפן, כשיש באתר גרסה חתומה (rules/tablet.offerTabletInstall) */
export function TabletInstallView({ release, ua, touchPoints }: { release: TabletRelease | null; ua: string; touchPoints: number }) {
  const { t } = useT();
  if (!release || !offerTabletInstall(ua, touchPoints)) return null;
  const old = androidTooOld(ua);
  return (
    <section className="grid gap-3 rounded-lg border border-line bg-card p-4" aria-labelledby="tablet-install-title">
      <h2 id="tablet-install-title" className="text-base font-bold text-title">
        {t("tablet.title", { version: release.versionName })}
      </h2>
      {old ? (
        <TooOld android={old} />
      ) : (
        <>
          <p className="text-sm text-muted">{t("tablet.about")}</p>
          <DownloadSteps release={release} quiet />
        </>
      )}
    </section>
  );
}

type Bridge = { version?: () => string; update?: () => void };
type InstalledApp = { version: string; canUpdate: boolean };

function bridge(): Bridge | null {
  const b = (window as unknown as { GoldTablet?: Bridge }).GoldTablet;
  return b && typeof b === "object" ? b : null;
}

/** האפליקציה שהאתר פתוח בתוכה; null — דפדפן רגיל */
function installedApp(): InstalledApp | null {
  const info = tabletInfo(navigator.userAgent);
  if (!info) return null;
  const b = bridge();
  return { version: b?.version?.() || info.version, canUpdate: typeof b?.update === "function" };
}

/**
 * במסך הכניסה, בתוך האפליקציה (בעלים 4.11: "עדכון גרסה כבר במסך ההתחברות הראשי אם הגרסה לא מעדכנת"): בלי כניסה ובלי קוד מנהל.
 * אותו עדכון כמו בניהול → טאבלטים. גרסה מעודכנת — שורה קטנה, כדי שאפשר יהיה לדעת בטאבלט מה מותקן.
 */
export function TabletUpdateView({ release, app, asked = false, onUpdate }: { release: TabletRelease | null; app: InstalledApp; asked?: boolean; onUpdate: () => void }) {
  const { t } = useT();
  const action = installAction(release, app);
  if (action === "current") return <p className="text-center text-xs text-muted">{t("tablet.current", { version: app.version })}</p>;
  if (!release || (action !== "update" && action !== "menu")) return null;
  return (
    <section className="grid gap-3 rounded-lg border border-line bg-card p-4" aria-labelledby="tablet-update-title">
      <h2 id="tablet-update-title" className="text-base font-bold text-title">
        {t("tablet.updateTitle", { version: release.versionName, installed: app.version })}
      </h2>
      {action === "update" ? (
        <>
          <button type="button" className={QUIET} onClick={onUpdate}>
            {t("tablet.update")}
          </button>
          <p className="text-xs text-muted">{t(asked ? "tablet.updateAsked" : "tablet.updateHint")}</p>
        </>
      ) : (
        <p className="text-sm text-ink">{t("tablet.updateMenu")}</p>
      )}
    </section>
  );
}

export function TabletInstallCard() {
  const [state, setState] = useState<{ release: TabletRelease | null; ua: string; touchPoints: number } | null>(null);
  const [app, setApp] = useState<InstalledApp | null>(null);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    const ua = navigator.userAgent;
    const touchPoints = navigator.maxTouchPoints ?? 0;
    const installed = installedApp();
    // לא פונים לאתר במחשב או בטלפון
    if (!installed && !offerTabletInstall(ua, touchPoints)) return;
    setApp(installed);
    void loadRelease().then((release) => setState({ release, ua, touchPoints }));
  }, []);
  if (!state) return null;
  if (!app) return <TabletInstallView {...state} />;
  return (
    <TabletUpdateView
      release={state.release}
      app={app}
      asked={asked}
      onUpdate={() => {
        bridge()?.update?.();
        setAsked(true);
      }}
    />
  );
}

export function TabletAppPanel() {
  const [release, setRelease] = useState<TabletRelease | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [app, setApp] = useState<InstalledApp | null>(null);
  const [asked, setAsked] = useState(false);
  const [old, setOld] = useState("");

  useEffect(() => {
    setOld(androidTooOld(navigator.userAgent));
    setApp(installedApp());
    void loadRelease().then((r) => {
      setRelease(r);
      setLoaded(true);
    });
  }, []);

  const action = installAction(release, app);

  return (
    <section className="grid max-w-2xl gap-3 rounded-xl border border-line bg-card p-4" aria-labelledby="tablet-app-title">
      <h2 id="tablet-app-title" className="text-lg font-bold text-title">
        אפליקציית הטאבלט · GOLD FLOW תחנה
      </h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">הגרסה באתר</dt>
        <dd className="font-semibold">{!loaded ? "בודק…" : release ? release.versionName : "אין עדיין"}</dd>
        {app ? (
          <>
            <dt className="text-muted">מותקנת בטאבלט הזה</dt>
            <dd className="font-semibold">{app.version}</dd>
          </>
        ) : null}
      </dl>

      {!loaded ? null : action === "download" && release ? (
        old ? <TooOld android={old} /> : <DownloadSteps release={release} />
      ) : action === "update" ? (
        <>
          <button
            type="button"
            className={BIG}
            onClick={() => {
              bridge()?.update?.();
              setAsked(true);
            }}
          >
            הורדה והתקנה
          </button>
          <p className="text-sm text-muted">
            {asked ? "האפליקציה מורידה את הגרסה ובודקת אותה. אשרו בחלון של אנדרואיד." : "האפליקציה מורידה מהאתר, בודקת שהקובץ תקין, ואנדרואיד מבקש אישור."}
          </p>
        </>
      ) : action === "menu" ? (
        <p className="text-sm text-ink">
          הגרסה בטאבלט הזה מתעדכנת מתפריט המנהל: 3 שניות בפינה השמאלית העליונה ← קוד מנהל ← "עדכון אפליקציה". מהגרסה הבאה — גם מכאן.
        </p>
      ) : action === "current" ? (
        <p className="text-sm font-semibold text-ink">האפליקציה בטאבלט הזה מעודכנת.</p>
      ) : (
        <p className="text-sm text-muted">אין עדיין גרסה חתומה באתר.</p>
      )}
    </section>
  );
}
