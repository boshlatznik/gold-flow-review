import { createFileRoute, Link } from "@tanstack/react-router";
import { Bell, CalendarDays, ChevronLeft, ChevronRight, Kanban, List, ListTodo, Plus, Settings2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BarButton, Note, Shell, useProfile } from "@/components/mes-ui";
import { MyReminders } from "@/components/my-reminders";
import { useT, type MessageKey } from "@/lib/i18n";
import { deleteTask, listTaskRules, listTasks, saveTask, saveTaskRule, setTaskStatus, type TaskCard, type TaskRule } from "@/lib/mes/api";
import { centerName } from "@/lib/mes/catalog";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { israelYmd, ymdShort } from "@/lib/mes/rules/dates";
import { hasRole } from "@/lib/mes/rules/roles";
import { ADMIN_PRODUCTION, ADMIN_PRODUCTION_LABEL, assigneeLabel, priorityLabel, ROLE_NAMES, statusLabel, TASK_PRIORITY, TASK_STATUS, type TaskStatus } from "@/lib/mes/rules/tasks";
import { DateInput } from "@/components/date-input";

type Tab = "mine" | "board" | "list" | "timeline" | "rules";
const TABS: { id: Tab; label: MessageKey; icon: typeof List }[] = [
  { id: "mine", label: "tasks.tabMine", icon: Bell },
  { id: "board", label: "tasks.tabBoard", icon: Kanban },
  { id: "list", label: "tasks.tabList", icon: List },
  { id: "timeline", label: "tasks.tabTimeline", icon: CalendarDays },
  { id: "rules", label: "tasks.tabRules", icon: Settings2 },
];
/** כותרות הטבלה ברשימה */
const LIST_HEAD: MessageKey[] = ["tasks.colTask", "tasks.colStatus", "tasks.colAssignee", "tasks.colWo", "jc.colStation", "tasks.colDue", "tasks.colPriority"];

export const Route = createFileRoute("/_app/tasks")({
  validateSearch: (s: Record<string, unknown>): { tab?: Tab; wo?: string } => ({
    ...(TABS.some((t) => t.id === s.tab) ? { tab: s.tab as Tab } : {}),
    ...(typeof s.wo === "string" && s.wo ? { wo: s.wo } : {}),
  }),
  component: TasksPage,
});

/** סטטוס כ־pill רך */
const STATUS_PILL: Record<TaskStatus, string> = {
  todo: "bg-wait text-ink",
  doing: "bg-[#e6effc] text-[#1d4f91]",
  waiting: "bg-risk text-risk-ink",
  done: "bg-run text-run-ink",
};
const PRIORITY_PILL: Record<string, string> = { high: "bg-late text-late-ink", normal: "bg-wait text-muted", low: "bg-wait text-muted" };
const BAR: Record<TaskStatus, string> = {
  todo: "border-line bg-wait text-ink",
  doing: "border-[#bcd2f3] bg-[#e6effc] text-[#1d4f91]",
  waiting: "border-risk-ink/30 bg-risk text-risk-ink",
  done: "border-run-ink/25 bg-run text-run-ink",
};

const short = (ymd: string) => (ymd ? `${ymdShort(ymd)}` : "");

