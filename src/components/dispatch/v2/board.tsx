/**
 * DISPATCH-V2 — לוח הסידור (the owner 1.12, אושר: וריאנט A — נתיב לכל משאית, ציר זמן כמתג; docs/specs/dispatch-v2.md §3, הסקיצות ב־docs/screens/dispatch-v2).
 * שלושה חלקים: המאגר (מה מחכה), הנתיבים (משאית = נתיב עם התחנות בסדר), והמפה. גרירה מהמאגר לנתיב = שיבוץ, ואחריו סידור אוטומטי;
 * גרירה בתוך נתיב = שינוי סדר ביד (שעות משוערות); בין נתיבים = העברה; חזרה למאגר = הוצאה. כל פעולה נבדקת בשרת כמו בלוח הקודם
 * (placeNoteOnDay, saveStopOrder, הסידור הנעול), ואפשר לבטל אותה בלחיצה. "📌" נועצת תחנה בראש המסלול והשאר מסתדר ממנה (computeDayPlan pins).
 * לכל גרירה יש גם דרך בלחיצה: בחירה בכרטיס ← כפתור משאית בפס הבחירה, וחצים בתחנה.
 */
import { startPolling } from "@/lib/poll";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { approveDayPlan, assignTrucks, cancelTruckTask, computeDayPlan, createTruckTask, dayPlanView, dispatchLive, saveStopOrder, setPartMethod, setPlanQty, type DayPlan, type DayPlanView, type DispatchLive } from "@/lib/mes/api";
import { addDaysYmd, fmtDate, fmtTime, israelYmd } from "@/lib/mes/rules/dates";
import { storedPins, type PlanStop } from "@/lib/mes/rules/route-plan";
import { REASON_NEEDED, lockedState } from "@/lib/mes/rules/logix-trip";
import { EMPTY_TASK_FORM, boardKpis, planQtyArgs, qtyAskItem, qtyStart, stepQty, dueTone, daysToDue, filterPool, groupPool, laneLoad, laneScan, moveKey, poolItems, poolTasks, scanText, stopPlaceKeys, scanTone, stopScan, taskPayload, taskTruck, unplannedOnTruck, windowTone, type BoardTask, type CardInfo, type CardLine, type ScanTone, type PoolFilter, type PoolItem, type QtyUnit, type TaskForm } from "@/lib/mes/rules/board-v2";
import { hasModule } from "@/modules/registry";
import { useProfile } from "@/components/mes-ui";
import { PlacePicker } from "@/components/dispatch/notes-panel";
import { BoardMap, TRUCK_COLORS, type MapTruck } from "@/components/dispatch/board-map";
import { ReadyChip } from "@/components/dispatch/ready-chip";
import { useT, type MessageKey } from "@/lib/i18n";
import { safeCall } from "@/lib/safe-call";
import { DispatchGantt } from "./gantt";
import { WhereLine, WherePanel } from "./where";
import { DateInput } from "@/components/date-input";

type Res = { ok: true } | { ok: false; error: string };
type Drag = { kind: "pool"; ids: string[] } | { kind: "stop"; deviceId: string; key: string; ids: string[] };
type Undo = { label: string; run: () => Promise<void> };
const LIVE_EVERY_MS = 45_000;
const UNDO_MS = 8_000;
const DRAG_TYPE = "application/x-gold-dispatch";
const nf = (n: number) => n.toLocaleString("en-US");

/** "4 × 2,400 = 9,600" — הכמות של שורה */
function qtyText(l: CardLine) {
  if (l.perPallet && l.pallets) return `${l.pallets} × ${nf(l.perPallet)} = ${nf(l.pallets * l.perPallet)}`;
  return l.qty ? nf(l.qty) : "";
}

