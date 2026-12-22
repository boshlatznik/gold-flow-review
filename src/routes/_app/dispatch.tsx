/**
 * סידור משלוחים (בעלים 17.11): סידור יום ותכנון שבוע במסך אחד, מ"היום". למנהל המחסן (אדמיניסטרציה / ייצור) ולבעלים.
 * DISPATCH-V2 (the owner 1.12, אושר ע״י ה־CTO): עשר הלשוניות בשלוש קבוצות — תכנון (יום, שבוע), בקרה (חוסרים, חריגים, מסירה ונייר, שריון),
 * דוחות (דוח יומי, בזמן ובמלואה, עדכונים, יומן). אותם מזהים ב־?view=, כך שקישורים ישנים עובדים. "יום" = הלוח החדש (נתיב לכל משאית,
 * גרירה); ?board=classic פותח את הלוח הקודם, כמו שהיה.
 * הגדרות המשאיות (הבעלים 14.12.2026, הגדרות חלופה A שלב 5): ?view=settings — הקוד מהמשרד, הרכבים, בקשות החיבור, כרטיס לכל משאית,
 * הגדרות החישוב, היקף ה־QA ומפתח בוט הלוגיסטיקה (היו בהגדרות ← "משאית"; ‎/manage?tab=trucks‎ מפנה לכאן). אותם תפקידים: /dispatch
 * = MANAGE_TABS.trucks (אדמיניסטרציה, ייצור, בעלים). טלפוני הסוכנים והחתימה בוואטסאפ — בהגדרות (אנשים, חיבורים).
 */
import { lazy, Suspense, useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Shell, useProfile } from "@/components/mes-ui";
import { LogixPanel } from "@/components/dispatch/logix-panel";
import { ProofPanel } from "@/components/dispatch/proof-panel";
import { hasModule, hasSwitch } from "@/modules/registry";
import { logixView } from "@/lib/mes/api";
import { hasRole } from "@/lib/mes/rules/roles";
import { useT, type MessageKey } from "@/lib/i18n";
import { DayPlanPanel } from "@/components/day-plan-panel";
import { WeekPlanPanel } from "@/components/week-plan-panel";
import { DispatchBoard } from "@/components/dispatch/v2/board";
import { ActionsPanel, ChangesPanel, MissingPanel, OtifPanel, SummaryPanel } from "@/components/dispatch/module-panels";
import { ReservePanel } from "@/components/dispatch/reserve-panel";
import { israelYmd } from "@/lib/mes/rules/dates";
import { DateInput } from "@/components/date-input";

type View = "day" | "week" | "missing" | "report" | "otif" | "changes" | "log" | "logix" | "proof" | "reserve" | "settings";
const VIEWS: View[] = ["day", "week", "missing", "report", "otif", "changes", "log", "logix", "proof", "reserve", "settings"];
// הגדרות המשאיות נטענות רק כשפותחים אותן (מפה, טפסים)
const TrucksPanel = lazy(() => import("@/components/trucks-panel").then((m) => ({ default: m.TrucksPanel })));
type Search = { view?: View; day?: string; board?: "classic" };

/** הקבוצות (DISPATCH-V2 §3.8): הלשונית הראשונה של קבוצה נפתחת כשבוחרים בה */
const GROUPS: { id: "plan" | "control" | "reports"; label: MessageKey; views: View[] }[] = [
  { id: "plan", label: "disp.grp.plan", views: ["day", "week"] },
  { id: "control", label: "disp.grp.control", views: ["missing", "logix", "proof", "reserve"] },
  { id: "reports", label: "disp.grp.reports", views: ["report", "otif", "changes", "log"] },
];
const VIEW_LABEL: Record<View, MessageKey> = {
  day: "disp.tab.day",
  week: "disp.tab.week",
  missing: "disp.tab.missing",
  report: "disp.tab.report",
  otif: "lx.tab.otif",
  changes: "disp.tab.changes",
  log: "disp.tab.log",
  logix: "lx.tab.logix",
  proof: "lx.tab.proof",
  reserve: "lx.tab.reserve",
  settings: "disp.settings",
};

export const Route = createFileRoute("/_app/dispatch")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(VIEWS.includes(s.view as View) ? { view: s.view as View } : {}),
    ...(typeof s.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.day) ? { day: s.day } : {}),
    ...(s.board === "classic" ? { board: "classic" as const } : {}),
  }),
  component: DispatchPage,
});

