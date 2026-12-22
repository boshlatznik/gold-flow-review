import { createFileRoute, Link, Navigate, Outlet, useRouterState } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { RedirectToSignIn } from "@/lib/auth/gates";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { Shell, usePlantState } from "@/components/mes-ui";
import { ToastHost } from "@/components/toast";
import { canOpen } from "@/lib/mes/rules/roles";
import { phoneScreen } from "@/lib/mes/rules/phone";
import { manageOpensOnPhone } from "@/lib/mes/rules/manage-nav";
import { phoneFullView, setPhoneFullView, usePhone } from "@/lib/use-phone";
import { GuestLangProvider, useT, WorkerLangProvider } from "@/lib/i18n";
import { setMyLang } from "@/lib/mes/api";
import { freshLoad, recordVisit, watchLinks } from "@/lib/nav/trail";
import { AdminFrame } from "@/components/admin-frame";
import { showsFrame, todayHome, workerHome } from "@/lib/mes/rules/admin-nav";
import { TabletCamera } from "@/components/tablet-camera";
import { isTablet, readTabletHome } from "@/components/tablet-mode";
import { tabletStart } from "@/lib/mes/rules/tablet";
import { safeLocal } from "@/lib/safe-storage";
import { OwnerIdlePrompt } from "@/components/sign-out-prompt";
import { LoginGate, useLoginGate } from "@/components/login-gate";
import { asksOwner } from "@/lib/mes/rules/sign-out-prompt";

/** הטעינה הראשונה של הלשונית (ל"מאיפה באת" — lib/nav/trail) */
let firstVisit = true;

/** מסכי העובד: בחירת תחנה ומכונה, התור, התחנה, סריקת משטחים ומיכל — שם חלה השפה שהעובד בחר. מסך הבית והמשימות (הפעמון במסך הבית) — לעובד בלבד */
// קבלת סחורה (רכש, חלק 5) — מסך מחסן כמו סריקת המשטחים: ארבע השפות
// החתמת נוכחות (/punch, מודול attendance) — מהטלפון של העובד: ארבע השפות
const WORKER = /^\/(centers|queue|station|ship-scan|trace|receive|m\/warehouse|m\/queue|punch)(\/|$)/;
// מרכז ההדרכה (/learn): לעובד — מדריך השטח שלו בשפה שלו (הבעלים 16.12.2026), כמו מסך הבית
const homeOrTasks = (path: string) => path === "/" || /^\/tasks(\/|$)/.test(path) || path === "/learn";
const workerScreen = (path: string, role: string) => WORKER.test(path) || (homeOrTasks(path) && role === "operator");
const saveLang = (lang: string) => void setMyLang({ data: lang });

/** לפני שהפרופיל הגיע: השפה שנבחרה במכשיר (של המשתמש, אחרת של מסך הכניסה) */
function deviceLang(userId: string): string {
  try {
    return safeLocal.getItem(`nativ-lang:${userId}`) ?? safeLocal.getItem("nativ-login-lang") ?? "";
  } catch {
    return "";
  }
}


/** רישום טלפון בלי כניסה (הבעלים 16.12.2026) — נטען רק כשצריך */
const EnrollPage = lazy(() => import("@/modules/attendance/ui/enroll-page").then((m) => ({ default: m.EnrollPage })));
export const Route = createFileRoute("/_app")({
  component: AppLayout,
});

