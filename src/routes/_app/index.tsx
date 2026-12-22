import { createFileRoute, Link } from "@tanstack/react-router";
import { Factory, SlidersHorizontal, FileSearch, ScanLine } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { LaunchTile, Shell, useProfile } from "@/components/mes-ui";
import { canOpen, canScanPallets, canSignNotes, ROLE_LABEL, type ManagerRole, type Who } from "@/lib/mes/rules/roles";
import { MyReminders } from "@/components/my-reminders";
import { DownloadsTile } from "@/components/downloads";
import { RoleHome } from "@/components/role-home";
import { HomeShortcuts } from "@/components/home-shortcuts";
import { PilotChecklist } from "@/components/pilot-checklist";
import { choosesShortcuts } from "@/lib/mes/rules/home-shortcuts";
import { phoneScreen } from "@/lib/mes/rules/phone";
import { phoneFullView, usePhone } from "@/lib/use-phone";
import { CENTERS, type MachineRef } from "@/lib/mes/catalog";
import { useT, type MessageKey } from "@/lib/i18n";
import { safeLocal } from "@/lib/safe-storage";
import { hasModule } from "@/modules/registry";

// notify: a manager's own switch for the WhatsApp alerts, lazy, only while the module is on
const MyNotifyCard = lazy(() => import("@/modules/notify/ui/my-notify").then((m) => ({ default: m.MyNotifyCard })));

export const Route = createFileRoute("/_app/")({
  component: Home,
});

type Place = {
  id: string;
  label: string;
  hint: string;
  color: string;
  group: "מסכים" | "תחנות" | "מכונות";
  manager?: boolean;
  to: string;
  params?: Record<string, string>;
  search?: Record<string, string>;
  /** תחנה / מכונה: השם וההסבר נבנים בשפה של העובד */
  centerId?: string;
  machine?: boolean;
};

/** מה שעובד יכול לראות מהמסכים: בשפה שלו. השאר — למנהל, בעברית */
const PLACE_TEXT: Record<string, [MessageKey, MessageKey]> = {
  centers: ["home.floor", "home.floorHint"],
  "ship-scan": ["home.scan", "home.scanHint"],
  hash: ["home.hash", "home.hashShortHint"],
};
const GROUP_TEXT: Record<Place["group"], MessageKey> = { מסכים: "home.groupPages", תחנות: "home.groupCenters", מכונות: "home.groupMachines" };

const COLORS = ["#0f766e", "#b45309", "#1d4ed8", "#be123c", "#6d28d9", "#047857", "#0369a1", "#c2410c", "#0e7490", "#44403c"];

const PAGES: Place[] = [
  { id: "order", label: "פתיחת הזמנה", hint: "קליטת הזמנת לקוח", color: COLORS[0], group: "מסכים", to: "/order", manager: true },
  { id: "open", label: "פתיחת פקע", hint: "מההזמנה אל הרצפה", color: COLORS[1], group: "מסכים", to: "/open", manager: true },
  { id: "release", label: "שחרור פקע", hint: "כמות ושחרור לרצפה", color: COLORS[2], group: "מסכים", to: "/release", manager: true },
  { id: "live", label: "זמן אמת", hint: "מה רץ עכשיו", color: COLORS[5], group: "מסכים", to: "/live" },
  { id: "centers", label: "רצפת ייצור", hint: "תורים לפי תחנה", color: COLORS[4], group: "מסכים", to: "/centers" },
  { id: "lookup", label: "שאילתא", hint: "חיפוש פקע", color: COLORS[6], group: "מסכים", to: "/lookup" },
  { id: "chart", label: "לוח בקרה", hint: "זרימה, חריגות ומוכנות", color: COLORS[3], group: "מסכים", to: "/chart", manager: true },
  { id: "gantt", label: "גאנט ייצור", hint: "מה מאחר ומה יזוז", color: COLORS[2], group: "מסכים", to: "/gantt", manager: true },
  { id: "brief", label: "התראות אספקה", hint: "איחור, תאריך חדש וסיבה", color: COLORS[7], group: "מסכים", to: "/brief", manager: true },
  { id: "ship", label: "תעודות משלוח", hint: "משלוח ומסמכים", color: COLORS[8], group: "מסכים", to: "/ship", manager: true },
  { id: "ship-scan", label: "סריקת משטחים", hint: "מהמחסן לתעודת משלוח", color: COLORS[8], group: "מסכים", to: "/ship-scan" },
  { id: "quote", label: "הצעת מחיר", hint: "תמחור והזמנה", color: COLORS[4], group: "מסכים", to: "/quote", manager: true },
  { id: "printed", label: "עבודות שנסגרו", hint: "אחרי שליחה למחסן", color: COLORS[9], group: "מסכים", to: "/printed" },
  { id: "dies", label: "מחסן מבלטים", hint: "DOT, זריקה וממתין למבלט", color: COLORS[3], group: "מסכים", to: "/dies", manager: true },
  { id: "inks", label: "מחסן צבע", hint: "פנטונים ויתרות", color: COLORS[5], group: "מסכים", to: "/inks" },
  { id: "customers", label: "לקוחות", hint: "סוכן, עבודות והצעות", color: COLORS[6], group: "מסכים", to: "/customers", manager: true },
  { id: "hash", label: "חשבשבת", hint: "לקוחות, הזמנות, תעודות, חשבוניות", color: COLORS[2], group: "מסכים", to: "/hash" },
  { id: "manage", label: "הגדרות", hint: "אנשים, המפעל, הדפסה וחיבורים", color: "#334155", group: "מסכים", to: "/manage", manager: true },
];