export function DispatchBoard({ day, onDay, onClassic }: { day: string; onDay: (d: string) => void; onClassic: () => void }) {
  const { t } = useT();
  // המתג "אפליקציה חדשה" (new_app): כבוי = בלי משימות בלוח, כמו שהיה
  const tasksOn = hasModule(useProfile(), "new_app");
  const [taskForm, setTaskForm] = useState<TaskForm | null>(null);
  const [view, setView] = useState<DayPlanView | null>(null);
  const [live, setLive] = useState<DispatchLive | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [mode, setMode] = useState<"lanes" | "time">("lanes");
  const [filter, setFilter] = useState<PoolFilter>("all");
  const [query, setQuery] = useState("");
  const [groupBy, setGroupBy] = useState<"customer" | "city">("customer");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<{ deviceId: string; index: number } | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [toast, setToast] = useState("");
  /** המפתח שבו נפתח "מקום אחר" (PlacePicker): תעודה, order:<id>, או חלק של פקע */
  const [placeOpen, setPlaceOpen] = useState<string | null>(null);
  const [mapOpen, setMapOpen] = useState(true);
  // "איפה המשאית": a click on a truck's line centres it on the map (n counts the clicks)
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const focusTruck = useCallback((id: string) => { setMapOpen(true); setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 })); }, []);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const today = israelYmd();

  const load = useCallback(async () => {
    const r = await safeCall(() => dayPlanView({ data: { day } }), { label: "dayPlanView" });
    if (r.ok) {
      setView(r.data);
      setError("");
    } else setError(r.error);
  }, [day]);
  const loadLive = useCallback(async () => {
    const r = await safeCall(() => dispatchLive({ data: { day } }), { label: "dispatchLive" });
    if (r.ok) setLive(r.data);
  }, [day]);
  useEffect(() => {
    setView(null);
    setPicked(new Set());
    void load();
    // startPolling: loads now, then only while the tab is shown (a board left open overnight asked every 45 s; code review 13.12)
    return startPolling(() => void loadLive(), LIVE_EVERY_MS);
  }, [load, loadLive]);

  /** קריאה לשרת; סידור שהנהג קיבל — שואלים סיבה ושולחים שוב (המתג logix_blocks) */
  const sendWith = useCallback(
    async (call: (reason: string) => Promise<Res>, reason0 = ""): Promise<{ ok: boolean; reason: string }> => {
      let reason = reason0;
      let r = await call(reason);
      if (!r.ok && r.error === REASON_NEEDED) {
        const why = typeof window === "undefined" ? "" : (window.prompt(t("dv2.reasonAsk")) ?? "").trim();
        if (!why) return { ok: false, reason };
        reason = why;
        r = await call(why);
      }
      if (!r.ok) {
        setError(r.error);
        return { ok: false, reason };
      }
      return { ok: true, reason };
    },
    [t],
  );
  const send = useCallback(async (call: (reason: string) => Promise<Res>): Promise<boolean> => (await sendWith(call)).ok, [sendWith]);

  const offerUndo = useCallback((label: string, run: () => Promise<void>) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({ label, run });
    setToast(label);
    undoTimer.current = setTimeout(() => {
      setUndo(null);
      setToast("");
    }, UNDO_MS);
  }, []);

  const trucks: MapTruck[] = useMemo(() => (view?.devices ?? []).map((d, i) => ({ id: d.id, name: d.name, color: TRUCK_COLORS[i % TRUCK_COLORS.length]! })), [view?.devices]);
  const nameOf = useCallback((id: string) => trucks.find((x) => x.id === id)?.name ?? "", [trucks]);
  const cards = useMemo(() => new Map((view?.cards ?? []).map((c) => [c.orderId, c])), [view?.cards]);
  const pool = useMemo(() => (view ? poolItems({ notes: view.notes, jobs: view.jobs, planned: view.planned, cards: view.cards }) : []), [view]);
  const shown = useMemo(() => groupPool(filterPool(pool, filter, query, today), groupBy), [pool, filter, query, today, groupBy]);
  const tasks = useMemo<BoardTask[]>(() => (tasksOn ? (view?.tasks ?? []) : []), [tasksOn, view?.tasks]);
  const poolT = useMemo(() => poolTasks(tasks), [tasks]);
  const shownTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return filter === "all" ? poolT.filter((x) => !q || [x.title, view?.tasks.find((v) => v.id === x.id)?.customer ?? "", view?.tasks.find((v) => v.id === x.id)?.address ?? ""].some((v) => v.toLowerCase().includes(q))) : [];
  }, [poolT, filter, query, view?.tasks]);
  const taskTitles = useMemo(() => new Map(tasks.map((x) => [x.key, x.title])), [tasks]);
  const planOf = useCallback((id: string) => view?.plans.find((p) => p.deviceId === id), [view?.plans]);

  /** כל מקום שמזהה (תעודה או order:<id>) נמצא בו עכשיו: המשאית, "" = במאגר */
  const truckOfId = useCallback(
    (id: string): string => {
      if (!view) return "";
      if (id.startsWith("task:")) return taskTruck(tasks, id);
      if (id.startsWith("order:")) return view.planned.find((p) => p.key === id)?.deviceId ?? "";
      return view.notes.find((n) => n.id === id)?.deviceId ?? "";
    },
    [view, tasks],
  );

  /** שיבוץ (או הוצאה, deviceId "") ואז סידור אוטומטי של המשאית שקיבלה. בטל = חזרה לאיפה שכל אחד היה */
  const assign = useCallback(
    async (ids: string[], deviceId: string, qty?: { orderId: string; unit: QtyUnit; value: number }) => {
      if (!ids.length) return;
      const before = new Map(ids.map((id) => [id, truckOfId(id)]));
      setBusy(t("dv2.busyAssign"));
      const first = await sendWith((reason) => assignTrucks({ data: { day, ids, deviceId, reason } }) as Promise<Res>);
      const ok = first.ok;
      // כמות מתוכננת (§3.10): נקבעת לפני הסידור האוטומטי, כדי שהחישוב ישתמש בה. הסיבה שנשאלה בשיבוץ משמשת גם כאן
      const args = qty ? planQtyArgs(qty.unit, qty.value) : null;
      if (ok && deviceId && qty && args) await sendWith((reason) => setPlanQty({ data: { orderId: qty.orderId, part: 1, ...args, reason } }) as Promise<Res>, first.reason);
      if (ok && deviceId) await send((reason) => computeDayPlan({ data: { day, deviceId, reason } }) as Promise<Res>);
      setBusy("");
      setPicked(new Set());
      await load();
      if (!ok) return;
      const label = deviceId ? t("dv2.toastAssigned", { n: ids.length, truck: nameOf(deviceId) }) : t("dv2.toastRemoved", { n: ids.length });
      offerUndo(label, async () => {
        const back = new Map<string, string[]>();
        for (const [id, dev] of before) back.set(dev, [...(back.get(dev) ?? []), id]);
        for (const [dev, list] of back) {
          await send((reason) => assignTrucks({ data: { day, ids: list, deviceId: dev, reason } }) as Promise<Res>);
          if (dev) await send((reason) => computeDayPlan({ data: { day, deviceId: dev, reason } }) as Promise<Res>);
        }
        await load();
      });
    },
    [day, load, nameOf, offerUndo, send, sendWith, t, truckOfId],
  );

  /** שינוי סדר ביד בנתיב (הערכת שעות, בלי גוגל) */
  const reorder = useCallback(
    async (deviceId: string, keys: string[]) => {
      const plan = planOf(deviceId);
      if (!plan) return;
      const old = plan.stops.map((s) => s.key);
      if (old.join("|") === keys.join("|")) return;
      setBusy(t("dv2.busyOrder"));
      const ok = await send((reason) => saveStopOrder({ data: { day, deviceId, keys, reason } }) as Promise<Res>);
      setBusy("");
      await load();
      if (ok) offerUndo(t("dv2.toastOrdered", { truck: nameOf(deviceId) }), async () => {
        await send((reason) => saveStopOrder({ data: { day, deviceId, keys: old, reason } }) as Promise<Res>);
        await load();
      });
    },
    [day, load, nameOf, offerUndo, planOf, send, t],
  );

  /** "סדר אוטומטית": גוגל מסדר את המשאית; הנעוצות נשארות. pins = לקבוע נעיצה חדשה */
  const autoOrder = useCallback(
    async (deviceId: string, pins?: string[]) => {
      setBusy(t("dv2.busyAuto"));
      await send((reason) => computeDayPlan({ data: { day, deviceId, reason, ...(pins ? { pins } : {}) } }) as Promise<Res>);
      setBusy("");
      await load();
    },
    [day, load, send, t],
  );

  /** מקום אספקה נשמר (setDeliveryPlace): הסידור של המשאית ננעל כמעופש בשרת, וכאן מחשבים אותו מחדש כמו אחרי שיבוץ */
  /** a part to the customer's pickup (0335: off the truck, takes no space) or back to the order's method (null) */
  const partMethod = useCallback(
    async (orderId: string, part: number, method: "pickup" | null) => {
      const r = await safeCall(() => setPartMethod({ data: { orderId, part, method } }), { label: "setPartMethod" });
      if (!r.ok) setError(r.error);
      await load();
    },
    [load],
  );
  /** parts the customer collects: out of the pool and off the trucks, listed so the dispatcher can send one back */
  const pickupParts = useMemo(
    () => (view?.jobs ?? []).flatMap((j) => j.parts.filter((p) => p.method === "pickup").map((p) => ({ orderId: j.orderId, part: p.part, jobNo: j.jobNo, customer: j.customer }))),
    [view?.jobs],
  );
  const placeSaved = useCallback(
    async (key: string) => {
      setPlaceOpen(null);
      const deviceId = truckOfId(key);
      if (deviceId) await autoOrder(deviceId);
      else await load();
    },
    [autoOrder, load, truckOfId],
  );

  const approve = useCallback(
    async (deviceId: string, yes: boolean) => {
      await send((reason) => approveDayPlan({ data: { day, deviceId, approve: yes, reason } }) as Promise<Res>);
      await load();
    },
    [day, load, send],
  );

  /** פקע בודדת שנגררה לנתיב (המתג דולק): שואלים כמה; כל השאר משובץ מיד */
  const [qtyAsk, setQtyAsk] = useState<{ item: PoolItem; deviceId: string } | null>(null);
  const requestAssign = useCallback(
    (ids: string[], deviceId: string) => {
      const item = tasksOn && deviceId ? qtyAskItem(ids, pool) : null;
      if (item) setQtyAsk({ item, deviceId });
      else void assign(ids, deviceId);
    },
    [assign, pool, tasksOn],
  );

  /** "+ משימה": יוצרים ואז היא במאגר (אם הגיע זמנה היום) */
  const saveTask = useCallback(
    async (form: TaskForm) => {
      setBusy(t("dv2.task.busySave"));
      const r = await safeCall(() => createTruckTask({ data: taskPayload(form, day) }), { label: "createTruckTask" });
      setBusy("");
      if (!r.ok) {
        setError(r.error);
        return false;
      }
      setError("");
      setTaskForm(null);
      await load();
      return true;
    },
    [day, load, t],
  );
  const cancelTask = useCallback(
    async (task: BoardTask) => {
      if (typeof window !== "undefined" && !window.confirm(t("dv2.task.cancelAsk", { title: task.title }))) return;
      const ok = await send((reason) => cancelTruckTask({ data: { id: task.id, reason } }) as Promise<Res>);
      if (ok) setToast(t("dv2.task.cancelled"));
      await load();
    },
    [load, send, t],
  );

  const onDrop = useCallback(
    async (deviceId: string, index: number) => {
      const d = drag;
      setDrag(null);
      setOver(null);
      if (!d) return;
      if (d.kind === "pool") return requestAssign(d.ids, deviceId);
      if (d.deviceId === deviceId) {
        const plan = planOf(deviceId);
        if (plan) await reorder(deviceId, moveKey(plan.stops.map((s) => s.key), d.key, index));
        return;
      }
      return assign(d.ids, deviceId);
    },
    [assign, drag, planOf, reorder, requestAssign],
  );

  const startDrag = (e: React.DragEvent, d: Drag) => {
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(d));
    e.dataTransfer.effectAllowed = "move";
    setDrag(d);
  };
  const toggle = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  if (!view) return <p className="p-6 text-sm font-semibold text-muted">{error || t("dv2.loading")}</p>;

  const kpi = boardKpis({
    pool,
    today,
    plans: view.plans,
    trucks: view.capacities.map((c) => ({ id: c.id, capacity: c.capacity, trailer: c.trailer })),
    delivered: view.shippedIds.length,
    checks: view.checks.filter((c) => !c.feasible).length,
  });
  const depot: [number, number] | null = view.settings.depotLat !== null && view.settings.depotLng !== null ? [view.settings.depotLng, view.settings.depotLat] : null;
  const pickedPallets = pool.filter((p) => picked.has(p.id)).reduce((a, p) => a + p.pallets, 0);
  const dragPallets = drag ? (drag.kind === "pool" ? pool.filter((p) => drag.ids.includes(p.id)).reduce((a, p) => a + p.pallets, 0) : 0) : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {/* היום, והמדדים בשורה אחת. כל מדד שהוא רשימה — מסנן את המאגר */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center gap-1 rounded-xl border border-line bg-card p-1">
          <button type="button" className="min-h-9 rounded-lg px-2 font-bold" aria-label={t("dv2.prevDay")} onClick={() => onDay(addDaysYmd(day, -1))}>›</button>
          <span className="px-2 text-sm font-bold text-title">{fmtDate(day)}</span>
          <button type="button" className="min-h-9 rounded-lg px-2 font-bold" aria-label={t("dv2.nextDay")} onClick={() => onDay(addDaysYmd(day, 1))}>‹</button>
          {day !== today ? <button type="button" className="min-h-9 rounded-lg px-2 text-xs font-bold text-action-ink" onClick={() => onDay(today)}>{t("dv2.today")}</button> : null}
        </div>
        <div className="flex flex-wrap items-stretch overflow-hidden rounded-xl border border-line bg-card text-sm" role="list" aria-label={t("dv2.kpis")}>
          <Kpi label={t("dv2.k.late")} value={kpi.late} tone={kpi.late ? "risk" : undefined} onClick={() => setFilter("late")} />
          <Kpi label={t("dv2.k.waitingNotes")} value={kpi.waitingNotes} onClick={() => setFilter("note")} />
          <Kpi label={t("dv2.k.jobsNoNote")} value={kpi.jobsNoNote} onClick={() => setFilter("job")} />
          <Kpi label={t("dv2.k.dueToday")} value={kpi.unassignedToday} tone={kpi.unassignedToday ? "warn" : undefined} onClick={() => setFilter("today")} />
          <Kpi label={t("dv2.k.out")} value={`${kpi.out}/${kpi.trucks}`} tone="ok" />
          <Kpi label={t("dv2.k.delivered")} value={kpi.delivered} tone="ok" />
          <Kpi label={t("dv2.k.problems")} value={kpi.problems} tone={kpi.problems ? "risk" : undefined} />
          <Kpi label={t("dv2.k.pallets")} value={`${kpi.pallets}/${kpi.capacity}`} />
          <Kpi label={t("dv2.k.google")} value={`${view.used}/${view.limit}`} />
        </div>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label={t("dv2.viewMode")} className="inline-flex rounded-lg bg-soft p-1 text-sm font-bold">
            <button type="button" role="tab" aria-selected={mode === "lanes"} className={`min-h-9 rounded-md px-3 ${mode === "lanes" ? "bg-card text-title shadow-sm" : "text-muted"}`} onClick={() => setMode("lanes")}>{t("dv2.mode.lanes")}</button>
            <button type="button" role="tab" aria-selected={mode === "time"} className={`min-h-9 rounded-md px-3 ${mode === "time" ? "bg-card text-title shadow-sm" : "text-muted"}`} onClick={() => setMode("time")}>{t("dv2.mode.time")}</button>
          </div>
          {tasksOn ? <button type="button" className={BTN} onClick={() => setTaskForm({ ...EMPTY_TASK_FORM })}>{t("dv2.task.add")}</button> : null}
          {undo ? <button type="button" className={BTN} onClick={() => { const u = undo; setUndo(null); setToast(""); void u.run(); }}>↶ {t("dv2.undo")}</button> : null}
          <button type="button" className={BTN} onClick={() => setMapOpen((v) => !v)}>{mapOpen ? t("dv2.mapHide") : t("dv2.mapShow")}</button>
          <button type="button" className="text-sm font-semibold text-muted underline" onClick={onClassic}>{t("dv2.classic")}</button>
        </div>
      </div>
      {error ? <p role="alert" className="rounded-lg bg-late px-3 py-2 text-sm font-semibold text-late-ink">{error}</p> : null}
      {busy ? <p aria-live="polite" className="text-sm font-semibold text-muted">{busy}</p> : null}

      <WherePanel trucks={trucks} live={live?.live ?? []} depot={depot} focus={focus} onFocus={focusTruck} />
      <div className={`grid min-h-[70vh] gap-3 ${mapOpen ? "xl:grid-cols-[340px_1fr_360px]" : "xl:grid-cols-[340px_1fr]"} lg:grid-cols-[320px_1fr]`}>
        {/* המאגר */}
        <aside
          className={`flex min-h-0 flex-col rounded-2xl border bg-card ${drag?.kind === "stop" ? "border-2 border-dashed border-[#1B6FD8]" : "border-line"}`}
          aria-label={t("dv2.pool")}
          onDragOver={(e) => drag?.kind === "stop" && e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (drag?.kind === "stop") {
              const ids = drag.ids;
              setDrag(null);
              void assign(ids, "");
            }
          }}
        >
          <div className="flex flex-col gap-2 border-b border-line p-3">
            <div className="flex items-center gap-2">
              <h3 className="text-base font-bold text-title">{t("dv2.pool")}</h3>
              <span className="rounded-full bg-soft px-2 text-xs font-bold text-muted">{pool.length}</span>
              <div className="ms-auto inline-flex rounded-lg bg-soft p-0.5 text-xs font-bold">
                <button type="button" className={`rounded-md px-2 py-1 ${groupBy === "customer" ? "bg-card text-title" : "text-muted"}`} onClick={() => setGroupBy("customer")}>{t("dv2.byCustomer")}</button>
                <button type="button" className={`rounded-md px-2 py-1 ${groupBy === "city" ? "bg-card text-title" : "text-muted"}`} onClick={() => setGroupBy("city")}>{t("dv2.byCity")}</button>
              </div>
            </div>
            <input className="h-10 rounded-lg border border-line bg-paper px-3 text-sm" placeholder={t("dv2.search")} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t("dv2.search")} />
            <div className="flex flex-wrap gap-1.5">
              {(["all", "late", "today", "note", "job"] as PoolFilter[]).map((f) => (
                <button key={f} type="button" aria-pressed={filter === f} className={`rounded-full px-3 py-1 text-xs font-bold ${filter === f ? "bg-[#15324A] text-white" : "bg-soft text-muted"}`} onClick={() => setFilter(f)}>
                  {t(`dv2.f.${f}` as MessageKey)}
                </button>
              ))}
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
            {shown.length === 0 && shownTasks.length === 0 ? <p className="p-3 text-sm text-muted">{t("dv2.poolEmpty")}</p> : null}
            {shownTasks.length ? (
              <section className="flex flex-col gap-1.5" aria-label={t("dv2.task.section")}>
                <div className="flex justify-between px-1 pt-1 text-xs font-bold text-muted">
                  <span>{t("dv2.task.section")}</span>
                  <span>{shownTasks.length}</span>
                </div>
                {shownTasks.map((x) => (
                  <TaskCard
                    key={x.id}
                    task={view.tasks.find((v) => v.id === x.id)!}
                    picked={picked.has(x.key)}
                    dragging={drag?.kind === "pool" && drag.ids.includes(x.key)}
                    onToggle={() => toggle(x.key)}
                    onDragStart={(e) => startDrag(e, { kind: "pool", ids: picked.has(x.key) ? [...picked] : [x.key] })}
                    onDragEnd={() => { setDrag(null); setOver(null); }}
                    onCancel={() => void cancelTask(x)}
                  />
                ))}
              </section>
            ) : null}
            {pickupParts.length ? (
              <section className="flex flex-col gap-1 rounded-xl border border-line bg-soft p-2" data-testid="pickup-parts">
                <b className="px-1 text-xs text-muted">{t("dv2.pickupList", { n: pickupParts.length })}</b>
                {pickupParts.map((x) => (
                  <div key={`${x.orderId}:${x.part}`} className="flex flex-wrap items-center gap-2 px-1 text-xs">
                    <span className="font-bold text-title">{x.customer}</span>
                    <span dir="ltr" className="tabular-nums">{x.jobNo}{x.part > 1 ? `/${x.part}` : ""}</span>
                    <button type="button" className="ms-auto rounded-lg border border-line bg-card px-2 py-0.5 font-bold" onClick={() => void partMethod(x.orderId, x.part, null)}>{t("dv2.backToTruck")}</button>
                  </div>
                ))}
              </section>
            ) : null}
            {shown.map((g) => (
              <section key={g.key} className="flex flex-col gap-1.5">
                <div className="flex justify-between px-1 pt-1 text-xs font-bold text-muted">
                  <span>{g.key}</span>
                  <span>{t("dv2.palletsN", { n: g.pallets })}</span>
                </div>
                {g.items.map((it) => (
                  <PoolCard
                    key={it.id}
                    item={it}
                    today={today}
                    picked={picked.has(it.id)}
                    dragging={drag?.kind === "pool" && drag.ids.includes(it.id)}
                    onToggle={() => toggle(it.id)}
                    day={day}
                    placeOpen={placeOpen === it.itemKey}
                    onPlace={() => setPlaceOpen((k) => (k === it.itemKey ? null : it.itemKey))}
                    onPlaceDone={() => placeSaved(it.itemKey)}
                    onError={setError}
                    onPickup={it.kind === "job" ? () => void partMethod(it.lines[0]!.orderId, 1, "pickup") : undefined}
                    onDragStart={(e) => startDrag(e, { kind: "pool", ids: picked.has(it.id) ? [...picked] : [it.id] })}
                    onDragEnd={() => { setDrag(null); setOver(null); }}
                  />
                ))}
              </section>
            ))}
          </div>
          {picked.size > 0 ? (
            <div className="m-2 flex flex-col gap-2 rounded-xl bg-[#15324A] p-3 text-white">
              <b className="text-sm">{t("dv2.picked", { n: picked.size, p: pickedPallets })}</b>
              <div className="flex flex-wrap gap-1.5">
                {trucks.map((x) => (
                  <button key={x.id} type="button" className="min-h-9 rounded-lg bg-white/15 px-3 text-xs font-bold" style={{ borderTop: `3px solid ${x.color}` }} onClick={() => requestAssign([...picked], x.id)}>
                    {t("dv2.toTruck", { truck: x.name })}
                  </button>
                ))}
                <button type="button" className="min-h-9 rounded-lg bg-white/15 px-3 text-xs font-bold" onClick={() => setPicked(new Set())}>✕</button>
              </div>
            </div>
          ) : null}
        </aside>

        {/* הנתיבים / ציר הזמן */}
        <main className="min-h-0 overflow-x-auto">
          {mode === "time" ? (
            <DispatchGantt
              day={day}
              plans={view.plans}
              trucks={trucks}
              capacities={view.capacities}
              onMove={(key, fromId, toId, index) => {
                const plan = planOf(fromId);
                const s = plan?.stops.find((x) => x.key === key);
                if (!plan || !s) return;
                if (fromId === toId) void reorder(fromId, moveKey(plan.stops.map((x) => x.key), key, index));
                else void assign(s.noteIds, toId);
              }}
            />
          ) : (
            <div className="grid auto-cols-[minmax(260px,1fr)] grid-flow-col gap-3">
              {trucks.map((x) => {
                const plan = planOf(x.id);
                const dev = view.devices.find((d) => d.id === x.id)!;
                const cap = view.capacities.find((c) => c.id === x.id);
                const waiting = unplannedOnTruck(x.id, plan?.stops ?? [], view.notes, view.planned, tasks);
                return (
                  <Lane
                    key={x.id}
                    truck={x}
                    carrier={dev.carrier}
                    plan={plan}
                    waiting={waiting}
                    capacity={cap?.capacity ?? 0}
                    trailer={cap?.trailer ?? 0}
                    cards={cards}
                    notes={view.notes}
                    taskTitles={taskTitles}
                    scan={tasksOn ? view.planScan : []}
                    drag={drag}
                    dragPallets={dragPallets}
                    over={over?.deviceId === x.id ? over.index : null}
                    live={live?.live.find((l) => l.deviceId === x.id) ?? null}
                    onFocus={() => focusTruck(x.id)}
                    onOver={(index) => setOver({ deviceId: x.id, index })}
                    onLeave={() => setOver((o) => (o?.deviceId === x.id ? null : o))}
                    onDrop={(index) => void onDrop(x.id, index)}
                    onStopDrag={(e, s) => startDrag(e, { kind: "stop", deviceId: x.id, key: s.key, ids: s.noteIds })}
                    onDragEnd={() => { setDrag(null); setOver(null); }}
                    onMove={(key, delta) => {
                      if (!plan) return;
                      const keys = plan.stops.map((s) => s.key);
                      void reorder(x.id, moveKey(keys, key, keys.indexOf(key) + delta));
                    }}
                    onPin={(key) => {
                      if (!plan) return;
                      const head = storedPins(plan.stops);
                      const at = head.indexOf(key);
                      // נעוצה — מבטלים ממנה והלאה; הבאה אחרי הנעוצות — נוספת; אחרת — היא הראשונה
                      const pins = at >= 0 ? head.slice(0, at) : plan.stops.findIndex((s) => s.key === key) === head.length ? [...head, key] : [key];
                      void autoOrder(x.id, pins);
                    }}
                    onAuto={() => void autoOrder(x.id)}
                    onApprove={(yes) => void approve(x.id, yes)}
                    onRemove={(ids) => void assign(ids, "")}
                    day={day}
                    placeOpen={placeOpen}
                    onPlace={(key) => setPlaceOpen((k) => (k === key ? null : key))}
                    onPlaceDone={placeSaved}
                    onError={setError}
                  />
                );
              })}
            </div>
          )}
        </main>

        {mapOpen ? (
          <section className="hidden min-h-[60vh] overflow-hidden rounded-2xl border border-line bg-card xl:block" aria-label={t("dv2.map")}>
            <BoardMap notes={view.notes} plans={view.plans} trucks={trucks} live={live?.live ?? []} selected={picked} depot={depot} onToggle={toggle} doneIds={new Set(view.shippedIds)} focus={focus} />
          </section>
        ) : null}
      </div>

      {qtyAsk ? (
        <QtyDialog
          item={qtyAsk.item}
          truck={nameOf(qtyAsk.deviceId)}
          onClose={() => setQtyAsk(null)}
          onAll={() => { const a = qtyAsk; setQtyAsk(null); void assign([a.item.id], a.deviceId); }}
          onPlan={(unit, value) => { const a = qtyAsk; setQtyAsk(null); void assign([a.item.id], a.deviceId, { orderId: a.item.lines[0]!.orderId, unit, value }); }}
        />
      ) : null}
      {taskForm ? <TaskDialog form={taskForm} day={day} onChange={setTaskForm} onSave={saveTask} onClose={() => setTaskForm(null)} /> : null}

      {toast ? (
        <div role="status" className="fixed bottom-4 start-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-xl bg-[#15324A] px-4 py-3 text-sm font-semibold text-white shadow-lg rtl:translate-x-1/2">
          <span>{toast}</span>
          {undo ? <button type="button" className="font-bold text-[#D9AD4B] underline" onClick={() => { const u = undo; setUndo(null); setToast(""); void u.run(); }}>{t("dv2.undo")}</button> : null}
        </div>
      ) : null}
    </div>
  );
}

