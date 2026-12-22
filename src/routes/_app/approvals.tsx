/**
 * ממתין לאישור: הצעות שהמערכת הכינה מהמייל. למנהל מורשה בלבד.
 * כל פריט: המייל, השולח, ההצעה, רמת ביטחון, הרשומה שאליה זה מקושר — ואשר / ערוך ואשר / דחה (עם סיבה).
 * שום דבר לא נכתב לייצור, לא נשלח ולא נפתח בלי הלחיצה כאן.
 */
import { confidenceBand } from "@/lib/mes/mail/confidence";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Check, Mail, Pencil, RefreshCw, Search, ShieldAlert, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useT } from "@/lib/i18n";
import { HashDraftMarks } from "@/components/order-hash-checks";
import { codesToCheck } from "@/lib/mes/rules/order-hash-checks";
import { IntakeAlert, type IntakeAlertData } from "@/components/intake-alert";
import { DueDateDialog } from "@/components/due-date-dialog";
import { OrderUpdateBox } from "@/components/mail-order-update";
import { HashCheckLine } from "@/components/mail-hash-check";
import { BarButton, Note, Shell, TextInput, useProfile } from "@/components/mes-ui";
import { canTab } from "@/lib/mes/rules/roles";
import { QueueDryRun } from "@/components/queue-dry-run";
import { applyConfirmText, canApplyRecheck } from "@/lib/mes/mail/dry-run";
import { plantTime } from "@/components/job-moves";
import {
  addIgnore,
  approveProposal,
  hashCheckProposal,
  listIgnore,
  listProposals,
  mailLog,
  rejectProposal,
  rejectProposals,
  releaseDuplicate,
  undoTriage,
  recheckQueue,
  type QueueRecheck,
  queueSettings,
  intakeAutoClose,
  rereadProposal,
  removeIgnore,
  type BulkRejectMode,
  type ProposalCard,
  mailFile,
} from "@/lib/mes/api";
import { CENTERS, centerName, heNum, unitPriceShown } from "@/lib/mes/catalog";
import type { PulledOrder } from "@/lib/mes/po-read";
import { fmtDate } from "@/lib/mes/rules/dates";
import { TRIAGE_BY } from "@/lib/mes/rules/triage-by";
import { gapText } from "@/lib/mes/rules/po-totals";
import { safeSession } from "@/lib/safe-storage";
import { DateInput } from "@/components/date-input";

type Tab = "pending" | "blocked" | "done" | "log" | "ignore";
const TABS: Tab[] = ["pending", "blocked", "done", "log", "ignore"];
/** הסוגים שאפשר לסנן לפיהם (כמו PROPOSAL_KINDS בשרת) */
const FILTER_KINDS = ["new_order", "update", "already_open", "instruction", "station_note", "reminder", "status", "customer_status"] as const;

/** הלשונית והסינון בכתובת: חזרה, רענון וקישור מגיעים לאותה תצוגה. ערך ריק / ברירת מחדל לא נכנס לכתובת */
type QueueSort = "new" | "old" | "conf_low" | "conf_high";
type QueueConf = "" | "low" | "mid" | "high";
type QueueTriage = "" | "review";
type QueueSearch = { tab: Tab; q: string; from: string; to: string; customer: string; kind: string; sort: QueueSort; conf: QueueConf; triage: QueueTriage };
const NO_FILTER: QueueSearch = { tab: "pending", q: "", from: "", to: "", customer: "", kind: "", sort: "new", conf: "", triage: "" };
const SORTS: QueueSort[] = ["new", "old", "conf_low", "conf_high"];
const CONFS: QueueConf[] = ["low", "mid", "high"];
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : "");
const day = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(text(v, 12)) ? text(v, 12) : "");
function compact(s: QueueSearch): Partial<QueueSearch> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) if (v !== NO_FILTER[k as keyof QueueSearch]) out[k] = v;
  return out as Partial<QueueSearch>;
}

export const Route = createFileRoute("/_app/approvals")({
  validateSearch: (s: Record<string, unknown>): Partial<QueueSearch> =>
    compact({
      tab: TABS.includes(s.tab as Tab) ? (s.tab as Tab) : "pending",
      q: text(s.q, 80),
      from: day(s.from),
      to: day(s.to),
      customer: text(s.customer, 80),
      kind: (FILTER_KINDS as readonly string[]).includes(text(s.kind, 30)) ? text(s.kind, 30) : "",
      sort: SORTS.includes(s.sort as QueueSort) ? (s.sort as QueueSort) : "new",
      conf: CONFS.includes(s.conf as QueueConf) ? (s.conf as QueueConf) : "",
      triage: s.triage === "review" ? "review" : "",
    }),
  component: ApprovalsPage,
});

/** דף בתור (כמו PROPOSAL_PAGE בשרת); אחרי פעולה טוענים שוב עד PAGE_MAX ממה שכבר הוצג */
const PAGE = 100;
const PAGE_MAX = 300;

const KIND: Record<string, string> = {
  instruction: "הוראה לייצור",
  station_note: "הערה לתחנה",
  reminder: "תזכורת לעובד",
  status: "שאלת סטטוס",
  customer_status: "כל העבודות של לקוח",
  new_order: "הזמנה חדשה",
};

