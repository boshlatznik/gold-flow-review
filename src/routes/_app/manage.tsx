import { createFileRoute, Link } from "@tanstack/react-router";
import { startPolling } from "@/lib/poll";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { ArrowRight, ChevronDown, ChevronLeft, ExternalLink, Monitor, Search } from "lucide-react";
import { BarButton, Note, Shell, TextInput, useProfile } from "@/components/mes-ui";
import { claimRemotePrinter, listPartnerConnectors, listPartners, revokePartnerConnector, type PartnerConnector, type PartnerRow } from "@/lib/mes/api";
import { PrintersStep } from "@/components/setup/printers-step";
import { createPrintAgent, deletePrintAgent, listPrintAgents, setPrintAgentBackup, type PrintAgentCard } from "@/lib/mes/print-agent";
import { AgentVersionsPanel } from "@/components/agent-versions";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { hasRole } from "@/lib/mes/rules/roles";
import { canOpen, canTab } from "@/lib/mes/rules/roles";
import { defaultManageTab, entryText, manageRedirect, hashPanelsFor, type HashPanel, filterManage, groupKey, descKey, labelKey, MANAGE_TAB_IDS, manageGroupsFor, manageOpensOnPhone, manageLinkOf, manageTabOfLink, setupProgress, INBOX_SECTIONS, inboxSectionsFor, inboxSectionShown, botKeysFor, type InboxSection, type ManageEntry, type ManageGroup, type ManageTab, type SetupProgress } from "@/lib/mes/rules/manage-nav";
import { PHONE_MAX_WIDTH } from "@/lib/mes/rules/phone";
import { usePilotChecklist } from "@/components/pilot-checklist";
import { useT, type MessageKey } from "@/lib/i18n";

// כל לשונית יורדת כשפותחים אותה, לא כל הניהול יחד (בעלים 2.11). הזמנות ופקעות יצאו מההגדרות (שלב 4: /orders, /lookup)
const PeopleManager = lazy(() => import("@/components/manage-people").then((m) => ({ default: m.PeopleManager })));
const StagesManager = lazy(() => import("@/components/manage-stages").then((m) => ({ default: m.StagesManager })));
const QuotePricing = lazy(() => import("@/components/quote-pricing").then((m) => ({ default: m.QuotePricing })));
const AgentLinksPanel = lazy(() => import("@/components/agent-links-panel").then((m) => ({ default: m.AgentLinksPanel })));
// אותו קובץ כמו ההתאמה: לא עוד קובץ להורדה (test:build, עד 140)
const ShipHashReconPanel = lazy(() => import("@/components/hash-reconcile-panel").then((m) => ({ default: m.ShipHashReconPanel })));
const HashReconcilePanel = lazy(() => import("@/components/hash-reconcile-panel").then((m) => ({ default: m.HashReconcilePanel })));
const HashNoteMergePanel = lazy(() => import("@/components/hash-note-merge-panel").then((m) => ({ default: m.HashNoteMergePanel })));
const LegacySyncPanel = lazy(() => import("@/modules/legacy/ui/legacy-sync-panel").then((m) => ({ default: m.LegacySyncPanel })));
const GmailInboxPanel = lazy(() => import("@/components/gmail-inbox-panel").then((m) => ({ default: m.GmailInboxPanel })));
const MailRulesPanel = lazy(() => import("@/components/mail-rules-panel").then((m) => ({ default: m.MailRulesPanel })));
const IntakeDigestPanel = lazy(() => import("@/components/intake-digest-panel").then((m) => ({ default: m.IntakeDigestPanel })));
const IntakeAccuracyPanel = lazy(() => import("@/components/intake-digest-panel").then((m) => ({ default: m.IntakeAccuracyPanel })));
const CustomerIndexPanel = lazy(() => import("@/components/customer-index-panel").then((m) => ({ default: m.CustomerIndexPanel })));
const HashAgentsPanel = lazy(() => import("@/components/hash-agents-panel").then((m) => ({ default: m.HashAgentsPanel })));
const HashConnectionPanel = lazy(() => import("@/components/hash-connection-panel").then((m) => ({ default: m.HashConnectionPanel })));
const PartnersPanel = lazy(() => import("@/components/partners-panel").then((m) => ({ default: m.PartnersPanel })));
// הגדרות הלמידה של הקליטה — ארבעת הכרטיסים שהיו בראש /approvals לבעלים, בקובץ אחד (שלב 7: תיבת הזמנות ← למידה ובוטים)
const InboxLearningCards = lazy(() => import("@/components/manage-inbox-learning").then((m) => ({ default: m.InboxLearningCards })));
const BotKeysPanel = lazy(() => import("@/components/manage-bots").then((m) => ({ default: m.BotKeysPanel })));
// מצב מפתחות הארוחות לרשימת הבוטים — דרך אותו חיבור למודול (meals/ui/admin)
const MealsBotState = lazy(() => import("@/modules/meals/ui/admin").then((m) => ({ default: m.MealsBotState })));
const AiPhotoPanel = lazy(() => import("@/components/ai-photo-panel").then((m) => ({ default: m.AiPhotoPanel })));
const AiComparePanel = lazy(() => import("@/components/ai-compare-panel").then((m) => ({ default: m.AiComparePanel })));
const BackupPanel = lazy(() => import("@/components/backup-panel").then((m) => ({ default: m.BackupPanel })));
const WaSignSettingsPanel = lazy(() => import("@/components/wa-sign-settings").then((m) => ({ default: m.WaSignSettingsPanel })));
const MealsAdminPanel = lazy(() => import("@/modules/meals/ui/admin").then((m) => ({ default: m.MealsAdminPanel })));
const AttendanceDevicesPanel = lazy(() => import("@/modules/attendance/ui/manager").then((m) => ({ default: m.AttendanceDevicesPanel })));
const LoginGatePanel = lazy(() => import("@/modules/attendance/ui/manager").then((m) => ({ default: m.LoginGatePanel })));
const NotifyPanel = lazy(() => import("@/modules/notify/ui/notify-panel").then((m) => ({ default: m.NotifyPanel })));
const PlantStampCard = lazy(() => import("@/components/plant-stamp-card").then((m) => ({ default: m.PlantStampCard })));
const WorkHoursCard = lazy(() => import("@/components/work-hours-card").then((m) => ({ default: m.WorkHoursCard })));
// אותם רכיבים של /setup/numbering ו־/setup/import (ושל אשף /start) — בתוך ההגדרות (שלב 6)
const NumberingStep = lazy(() => import("@/components/setup/numbering-step").then((m) => ({ default: m.NumberingStep })));
const ImportStep = lazy(() => import("@/components/setup/import-step").then((m) => ({ default: m.ImportStep })));
const SubscriptionPanel = lazy(() => import("@/components/subscription-panel").then((m) => ({ default: m.SubscriptionPanel })));
const ModulesPanel = lazy(() => import("@/components/modules-panel").then((m) => ({ default: m.ModulesPanel })));
const ServersPanel = lazy(() => import("@/components/servers-panel").then((m) => ({ default: m.ServersPanel })));
const PlantProfileSettings = lazy(() => import("@/components/plant-profile-settings").then((m) => ({ default: m.PlantProfileSettings })));
const PrintQueuePanel = lazy(() => import("@/components/print-queue-panel").then((m) => ({ default: m.PrintQueuePanel })));
const PurgeOrdersPanel = lazy(() => import("@/components/purge-orders-panel").then((m) => ({ default: m.PurgeOrdersPanel })));
const TabletAppPanel = lazy(() => import("@/components/tablet-app-panel").then((m) => ({ default: m.TabletAppPanel })));
const tabLoading = <p className="min-h-dvh text-sm text-muted">טוען…</p>;