const BTN = "inline-flex min-h-9 items-center justify-center gap-1 rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-soft disabled:opacity-50";

function Kpi({ label, value, tone, onClick }: { label: string; value: number | string; tone?: "risk" | "warn" | "ok"; onClick?: () => void }) {
  const ink = tone === "risk" ? "text-late-ink" : tone === "warn" ? "text-[#93650C]" : tone === "ok" ? "text-ok-ink" : "text-title";
  const body = (
    <>
      <b className={`text-lg tabular-nums ${ink}`}>{value}</b>
      <span className="text-xs font-semibold text-muted">{label}</span>
    </>
  );
  return onClick ? (
    <button type="button" role="listitem" className="flex items-center gap-2 border-e border-line px-3 py-1.5 hover:bg-soft" onClick={onClick}>{body}</button>
  ) : (
    <span role="listitem" className="flex items-center gap-2 border-e border-line px-3 py-1.5">{body}</span>
  );
}

/** כרטיס במאגר (the owner 1.12): הפריט מודגש, הלקוח והעיר, הפרטים, ואז פקע · תעודה · משטחים × יח׳ = סה״כ */
function PoolCard({ item, today, picked, dragging, onToggle, day, placeOpen, onPlace, onPlaceDone, onError, onPickup, onDragStart, onDragEnd }: { item: PoolItem; today: string; picked: boolean; dragging: boolean; onToggle: () => void; day: string; placeOpen: boolean; onPlace: () => void; onPlaceDone: () => Promise<void>; onError: (t: string) => void; onPickup?: () => void; onDragStart: (e: React.DragEvent) => void; onDragEnd: () => void }) {
  const { t } = useT();
  const tone = dueTone(item.due, today);
  const days = daysToDue(item.due, today);
  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      aria-pressed={picked}
      onClick={onToggle}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onToggle())}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={`grid cursor-grab gap-0.5 rounded-xl border px-3 py-2 text-start ${item.kind === "job" ? "border-dashed border-[#98A2B3] bg-paper" : "border-line border-s-4 border-s-[#D9AD4B] bg-card"} ${picked ? "outline outline-2 outline-[#1B6FD8]" : ""} ${dragging ? "opacity-40" : ""}`}
    >
      {item.lines.map((l) => (
        <div key={l.orderId} className="grid gap-0.5">
          <div className="flex items-start gap-2">
            <b className="flex-1 leading-tight text-title">{l.item || l.jobNo}</b>
            <span className="text-sm font-bold tabular-nums text-title">{t("dv2.palletsShort", { n: l.pallets })}</span>
          </div>
          {l === item.lines[0] ? <span className="text-xs font-semibold text-muted">{item.customer}{item.city ? ` · ${item.city}` : ""}</span> : null}
          {l === item.lines[0] && item.address ? <span data-place-address className="text-xs text-ink break-words">{item.address}</span> : null}
          {l.details ? <span className="line-clamp-2 text-xs text-ink">{l.details}</span> : null}
          <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-ink">
            <span dir="ltr" className="tabular-nums">{l.jobNo}</span>
            {item.docNo && l === item.lines[0] ? <span dir="ltr" className="tabular-nums">· {item.docNo}</span> : null}
            {qtyText(l) ? <span>· <b dir="ltr" className="tabular-nums">{qtyText(l)}</b> {t("dv2.units")}</span> : null}
            {l.orderQty ? <span className="text-muted">· {t("dv2.inOrder", { n: nf(l.orderQty) })}</span> : null}
            {l.waitingPallets !== null && l.waitingPallets > l.pallets ? <span className="text-muted">· {t("dv2.waitingN", { n: l.waitingPallets })}</span> : null}
          </span>
        </div>
      ))}
      <div className="mt-0.5 flex flex-wrap items-center gap-1">
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${item.kind === "note" ? "bg-action-tint text-action-ink" : "border border-line bg-card text-ink"}`}>{item.kind === "note" ? t("dv2.withNote") : t("dv2.noNote")}</span>
        {tone ? (
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${tone === "late" ? "bg-late text-late-ink" : "bg-[#FDF4E2] text-[#93650C]"}`}>
            {tone === "late" ? t("dv2.lateDays", { n: -(days ?? 0) }) : tone === "today" ? t("dv2.dueToday") : fmtDate(item.due)}
          </span>
        ) : item.due ? <span className="rounded-full bg-soft px-2 py-0.5 text-[11px] font-bold text-muted">{fmtDate(item.due)}</span> : null}
        {item.kind === "job" ? <ReadyChip ready={item.pallets} inProduction={0} /> : <span className="rounded-full bg-ok px-2 py-0.5 text-[11px] font-bold text-ok-ink">{t("dv2.ready")}</span>}
        <button type="button" data-place-open={item.itemKey} aria-expanded={placeOpen} className="ms-auto rounded-lg border border-line bg-card px-2 py-0.5 text-[11px] font-bold hover:bg-soft" onClick={(e) => { e.stopPropagation(); onPlace(); }} onKeyDown={(e) => e.stopPropagation()}>{t("dp.otherPlace")}</button>
        {onPickup ? <button type="button" data-pickup={item.itemKey} className="rounded-lg border border-line bg-card px-2 py-0.5 text-[11px] font-bold hover:bg-soft" onClick={(e) => { e.stopPropagation(); onPickup(); }} onKeyDown={(e) => e.stopPropagation()}>{t("dv2.toPickup")}</button> : null}
      </div>
      {placeOpen ? (
        <div className="cursor-default" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <PlacePicker day={day} itemKey={item.itemKey} customer={item.customer} onDone={onPlaceDone} onError={onError} />
        </div>
      ) : null}
    </div>
  );
}

