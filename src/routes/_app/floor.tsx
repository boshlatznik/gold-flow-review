import { createFileRoute } from "@tanstack/react-router";
import { phoneScreen } from "@/lib/mes/rules/phone";
import { phoneFullView, setPhoneFullView, useMedia, usePhone } from "@/lib/use-phone";
import { RoleHome } from "@/components/role-home";
import { DownloadsTile } from "@/components/downloads";
import { HomeShortcuts } from "@/components/home-shortcuts";
import { PilotChecklist } from "@/components/pilot-checklist";
import {
  Archive,
  Calculator,
  CalendarRange,
  ChartColumn,
  Factory,
  FilePlus2,
  Flame,
  Inbox,
  ListTodo,
  LockOpen,
  MonitorDot,
  Package,
  Palette,
  Plus,
  Scissors,
  Search,
  Settings,
  TriangleAlert,
  Truck,
  Users,
  Utensils,
  Warehouse,
  GraduationCap,
  Activity,
  type LucideIcon,
} from "lucide-react";
import { LaunchTile, Shell, useProfile } from "@/components/mes-ui";
import { canOpen } from "@/lib/mes/rules/roles";
import { riskCounts } from "@/lib/mes/risk-api";
import { floorStats } from "@/lib/mes/api";
import { useEffect, useState } from "react";
import { readLast, saveLast } from "@/lib/last-seen";
import { Link } from "@tanstack/react-router";
import { safeCall } from "@/lib/safe-call";

export const Route = createFileRoute("/_app/floor")({
  component: Floor,
});

type Place = "/open" | "/order" | "/approvals" | "/live" | "/chart" | "/lookup" | "/manage" | "/centers" | "/printed" | "/release" | "/ship" | "/quote" | "/brief" | "/gantt" | "/dies" | "/inks" | "/customers" | "/tasks" | "/learn" | "/die-layout" | "/trial-plants" | "/ops";

/**
 * לפי תדירות שימוש: למעלה — העבודה היומית (הזמנה ← פקע ← שחרור בזהב עדין, ואז שאילתא, משלוח ואישורים).
 * באמצע — מעקב אחרי הרצפה. למטה, באפור — מה שנכנסים אליו לפעמים.
 */
const GROUPS: {
  title: string;
  tone: "action" | "run" | "ink";
  size: "md" | "lg";
  items: { label: string; hint: string; to: Place; icon: LucideIcon; primary?: boolean }[];
}[] = [
  {
    title: "עבודה יומית",
    tone: "run",
    size: "lg",
    items: [
      { label: "פתיחת הזמנה", hint: "קליטת הזמנת לקוח", to: "/order", icon: FilePlus2, primary: true },
      { label: "פתיחת פקע", hint: "מההזמנה אל הרצפה", to: "/open", icon: Package, primary: true },
      { label: "שחרור פקע", hint: "כמות, יחידות במבלט, ושחרור לרצפה", to: "/release", icon: LockOpen, primary: true },
      { label: "שאילתא לפקע", hint: "חיפוש, שינוי תהליך, הזמנת לקוח, הדפסה ומחיקה", to: "/lookup", icon: Search },
      { label: "תעודות משלוח", hint: "משלוח ו-COC לחומרים", to: "/ship", icon: Truck },
      { label: "ממתין לאישור", hint: "הצעות מהמייל: הוראות, תשובות והזמנות", to: "/approvals", icon: Inbox },
      { label: "משימות", hint: "שלי, לוח, רשימה וציר זמן — לפי תפקיד", to: "/tasks", icon: ListTodo },
      { label: "קדם דפוס", hint: "סידור סכינים: קובץ, מידות או תמונה → הצעת מחיר", to: "/die-layout", icon: Scissors },
    ],
  },
  {
    title: "מעקב רצפה",
    tone: "run",
    size: "md",
    items: [
      { label: "רצפת ייצור", hint: "תורים לפי מרכז עבודה", to: "/centers", icon: Factory },
      { label: "זמן אמת", hint: "מה רץ על המכונות עכשיו", to: "/live", icon: MonitorDot },
      { label: "גאנט ייצור", hint: "מה רץ, מה מאחר, ומה יזוז", to: "/gantt", icon: CalendarRange },
      { label: "סיכון אספקה", hint: "מה מאחר, מאיפה ההערכה, ושינוי תאריך", to: "/brief", icon: TriangleAlert },
      { label: "לוח בקרה", hint: "זרימה, הפסד זמן, חריגות ומוכנות למשמרת", to: "/chart", icon: ChartColumn },
      { label: "מחסן מבלטים", hint: "DOT, רשימת זריקה וממתין למבלט", to: "/dies", icon: Warehouse },
      { label: "מחסן צבע", hint: "פנטונים: פורמולה רשמית ושלנו, יתרה בקילו", to: "/inks", icon: Palette },
    ],
  },
  {
    title: "עוד",
    tone: "ink",
    size: "md",
    items: [
      { label: "הצעת מחיר", hint: "תהליך, קושי, והפיכה להזמנה", to: "/quote", icon: Calculator },
      { label: "לקוחות", hint: "סוכן, עבודות פתוחות והצעות", to: "/customers", icon: Users },
      { label: "עבודות שנסגרו", hint: "אחרי שליחה למחסן", to: "/printed", icon: Archive },
      { label: "הגדרות", hint: "אנשים, המפעל, הדפסה וחיבורים", to: "/manage", icon: Settings },
      { label: "מרכז תפעול", hint: "כל התחומים במבט אחד: ירוק, כהבעלים, אדום ומה דורש אדם", to: "/ops", icon: Activity },
      { label: "מרכז הדרכה", hint: "מדריך המנהל, סרט התדמית וסרטונים", to: "/learn", icon: GraduationCap },
      // בעלים בלבד (לא ב־SCREENS של rules/roles): קונים מבחוץ שפתחו מפעל ניסיון ב־/trial
      { label: "מפעלי ניסיון", hint: "Trial plants: לידים מהניסיון לקונים מבחוץ", to: "/trial-plants", icon: Flame },
    ],
  },
];