function placesFor(who: Who, machines: MachineRef[]): Place[] {
  const role = who.role;
  const allowed = new Set(machines.map((machine) => machine.centerId));
  // לפי התפקיד: מה שלא בתפקיד לא מופיע (rules/roles)
  const pages = PAGES.filter((place) => (place.to === "/ship-scan" ? canScanPallets(who, machines) : place.to === "/ship-sign" ? canSignNotes(who, machines) : canOpen(who, place.to)));
  const centers = CENTERS.filter((center) => (role === "manager" ? canOpen(who, "/queue") : allowed.has(center.id))).map((center, index) => ({
    id: `center:${center.id}`,
    label: center.name,
    hint: "",
    centerId: center.id,
    color: COLORS[index % COLORS.length] ?? COLORS[0],
    group: "תחנות" as const,
    to: "/queue/$centerId",
    params: { centerId: center.id },
    search: { machineId: "" },
  }));
  const direct = machines.map((machine, index) => ({
    id: `machine:${machine.id}`,
    label: machine.name,
    hint: "",
    centerId: machine.centerId,
    machine: true,
    color: COLORS[(index + 3) % COLORS.length] ?? COLORS[0],
    group: "מכונות" as const,
    to: "/queue/$centerId",
    params: { centerId: machine.centerId },
    search: { machineId: machine.id },
  }));
  return [...pages, ...centers, ...direct];
}

function defaultIds(role: "manager" | "operator", roles: ManagerRole[] = []): string[] {
  if (role !== "manager") return ["centers", "live", "lookup"];
  if (roles.includes("owner")) return ["order", "open", "release", "live", "ship", "quote"];
  const out = new Set<string>(["lookup"]);
  if (roles.includes("sales")) ["quote", "customers"].forEach((id) => out.add(id));
  if (roles.includes("print")) ["inks", "center:print"].forEach((id) => out.add(id));
  if (roles.includes("production")) ["open", "release", "dies", "gantt"].forEach((id) => out.add(id));
  if (roles.includes("admin")) ["order", "ship", "approvals", "manage"].forEach((id) => out.add(id));
  return [...out];
}

type Saved = { ids: string[]; colors: Record<string, string> };

function readSaved(raw: string | null, role: "manager" | "operator", roles: ManagerRole[] = []): Saved {
  if (!raw) return { ids: defaultIds(role, roles), colors: {} };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return { ids: parsed.filter((id) => typeof id === "string"), colors: {} };
    }
    if (!parsed || typeof parsed !== "object") return { ids: defaultIds(role, roles), colors: {} };
    const row = parsed as { ids?: unknown; colors?: unknown };
    const ids = Array.isArray(row.ids) ? row.ids.filter((id) => typeof id === "string") : defaultIds(role, roles);
    const colors: Record<string, string> = {};
    if (row.colors && typeof row.colors === "object") {
      for (const [id, color] of Object.entries(row.colors)) {
        if (typeof color === "string" && COLORS.includes(color)) colors[id] = color;
      }
    }
    return { ids, colors };
  } catch {
    return { ids: defaultIds(role, roles), colors: {} };
  }
}