const TABS = MANAGE_TAB_IDS;
type Tab = ManageTab;

// הלשונית בכתובת (?tab=people): קישור מבחוץ פותח אותה ("אנשים" במסך הבית, "ניהול תמחור", "אין מדפסת"),
// והחזרה למסך הניהול חוזרת ללשונית שהייתה פתוחה
// ?sec= — חלק של "תיבת הזמנות" (שלב 7: ‎?tab=inbox&sec=senders‎ …); בלי tab=inbox הוא לא נשמר
export const Route = createFileRoute("/_app/manage")({
  validateSearch: (s: Record<string, unknown>): { tab?: Tab; sec?: InboxSection } =>
    TABS.includes(s.tab as Tab) ? { tab: s.tab as Tab, ...(s.tab === "inbox" && INBOX_SECTIONS.includes(s.sec as InboxSection) ? { sec: s.sec as InboxSection } : {}) } : {},
  component: ManagePage,
});

/** רוחב המסך עכשיו (לא רק בטעינה): המסגרת במחשב מ־1100, הטלפון עד 767 (rules/phone) */
function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const change = () => setOn(m.matches);
    change();
    m.addEventListener("change", change);
    return () => m.removeEventListener("change", change);
  }, [query]);
  return on;
}

/**
 * הגדרות (הבעלים 14.12.2026, חלופה A שלב 1 — rules/manage-nav.ts): במחשב (מ־1100) עמודה אחת עם 7 קבוצות, תיאור לכל פריט, חיפוש ופס
 * הקמה, והלשונית לידה; בלי ?tab= נפתח הפריט הראשון של התפקיד (לא טבלת ההזמנות). מתחת ל־1100 (טלפון, טאבלט): בלי ?tab= — הרשימה
 * המקובצת; בחירה פותחת את ההגדרה עם "כל ההגדרות" לחזרה, במקום 21 כפתורים שנשברים לשורות. ההרשאות — canTab, כמו קודם.
 */