function ApprovalsPage() {
  const navigate = useNavigate();
  const search: QueueSearch = { ...NO_FILTER, ...Route.useSearch() };
  const { tab, q, from, to, customer, kind, sort, conf: confFilter, triage: triageFilter } = search;
  const filtered = Boolean(q || from || to || customer || kind || confFilter || triageFilter);
  /** לשונית או סינון חדשים: בכתובת (replace — שינוי סינון באותו מסך אינו צעד אחורה) */
  const go = useCallback(
    (patch: Partial<QueueSearch>) => void navigate({ to: "/approvals", search: (prev: Partial<QueueSearch>) => compact({ ...NO_FILTER, ...prev, ...patch }) as never, replace: true } as never),
    [navigate],
  );
  const setTab = (next: Tab) => go({ tab: next });
  const [items, setItems] = useState<ProposalCard[] | null>(null);
  const [counts, setCounts] = useState({ pending: 0, blocked: 0 });
  const [total, setTotal] = useState(0);
  const [tabTotal, setTabTotal] = useState(0);
  /** מה שסומן לדחייה מרוכזת (רק ממה שמוצג) */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [health, setHealth] = useState<IntakeAlertData | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const { t } = useT();
  const profile = useProfile();
  // התור מול ההזמנות שכבר נפתחו (T1): "בדיקה מחדש", והמתג של הסגירה האוטומטית (רק הבעלים משנה; כבוי כברירת מחדל)
  const [queueSet, setQueueSet] = useState<{ autoClose: boolean; owner: boolean } | null>(null);
  const [rechecking, setRechecking] = useState(false);
  useEffect(() => {
    void queueSettings().then((r) => r.ok && setQueueSet(r.data));
  }, []);
  // כמה כבר נטענו (אחרי פעולה טוענים שוב אותו מספר, לא חוזרים ל־100) ומזהה הבקשה האחרונה (לשונית שהוחלפה לא דורסת)
  const shown = useRef(0);
  const ask = useRef(0);

  const load = useCallback(() => {
    if (tab === "log" || tab === "ignore") return;
    const id = ++ask.current;
    const limit = Math.min(PAGE_MAX, Math.max(PAGE, shown.current));
    if (!shown.current) setItems(null);
    void listProposals({ data: { tab, offset: 0, limit, q, from, to, customer, kind, sort, conf: confFilter, triage: triageFilter } }).then((res) => {
      if (id !== ask.current) return;
      if (!res.ok) {
        setError(res.error);
        setItems([]);
        return;
      }
      setError("");
      shown.current = res.data.items.length;
      setItems(res.data.items);
      setCounts(res.data.counts);
      setTotal(res.data.total);
      setTabTotal(res.data.tabTotal);
      setHealth(res.data.health);
      // מה שכבר לא מוצג או כבר טופל יורד מהבחירה
      const open = new Set(res.data.items.filter((x) => x.status === "pending" || x.status === "blocked").map((x) => x.id));
      setPicked((cur) => new Set([...cur].filter((id) => open.has(id))));
    });
  }, [tab, q, from, to, customer, kind, sort, confFilter, triageFilter]);
  useEffect(() => {
    shown.current = 0;
    setPicked(new Set());
    load();
  }, [load]);

  /** הדף הבא — מוסיף לסוף הרשימה, באותו סדר ובאותה לשונית */
  const loadMore = useCallback(() => {
    if (tab === "log" || tab === "ignore" || !items) return;
    const id = ask.current;
    setMore(true);
    void listProposals({ data: { tab, offset: items.length, limit: PAGE, q, from, to, customer, kind, sort, conf: confFilter, triage: triageFilter } }).then((res) => {
      setMore(false);
      if (id !== ask.current) return;
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setItems((cur) => {
        const have = new Set((cur ?? []).map((x) => x.id));
        const next = [...(cur ?? []), ...res.data.items.filter((x) => !have.has(x.id))];
        shown.current = next.length;
        return next;
      });
      setCounts(res.data.counts);
      setTotal(res.data.total);
      setTabTotal(res.data.tabTotal);
    });
  }, [tab, items, q, from, to, customer, kind, sort, confFilter, triageFilter]);

  const openIds = (items ?? []).filter((x) => x.status === "pending" || x.status === "blocked").map((x) => x.id);
  const allPicked = openIds.length > 0 && openIds.every((id) => picked.has(id));

  // "בדיקה מחדש" היא בדיקה בלי לסגור (מנהל הקליטה, 22.11): לא כותבת כלום, ומראה מה היה נסגר. "החל" הוא צעד שני ונפרד, שמופיע רק
  // אחרי שתוצאה על המסך, ורק הוא מריץ מעבר אמיתי (recheckQueue עם apply)
  const [dry, setDry] = useState<QueueRecheck | null>(null);
  const [applying, setApplying] = useState(false);
  async function recheck() {
    setRechecking(true);
    const res = await recheckQueue({ data: {} });
    setRechecking(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setDry(res.data);
  }
  async function applyRecheck(includeWeak: boolean) {
    if (!canApplyRecheck(dry, includeWeak) || !window.confirm(applyConfirmText(t, dry, includeWeak))) return;
    setApplying(true);
    const res = await recheckQueue({ data: { apply: true, includeWeak } });
    setApplying(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setDry(null);
    setInfo(t("approvals.recheck.done", { checked: heNum(res.data.checked), sure: heNum(res.data.sure), weak: heNum(res.data.weak), closed: heNum(res.data.closed) }));
    load();
  }
  async function toggleAutoClose(on: boolean) {
    if (on && !window.confirm(t("approvals.autoClose.confirm"))) return;
    const res = await intakeAutoClose({ data: { on } });
    if (!res.ok) return setError(res.error);
    setError("");
    setQueueSet((cur) => (cur ? { ...cur, autoClose: res.data } : cur));
    setInfo(t(res.data ? "approvals.autoClose.nowOn" : "approvals.autoClose.nowOff"));
  }

  // הגדרות הקליטה (תיבת המייל, כללי סינון, סיווג שולחים, ולבעלים — המודל, הזיכרון, המיון ומפתחות הבוטים) — כולן בהגדרות ← תיבת
  // הזמנות (שלב 7, 14.12.2026). כאן התור בלבד, וקישור אחד לשם למי שרואה את ההגדרה
  const settingsLink = canTab(profile, "inbox") ? { tab: "inbox" as const, ...(queueSet?.owner ? { sec: "learning" as const } : {}) } : null;
  return (
    <Shell title="ממתין לאישור" backTo="/floor" hint="הצעות שהמערכת הכינה מהמיילים בתיבות המחוברות. כלום לא נכתב לתחנה, לא נשלח ללקוח ולא נפתח כהזמנה בלי אישור כאן.">
      <div className="flex flex-1 flex-col gap-3 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <nav className="flex flex-wrap gap-1 rounded-xl border border-line bg-card p-1" aria-label="תצוגה">
            {(
              [
                ["pending", `ממתין${counts.pending ? ` (${counts.pending})` : ""}`],
                ["blocked", `חסום — כפילות${counts.blocked ? ` (${counts.blocked})` : ""}`],
                ["done", "טופל"],
                ["log", "יומן"],
                ["ignore", "לא רלוונטי"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={tab === id}
                onClick={() => setTab(id)}
                className={`min-h-10 rounded-lg px-4 text-sm font-semibold ${tab === id ? "bg-header text-card" : "hover:bg-paper"}`}
              >
                {label}
              </button>
            ))}
          </nav>
          {settingsLink ? (
            <Link to="/manage" search={settingsLink} className="ms-auto inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold text-action-ink underline-offset-2 hover:underline" data-testid="intake-settings-link">
              {t("approvals.settingsLink")}
            </Link>
          ) : null}
        </div>
        {tab === "pending" || tab === "blocked" ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-card px-3 py-2 text-sm" data-testid="queue-recheck">
            <BarButton tone="ghost" disabled={rechecking} onClick={() => void recheck()}>
              <RefreshCw className={`size-4 ${rechecking ? "animate-spin" : ""}`} />
              {t(rechecking ? "approvals.recheck.busy" : "approvals.recheck.button")}
            </BarButton>

            {queueSet ? (
              queueSet.owner ? (
                <label className="flex min-h-11 items-center gap-2" data-testid="auto-close-switch">
                  <input type="checkbox" className="size-5" checked={queueSet.autoClose} onChange={(e) => void toggleAutoClose(e.target.checked)} />
                  {t("approvals.autoClose.label")}
                </label>
              ) : (
                <span className="text-muted">{t(queueSet.autoClose ? "approvals.autoClose.isOn" : "approvals.autoClose.isOff")}</span>
              )
            ) : null}
          </div>
        ) : null}
        {dry && (tab === "pending" || tab === "blocked") ? <QueueDryRun result={dry} onClose={() => setDry(null)} onApply={(includeWeak) => void applyRecheck(includeWeak)} applying={applying} /> : null}
        <IntakeAlert health={health} />
        <Note text={info} />
        {error ? (
          <p className="rounded-lg border border-line border-s-4 border-s-[#b42318] bg-card px-3 py-2 text-sm" role="alert">
            {error}
          </p>
        ) : null}
        {tab === "log" ? <LogView /> : tab === "ignore" ? <IgnoreView /> : null}
        {tab !== "log" && tab !== "ignore" ? <QueueFilters key={[q, from, to, customer, kind, sort, confFilter, triageFilter].join("|")} search={search} filtered={filtered} onApply={go} /> : null}
        {tab !== "log" && tab !== "ignore" ? (
          !items ? (
            <div className="grid gap-3">
              {[0, 1].map((i) => (
                <div key={i} className="h-40 animate-pulse rounded-xl bg-wait" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line bg-card px-4 py-10 text-center text-sm text-muted">
              {filtered ? t("approvals.noneFiltered") : tab === "pending" ? "אין הצעות שממתינות לאישור." : tab === "blocked" ? "אין הזמנות שנחסמו בגלל כפילות." : "עוד לא טופלו הצעות."}
            </p>
          ) : (
            <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <p data-testid="approvals-showing">
                {filtered
                  ? t("approvals.showingFiltered", { shown: heNum(items.length), total: heNum(Math.max(total, items.length)), all: heNum(tabTotal) })
                  : t("approvals.showing", { shown: heNum(items.length), total: heNum(Math.max(total, items.length)) })}
              </p>
              {openIds.length ? (
                <label className="flex min-h-11 items-center gap-2 font-semibold text-ink">
                  <input type="checkbox" className="size-5" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(openIds))} data-testid="approvals-select-all" />
                  {t("approvals.selectAll", { n: heNum(openIds.length) })}
                </label>
              ) : null}
            </div>
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-3" data-testid="approvals-list">
              {items.map((item) => (
                <ProposalItem
                  key={item.id}
                  item={item}
                  picked={picked.has(item.id)}
                  onPick={(on) =>
                    setPicked((cur) => {
                      const next = new Set(cur);
                      if (on) next.add(item.id);
                      else next.delete(item.id);
                      return next;
                    })
                  }
                  onDone={(text, order, proposalId) => {
                    setInfo(text);
                    if (order) {
                      try {
                        safeSession.setItem("nativ-mail-order", JSON.stringify(order));
                        // ההצעה מסומנת "טופל" רק כשההזמנה נשמרת במסך הפתיחה
                        safeSession.setItem("nativ-mail-proposal", proposalId ?? "");
                      } catch {
                        // בלי sessionStorage: פותחים טופס ריק
                      }
                      void navigate({ to: "/order" });
                      return;
                    }
                    load();
                  }}
                  onError={setError}
                />
              ))}
            </ul>
            {items.length < total ? (
              <button
                type="button"
                onClick={loadMore}
                disabled={more}
                className="min-h-11 self-center rounded-lg border border-line bg-card px-5 text-sm font-semibold hover:bg-paper disabled:opacity-60"
              >
                {more ? t("approvals.loadingMore") : t("approvals.more", { n: heNum(Math.min(PAGE, total - items.length)) })}
              </button>
            ) : null}
            {picked.size ? (
              <BulkBar
                ids={[...picked]}
                onClear={() => setPicked(new Set())}
                onError={setError}
                onDone={(said) => {
                  setInfo(said);
                  setPicked(new Set());
                  load();
                }}
              />
            ) : null}
            </>
          )
        ) : null}
      </div>
    </Shell>
  );
}

/** הסינון של התור. נשלח רק ב"חיפוש" (או Enter) — לא בכל הקשה — והתוצאה בכתובת */
function QueueFilters({ search, filtered, onApply }: { search: QueueSearch; filtered: boolean; onApply: (patch: Partial<QueueSearch>) => void }) {
  const { t } = useT();
  const [draft, setDraft] = useState({ q: search.q, from: search.from, to: search.to, customer: search.customer, kind: search.kind, sort: search.sort, conf: search.conf, triage: search.triage });
  const set = (patch: Partial<typeof draft>) => setDraft((cur) => ({ ...cur, ...patch }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onApply({ ...draft, q: draft.q.trim(), customer: draft.customer.trim() });
  };
  const field = "h-11 w-full min-w-0 max-w-full rounded-lg border border-line bg-card px-2 text-sm text-ink outline-none focus:border-muted/60";
  return (
    <form onSubmit={submit} aria-label={t("approvals.filter.label")} data-testid="approvals-filters" className="grid grid-cols-2 items-end gap-2 rounded-xl border border-line bg-card p-3 text-xs text-muted md:grid-cols-4 xl:grid-cols-[2fr_1.4fr_1.2fr_1fr_1fr_1fr_auto]">
      <label className="col-span-2 grid min-w-0 gap-1 md:col-span-2 xl:col-span-1">
        {t("approvals.filter.q")}
        <input className={field} value={draft.q} onChange={(e) => set({ q: e.target.value })} maxLength={80} data-testid="approvals-q" />
      </label>
      <label className="grid min-w-0 gap-1">
        {t("approvals.filter.customer")}
        <input className={field} value={draft.customer} onChange={(e) => set({ customer: e.target.value })} maxLength={80} />
      </label>
      <label className="grid min-w-0 gap-1">
        {t("approvals.filter.kind")}
        <select className={field} value={draft.kind} onChange={(e) => set({ kind: e.target.value })}>
          <option value="">{t("approvals.filter.kindAll")}</option>
          {FILTER_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`approvals.kind.${k}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="grid min-w-0 gap-1">
        {t("approvals.filter.from")}
        <DateInput className={field} value={draft.from} onChange={(e) => set({ from: e.target.value })} />
      </label>
      <label className="grid min-w-0 gap-1">
        {t("approvals.filter.to")}
        <DateInput className={field} value={draft.to} onChange={(e) => set({ to: e.target.value })} />
      </label>
      <label className="grid min-w-0 gap-1">
        {t("approvals.filter.sort")}
        <select className={field} value={draft.sort} onChange={(e) => set({ sort: SORTS.includes(e.target.value as QueueSort) ? (e.target.value as QueueSort) : "new" })} data-testid="approvals-sort">
          <option value="new">{t("approvals.filter.sortNew")}</option>
          <option value="old">{t("approvals.filter.sortOld")}</option>
          <option value="conf_low">{t("approvals.filter.sortConfLow")}</option>
          <option value="conf_high">{t("approvals.filter.sortConfHigh")}</option>
        </select>
      </label>
      <label className="grid min-w-0 gap-1">
        {t("approvals.filter.conf")}
        <select className={field} value={draft.conf} onChange={(e) => set({ conf: CONFS.includes(e.target.value as QueueConf) ? (e.target.value as QueueConf) : "" })} data-testid="approvals-conf">
          <option value="">{t("approvals.filter.confAll")}</option>
          <option value="low">{t("approvals.filter.confLow")}</option>
          <option value="mid">{t("approvals.filter.confMid")}</option>
          <option value="high">{t("approvals.filter.confHigh")}</option>
        </select>
      </label>
      <div className="col-span-2 flex flex-wrap gap-2 md:col-span-1 xl:col-span-1">
        {/* "לבדיקה": מה שהמיון האוטומטי השאיר לאדם (mail/triage-act.server.ts) — לחיצה אחת, בלי "חיפוש" */}
        <BarButton
          tone={search.triage === "review" ? "action" : "ghost"}
          onClick={() => onApply({ ...draft, q: draft.q.trim(), customer: draft.customer.trim(), triage: search.triage === "review" ? "" : "review" })}
        >
          {t("approvals.filter.triageReview")}
        </BarButton>
        <BarButton type="submit">
          <Search className="size-4" />
          {t("approvals.filter.search")}
        </BarButton>
        {filtered || search.sort !== "new" ? (
          <BarButton tone="ghost" onClick={() => onApply({ q: "", from: "", to: "", customer: "", kind: "", sort: "new", conf: "", triage: "" })}>
            {t("approvals.filter.clear")}
          </BarButton>
        ) : null}
      </div>
    </form>
  );
}

/** דחייה של כל מה שנבחר, עם סיבה אחת. אין כאן אישור: אישור פותח הזמנה / שולח / כותב לתחנה — אחד אחד */
function BulkBar({ ids, onClear, onDone, onError }: { ids: string[]; onClear: () => void; onDone: (said: string) => void; onError: (said: string) => void }) {
  const { t } = useT();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(mode: BulkRejectMode) {
    setBusy(true);
    const res = await rejectProposals({ data: { ids, reason, mode } });
    setBusy(false);
    if (!res.ok) return onError(res.error);
    const { done, failed } = res.data;
    onDone(
      failed.length
        ? t("approvals.bulk.partly", { done: heNum(done), failed: heNum(failed.length), why: [...new Set(failed.map((f) => `${f.subject ? `${f.subject}: ` : ""}${f.error}`))].slice(0, 4).join(" · ") })
        : t("approvals.bulk.done", { n: heNum(done) }),
    );
  }
  const off = busy || reason.trim().length < 3;
  return (
    <section aria-label={t("approvals.bulk.label")} data-testid="approvals-bulk" className="sticky bottom-0 z-10 grid gap-2 rounded-xl border-2 border-header bg-card p-3 text-sm shadow-lg">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold" data-testid="approvals-bulk-count">
          {t("approvals.bulk.count", { n: heNum(ids.length) })}
        </span>
        <label className="grid min-w-0 flex-1 basis-56 gap-1 text-xs text-muted">
          {t("approvals.bulk.reason")}
          <TextInput value={reason} onChange={(e) => setReason(e.target.value)} maxLength={280} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={off} onClick={() => void run("reject")} className="inline-flex min-h-11 items-center gap-1 rounded-xl bg-[#b42318] px-4 text-sm font-semibold text-white disabled:opacity-50">
          <X className="size-4" />
          {t("approvals.bulk.reject")}
        </button>
        <BarButton tone="ghost" disabled={off} onClick={() => void run("not_relevant")}>
          {t("approvals.bulk.notRelevant")}
        </BarButton>
        <BarButton tone="ghost" disabled={off} onClick={() => void run("duplicate")}>
          {t("approvals.bulk.duplicate")}
        </BarButton>
        <BarButton tone="ghost" disabled={busy} onClick={onClear}>
          {t("approvals.bulk.clear")}
        </BarButton>
      </div>
      <p className="text-xs text-muted">{t("approvals.bulk.hint")}</p>
    </section>
  );
}

function ProposalItem({ item, picked, onPick, onDone, onError }: { item: ProposalCard; picked: boolean; onPick: (on: boolean) => void; onDone: (text: string, order?: unknown, proposalId?: string) => void; onError: (text: string) => void }) {
  const [mode, setMode] = useState<"" | "edit" | "reject" | "release" | "hash">("");
  const [text, setText] = useState(item.payload.text ?? "");
  const [woId, setWoId] = useState(item.match.woId ?? "");
  const [centerId, setCenterId] = useState(item.match.centerId ?? "");
  const [userId, setUserId] = useState(item.match.userId ?? "");
  const [body, setBody] = useState(item.payload.draft?.body ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  /** השאלה לחשבשבת בדרך (עד כדקה וחצי כשהסוכן בשרת מתעורר): רק הכפתור שלה נעול, שאר הכרטיס והמסך עובדים */
  const [checking, setChecking] = useState(false);
  const [dueOpen, setDueOpen] = useState(false);
  /** תשובת השרת לפעולה על הכרטיס — ליד הכפתורים, לא רק בראש הדף (שלא רואים כשגוללים) */
  const [fail, setFail] = useState("");
  const open = item.status === "pending" || item.status === "blocked";
  const job = item.options.jobs.find((j) => j.id === woId);
  const needsPlace = item.kind === "instruction" || item.kind === "station_note";
  const conf = Math.round(item.confidence * 100);
  const [whyOpen, setWhyOpen] = useState(false);
  const { t } = useT();
  /** סכום השורות שנקראו לא תואם לסכום שבמסמך (פער מעל 0.5%) */
  const totalsGap = item.kind === "new_order" && item.payload.order?.totalsCheck && !item.payload.order.totalsCheck.ok ? item.payload.order.totalsCheck : null;
  // המספר כבר קיים אצל אותו לקוח: "כבר נפתחה" או עדכון עם ההבדלים (mail/order-update.ts)
  const knownKind = item.kind === "already_open" ? ("mailUpdate.kindAlready" as const) : item.kind === "update" ? ("mailUpdate.kindUpdate" as const) : "";
  const known = knownKind ? item.payload.update : undefined;
  /** ההזמנה כבר קיימת במערכת (גם פקע שהסתיימה / מהמערכת הישנה), והלקוח לפי הכרטיסים — רק להזמנה מהמייל שעוד פתוחה */
  const existing = open ? item.existing : null;
  const cardCustomer = open ? item.customer : undefined;
  const failedRead = open ? item.readFailed : null;
  /** חשבשבת: השורה בכרטיס במפעל מחובר, ומה שחוסם פתיחה של הזמנה חדשה בלי אישור מפורש (mail/hash-check.ts) */
  const hashLine = open && item.hashConnected && (item.kind === "new_order" || Boolean(knownKind));
  const hashGate = open && item.kind === "new_order" ? item.hashGate : undefined;

  // חסרות שורות מול המסמך (rules/po-complete.ts): תג אדום, והאישור שואל קודם. השרת מסרב בלי האישור המפורש
  const linesGap = open && item.kind === "new_order" && item.payload.order?.linesCheck && !item.payload.order.linesCheck.ok ? item.payload.order.linesCheck : null;
  const [linesAsk, setLinesAsk] = useState(false);
  const [linesOk, setLinesOk] = useState(false);

  async function approve(withEdits: boolean, hashOk = false, missingOk = linesOk) {
    if (linesGap && !missingOk) {
      setFail("");
      setLinesAsk(true);
      return;
    }
    // הזמנה חדשה שלא נבדקה בחשבשבת, או שנמצאה שם: קודם שואלים. השרת מסרב בלי האישור המפורש
    if (hashGate && !hashOk) {
      setFail("");
      setMode("hash");
      return;
    }
    setBusy(true);
    setFail("");
    const res = await approveProposal({ data: { id: item.id, edits: withEdits ? { text, woId, centerId, userId, body } : {}, ...(hashOk ? { hashOk: true } : {}), ...(linesGap && missingOk ? { linesOk: true } : {}) } });
    setBusy(false);
    if (!res.ok) {
      // כפילות: ההצעה עברה ל"חסום — כפילות" — אומרים את זה במפורש
      setFail(/כפילות|כבר קיימת|כבר קלוטה/.test(res.error) ? `${res.error}. הכרטיס עבר ללשונית "חסום — כפילות": שם מחליטים — דחייה, או "הזמנה חדשה בכל זאת" עם סיבה` : res.error);
      onError(res.error);
      return;
    }
    onDone(res.data.result, item.kind === "new_order" ? res.data.order : undefined, res.data.proposalId);
  }
  async function reject() {
    setBusy(true);
    setFail("");
    const res = await rejectProposal({ data: { id: item.id, reason } });
    setBusy(false);
    if (!res.ok) {
      setFail(res.error);
      onError(res.error);
    } else onDone("ההצעה נדחתה ונרשמה ביומן");
  }
  /** "כבר נפתחה": דחייה בלחיצה אחת. הסיבה נבנית בשרת מההזמנה הקיימת, והמסנן לא לומד מזה "לא הזמנה" */
  async function rejectDuplicate() {
    setBusy(true);
    setFail("");
    const res = await rejectProposal({ data: { id: item.id, reason: "", duplicate: true } });
    setBusy(false);
    if (!res.ok) {
      setFail(res.error);
      onError(res.error);
    } else onDone(t(existing?.canReject ? "approvals.existing.rejected" : "approvals.hash.rejected"));
  }
  /** בדיקה בחשבשבת: הזמנה / תעודת משלוח / חשבונית עם מספר ההזמנה של הלקוח. התוצאה נשמרת על ההצעה, והכרטיס נטען מחדש */
  async function hashCheck() {
    setChecking(true);
    setFail("");
    const res = await hashCheckProposal({ data: item.id });
    setChecking(false);
    if (!res.ok) {
      setFail(res.error);
      onError(res.error);
      return;
    }
    setMode("");
    onDone(res.data.text);
  }
  async function reread() {
    setBusy(true);
    setFail("");
    const res = await rereadProposal({ data: item.id });
    setBusy(false);
    if (!res.ok) {
      setFail(res.error);
      onError(res.error);
    } else onDone(`נקרא מחדש מהקובץ ומגוף המייל: ${res.data.summary}. בדקו ואשרו שוב`);
  }
  async function release() {
    setBusy(true);
    const res = await releaseDuplicate({ data: { id: item.id, reason } });
    setBusy(false);
    if (!res.ok) onError(res.error);
    else onDone("סומן שזו לא כפילות. ההצעה חזרה לתור לאישור");
  }

  /** "החזר לתור": מה שהמיון האוטומטי עשה (דחייה, סגירה ככפילות, טיוטה) — mail/triage-act.server.ts undoTriage */
  const triageActed = (item.status === "rejected" && item.decidedBy === TRIAGE_BY) || (item.status === "approved" && item.decidedBy === TRIAGE_BY && Boolean(item.payload.autoDraft));
  async function undo() {
    setBusy(true);
    const res = await undoTriage({ data: { id: item.id } });
    setBusy(false);
    if (!res.ok) onError(res.error);
    else onDone(t("triage.undone"));
  }

  return (
    <li className={`min-w-0 rounded-xl border bg-card ${item.status === "blocked" ? "border-[#b42318]/40" : "border-line"}`}>
      {/* עמודות minmax(0,1fr) ו־min-w-0: שם קובץ, כתובת או קטע מייל בלי רווחים לא מרחיבים את הכרטיס ואת הדף (1400px: כרטיס 2,713px) */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {/* המייל */}
        <section className="grid min-w-0 content-start gap-1 rounded-lg bg-paper p-3 text-sm [overflow-wrap:anywhere]">
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
            {open ? (
              <input type="checkbox" className="size-5 shrink-0" checked={picked} onChange={(e) => onPick(e.target.checked)} aria-label={t("approvals.select", { subject: item.mail.subject || item.summary })} data-testid="approvals-pick" />
            ) : null}
            <Mail className="size-4" aria-hidden />
            {item.mail.fromName ? `${item.mail.fromName} · ` : ""}
            <bdi dir="ltr">{item.mail.from}</bdi> · {plantTime(item.mail.receivedAt)}
          </p>
          <p className="font-semibold">{item.mail.subject || "(בלי נושא)"}</p>
          <p className="whitespace-pre-line text-sm">{item.mail.excerpt}</p>
          {item.mail.files.length ? (
            <p className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-muted">קבצים שנשמרו:</span>
              {item.mail.files.map((f) => (
                <button key={f.id} type="button" className="font-semibold text-action-ink underline" onClick={() => void openMailFile(f.id)}>
                  {f.name}
                </button>
              ))}
            </p>
          ) : item.mail.attachments.length ? (
            <p className="text-xs text-muted">מצורף: {item.mail.attachments.map((a) => a.name).join(", ")}</p>
          ) : null}
          <p className="text-xs text-muted">
            בתיבה של {item.mail.owner || item.mail.mailbox} · <bdi dir="ltr">{item.mail.mailbox}</bdi>
          </p>
        </section>

        {/* ההצעה */}
        <section className="grid min-w-0 content-start gap-2 text-sm [overflow-wrap:anywhere]">
          <p className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-setup px-2 py-0.5 text-xs font-semibold">{knownKind ? t(knownKind) : (KIND[item.kind] ?? item.kind)}</span>
            {/* ציון הביטחון (mail/confidence.ts): לחיצה מראה למה — המרכיבים ומשקלם */}
            <button
              type="button"
              onClick={() => setWhyOpen((v) => !v)}
              aria-expanded={whyOpen}
              data-testid="confidence-chip"
              data-band={confidenceBand(item.confidence)}
              className={`rounded-md px-2 py-0.5 text-xs font-semibold ${confidenceBand(item.confidence) === "high" ? "bg-run text-run-ink" : confidenceBand(item.confidence) === "low" ? "bg-[#b42318] text-white" : "bg-wait"}`}
            >
              {t("confidence.chip", { pct: conf })}
              {item.payload.confidence ? <span aria-hidden> {whyOpen ? "▴" : "▾"}</span> : null}
            </button>
            {/* סכום השורות לא תואם לסכום שבמסמך (rules/po-totals.ts): תג אדום, וההסבר בשורת "לא חד־משמעי" */}
            {linesGap ? (
              <span className="rounded-md bg-[#b42318] px-2 py-0.5 text-xs font-semibold text-white" data-testid="lines-badge" title={linesGap.note}>
                {t("lines.badge", { found: linesGap.found, expected: linesGap.expected ?? 0 })}
              </span>
            ) : null}
            {/* הקורא אמר שזו לא הזמנה של לקוח והשורות נשמרו (אדום), או שהשער והקורא לא הסכימו והקריאה החוזרת הכריעה (אפור) */}
            {item.kind === "new_order" && item.payload.order?.docTypeWarning ? (
              <span className="rounded-md bg-[#b42318] px-2 py-0.5 text-xs font-semibold text-white" data-testid="doctype-badge" title={item.payload.order.docTypeWarning}>
                {t("intake.docTypeWarning")}
              </span>
            ) : item.kind === "new_order" && item.payload.order?.disagreement ? (
              <span className="rounded-md bg-wait px-2 py-0.5 text-xs font-semibold" data-testid="disagreement-badge" title={item.payload.order.disagreement.reread}>
                {t("intake.disagreement")}
              </span>
            ) : null}
            {/* שדה שכלל שנלמד מתיקוני המשרד קבע (שלב B): בניסיון — סימון חזק; מבוסס — שקט. מה שנקרא במקור בלחיצה אחת */}
            {item.kind === "new_order"
              ? (item.payload.order?.learned ?? []).map((m) => (
                  <details key={`${m.ruleId}-${m.field}`} className="text-xs" data-testid="learned-badge" data-state={m.shadow ? "shadow" : m.state}>
                    <summary className={`cursor-pointer rounded-md px-2 py-0.5 font-semibold ${m.shadow || m.state === "on" ? "border border-line text-muted" : "bg-wait"}`}>
                      {t(m.shadow ? "learned.shadow" : m.state === "trial" ? "learned.trial" : "learned.on")}
                    </summary>
                    <span className="block py-1">
                      <bdi>{t("learned.detail", { field: t(`intake.field.${m.field}`), value: m.value, read: m.read || t("learned.blank") })}</bdi>
                    </span>
                  </details>
                ))
              : null}
            {totalsGap ? (
              <span className="rounded-md bg-[#b42318] px-2 py-0.5 text-xs font-semibold text-white" data-testid="totals-badge" title={totalsGap.note}>
                {t("totals.badge", { pct: gapText(totalsGap.gapPct ?? 0) })}
              </span>
            ) : null}
            {item.status !== "pending" && item.status !== "blocked" ? (
              <span className="text-xs text-muted">
                {item.status === "approved" ? "אושר" : "נדחה"} ע״י {item.decidedBy} · {plantTime(item.decidedAt)}
              </span>
            ) : null}
          </p>
          {whyOpen && item.payload.confidence ? (
            <ul className="grid gap-0.5 rounded-lg border border-line bg-paper p-2 text-xs" data-testid="confidence-why">
              <li className="font-semibold">{t("confidence.why", { pct: conf })}</li>
              {item.payload.confidence.components.map((c) => (
                <li key={c.id} className="flex flex-wrap items-baseline gap-x-2" data-testid={`confidence-${c.id}`}>
                  <span className="min-w-28 font-semibold">{t(`confidence.c.${c.id}`)}</span>
                  <span className="tabular-nums">
                    {Math.round(c.value * 100)}% × {Math.round(c.weight * 100)}
                  </span>
                  <span className="text-muted">{c.note}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="font-semibold">{item.summary}</p>
          <p className="flex flex-wrap gap-1 text-xs">
            {item.match.customer ? <Chip>לקוח: {item.match.customer}</Chip> : null}
            {cardCustomer?.by ? (
              <span className="rounded bg-run px-1.5 py-0.5 text-run-ink" data-testid="card-customer" data-by={cardCustomer.by}>
                {t(cardCustomer.by === "taxId" ? "approvals.customer.byTax" : "approvals.customer.byName", { name: cardCustomer.name })}
              </span>
            ) : cardCustomer ? (
              <span className="rounded bg-setup px-1.5 py-0.5" data-testid="card-customer" data-by="">
                {item.payload.order?.customer ? t("approvals.customer.none", { name: item.payload.order.customer }) : t("approvals.customer.unknown")}
              </span>
            ) : null}
            {item.match.orderNo ? <Chip>הזמנה {item.match.orderNo}</Chip> : null}
            {item.match.woNo ? <Chip>פקע {item.match.woNo}</Chip> : null}
            {item.match.centerId ? <Chip>תחנה: {centerName(item.match.centerId)}</Chip> : null}
            {item.match.userName ? <Chip>עובד: {item.match.userName}</Chip> : null}
          </p>
          {item.payload.duplicates?.length && !item.payload.dupReleased ? (
            <div className="rounded-lg border-2 border-[#b42318]/50 bg-hold px-3 py-2" role="alert">
              <p className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="size-4 shrink-0" />
                {item.payload.duplicates.some((d) => d.strength === "strong") ? "חשד חזק: ההזמנה כנראה כבר קיימת" : "חשד: ייתכן שההזמנה כבר קיימת"} — לא מועתקת ולא נפתחת עד החלטה
              </p>
              <ul className="mt-1 grid gap-1 text-sm">
                {item.payload.duplicates.map((d) => (
                  <li key={`${d.screen}-${d.jobNo}`} className="flex flex-wrap items-center gap-x-2">
                    <span className={`rounded px-1.5 text-xs font-semibold ${d.strength === "strong" ? "bg-[#b42318] text-white" : "bg-setup"}`}>{d.strength === "strong" ? "חזק" : "חשד"}</span>
                    <span>
                      ב<b>{d.where}</b> · פקע {d.jobNo}
                      {d.orderNo ? ` · הזמנה ${d.orderNo}` : ""} · {d.customer} · {d.itemCode} × {heNum(d.qty)}
                    </span>
                    <span className="text-muted">תאם: {d.matched.join(", ")}</span>
                    {d.screen === "open" ? (
                      <Link to="/open" search={{ q: d.jobNo, jobs: "" }} className="font-semibold text-action-ink underline">
                        פתיחה במסך
                      </Link>
                    ) : d.screen === "release" ? (
                      <Link to="/release" className="font-semibold text-action-ink underline">
                        פתיחה במסך
                      </Link>
                    ) : (
                      <Link to="/lookup" search={{ woNo: d.jobNo }} className="font-semibold text-action-ink underline">
                        פתיחה בשאילתא
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {existing ? (
            <div className={`grid gap-1 rounded-lg px-3 py-2 ${existing.sameCustomer ? "border-2 border-[#b42318]/50 bg-hold" : "border border-line bg-paper"}`} data-testid="card-existing" data-same={existing.sameCustomer ? "yes" : "no"}>
              <p className="flex flex-wrap items-center gap-2 font-semibold [overflow-wrap:anywhere]">
                <AlertTriangle className="size-4 shrink-0" />
                {existing.sameCustomer
                  ? t(existing.exact ? "approvals.existing.title" : "approvals.existing.titleLoose", { no: existing.orderNo, customer: existing.customer })
                  : t("approvals.existing.other", { customer: existing.customer })}
              </p>
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {existing.jobs.map((j) => (
                  <li key={j.jobNo} className="flex flex-wrap items-center gap-x-2">
                    <Link to="/lookup" search={{ woNo: j.jobNo }} className="font-semibold text-action-ink underline">
                      {t("approvals.existing.job", { no: j.jobNo })}
                    </Link>
                    <span className="text-muted">
                      {t(`approvals.existing.state.${j.state}`)}
                      {j.orderCode ? ` · ${t("approvals.existing.internal", { code: j.orderCode })}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
              {existing.canReject ? (
                <button type="button" disabled={busy} onClick={() => void rejectDuplicate()} data-testid="card-existing-reject" className="inline-flex min-h-11 items-center gap-1 justify-self-start rounded-xl bg-[#b42318] px-4 text-sm font-semibold text-white disabled:opacity-50">
                  <X className="size-4" />
                  {t("approvals.existing.reject")}
                </button>
              ) : null}
            </div>
          ) : null}
          {hashLine ? <HashCheckLine check={item.payload.hashCheck} gate={hashGate} checking={checking} busy={busy} onCheck={() => void hashCheck()} onRejectDuplicate={() => void rejectDuplicate()} /> : null}
          {failedRead ? (
            <div className="grid gap-1 rounded-lg border-2 border-[#b42318]/50 bg-hold px-3 py-2" role="alert" data-testid="card-read-failed">
              <p className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="size-4 shrink-0" />
                {t("approvals.readFailed.title")}
              </p>
              <p className="[overflow-wrap:anywhere]">{t("approvals.readFailed.seen", { items: failedRead.map((i) => [i.item, i.qty].filter(Boolean).join(" × ")).join(" · ") })}</p>
              <p className="text-xs text-muted">{t("approvals.readFailed.hint")}</p>
              <BarButton tone="ghost" disabled={busy} onClick={() => void reread()}>
                <RefreshCw className={`size-4 ${busy ? "animate-spin" : ""}`} />
                {t("approvals.readFailed.retry")}
              </BarButton>
            </div>
          ) : null}
          {known ? <OrderUpdateBox update={known} /> : null}
          {/* כל הזמנה חדשה נפתחת כטיוטה; מה שנשאר הצעה — עם הסיבה (rules/intake-triage.ts, בעלים 26.11.2026) */}
          {item.kind === "new_order" && (item.status === "pending" || item.status === "blocked") && item.payload.triage?.decision === "review" && item.payload.triage.reasons?.length ? (
            <p className="rounded-lg border border-line px-3 py-2 text-sm" data-testid="why-not-draft">
              {t("triage.whyNotDraft", { why: item.payload.triage.reasons.join(" · ") })}
            </p>
          ) : null}
          {item.ambiguity ? (
            <p className="flex gap-2 rounded-lg bg-hold px-3 py-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                <span className="font-semibold">לא חד־משמעי: </span>
                {item.ambiguity}
              </span>
            </p>
          ) : null}
          {item.sendError ? (
            <p className="flex gap-2 rounded-lg bg-hold px-3 py-2" role="alert">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                <span className="font-semibold">טיוטה עם שגיאה: </span>
                {item.sendError}
              </span>
            </p>
          ) : null}
          {item.payload.draft && mode !== "edit" ? (
            <div className="rounded-lg border border-line px-3 py-2">
              <p className="text-xs text-muted">טיוטת תשובה ל־<bdi dir="ltr">{item.payload.draft.to}</bdi> · לא נשלחה</p>
              <p className="whitespace-pre-line">{item.payload.draft.body}</p>
            </div>
          ) : null}
          {item.payload.order && item.kind === "new_order" && item.payload.order.foreign ? (
            <ForeignOrder order={item.payload.order} customerNew={Boolean(item.payload.customerNew)} />
          ) : item.payload.order && item.kind === "new_order" && !failedRead ? (
            <div className="rounded-lg border border-line px-3 py-2 text-xs">
              <p>
                {item.payload.order.customer || "לקוח לא זוהה"} · {item.payload.order.orderNo || "בלי מספר הזמנה"}
              </p>
              <ul>
                {item.payload.order.lines.slice(0, 6).map((l, i) => (
                  <li key={i}>
                    <bdi dir="ltr">{l.itemCode}</bdi> · {l.description} · {l.qty}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {/* טיוטה מהקליטה (בעלים 25.11): הבדיקות של פתיחת ההזמנה כסימון, לא כחלון — פריט חסר בחשבשבת, חסר מק״ט, תיאור ארוך, מחיר לשורה 24, מחיר אפס */}
          {open && item.kind === "new_order" && item.payload.order ? (
            <HashDraftMarks lines={item.hashLines ?? []} unchecked={Boolean(item.hashConnected) && !item.payload.hashItems && codesToCheck(item.payload.order.lines ?? []).length > 0} />
          ) : null}
          {open && item.payload.topic === "date" && item.match.woId ? (
            <button type="button" onClick={() => setDueOpen(true)} className="justify-self-start rounded-lg border border-line px-3 py-1.5 text-xs font-semibold hover:bg-paper">
              שנה תאריך אספקה (דיאלוג מלא, עם סיבה)
            </button>
          ) : null}
          {item.result ? <p className="text-xs text-muted">{item.result}</p> : null}
          {item.reason ? <p className="text-xs text-muted">סיבה: {item.reason}</p> : null}
        </section>
      </div>

      {open && mode === "edit" ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2 border-t border-line p-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          {item.kind === "status" || item.kind === "customer_status" ? (
            <label className="grid gap-1 sm:col-span-2">
              טיוטת התשובה
              <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} className="rounded-lg border border-line bg-card px-3 py-2 outline-none focus:border-action" />
            </label>
          ) : item.kind !== "new_order" ? (
            <label className="grid gap-1 sm:col-span-2">
              הנוסח שייכתב
              <TextInput value={text} onChange={(e) => setText(e.target.value)} />
            </label>
          ) : null}
          {needsPlace || item.kind === "reminder" ? (
            <label className="grid gap-1">
              פקע
              <select value={woId} onChange={(e) => setWoId(e.target.value)} className="h-11 rounded-lg border border-line bg-card px-2">
                <option value="">{item.kind === "reminder" ? "בלי פקע" : "בחרו פקע"}</option>
                {item.options.jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.woNo}
                    {j.station ? ` · ב${centerName(j.station)}` : ""}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {needsPlace ? (
            <label className="grid gap-1">
              תחנה
              <select value={centerId} onChange={(e) => setCenterId(e.target.value)} className="h-11 rounded-lg border border-line bg-card px-2">
                <option value="">בחרו תחנה</option>
                {(job ? job.route : CENTERS.map((c) => c.id)).map((id) => (
                  <option key={id} value={id}>
                    {centerName(id)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {item.kind === "reminder" ? (
            <label className="grid gap-1">
              לעובד
              <select value={userId} onChange={(e) => setUserId(e.target.value)} className="h-11 rounded-lg border border-line bg-card px-2">
                <option value="">בחרו עובד</option>
                {item.options.workers.map((w) => (
                  <option key={w.userId} value={w.userId}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      ) : null}
      {open && (mode === "reject" || mode === "release") ? (
        <div className="grid gap-2 border-t border-line p-3 text-sm">
          <label className="grid gap-1 font-semibold">
            {mode === "reject" ? "סיבת דחייה (חובה)" : "למה זו לא כפילות (חובה)"}
            <TextInput value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          </label>
        </div>
      ) : null}

      {open && linesGap && linesAsk && !linesOk ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-hold px-3 py-2 text-sm" role="alert" data-testid="card-lines-ask">
          <span className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">{linesGap.note}</span>
          <button
            type="button"
            disabled={busy}
            data-testid="card-lines-open-anyway"
            className="inline-flex min-h-11 items-center gap-1 rounded-xl bg-[#b42318] px-4 text-sm font-semibold text-white disabled:opacity-50"
            onClick={() => {
              setLinesOk(true);
              void approve(false, false, true);
            }}
          >
            <ShieldAlert className="size-4" />
            {t("lines.openAnyway")}
          </button>
        </div>
      ) : null}
      {open && mode === "hash" && hashGate ? (
        <p className="border-t border-line bg-hold px-3 py-2 text-sm font-semibold [overflow-wrap:anywhere]" role="alert" data-testid="card-hash-ask">
          {t(`approvals.hash.ask.${hashGate}`)}
        </p>
      ) : null}

      {open ? (
        <footer className="flex flex-wrap gap-2 border-t border-line px-3 py-2">
          {mode === "hash" ? (
            <>
              {hashGate !== "found" ? (
                <BarButton disabled={checking} onClick={() => void hashCheck()}>
                  <RefreshCw className={`size-4 ${checking ? "animate-spin" : ""}`} />
                  {t(checking ? "approvals.hash.checkingShort" : "approvals.hash.check")}
                </BarButton>
              ) : null}
              <button type="button" disabled={busy} onClick={() => void approve(false, true)} data-testid="card-hash-open-anyway" className="inline-flex min-h-11 items-center gap-1 rounded-xl bg-[#b42318] px-4 text-sm font-semibold text-white disabled:opacity-50">
                <ShieldAlert className="size-4" />
                {t("approvals.hash.openAnyway")}
              </button>
            </>
          ) : item.status === "blocked" || (knownKind && mode === "release") ? (
            mode === "release" ? (
              <BarButton disabled={busy || reason.trim().length < 3} onClick={() => void release()}>
                זו הזמנה חדשה — להחזיר לתור
              </BarButton>
            ) : (
              <BarButton tone="ghost" onClick={() => setMode("release")}>
                <ShieldAlert className="size-4" />
                לא כפילות
              </BarButton>
            )
          ) : mode === "edit" ? (
            <BarButton disabled={busy} onClick={() => void approve(true)}>
              <Check className="size-4" />
              אישור עם השינויים
            </BarButton>
          ) : mode === "" ? (
            <>
              <BarButton disabled={busy} onClick={() => void approve(false)}>
                <Check className="size-4" />
                {item.kind === "already_open" ? t("mailUpdate.approveAlready") : item.kind === "update" ? t("mailUpdate.approveUpdate") : item.kind === "status" || item.kind === "customer_status" ? "אישור ושליחת התשובה" : item.kind === "new_order" ? "אישור — פתיחת טיוטת הזמנה" : "אישור"}
              </BarButton>
              {knownKind ? (
                <BarButton tone="ghost" onClick={() => setMode("release")}>
                  <ShieldAlert className="size-4" />
                  {t("mailUpdate.newAnyway")}
                </BarButton>
              ) : item.kind !== "new_order" ? (
                <BarButton tone="ghost" onClick={() => setMode("edit")}>
                  <Pencil className="size-4" />
                  עריכה ואישור
                </BarButton>
              ) : null}
            </>
          ) : null}
          {mode === "reject" ? (
            <button type="button" disabled={busy || reason.trim().length < 3} onClick={() => void reject()} className="inline-flex min-h-11 items-center gap-1 rounded-xl bg-[#b42318] px-4 text-sm font-semibold text-white disabled:opacity-50">
              <X className="size-4" />
              דחייה
            </button>
          ) : mode === "hash" ? null : (
            <BarButton tone="ghost" onClick={() => setMode("reject")}>
              <X className="size-4" />
              דחייה
            </BarButton>
          )}
          {mode ? (
            <BarButton tone="ghost" onClick={() => setMode("")}>
              ביטול
            </BarButton>
          ) : null}
        </footer>
      ) : null}
      {/* מה שהבדיקה החיה מול ההזמנות הפתוחות מצאה (T1): ההזמנה כבר נפתחה, או אולי */}
      {open && item.payload.reconcile?.text ? (
        <p
          className={`border-t border-line px-3 py-2 text-sm font-semibold [overflow-wrap:anywhere] ${item.payload.reconcile.sure ? "bg-hold" : ""}`}
          data-testid="card-reconcile"
          data-sure={item.payload.reconcile.sure ? "yes" : "no"}
        >
          {item.payload.reconcile.text}
        </p>
      ) : null}
      {/* המיון האוטומטי פעל (נדחה / נסגר ככפילות / נפתחה טיוטה): לחיצה אחת מחזירה לתור */}
      {triageActed ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 text-sm" data-testid="card-triage-undo">
          <span className="rounded bg-wait px-1.5 py-0.5 text-xs font-semibold">{t("triage.auto")}</span>
          <BarButton tone="ghost" disabled={busy} onClick={() => void undo()}>
            <RefreshCw className="size-4" />
            {t("triage.undo")}
          </BarButton>
        </div>
      ) : null}
      {/* כפילות שהמערכת סגרה לבד: המנהל יכול להחזיר אותה לתור כהזמנה חדשה, עם סיבה */}
      {item.status === "rejected" && item.payload.autoDuplicate && !triageActed ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 text-sm" data-testid="card-auto-duplicate">
          <span className="rounded bg-wait px-1.5 py-0.5 text-xs font-semibold">{t("approvals.autoDup.badge")}</span>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t("approvals.autoDup.why")}
            aria-label={t("approvals.autoDup.why")}
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-paper px-2"
          />
          <BarButton tone="ghost" disabled={busy || reason.trim().length < 3} onClick={() => void release()}>
            <ShieldAlert className="size-4" />
            {t("approvals.autoDup.release")}
          </BarButton>
        </div>
      ) : null}
      {fail ? (
        <p className="border-t-2 border-[#b42318] bg-[#fde2e2] px-3 py-2 text-sm font-semibold text-[#9f1239]" role="alert">
          {fail}
        </p>
      ) : null}
      {(item.kind === "new_order" || knownKind) && item.status !== "rejected" ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 text-sm">
          <BarButton tone="ghost" disabled={busy} onClick={() => void reread()}>
            <RefreshCw className={`size-4 ${busy ? "animate-spin" : ""}`} />
            {busy ? "קורא…" : "קריאה מחדש של ההזמנה"}
          </BarButton>
          <span className="text-xs text-muted">הקובץ (סרוק — מהתמונה) והוראות גוף המייל נקראים שוב, וההצעה חוזרת לאישור</span>
        </div>
      ) : null}
      {dueOpen && item.match.woId ? (
        <DueDateDialog
          target={{ woId: item.match.woId, label: `פקע ${item.match.woNo ?? ""}`, current: "" }}
          onClose={() => setDueOpen(false)}
          onDone={(text) => {
            setDueOpen(false);
            onDone(`${text} — אפשר עכשיו לאשר או לדחות את ההצעה`);
          }}
        />
      ) : null}
    </li>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return <span className="rounded bg-wait px-1.5 py-0.5">{children}</span>;
}

const ACTION: Record<string, string> = {
  read: "נקרא",
  skip: "דולג",
  propose: "הוצע",
  approve: "אושר",
  reject: "נדחה",
  unblock: "שוחרר מחסימה",
  connect: "חיבור תיבה",
  disconnect: "ניתוק תיבה",
  error: "שגיאה",
  ignore: "סימון לא רלוונטי",
  permission: "הרשאה",
};

function LogView() {
  const [rows, setRows] = useState<{ id: string; action: string; detail: string; user: string; at: string }[] | null>(null);
  const [error, setError] = useState("");
  const { t } = useT();
  useEffect(() => {
    void mailLog().then((res) => (res.ok ? setRows(res.data) : setError(res.error)));
  }, []);
  if (error) return <p className="rounded-lg bg-hold px-3 py-2 text-sm">{error}</p>;
  if (!rows) return <div className="h-40 animate-pulse rounded-xl bg-wait" />;
  if (!rows.length) return <p className="text-sm text-muted">היומן ריק.</p>;
  return (
    <ol className="grid gap-1 text-sm">
      {rows.map((r) => (
        <li key={r.id} className={`rounded-lg border px-3 py-2 ${r.action === "error" ? "border-[#b42318]/40 bg-hold/40" : "border-line bg-card"}`}>
          <span className="font-semibold">{ACTION[r.action] ?? (r.action === "hash_check" ? t("approvals.log.hashCheck") : r.action === "hash_override" ? t("approvals.log.hashOverride") : r.action)}</span>
          <span className="text-xs text-muted">
            {" "}
            · {plantTime(r.at)}
            {r.user ? ` · ${r.user}` : ""}
          </span>
          <p>{r.detail}</p>
        </li>
      ))}
    </ol>
  );
}

function IgnoreView() {
  const [rows, setRows] = useState<{ id: string; kind: string; value: string; by: string }[]>([]);
  const [kind, setKind] = useState<"sender" | "domain" | "folder">("sender");
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const load = () => void listIgnore().then((res) => (res.ok ? setRows(res.data) : setError(res.error)));
  useEffect(load, []);
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted">מייל משולח, מדומיין או מתיקייה ברשימה לא נקרא ולא מוצע. תיקיות מחוקים, זבל וארכיון לא נקראות בכל מקרה.</p>
      <form
        className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-card p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void addIgnore({ data: { kind, value } }).then((res) => {
            if (!res.ok) setError(res.error);
            else {
              setValue("");
              load();
            }
          });
        }}
      >
        <label className="grid gap-1 text-sm">
          סוג
          <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="h-11 rounded-lg border border-line bg-card px-2">
            <option value="sender">שולח (כתובת)</option>
            <option value="domain">דומיין</option>
            <option value="folder">תיקייה (מזהה)</option>
          </select>
        </label>
        <label className="grid min-w-56 flex-1 gap-1 text-sm">
          ערך
          <TextInput dir="ltr" value={value} onChange={(e) => setValue(e.target.value)} placeholder="newsletter@example.com" />
        </label>
        <BarButton type="submit" disabled={!value.trim()}>
          הוספה
        </BarButton>
      </form>
      {error ? <p className="rounded-lg bg-hold px-3 py-2 text-sm">{error}</p> : null}
      <ul className="grid gap-1 text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-2 rounded-lg border border-line bg-card px-3 py-2">
            <span className="text-xs text-muted">{r.kind === "sender" ? "שולח" : r.kind === "domain" ? "דומיין" : "תיקייה"}</span>
            <bdi dir="ltr" className="font-semibold">
              {r.value}
            </bdi>
            <span className="text-xs text-muted">· {r.by}</span>
            <button type="button" className="ms-auto text-xs font-semibold text-action-ink hover:underline" onClick={() => void removeIgnore({ data: r.id }).then(load)}>
              הסרה
            </button>
          </li>
        ))}
        {!rows.length ? <li className="text-muted">הרשימה ריקה.</li> : null}
      </ul>
    </div>
  );
}

/** הזמנה מחו״ל בתור האישורים: כל השדות שזוהו, כמו שהם במסמך (בלי תרגום), ובלי מע״מ */
function ForeignOrder({ order, customerNew }: { order: PulledOrder; customerNew: boolean }) {
  const rows: [string, string][] = [
    ["מזמין", order.customer],
    ["מספר ההזמנה של המזמין", order.orderNo],
    ["CUSTOMER PO#", order.customerPo ?? ""],
    ["תאריך ההזמנה", order.openedOn ? fmtDate(order.openedOn) : ""],
    ["תאריך נדרש", order.dueDate ? fmtDate(order.dueDate) : ""],
    ["יעד אספקה", [order.shipToName, order.shipToAddress, order.shipToCity].filter(Boolean).join(", ")],
    ["איש קשר ביעד", order.shipToContact],
    ["אסמכתה", order.reference ?? ""],
    ["מייל", order.email],
  ];
  return (
    <div className="grid gap-2 rounded-lg border border-line px-3 py-2 text-xs">
      <p className="flex flex-wrap gap-2 font-semibold">
        <span className="rounded-full bg-paper px-2 py-0.5 ring-1 ring-line">הזמנה מחו״ל · בלי מע״מ · בלי תרגום</span>
        {customerNew ? <span className="rounded-full bg-setup px-2 py-0.5">לקוח חדש — לא נפתח בלי אישור מנהל</span> : null}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {rows.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd>
              <bdi dir="ltr">{v}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      <table className="w-full text-start">
        <thead>
          <tr className="text-muted">
            <th className="text-start font-normal">תיאור (custr ITEM)</th>
            <th className="text-start font-normal">כמות</th>
            <th className="text-start font-normal">מחיר ליחידה, נטו ({order.currency || "USD"})</th>
          </tr>
        </thead>
        <tbody>
          {order.lines.map((l, i) => (
            <tr key={i}>
              <td>
                <bdi dir="ltr">{l.description}</bdi>
              </td>
              <td>{heNum(Number(l.qty) || 0)}</td>
              <td>
                <bdi dir="ltr">{unitPriceShown(l.unitPrice)}</bdi>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** קובץ שנשמר מהמייל (תיבת ההזמנות): נפתח בלשונית חדשה */
async function openMailFile(id: string) {
  const res = await mailFile({ data: id });
  if (!res.ok) {
    window.alert(res.error);
    return;
  }
  const bytes = Uint8Array.from(atob(res.data.data), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: res.data.mime || "application/octet-stream" }));
  window.open(url, "_blank", "noopener");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
