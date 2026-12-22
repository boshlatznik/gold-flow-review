/**
 * רשימת העמסה למחסנאי (בעלים 17.11: "גם צד המחסנאי המסדר את היום למשלוח"). לפי סדר ההעמסה: מה שנמסר אחרון עולה ראשון.
 * לכל תחנה: הלקוח, התעודות ומספרי המשטחים, עם סימון ביד של מה שכבר עלה (בטלפון, נשמר רק על המסך). אפשר להדפיס.
 */
import { useState } from "react";
import { setLoaded, type DayNote, type DayPlan } from "@/lib/mes/api";
import { fmtDate } from "@/lib/mes/rules/dates";
import { loadingRows } from "@/lib/mes/rules/loading-list";
import type { WaitingJob } from "@/lib/mes/rules/job-parts";
import { useT } from "@/lib/i18n";
import { escapeHtml as esc } from "@/lib/html-escape";


export function LoadingList({ truck, deviceId, color, day, plan, notes, jobs, loadedNos, onClose }: { truck: string; deviceId: string; color: string; day: string; plan: DayPlan; notes: DayNote[]; jobs: WaitingJob[]; loadedNos: string[]; onClose: () => void }) {
  const { t: say } = useT();
  // "הועמס" נשמר (שלב 2): גם במסך אחר, ואצל הבוט
  const [up, setUp] = useState<Set<string>>(new Set(loadedNos));
  const [error, setError] = useState("");
  // שבב לכל משטח, גם לפקע בלי תעודה (LOGIX 0 באג 2)
  const rows = loadingRows(plan.stops, notes, jobs);
  const total = rows.reduce((a, r) => a + r.count, 0);
  const tickable = rows.flatMap((r) => (r.pallets.length ? r.pallets : [`stop:${r.stop.key}`]));
  const done = tickable.filter((p) => up.has(p)).length;
  const flip = (p: string) => {
    const on = !up.has(p);
    setUp((cur) => {
      const next = new Set(cur);
      if (on) next.add(p);
      else next.delete(p);
      return next;
    });
    const stopKey = p.startsWith("stop:") ? p.slice(5) : "";
    void setLoaded({ data: { day, deviceId, pallets: stopKey ? [] : [p], stopKey, loaded: on } }).then((r) => {
      if (!r.ok) setError(r.error);
    });
  };
  const print = () => {
    const win = window.open("", "_blank");
    if (!win) return;
    win.document.write(`<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>העמסה · ${esc(truck)}</title>
<style>body{font:bold 15px sans-serif;margin:12mm}h1{font-size:22px;margin:0 0 6px}table{width:100%;border-collapse:collapse}td,th{border:.6mm solid #000;padding:6px;text-align:right;vertical-align:top}td.box{width:14mm}</style></head><body>
<h1>העמסה · ${esc(truck)} · ${esc(fmtDate(day))} · ${total} משטחים</h1>
<p>עולה ראשון = נמסר אחרון.</p>
<table><tr><th>#</th><th>לקוח</th><th>תעודות</th><th>משטחים</th><th>✓</th></tr>${rows
      .map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.stop.customer)}<br>${esc(r.stop.address)}</td><td>${r.stop.docNos.map(esc).join("<br>")}</td><td>${r.pallets.length ? r.pallets.map(esc).join("<br>") : `${r.count}`}</td><td class="box"></td></tr>`)
      .join("")}</table></body></html>`);
    win.document.close();
    win.focus();
    win.print();
  };
  return (
    <div className="fixed inset-0 z-50 grid place-items-end bg-black/40 sm:place-items-center" role="dialog" aria-modal="true" aria-label={`רשימת העמסה, ${truck}`}>
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-card shadow-2xl sm:rounded-3xl">
        <header className="flex items-center gap-3 border-b border-line p-4" style={{ borderTop: `6px solid ${color}` }}>
          <div className="min-w-0 flex-1">
            <h3 className="text-xl font-bold text-title">העמסה · {truck}</h3>
            <p className="text-sm text-muted">{fmtDate(day)} · {total} משטחים · עולה ראשון = נמסר אחרון</p>
          </div>
          <span className="rounded-full bg-soft px-3 py-1 text-sm font-bold tabular-nums">{done}/{tickable.length}</span>
          <button type="button" className="grid size-11 place-items-center rounded-full bg-soft text-xl" aria-label="סגירה" onClick={onClose}>×</button>
        </header>
        {error ? <p className="px-4 pt-3 text-sm font-semibold text-late-ink" role="alert">{error}</p> : null}
        <ol className="grid gap-3 overflow-y-auto p-4">
          {rows.map((r, i) => (
            <li key={r.stop.key} className="grid gap-2 rounded-2xl border border-line p-3">
              <div className="flex items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-full text-lg font-bold text-white" style={{ background: color }}>{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-lg font-bold text-title">{r.stop.customer}</p>
                  <p className="text-sm text-muted"><bdi dir="ltr">{r.stop.docNos.join(", ")}</bdi> · {r.count} משטחים</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {(r.pallets.length ? r.pallets : [`stop:${r.stop.key}`]).map((p) => (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={up.has(p)}
                    onClick={() => flip(p)}
                    className={`min-h-12 rounded-xl border-2 px-4 text-base font-bold tabular-nums ${up.has(p) ? "border-ok-ink bg-ok text-ok-ink" : "border-line bg-card"}`}
                  >
                    {up.has(p) ? "✓ " : ""}
                    {p.startsWith("stop:") ? say("lx.load.allUp", { n: r.count }) : <bdi dir="ltr">{p}</bdi>}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ol>
        <footer className="flex gap-2 border-t border-line p-4">
          <button type="button" className="min-h-12 flex-1 rounded-xl bg-[#15324A] text-base font-bold text-white" onClick={print}>הדפסה</button>
          <button type="button" className="min-h-12 flex-1 rounded-xl border border-line text-base font-semibold" onClick={onClose}>סגירה</button>
        </footer>
      </div>
    </div>
  );
}