/** "יום שני, 12 באוקטובר" */
const today = () => new Intl.DateTimeFormat("he-IL", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Jerusalem" }).format(new Date());

/**
 * מסגרת הניהול במחשב (מ־1100 — Grok, 25.10): המסך הזה הוא «היום» — המונים, «פתיחת הזמנה» (פליז, רק למי שפותח הזמנה)
 * ומסך הבית לפי התפקיד; קיר האריחים יורד (התפריט בצד מחליף אותו). מתחת ל־1100 — כמו שהיה (ה־CSS מחליט: frame-only / frame-hide).
 */
function Floor() {
  const profile = useProfile();
  const wide = useMedia("(min-width: 1100px)");
  // טלפון: רק מסכי היום־יום (rules/phone). השאר — במחשב, או "כל המסכים" למטה
  const phone = usePhone();
  const [all, setAll] = useState(false);
  useEffect(() => setAll(phoneFullView()), []);
  const shown = (to: string) => canOpen(profile, to) && (!phone || all || phoneScreen(to));
  // אותן ספירות כמו במסך סיכון האספקה, ועוד ברצפה / ממתין לאישור
  // המספרים מהפעם הקודמת מיד (פס המדדים לא דוחף את המסך כשהם מגיעים), והעדכניים ברקע
  const key = `floor:${profile.userId}`;
  const [alerts, setAlerts] = useState<{ late: number; risk: number } | null>(() => readLast<{ alerts: { late: number; risk: number } | null }>(key)?.alerts ?? null);
  const [stats, setStats] = useState<{ onFloor: number; waiting: number } | null>(() => readLast<{ stats: { onFloor: number; waiting: number } | null }>(key)?.stats ?? null);
  useEffect(() => {
    if (!profile || profile.role !== "manager") return;
    void safeCall(() => floorStats(), { label: "floorStats" }).then((res) => res.ok && setStats(res.data));
    if (!canOpen(profile, "/brief")) return;
    void safeCall(() => riskCounts(), { label: "riskCounts" }).then((res) => {
      if (res.ok) setAlerts({ late: res.data.late, risk: res.data.risk });
    });
    // לפי המשתמש, לא לפי האובייקט: הפרופיל מתחלף כשהוא מתרענן ברקע, וכל פתיחה ספרה הכל פעמיים במסד
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.userId]);
  useEffect(() => {
    if (stats || alerts) saveLast(key, { stats, alerts });
  }, [key, stats, alerts]);
  // התאים לפי התפקיד מההתחלה (ערך "—" עד שהמספר מגיע): הפס תופס את מקומו מיד, והמסך לא קופץ
  const manager = profile.role === "manager";
  const brief = manager && canOpen(profile, "/brief");
  const cells: { label: string; value: number | null; to: Place; chip?: { text: string; tone: "risk" | "warn" } }[] = [
    ...(manager && canOpen(profile, "/centers") ? [{ label: "ברצפה", value: stats?.onFloor ?? null, to: "/centers" as Place }] : []),
    ...(manager && canOpen(profile, "/approvals") ? [{ label: "ממתין לאישור", value: stats?.waiting ?? null, to: "/approvals" as Place }] : []),
    ...(brief ? [{ label: "בסיכון", value: alerts?.risk ?? null, to: "/brief" as Place, chip: alerts?.risk ? { text: "לבדיקה", tone: "warn" as const } : undefined }] : []),
    ...(brief ? [{ label: "באיחור", value: alerts?.late ?? null, to: "/brief" as Place, chip: alerts?.late ? { text: "דחוף", tone: "risk" as const } : undefined }] : []),
  ];
  return (
    <Shell
      title={
        <>
          <span className="frame-hide">ניהול הייצור</span>
          <span className="frame-only">היום</span>
        </>
      }
      backTo="/"
      hint="מכאן נפתחת הזמנה, משתחררת פקע לניתוב, ועוקבים אחרי הרצפה. הדיווח עצמו נמצא תחת ייצור."
    >
      {/* ריפוד 12 מכל צד, כמו בשאר המסכים — התוכן מתחיל באותו מקום בכל מסך (בעלים 25.10, סקירה) */}
      <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-7 p-3">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-title">
              <span className="frame-hide">ניהול הייצור</span>
              <span className="frame-only">היום</span>
            </h2>
            <p className="mt-1 text-sm text-muted">{today()}</p>
          </div>
          {shown("/order") ? (
            <Link to="/order" className="frame-brass ms-auto inline-flex h-10 items-center gap-1.5 rounded-lg bg-action px-4 text-sm font-semibold text-title hover:bg-action-deep">
              <Plus className="size-4" aria-hidden />
              פתיחת הזמנה
            </Link>
          ) : null}
        </div>
        {/* הקיצורים של המנהל (בעלים 16.11: "במקום הכי ברור ובולט באתר") — מעל המונים, בכל רוחב מסך */}
        <HomeShortcuts />
        {/* מפעל שנפתח ב־/start: הצעדים הבאים (רק לבעלים שלו; אחרת לא מוצג כלום) */}
        <PilotChecklist />
        {cells.length ? (
          <div className="grid grid-cols-2 overflow-hidden rounded-xl border border-line bg-card sm:grid-cols-4" aria-label="מדדי רצפה">
            {cells.map((c, i) => (
              <Link key={c.label} to={c.to} className={`px-4 py-4 hover:bg-paper ${i > 0 ? "border-s border-line" : ""}`}>
                <span className="block text-[13px] text-muted">{c.label}</span>
                <span className="mt-1 flex items-baseline gap-2">
                  <span className="text-2xl font-bold text-title tabular-nums">{c.value === null ? "—" : c.value.toLocaleString("he-IL")}</span>
                  {c.chip ? (
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${c.chip.tone === "risk" ? "frame-urgent bg-late text-late-ink" : "bg-risk text-risk-ink"}`}>{c.chip.text}</span>
                  ) : null}
                </span>
              </Link>
            ))}
          </div>
        ) : null}
        {/* סידור משלוחים (בעלים 17.11: "סידור יום ושבועי יהיו למנהל מחסן, מנהל ייצור, אדמיניסטרציה, בעלים. אפשר לשים בהיום") */}
        {manager && canOpen(profile, "/dispatch") ? (
          <LaunchTile to="/dispatch" tone="action" label="סידור משלוחים" hint="סידור יום ותכנון שבוע למשאיות" icon={<Truck className="size-[18px]" strokeWidth={1.7} />} />
        ) : null}
        {/* ארוחות צהריים (בעלים 15.11: "רוצה שאוסיף כפתור 'ארוחות' במסך הראשי?" — "כן"): אדמיניסטרציה ובעלים, גם בטלפון */}
        {manager && canOpen(profile, "/meals") ? (
          <LaunchTile to="/meals" tone="action" label="ארוחות" hint="ההזמנות של היום, PDF למסעדה, תפריט ודוח חודשי" icon={<Utensils className="size-[18px]" strokeWidth={1.7} />} />
        ) : null}
        {/* «היום» במחשב: מסך הבית לפי התפקיד (במקום קיר האריחים) */}
        {wide && profile.role === "manager" ? (
          <div className="frame-only">
            <RoleHome owner={profile.roles.includes("owner")} allScreens={false} />
            {/* הורדות גם כאן: מנהל במחשב רחב נוחת ב«היום» ולא במסך הבית (הבעלים 2.12.2026) */}
            {canOpen(profile, "/downloads") ? <div className="mt-3"><DownloadsTile /></div> : null}
          </div>
        ) : null}
        <div className="frame-hide contents">
        {GROUPS.map((group) => {
          // לפי התפקיד: מה שלא בתפקיד לא מופיע (rules/roles)
          const items = group.items.filter((item) => shown(item.to));
          if (items.length === 0) return null;
          return (
            <section key={group.title}>
              <h2 className="mb-2.5 text-xs font-semibold tracking-wide text-muted">{group.title}</h2>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                {items.map((item) => (
                  <LaunchTile
                    key={item.label}
                    to={item.to}
                    tone={item.primary ? "action" : group.tone}
                    size={group.size}
                    label={item.label}
                    hint={item.hint}
                    icon={<item.icon className="size-[18px]" strokeWidth={1.7} />}
                  />
                ))}
              </div>
            </section>
          );
        })}
        </div>
        {phone && !all ? (
          <div className="grid gap-1 text-center text-sm">
            <p className="text-muted">בטלפון מוצגים מסכי היום־יום. פתיחת הזמנה, שחרור, גאנט וניהול — מהמחשב.</p>
            <button
              type="button"
              className="justify-self-center font-semibold text-action-ink"
              onClick={() => {
                setPhoneFullView(true);
                setAll(true);
              }}
            >
              להציג את כל המסכים
            </button>
          </div>
        ) : null}
      </div>
    </Shell>
  );
}