function AppLayout() {
  const { user, isPending } = useCurrentUserState();
  const plant = usePlantState();
  const [mounted, setMounted] = useState(false);
  const path = useRouterState({ select: (s) => s.location.pathname });
  const href = useRouterState({ select: (s) => s.location.href });
  const search = useRouterState({ select: (s) => s.location.search as Record<string, unknown> });
  const historyIndex = useRouterState({ select: (s) => s.location.state.__TSR_index });
  // מסלול המסכים — לכפתור החזרה (חוזר למסך שממנו באת)
  useEffect(() => {
    recordVisit(href, historyIndex, firstVisit && freshLoad());
    firstVisit = false;
  }, [href, historyIndex]);
  useEffect(watchLinks, []);
  const phone = usePhone();
  // site login from the clock (the owner 14.12.2026): the profile's state, or what a refused server call said since
  const gate = useLoginGate(plant.profile);
  const [full, setFull] = useState(false);
  useEffect(() => {
    setMounted(true);
    setFull(phoneFullView());
  }, []);

  // המפעל מהפעם הקודמת כבר בידינו: המסך מוצג מיד, גם לפני שבדיקת ההתחברות חזרה (השרת בודק בכל קריאה)
  const ready = Boolean(plant.profile) && (isPending || Boolean(user));
  // עוד אין פרופיל, אז אין תפקיד: מסך עובד (או בית / משימות, שאולי של עובד) — בשפה של המכשיר. לפני mounted — כמו בשרת, בלי localStorage
  const early = (body: "loading" | "failed") => (
    <WorkerLangProvider key="early" worker={WORKER.test(path) || homeOrTasks(path)} initial={mounted ? deviceLang(user?.id ?? "") : ""} userId={user?.id ?? ""} save={saveLang}>
      <EarlyScreen body={body} error={plant.error} />
    </WorkerLangProvider>
  );
  if (!mounted || (!ready && (isPending || (user && !plant.profile && !plant.error)))) return early("loading");
  // החתמת נוכחות: הקישור מה־QR נשמר, ואחרי הכניסה חוזרים אליו (login ?next=)
  // רישום טלפון בלי כניסה (הבעלים 16.12.2026): עובד שמחתים בלבד מגיע ישר לרישום; כל אחד אחר — הדף שולח לכניסה (enroll-page guest)
  if (!user && !isPending && path === "/punch/enroll") {
    return (
      <GuestLangProvider>
        <Suspense fallback={null}>
          <EnrollPage guest />
        </Suspense>
      </GuestLangProvider>
    );
  }
  if (!user && !isPending) return path === "/punch" ? <Navigate to="/login" search={{ next: href }} replace /> : <RedirectToSignIn />;
  // נרשם ב־/start ועוד לא פתח את המפעל (api/onboarding.ts): חוזר לאשף
  if (!plant.profile && plant.error === "ONBOARDING_OPEN") return <Navigate to="/start" replace />;
  if (!plant.profile) return early("failed");
  // מפעל ניסיון (קונה מבחוץ): המסכים שלו ב־/trial בלבד — אף מסך של המערכת
  if (plant.profile.trial) return <Navigate to="/trial" replace />;
  // מסך שלא בתפקיד: לא נפתח גם בכתובת ישירה
  if (!canOpen(plant.profile, path)) {
    return (
      <WorkerLangProvider worker={plant.profile.role === "operator"} initial={plant.profile.lang} userId={plant.profile.userId} save={saveLang}>
        <NotYourScreen />
      </WorkerLangProvider>
    );
  }
  // טלפון: מסך שאינו ביום־יום (פתיחת הזמנה, שחרור, ניהול…) — "מותאם למחשב", ואפשר להציג בכל זאת
  // הגדרות (/manage) בטלפון: הרשימה המקובצת עצמה (בלי ?tab=) וארוחות (בעלים 15.11: כפתור "ארוחות" במסך הראשי) נפתחות;
  // שאר הלשוניות נשארות "מותאם למחשב" (rules/manage-nav.ts manageOpensOnPhone)
  const manageOk = path.replace(/\/+$/, "") === "/manage" && manageOpensOnPhone(search?.tab);
  if (phone && !phoneScreen(path) && !manageOk && !full) {
    return (
      <WorkerLangProvider worker={plant.profile.role === "operator"} initial={plant.profile.lang} userId={plant.profile.userId} save={saveLang}>
        <ComputerScreen
          onShow={() => {
            setPhoneFullView(true);
            setFull(true);
          }}
          back={path.replace(/\/+$/, "") === "/manage" ? "/manage" : undefined}
        />
      </WorkerLangProvider>
    );
  }
  // מנהל במחשב רחב (מסגרת הניהול) על "/" — נוחת על «היום» (Grok, 25.10). מנהל בטלפון — "בחר פעולה" כמו היום
  const profile = plant.profile;
  // אפליקציית הטאבלט (docs/gold-app/tablet-app.md): "/" — גם אחרי כניסה — נפתח בתור של תחנת הבית, או ברשימת התחנות
  if (path === "/" && isTablet()) return <Navigate {...({ href: tabletStart(readTabletHome(), profile), replace: true } as unknown as { to: "/" })} />;
  // עובד: ישר לבחירת התחנה (בעלים 2.11.2026)
  if (path === "/" && profile.role === "operator") return <Navigate to={workerHome(profile)} replace />;
  if (path === "/" && profile.role === "manager" && todayHome(profile) !== "/" && window.matchMedia("(min-width: 1100px)").matches) {
    return <Navigate to={todayHome(profile)} replace />;
  }
  // תפריט הניהול במחשב: מנהל, לא במסך הביצוע בתחנה. נשאר בין מסכים (לא נבנה מחדש במעבר); מתחת ל־1100 — מוסתר ב־CSS
  return (
    <WorkerLangProvider worker={workerScreen(path, profile.role)} path={path} initial={profile.lang} userId={profile.userId} save={saveLang}>
      <LangTitle />
      {/* site login from the clock: "להישאר מחובר בשם…?" over the screen, or "לא החתמת כניסה" instead of it (components/login-gate.tsx) */}
      <LoginGate state={gate.state} name={gate.name} path={path}>
        {showsFrame(profile, path) ? (
          <AdminFrame profile={profile} path={path} search={search}>
            <Outlet />
          </AdminFrame>
        ) : (
          <Outlet />
        )}
      </LoginGate>
      <ToastHost />
      <TabletCamera />
      {/* בעלים: 10 דקות בלי פעילות → "להתנתק?"; בלי תשובה 5 דקות — המחשב מתנתק (הבעלים 14.12.2026). לא בטלפון ולא במכשיר שסומן פרטי (הבעלים 16.12) */}
      {asksOwner(profile) ? <OwnerIdlePrompt key={profile.userId} phone={phone} /> : null}
    </WorkerLangProvider>
  );
}

