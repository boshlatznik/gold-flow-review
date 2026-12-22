/**
 * הגדרות ← תור ההדפסות (הבעלים 14.12.2026, חלופה A שלב 3): היומן הארוך שהיה בתחתית "מדפסות" — כך הגדרת המדפסת נשארת למעלה שם.
 * • מסמכים שנשלחו להדפסה (בעלים 1.11: "אתה תציין לאן הודפס", "אסור לאבד"): מה מחכה למדפסת, מה נכשל ("לשלוח שוב"), ולאן הודפס.
 * • מדבקות שנשלחו להדפסה (בעלים 8.11): "הודפס" = הסוכן מסר למדפסת. ביטול: אדמיניסטרציה, ייצור, בעלים (השרת בודק).
 * אותן פונקציות שרת כמו קודם (listKeptPrints, retryKeptPrint, listLabelPrints, cancelLabelPrints). מי רואה: כמו "מדפסות" — בעלים.
 */
import { useEffect, useState } from "react";
import { useProfile } from "@/components/mes-ui";
import { cancelLabelPrints, listKeptPrints, listLabelPrints, retryKeptPrint, type KeptPrint, type LabelPrintRow } from "@/lib/mes/printer-api";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { hasRole } from "@/lib/mes/rules/roles";
import { useT } from "@/lib/i18n";

export function PrintQueuePanel() {
  const { t } = useT();
  const [kept, setKept] = useState<number | null>(null);
  const [labels, setLabels] = useState<number | null>(null);
  const empty = kept === 0 && labels === 0;
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted">{t("pq.intro")}</p>
      <KeptPrints onCount={setKept} />
      <LabelPrints onCount={setLabels} />
      {empty ? <p className="rounded-xl border border-dashed border-line bg-card p-4 text-center text-sm text-muted">{t("pq.empty")}</p> : null}
    </div>
  );
}

function KeptPrints({ onCount }: { onCount: (n: number) => void }) {
  const { t, server } = useT();
  const [rows, setRows] = useState<KeptPrint[]>([]);
  const [error, setError] = useState("");
  const load = () =>
    void listKeptPrints().then((res) => {
      if (res.ok) {
        setRows(res.data);
        onCount(res.data.length);
      } else {
        setError(server(res.error));
        onCount(1);
      }
    });
  useEffect(load, []);
  if (!rows.length && !error) return null;
  const state = (r: KeptPrint) =>
    r.status === "done"
      ? t("pq.doc.done", { printer: r.printer }) + (r.finishedAt ? ` · ${fmtDateTime(r.finishedAt)}` : "")
      : r.status === "failed"
        ? t("pq.failed", { error: r.error })
        : r.status === "printing"
          ? t("pq.doc.sent", { printer: r.printer })
          : t("pq.doc.waiting", { printer: r.printer, time: fmtDateTime(r.createdAt) });
  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3" aria-label={t("pq.docs")}>
      <h3 className="font-bold text-title">{t("pq.docs")}</h3>
      <p className="text-xs text-muted">{t("pq.docsHint")}</p>
      {error ? <p className="text-sm text-hold-ink">{error}</p> : null}
      <ul className="grid gap-1 text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line pt-1">
            <span className="min-w-0 text-title">{r.detail}</span>
            <span className="flex items-center gap-2 text-xs text-muted">
              {state(r)}
              {r.status === "failed" ? (
                <button type="button" className="h-9 rounded-lg border border-line bg-card px-2 font-semibold text-title" onClick={() => void retryKeptPrint({ data: r.id }).then((res) => (res.ok ? load() : setError(server(res.error))))}>
                  {t("pq.retry")}
                </button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function LabelPrints({ onCount }: { onCount: (n: number) => void }) {
  const { t, server } = useT();
  const [rows, setRows] = useState<LabelPrintRow[]>([]);
  const [note, setNote] = useState("");
  // ביטול: אדמיניסטרציה, ייצור, בעלים (בעלים 8.11)
  const canCancel = hasRole(useProfile(), "admin", "production");
  const load = () =>
    void listLabelPrints().then((res) => {
      if (res.ok) {
        setRows(res.data);
        onCount(res.data.length);
      } else onCount(0);
    });
  useEffect(load, []);
  async function cancel(id = "") {
    const res = await cancelLabelPrints({ data: { id } });
    setNote(res.ok ? (res.data ? t("pq.cancelled", { n: res.data }) : t("pq.nothingToCancel")) : server(res.error));
    load();
  }
  if (!rows.length) return null;
  const waiting = rows.filter((r) => r.status === "queued");
  const state = (r: LabelPrintRow) =>
    r.status === "done" || r.status === "sent"
      ? t("pq.label.done")
      : r.status === "cancelled"
        ? t("pq.label.cancelled")
        : r.status === "failed"
          ? t("pq.failed", { error: r.error })
          : r.status === "printing"
            ? t("pq.label.printing")
            : t("pq.label.queued");
  return (
    <details open={waiting.length > 0 || undefined} className="rounded-xl border border-line bg-card p-3" aria-label={t("pq.labels")}>
      <summary className="cursor-pointer font-bold text-title">{t("pq.labelsCount", { n: rows.length })}</summary>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="h-9 rounded-lg border border-line bg-card px-3 text-sm font-semibold text-title" onClick={load}>
          {t("pq.refresh")}
        </button>
        {waiting.length && canCancel ? (
          <button type="button" className="h-9 rounded-lg border border-line bg-card px-3 text-sm font-semibold text-hold-ink" onClick={() => void cancel()}>
            {t("pq.cancelAll", { n: waiting.length })}
          </button>
        ) : null}
        <span className="text-xs text-muted">{t("pq.cancelHint")}</span>
      </div>
      {note ? <p className="mt-1 text-sm font-semibold">{note}</p> : null}
      <ul className="mt-2 grid gap-1 text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line pt-1">
            <span className="min-w-0 text-title">
              {fmtDateTime(r.createdAt)} · {r.printer} · {r.detail}
            </span>
            <span className={`flex items-center gap-2 text-xs ${r.status === "failed" ? "font-semibold text-hold-ink" : "text-muted"}`}>
              {state(r)}
              {r.agent ? ` · ${r.agent}` : ""}
              {r.status === "queued" && canCancel ? (
                <button type="button" className="h-9 rounded-lg border border-line bg-card px-2 font-semibold text-title" onClick={() => void cancel(r.id)}>
                  {t("pq.cancel")}
                </button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
