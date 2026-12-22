/**
 * סידור משלוחים → "חריגים והצעות" (LOGIX שלב 2, צעד ה). מוצג רק כשהמודול logix_ops דולק במפעל.
 * למעלה: חריגים שנמצאו בנתונים (מובטח שעבר, משובץ ולא מוכן, תעודה ביותר מיום אחד, משאית מעל הקיבולת) עם "ראיתי".
 * למטה: הצעות של הבוט / הסוכן / המשרד. רק אדם מאשר או דוחה; תאריך מובטח נקבע רק כאן או בתכנון השבוע.
 */
import { useCallback, useEffect, useState } from "react";
import { ackLogixException, decideLogixProposal, logixExceptionsView, logixProposalsView, type LogixException, type LogixProposal } from "@/lib/mes/api";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { useT, type MessageKey } from "@/lib/i18n";
import type { T } from "@/lib/i18n/t";

const CARD = "grid gap-3 rounded-2xl border border-line bg-card p-4";
const BUTTON = "inline-flex min-h-10 items-center justify-center rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-soft disabled:opacity-50";
const PRIMARY = "inline-flex min-h-10 items-center justify-center rounded-lg bg-[#15324A] px-3 text-sm font-semibold text-white disabled:opacity-50";

const KIND_LABEL: Record<string, MessageKey> = {
  promise_passed: "lx.kind.promisePassed",
  planned_not_ready: "lx.kind.plannedNotReady",
  note_two_days: "lx.kind.noteTwoDays",
  truck_over_capacity: "lx.kind.truckOver",
};
const SEVERITY: Record<string, { label: MessageKey; tone: string }> = {
  high: { label: "lx.sev.high", tone: "bg-[#FDEEEE] text-late-ink" },
  warn: { label: "lx.sev.warn", tone: "bg-[#FBF5E6] text-title" },
  info: { label: "lx.sev.info", tone: "bg-soft text-muted" },
};
const SOURCE_LABEL: Record<string, MessageKey> = { bot: "lx.src.bot", agent: "lx.src.agent", office: "lx.src.office" };

function describe(e: LogixException, t: T["t"]): string {
  const d = e.details;
  const s = (k: string) => String(d[k] ?? "");
  if (e.kind === "promise_passed") return t("lx.desc.promisePassed", { no: s("jobNo"), customer: s("customer"), date: fmtDate(s("promised")) });
  if (e.kind === "planned_not_ready") return t("lx.desc.plannedNotReady", { no: s("jobNo"), customer: s("customer"), date: fmtDate(s("day")) });
  if (e.kind === "note_two_days") {
    const days = Array.isArray(d.assignments) ? (d.assignments as { day: string; truck: string }[]).map((a) => `${fmtDate(a.day)} (${a.truck})`).join(", ") : "";
    return `${s("document")} · ${s("customer")} · ${days}`;
  }
  if (e.kind === "truck_over_capacity") return `${t("lx.desc.truckOver", { truck: s("truck"), date: fmtDate(s("day")), pallets: s("pallets"), capacity: s("capacity") })}${d.withTrailerFits ? t("lx.desc.trailerFits") : ""}`;
  return e.subject;
}

