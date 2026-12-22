import { CustomerOrder } from "@/components/customer-order";
import { createFileRoute, Link } from "@tanstack/react-router";
import { LIVE_POLL_MS, startPolling } from "@/lib/poll";
import { useEffect, useState } from "react";
import { Note, Shell } from "@/components/mes-ui";
import { liveStations, type LiveStation } from "@/lib/mes/api";
import { centerName, PHASE_LABEL } from "@/lib/mes/catalog";
import { dueLabel } from "@/lib/mes/rules/due-waiting";

export const Route = createFileRoute("/_app/live")({
  component: LivePage,
});

function LivePage() {
  const [stations, setStations] = useState<LiveStation[]>([]);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    async function load() {
      try {
        const res = await liveStations();
        if (!live) return;
        if (!res.ok) setError(res.error);
        else {
          setError("");
          setStations(res.data);
        }
      } catch {
        if (live) setError("לא הצלחתי לטעון זמן אמת");
      } finally {
        if (live) setLoaded(true);
      }
    }
    // רק כשהמסך מוצג (לא בלשונית ברקע). כל 20 שניות, לא 8: כל רענון הוא קריאה לשרת, וזה מה שחרג ממכסת Vercel ב־5.11 (בעלים 7.11)
    const stop = startPolling(() => void load(), LIVE_POLL_MS);
    return () => {
      live = false;
      stop();
    };
  }, []);

  return (
    <Shell
      title="זמן אמת"
      backTo="/floor"
      hint="מה רץ עכשיו בכל תחנה וכמה פקעות ממתינות. נכנסים לתחנה כדי לקבוע את סדר הפקעות: בגרירה למעלה ולמטה. בלי סדר ידני, התור מסודר לפי תאריך האספקה."
    >
      <div className="flex flex-1 flex-col gap-3 p-3">
        <Note text={error} />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {stations.map((station) => {
            const manual = station.jobs.some((job) => job.manual);
            return (
              <Link
                key={station.centerId}
                to="/live/$centerId"
                params={{ centerId: station.centerId }}
                className="flex flex-col gap-2 rounded-md border border-line bg-card p-3 transition-colors hover:border-action active:bg-action/10"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg font-semibold">{centerName(station.centerId)}</h2>
                  <span className="text-sm text-muted">
                    {station.jobs.length === 0 ? "אין פקעות בתור" : `${station.jobs.length} פקעות בתור`}
                  </span>
                </div>
                <ul className="flex flex-col gap-1">
                  {station.machines.map((machine) => (
                    <li
                      key={machine.machineId}
                      className={`flex items-center justify-between gap-2 rounded-md px-2 py-1 text-sm ${
                        machine.phase === "setup" ? "bg-setup text-ink" : machine.phase === "run" ? "bg-run text-run-ink" : "bg-paper text-muted"
                      }`}
                    >
                      <span className="font-semibold">{machine.machineName}</span>
                      <span className="truncate">
                        {machine.woId ? `${PHASE_LABEL[machine.phase ?? ""] ?? machine.phase} · פקע ${machine.woNo}` : "פנויה"}
                      </span>
                    </li>
                  ))}
                </ul>
                {station.jobs.length > 0 ? (
                  <ol className="flex flex-col gap-0.5 text-sm">
                    {station.jobs.slice(0, 3).map((job, index) => (
                      <li key={job.id} className="flex justify-between gap-2">
                        <span>
                          {index + 1}. פקע {job.woNo}
                          <CustomerOrder orderNo={job.orderNo} className="ms-1 font-semibold" /> · {job.customer}
                        </span>
                        <span className="shrink-0 text-muted">{dueLabel(job.dueDate, job.dueWaiting)}</span>
                      </li>
                    ))}
                    {station.jobs.length > 3 ? <li className="text-muted">ועוד {station.jobs.length - 3}…</li> : null}
                  </ol>
                ) : null}
                <span className="mt-auto flex items-center justify-between pt-1 text-sm">
                  <span className="text-muted">{manual ? "סדר ידני" : "לפי תאריך אספקה"}</span>
                  <span className="font-semibold text-action-ink">סדר הפקעות ←</span>
                </span>
              </Link>
            );
          })}
        </div>
        {loaded && stations.length === 0 && !error ? <p className="text-sm text-muted">אין תחנות להצגה.</p> : null}
      </div>
    </Shell>
  );
}