function DispatchPage() {
  const { t } = useT();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/dispatch" });
  // LOGIX שלב 2: לשונית "חריגים והצעות" רק כשהמודול logix_ops דולק (ניהול ← מודולים)
  const logix = hasModule(useProfile(), "logix_ops");
  // LOGIX שלב 1: לשונית "שריון" רק כשהמתג logix.report דולק במפעל (ניהול ← מודולים)
  const reserveOn = hasSwitch(useProfile(), "logix.report");
  const view = (search.view === "logix" && !logix) || (search.view === "reserve" && !reserveOn) ? "day" : (search.view ?? "day");
  const day = search.day ?? israelYmd();
  // "מסירה ונייר" (LOGIX שלב 3): לבעלים תמיד (שם המתגים); לשאר רק כשהמתג דולק
  const owner = hasRole(useProfile(), "owner");
  const [proof, setProof] = useState(owner);
  useEffect(() => {
    if (owner) return;
    void logixView().then((r) => setProof(r.ok && r.data.mode !== "off"));
  }, [owner]);
  const go = (next: Search) => void navigate({ search: { ...search, ...next }, replace: true });
  const shownViews = (views: View[]) => views.filter((v) => (v === "logix" ? logix : v === "proof" ? proof : v === "reserve" ? reserveOn : true));
  // הגדרות (?view=settings) — לא בקבוצה: אף קבוצה לא מסומנת ואין שורת לשוניות
  const group = GROUPS.find((g) => g.views.includes(view));
  const classic = search.board === "classic";
  return (
    <Shell title={t("disp.title")} backTo="/floor" hint={t("disp.hint")}>
      <div className="mx-auto flex w-full max-w-none flex-1 flex-col gap-4 p-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-2xl font-bold tracking-tight text-title">{t("disp.title")}</h2>
          <div role="tablist" aria-label={t("dv2.viewMode")} className="flex flex-wrap rounded-xl bg-soft p-1">
            {GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={group?.id === g.id}
                onClick={() => go({ view: shownViews(g.views)[0] ?? "day" })}
                className={`min-h-11 rounded-lg px-5 text-sm font-bold ${group?.id === g.id ? "bg-card text-title shadow-sm" : "text-muted hover:text-title"}`}
              >
                {t(g.label)}
              </button>
            ))}
          </div>
          {group ? (
            <div role="tablist" aria-label={t(group.label)} className="flex flex-wrap gap-1">
              {shownViews(group.views).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="tab"
                  aria-selected={view === v}
                  onClick={() => go({ view: v })}
                  className={`min-h-9 rounded-full px-4 text-sm font-semibold ${view === v ? "bg-action text-action-on" : "text-muted hover:bg-soft hover:text-title"}`}
                >
                  {t(VIEW_LABEL[v])}
                </button>
              ))}
            </div>
          ) : null}
          {/* הגדרות המשאיות (שלב 5): תצוגה של המסך הזה, לא קבוצה — הכפתור בקצה השורה */}
          <button
            type="button"
            aria-pressed={view === "settings"}
            onClick={() => go({ view: "settings" })}
            className={`ms-auto inline-flex min-h-9 items-center rounded-full px-4 text-sm font-semibold ${view === "settings" ? "bg-action text-action-on" : "text-muted underline hover:bg-soft hover:text-title"}`}
          >
            {t("disp.settings")}
          </button>
        </div>
        {view === "missing" || view === "report" || view === "changes" || view === "log" ? (
          <label className="inline-flex w-fit items-center gap-2 text-sm font-semibold">
            {t("disp.day")}
            <DateInput className="h-11 rounded-lg border border-line bg-card px-2" value={day} onChange={(e) => e.target.value && go({ day: e.target.value })} />
          </label>
        ) : null}
        {view === "day" && !classic ? <DispatchBoard day={day} onDay={(d) => go({ day: d })} onClassic={() => go({ board: "classic" })} /> : null}
        {view === "day" && classic ? (
          <>
            <button type="button" className="w-fit text-sm font-semibold text-muted underline" onClick={() => void navigate({ search: { ...search, board: undefined }, replace: true })}>{t("dv2.boardNew")}</button>
            <DayPlanPanel day={day} onDay={(d) => go({ day: d })} />
          </>
        ) : null}
        {view === "week" ? <WeekPlanPanel onOpenDay={(d) => go({ view: "day", day: d })} /> : null}
        {view === "missing" ? <MissingPanel day={day} /> : null}
        {view === "report" ? <SummaryPanel day={day} /> : null}
        {view === "otif" ? <OtifPanel /> : null}
        {view === "changes" ? <ChangesPanel day={day} /> : null}
        {view === "log" ? <ActionsPanel day={day} /> : null}
        {view === "logix" ? <LogixPanel /> : null}
        {view === "proof" && proof ? <ProofPanel /> : null}
        {view === "reserve" ? <ReservePanel /> : null}
        {view === "settings" ? (
          <Suspense fallback={<p className="text-sm text-muted">{t("disp.set.loading")}</p>}>
            <TrucksPanel />
          </Suspense>
        ) : null}
      </div>
    </Shell>
  );
}