function ManagePage() {
  const profile = useProfile();
  const { t } = useT();
  const { tab: picked, sec } = Route.useSearch();
  // מה שעבר למסך אחר (rules/manage-nav.ts manageRedirect): סידור יום ושבוע ← /dispatch (בעלים 17.11), הזמנות ← /orders,
  // פקעות ← /lookup (חלופה A שלב 4), משאית ← ‎/dispatch?view=settings‎ (שלב 5) — קישור ישן נפתח שם. בתוך ההגדרות עצמן
  // (המנוי שלי ← מודולים, שלב 6): אותו דף, רק הכתובת מתחלפת — בלי טעינה מחדש
  const moved = manageRedirect(picked, typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("day") : null);
  // בתוך ההגדרות גם חלק (סיווג שולחי מיילים ← ‎?tab=inbox&sec=senders‎, שלב 7); עוגן (#…) של הקישור הישן נשמר
  const movedLink = moved ? manageLinkOf(moved) : null;
  const movedTab = movedLink?.tab ?? null;
  const movedSec = movedLink?.sec;
  if (moved && !movedTab && typeof window !== "undefined") window.location.replace(moved);
  const navigate = Route.useNavigate();
  useEffect(() => {
    if (!movedTab) return;
    const hash = typeof window !== "undefined" ? window.location.hash.slice(1) : "";
    void navigate({ search: { tab: movedTab, ...(movedSec ? { sec: movedSec } : {}) }, ...(hash ? { hash } : {}), replace: true });
  }, [movedTab, movedSec, navigate]);
  const wide = useMedia("(min-width: 1100px)");
  const phone = useMedia(`(max-width: ${PHONE_MAX_WIDTH}px)`);
  // מעבר לשונית מחליף את הכתובת — לא צעד חדש בחזרה (משתמש 15.10: החזרה מוליכה למסך שממנו באת), גם ברשימה בטלפון
  const setTab = (id: Tab, part?: InboxSection) => void navigate({ search: { tab: id, ...(part ? { sec: part } : {}) }, replace: true });
  const toList = () => void navigate({ search: {}, replace: true });
  // הלשוניות לפי התפקיד (rules/roles.MANAGE_TABS); בלי ?tab= — הפריט הראשון שלו בסדר הקבוצות
  const allowedTabs = TABS.filter((id) => canTab(profile, id));
  const groups = useMemo(() => manageGroupsFor(profile), [profile]);
  const fallback = defaultManageTab(profile) ?? allowedTabs[0];
  const wanted = movedTab ?? picked;
  const shownTab: Tab | undefined = wanted && allowedTabs.includes(wanted) ? wanted : fallback;
  const listOnly = !wide && !wanted;
  if (profile.role !== "manager") {
    return (
      <Shell title={t("mng.title")} backTo="/">
        <p className="p-6 text-center">{t("mng.managersOnly")}</p>
      </Shell>
    );
  }
  const shownEntry = groups.flatMap((g) => g.items).find((entry) => entry.tab === shownTab);
  return (
    <Shell title={t("mng.title")} backTo="/floor" hint={t("mng.hint")}>
      {/* במחשב (מסגרת הניהול): עמודת ההגדרות ליד התוכן (manage-layout ב־styles.css); מתחת ל־1100 — הרשימה, או ההגדרה שנבחרה */}
      <div className={`manage-layout flex flex-1 flex-col gap-3 ${wide ? "p-3" : "p-3 sm:p-4"}`}>
        {wide || listOnly ? <ManageNav groups={groups} current={wide ? shownTab : undefined} onOpen={setTab} list={!wide} phone={phone} /> : null}
        {listOnly ? null : (
          <div className="manage-content flex min-w-0 flex-col gap-3">
            {!wide ? (
              <div className="flex min-w-0 items-center gap-2">
                <button type="button" onClick={toList} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-card px-3 text-sm font-semibold">
                  <ArrowRight className="size-4 ltr:-scale-x-100" aria-hidden />
                  {t("mng.back")}
                </button>
                {shownEntry ? <h2 className="min-w-0 truncate font-bold text-title">{t(labelKey(shownEntry.id))}</h2> : null}
              </div>
            ) : null}
            <Suspense fallback={tabLoading}>
              {shownTab === "purge" ? <PurgeOrdersPanel /> : null}
              {shownTab === "people" ? <PeopleManager /> : null}
              {shownTab === "stages" ? <StagesManager /> : null}
              {shownTab === "printers" ? <PrintersTab /> : null}
              {shownTab === "prints" ? <PrintQueuePanel /> : null}
              {shownTab === "price" ? (
                // מחירון אחד, בלשוניות; קישורי הסוכנים (בעלים בלבד) — לשונית "סוכנים" באותו דף (בעלים, 24.10)
                <QuotePricing
                  agents={
                    hasRole(profile, "owner") ? (
                      <Suspense fallback={tabLoading}>
                        <AgentLinksPanel />
                      </Suspense>
                    ) : undefined
                  }
                />
              ) : null}
              {shownTab === "legacy" ? (
                <div className="grid gap-3">
                  {/* כלי ההתאמה לחשבשבת עברו להגדרות ← חשבשבת (שלב 2): לא תלויים יותר במודול הזה */}
                  <MovedNote to="hash" text={t("mng.hash.movedFromLegacy")} onOpen={setTab} />
                  <LegacySyncPanel />
                </div>
              ) : null}
              {shownTab === "hash" ? <HashTab /> : null}
              {shownTab === "inbox" ? <InboxTab sec={movedSec ?? sec} onSec={(part) => setTab("inbox", part)} onOpen={setTab} /> : null}
              {shownTab === "ai" ? (
                <div className="grid gap-4">
                  <AiPhotoPanel />
                  <AiComparePanel />
                </div>
              ) : null}
              {shownTab === "bots" ? <BotKeysPanel onOpen={setTab} slots={mealsSlots(profile)} /> : null}
              {shownTab === "backup" ? <BackupPanel /> : null}
              {shownTab === "tablets" ? <TabletAppPanel /> : null}
              {/* היו בתוך "משאית" (שלב 5; המשאיות עצמן — ‎/dispatch?view=settings‎) */}
              {shownTab === "wasign" ? <WaSignSettingsPanel /> : null}
              {shownTab === "meals" ? <MealsAdminPanel /> : null}
              {shownTab === "notify" ? <NotifyPanel /> : null}
              {shownTab === "attendance" ? <AttendanceDevicesPanel /> : null}
              {shownTab === "attendance" ? <LoginGatePanel /> : null}
              {shownTab === "modules" ? (
                // מודולים ומנוי — דף אחד (שלב 6; ‎?tab=subscription‎ נפתח כאן). שניהם לבעלים בלבד
                <div className="grid gap-4">
                  <SubscriptionPanel />
                  <ModulesPanel />
                </div>
              ) : null}
              {shownTab === "workhours" ? <WorkHoursTab /> : null}
              {shownTab === "numbering" ? <NumberingStep /> : null}
              {shownTab === "import" ? <ImportStep /> : null}
              {shownTab === "servers" ? <ServersPanel /> : null}
              {shownTab === "identity" ? (
                // פרטי המפעל במסמכים + חותמת המפעל ל־C.O.C (שלב 6; הייתה ב"עובדים ומנהלים", לבעלים בלבד — כמו קודם)
                <div className="grid gap-3">
                  <PlantProfileSettings />
                  {hasRole(profile, "owner") ? <PlantStampCard /> : null}
                </div>
              ) : null}
            </Suspense>
          </div>
        )}
      </div>
    </Shell>
  );
}