function TasksPage() {
  const T = useT();
  const profile = useProfile();
  const manager = profile.role === "manager";
  const ruleAdmin = manager && hasRole(profile, "production", "admin");
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const tab: Tab = search.tab ?? (manager ? "board" : "mine");
  const [rows, setRows] = useState<TaskCard[]>([]);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(200);
  const [q, setQ] = useState(search.wo ?? "");
  const [center, setCenter] = useState("");
  const [openOnly, setOpenOnly] = useState(true);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  // עד הטעינה הראשונה — לא מציירים עמודות ריקות (Speed Insights 18.10: בטלפון העמודות נדחפו למטה כשהמשימות נכנסו)
  const [loaded, setLoaded] = useState(false);
  const [edit, setEdit] = useState<Partial<TaskCard> | null>(null);
  const [weekStart, setWeekStart] = useState(() => mondayLike(israelYmd()));
  const today = israelYmd();
  const days = useMemo(() => Array.from({ length: 28 }, (_, i) => addDays(weekStart, i)), [weekStart]);

  const load = useCallback(async () => {
    const res = await listTasks({
      data: {
        scope: tab === "mine" ? "mine" : "all",
        open: tab === "mine" || (tab !== "board" && openOnly),
        q,
        centerId: center,
        limit,
        ...(tab === "timeline" ? { from: days[0], to: days[days.length - 1] } : {}),
      },
    });
    if (!res.ok) return setError(res.error);
    setRows(res.data.rows);
    setTotal(res.data.total);
    setLoaded(true);
    setError("");
  }, [tab, q, center, openOnly, limit, days]);
  useEffect(() => {
    const t = window.setTimeout(() => void load(), 200);
    return () => window.clearTimeout(t);
  }, [load]);

  async function move(task: TaskCard, status: TaskStatus) {
    if (task.status === status) return;
    setRows((cur) => cur.map((r) => (r.id === task.id ? { ...r, status } : r)));
    const res = await setTaskStatus({ data: { id: task.id, status } });
    if (!res.ok) {
      setError(res.error);
      void load();
      return;
    }
    setRows((cur) => cur.map((r) => (r.id === task.id ? res.data : r)));
  }

  const centers = profile.stages.filter((s) => s.id !== "ship");
  const due = rows.filter((r) => r.remind.due);
  const visibleTabs = TABS.filter((t) => t.id !== "rules" || ruleAdmin);

  return (
    <Shell title={T.t("tasks.title")} backTo="/" hint={T.t("tasks.hint")}>
      <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-5 p-3">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-title">{T.t("tasks.title")}</h2>
            <p className="mt-1 text-sm text-muted">
              {tab === "mine" ? T.t(due.length ? "tasks.mineCountDue" : "tasks.mineCount", { n: rows.length, due: due.length }) : T.t("tasks.total", { total: T.num(total) })}
            </p>
          </div>
          {manager ? (
            <button
              type="button"
              onClick={() => setEdit({ status: "todo", priority: "normal", woNo: search.wo ?? "" })}
              className="ms-auto inline-flex h-10 items-center gap-1.5 rounded-lg bg-action px-4 text-sm font-semibold text-title hover:bg-action-deep"
            >
              <Plus className="size-4" aria-hidden />
              משימה חדשה
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <nav className="inline-flex max-w-full overflow-x-auto rounded-lg border border-line bg-card p-0.5" aria-label={T.t("tasks.view")}>
            {visibleTabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => void navigate({ search: { ...search, tab: t.id }, replace: true })}
                className={`inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-md px-3 text-sm font-medium ${tab === t.id ? "bg-header text-card" : "text-ink hover:bg-paper"}`}
                aria-pressed={tab === t.id}
              >
                <t.icon className="size-4" aria-hidden />
                {T.t(t.label)}
              </button>
            ))}
          </nav>
          {tab !== "rules" ? (
            <>
              <input className="h-9 w-56 rounded-lg border border-line bg-card px-3 text-sm" placeholder={T.t("tasks.searchPlaceholder")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={T.t("tasks.searchLabel")} />
              <select className="h-9 rounded-lg border border-line bg-card px-2 text-sm" value={center} onChange={(e) => setCenter(e.target.value)} aria-label={T.t("jc.colStation")}>
                <option value="">{T.t("tasks.allStations")}</option>
                {centers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {T.center(c.id)}
                  </option>
                ))}
              </select>
              {tab === "list" || tab === "timeline" ? (
                <label className="inline-flex items-center gap-1.5 text-sm text-ink">
                  <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />
                  {T.t("tasks.openOnly")}
                </label>
              ) : null}
            </>
          ) : null}
        </div>
        <Note text={T.server(error || info)} />

        {!loaded && tab !== "rules" ? <p className="min-h-dvh text-sm text-muted">{T.t("common.loading")}</p> : null}
        {loaded && tab === "mine" ? <Mine rows={rows} due={due} onMove={move} onOpen={(t) => setEdit(t)} manager={manager} /> : null}
        {loaded && tab === "board" ? <Board rows={rows} onMove={move} onOpen={(t) => setEdit(t)} manager={manager} /> : null}
        {loaded && tab === "list" ? (
          <ListView rows={rows} total={total} onMove={move} onOpen={(t) => setEdit(t)} manager={manager} onMore={() => setLimit((n) => n + 200)} />
        ) : null}
        {loaded && tab === "timeline" ? (
          <Timeline
            rows={rows}
            days={days}
            today={today}
            onShift={(n) => setWeekStart((w) => addDays(w, n))}
            onToday={() => setWeekStart(mondayLike(today))}
            onOpen={(t) => manager && setEdit(t)}
          />
        ) : null}
        {tab === "rules" && ruleAdmin ? <Rules centers={centers} onInfo={setInfo} onError={setError} /> : null}
      </div>
      {edit ? (
        <TaskDialog
          task={edit}
          tasks={rows}
          centers={centers}
          meId={profile.userId}
          onClose={() => setEdit(null)}
          onSaved={(text) => {
            setEdit(null);
            setInfo(text);
            void load();
          }}
        />
      ) : null}
    </Shell>
  );
}

// ───────────────────────── שלי

