import { Link, useCanGoBack, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { Bell, BookOpen, ChevronLeft, ChevronRight, Info, Search } from "lucide-react";
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type InputHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { isPublicPath } from "@/lib/auth/unauthorized";
import { UserButton } from "@/lib/auth/gates";
import { isTablet, TabletSwitch } from "@/components/tablet-mode";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { bootstrap, findPlaces, taskBadge } from "@/lib/mes/api";
import { PLACES_MIN_CHARS, wazePlaceLink, type FoundPlace, type PlaceSearch } from "@/lib/mes/rules/place-search";
import { applyPlantStages, type Profile } from "@/lib/mes/catalog";
import { filterSuggestions, type SuggestOption } from "@/lib/mes/suggest-filter";
import { useT } from "@/lib/i18n";
import { langInfo } from "@/lib/i18n/types";
import { canOpen } from "@/lib/mes/rules/roles";
import { helpHref } from "@/lib/mes/rules/learn";
import { backPlan, backWithFallback, resolvePath, showsBack } from "@/lib/nav/back";
import { cameFrom, jumpTo, noteParent, screenOf, trailAt, writeTrail } from "@/lib/nav/trail";
import { dropAllLast, readLast, saveLast } from "@/lib/last-seen";
import { workerHome } from "@/lib/mes/rules/admin-nav";
import { hasModule } from "@/modules/registry";
import { safeSession } from "@/lib/safe-storage";
import { safeCall } from "@/lib/safe-call";
import { SupportHeaderButton } from "@/components/support-help";
import { PlantProfileProvider } from "@/lib/mes/plant-profile-context";
import { setDateFormat } from "@/lib/mes/rules/dates";

// "מה אוכלים היום?" (בעלים 11.11.2026): נטען רק במסכי הרצפה, לא עם כל מסך
const MealBar = lazy(() => import("@/modules/meals/ui/button").then((m) => ({ default: m.MealBar })));
const ClockScanButton = lazy(() => import("@/modules/attendance/ui/clock-scan-button").then((m) => ({ default: m.ClockScanButton })));
/** מסכי העובד שבהם הפס מופיע: בחירת תחנה, תור ותחנה */
const MEAL_SCREENS = /^\/(centers|queue|station)(\/|$)/;

const PlantContext = createContext<{
  profile: Profile | null;
  loading: boolean;
  error: string;
  reload: () => Promise<void>;
}>({ profile: null, loading: false, error: "", reload: async () => {} });

export function PlantProvider({ children }: { children: ReactNode }) {
  const { user, isPending } = useCurrentUserState();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<ReturnType<typeof bootstrap> | null>(null);

  // המפעל מהפעם הקודמת (באותו דפדפן): המסך נפתח מיד, בלי "טוען את הרצפה…", ומתרענן ברקע
  useEffect(() => {
    const last = readLast<Profile>("profile");
    if (last?.userId) {
      applyPlantStages(last.stages, last.stageNames);
      setProfile((cur) => cur ?? last);
    }
  }, []);

  // המפעל נטען במקביל לבדיקת ההתחברות (לא אחריה): השרת מזהה את המשתמש מהעוגייה בעצמו
  const who = user?.id ?? (isPending ? "pending" : "none");
  useEffect(() => {
    if (who === "none") {
      request.current = null;
      setProfile(null);
      setError("");
      setLoading(false);
      dropAllLast();
      return;
    }
    // מסך ציבורי (חתימת לקוח /s, /c /p /t /n, /trial, /reset-password, /login) בזמן שהכניסה עוד לא ידועה: אין מה לטעון — אין משתמש, והקריאה הייתה "Unauthorized"
    if (who === "pending" && typeof window !== "undefined" && isPublicPath(window.location.pathname)) return;
    // משתמש אחר מזה שנשמר בדפדפן — לא מציגים את המפעל שלו עד שהשלו נטען
    if (who !== "pending") setProfile((cur) => (cur && cur.userId !== who ? null : cur));
    let live = true;
    setLoading(true);
    const plantName = safeSession.getItem("nativ-plant") ?? "";
    // הקריאה שיצאה בזמן הבדיקה משמשת גם כשההתחברות אושרה — לא יוצאת שנייה
    if (!request.current) request.current = safeCall(() => bootstrap({ data: { plantName } }), { label: "bootstrap" });
    const mine = request.current;
    mine
      .then((res) => {
        if (!live) return;
        if (request.current === mine) request.current = null;
        if (!res.ok) {
          // לפני שההתחברות ידועה — כשל כאן הוא כנראה "לא מחובר"; ההחלטה כשההתחברות תיבדק
          if (who === "pending") return;
          setProfile(null);
          setError(res.error);
          return;
        }
        safeSession.removeItem("nativ-plant");
        applyPlantStages(res.data.stages, res.data.stageNames);
        setProfile(res.data);
        setError("");
        saveLast("profile", res.data);
      })
      .catch((e: unknown) => {
        if (!live || who === "pending") return;
        setError(e instanceof Error ? e.message : "שגיאה בטעינת המפעל");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [who]);

  const reload = useCallback(async () => {
    if (!user) return;
    const res = await safeCall(() => bootstrap({ data: { plantName: "" } }), { label: "bootstrap" });
    if (res.ok) {
      applyPlantStages(res.data.stages, res.data.stageNames);
      setProfile(res.data);
      setError("");
    }
  }, [user]);

  // פורמט התאריך של המפעל (הבעלים 16.12): לפני שהמסכים שמתחת מציירים, כדי שכל fmtDate ושדה תאריך ילכו לפיו — לא לפי הדפדפן
  setDateFormat(profile?.locale?.dateFormat);
  return (
    <PlantContext.Provider value={{ profile, loading, error, reload }}>
      <PlantProfileProvider value={profile?.docProfile}>{children}</PlantProfileProvider>
    </PlantContext.Provider>
  );
}

export function usePlantState() {
  return useContext(PlantContext);
}

export function useReloadPlant() {
  return useContext(PlantContext).reload;
}

export function useProfile(): Profile {
  const { profile } = useContext(PlantContext);
  if (!profile) throw new Error("profile missing");
  return profile;
}

export function Shell({
  title,
  backTo,
  backParams,
  backSearch,
  hint,
  actions,
  onBack,
  leaveOk,
  backWhenCame,
  children,
}: {
  /** מחרוזת, או שתי גרסאות (במסגרת הניהול / מחוץ לה — frame-only / frame-hide) */
  title: ReactNode;
  backTo?: string;
  backParams?: Record<string, string>;
  backSearch?: Record<string, string>;
  hint?: string;
  actions?: ReactNode;
  onBack?: () => void;
  /** לפני שהחץ עוזב את המסך: טופס שלא נשמר שואל */
  leaveOk?: () => boolean;
  /** מסך הבית: אין לאן לרדת, והחץ מופיע רק כשיש מסך שממנו באת */
  backWhenCame?: boolean;
  children: ReactNode;
}) {
  const [help, setHelp] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const href = useRouterState({ select: (s) => s.location.href });
  const historyIndex = useRouterState({ select: (s) => s.location.state.__TSR_index });
  // מסכי העובד: השפה והכיוון שהעובד בחר; מסכי מנהל — עברית
  const T = useT();
  const router = useRouter();
  const navigate = useNavigate();
  const canGoBack = useCanGoBack();
  const { profile } = usePlantState();
  // יעד שלא בתפקיד — מסך הבית של המשתמש (נפתח לכולם)
  const allowed = (path: string) => !profile || canOpen(profile, path);
  const guideHref = profile && !profile.trial ? helpHref(profile, pathname, T.lang) : null;
  // המסך שמעל המסך הזה: ניווט אליו הוא יציאה, ולכל מסך אחר — פעולה קדימה (lib/nav/trail)
  const parentScreen = backTo ? screenOf(resolvePath(backTo, backParams)) : "";
  useEffect(() => noteParent(pathname, parentScreen), [pathname, parentScreen]);
  /** המסך שממנו באת, אם אפשר לחזור אליו */
  function cameHere(): string | null {
    const came = cameFrom(trailAt(href, historyIndex));
    return came && allowed(screenOf(came)) ? came : null;
  }
  // "/" שמחזיר לאותו מסך (טאבלט בבחירת התחנה, סוכן בבית הדוחות): אין לאן לרדת
  const homeHere = profile && backTo === "/" && (isTablet() ? pathname === "/centers" : profile.role === "operator" && pathname === workerHome(profile));
  const showBack = backWhenCame ? Boolean(cameHere()) : showsBack({ backTo, onBack }) && !(homeHere && !cameHere());
  /** לפי back.ts: onBack → המסך שממנו באת → backTo (קבוע) → צעד אחורה עם רשת ביטחון */
  function goBack() {
    const came = cameHere();
    const plan = backPlan({ onBack, cameFrom: came, backTo, canGoBack });
    // מרוקנים את המסלול: הלחיצה הבאה יורדת בהיררכיה (backTo), לא עוד צעד אחורה (בעלים 3.11.2026)
    if (plan === "custom") {
      writeTrail([href]);
      return onBack?.();
    }
    if (leaveOk && !leaveOk()) return;
    if (plan === "came" || plan === "target") writeTrail([]);
    if (plan === "came" && came) return void navigate({ href: came } as never);
    if (plan === "target" && backTo) {
      if (!allowed(resolvePath(backTo, backParams))) return void navigate({ to: "/" });
      return void navigate({ to: backTo, params: backParams, search: backSearch } as never);
    }
    const fallback = () => void navigate({ to: allowed("/floor") ? "/floor" : "/", replace: true });
    if (plan === "none") return fallback();
    backWithFallback({ back: () => router.history.back(), href: () => window.location.href, path: () => window.location.pathname, fallback });
  }
  // חיפוש מכל מסך (Ctrl+K) — למי שפותח את השאילתא; לא במסכי העובד
  const canSearch = Boolean(profile) && !T.worker && allowed("/lookup");
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  // פעמון: תזכורות משימה פתוחות (עבר היעד / מתקרב / הפקע בתחנה) — למי שמחובר; לא במסכי העובד
  const [bell, setBell] = useState(0);
  useEffect(() => {
    if (!profile || T.worker) return;
    let live = true;
    void safeCall(() => taskBadge(), { label: "taskBadge" }).then((res) => live && res.ok && setBell(res.data));
    return () => {
      live = false;
    };
  }, [profile?.userId, T.worker]);
  useEffect(() => {
    if (!canSearch) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canSearch]);
  return (
    <div dir={T.dir} lang={T.lang} className="shell flex min-h-screen flex-col bg-paper text-ink">
      <header className="shell-top no-print shrink-0 border-b border-line bg-card text-title">
        {/* טלפון (בעלים 31.10: "מספר הפקע נראה חתוך"): הכותרת עד שתי שורות, והשם ליד הסמל יורד — האות שבעיגול מספיקה */}
        <div className="flex min-h-14 items-center gap-2 px-3 py-1 sm:h-14 sm:px-4 sm:py-0">
          {showBack ? (
            <button
              type="button"
              onClick={goBack}
              aria-label={T.t("shell.back")}
              data-root={pathname === "/floor" && !cameHere() ? "" : undefined}
              className="shell-back grid size-10 shrink-0 place-items-center rounded-lg text-title hover:bg-paper"
            >
              {/* "אחורה" = לכיוון תחילת השורה: ימינה בעברית, שמאלה באנגלית */}
              {T.dir === "rtl" ? <ChevronRight className="size-5" /> : <ChevronLeft className="size-5" />}
            </button>
          ) : (
            <Link to="/" aria-label="GOLD FLOW" className="shell-brand flex shrink-0 items-center gap-2">
              <Brand />
            </Link>
          )}
          {/* הסמל — תמיד למסך הראשי (ניהול / ייצור לפי התפקיד), גם כשליד יש "חזרה" */}
          {showBack ? (
            <Link to={allowed("/") ? "/" : "/floor"} aria-label={T.t("shell.home")} className="shell-brand hidden shrink-0 rounded-lg sm:flex">
              <BrandMark />
            </Link>
          ) : null}
          {title ? <span className="shell-brand hidden text-line sm:inline" aria-hidden>/</span> : null}
          <h1 className="min-w-0 flex-1 text-[15px] leading-snug font-semibold text-title max-sm:line-clamp-2 sm:truncate">{title}</h1>
          {canSearch ? (
            <form
              role="search"
              className="shell-search hidden h-9 w-64 items-center gap-2 rounded-lg border border-line bg-paper px-2.5 text-sm text-muted focus-within:border-muted/50 focus-within:bg-card md:flex"
              onSubmit={(e) => {
                e.preventDefault();
                const q = query.trim();
                if (!q) return;
                setQuery("");
                searchRef.current?.blur();
                jumpTo("/lookup");
                void navigate({ to: "/lookup", search: { q } } as never);
              }}
            >
              <Search className="size-4 shrink-0" aria-hidden />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="חיפוש פקע, לקוח או מק״ט"
                placeholder="חיפוש פקע, לקוח, מק״ט"
                className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-muted"
              />
              <kbd dir="ltr" className="rounded border border-line bg-card px-1 text-[11px] text-muted">
                Ctrl K
              </kbd>
            </form>
          ) : null}
          {/* סריקת שעון הכניסה (הבעלים 13.12): לעובד שמחתים ב־GOLD FLOW, בכל מסך. יציאה בהחתמה = ניתוק (punch-page) */}
          {profile && profile.clockPunch && !profile.trial && !profile.partnerId && hasModule(profile, "attendance") ? (
            <Suspense fallback={null}>
              <ClockScanButton />
            </Suspense>
          ) : null}
          {/* עזרה ותמיכה (הבעלים 9.12): רק במפעל לקוח (edition שאינו internal) — מפעל פנימי לא רואה כלום */}
          {profile && !profile.trial ? <SupportHeaderButton userId={profile.userId} screen={pathname} /> : null}
          {/* במסכי העובד — רק במסך הראשון שלו (בחירת התחנה) */}
          {profile && (!T.worker || pathname === "/" || pathname === "/centers") ? (
            <Link to={"/tasks" as never} search={{ tab: "mine" } as never} aria-label={bell ? T.t("shell.reminders", { n: bell }) : T.t("shell.tasks")} className="relative grid size-10 shrink-0 place-items-center rounded-lg text-muted hover:bg-paper hover:text-title">
              <Bell className="size-5" aria-hidden />
              {bell ? <span className="absolute top-1.5 end-1.5 grid min-w-4 place-items-center rounded-full bg-late-ink px-1 text-[10px] font-bold leading-4 text-card">{bell > 99 ? "99+" : bell}</span> : null}
            </Link>
          ) : null}
          {/* "איך עושים את זה" (הבעלים 16.12): הפרק של המסך הזה במדריך של מי שמחובר, בשפה שלו (rules/learn helpHref). אין פרק — אין כפתור */}
          {guideHref ? (
            <a
              href={guideHref}
              target="_blank"
              rel="noopener"
              data-testid="screen-guide"
              aria-label={T.t("shell.guide")}
              title={T.t("shell.guide")}
              className="grid size-10 shrink-0 place-items-center rounded-lg text-muted hover:bg-paper hover:text-title"
            >
              <BookOpen className="size-5" aria-hidden />
            </a>
          ) : null}
          {hint ? (
            <button
              type="button"
              aria-label={T.t("shell.help")}
              onClick={() => setHelp((v) => !v)}
              className="grid size-10 shrink-0 place-items-center rounded-lg text-muted hover:bg-paper hover:text-title"
            >
              <Info className="size-5" />
            </button>
          ) : null}
          {T.langs.length > 1 ? (
            <select
              aria-label={T.t("shell.lang")}
              value={T.chosen}
              onChange={(e) => T.setLang(e.target.value as typeof T.chosen)}
              className="h-9 shrink-0 rounded-lg border border-line bg-card px-1 text-sm text-title"
            >
              {T.langs.map((id) => (
                <option key={id} value={id}>
                  {langInfo(id).label}
                </option>
              ))}
            </select>
          ) : null}
          {profile ? <TabletSwitch /> : null}
          <div className="text-ink max-sm:[&>div>span:not(.rounded-full)]:hidden [&_.rounded-full]:bg-header [&_.rounded-full]:text-card">
            <UserButton />
          </div>
        </div>
      </header>
      {help && hint ? (
        <p className="no-print border-b border-line bg-card px-4 py-3 text-sm leading-relaxed text-ink">{hint}</p>
      ) : null}
      {profile && !profile.trial && !profile.partnerId && hasModule(profile, "meals") && MEAL_SCREENS.test(pathname) ? (
        <Suspense fallback={null}>
          <MealBar userId={profile.userId} />
        </Suspense>
      ) : null}
      <div className="shell-body flex min-h-0 w-full min-w-0 flex-1 flex-col">{children}</div>
      {actions ? (
        <div className="shell-actions no-print sticky bottom-0 z-10 border-t border-line bg-card/95 px-3 py-2 backdrop-blur">{actions}</div>
      ) : null}
      {/* sticky בלי top / bottom: נשאר באותו מקום בדיוק, אבל כשהתוכן מגיע ודוחף אותו מהמסך זה לא נספר כקפיצה (הגורם השכיח ב־CLS באתר החי, 2.11: עד 0.035 בכל מסך) */}
      <footer className="no-print sticky px-3 py-2 text-center text-xs text-muted">{T.t("shell.footer")}</footer>
    </div>
  );
}

/** האייקון של האתר (G זהב, F לבן — כמו הלוגו) */
export function BrandMark() {
  return <img src="/favicon.svg" alt="" aria-hidden className="size-8 shrink-0 rounded-lg" />;
}

/** שם האתר כמו בלוגו: GOLD בזהב, FLOW בנייבי, באותיות גדולות וצמודות — על ההדר הלבן */
export function Brand() {
  const gold = { backgroundImage: "linear-gradient(90deg, #a67c2a, #d4a93f 50%, #a67c2a)", WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" };
  return (
    <span dir="ltr" className="flex shrink-0 items-center gap-2">
      <BrandMark />
      <span className="text-[13px] font-extrabold tracking-[0.08em]">
        <span style={gold}>GOLD</span>
        <span className="text-header">FLOW</span>
      </span>
    </span>
  );
}

export function Note({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p className="rounded-lg border border-line border-s-4 border-s-action bg-card px-3 py-2 text-sm text-ink" role="status">
      {text}
    </p>
  );
}

const tones = {
  action: "rounded-lg bg-action text-title hover:bg-action-deep",
  deep: "rounded-lg bg-header text-card hover:bg-title",
  setup: "rounded-lg bg-setup text-title",
  ghost: "rounded-lg border border-line bg-card text-title hover:bg-paper",
} as const;

export function BarButton({
  children,
  onClick,
  tone = "action",
  disabled,
  type = "button",
  size = "md",
  "data-testid": testId,
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: keyof typeof tones;
  disabled?: boolean;
  type?: "button" | "submit";
  "data-testid"?: string;
  /** md — 44 (כמו שדה); sm — 36, בטופס צפוף שהשדות בו 36 (הצעת מחיר) — שהשורה תהיה בגובה אחד */
  size?: "md" | "sm";
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
      className={`inline-flex ${size === "sm" ? "h-9 px-3" : "min-h-11 px-4"} items-center justify-center gap-2 text-sm font-semibold transition-colors disabled:opacity-50 ${tones[tone]}`}
    >
      {children}
    </button>
  );
}

/** שדה — בגובה 44, כמו BarButton (בעלים 25.10: "שים לב כל דבר בגובה שונה": השדה היה 48 והכפתור שלידו 44) */
/** המראה של TextInput — גם לשדות התאריך (date-input.tsx) שמחליפים אותו */
export const TEXT_INPUT_CLASS = "h-11 w-full rounded-lg border border-line bg-card px-3 text-ink outline-none focus:border-muted/60 focus:ring-2 focus:ring-action-tint";

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={TEXT_INPUT_CLASS}
    />
  );
}

export function SuggestInput({
  value,
  onChange,
  onPick,
  options,
  placeholder,
  inputMode,
  type = "text",
  required,
  inputClassName,
  limit,
  rows,
}: {
  value: string;
  onChange: (value: string) => void;
  onPick?: (option: SuggestOption) => void;
  options: SuggestOption[];
  /** כמה שורות מוצגות (ברירת המחדל של filterSuggestions: 8) */
  limit?: number;
  placeholder?: string;
  inputMode?: InputHTMLAttributes<HTMLInputElement>["inputMode"];
  type?: string;
  required?: boolean;
  inputClassName?: string;
  /**
   * כמה שורות (בעלים 24.11: "אני צריך מספר שורות לכתובת האספקה"): מעל 1 — שדה של כמה שורות.
   * Enter יורד שורה; בוחר הצעה רק אחרי שהגיעו אליה בחצים
   */
  rows?: number;
}) {
  const listId = useId();
  const boxRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const multi = (rows ?? 1) > 1;
  const [arrowed, setArrowed] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState({ top: 0, left: 0, width: 240, up: false });
  const shown = useMemo(() => (open ? filterSuggestions(value, options, limit) : []), [limit, open, options, value]);

  function move() {
    const el = boxRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    const up = below < 140 && rect.top > below;
    // שורות עם תיאור (בעלים 10.11: "לא רואים את התיאור"): רשימה רחבה מהשדה, צמודה לקצה הימני שלו ובתוך המסך
    const width = Math.min(window.innerWidth - 16, Math.max(rect.width, shown.some((option) => option.hint) ? 460 : 240));
    setPlace({
      top: up ? rect.top - 4 : rect.bottom + 4,
      left: Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width)),
      width,
      up,
    });
  }

  useEffect(() => {
    if (!open) return;
    move();
    const onScroll = () => move();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open, value, shown.length]);

  // רשימה ארוכה: השורה שמגיעים אליה במקלדת נשארת בתצוגה
  useEffect(() => {
    if (open) listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function choose(option: SuggestOption) {
    if (onPick) onPick(option);
    else onChange(option.value);
    setOpen(false);
  }

  const box = {
        ref: boxRef,
        role: "combobox",
        "aria-expanded": open && shown.length > 0,
        "aria-controls": listId,
        "aria-autocomplete": "list" as const,
        autoComplete: "off",
        required,
        inputMode,
        placeholder,
        value,
        onFocus: () => {
          if (!value.trim()) {
            setOpen(true);
            setActive(0);
            setArrowed(false);
          }
        },
        onBlur: () => window.setTimeout(() => setOpen(false), 120),
        onChange: (e: { target: { value: string } }) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(0);
          setArrowed(false);
        },
        onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
          if (e.key === "ArrowDown" && !open) {
            setOpen(true);
            setActive(0);
            setArrowed(true);
            return;
          }
          if (!open || shown.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setArrowed(true);
            setActive((n) => (n + 1) % shown.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setArrowed(true);
            setActive((n) => (n - 1 + shown.length) % shown.length);
          } else if (e.key === "Enter" && shown[active] && (!multi || arrowed)) {
            e.preventDefault();
            choose(shown[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        },
  };

  return (
    <div className="relative">
      {multi ? (
        <textarea
          {...box}
          rows={rows}
          className={inputClassName ?? "min-h-11 w-full resize-y rounded-lg border border-line bg-card px-3 py-2 leading-snug text-ink outline-none focus:border-action"}
        />
      ) : (
        <input {...box} type={type} className={inputClassName ?? "h-11 w-full rounded-lg border border-line bg-card px-3 text-ink outline-none focus:border-action"} />
      )}
      {open && shown.length > 0 ? (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          className="fixed z-50 max-h-64 overflow-auto rounded-lg border border-line bg-card py-1 text-sm shadow-lg"
          style={{
            top: place.top,
            left: place.left,
            width: place.width,
            transform: place.up ? "translateY(-100%)" : undefined,
          }}
        >
          {shown.map((option, index) => {
            const head = index === 0 || shown[index - 1]?.group !== option.group;
            return (
              <li key={`${option.group}-${option.value}-${option.id ?? ""}`}>
                {head ? <p className="px-3 pt-2 text-xs text-muted">{option.group}</p> : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  className={`flex min-h-11 w-full items-center justify-between gap-3 px-3 py-1 text-right ${index === active ? "bg-paper" : ""}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(option)}
                >
                  <span className={option.hint ? "shrink-0 font-semibold" : "font-semibold"}>{option.value}</span>
                  {option.hint ? <span className="min-w-0 text-muted [overflow-wrap:anywhere]">{option.hint}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/** fit: הטבלה ברוחב החלון והטקסט נשבר לשורות — בלי גלילה הצידה (גלילה רק כשהמסך צר מהמינימום) */
/**
 * טבלה ברוחב המסך: טקסט ארוך נשבר לשורות (לא "כרוחב התוכן" עם גלילה הצידה — משתמש, 15.10.2026).
 * גלילה הצידה רק כשהעמודות באמת לא נכנסות (שדות קלט, מסך צר). fit — נשאר לתאימות.
 */
export function DataTable({ children }: { children: ReactNode; fit?: boolean }) {
  const ref = useRef<HTMLTableElement>(null);
  // קוד / מספר / תאריך (מילה אחת בלי רווח, קצר) לא נשבר באמצע: "BOX-440", "SO-7830". טקסט עם רווחים נשבר כרגיל
  useLayoutEffect(() => {
    ref.current?.querySelectorAll("td").forEach((td) => {
      const text = (td.textContent ?? "").trim();
      td.style.whiteSpace = text && text.length <= 24 && !/\s/.test(text) ? "nowrap" : "";
    });
  });
  // כותרת עמודה בשורה אחת: כשהשורות מגיעות והעמודות מצטופפות (מסגרת הניהול לוקחת רוחב), כותרת שנשברה לשתי שורות
  // הגביהה את כל שורת הכותרות והמסך קפץ (/open, CLS 0.07). טבלה רחבה גוללת בתוך המסגרת שלה, כמו קודם
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-card">
      <table ref={ref} className="w-full border-collapse text-sm [&_th]:whitespace-nowrap">{children}</table>
    </div>
  );
}

export function LaunchTile({
  to,
  params,
  search,
  label,
  icon,
  hint,
  size = "md",
  tone = "ink",
}: {
  to: string;
  params?: Record<string, string>;
  /** למשל { tab: "meals" } — לשונית בניהול */
  search?: Record<string, string>;
  label: string;
  icon?: ReactNode;
  hint?: string;
  size?: "md" | "lg";
  tone?: "ink" | "run" | "setup" | "press" | "action";
}) {
  const { dir } = useT();
  // זהב עדין רק לפעולות העיקריות; כל השאר — אייקון נייבי במסגרת לבנה (אפור ל"עוד")
  const wash = {
    action: "border-[#f1e3bd] bg-action-tint text-action-ink",
    run: "border-line bg-card text-header",
    setup: "border-line bg-card text-header",
    press: "border-line bg-card text-header",
    ink: "border-line bg-card text-muted",
  }[tone];
  return (
    <Link
      to={to as never}
      params={params as never}
      search={search as never}
      className={`group flex items-center gap-3 rounded-xl border border-line bg-card px-4 transition hover:border-muted/30 hover:shadow-[0_2px_8px_rgba(16,24,40,0.06)] ${size === "lg" ? "min-h-20" : "min-h-[4.5rem]"}`}
    >
      {icon ? (
        <span className={`grid size-10 shrink-0 place-items-center rounded-lg border ${wash}`}>{icon}</span>
      ) : (
        <span className="h-8 w-1 shrink-0 rounded-full bg-line" />
      )}
      <span className="min-w-0 flex-1 text-start">
        <span className="block text-[15px] font-semibold text-title">{label}</span>
        {hint ? <span className="mt-0.5 block truncate text-[13px] text-muted">{hint}</span> : null}
      </span>
      {/* "קדימה" = לכיוון סוף השורה: שמאלה בעברית, ימינה באנגלית */}
      {dir === "rtl" ? <ChevronLeft className="size-4 shrink-0 text-muted/50 transition group-hover:text-muted" aria-hidden /> : <ChevronRight className="size-4 shrink-0 text-muted/50 transition group-hover:text-muted" aria-hidden />}
    </Link>
  );
}

// ───────────── חיפוש מקום כמו בווייז (הבעלים 3.12) ─────────────
// כותבים שם ("אמג'ד ג.ר"), ומקבלים מקומות מגוגל עם כתובת, לבחירה. קישור "פתח בווייז" תמיד מוצג, גם בלי חיפוש מקומות (המצב "לא הופעל").
// בחירה מוחזרת למי שקורא, והוא שומר בנתיב הקיים שלו. בקובץ הזה ולא בקובץ משלו: ארבעה מסכים משתמשים בו, וקובץ משותף חדש היה דוחף את
// מספר קבצי הדפדפן מעל התקרה (_test/build/no-dsn.test.mjs)
const DEBOUNCE_MS = 450;

export function WazeLink({ name, address, lat, lng, className }: { name?: string; address?: string; lat?: number | null; lng?: number | null; className?: string }) {
  const { t } = useT();
  const href = wazePlaceLink({ name, address, lat, lng });
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noreferrer" className={className ?? "inline-flex min-h-9 items-center rounded-lg border border-line bg-card px-3 text-xs font-semibold hover:bg-soft"}>
      {t("ps.waze")}
    </a>
  );
}

export function PlaceSearchBox({ onPick, initialText = "" }: { onPick: (place: FoundPlace) => void; initialText?: string }) {
  const { t } = useT();
  const [text, setText] = useState(initialText);
  const [result, setResult] = useState<(PlaceSearch & { q: string }) | null>(null);
  const [error, setError] = useState("");
  const q = text.trim();
  useEffect(() => {
    if (q.length < PLACES_MIN_CHARS + 1) {
      setResult(null);
      setError("");
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      void findPlaces({ data: { text: q } }).then((r) => {
        if (!live) return;
        if (r.ok) {
          setResult({ ...r.data, q });
          setError("");
        } else setError(r.error);
      });
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  const searching = q.length > PLACES_MIN_CHARS && result?.q !== q && !error;
  return (
    <div className="grid gap-1.5" role="group" aria-label={t("ps.search")}>
      <input
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={t("ps.placeholder")}
        aria-label={t("ps.search")}
        className="h-10 min-w-0 rounded-lg border border-line bg-card px-2 text-sm"
      />
      {searching ? <p className="text-xs text-muted" aria-live="polite">{t("ps.searching")}</p> : null}
      {error ? <p className="text-xs font-semibold text-late-ink" role="alert">{error}</p> : null}
      {result?.state === "disabled" ? (
        <p className="text-xs text-muted" role="status">
          <b>{t("ps.disabled")}</b> · {t("ps.disabledHint")}
        </p>
      ) : null}
      {result?.state === "limit" ? <p className="text-xs text-muted" role="status">{t("ps.limit")}</p> : null}
      {result?.state === "ok" && result.q === q && !result.places.length ? <p className="text-xs text-muted" role="status">{t("ps.none")}</p> : null}
      {result?.state === "ok" && result.q === q
        ? result.places.map((p, i) => (
            <div key={`${p.lat},${p.lng},${i}`} className="flex items-stretch gap-1.5">
              <button type="button" className="min-h-10 min-w-0 flex-1 rounded-lg border border-line bg-card px-3 text-start text-sm break-words" onClick={() => onPick(p)}>
                <b>{p.name || p.address}</b>
                {p.name && p.address ? <span className="text-muted"> · {p.address}</span> : null}
              </button>
              <WazeLink name={p.name} address={p.address} lat={p.lat} lng={p.lng} />
            </div>
          ))
        : null}
      {q ? <WazeLink name={q} className="inline-flex min-h-9 w-fit items-center rounded-lg px-1 text-xs font-semibold text-muted underline" /> : null}
    </div>
  );
}