/**
 * הגדרות ← תיבת הזמנות (שלב 7): הבית היחיד של הגדרות הקליטה, בחלקים (?sec=). מי רואה איזה חלק — inboxSectionsFor (rules/manage-nav.ts),
 * אותם אנשים כמו קודם: החיבור והסינון והסיכום (הלשונית inbox), סיווג השולחים (היה ‎?tab=partners‎), והלמידה והבוטים (ארבעת כרטיסי
 * הבעלים שהיו בראש /approvals). מה שלבעלים בלבד בתוך הרכיבים (חיבור Gmail, עריכת כללים) — נשאר בתוכם.
 */
function InboxTab({ sec, onSec, onOpen }: { sec?: InboxSection; onSec: (sec: InboxSection) => void; onOpen: (id: Tab) => void }) {
  const profile = useProfile();
  const { t } = useT();
  const parts = inboxSectionsFor(profile);
  const shown = inboxSectionShown(profile, sec);
  return (
    <div className="grid gap-3">
      {parts.length > 1 ? (
        <nav aria-label={t("mng.inbox.nav")} className="flex flex-wrap gap-1 rounded-xl border border-line bg-card p-1" data-testid="inbox-sections">
          {parts.map((part) => (
            <button
              key={part}
              type="button"
              aria-pressed={shown === part}
              data-sec={part}
              onClick={() => onSec(part)}
              className={`min-h-10 rounded-lg px-3 text-sm font-semibold sm:px-4 ${shown === part ? "bg-header text-card" : "hover:bg-paper"}`}
            >
              {t(`mng.inbox.sec.${part}` as MessageKey)}
            </button>
          ))}
        </nav>
      ) : null}
      {shown === "mail" ? (
        <>
          <GmailInboxPanel />
          <MailRulesPanel />
        </>
      ) : null}
      {shown === "senders" ? (
        <>
          <MovedNote to="hash" text={t("mng.hash.movedFromPartners")} onOpen={onOpen} />
          <PartnersPanel />
        </>
      ) : null}
      {shown === "report" ? (
        <>
          <IntakeDigestPanel />
          <IntakeAccuracyPanel />
        </>
      ) : null}
      {shown === "learning" ? (
        <>
          <p className="rounded-lg border border-line bg-paper px-3 py-2 text-sm text-muted" role="note">
            {t("mng.inbox.learningHint")}
          </p>
          <InboxLearningCards />
          {/* השוואת המודלים לקריאת הזמנות — כלי מדידה (גם לקבצים שגוררים למסך ההזמנה), נשאר בכלי AI */}
          <MovedNote to="ai" text={t("mng.inbox.aiTools")} onOpen={onOpen} />
        </>
      ) : null}
    </div>
  );
}

/** בוטים ומפתחות: המצב של שני מפתחות הארוחות מגיע מהמודול (רק למי שרואה את השורות שלהם, כלומר את הגדרות הארוחות) */
function mealsSlots(profile: Parameters<typeof botKeysFor>[0]) {
  const ids = botKeysFor(profile).map((bot) => bot.id);
  const slot = (which: "bot" | "worker") => (
    <Suspense fallback={null}>
      <MealsBotState which={which} />
    </Suspense>
  );
  return { ...(ids.includes("meals") ? { meals: slot("bot") } : {}), ...(ids.includes("mealsWorker") ? { mealsWorker: slot("worker") } : {}) };
}

/**
 * הגדרות ← חשבשבת (הבעלים 14.12.2026, חלופה A שלב 2): החיבור, אלפון הלקוחות, הסוכנים ושלושת כלי ההתאמה — במקום אחד, בליבה.
 * מה מוצג ולמי: hashPanelsFor (rules/manage-nav.ts) — אותם תפקידים כמו לפני המעבר. "לדוחות ←" פותח את /hash.
 */
