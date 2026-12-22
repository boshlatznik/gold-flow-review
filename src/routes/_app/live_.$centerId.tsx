import { CustomerOrder } from "@/components/customer-order";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { LIVE_POLL_MS, startPolling } from "@/lib/poll";
import { LotTag } from "@/components/lot-tag";
import { JobInstructions } from "@/components/all-traits";
import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { BarButton, Note, Shell, useProfile } from "@/components/mes-ui";
import { clearRun, liveStations, saveStationOrder, type LiveCard, type QueueRow } from "@/lib/mes/api";
import { centerName, heNum, PHASE_LABEL } from "@/lib/mes/catalog";
import { dueLabel } from "@/lib/mes/rules/due-waiting";

export const Route = createFileRoute("/_app/live_/$centerId")({
  component: StationOrderPage,
});

/** סדר הפקעות בתחנה. ברירת המחדל: תאריך אספקה. מנהל גורר למעלה/למטה, והסדר נשמר לתור של כל המכונות בתחנה. */
function StationOrderPage() {
  const { centerId } = Route.useParams();
  const profile = useProfile();
  const navigate = useNavigate();
  const manager = profile.role === "manager";
  const [machines, setMachines] = useState<LiveCard[]>([]);
  const [jobs, setJobs] = useState<QueueRow[]>([]);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  /** "הוראות לפקע" של הפקע שעל המכונה: כל הניתוב, עריכה לפי ההרשאה */
  const [instr, setInstr] = useState<{ woId: string; woNo: string } | null>(null);
  const jobsRef = useRef<QueueRow[]>([]);
  const listRef = useRef<HTMLOListElement>(null);
  // בזמן גרירה או שמירה לא מרעננים מהשרת, אחרת השורה "קופצת" מתחת לאצבע
  const hold = useRef(false);

  const setOrder = (next: QueueRow[]) => {
    jobsRef.current = next;
    setJobs(next);
  };

  const load = useCallback(async () => {
    try {
      // רק התחנה הזו מהשרת (ביצועים, בעלים 7.11)
      const res = await liveStations({ data: centerId });
      if (hold.current) return;
      if (!res.ok) {
        setError(res.error);
        return;
      }
      const station = res.data.find((row) => row.centerId === centerId);
      setError("");
      setMachines(station?.machines ?? []);
      setOrder(station?.jobs ?? []);
    } catch {
      setError("לא הצלחתי לטעון את התחנה");
    }
  }, [centerId]);

  // רק כשהמסך מוצג (לא בלשונית ברקע). כל 20 שניות, לא 8: כל רענון הוא קריאה לשרת, וזה מה שחרג ממכסת Vercel ב־5.11 (בעלים 7.11)
  useEffect(() => startPolling(() => void load(), LIVE_POLL_MS), [load]);

  async function persist(next: QueueRow[]) {
    hold.current = true;
    setBusy(true);
    setSaved("");
    try {
      const res = await saveStationOrder({ data: { centerId, woIds: next.map((job) => job.id) } });
      if (!res.ok) setError(res.error);
      else {
        setError("");
        setSaved("הסדר נשמר. זה הסדר שהמכונות בתחנה יראו בתור.");
      }
    } catch {
      setError("לא הצלחתי לשמור את הסדר");
    } finally {
      hold.current = false;
      setBusy(false);
      await load();
    }
  }

  async function resetOrder() {
    hold.current = true;
    setBusy(true);
    setSaved("");
    try {
      const res = await saveStationOrder({ data: { centerId, reset: true } });
      if (!res.ok) setError(res.error);
      else setSaved("הסדר חזר לתאריך האספקה.");
    } finally {
      hold.current = false;
      setBusy(false);
      await load();
    }
  }

  function move(id: string, by: number) {
    const list = [...jobsRef.current];
    const from = list.findIndex((job) => job.id === id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= list.length) return;
    const [job] = list.splice(from, 1);
    list.splice(to, 0, job!);
    setOrder(list);
    void persist(list);
  }

  // גרירה עם pointer events: עובד עם עכבר וגם במגע בטאבלט
  function dragStart(event: ReactPointerEvent<HTMLElement>, id: string) {
    if (!manager || busy) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    hold.current = true;
    setDragId(id);
  }

  function dragMove(event: ReactPointerEvent<HTMLElement>) {
    if (!dragId || !listRef.current) return;
    const rows = Array.from(listRef.current.querySelectorAll<HTMLElement>("[data-job]"));
    const others = rows.filter((row) => row.dataset.job !== dragId);
    let index = others.findIndex((row) => {
      const rect = row.getBoundingClientRect();
      return event.clientY < rect.top + rect.height / 2;
    });
    if (index < 0) index = others.length;
    const current = jobsRef.current;
    const dragged = current.find((job) => job.id === dragId);
    if (!dragged) return;
    const rest = current.filter((job) => job.id !== dragId);
    const next = [...rest.slice(0, index), dragged, ...rest.slice(index)];
    if (next.some((job, i) => job.id !== current[i]?.id)) setOrder(next);
  }

  function dragEnd(before: string[]) {
    if (!dragId) return;
    setDragId(null);
    const after = jobsRef.current.map((job) => job.id);
    if (after.join() === before.join()) {
      hold.current = false;
      return;
    }
    void persist(jobsRef.current);
  }

  const startOrder = useRef<string[]>([]);
  const manual = jobs.some((job) => job.manual);
  const running = new Map(machines.filter((m) => m.woId).map((m) => [m.woId as string, m]));

  return (
    <Shell
      title={`זמן אמת · ${centerName(centerId)}`}
      backTo="/live"
      hint={
        manager
          ? "גוררים פקע בידית (⋮⋮) או בחצים כדי לקבוע את סדר העבודה בתחנה. הסדר נשמר מיד ומשמש את התור של כל המכונות בתחנה. בלי סדר ידני, הפקעות מסודרות לפי תאריך האספקה."
          : "סדר הפקעות בתחנה. את הסדר קובע המנהל."
      }
      actions={
        manager && manual ? (
          <BarButton tone="ghost" disabled={busy} onClick={() => void resetOrder()}>
            חזרה לסדר לפי תאריך אספקה
          </BarButton>
        ) : undefined
      }
    >
      <div className="flex flex-1 flex-col gap-3 p-3">
        <Note text={error || saved} />

        <section className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {machines.map((machine) => (
            <article
              key={machine.machineId}
              className={`flex items-center justify-between gap-2 rounded-md border border-line bg-card p-3 border-s-4 ${
                machine.phase === "setup" ? "border-s-[#c9891a]" : machine.phase === "run" ? "border-s-action" : "border-s-line"
              }`}
            >
              <div className="min-w-0">
                <p className="font-semibold">{machine.machineName}</p>
                <p className="truncate text-sm text-muted">
                  {machine.woId
                    ? `${PHASE_LABEL[machine.phase ?? ""] ?? machine.phase} · פקע ${machine.woNo} · ${machine.operatorName ?? ""} · טוב ${heNum(machine.goodQty)}`
                    : "פנויה"}
                </p>
              </div>
              {machine.woId ? (
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    className="h-10 rounded-md bg-action px-3 text-sm font-semibold text-title hover:bg-action-deep"
                    onClick={() =>
                      void navigate({ to: "/station/$woId", params: { woId: machine.woId! }, search: { machineId: machine.machineId } })
                    }
                  >
                    פתיחה
                  </button>
                  <button
                    type="button"
                    className="h-10 rounded-md border border-line px-3 text-sm font-semibold"
                    onClick={() => setInstr({ woId: machine.woId!, woNo: machine.woNo ?? "" })}
                  >
                    הוראות לפקע
                  </button>
                  {manager ? (
                    <button
                      type="button"
                      className="h-10 rounded-md border border-line px-3 text-sm font-semibold"
                      onClick={() => void clearRun({ data: machine.woId! }).then(() => load())}
                    >
                      שחרור
                    </button>
                  ) : null}
                </div>
              ) : null}
            </article>
          ))}
        </section>

        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold">סדר הפקעות בתחנה</h2>
          <span className="text-sm text-muted">{manual ? "סדר ידני" : "לפי תאריך אספקה"}</span>
        </div>

        <ol ref={listRef} className="flex flex-col gap-2">
          {jobs.map((job, index) => {
            const on = running.get(job.id);
            const fresh = manual && !job.manual;
            return (
              <li
                key={job.id}
                data-job={job.id}
                className={`flex items-stretch gap-2 rounded-xl border bg-card transition-shadow ${
                  dragId === job.id ? "border-action shadow-lg ring-2 ring-action/30" : "border-line"
                }`}
              >
                {manager ? (
                  <span
                    role="button"
                    aria-label={`גרירת פקע ${job.woNo}`}
                    className="grid w-10 shrink-0 cursor-grab touch-none place-items-center rounded-s-xl bg-paper text-muted active:cursor-grabbing"
                    onPointerDown={(event) => {
                      startOrder.current = jobsRef.current.map((row) => row.id);
                      dragStart(event, job.id);
                    }}
                    onPointerMove={dragMove}
                    onPointerUp={() => dragEnd(startOrder.current)}
                    onPointerCancel={() => dragEnd(startOrder.current)}
                  >
                    <GripVertical className="size-5" />
                  </span>
                ) : null}
                <button
                  type="button"
                  className="grid min-w-0 flex-1 grid-cols-2 gap-x-3 gap-y-0.5 py-2 text-right sm:grid-cols-4"
                  onClick={() => void navigate({ to: "/station/$woId", params: { woId: job.id }, search: { machineId: on?.machineId ?? "", center: centerId } })}
                >
                  <span className="text-lg font-bold">
                    {index + 1}. פקע {job.woNo}
                    <CustomerOrder orderNo={job.orderNo} className="block text-sm font-semibold" />
                  </span>
                  <span>{job.customer}</span>
                  <span className="text-muted">{job.itemCode}</span>
                  <span className="font-semibold">{heNum(job.qty)} יח׳</span>
                  <span className="col-span-2 text-sm sm:col-span-3">{job.description}</span>
                  <LotTag lot={job.lot} job={job} className="col-span-2 w-fit sm:col-span-3" />
                  <span className="text-sm text-muted">אספקה {dueLabel(job.dueDate, job.dueWaiting)}</span>
                  {on || fresh ? (
                    <span className="col-span-2 flex flex-wrap gap-2 text-xs sm:col-span-4">
                      {on ? (
                        <span className={`rounded px-2 py-0.5 font-semibold ${on.phase === "setup" ? "bg-setup text-ink" : "bg-run text-run-ink"}`}>
                          {PHASE_LABEL[on.phase ?? ""] ?? on.phase} על {on.machineName}
                        </span>
                      ) : null}
                      {fresh ? <span className="rounded bg-paper px-2 py-0.5 text-muted">הגיעה אחרי הסידור · בסוף התור</span> : null}
                    </span>
                  ) : null}
                </button>
                {manager ? (
                  <span className="flex shrink-0 flex-col">
                    <button
                      type="button"
                      aria-label="למעלה"
                      disabled={busy || index === 0}
                      className="grid w-10 flex-1 place-items-center text-muted hover:text-ink disabled:opacity-30"
                      onClick={() => move(job.id, -1)}
                    >
                      <ChevronUp className="size-5" />
                    </button>
                    <button
                      type="button"
                      aria-label="למטה"
                      disabled={busy || index === jobs.length - 1}
                      className="grid w-10 flex-1 place-items-center text-muted hover:text-ink disabled:opacity-30"
                      onClick={() => move(job.id, 1)}
                    >
                      <ChevronDown className="size-5" />
                    </button>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
        {jobs.length === 0 && !error ? <p className="text-sm text-muted">אין פקעות שממתינות בתחנה {centerName(centerId)}.</p> : null}
      </div>
      {instr ? (
        <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-label={`הוראות לפקע ${instr.woNo}`}>
          <section className="max-h-[85vh] w-full max-w-3xl overflow-auto rounded-xl border border-line bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-bold">הוראות לפקע {instr.woNo}</h2>
              <button type="button" className="font-semibold text-action-ink" onClick={() => setInstr(null)}>
                סגור
              </button>
            </div>
            <JobInstructions woId={instr.woId} current={centerId} onSaved={(text) => setSaved(text)} />
          </section>
        </div>
      ) : null}
    </Shell>
  );
}