function Home() {
  const profile = useProfile();
  const { t, center } = useT();
  // מי שרשאי לחתום: אותו מסך הוא גם החתימה על תעודות
  const signs = canSignNotes(profile, profile.machines);
  const labelOf = (place: Place) => (place.id === "ship-scan" && signs ? "סריקה וחתימה" : PLACE_TEXT[place.id] ? t(PLACE_TEXT[place.id]![0]) : place.centerId && !place.machine ? center(place.centerId) : place.label);
  const hintOf = (place: Place) => (place.id === "ship-scan" && signs ? "משטחים, קרטונים וחתימה על כמה תעודות" : PLACE_TEXT[place.id] ? t(PLACE_TEXT[place.id]![1]) : !place.centerId ? place.hint : place.machine ? t("home.toMachine", { center: center(place.centerId) }) : t("home.toStation"));
  const places = useMemo(() => placesFor(profile, profile.machines), [profile]);
  const storageKey = `netiv-shortcuts:${profile.userId}`;
  // הקיצורים כבר בציור הראשון (המסך נבנה רק בדפדפן, אחרי הטעינה — routes/_app.tsx): בלי זה הם נדחפו פנימה ודחפו את מה שמעליהם
  const [first] = useState(() => readSaved(safeLocal.getItem(storageKey), profile.role, profile.roles));
  const [ids, setIds] = useState<string[]>(first.ids);
  const [colors, setColors] = useState<Record<string, string>>(first.colors);
  const [manage, setManage] = useState(false);

  useEffect(() => {
    const saved = readSaved(safeLocal.getItem(storageKey), profile.role, profile.roles);
    setIds(saved.ids);
    setColors(saved.colors);
  }, [storageKey, profile.role, profile.roles]);

  function persist(nextIds: string[], nextColors: Record<string, string>) {
    setIds(nextIds);
    setColors(nextColors);
    safeLocal.setItem(storageKey, JSON.stringify({ ids: nextIds, colors: nextColors }));
  }

  function toggle(id: string) {
    persist(ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id], colors);
  }

  function paint(id: string, color: string) {
    persist(ids.includes(id) ? ids : [...ids, id], { ...colors, [id]: color });
  }

  // טלפון: קיצורים רק למסכי היום־יום (השאר במחשב — rules/phone)
  const phone = usePhone();
  const chosen = ids
    .map((id) => places.find((place) => place.id === id))
    .filter((place): place is Place => Boolean(place))
    .filter((place) => !phone || phoneFullView() || phoneScreen(place.to));
  const groups = ["מסכים", "תחנות", "מכונות"] as const;

  return (
    <Shell
      title={t("home.title")}
      hint={t("home.hint")}
      backWhenCame
    >
      <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-5 p-3">
        <p className="text-sm text-muted">
          {profile.plantName} · {profile.displayName} · {profile.role === "manager" ? profile.roles.map((r) => ROLE_LABEL[r]).join(" + ") || "מנהל" : t("home.worker")} · {t("home.trial")}
        </p>
        {/* סריקה וחתימה במקום אחד, ראשון במסך הטלפון (בעלים 16.11: "שני אלה גם ככה נמצאים באותו מסך, אפשר לצמצם לאחד"):
            מי שרשאי לחתום (canSignNotes: אדמיניסטרציה / ייצור, הבעלים, ועובד בתחנת ממתין למשלוח). הקיצור הנפרד "חתימה על תעודות" ירד */}
        {phone && signs ? (
          <LaunchTile to="/ship-scan" size="lg" tone="press" label="סריקה וחתימה" hint="משטחים, קרטונים וחתימה על כמה תעודות" icon={<ScanLine className="size-6" />} />
        ) : null}
        {/* הקיצורים של המנהל (בעלים 16.11) — בראש המסך; במחשב רחב מנהל עובר ל«היום» (‎/floor‎), ושם הם מעל המונים */}
        <HomeShortcuts />
        {/* מפעל שנפתח ב־/start: הצעדים הבאים (רק לבעלים שלו; אחרת לא מוצג כלום) */}
        <PilotChecklist />
        <div className="grid gap-3 sm:grid-cols-2">
          <LaunchTile to="/centers" size="lg" tone="run" label={t("home.production")} hint={t("home.productionHint")} icon={<Factory className="size-6" />} />
          {profile.role === "manager" && canOpen(profile, "/floor") ? (
            <LaunchTile to="/floor" size="lg" tone="press" label="ניהול" hint="הזמנה, פקע, ניתוב ושליטה" icon={<SlidersHorizontal className="size-6" />} />
          ) : (
            <div className="grid min-h-28 place-items-center rounded-lg border border-line bg-card px-4 text-center text-muted">
              {t("home.managersOnly")}
            </div>
          )}
        </div>
        {/* דוחות חשבשבת (בעלים 1.11.2026): בעלים, אדמיניסטרציה, סוכנים — גם עובד שסומן סוכן */}
        {canOpen(profile, "/hash") ? <LaunchTile to="/hash" label={t("home.hash")} hint={t("home.hashHint")} icon={<FileSearch className="size-6" />} /> : null}
        {profile.role === "manager" && profile.roles.length === 0 ? (
          <p className="rounded-lg border border-line border-s-4 border-s-action bg-card px-3 py-2 text-sm" role="status">
            עוד לא נקבע לך תפקיד ניהול, ולכן מסכי הניהול לא מוצגים. הבעלים קובע תפקידים בניהול → עובדים ומנהלים.
          </p>
        ) : null}
        {profile.role === "manager" ? <RoleHome owner={profile.roles.includes("owner")} /> : null}
        <MyReminders />
        {profile.role === "manager" && hasModule(profile, "notify") ? (
          <Suspense fallback={null}>
            <MyNotifyCard />
          </Suspense>
        ) : null}
        {/* הורדות (הבעלים 2.12.2026: "בכניסה לאתר, במקום שניתן לראות", "כל ההורדות במקום אחד"): בעלים ואדמיניסטרציה */}
        {canOpen(profile, "/downloads") ? <DownloadsTile /> : null}
        {/* הקיצורים הישנים (בדפדפן בלבד) — רק למי שלא בוחר קיצורים במסד, שלא יהיו שתי רשימות קיצורים במסך */}
        {choosesShortcuts(profile) ? null : (
        <section className="mt-auto">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-muted">{t("home.shortcuts")}</h2>
            <button type="button" className="rounded-md border border-line bg-card px-2 py-1 text-xs font-semibold" onClick={() => setManage(true)}>
              {t("home.manageShortcuts")}
            </button>
          </div>
          {chosen.length === 0 ? (
            <p className="rounded-lg border border-line bg-card px-3 py-3 text-sm text-muted">{t("home.noShortcuts")}</p>
          ) : (
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
              {chosen.map((place) => (
                <li key={place.id}>
                  <Link
                    to={place.to as never}
                    params={place.params as never}
                    search={place.search as never}
                    className="flex min-h-16 flex-col justify-center rounded-xl border border-s-4 border-line bg-card px-3 py-2 transition hover:shadow-[0_2px_8px_rgba(16,24,40,0.06)]"
                    style={{ borderInlineStartColor: colors[place.id] || place.color }}
                  >
                    <span className="font-semibold text-title">{labelOf(place)}</span>
                    <span className="text-xs text-muted">{hintOf(place)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        )}
      </div>
      {manage ? (
        <div className="fixed inset-0 z-40 overflow-auto bg-ink/40 p-4">
          <section className="mx-auto mt-8 w-full max-w-lg rounded-xl border border-line bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold">{t("home.manageShortcuts")}</h2>
                <p className="mt-1 text-sm text-muted">{t("home.shortcutsNote")}</p>
              </div>
              <button type="button" className="text-sm font-semibold text-action-ink" onClick={() => setManage(false)}>
                {t("common.close")}
              </button>
            </div>
            {groups.map((group) => {
              const rows = places.filter((place) => place.group === group);
              if (rows.length === 0) return null;
              return (
                <div key={group} className="mt-4">
                  <h3 className="text-sm font-semibold text-muted">{t(GROUP_TEXT[group])}</h3>
                  <ul className="mt-1 grid gap-1">
                    {rows.map((place) => {
                      const on = ids.includes(place.id);
                      const current = colors[place.id] || place.color;
                      return (
                        <li key={place.id} className="rounded-lg px-2 py-2 hover:bg-paper">
                          <div className="flex items-center gap-3">
                            <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-start" onClick={() => toggle(place.id)}>
                              <span className="size-4 shrink-0 rounded-full" style={{ background: current }} />
                              <span className="min-w-0 flex-1">
                                <span className="block font-semibold">{labelOf(place)}</span>
                                <span className="block text-xs text-muted">{hintOf(place)}</span>
                              </span>
                              <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${on ? "bg-header text-card" : "border border-line text-muted"}`}>
                                {on ? t("home.shown") : t("home.hidden")}
                              </span>
                            </button>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5 pe-7">
                            {COLORS.map((color) => (
                              <button
                                key={color}
                                type="button"
                                aria-label={t("home.colorOf", { name: labelOf(place) })}
                                className={`size-5 rounded-full ${current === color ? "ring-2 ring-ink ring-offset-2" : ""}`}
                                style={{ background: color }}
                                onClick={() => paint(place.id, color)}
                              />
                            ))}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </section>
        </div>
      ) : null}
    </Shell>
  );
}