function HashTab() {
  const profile = useProfile();
  const { t } = useT();
  const panels = hashPanelsFor(profile);
  const has = (id: HashPanel) => panels.includes(id);
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-card px-4 py-3">
        <p className="min-w-0 text-sm text-muted">{t("mng.hash.intro")}</p>
        {canOpen(profile, "/hash") ? (
          <Link to="/hash" className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg border border-line px-3 text-sm font-semibold text-action-ink hover:bg-sand-soft">
            {t("mng.hash.reports")}
          </Link>
        ) : null}
      </div>
      {has("connection") ? <HashConnectionPanel /> : null}
      {has("customerIndex") ? <CustomerIndexPanel /> : null}
      {has("hashAgents") ? <HashAgentsPanel /> : null}
      {has("shipRecon") ? <ShipHashReconPanel /> : null}
      {has("reconcile") ? <HashReconcilePanel /> : null}
      {has("noteMerge") ? <HashNoteMergePanel /> : null}
    </div>
  );
}

/** שעות העבודה של המפעל (שלב 6: היו בתוך "שלבים ומכונות") — אותו כרטיס של האשף, והודעת השמירה מתחתיו */
function WorkHoursTab() {
  const [info, setInfo] = useState("");
  return (
    <div className="grid max-w-3xl gap-3">
      <WorkHoursCard onSaved={setInfo} />
      <Note text={info} />
    </div>
  );
}

/** שורה קטנה בראש לשונית שחלק ממנה עבר: "… עברו ל־X" ולחיצה פותחת את X (רק למי שרואה אותה) */
function MovedNote({ to, text, onOpen }: { to: Tab; text: string; onOpen: (id: Tab) => void }) {
  const profile = useProfile();
  const { t } = useT();
  if (!canTab(profile, to)) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line bg-paper px-3 py-2 text-sm text-muted" role="note">
      {text}
      <button type="button" className="min-h-9 font-semibold text-action-ink underline-offset-2 hover:underline" onClick={() => onOpen(to)}>
        {t("mng.hash.open")}
      </button>
    </p>
  );
}

/**
 * עמודת ההגדרות (במחשב) / הרשימה המקובצת (מתחת ל־1100): חיפוש, פס ההקמה של הבעלים, והקבוצות. "מערכת ותחזוקה" מקופלת עד שפותחים
 * אותה, מחפשים, או שהלשונית הפתוחה בתוכה. חשבשבת — קישור למסך הדוחות, לא לשונית.
 */
