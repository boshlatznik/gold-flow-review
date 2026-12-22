import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronDown, ChevronLeft, Link2, ListTodo, Lock, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { releaseWork } from "@/lib/mes/api";
import { heDate, heNum } from "@/lib/mes/catalog";
import { DUE_WAITING_TEXT } from "@/lib/mes/rules/due-waiting";
import { loadGantt, savePlan, type GanttBar, type GanttBoard } from "@/modules/gantt/api";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { minutesText } from "@/lib/mes/rules/stall";
import {
  calDays,
  gapText,
  PLAN_STATE_LABEL,
  planEditError,
  planNeedsReason,
  pushedBy,
  shiftWorkdays,
  snapWorkday,
  workdayGap,
  type GanttRange,
  type PlanState,
} from "@/lib/mes/rules/gantt";
import { DateInput } from "@/components/date-input";
import { ymdShort } from "@/lib/mes/rules/dates";

// הכתובת: src/routes/_app/gantt.tsx (רק הכתובת של המסך, ו־?station=). המסך נפתח רק כשהמודול gantt פעיל במפעל (rules/roles canOpen)

/** רוחב יום על הציר לפי התצוגה */
const DAY_W: Record<GanttRange, number> = { week: 76, "14": 54, month: 34 };
const RANGE_LABEL: Record<GanttRange, string> = { week: "שבוע", "14": "14 יום", month: "חודש" };
const WEEKDAY = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];

const STATE_CLASS: Record<PlanState, string> = {
  ok: "border-run-ink/25 bg-run text-run-ink",
  risk: "border-risk-ink/40 bg-risk text-risk-ink",
  late: "border-late-ink/40 bg-late text-late-ink",
  pending: "border-line bg-wait text-muted",
};
/** נקודת סטטוס בתחילת הבר */
const STATE_DOT: Record<PlanState, string> = { ok: "bg-run-ink", risk: "bg-risk-ink", late: "bg-late-ink", pending: "bg-muted/60" };
/** הזזה שעוד לא נשמרה: מוצגת על הלוח ובכרטיס, ומתבטלת עד השמירה */
type Draft = { woId: string; start: string; end: string; reason: string; note: string };

type Drag = { woId: string; mode: "move" | "end"; x: number; start: string; end: string; moved: boolean };

function short(ymd: string): string {
  return ymd ? `${ymdShort(ymd)}` : "";
}