type LaneProps = {
  truck: MapTruck;
  carrier: boolean;
  plan: DayPlan | undefined;
  waiting: string[];
  capacity: number;
  trailer: number;
  cards: Map<string, CardInfo>;
  notes: DayPlanView["notes"];
  taskTitles: Map<string, string>;
  scan: DayPlanView["planScan"];
  drag: Drag | null;
  dragPallets: number;
  over: number | null;
  live: DispatchLive["live"][number] | null;
  onFocus: () => void;
  onOver: (index: number) => void;
  onLeave: () => void;
  onDrop: (index: number) => void;
  onStopDrag: (e: React.DragEvent, s: PlanStop) => void;
  onDragEnd: () => void;
  onMove: (key: string, delta: number) => void;
  onPin: (key: string) => void;
  onAuto: () => void;
  onApprove: (yes: boolean) => void;
  onRemove: (ids: string[]) => void;
  day: string;
  placeOpen: string | null;
  onPlace: (key: string) => void;
  onPlaceDone: (key: string) => Promise<void>;
  onError: (t: string) => void;
};

/** שורות הפריט של תחנה: מהתעודות שבה, או מההזמנה של פקע בלי תעודה */
function stopLines(s: PlanStop, notes: DayPlanView["notes"], cards: Map<string, CardInfo>, taskTitles: Map<string, string>): CardLine[] {
  const out: CardLine[] = [];
  for (const id of s.noteIds) {
    if (id.startsWith("task:")) {
      out.push({ orderId: id, jobNo: "", item: taskTitles.get(id) ?? s.customer, details: "", pallets: 0, perPallet: null, qty: null, orderQty: null, waitingPallets: null });
      continue;
    }
    const order = /^order:([^:]+)/.exec(id)?.[1];
    if (order) {
      const c = cards.get(order);
      out.push({ orderId: order, jobNo: c?.jobNo ?? "", item: c?.item ?? "", details: c?.details ?? "", pallets: s.pallets, perPallet: c?.perPallet ?? null, qty: c?.perPallet ? c.perPallet * s.pallets : null, orderQty: c?.orderQty ?? null, waitingPallets: c?.waitingPallets ?? null });
      continue;
    }
    const n = notes.find((x) => x.id === id);
    for (const j of n?.jobs ?? []) {
      const c = cards.get(j.orderId);
      const per = j.qty && j.pallets ? Math.round(j.qty / j.pallets) : (c?.perPallet ?? null);
      out.push({ orderId: j.orderId, jobNo: j.jobNo, item: j.description || c?.item || "", details: j.details || c?.details || "", pallets: j.pallets, perPallet: per, qty: j.qty || null, orderQty: c?.orderQty ?? null, waitingPallets: null });
    }
  }
  return out;
}

