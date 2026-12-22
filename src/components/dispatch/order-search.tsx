/**
 * The owner's order search on /m (approved design "הזמנה אחת, שני יעדים", S02 · S22): one box, one tap, a card per job with a row per part —
 * state · source · time, where, who — and a truck's GPS on a line of its own marked "לא הוכחת מסירה". Fits a 390 px phone: everything wraps,
 * nothing scrolls sideways. Read only (ownerOrderSearch).
 */
import { useState } from "react";
import { Search } from "lucide-react";
import { ownerOrderSearch, type OwnerOrderJob } from "@/lib/mes/api";
import { traceLine, type TraceRow, type TraceTone } from "@/lib/mes/rules/order-trace";
import { useT, type MessageKey } from "@/lib/i18n";
import { safeCall } from "@/lib/safe-call";

const TONE: Record<TraceTone, string> = { done: "bg-ok text-ok-ink", gold: "bg-[#FBF5E6] text-[#8A6716]", risk: "bg-[#FDF4E2] text-[#93650C]", idle: "bg-soft text-muted" };

export function OrderSearch() {
  const { t, center } = useT();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [jobs, setJobs] = useState<OwnerOrderJob[] | null>(null);
  const [error, setError] = useState("");
  /** the words of a row: a station report names the station in the screen's language */
  const tr = (key: string, vars?: Record<string, string | number>) => t(key as MessageKey, key === "ot.src.report" && vars ? { ...vars, center: center(String(vars.center)) } : vars);
  const run = async () => {
    if (!q.trim()) return;
    setBusy(true);
    const r = await safeCall(() => ownerOrderSearch({ data: { q } }), { label: "ownerOrderSearch" });
    setBusy(false);
    if (r.ok) {
      setJobs(r.data);
      setError("");
    } else setError(r.error);
  };
  return (
    <section className="flex flex-col gap-2" data-testid="order-search">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <input
          className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-card px-3"
          dir="auto"
          inputMode="search"
          aria-label={t("ot.title")}
          placeholder={t("ot.placeholder")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit" disabled={busy} className="flex h-11 items-center gap-1 rounded-xl bg-action px-3 font-bold text-action-on">
          <Search className="size-4" aria-hidden />
          {busy ? t("ot.searching") : t("ot.search")}
        </button>
      </form>
      {error ? <p role="alert" className="text-sm font-semibold text-late-ink">{error}</p> : null}
      {jobs && !jobs.length ? <p className="text-sm text-muted">{t("ot.none")}</p> : null}
      {(jobs ?? []).map((j) => (
        <article key={j.orderId} className="flex flex-col gap-2 rounded-2xl border border-line bg-card p-3">
          <div className="flex flex-col">
            <b className="break-words text-title">{t("ot.job", { job: j.jobNo, item: j.item })}</b>
            <span className="break-words text-xs text-muted">{t("ot.order", { order: j.orderNo || "—", customer: j.customer })}</span>
          </div>
          <ul className="flex flex-col gap-2">
            {j.rows.map((r, i) => <Row key={i} row={r} tr={tr} />)}
          </ul>
        </article>
      ))}
    </section>
  );
}

function Row({ row, tr }: { row: TraceRow; tr: (key: string, vars?: Record<string, string | number>) => string }) {
  return (
    <li className="flex flex-col gap-0.5 rounded-xl border border-line p-2" data-row-tone={row.tone}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <b className="text-title">{tr(row.title.key, row.title.vars)}</b>
        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${TONE[row.tone]}`}>{tr(row.state.key, row.state.vars)}</span>
      </div>
      <span className="break-words text-sm text-ink">{tr(row.where.key, row.where.vars)}</span>
      <span className="break-words text-xs text-muted" data-line>{traceLine(row, tr)}</span>
      {row.who ? <span className="break-words text-xs text-muted">{tr("ot.by", { who: row.who })}</span> : null}
      {row.gps ? <span className="break-words text-xs font-semibold text-[#93650C]" data-gps>{tr(row.gps.key, row.gps.vars)}</span> : null}
    </li>
  );
}