function ManageNav({ groups, current, onOpen, list, phone }: { groups: ManageGroup[]; current?: Tab; onOpen: (id: Tab) => void; list: boolean; phone: boolean }) {
  const { t } = useT();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const text = (entry: ManageEntry) => entryText(entry, t);
  const shown = filterManage(groups, query, text);
  const searching = query.trim() !== "";
  const progress = setupProgress(usePilotChecklist()?.items);
  const first = shown.flatMap((g) => g.items)[0];
  return (
    <nav aria-label={t("mng.nav")} className={list ? "mx-auto grid w-full max-w-2xl gap-4" : "manage-nav grid gap-3"}>
      <label className={`flex items-center gap-2 rounded-lg border border-line bg-card px-3 focus-within:border-ink/40 ${list ? "min-h-12" : "min-h-10"}`}>
        <Search className="size-4 shrink-0 text-muted" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Enter — הפריט הראשון שנמצא
            if (e.key !== "Enter" || !searching || !first?.tab) return;
            e.preventDefault();
            onOpen(first.tab);
          }}
          placeholder={t("mng.search")}
          aria-label={t("mng.search")}
          className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none"
        />
      </label>
      {progress ? <SetupBar progress={progress} onOpen={onOpen} /> : null}
      {shown.map((group) => {
        const open = !group.collapsed || searching || expanded || group.items.some((entry) => entry.tab && entry.tab === current);
        const headingId = `mng-g-${group.id}`;
        return (
          <section key={group.id} aria-labelledby={headingId} className={list ? "grid gap-1.5" : "grid gap-0.5"}>
            {group.collapsed ? (
              <button
                type="button"
                id={headingId}
                aria-expanded={open}
                onClick={() => setExpanded((v) => !v)}
                className={`flex items-center justify-between gap-2 rounded-md text-start font-bold text-muted ${list ? "min-h-11 px-1 text-sm" : "min-h-8 px-2.5 text-xs"}`}
              >
                {t(groupKey(group.id))}
                <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
              </button>
            ) : (
              <h2 id={headingId} className={`font-bold text-muted ${list ? "px-1 text-sm" : "px-2.5 pt-1 text-xs"}`}>
                {t(groupKey(group.id))}
              </h2>
            )}
            {open ? (
              <ul className={list ? "divide-y divide-line overflow-hidden rounded-xl border border-line bg-card" : "grid gap-0.5"}>
                {group.items.map((entry) => (
                  <li key={entry.id}>
                    <NavEntry entry={entry} current={current} onOpen={onOpen} list={list} phone={phone} />
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}
      {searching && !shown.length ? (
        <p className="px-2.5 text-sm text-muted" role="status">
          {t("mng.searchNone")}
        </p>
      ) : null}
    </nav>
  );
}

/** פריט: התווית (השם הנגיש — הבדיקות לוחצות לפיו) ושורת תיאור מתחתיה */
function NavEntry({ entry, current, onOpen, list, phone }: { entry: ManageEntry; current?: Tab; onOpen: (id: Tab) => void; list: boolean; phone: boolean }) {
  const { t } = useT();
  const label = t(labelKey(entry.id));
  const descId = `mng-d-${entry.id}`;
  const active = Boolean(entry.tab) && entry.tab === current;
  // בטלפון: מה שעוד לא מותאם לטלפון מסומן בסמל מחשב קטן ("מותאם למחשב" נפתח כשבוחרים אותו, עם "להציג בכל זאת")
  const desktopOnly = phone && entry.tab && !manageOpensOnPhone(entry.tab);
  const cls = list
    ? "flex min-h-14 w-full items-center gap-3 px-3 py-2 text-start hover:bg-sand-soft"
    : `flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-start hover:bg-[#f4f1ea] ${active ? "bg-[#f4f1ea]" : ""}`;
  const body = (
    <>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className={`text-sm ${active ? "font-bold text-title" : "font-semibold text-ink"}`}>{label}</span>
        <span id={descId} className="text-xs leading-snug text-muted">
          {t(descKey(entry.id))}
        </span>
      </span>
      {desktopOnly ? <Monitor className="size-4 shrink-0 text-muted/70" aria-label={t("mng.desktop")} role="img" /> : null}
      {entry.to ? <ExternalLink className="mt-0.5 size-4 shrink-0 text-muted" aria-label={t("mng.external")} /> : list ? <ChevronLeft className="size-5 shrink-0 text-muted ltr:-scale-x-100" aria-hidden /> : null}
    </>
  );
  if (entry.to) {
    return (
      <Link to={entry.to as "/hash"} data-entry={entry.id} aria-label={label} aria-describedby={descId} className={cls}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" data-entry={entry.id} aria-label={label} aria-describedby={descId} aria-current={active ? "page" : undefined} onClick={() => entry.tab && onOpen(entry.tab)} className={cls}>
      {body}
    </button>
  );
}

/** "הקמת המפעל N / M" (בעלים של מפעל שנפתח ב־/start, עד שהרשימה הושלמה) — והצעד הבא */
function SetupBar({ progress, onOpen }: { progress: SetupProgress; onOpen: (id: Tab) => void }) {
  const { t } = useT();
  const { done, total, next } = progress;
  const title = t("mng.setup", { n: done, m: total });
  const inTab = next ? manageTabOfLink(next.to) : null;
  const nextName = next ? t(`pilot.${next.id}` as MessageKey) : "";
  const linkCls = "inline-flex min-h-9 items-center gap-1 text-xs font-semibold text-action-ink underline-offset-2 hover:underline";
  return (
    <div className="grid gap-1.5 rounded-lg border border-line bg-action-tint p-2.5" data-testid="manage-setup">
      {/* המספרים משמאל לימין ("2 / 10"), גם בתוך שורה בעברית */}
      <div className="flex items-baseline justify-between gap-2 text-sm font-bold text-title">
        <span>{t("mng.setupTitle")}</span>
        <bdi dir="ltr" className="tabular-nums">
          {done} / {total}
        </bdi>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <div className="h-full rounded-full bg-action" style={{ width: `${Math.round((done / total) * 100)}%` }} />
      </div>
      {next ? (
        inTab ? (
          <button type="button" className={`${linkCls} text-start`} onClick={() => onOpen(inTab)}>
            {t("mng.setupNext")}: {nextName}
          </button>
        ) : next.to ? (
          <a href={next.to} className={linkCls}>
            {t("mng.setupNext")}: {nextName}
          </a>
        ) : (
          <span className="text-xs font-semibold text-ink">
            {t("mng.setupNext")}: {nextName}
          </span>
        )
      ) : null}
    </div>
  );
}

/**
 * סוכני הדפסה: מחשבים במפעל שמדפיסים מהענן למדפסות ברשת המקומית.
 * "חיבור מחשב" יוצר מפתח (מוצג פעם אחת), ומריצים איתו את ההתקנה על המחשב במפעל.
 */
function PrintAgents({ onChange }: { onChange: () => void }) {
  const [agents, setAgents] = useState<PrintAgentCard[]>([]);
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const res = await listPrintAgents();
    if (res.ok) setAgents(res.data);
    else setNote(res.error);
  }

  // רק כשהמסך מוצג (לא בלשונית ברקע)
  useEffect(() => startPolling(() => void load(), 30_000), []);

  async function create() {
    setBusy(true);
    const res = await createPrintAgent({ data: name || "מחשב הדפסה" });
    setBusy(false);
    if (!res.ok) {
      setNote(res.error);
      return;
    }
    setToken(res.data.token);
    setName("");
    setNote("");
    await load();
  }

  async function revoke(agent: PrintAgentCard) {
    if (!window.confirm(`לבטל את המפתח של "${agent.name}"? הסוכן במחשב הזה יפסיק להדפיס מיד.`)) return;
    setBusy(true);
    const res = await deletePrintAgent({ data: agent.id });
    setBusy(false);
    setNote(res.ok ? "המפתח בוטל" : res.error);
    await load();
    onChange();
  }

  async function toggleBackup(agent: PrintAgentCard) {
    setBusy(true);
    const res = await setPrintAgentBackup({ data: { id: agent.id, backup: !agent.backup } });
    setBusy(false);
    setNote(res.ok ? (res.data ? `"${agent.name}" — גיבוי: מדפיס רק כשאין סוכן ראשי מחובר` : `"${agent.name}" — סוכן ראשי`) : res.error);
    await load();
  }

  const site = typeof window === "undefined" ? "" : window.location.origin;

  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4">
      <div>
        <h2 className="text-base font-semibold">סוכני הדפסה</h2>
        <p className="mt-1 text-sm text-muted">
          מחשב במפעל שמדפיס מהאתר למדפסות ברשת המקומית: מדבקות למדפסות Brother, ומסמכים למדפסות המשרד. הסוכן רק פונה החוצה לאתר, אין צורך לפתוח פורטים. מדפסת במשרד של ספק מחוברת למטה, בהדבקת הקוד.
        </p>
      </div>
      {agents.length > 0 ? (
        <ul className="grid gap-2">
          {agents.map((agent) => (
            <li key={agent.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 text-sm">
              <span className="flex items-center gap-2">
                <span className={`size-2.5 rounded-full ${agent.online ? "bg-action" : "bg-muted/40"}`} aria-hidden />
                <span className="font-semibold">{agent.name}</span>
                <span className="text-muted">
                  {agent.online ? "מחובר" : agent.lastSeen ? `לא מחובר · נראה לאחרונה ${fmtDateTime(agent.lastSeen)}` : "עוד לא התחבר"}
                  {agent.computer ? ` · ${agent.computer}` : ""}
                  {agent.printers ? ` · ${agent.printers} מדפסות` : ""}
                </span>
                {agent.backup ? <span className="rounded bg-wait px-1.5 py-0.5 text-xs font-semibold text-title">גיבוי</span> : null}
                {agent.version ? (
                  <span
                    className={`rounded px-1.5 py-0.5 text-xs font-semibold ${agent.outdated ? "bg-hold text-hold-ink" : "text-muted"}`}
                    title={agent.outdated ? "גרסה ישנה: לא מתעדכנת לבד ושואלת את האתר כל 2 שניות. במחשב הזה: install.cmd מלמטה, לחיצה כפולה — המפתח שמור שם, לא צריך להדביק" : undefined}
                  >
                    {agent.outdated ? `גרסה ${agent.version} — ישנה, להתקין מחדש (${agent.latest})` : `גרסה ${agent.version}`}
                  </span>
                ) : null}
              </span>
              <span className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="h-10 rounded-lg border border-line px-3"
                  disabled={busy}
                  title="סוכן גיבוי מדפיס רק כשאין סוכן ראשי מחובר (3 דקות בלי קשר), ועד אז שואל את האתר פעם בדקה"
                  onClick={() => void toggleBackup(agent)}
                >
                  {agent.backup ? "להפוך לראשי" : "להפוך לגיבוי"}
                </button>
                <button type="button" className="h-10 rounded-lg border border-line px-3" disabled={busy} onClick={() => void revoke(agent)}>
                  ביטול מפתח
                </button>
              </span>
              {agent.discovered.length > 0 ? (
                <details className="w-full text-xs">
                  <summary className="cursor-pointer text-muted">מה הסוכן רואה ברשת ({agent.discovered.length}) · לעזרה בהגדרת כתובות</summary>
                  <ul className="mt-1 grid gap-0.5">
                    {agent.discovered.map((item) => (
                      <li key={item.target} className="flex flex-wrap gap-x-2">
                        <code dir="ltr" className="rounded bg-paper px-1">{item.target}</code>
                        <span className="text-muted">{item.name}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {token ? (
        <div className="grid gap-2 rounded-lg border-2 border-action bg-paper p-3 text-sm" dir="rtl">
          <p className="font-semibold">המפתח החדש (מוצג פעם אחת בלבד):</p>
          <div className="flex flex-wrap items-center gap-2" dir="ltr">
            <code className="min-w-0 flex-1 select-all break-all rounded bg-card px-2 py-1.5 text-xs">{token}</code>
            <BarButton tone="ghost" onClick={() => void navigator.clipboard.writeText(token).then(() => setNote("המפתח הועתק"))}>
              העתקה
            </BarButton>
          </div>
          <ol className="list-decimal space-y-1 pr-5">
            <li>
              במחשב במפעל מורידים את{" "}
              <a className="font-semibold text-action-ink underline" href="/print-agent/install.ps1" download>
                install.ps1
              </a>{" "}
              ואת{" "}
              <a className="font-semibold text-action-ink underline" href="/print-agent/install.cmd" download>
                install.cmd
              </a>{" "}
              לאותה תיקייה.
            </li>
            <li>לחיצה כפולה על install.cmd. כתובת האתר: {site}. כשמבקשים, מדביקים את המפתח.</li>
            <li>תוך דקה הסוכן מופיע כאן כ"מחובר". המדפסות המוגדרות למטה שהוא רואה ברשת מודפסות דרכו.</li>
          </ol>
          <button type="button" className="justify-self-start text-sm text-muted underline" onClick={() => setToken("")}>
            סגירה
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="שם המחשב (למשל: משרד ייצור)" />
          <BarButton disabled={busy} onClick={() => void create()}>
            חיבור מחשב
          </BarButton>
        </div>
      )}
      <Note text={note} />
    </section>
  );
}

const ROLE_NAME: Record<string, string> = { customer: "לקוח", supplier: "ספק", both: "לקוח וספק" };
/** בעלים 10.11 ("אין ספקים - רק לקוחות"): 11 ספקים היו מפוזרים לפי הא״ב בין 500 לקוחות. ספקים קודם, בקבוצות */
const PARTNER_GROUPS = [["supplier", "ספקים"], ["both", "לקוח וספק"], ["customer", "לקוחות"]] as const;

/** מדפסת אצל ספק: הורדה אחת, והדבקת הקוד שהתוכנית הציגה */
function RemotePrinters() {
  const [partners, setPartners] = useState<PartnerRow[]>([]);
  const [links, setLinks] = useState<PartnerConnector[]>([]);
  const [code, setCode] = useState("");
  const [partnerId, setPartnerId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const [p, c] = await Promise.all([listPartners(), listPartnerConnectors()]);
    if (p.ok) setPartners(p.data.filter((row) => row.active));
    if (c.ok) setLinks(c.data.connectors);
    if (!p.ok) setNote(p.error);
    else if (!c.ok) setNote(c.error);
  }
  useEffect(() => {
    void load();
  }, []);

  async function claim() {
    setBusy(true);
    const res = await claimRemotePrinter({ data: { code, partnerId } });
    setBusy(false);
    if (!res.ok) {
      setNote(res.error);
      return;
    }
    setLinks(res.data.connectors);
    setCode("");
    setNote("המדפסת חובּרה ומופיעה ברשימת המדפסות");
  }

  async function revoke(agentId: string, name: string) {
    if (!window.confirm(`לבטל את החיבור של ${name}?`)) return;
    const res = await revokePartnerConnector({ data: { agentId } });
    if (res.ok) setLinks(res.data.connectors);
    else setNote(res.error);
  }

  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4" aria-label="מדפסת מרוחקת">
      <div>
        <h2 className="text-base font-semibold">מדפסת אצל ספק או לקוח</h2>
        <p className="mt-1 text-sm text-muted">שולחים להם קובץ אחד. הם בוחרים מדפסת, מקבלים קוד, ושולחים אותו. מדביקים כאן ובוחרים את החברה.</p>
      </div>
      <p className="text-sm">
        <a className="font-semibold text-action-ink underline" href="/supplier-connector/GoldFlowConnector.exe" download>
          הורדת תוכנית החיבור
        </a>
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm font-semibold">
          קוד מהמחשב שלהם
          <input className="h-11 w-40 rounded-lg border border-line bg-card px-2 text-center text-lg tracking-widest" dir="ltr" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="ABCD-EFGH" />
        </label>
        <label className="grid min-w-48 flex-1 gap-1 text-sm font-semibold">
          ספק או לקוח
          <select className="h-11 rounded-lg border border-line bg-card px-2" value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
            <option value="">בחירה</option>
            {PARTNER_GROUPS.map(([role, label]) => {
              const list = partners.filter((p) => p.role === role);
              return list.length ? (
                <optgroup key={role} label={label}>
                  {list.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              ) : null;
            })}
          </select>
        </label>
        <BarButton disabled={busy || !code.trim() || !partnerId} onClick={() => void claim()}>
          חיבור
        </BarButton>
      </div>
      {note ? <Note text={note} /> : null}
      {links.length ? (
        <ul className="grid gap-2">
          {links.map((c) => (
            <li key={c.agentId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 text-sm">
              <span className="flex flex-wrap items-center gap-2">
                <span className={`size-2.5 rounded-full ${c.online ? "bg-action" : "bg-muted/40"}`} aria-hidden />
                <span className="font-semibold">{c.partnerName}</span>
                <span className="text-muted">{c.online ? "מחובר" : c.lastSeen ? `לא מחובר · ${fmtDateTime(c.lastSeen)}` : "עוד לא נראה"}{c.computer ? ` · ${c.computer}` : ""}</span>
                <span>
                  {c.printers.filter((p) => p.active).map((p) => `${p.name} · ${p.paper === "label" ? "מדבקות" : "A4"}`).join(" · ") || "אין מדפסת"}
                </span>
              </span>
              <button type="button" className="text-xs text-action-ink underline" onClick={() => void revoke(c.agentId, c.partnerName)}>
                ביטול
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * הגדרות ← מדפסות (הבעלים 14.12.2026, חלופה A שלב 3): מקום אחד לבחור מדפסת לכל תחנה ולהוסיף מדפסת — PrintersStep (אותו רכיב של אשף
 * /start; כולל מדפסות דרך הסוכן win:… / IP עם סוג הנייר, מדפסות שהוסרו ומדפסת תעודות המשלוח), ובראש הדף. מתחתיו: מדפסת אצל ספק
 * או לקוח, סוכני ההדפסה וגרסאות הסוכנים. היומן (מסמכים ומדבקות שנשלחו) — בפריט "תור ההדפסות". מדפסת למכונה — בשלבים ומכונות.
 */
function PrintersTab() {
  const { t } = useT();
  // סוכן שבוטל: הרשימה נטענת מחדש (המדפסות שהוא ראה)
  const [rev, setRev] = useState(0);
  return (
    <div className="grid gap-4">
      <section className="rounded-xl border border-line bg-card p-4">
        <PrintersStep key={rev} notePrinter />
      </section>
      <RemotePrinters />
      <PrintAgents onChange={() => setRev((n) => n + 1)} />
      <AgentVersionsPanel />
      <p className="text-sm text-muted">{t("mng.prints.moved")}</p>
    </div>
  );
}