function Lane(p: LaneProps) {
  const { t } = useT();
  const stops = p.plan?.stops ?? [];
  const pallets = stops.filter((s) => !s.skipped && !s.blocked).reduce((a, s) => a + s.pallets, 0);
  const target = p.drag !== null && !(p.drag.kind === "stop" && p.drag.deviceId === p.truck.id) && p.over !== null;
  const load = laneLoad(pallets + (target ? p.dragPallets : 0), p.capacity, p.trailer, true);
  const trip = p.plan?.trip;
  const locked = trip ? lockedState(trip.state) : false;
  const pins = storedPins(stops);
  const scanSum = laneScan(p.scan, p.truck.id);
  const dropZone = (index: number) => (
    <div
      key={`z${index}`}
      onDragOver={(e) => {
        if (!p.drag) return;
        e.preventDefault();
        e.stopPropagation();
        if (p.over !== index) p.onOver(index);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        p.onDrop(index);
      }}
      className={`mx-1 rounded transition-all ${p.drag ? "h-3" : "h-1"} ${p.over === index ? "h-2 bg-[#1B6FD8] shadow-[0_0_0_4px_rgba(27,111,216,.18)]" : ""}`}
    />
  );
  return (
    <section
      className={`flex min-h-0 flex-col overflow-hidden rounded-2xl border bg-card ${target ? "border-2 border-[#1B6FD8]" : "border-line"}`}
      style={{ borderTop: `5px solid ${p.truck.color}` }}
      aria-label={p.truck.name}
      onDragOver={(e) => {
        if (!p.drag) return;
        e.preventDefault();
        if (p.over === null) p.onOver(stops.length);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) p.onLeave();
      }}
      onDrop={(e) => {
        e.preventDefault();
        p.onDrop(p.over ?? stops.length);
      }}
    >
      <header className="flex flex-col gap-1.5 border-b border-line p-3">
        <div className="flex items-center gap-2">
          <span className="size-2.5 rounded-full" style={{ background: p.truck.color }} />
          <b className="text-base text-title">{p.truck.name}</b>
          {trip ? <span className="ms-auto rounded-full bg-soft px-2 py-0.5 text-[11px] font-bold text-ink">{trip.label}</span> : null}
          {locked ? <span title={t("dv2.lockedHint")} className="text-xs">🔒</span> : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-xs font-semibold text-muted">
          {p.plan?.startAt ? <span dir="ltr" className="tabular-nums">{fmtTime(p.plan.startAt)} → {fmtTime(p.plan.endAt)}</span> : null}
          <span>{t("dv2.stopsN", { n: stops.length })}</span>
          {p.live?.last ? <span>· {t("dv2.liveDone", { done: p.live.done, total: p.live.total })}</span> : null}
          {scanSum.ok + scanSum.warn + scanSum.idle > 0 ? (
            <span className={`rounded-full px-2 py-0.5 ${scanSum.warn ? "bg-[#FDF4E2] text-[#93650C]" : "bg-soft text-muted"}`} title={t("dv2.scan.lane", { ok: scanSum.ok, warn: scanSum.warn, idle: scanSum.idle })}>
              📦 {scanSum.warn ? t("dv2.scan.warnN", { n: scanSum.warn }) : t("dv2.scan.okN", { n: scanSum.ok, total: scanSum.ok + scanSum.idle })}
            </span>
          ) : null}
        </div>
        <WhereLine live={p.live} onFocus={p.onFocus} />
        {p.carrier ? null : (
          <>
            <div className="flex justify-between text-xs font-bold text-muted">
              <span>{t("dv2.pallets")}</span>
              <span className={`tabular-nums ${load.tone === "over" ? "text-late-ink" : ""}`} dir="ltr">{load.used}/{load.total}</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-soft">
              <i className="block h-full" style={{ width: `${load.pct * 100}%`, background: load.tone === "over" ? "#B42318" : load.tone === "amber" ? "#D99A1E" : "#1B7A4B" }} />
            </div>
          </>
        )}
        {target && load.tone === "over" ? <p className="rounded-lg bg-late px-2 py-1 text-xs font-bold text-late-ink">{t("dv2.overCap")}</p> : null}
        {p.plan?.manual ? (
          <button type="button" className="rounded-lg bg-[#FDF4E2] px-2 py-1 text-start text-xs font-bold text-[#93650C]" onClick={p.onAuto}>✋ {t("dv2.manualHint")}</button>
        ) : null}
      </header>
      {p.waiting.length ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-paper px-3 py-2 text-xs">
          <b className="text-[#93650C]">{t("dv2.notComputed", { n: p.waiting.length })}</b>
          <button type="button" className="ms-auto rounded-lg border border-line bg-card px-2 py-1 font-bold" onClick={p.onAuto}>⚡ {t("dv2.auto")}</button>
        </div>
      ) : null}
      <ol className="flex min-h-24 flex-1 flex-col overflow-y-auto px-2 py-1">
        {dropZone(0)}
        {stops.map((s, i) => {
          const lines = stopLines(s, p.notes, p.cards, p.taskTitles);
          const tone = windowTone(s);
          return (
            <li key={s.key} className="flex flex-col">
              <div
                draggable
                onDragStart={(e) => p.onStopDrag(e, s)}
                onDragEnd={p.onDragEnd}
                className={`grid cursor-grab grid-cols-[28px_1fr_auto] gap-x-2 gap-y-0.5 rounded-xl border border-transparent px-1.5 py-1.5 hover:border-[#C7D7F5] hover:bg-[#EEF3FB] ${s.skipped ? "opacity-60" : ""} ${p.drag?.kind === "stop" && p.drag.key === s.key ? "opacity-40" : ""}`}
              >
                <span className="row-span-4 grid size-6 place-items-center self-start rounded-full text-xs font-extrabold text-white" style={{ background: p.truck.color }}>{i + 1}</span>
                <b className="leading-tight text-title">{lines.map((l) => l.item || l.jobNo).filter(Boolean).join(" · ") || s.customer}</b>
                <span className="text-sm font-extrabold tabular-nums text-title" dir="ltr">{s.eta ? `${s.estimated ? "~" : ""}${fmtTime(s.eta)}` : "—"}</span>
                <span className="col-span-2 text-xs font-semibold text-muted">{s.customer}{s.address ? ` · ${s.address.split(",").at(-1)?.trim()}` : ""} · <span dir="ltr">{s.docNos.join(", ")}</span></span>
                {s.address ? <span data-place-address className="col-span-2 text-xs text-ink break-words">{s.address}</span> : null}
                {lines.some((l) => l.details) ? <span className="col-span-2 line-clamp-2 text-xs text-ink">{lines.map((l) => l.details).filter(Boolean).join(" · ")}</span> : null}
                <span className="col-span-2 flex flex-wrap items-center gap-1.5 text-xs">
                  {s.hours ? <span className={`rounded-full px-2 py-0.5 font-bold ${tone === "miss" ? "bg-late text-late-ink" : tone === "tight" ? "bg-[#FDF4E2] text-[#93650C]" : "bg-soft text-muted"}`} dir="ltr">{s.hours}</span> : null}
                  {lines.map((l) => (l.orderId.startsWith("task:") ? <span key={l.orderId} className="rounded-full bg-action-tint px-2 py-0.5 font-bold text-action-ink">{t("dv2.task.stop")}</span> : qtyText(l) ? <span key={l.orderId}><b dir="ltr" className="tabular-nums text-title">{qtyText(l)}</b> {t("dv2.units")}</span> : <span key={l.orderId}>{t("dv2.palletsShort", { n: l.pallets })}</span>))}
                  {stopScan(p.scan, p.truck.id, lines.map((l) => l.orderId)).map((r) => (
                    <ReadyChip key={`ready${r.orderId}`} ready={r.ready} inProduction={r.inProduction} />
                  ))}
                  {stopScan(p.scan, p.truck.id, lines.map((l) => l.orderId)).map((r) => (
                    <span key={`scan${r.orderId}`} data-scan={r.state} title={t(`dv2.scan.${r.state}` as MessageKey)} className={`rounded-full px-2 py-0.5 font-bold tabular-nums ${SCAN_TONE[scanTone(r.state)]}`} dir="ltr">📦 {scanText(r)}</span>
                  ))}
                  {tone === "miss" ? <span className="font-bold text-late-ink">{t("dv2.outOfWindow")}</span> : tone === "tight" ? <span className="font-bold text-[#93650C]">{t("dv2.tight", { n: s.margin ?? 0 })}</span> : null}
                  {s.skipped ? <span className="font-bold text-late-ink">{s.warnings.at(-1)}</span> : null}
                  <span className="ms-auto flex items-center gap-0.5">
                    <button type="button" aria-pressed={pins.includes(s.key)} title={t("dv2.pinHint")} aria-label={t("dv2.pin")} className={`rounded px-1 ${pins.includes(s.key) ? "bg-[#15324A] text-white" : "text-muted hover:bg-soft"}`} onClick={() => p.onPin(s.key)}>📌</button>
                    <button type="button" aria-label={t("dv2.up")} disabled={i === 0} className="rounded px-1 text-muted hover:bg-soft disabled:opacity-30" onClick={() => p.onMove(s.key, -1)}>↑</button>
                    <button type="button" aria-label={t("dv2.down")} disabled={i === stops.length - 1} className="rounded px-1 text-muted hover:bg-soft disabled:opacity-30" onClick={() => p.onMove(s.key, 1)}>↓</button>
                    {stopPlaceKeys(s).map((k) => (
                      <button key={k} type="button" data-place-open={k} aria-expanded={p.placeOpen === k} className="rounded px-1 text-[11px] font-bold text-muted hover:bg-soft" onClick={() => p.onPlace(k)}>{t("dp.otherPlace")}</button>
                    ))}
                    <button type="button" aria-label={t("dv2.remove")} className="rounded px-1 text-muted hover:bg-soft" onClick={() => p.onRemove(s.noteIds)}>✕</button>
                  </span>
                </span>
              </div>
              {stopPlaceKeys(s).filter((k) => p.placeOpen === k).map((k) => (
                <div key={k} className="px-1.5 pb-1.5">
                  <PlacePicker day={p.day} itemKey={k} customer={s.customer} onDone={() => p.onPlaceDone(k)} onError={p.onError} />
                </div>
              ))}
              {dropZone(i + 1)}
            </li>
          );
        })}
        {stops.length === 0 && !p.waiting.length ? <li className="m-2 rounded-xl border-2 border-dashed border-line p-4 text-center text-xs font-bold text-muted">{t("dv2.dropHere")}</li> : null}
      </ol>
      <footer className="flex flex-wrap gap-1.5 border-t border-line p-2">
        <button type="button" className={BTN} onClick={p.onAuto} disabled={!stops.length && !p.waiting.length}>⚡ {t("dv2.auto")}</button>
        {p.plan && p.plan.status === "approved" ? (
          <button type="button" className={BTN} onClick={() => p.onApprove(false)}>{t("dv2.unapprove")}</button>
        ) : (
          <button type="button" className={BTN} onClick={() => p.onApprove(true)} disabled={!p.plan || p.plan.stale || !stops.length}>✓ {t("dv2.approve")}</button>
        )}
      </footer>
    </section>
  );
}