function Mine({ rows, due, onMove, onOpen, manager }: { rows: TaskCard[]; due: TaskCard[]; onMove: (t: TaskCard, s: TaskStatus) => void; onOpen: (t: TaskCard) => void; manager: boolean }) {
  const T = useT();
  const rest = rows.filter((r) => !r.remind.due);
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="grid content-start gap-6">
        <section>
          <h3 className="mb-2.5 text-xs font-semibold tracking-wide text-muted">{T.t("tasks.remindersNow", { n: due.length })}</h3>
          {due.length ? (
            <div className="grid gap-2">
              {due.map((t) => (
                <TaskRow key={t.id} task={t} onMove={onMove} onOpen={onOpen} manager={manager} />
              ))}
            </div>
          ) : (
            <Empty text={T.t("tasks.noReminders")} />
          )}
        </section>
        <section>
          <h3 className="mb-2.5 text-xs font-semibold tracking-wide text-muted">{T.t("tasks.openForYou", { n: rest.length })}</h3>
          {rest.length ? (
            <div className="grid gap-2">
              {rest.map((t) => (
                <TaskRow key={t.id} task={t} onMove={onMove} onOpen={onOpen} manager={manager} />
              ))}
            </div>
          ) : (
            <Empty text={T.t("tasks.noOpen")} />
          )}
        </section>
      </div>
      <aside className="grid content-start gap-3">
        <MyReminders />
      </aside>
    </div>
  );
}

function TaskRow({ task, onMove, onOpen, manager }: { task: TaskCard; onMove: (t: TaskCard, s: TaskStatus) => void; onOpen: (t: TaskCard) => void; manager: boolean }) {
  const T = useT();
  return (
    <article className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-card px-4 py-3" aria-label={task.title}>
      <div className="min-w-0 flex-1">
        <button type="button" className="block text-start text-[15px] font-semibold text-title hover:underline disabled:no-underline" onClick={() => onOpen(task)} disabled={!manager}>
          {task.title}
        </button>
        <Meta task={task} />
      </div>
      {task.remind.due ? <span className="rounded-full bg-late px-2 py-0.5 text-xs font-semibold text-late-ink">{T.server(task.remind.why)}</span> : null}
      <StatusSelect task={task} onMove={onMove} />
    </article>
  );
}

function Meta({ task }: { task: TaskCard }) {
  const T = useT();
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted">
      {task.assigneeLabel ? <span className="rounded-full bg-wait px-2 py-0.5 text-xs font-medium text-ink">{T.server(task.assigneeLabel)}</span> : null}
      {task.woNo ? (
        <Link to="/lookup" search={{ q: task.woNo } as never} className="font-semibold text-action-ink hover:underline">
          {T.t("tasks.wo", { no: task.woNo })}
        </Link>
      ) : null}
      {task.customer ? <span>{task.customer}</span> : null}
      {task.woCenter ? <span>{T.t("tasks.nowAt", { station: T.center(task.woCenter) })}</span> : null}
      {task.dueDate ? <span className={task.dueDate < israelYmd() && task.status !== "done" ? "font-semibold text-late-ink" : ""}>{T.t("tasks.due", { date: short(task.dueDate) })}</span> : null}
      {task.priority === "high" ? <span className="rounded-full bg-late px-2 py-0.5 text-xs font-semibold text-late-ink">{T.t("tasks.highPriority")}</span> : null}
      {task.fromRule ? <span className="text-xs">{T.t("tasks.fromRule")}</span> : null}
    </p>
  );
}