export function GanttPage() {
  const [range, setRange] = useState<GanttRange>("week");
  const { station: only = "" } = useSearch({ from: "/_app/gantt" });
  const navigate = useNavigate({ from: "/gantt" });
  const [board, setBoard] = useState<GanttBoard | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [cardId, setCardId] = useState("");
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const todayCell = useRef<HTMLDivElement>(null);

  const load = useCallback(async (next: GanttRange) => {
    const res = await loadGantt({ data: next });
    if (!res.ok) setError(res.error);
    else {
      setBoard(res.data);
      setError("");
    }
  }, []);

  useEffect(() => {
    void load(range);
  }, [load, range]);

  // קו היום בפריים: בטעינה ובהחלפת תצוגה גוללים אליו
  useEffect(() => {
    todayCell.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [board?.range, board?.today]);

  const days = useMemo(() => board?.days ?? [], [board]);
  const [boxW, setBoxW] = useState(0);
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [board]);
  // רוחב יום: לפחות הרוחב של התצוגה, ומתמתח למלא את הלוח
  const labelW = boxW && boxW < 520 ? 116 : 190;
  const dayW = Math.max(DAY_W[range], days.length ? Math.floor((boxW - 2 - labelW) / days.length) : 0);
  useEffect(() => {
    todayCell.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [labelW]);
  const today = board?.today ?? "";
  const todayWork = today ? snapWorkday(today, isBusinessDay) : "";
  const all = useMemo(() => [...(board?.bars ?? []), ...(board?.pending ?? [])], [board]);
  const byId = useMemo(() => {
    const map = new Map<string, GanttBar>();
    for (const bar of all) map.set(bar.woId, bar);
    return map;
  }, [all]);
  const card = cardId ? byId.get(cardId) ?? null : null;

  /** מקום של תאריך על הציר (ימי עבודה בלבד). מחוץ לחלון — נצמד לקצה */
  const indexOf = useCallback(
    (ymd: string) => {
      if (!days.length) return 0;
      const at = days.findIndex((d) => d >= ymd);
      return at < 0 ? days.length : at;
    },
    [days],
  );

  const spanOf = (bar: GanttBar) => {
    const d = draft && draft.woId === bar.woId ? draft : null;
    const start = d ? d.start : bar.planStart;
    const end = d ? d.end : bar.planEnd;
    const from = Math.min(indexOf(start), days.length - 1);
    const to = end > (days[days.length - 1] ?? "") ? days.length - 1 : Math.max(from, indexOf(end) - (days.includes(end) ? 0 : 1));
    return { start, end, from: Math.max(0, from), to, cutStart: start < (days[0] ?? ""), cutEnd: end > (days[days.length - 1] ?? "") };
  };

  function openCard(woId: string, el: Element | null) {
    if (draft && draft.woId !== woId) setDraft(null);
    setCardId(woId);
    setAnchor(el ? el.getBoundingClientRect() : null);
    setInfo("");
  }

  /* ───── גרירה: כל הפס שומר משך, הקצה משנה רק סיום ───── */
  function beginDrag(e: React.PointerEvent, bar: GanttBar, mode: "move" | "end") {
    if (bar.status !== "released" && bar.status !== "held") return;
    if (bar.status === "held" && bar.parentId) return;
    // באצבע: גלילה על הפס גוללת את הלוח, לא מזיזה את הפקע (החלקה לגלילה יצרה שינוי שאיש לא התכוון אליו).
    // שינוי סיום באצבע — מהידית בקצה הפס, או מהתאריכים בכרטיס
    if (e.pointerType === "touch" && mode === "move") return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const base = draft && draft.woId === bar.woId ? draft : null;
    setDrag({ woId: bar.woId, mode, x: e.clientX, start: base?.start ?? bar.planStart, end: base?.end ?? bar.planEnd, moved: false });
  }

  function moveDrag(e: React.PointerEvent) {
    if (!drag) return;
    const bar = byId.get(drag.woId);
    if (!bar) return;
    // RTL: הזמן זורם שמאלה. גרירה שמאלה = מאוחר יותר
    const delta = Math.round((drag.x - e.clientX) / dayW);
    if (!delta && !drag.moved) return;
    let mode = drag.mode;
    // התחלה נעולה (נכנסה לתחנה, או שההתחלה כבר בעבר): גרירת הפס מזיזה רק את הסיום
    if (mode === "move" && (bar.startLocked || drag.start < todayWork)) mode = "end";
    let start = drag.start;
    let end = drag.end;
    if (mode === "move") {
      // אותו משך; ההתחלה לא נכנסת לעבר
      let step = delta;
      if (shiftWorkdays(drag.start, step, isBusinessDay) < todayWork) step = workdayGap(drag.start, todayWork, isBusinessDay);
      start = shiftWorkdays(drag.start, step, isBusinessDay);
      end = shiftWorkdays(drag.end, step, isBusinessDay);
    } else {
      end = shiftWorkdays(drag.end, delta, isBusinessDay);
      const floor = start > todayWork ? start : todayWork;
      if (end < floor) end = floor;
    }
    setDrag({ ...drag, moved: true });
    setDraft((cur) => ({ woId: bar.woId, start, end, reason: cur?.woId === bar.woId ? cur.reason : "", note: cur?.woId === bar.woId ? cur.note : "" }));
  }

  function endDrag(e: React.PointerEvent) {
    if (!drag) return;
    const moved = drag.moved;
    const woId = drag.woId;
    setDrag(null);
    if (moved) openCard(woId, (e.currentTarget as Element).closest("[data-bar]"));
  }

  async function save() {
    if (!draft || !card) return;
    setBusy(true);
    const res = await savePlan({ data: { woId: draft.woId, start: draft.start, end: draft.end, reason: draft.reason, note: draft.note } });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDraft(null);
    setError("");
    setInfo(`נשמר: פקע ${card.woNo} · ${heDate(res.data.planStart)} עד ${heDate(res.data.planEnd)}`);
    await load(range);
  }

  async function release(bar: GanttBar) {
    if (!window.confirm(`לשחרר את פקע ${bar.woNo} לרצפה? זו פעולת השחרור הקיימת.`)) return;
    setBusy(true);
    const res = await releaseWork({ data: [bar.woId] });
    setBusy(false);
    if (!res.ok) {
      setError(`${res.error}. אפשר להשלים במסך שחרור פקע`);
      return;
    }
    setInfo(`פקע ${bar.woNo} שוחררה לרצפה`);
    await load(range);
  }

  const allGroups = useMemo(() => {
    if (!board) return [];
    return board.stations.map((station) => ({
      ...station,
      bars: board.bars.filter((bar) => (bar.stationId || "none") === station.id).sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999") || a.woNo.localeCompare(b.woNo)),
    }));
  }, [board]);
  const groups = only ? allGroups.filter((g) => g.id === only) : allGroups;

  const width = labelW + days.length * dayW;
  const todayIdx = todayWork ? indexOf(todayWork) : -1;

  return (
    <Shell
      title="גאנט ייצור"
      backTo="/floor"
      hint="מה רץ, מה מאחר, ומה יזוז אם מזיזים פקע. גוררים פס כדי להזיז, את הקצה כדי לשנות רק סיום."
      actions={
        <div className="grid grid-cols-3 gap-2 sm:flex">
          {(["week", "14", "month"] as GanttRange[]).map((r) => (
            <BarButton key={r} tone={r === range ? "deep" : "ghost"} onClick={() => setRange(r)}>
              {RANGE_LABEL[r]}
            </BarButton>
          ))}
        </div>
      }
    >
      <div className="flex flex-1 flex-col gap-3 p-3">
        <Legend />
        {allGroups.length > 1 ? (
          <nav className="flex gap-1.5 overflow-x-auto pb-1" aria-label="תחנה">
            {[{ id: "", name: "כל התחנות", n: board?.bars.length ?? 0 }, ...allGroups.map((g) => ({ id: g.id, name: g.name, n: g.bars.length }))].map((g) => (
              <button
                key={g.id || "all"}
                type="button"
                aria-pressed={only === g.id}
                onClick={() => void navigate({ search: { station: g.id }, replace: true })}
                className={`shrink-0 rounded-full border px-3 py-1.5 text-sm ${only === g.id ? "border-header bg-header font-semibold text-card" : "border-line bg-card hover:bg-paper"}`}
              >
                {g.name} <span className={only === g.id ? "" : "text-muted"}>{g.n}</span>
              </button>
            ))}
          </nav>
        ) : null}
        <Note text={error || info} />
        <div className="flex flex-col gap-3 lg:flex-row">
          <div
            ref={scroller}
            className="relative min-w-0 flex-1 overflow-x-auto rounded-xl border border-line bg-card"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              const id = e.dataTransfer.getData("text/wo");
              const bar = id ? byId.get(id) : null;
              if (bar && bar.status === "draft") void release(bar);
            }}
          >
            {!board ? <p className="p-4 text-sm text-muted">טוען…</p> : null}
            {board ? (
              <div style={{ width }} className="relative select-none" onPointerMove={moveDrag} onPointerUp={endDrag}>
                {/* כותרת הימים */}
                <div className="sticky top-0 z-20 flex border-b border-line bg-wait text-xs">
                  <div className="sticky right-0 z-30 shrink-0 border-l border-line bg-wait px-2 py-2 font-semibold" style={{ width: labelW }}>
                    תחנה · פקע
                  </div>
                  {days.map((d, i) => (
                    <div
                      key={d}
                      ref={d === todayWork ? todayCell : undefined}
                      className={`shrink-0 border-l border-line/60 py-1 text-center ${d === todayWork ? "bg-action text-title font-semibold" : ""} ${i > 0 && calDays(days[i - 1]!, d) > 1 ? "border-r-2 border-r-muted/40" : ""}`}
                      style={{ width: dayW }}
                      title={heDate(d)}
                    >
                      <div className="font-semibold">{short(d)}</div>
                      <div className={d === todayWork ? "" : "text-muted"}>{WEEKDAY[new Date(`${d}T12:00:00`).getDay()]}</div>
                    </div>
                  ))}
                </div>
                {/* קו היום */}
                {todayIdx >= 0 && todayIdx < days.length ? (
                  <div className="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 bg-action" style={{ right: labelW + todayIdx * dayW + dayW / 2 }} aria-hidden />
                ) : null}
                {groups.length === 0 ? <p className="p-4 text-sm text-muted">אין פקעות משוחררות על הציר.</p> : null}
                {groups.map((group) => (
                  <div key={group.id}>
                    <div className="sticky right-0 flex border-b border-line bg-paper text-sm font-bold">
                      <div className="sticky right-0 px-2 py-1.5">
                        {group.name} <span className="font-normal text-muted">· {group.bars.length}</span>
                      </div>
                    </div>
                    {group.bars.map((bar) => (
                      <BarRow
                        key={bar.woId}
                        bar={bar}
                        labelW={labelW}
                        dayW={dayW}
                        days={days}
                        span={spanOf(bar)}
                        indexOf={indexOf}
                        editing={draft?.woId === bar.woId}
                        selected={cardId === bar.woId}
                        expanded={Boolean(open[bar.woId])}
                        onToggle={() => setOpen((cur) => ({ ...cur, [bar.woId]: !cur[bar.woId] }))}
                        onOpen={(el, id) => openCard(id ?? bar.woId, el)}
                        onDragStart={beginDrag}
                      />
                    ))}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          <Pending bars={board?.pending ?? []} onOpen={(bar, el) => openCard(bar.woId, el)} />
        </div>
        {board?.stallTable.length ? (
          <details className="rounded-lg border border-line bg-card p-3 text-sm">
            <summary className="cursor-pointer font-semibold">כמה זמן סביר בלי משטח חדש, לכל תחנה</summary>
            <p className="mt-1 text-xs text-muted">נלמד מהריצות של חצי השנה האחרונה (אחוזון 90) ומתעדכן בכל טעינה. מעל זה הפקע מסומנת בסיכון.</p>
            <table className="mt-2 w-full max-w-lg text-right">
              <thead>
                <tr>
                  <th className="px-2 py-1">תחנה</th>
                  <th className="px-2 py-1">עבודה קלה</th>
                  <th className="px-2 py-1">עבודה קשה</th>
                </tr>
              </thead>
              <tbody>
                {board.stallTable.map((row) => (
                  <tr key={row.centerId} className="border-t border-line">
                    <td className="px-2 py-1 font-semibold">{row.name}</td>
                    <td className="px-2 py-1">{row.easy ? `${minutesText(row.easy.minutes)} · ${heNum(row.easy.samples)} מדידות` : "עוד אין מספיק נתונים"}</td>
                    <td className="px-2 py-1">{row.hard ? `${minutesText(row.hard.minutes)} · ${heNum(row.hard.samples)} מדידות` : "עוד אין מספיק נתונים"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        ) : null}
        {board?.assumptions.length ? (
          <details className="rounded-lg border border-line bg-card p-3 text-sm">
            <summary className="cursor-pointer font-semibold">הנחות בחישוב ({board.assumptions.length})</summary>
            <ul className="mt-2 list-disc ps-5 text-muted">
              {board.assumptions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
      {card ? (
        <Card
          bar={card}
          anchor={anchor}
          draft={draft?.woId === card.woId ? draft : null}
          today={today}
          todayWork={todayWork}
          reasons={board?.reasons ?? []}
          others={(board?.bars ?? []).filter((b) => (b.stationId || "none") === (card.stationId || "none"))}
          byId={byId}
          busy={busy}
          onClose={() => {
            setCardId("");
            setDraft(null);
          }}
          onOpenChild={(id) => openCard(id, null)}
          onDraft={setDraft}
          onCancel={() => setDraft(null)}
          onSave={() => void save()}
          onRelease={(bar) => void release(bar)}
        />
      ) : null}
    </Shell>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-line bg-card px-3 py-2 text-sm" aria-label="מקרא">
      {(["ok", "risk", "late", "pending"] as PlanState[]).map((s) => (
        <span key={s} className="inline-flex items-center gap-1.5">
          <span className={`inline-block h-3 w-5 rounded border ${STATE_CLASS[s]}`} />
          {PLAN_STATE_LABEL[s]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5 text-muted">
        <span className="inline-block h-3 w-0.5 bg-ink" /> נדרש ללקוח
      </span>
      <span className="inline-flex items-center gap-1.5 text-muted">
        <Link2 className="size-3.5" /> קומבינציה
      </span>
    </div>
  );
}

function BarRow({
  bar,
  labelW,
  dayW,
  days,
  span,
  indexOf,
  editing,
  selected,
  expanded,
  onToggle,
  onOpen,
  onDragStart,
}: {
  bar: GanttBar;
  labelW: number;
  dayW: number;
  days: string[];
  span: { start: string; end: string; from: number; to: number; cutStart: boolean; cutEnd: boolean };
  indexOf: (ymd: string) => number;
  editing: boolean;
  selected: boolean;
  expanded: boolean;
  onToggle: () => void;
  onOpen: (el: Element | null, id?: string) => void;
  onDragStart: (e: React.PointerEvent, bar: GanttBar, mode: "move" | "end") => void;
}) {
  const combo = bar.sheetUps > 0;
  const movable = bar.status === "released" || (bar.status === "held" && !bar.parentId);
  const right = labelW + span.from * dayW + 2;
  const w = Math.max(dayW - 4, (span.to - span.from + 1) * dayW - 4);
  const dueIn = bar.due && bar.due >= (days[0] ?? "") && bar.due <= (days[days.length - 1] ?? "");
  const dueAt = dueIn ? labelW + indexOf(bar.due) * dayW + (days.includes(bar.due) ? dayW - 2 : -2) : -1;
  const actualIn = bar.actualEnd && bar.actualEnd > span.end;
  const gap = gapText(bar.gap);
  return (
    <>
      <div className="relative flex h-12 border-b border-line/70">
        <div className="sticky right-0 z-10 flex shrink-0 items-center gap-1 border-l border-line bg-card px-2" style={{ width: labelW }}>
          {combo ? (
            <button type="button" className="text-muted" onClick={onToggle} aria-label={expanded ? "סגור את הבנים" : "פתח את הבנים"}>
              {expanded ? <ChevronDown className="size-4" /> : <ChevronLeft className="size-4" />}
            </button>
          ) : null}
          <button type="button" className="min-w-0 text-right" onClick={(e) => onOpen(e.currentTarget)}>
            <span className="block truncate text-sm font-semibold">
              {bar.woNo}
              {combo && bar.combCode ? <span className="font-normal text-muted"> · {bar.combCode}</span> : null}
            </span>
            <span className="block truncate text-xs text-muted">
              {short(span.start)}–{short(span.end)} · {bar.dueWaiting ? DUE_WAITING_TEXT : `נדרש ${short(bar.due) || "—"}`}
            </span>
          </button>
        </div>
        <div
          data-bar
          role="button"
          tabIndex={0}
          title={`${bar.woNo} · התחלה ${heDate(span.start)} · סיום ${heDate(span.end)} · ${bar.dueWaiting ? DUE_WAITING_TEXT : `נדרש ${bar.due ? heDate(bar.due) : "—"}`}`}
          className={`absolute top-2 flex h-8 items-center gap-1.5 overflow-hidden rounded-full border px-2.5 text-xs font-semibold shadow-[0_1px_2px_rgba(16,24,40,0.05)] ${STATE_CLASS[bar.state]} ${
            editing ? "border-2 border-dashed" : ""
          } ${selected ? "ring-2 ring-action" : ""} ${movable ? "cursor-grab active:cursor-grabbing" : ""} ${bar.status === "done" ? "opacity-70" : ""}`}
          style={{ right, width: w, touchAction: "pan-x pan-y" }}
          onPointerDown={(e) => (movable ? onDragStart(e, bar, "move") : undefined)}
          onClick={(e) => onOpen(e.currentTarget)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onOpen(e.currentTarget);
          }}
        >
          {span.cutStart ? <span aria-hidden>›</span> : null}
          <span className={`size-1.5 shrink-0 rounded-full ${STATE_DOT[bar.state]}`} aria-hidden />
          {bar.startLocked && bar.status !== "done" ? <Lock className="size-3 shrink-0" aria-label="ההתחלה נעולה" /> : null}
          {combo ? <Link2 className="size-3.5 shrink-0" aria-label={`קומבינציה, ${bar.children.length} בנים`} /> : null}
          <span className="truncate">{bar.status === "done" ? "הסתיימה" : bar.stationName || "—"}</span>
          {bar.stall ? <span className="shrink-0 rounded-full bg-card/80 px-1.5">תקועה {minutesText(bar.stall.minutes)}</span> : null}
          {bar.tasks?.open ? (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-card/90 px-1.5 text-title" title={`${bar.tasks.open} משימות פתוחות · ${bar.tasks.roles.join(", ")}`}>
              <ListTodo className="size-3" aria-hidden />
              {bar.tasks.open}
              {bar.tasks.roles[0] ? <span className="font-normal text-muted">· {bar.tasks.roles[0]}</span> : null}
            </span>
          ) : null}
          {gap ? <span className="ms-auto shrink-0 rounded-full bg-card/80 px-1.5">{gap}</span> : null}
          {span.cutEnd ? <span aria-hidden>‹</span> : null}
          {movable ? (
            <span
              className="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-ink/10"
              onPointerDown={(e) => onDragStart(e, bar, "end")}
              aria-label="משיכת הקצה: שינוי הסיום בלבד"
            />
          ) : null}
        </div>
        {actualIn ? (
          <div
            className="absolute top-3 h-6 rounded-l-md border border-dashed border-late-ink bg-late/60 px-1 text-[10px] text-late-ink"
            style={{ right: right + w, width: Math.max(dayW / 2, (indexOf(bar.actualEnd) - span.to) * dayW) }}
            title={`סיום בפועל ${heDate(bar.actualEnd)}`}
          >
            בפועל
          </div>
        ) : null}
        {dueAt >= 0 ? (
          <div className="pointer-events-none absolute top-0.5 bottom-0.5 z-[5] w-0.5 bg-ink" style={{ right: dueAt }} title={`נדרש ${heDate(bar.due)}`}>
            <span className="absolute -top-0.5 -right-1 size-2.5 rotate-45 bg-ink" />
          </div>
        ) : null}
      </div>
      {combo && expanded
        ? bar.children.map((child) => (
            <div key={child.woId || child.itemCode} className="relative flex h-8 border-b border-line/50 bg-paper/60">
              <div className="sticky right-0 z-10 flex shrink-0 items-center gap-1 border-l border-line bg-paper px-2 ps-6 text-xs" style={{ width: labelW }}>
                <button type="button" className="truncate text-right" onClick={(e) => onOpen(e.currentTarget, child.woId)} disabled={!child.woId}>
                  ↳ {child.woNo}{child.ups > 0 ? ` · ${child.ups} בגיליון` : ""}
                </button>
              </div>
              <div
                className={`absolute top-2 h-4 rounded-sm border opacity-60 ${STATE_CLASS[bar.state]}`}
                style={{ right, width: w }}
                title={`${child.woNo} נוסעת עם הקומבינציה ${bar.woNo} עד הפיצול`}
              />
            </div>
          ))
        : null}
    </>
  );
}

function Pending({ bars, onOpen }: { bars: GanttBar[]; onOpen: (bar: GanttBar, el: Element) => void }) {
  return (
    <aside className="w-full shrink-0 rounded-xl border border-line bg-card p-2 lg:w-60">
      <h2 className="px-1 text-sm font-bold">
        ממתינות <span className="font-normal text-muted">· {bars.length}</span>
      </h2>
      <p className="px-1 text-xs text-muted">לא שוחררו. גוררים ללוח או פותחים — השחרור הוא פעולת השחרור הקיימת.</p>
      <ul className="mt-2 grid max-h-[60vh] gap-1 overflow-auto">
        {bars.map((bar) => (
          <li key={bar.woId}>
            <button
              type="button"
              draggable
              onDragStart={(e) => e.dataTransfer.setData("text/wo", bar.woId)}
              onClick={(e) => onOpen(bar, e.currentTarget)}
              className={`w-full rounded-md border px-2 py-1.5 text-right text-xs ${STATE_CLASS.pending}`}
            >
              <span className="block font-semibold text-ink">
                {bar.woNo}
                {bar.sheetUps > 0 ? <Link2 className="ms-1 inline size-3" /> : null}
              </span>
              <span className="block truncate">{bar.customer}</span>
              <span className="block">{bar.dueWaiting ? DUE_WAITING_TEXT : `נדרש ${bar.due ? heDate(bar.due) : "—"}`}</span>
            </button>
          </li>
        ))}
        {bars.length === 0 ? <li className="px-1 text-xs text-muted">אין.</li> : null}
      </ul>
    </aside>
  );
}

function Card({
  bar,
  anchor,
  draft,
  today,
  todayWork,
  reasons,
  others,
  byId,
  busy,
  onClose,
  onOpenChild,
  onDraft,
  onCancel,
  onSave,
  onRelease,
}: {
  bar: GanttBar;
  anchor: DOMRect | null;
  draft: Draft | null;
  today: string;
  todayWork: string;
  reasons: string[];
  others: GanttBar[];
  byId: Map<string, GanttBar>;
  busy: boolean;
  onClose: () => void;
  onOpenChild: (id: string) => void;
  onDraft: (d: Draft | null) => void;
  onCancel: () => void;
  onSave: () => void;
  onRelease: (bar: GanttBar) => void;
}) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const check = () => setNarrow(window.innerWidth < 640);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);
  const W = 340;
  // נפתח מתחת לפס או מעליו — איפה שיש יותר מקום — ולא גבוה מהמקום הזה (גלילה בפנים), כדי שלא ייחתך בתחתית המסך
  const below = anchor ? window.innerHeight - anchor.bottom - 16 : 0;
  const above = anchor ? anchor.top - 16 : 0;
  const style: React.CSSProperties = narrow || !anchor
    ? {}
    : {
        ...(below >= 420 || below >= above
          ? { top: anchor.bottom + 8, maxHeight: Math.max(220, below) }
          : { bottom: window.innerHeight - anchor.top + 8, maxHeight: Math.max(220, above) }),
        left: Math.min(Math.max(8, anchor.left), window.innerWidth - W - 8),
        width: W,
      };
  const start = draft?.start ?? bar.planStart;
  const end = draft?.end ?? bar.planEnd;
  const edit = {
    status: bar.status,
    startLocked: bar.startLocked,
    heldChild: bar.status === "held" && Boolean(bar.parentId),
    oldStart: bar.planStart,
    oldEnd: bar.planEnd,
    start,
    end,
    due: bar.due,
    today,
  };
  const problem = draft ? planEditError(edit, isBusinessDay) : "";
  const needReason = draft ? planNeedsReason(edit, isBusinessDay) : false;
  const overDue = bar.due && end > bar.due ? calDays(bar.due, end) : 0;
  const pushed = draft ? pushedBy(others, { woId: bar.woId, start, end }).filter((o) => !(o.planStart >= bar.planStart && o.planStart <= bar.planEnd)) : [];
  const parent = bar.parentId ? byId.get(bar.parentId) : null;
  const canMove = bar.status === "released" || (bar.status === "held" && !bar.parentId);
  const set = (patch: Partial<Draft>) => onDraft({ woId: bar.woId, start, end, reason: draft?.reason ?? "", note: draft?.note ?? "", ...patch });

  return (
    <section
      className={`fixed z-50 flex max-h-[80vh] flex-col gap-2 overflow-auto rounded-xl border border-line bg-card p-3 text-sm shadow-xl ${narrow || !anchor ? "inset-x-2 bottom-2" : ""}`}
      style={style}
      aria-label={`כרטיס פקע ${bar.woNo}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs text-muted">{bar.sheetUps > 0 ? "פקע מאוחדת" : bar.parentNo ? `בן של ${bar.parentNo}` : "פקע"}</p>
          <h2 className="text-lg font-bold">{bar.woNo}</h2>
        </div>
        <span className={`rounded-md border px-2 py-0.5 text-xs font-semibold ${STATE_CLASS[bar.state]}`}>
          {PLAN_STATE_LABEL[bar.state]} {gapText(bar.gap)}
        </span>
        <button type="button" onClick={onClose} aria-label="סגור" className="text-muted">
          <X className="size-5" />
        </button>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
        <Field label="לקוח" value={bar.customer} />
        <Field label="הזמנה" value={bar.orderNo || "—"} />
        <Field label="מק״ט" value={bar.itemCode} />
        <Field label="כ.בפקע / כ.מוזמנת" value={`${heNum(bar.qty)} / ${heNum(bar.qtyOrdered)}`} />
        {bar.sheetUps > 0 ? <Field label="יח׳ בגליון" value={heNum(bar.sheetUps)} /> : null}
        <Field label="תחנה נוכחית" value={bar.status === "draft" ? "לא שוחררה" : bar.stationName || "—"} />
        <Field label="נדרש" value={bar.dueWaiting ? DUE_WAITING_TEXT : bar.due ? heDate(bar.due) : "—"} />
        <Field label="סטייה" value={bar.gap > 0 ? `${bar.gap} ימים` : "אין"} />
        {bar.status !== "draft" ? (
          <Field
            wide
            label="מתוכנן"
            value={`${heDate(bar.planStart)} עד ${heDate(bar.planEnd)}${bar.startComputed || bar.endComputed ? " (מחושב)" : ""}`}
          />
        ) : null}
        {bar.actualEnd ? <Field label="סיום בפועל" value={heDate(bar.actualEnd)} /> : null}
      </dl>
      {bar.stall ? (
        <p className="rounded-lg border border-risk-ink bg-risk p-2 text-risk-ink">
          תקועה: {minutesText(bar.stall.minutes)} בעבודה בלי משטח חדש. סביר ב{bar.stationName}: עד {minutesText(bar.stall.limit.minutes)}
          {bar.stall.limit.basis === "difficulty" ? "" : " (כל העבודות בתחנה)"} · לפי {heNum(bar.stall.limit.samples)} מדידות
        </p>
      ) : null}
      {bar.sheetUps > 0 && bar.children.length ? (
        <div className="rounded-lg border border-line p-2">
          <p className="text-xs font-semibold">
            <Link2 className="me-1 inline size-3.5" />
            {bar.children.map((c) => c.woNo).join(" + ")}
          </p>
          <ul className="mt-1 grid gap-0.5">
            {bar.children.map((c) => (
              <li key={c.woId || c.itemCode}>
                <button type="button" disabled={!c.woId} className="text-right text-action-ink underline-offset-2 hover:underline disabled:text-muted" onClick={() => onOpenChild(c.woId)}>
                  {c.woNo} · {c.itemCode}{c.ups > 0 ? ` · ${c.ups} בגיליון` : ""} · {heNum(c.qty)} יח׳
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {parent ? (
        <button type="button" className="text-right text-action-ink" onClick={() => onOpenChild(parent.woId)}>
          ↰ לקומבינציה {parent.woNo}
        </button>
      ) : null}

      {canMove ? (
        <div className="grid gap-2 rounded-lg border border-line p-2">
          <p className="font-semibold">שינוי תאריך</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs">
              התחלה {bar.startLocked ? "(נעולה)" : ""}
              <DateInput
                value={start}
                min={todayWork}
                disabled={bar.startLocked || bar.planStart < todayWork}
                onChange={(e) => e.target.value && set({ start: snapWorkday(e.target.value, isBusinessDay) })}
                className="mt-1 h-10 w-full rounded-md border border-line bg-card px-2 disabled:bg-paper"
              />
            </label>
            <label className="text-xs">
              סיום
              <DateInput
                value={end}
                min={start > todayWork ? start : todayWork}
                onChange={(e) => e.target.value && set({ end: snapWorkday(e.target.value, isBusinessDay) })}
                className="mt-1 h-10 w-full rounded-md border border-line bg-card px-2"
              />
            </label>
          </div>
          {draft ? (
            <>
              <p>
                היה {heDate(bar.planStart)} עד {heDate(bar.planEnd)}
                <br />
                <b>
                  עכשיו {heDate(start)} עד {heDate(end)}
                </b>
              </p>
              {overDue > 0 ? (
                <p className="font-semibold text-late-ink">
                  בשינוי שעוד לא נשמר: הסיום {overDue} ימים אחרי הנדרש ללקוח ({heDate(bar.due)})
                </p>
              ) : null}
              {pushed.length ? (
                <p className="text-risk-ink">
                  עוד באותה תחנה עלולות להידחף: {pushed.map((o) => `${o.woNo} (נדרש ${short(o.due)})`).join(", ")}
                </p>
              ) : null}
              {needReason ? (
                <div className="grid gap-1">
                  <select
                    value={draft.reason}
                    onChange={(e) => set({ reason: e.target.value })}
                    className="h-10 rounded-md border border-line bg-card px-2"
                    aria-label="סיבת דחייה"
                  >
                    <option value="">סיבת דחייה (חובה)</option>
                    {reasons.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  {draft.reason === "אחר" ? (
                    <input value={draft.note} onChange={(e) => set({ note: e.target.value })} placeholder="פירוט" className="h-10 rounded-md border border-line px-2" />
                  ) : null}
                </div>
              ) : null}
              {problem ? <p className="text-late-ink">{problem}</p> : null}
              <div className="grid grid-cols-2 gap-2">
                <BarButton disabled={busy || Boolean(problem) || (needReason && !draft.reason)} onClick={onSave}>
                  שמירה
                </BarButton>
                <BarButton tone="ghost" disabled={busy} onClick={onCancel}>
                  ביטול
                </BarButton>
              </div>
            </>
          ) : (
            <p className="text-xs text-muted">גוררים את הפס בלוח, או בוחרים תאריך כאן. שום דבר לא נשמר עד "שמירה".</p>
          )}
        </div>
      ) : bar.status === "held" && bar.parentId ? (
        <p className="text-xs text-muted">חולקת גיליון: זזה רק עם הקומבינציה {bar.parentNo}.</p>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <Link to="/lookup" search={{ q: bar.woNo }} className="rounded-xl border border-line px-3 py-2 text-center font-semibold text-action-ink">
          לשאילתה
        </Link>
        {bar.status === "draft" ? (
          <BarButton disabled={busy} onClick={() => onRelease(bar)}>
            שחרור
          </BarButton>
        ) : null}
      </div>
    </section>
  );
}

function Field({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? "col-span-2" : ""}`}>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="truncate font-semibold">{value}</dd>
    </div>
  );
}