/** כותרת הלשונית בשפת המסך (__root קבוע בעברית; בעברית — אותו נוסח) */
function LangTitle() {
  const { t, lang } = useT();
  useEffect(() => {
    document.title = t("login.footer");
  }, [lang]);
  return null;
}

/** הטעינה הראשונה, או שהמפעל לא נטען: לפני הפרופיל */
function EarlyScreen({ body, error }: { body: "loading" | "failed"; error: string }) {
  const { t, server } = useT();
  return (
    <Shell title="">
      <LangTitle />
      {body === "loading" ? <p className="p-8 text-center text-muted">{t("shell.loadingFloor")}</p> : <p className="p-8 text-center">{error ? server(error) : t("shell.plantFail")}</p>}
    </Shell>
  );
}

/** מסך שלא בתפקיד: בשפה של העובד */
function NotYourScreen() {
  const { t } = useT();
  return (
    <Shell title="GOLD FLOW" backTo="/">
      <div className="grid place-items-center gap-3 p-8 text-center">
        <p>{t("deny.text")}</p>
        <Link to="/" className="font-semibold text-action-ink">
          {t("deny.home")}
        </Link>
      </div>
    </Shell>
  );
}

/** טלפון: מסך שאינו ביום־יום. back — לשונית של ההגדרות בטלפון: חזרה לרשימה המקובצת, לא רק למסך הבית */
function ComputerScreen({ onShow, back }: { onShow: () => void; back?: "/manage" }) {
  const { t } = useT();
  return (
    <Shell title="GOLD FLOW" backTo="/">
      <div className="mx-auto grid max-w-sm gap-3 p-6 text-center" role="status">
        <p className="text-lg font-bold">{t("phone.title")}</p>
        <p className="text-sm text-muted">{t("phone.text")}</p>
        <button type="button" className="h-12 rounded-lg border border-line bg-card font-semibold" onClick={onShow}>
          {t("phone.showAnyway")}
        </button>
        {back ? (
          <Link to={back} className="grid min-h-11 place-items-center rounded-lg border border-line bg-card font-semibold">
            {t("mng.back")}
          </Link>
        ) : null}
        <Link to="/" className="font-semibold text-action-ink">
          {t("deny.home")}
        </Link>
      </div>
    </Shell>
  );
}