const TASK_WHEN_TONE: Record<string, string> = { late: "bg-late text-late-ink", day: "bg-[#FDF4E2] text-[#93650C]", customer: "bg-action-tint text-action-ink", area: "bg-action-tint text-action-ink", any: "bg-soft text-muted" };

/** כרטיס משימה לנהג במאגר: הכותרת ותג "למה היום" (יום / באיחור / אצל לקוח / באזור / בלי מועד) */
function TaskCard({ task, picked, dragging, onToggle, onDragStart, onDragEnd, onCancel }: { task: DayPlanView["tasks"][number]; picked: boolean; dragging: boolean; onToggle: () => void; onDragStart: (e: React.DragEvent) => void; onDragEnd: () => void; onCancel: () => void }) {
  const { t } = useT();
  const reason = task.reason || "any";
  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      aria-pressed={picked}
      data-task={task.id}
      onClick={onToggle}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onToggle())}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={`grid cursor-grab gap-0.5 rounded-xl border border-dashed border-[#1B6FD8] bg-[#F4F8FE] px-3 py-2 text-start ${picked ? "outline outline-2 outline-[#1B6FD8]" : ""} ${dragging ? "opacity-40" : ""}`}
    >
      <div className="flex items-start gap-2">
        <b className="flex-1 leading-tight text-title">🛠 {task.title}</b>
        <button type="button" aria-label={t("dv2.task.cancel")} title={t("dv2.task.cancel")} className="rounded px-1 text-muted hover:bg-soft" onClick={(e) => { e.stopPropagation(); onCancel(); }}>✕</button>
      </div>
      {task.customer || task.address ? <span className="text-xs font-semibold text-muted">{task.customer}{task.address ? ` · ${task.address}` : ""}</span> : null}
      {task.instructions ? <span className="line-clamp-2 text-xs text-ink">{task.instructions}</span> : null}
      <div className="mt-0.5 flex flex-wrap items-center gap-1">
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${TASK_WHEN_TONE[reason]}`}>{t(`dv2.task.when.${reason}` as MessageKey)}</span>
        <span className="text-[11px] font-semibold text-muted" dir="ltr">{task.minutes}′</span>
      </div>
    </div>
  );
}

const SCAN_TONE: Record<ScanTone, string> = { ok: "bg-ok text-ok-ink", warn: "bg-[#FDF4E2] text-[#93650C]", risk: "bg-late text-late-ink", idle: "bg-soft text-muted" };

const FIELD = "h-10 rounded-lg border border-line bg-paper px-3 text-sm";

/** "+ משימה": כותרת, הוראות, לקוח / כתובת / איש קשר / טלפון, דקות, ומתי */
function TaskDialog({ form, day, onChange, onSave, onClose }: { form: TaskForm; day: string; onChange: (f: TaskForm) => void; onSave: (f: TaskForm) => Promise<boolean>; onClose: () => void }) {
  const { t } = useT();
  const set = (k: keyof TaskForm, v: string) => onChange({ ...form, [k]: v } as TaskForm);
  const label = (k: MessageKey, child: React.ReactNode) => (
    <label className="flex flex-col gap-1 text-xs font-bold text-muted">
      {t(k)}
      {child}
    </label>
  );
  return (
    <div role="dialog" aria-modal="true" aria-label={t("dv2.task.new")} className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-3" onClick={onClose}>
      <form
        className="flex max-h-[90vh] w-full max-w-lg flex-col gap-3 overflow-y-auto rounded-2xl bg-card p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (form.title.trim()) void onSave(form);
        }}
      >
        <h3 className="text-base font-bold text-title">{t("dv2.task.new")}</h3>
        {label("dv2.task.f.title", <input className={FIELD} value={form.title} onChange={(e) => set("title", e.target.value)} required maxLength={200} autoFocus />)}
        {label("dv2.task.f.instructions", <textarea className="min-h-20 rounded-lg border border-line bg-paper px-3 py-2 text-sm" value={form.instructions} onChange={(e) => set("instructions", e.target.value)} maxLength={2000} />)}
        <div className="grid grid-cols-2 gap-2">
          {label("dv2.task.f.customer", <input className={FIELD} value={form.customer} onChange={(e) => set("customer", e.target.value)} maxLength={200} />)}
          {label("dv2.task.f.address", <input className={FIELD} value={form.address} onChange={(e) => set("address", e.target.value)} maxLength={300} />)}
          {label("dv2.task.f.contact", <input className={FIELD} value={form.contact} onChange={(e) => set("contact", e.target.value)} maxLength={120} />)}
          {label("dv2.task.f.phone", <input className={FIELD} dir="ltr" inputMode="tel" value={form.phone} onChange={(e) => set("phone", e.target.value)} maxLength={40} />)}
          {label("dv2.task.f.minutes", <input className={FIELD} dir="ltr" inputMode="numeric" value={form.minutes} onChange={(e) => set("minutes", e.target.value)} />)}
          {label("dv2.task.f.when",
            <select className={FIELD} value={form.when} onChange={(e) => onChange({ ...form, when: e.target.value as TaskForm["when"], whenValue: e.target.value === "day" ? day : "" })}>
              <option value="any">{t("dv2.task.when.any")}</option>
              <option value="day">{t("dv2.task.w.day")}</option>
              <option value="customer">{t("dv2.task.w.customer")}</option>
              <option value="area">{t("dv2.task.w.area")}</option>
            </select>,
          )}
        </div>
        {form.when === "day" ? <DateInput className={FIELD} aria-label={t("dv2.task.w.day")} value={form.whenValue} onChange={(e) => set("whenValue", e.target.value)} /> : null}
        {form.when === "customer" || form.when === "area" ? <input className={FIELD} aria-label={t(form.when === "customer" ? "dv2.task.w.customer" : "dv2.task.w.area")} placeholder={t(form.when === "customer" ? "dv2.task.w.customerHint" : "dv2.task.w.areaHint")} value={form.whenValue} onChange={(e) => set("whenValue", e.target.value)} maxLength={200} /> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>{t("dv2.task.close")}</button>
          <button type="submit" className="inline-flex min-h-9 items-center rounded-lg bg-[#15324A] px-4 text-sm font-bold text-white disabled:opacity-50" disabled={!form.title.trim()}>{t("dv2.task.save")}</button>
        </div>
      </form>
    </div>
  );
}

/** כמה לשבץ: מונה במשטחים או ביחידות; "כל מה שממתין" = כמו קודם (בלי כמות) */
function QtyDialog({ item, truck, onClose, onAll, onPlan }: { item: PoolItem; truck: string; onClose: () => void; onAll: () => void; onPlan: (unit: QtyUnit, value: number) => void }) {
  const { t } = useT();
  const start = qtyStart(item);
  const [unit, setUnit] = useState<QtyUnit>(start.unit);
  const [value, setValue] = useState(String(start.value));
  const line = item.lines[0]!;
  const n = Number(value);
  const args = planQtyArgs(unit, n);
  const bump = (dir: 1 | -1) => setValue(String(stepQty(unit, Number.isFinite(n) ? n : 1, dir, line.perPallet)));
  return (
    <div role="dialog" aria-modal="true" aria-label={t("dv2.qty.title")} className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-3" onClick={onClose}>
      <form
        className="flex w-full max-w-sm flex-col gap-3 rounded-2xl bg-card p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (args) onPlan(unit, n);
        }}
      >
        <h3 className="text-base font-bold text-title">{t("dv2.qty.title")}</h3>
        <p className="text-sm font-semibold text-ink">{line.item || line.jobNo} → {truck}</p>
        <p className="text-xs font-semibold text-muted">{t("dv2.qty.waiting", { n: line.waitingPallets ?? item.pallets })}{line.perPallet ? ` · ${t("dv2.qty.per", { n: nf(line.perPallet) })}` : ""}</p>
        <div role="tablist" className="inline-flex self-start rounded-lg bg-soft p-0.5 text-xs font-bold">
          {(["pallets", "qty"] as QtyUnit[]).map((u) => (
            <button key={u} type="button" role="tab" aria-selected={unit === u} className={`rounded-md px-3 py-1.5 ${unit === u ? "bg-card text-title" : "text-muted"}`} onClick={() => { setUnit(u); setValue(String(u === "pallets" ? start.value : (line.perPallet ?? 1) * start.value)); }}>
              {t(u === "pallets" ? "dv2.qty.pallets" : "dv2.qty.units")}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" aria-label={t("dv2.qty.less")} className={BTN} onClick={() => bump(-1)}>−</button>
          <input className="h-10 w-28 rounded-lg border border-line bg-paper px-3 text-center text-lg font-bold tabular-nums" dir="ltr" inputMode="numeric" aria-label={t("dv2.qty.title")} value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d]/g, ""))} autoFocus />
          <button type="button" aria-label={t("dv2.qty.more")} className={BTN} onClick={() => bump(1)}>+</button>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>{t("dv2.task.close")}</button>
          <button type="button" className={BTN} onClick={onAll}>{t("dv2.qty.all")}</button>
          <button type="submit" className="inline-flex min-h-9 items-center rounded-lg bg-[#15324A] px-4 text-sm font-bold text-white disabled:opacity-50" disabled={!args}>{t("dv2.qty.plan")}</button>
        </div>
      </form>
    </div>
  );
}