function StatusSelect({ task, onMove }: { task: TaskCard; onMove: (t: TaskCard, s: TaskStatus) => void }) {
  const T = useT();
  return (
    <select
      value={task.status}
      onChange={(e) => onMove(task, e.target.value as TaskStatus)}
      className={`h-8 rounded-full border-0 px-3 text-xs font-semibold ${STATUS_PILL[task.status]}`}
      aria-label={T.t("tasks.statusOf", { title: task.title })}
    >
      {TASK_STATUS.map((s) => (
        <option key={s.id} value={s.id}>
          {T.server(s.label)}
        </option>
      ))}
    </select>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="rounded-xl border border-dashed border-line bg-card px-4 py-6 text-center text-sm text-muted">{text}</p>;
}

// ───────────────────────── לוח (קנבן)

function Board({ rows, onMove, onOpen, manager }: { rows: TaskCard[]; onMove: (t: TaskCard, s: TaskStatus) => void; onOpen: (t: TaskCard) => void; manager: boolean }) {
  const T = useT();
  const [over, setOver] = useState<TaskStatus | "">("");
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {TASK_STATUS.map((col) => {
        const list = rows.filter((r) => r.status === col.id);
        return (
          <section
            key={col.id}
            aria-label={T.server(col.label)}
            className={`flex min-h-48 flex-col gap-2 rounded-xl bg-wait/60 p-2.5 ${over === col.id ? "ring-2 ring-action" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(col.id);
            }}
            onDragLeave={() => setOver("")}
            onDrop={(e) => {
              e.preventDefault();
              setOver("");
              const task = rows.find((r) => r.id === e.dataTransfer.getData("text/task"));
              if (task) onMove(task, col.id);
            }}
          >
            <h3 className="flex items-center gap-2 px-1 text-sm font-semibold text-title">
              <span className={`size-2 rounded-full ${col.id === "done" ? "bg-run-ink" : col.id === "doing" ? "bg-[#1d4f91]" : col.id === "waiting" ? "bg-risk-ink" : "bg-muted/60"}`} aria-hidden />
              {T.server(col.label)}
              <span className="font-normal text-muted">{list.length}</span>
            </h3>
            {list.map((t) => (
              <article
                key={t.id}
                draggable
                onDragStart={(e) => e.dataTransfer.setData("text/task", t.id)}
                className="cursor-grab rounded-lg border border-line bg-card px-3 py-2.5 shadow-[0_1px_2px_rgba(16,24,40,0.04)] active:cursor-grabbing"
                aria-label={t.title}
              >
                <button type="button" className="block text-start text-sm font-semibold text-title hover:underline disabled:no-underline" onClick={() => onOpen(t)} disabled={!manager}>
                  {t.title}
                </button>
                <Meta task={t} />
                <div className="mt-2 flex items-center gap-2">
                  {t.remind.due ? <span className="rounded-full bg-late px-2 py-0.5 text-[11px] font-semibold text-late-ink">{T.server(t.remind.why)}</span> : null}
                  <span className="ms-auto">
                    <StatusSelect task={t} onMove={onMove} />
                  </span>
                </div>
              </article>
            ))}
            {!list.length ? <p className="px-1 py-4 text-center text-xs text-muted">{T.t("tasks.dragHere")}</p> : null}
          </section>
        );
      })}
    </div>
  );
}

// ───────────────────────── רשימה

function ListView({ rows, total, onMove, onOpen, manager, onMore }: { rows: TaskCard[]; total: number; onMove: (t: TaskCard, s: TaskStatus) => void; onOpen: (t: TaskCard) => void; manager: boolean; onMore: () => void }) {
  const T = useT();
  if (!rows.length) return <Empty text={T.t("tasks.none")} />;
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-card">
      <table className="w-full min-w-[760px] text-sm">
        <thead>
          <tr>
            {LIST_HEAD.map((h) => (
              <th key={h} className="px-3 py-2.5 text-start text-xs">
                {T.t(h)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t.id} className="border-t border-line hover:bg-paper/60">
              <td className="px-3 py-2.5">
                <button type="button" className="text-start font-semibold text-title hover:underline disabled:no-underline" onClick={() => onOpen(t)} disabled={!manager}>
                  {t.title}
                </button>
                {t.remind.due ? <span className="ms-2 rounded-full bg-late px-2 py-0.5 text-[11px] font-semibold text-late-ink">{T.server(t.remind.why)}</span> : null}
              </td>
              <td className="px-3 py-2.5">
                <StatusSelect task={t} onMove={onMove} />
              </td>
              <td className="px-3 py-2.5 text-ink">{T.server(t.assigneeLabel)}</td>
              <td className="px-3 py-2.5">
                {t.woNo ? (
                  <Link to="/lookup" search={{ q: t.woNo } as never} className="font-semibold text-action-ink hover:underline">
                    {t.woNo}
                  </Link>
                ) : (
                  "—"
                )}
              </td>
              <td className="px-3 py-2.5 text-ink">{t.centerId ? T.center(t.centerId) : t.woCenter ? T.center(t.woCenter) : "—"}</td>
              <td className={`px-3 py-2.5 ${t.dueDate && t.dueDate < israelYmd() && t.status !== "done" ? "font-semibold text-late-ink" : "text-ink"}`}>{short(t.dueDate) || "—"}</td>
              <td className="px-3 py-2.5">
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${PRIORITY_PILL[t.priority]}`}>{T.server(priorityLabel(t.priority))}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length < total ? (
        <div className="border-t border-line p-2 text-center">
          <button type="button" className="text-sm font-semibold text-action-ink" onClick={onMore}>
            {T.t("tasks.more", { n: T.num(total - rows.length) })}
          </button>
        </div>
      ) : null}
    </div>
  );
}

// ───────────────────────── ציר זמן

const DAY_W = 40;
const ROW_H = 44;
function Timeline({ rows, days, today, onShift, onToday, onOpen }: { rows: TaskCard[]; days: string[]; today: string; onShift: (n: number) => void; onToday: () => void; onOpen: (t: TaskCard) => void }) {
  const T = useT();
  const rtl = T.dir === "rtl";
  const groups = useMemo(() => {
    const by = new Map<string, TaskCard[]>();
    for (const t of rows) {
      // "" = בלי אחראי (התווית נכתבת בהצגה, לפי השפה)
      const key = t.assigneeLabel;
      by.set(key, [...(by.get(key) ?? []), t]);
    }
    return [...by.entries()];
  }, [rows]);
  const lines = groups.flatMap(([, list]) => list);
  const idx = (ymd: string) => days.indexOf(ymd);
  const clampIdx = (ymd: string, fallback: number) => {
    if (!ymd) return fallback;
    if (ymd < days[0]!) return 0;
    if (ymd > days[days.length - 1]!) return days.length - 1;
    return idx(ymd);
  };
  const span = (t: TaskCard) => {
    const start = clampIdx(t.startDate || t.dueDate, 0);
    const end = clampIdx(t.dueDate || t.startDate, start);
    return { start: Math.min(start, end), end: Math.max(start, end) };
  };
  // שורה לכל משימה (עם כותרת קבוצה לפני כל אחראי) — ובסוף חצי תלות מהסיום של התלויה להתחלה של התלויה בה
  const rowOf = new Map<string, number>();
  let r = 0;
  const layout = groups.map(([label, list]) => {
    r += 1; // כותרת הקבוצה
    const items = list.map((t) => {
      rowOf.set(t.id, r);
      return { t, row: r++ };
    });
    return { label, items };
  });
  const width = days.length * DAY_W;
  const height = r * ROW_H;
  const x = (i: number) => (rtl ? width - i * DAY_W : i * DAY_W); // הימים רצים לפי כיוון המסך: בעברית מימין לשמאל
  const arrows = lines
    .filter((t) => t.dependsOn && rowOf.has(t.dependsOn))
    .map((t) => {
      const dep = lines.find((d) => d.id === t.dependsOn)!;
      const from = { x: x(span(dep).end + 1), y: rowOf.get(dep.id)! * ROW_H + ROW_H / 2 };
      const to = { x: x(span(t).start), y: rowOf.get(t.id)! * ROW_H + ROW_H / 2 };
      const turn = rtl ? Math.min(from.x, to.x) - 8 : Math.max(from.x, to.x) + 8;
      return { id: t.id, d: `M ${from.x} ${from.y} H ${turn} V ${to.y} H ${to.x}` };
    });
  // שבוע הבא / קודם: בעברית הבא בהתחלה; משמאל לימין הקודם בהתחלה, כמו כיוון הימים. החץ תמיד בקצה החיצוני
  const nextIcon = <ChevronRight className="size-4" aria-hidden />;
  const prevIcon = <ChevronLeft className="size-4" aria-hidden />;
  const nextWeek = (
    <BarButton tone="ghost" onClick={() => onShift(7)}>
      {rtl ? nextIcon : null}
      {T.t("tasks.nextWeek")}
      {rtl ? null : nextIcon}
    </BarButton>
  );
  const prevWeek = (
    <BarButton tone="ghost" onClick={() => onShift(-7)}>
      {rtl ? null : prevIcon}
      {T.t("tasks.prevWeek")}
      {rtl ? prevIcon : null}
    </BarButton>
  );
  return (
    <div className="grid gap-3">
      <div className="flex items-center gap-2">
        {rtl ? nextWeek : prevWeek}
        <BarButton tone="ghost" onClick={onToday}>
          {T.t("due.today")}
        </BarButton>
        {rtl ? prevWeek : nextWeek}
        <span className="text-sm text-muted">{T.t("tasks.timelineNote", { from: short(days[0]!), to: short(days[days.length - 1]!) })}</span>
        <Link to="/gantt" search={{ station: "" }} className="ms-auto text-sm font-semibold text-action-ink hover:underline">
          {T.t("tasks.ganttLink")}
        </Link>
      </div>
      {!lines.length ? (
        <Empty text={T.t("tasks.noneDated")} />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-card">
          <div className="flex" style={{ minWidth: width + 220 }}>
            <div className="w-[220px] shrink-0 border-e border-line">
              <div className="h-10 border-b border-line" />
              {layout.map((g) => (
                <div key={g.label}>
                  <div className="flex items-center bg-paper/70 px-3 text-xs font-semibold text-muted" style={{ height: ROW_H }}>
                    {g.label ? T.server(g.label) : T.t("tasks.unassigned")}
                  </div>
                  {g.items.map(({ t }) => (
                    <div key={t.id} className="flex items-center truncate border-t border-line/60 px-3 text-sm text-title" style={{ height: ROW_H }}>
                      <span className="truncate">{t.title}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div className="relative" style={{ width }}>
              <div className="flex h-10 border-b border-line">
                {days.map((d) => {
                  const off = !isBusinessDay(new Date(`${d}T12:00:00`));
                  return (
                    <div key={d} className={`grid shrink-0 place-items-center border-s border-line/50 text-[11px] ${d === today ? "font-bold text-action-ink" : off ? "text-muted/60" : "text-muted"}`} style={{ width: DAY_W }}>
                      {short(d)}
                    </div>
                  );
                })}
              </div>
              <div className="relative" style={{ height }}>
                {days.map((d, i) =>
                  !isBusinessDay(new Date(`${d}T12:00:00`)) ? <div key={d} className="absolute inset-y-0 bg-paper" style={{ insetInlineStart: i * DAY_W, width: DAY_W }} aria-hidden /> : null,
                )}
                {idx(today) >= 0 ? <div className="absolute inset-y-0 w-0.5 bg-action" style={{ insetInlineStart: idx(today) * DAY_W + DAY_W / 2 }} aria-hidden /> : null}
                {lines.map((t) => {
                  const s = span(t);
                  const barW = (s.end - s.start + 1) * DAY_W - 6;
                  const label = `${t.woNo ? `${t.woNo} · ` : ""}${t.title}`;
                  // בר קצר: הכיתוב אחרי הבר (בעברית — משמאל לו), לא חתוך בתוכו
                  const outside = barW < 140;
                  return (
                    <div key={t.id}>
                    <button
                      type="button"
                      aria-label={label}
                      onClick={() => onOpen(t)}
                      title={`${t.title} · ${T.server(statusLabel(t.status))} · ${T.server(t.assigneeLabel)}${t.dueDate ? ` ${T.t("tasks.due", { date: short(t.dueDate) })}` : ""}`}
                      className={`absolute flex items-center gap-1 overflow-hidden rounded-full border px-2.5 text-xs font-semibold ${BAR[t.status]} ${t.remind.due ? "ring-2 ring-late-ink/40" : ""}`}
                      style={{ top: rowOf.get(t.id)! * ROW_H + 8, height: ROW_H - 16, insetInlineStart: s.start * DAY_W + 3, width: barW }}
                    >
                      {outside ? null : <span className="truncate">{label}</span>}
                    </button>
                    {outside ? (
                      <span className="pointer-events-none absolute truncate text-xs font-medium text-ink" style={{ top: rowOf.get(t.id)! * ROW_H + 14, insetInlineStart: (s.end + 1) * DAY_W + 6, maxWidth: 260 }}>
                        {label}
                      </span>
                    ) : null}
                    </div>
                  );
                })}
                <svg className="pointer-events-none absolute inset-0" width={width} height={height} aria-hidden>
                  {arrows.map((a) => (
                    <path key={a.id} d={a.d} fill="none" stroke="#98a2b3" strokeWidth="1.5" strokeDasharray="4 3" />
                  ))}
                </svg>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── כללים

function Rules({ centers, onInfo, onError }: { centers: { id: string; name: string }[]; onInfo: (t: string) => void; onError: (t: string) => void }) {
  const [rules, setRules] = useState<TaskRule[]>([]);
  const blank = { centerId: "", title: "פקע {wo} נכנסה ל{station} — ", assigneeRole: "production", dueWorkdays: 1, remindDaysBefore: 0, priority: "normal" as const, active: true };
  const [form, setForm] = useState<Omit<TaskRule, "id"> & { id?: string }>(blank);
  const load = () => void listTaskRules().then((r) => (r.ok ? setRules(r.data) : onError(r.error)));
  useEffect(load, []);
  async function save(rule: Omit<TaskRule, "id"> & { id?: string }, done: string) {
    const res = await saveTaskRule({ data: rule });
    if (!res.ok) return onError(res.error);
    onInfo(done);
    setForm(blank);
    load();
  }
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <section className="grid content-start gap-2">
        <h3 className="text-xs font-semibold tracking-wide text-muted">כשפקע נכנסת לתחנה ← נוצרת משימה (פעם אחת לכל פקע)</h3>
        {rules.length ? (
          rules.map((r) => (
            <article key={r.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-card px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-title">
                  {centerName(r.centerId)} ← {r.title}
                </p>
                <p className="mt-1 text-[13px] text-muted">
                  {assigneeLabel(r.assigneeRole, centerName)} · יעד {r.dueWorkdays ? `${r.dueWorkdays} ימי עבודה` : "באותו יום"} · תזכורת {r.remindDaysBefore ? `${r.remindDaysBefore} ימי עבודה לפני` : "ביום היעד"} · {priorityLabel(r.priority)}
                </p>
              </div>
              <button type="button" className={`rounded-full px-3 py-1 text-xs font-semibold ${r.active ? "bg-run text-run-ink" : "bg-wait text-muted"}`} onClick={() => void save({ ...r, active: !r.active }, r.active ? "הכלל הושבת" : "הכלל הופעל")}>
                {r.active ? "פעיל" : "מושבת"}
              </button>
              <button type="button" className="text-sm font-semibold text-action-ink" onClick={() => setForm(r)}>
                עריכה
              </button>
            </article>
          ))
        ) : (
          <Empty text="אין כללים. הוסיפו כלל מימין" />
        )}
      </section>
      <section className="grid content-start gap-3 rounded-xl border border-line bg-card p-4" aria-label="כלל חדש">
        <h3 className="font-semibold text-title">{form.id ? "עריכת כלל" : "כלל חדש"}</h3>
        <Field label="כשפקע נכנסת לתחנה">
          <select className={INPUT} value={form.centerId} onChange={(e) => setForm({ ...form, centerId: e.target.value })}>
            <option value="">בחרו תחנה</option>
            {centers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="כותרת המשימה ({wo} פקע · {customer} לקוח · {station} תחנה)">
          <input className={INPUT} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </Field>
        <Field label="לתפקיד">
          <AssigneeSelect value={form.assigneeRole} centers={centers} onChange={(v) => setForm({ ...form, assigneeRole: v })} />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="יעד (ימי עבודה)">
            <input className={INPUT} inputMode="numeric" value={form.dueWorkdays} onChange={(e) => setForm({ ...form, dueWorkdays: Number(e.target.value) || 0 })} />
          </Field>
          <Field label="תזכורת (ימי עבודה לפני)">
            <input className={INPUT} inputMode="numeric" value={form.remindDaysBefore} onChange={(e) => setForm({ ...form, remindDaysBefore: Number(e.target.value) || 0 })} />
          </Field>
        </div>
        <div className="flex gap-2">
          <BarButton onClick={() => void save(form, form.id ? "הכלל עודכן" : "הכלל נוסף — משימות ייווצרו לפקעות שבתחנה")}>{form.id ? "שמירת הכלל" : "הוספת כלל"}</BarButton>
          {form.id ? (
            <BarButton tone="ghost" onClick={() => setForm(blank)}>
              ביטול
            </BarButton>
          ) : null}
        </div>
      </section>
    </div>
  );
}

// ───────────────────────── משימה חדשה / עריכה

const INPUT = "h-10 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="grid gap-1 text-[13px] font-medium text-muted">
      {label}
      {children}
    </label>
  );
}

function AssigneeSelect({ value, centers, onChange, meId }: { value: string; centers: { id: string; name: string }[]; onChange: (v: string) => void; meId?: string }) {
  return (
    <select className={INPUT} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">בחרו אחראי</option>
      {meId ? <option value={`user:${meId}`}>אני</option> : null}
      <optgroup label="תפקיד">
        {Object.entries(ROLE_NAMES).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
        <option value={ADMIN_PRODUCTION}>{ADMIN_PRODUCTION_LABEL}</option>
      </optgroup>
      <optgroup label="עובדי תחנה">
        {centers.map((c) => (
          <option key={c.id} value={`center:${c.id}`}>
            עובדי {c.name}
          </option>
        ))}
      </optgroup>
    </select>
  );
}

function TaskDialog({ task, tasks, centers, meId, onClose, onSaved }: { task: Partial<TaskCard>; tasks: TaskCard[]; centers: { id: string; name: string }[]; meId: string; onClose: () => void; onSaved: (t: string) => void }) {
  const [f, setF] = useState({
    title: task.title ?? "",
    description: task.description ?? "",
    status: (task.status ?? "todo") as TaskStatus,
    priority: task.priority ?? "normal",
    assignee: task.assigneeUserId ? `user:${task.assigneeUserId}` : (task.assigneeRole ?? ""),
    woNo: task.woNo ?? "",
    centerId: task.centerId ?? "",
    startDate: task.startDate ?? "",
    dueDate: task.dueDate ?? "",
    dependsOn: task.dependsOn ?? "",
    remindDaysBefore: task.reminder?.daysBefore === null || task.reminder?.daysBefore === undefined ? "" : String(task.reminder.daysBefore),
    onEnterStation: task.reminder?.onEnterStation ?? "",
    onStatusChange: task.reminder?.onStatusChange ?? false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (patch: Partial<typeof f>) => setF((cur) => ({ ...cur, ...patch }));
  async function save() {
    setBusy(true);
    const user = f.assignee.startsWith("user:") ? f.assignee.slice(5) : "";
    const res = await saveTask({
      data: {
        id: task.id ?? "",
        title: f.title,
        description: f.description,
        status: f.status,
        priority: f.priority,
        assigneeRole: user ? "" : f.assignee,
        assigneeUserId: user,
        woNo: f.woNo,
        centerId: f.centerId,
        startDate: f.startDate,
        dueDate: f.dueDate,
        dependsOn: f.dependsOn,
        remindDaysBefore: f.remindDaysBefore === "" ? null : Number(f.remindDaysBefore),
        onEnterStation: f.onEnterStation,
        onStatusChange: f.onStatusChange,
      },
    });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onSaved(task.id ? "המשימה עודכנה" : "המשימה נוצרה");
  }
  async function remove() {
    if (!task.id) return;
    setBusy(true);
    const res = await deleteTask({ data: task.id });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onSaved("המשימה נמחקה");
  }
  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-auto bg-ink/30 p-4" role="dialog" aria-label={task.id ? "עריכת משימה" : "משימה חדשה"}>
      <div className="grid w-full max-w-xl gap-4 rounded-2xl border border-line bg-card p-5 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-lg font-bold text-title">
            <ListTodo className="size-5 text-muted" aria-hidden />
            {task.id ? "עריכת משימה" : "משימה חדשה"}
          </h2>
          <button type="button" aria-label="סגירה" className="grid size-9 place-items-center rounded-lg text-muted hover:bg-paper" onClick={onClose}>
            <X className="size-5" />
          </button>
        </div>
        <Field label="כותרת">
          <input className={INPUT} value={f.title} onChange={(e) => set({ title: e.target.value })} autoFocus />
        </Field>
        <Field label="פירוט">
          <textarea className="min-h-20 w-full rounded-lg border border-line bg-card px-3 py-2 text-sm text-ink" value={f.description} onChange={(e) => set({ description: e.target.value })} />
        </Field>
        {task.adminNote ? <p className="rounded-lg bg-action-tint px-3 py-2 text-sm text-title">{task.adminNote}</p> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="אחראי">
            <AssigneeSelect value={f.assignee} centers={centers} meId={meId} onChange={(v) => set({ assignee: v })} />
          </Field>
          <Field label="פקע (מספר)">
            <input className={INPUT} dir="ltr" value={f.woNo} onChange={(e) => set({ woNo: e.target.value })} placeholder="לא חובה" />
          </Field>
          <Field label="התחלה">
            <DateInput className={INPUT} value={f.startDate} onChange={(e) => set({ startDate: e.target.value })} />
          </Field>
          <Field label="יעד">
            <DateInput className={INPUT} value={f.dueDate} onChange={(e) => set({ dueDate: e.target.value })} />
          </Field>
          <Field label="תחנה">
            <select className={INPUT} value={f.centerId} onChange={(e) => set({ centerId: e.target.value })}>
              <option value="">—</option>
              {centers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="עדיפות">
            <select className={INPUT} value={f.priority} onChange={(e) => set({ priority: e.target.value as typeof f.priority })}>
              {TASK_PRIORITY.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="אחרי משימה (תלות)">
            <select className={INPUT} value={f.dependsOn} onChange={(e) => set({ dependsOn: e.target.value })}>
              <option value="">—</option>
              {tasks
                .filter((t) => t.id !== task.id)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="סטטוס">
            <select className={INPUT} value={f.status} onChange={(e) => set({ status: e.target.value as TaskStatus })}>
              {TASK_STATUS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <fieldset className="grid gap-2 rounded-xl border border-line p-3">
          <legend className="px-1 text-[13px] font-semibold text-title">תזכורת</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="ימי עבודה לפני היעד">
              <input className={INPUT} inputMode="numeric" value={f.remindDaysBefore} onChange={(e) => set({ remindDaysBefore: e.target.value.replace(/\D/g, "") })} placeholder="בלי" />
            </Field>
            <Field label="כשהפקע נכנסת לתחנה">
              <select className={INPUT} value={f.onEnterStation} onChange={(e) => set({ onEnterStation: e.target.value })}>
                <option value="">—</option>
                {centers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <label className="inline-flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={f.onStatusChange} onChange={(e) => set({ onStatusChange: e.target.checked })} />
            להודיע לי כשמישהו משנה סטטוס
          </label>
        </fieldset>
        {error ? <p className="text-sm font-semibold text-late-ink">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          <BarButton disabled={busy || !f.title.trim()} onClick={() => void save()}>
            {task.id ? "שמירה" : "יצירת משימה"}
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={onClose}>
            ביטול
          </BarButton>
          {task.id ? (
            <button type="button" className="ms-auto text-sm font-semibold text-late-ink" disabled={busy} onClick={() => void remove()}>
              מחיקה
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── תאריכים

function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T12:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** תחילת השבוע (ראשון) */
function mondayLike(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00`);
  return addDays(ymd, -d.getDay());
}