function ProposalRow({ p, onDone }: { p: LogixProposal; onDone: () => Promise<void> }) {
  const { t } = useT();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const decide = async (approve: boolean) => {
    setBusy(true);
    setErr("");
    try {
      const r = await decideLogixProposal({ data: { id: p.id, approve, reason } });
      if (!r.ok) return setErr(r.error);
      await onDone();
    } catch {
      setErr(t("lx.decideFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="grid gap-2 rounded-xl border border-line p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          {p.kind === "promise" ? (
            <>
              <p className="font-bold text-title">{t("lx.promisedDate", { date: fmtDate(p.date) })}</p>
              <p className="text-muted">{t("lx.wo", { no: p.jobNo })}{p.customer ? ` · ${p.customer}` : ""}{p.requested && p.requested !== p.date ? ` · ${t("lx.requested", { date: fmtDate(p.requested) })}` : ""}</p>
              {p.currentPromised ? <p className="text-xs font-semibold text-late-ink">{t("lx.alreadyPromised", { date: fmtDate(p.currentPromised) })}</p> : null}
            </>
          ) : (
            <p className="font-bold text-title">{p.subject}</p>
          )}
          {p.text ? <p className="whitespace-pre-wrap text-muted">{p.text}</p> : null}
          <p className="text-xs text-muted">{t("lx.proposedBy")} {p.proposedKind === "bot" ? t("lx.logisticsBot") : p.proposedBy}{p.source && p.source !== "bot" ? ` (${SOURCE_LABEL[p.source] ? t(SOURCE_LABEL[p.source]!) : p.source})` : ""} · {fmtDateTime(p.createdAt)}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input className="h-10 min-w-[160px] flex-1 rounded-lg border border-line bg-card px-2 text-sm" placeholder={t("lx.reasonOptional")} aria-label={t("lx.reasonAria")} value={reason} onChange={(e) => setReason(e.target.value)} />
        <button type="button" className={PRIMARY} disabled={busy} onClick={() => void decide(true)}>{p.kind === "promise" ? t("lx.approvePromise") : t("lx.approve")}</button>
        <button type="button" className={BUTTON} disabled={busy} onClick={() => void decide(false)}>{t("lx.reject")}</button>
      </div>
      {err ? <p className="text-xs font-semibold text-late-ink" role="alert">{err}</p> : null}
    </li>
  );
}

export function LogixPanel() {
  const { t } = useT();
  const [includeAcked, setIncludeAcked] = useState(false);
  const [exceptions, setExceptions] = useState<LogixException[] | null>(null);
  const [proposals, setProposals] = useState<{ open: LogixProposal[]; decided: LogixProposal[] } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    setError("");
    try {
      const [e, p] = await Promise.all([logixExceptionsView({ data: { includeAcked } }), logixProposalsView()]);
      if (e.ok) setExceptions(e.data);
      else setError(e.error);
      if (p.ok) setProposals(p.data);
      else setError(p.error);
    } catch {
      setError(t("lx.loadFailed"));
    }
  }, [includeAcked, t]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <div className="grid gap-5">
      {error ? <p className="rounded-xl border border-late-ink/40 bg-[#FDEEEE] p-3 font-semibold text-late-ink" role="alert">{error}</p> : null}
      <section className={CARD} aria-label={t("lx.exceptions")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-bold text-title">{t("lx.exceptions")}</h3>
          <span className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={includeAcked} onChange={(e) => setIncludeAcked(e.target.checked)} />
              {t("lx.includeAcked")}
            </label>
            <button type="button" className={BUTTON} onClick={() => void load()}>{t("lx.refresh")}</button>
          </span>
        </div>
        <p className="text-sm text-muted">{t("lx.exceptionsHint")}</p>
        {exceptions === null ? <p className="text-sm text-muted">{t("lx.loading")}</p> : null}
        {exceptions?.length === 0 ? <p className="rounded-xl bg-ok p-3 text-sm font-semibold text-ok-ink">{t("lx.noExceptions")}</p> : null}
        <ul className="grid gap-2">
          {exceptions?.map((e) => {
            const sev = SEVERITY[e.severity] ?? SEVERITY.info!;
            return (
              <li key={e.id} className={`flex flex-wrap items-start justify-between gap-2 rounded-xl border p-3 text-sm ${e.ackAt ? "border-line opacity-70" : "border-line"}`}>
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-bold text-title">
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${sev.tone}`}>{t(sev.label)}</span>
                    {KIND_LABEL[e.kind] ? t(KIND_LABEL[e.kind]!) : e.kind}
                  </p>
                  <p className="text-muted">{describe(e, t)}</p>
                  <p className="text-xs text-muted">{t("lx.since", { when: fmtDateTime(e.createdAt) })}{e.ackAt ? ` · ${t("lx.seenBy", { who: String(e.ackBy ?? ""), when: fmtDateTime(e.ackAt) })}` : ""}</p>
                </div>
                {e.ackAt ? null : (
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={busy !== ""}
                    onClick={async () => {
                      setBusy(e.id);
                      try {
                        const r = await ackLogixException({ data: { id: e.id } });
                        if (!r.ok) setError(r.error);
                        await load();
                      } finally {
                        setBusy("");
                      }
                    }}
                  >
                    {busy === e.id ? t("lx.saving") : t("lx.seen")}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      <section className={CARD} aria-label={t("lx.proposals")}>
        <div className="flex items-baseline justify-between">
          <h3 className="text-lg font-bold text-title">{t("lx.proposals")}</h3>
          <span className="text-sm text-muted">{proposals?.open.length ?? 0}</span>
        </div>
        <p className="text-sm text-muted">{t("lx.proposalsHint")}</p>
        {proposals?.open.length === 0 ? <p className="text-sm text-muted">{t("lx.noProposals")}</p> : null}
        <ul className="grid gap-2 lg:grid-cols-2">
          {proposals?.open.map((p) => <ProposalRow key={p.id} p={p} onDone={load} />)}
        </ul>
        {proposals?.decided.length ? (
          <details className="text-sm">
            <summary className="cursor-pointer font-semibold text-muted">{t("lx.decidedRecent", { n: proposals.decided.length })}</summary>
            <ul className="mt-2 grid gap-1">
              {proposals.decided.map((p) => (
                <li key={p.id} className="text-muted">
                  {p.decision === "approved" ? t("lx.approved") : t("lx.rejected")} · {p.kind === "promise" ? `${t("lx.wo", { no: p.jobNo })}, ${fmtDate(p.date)}` : p.subject} · {p.decidedBy} {fmtDateTime(p.decidedAt)}
                  {p.reason ? ` · ${p.reason}` : ""}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>
    </div>
  );
}
