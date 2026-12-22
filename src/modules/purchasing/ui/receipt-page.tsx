import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { closureRequest, receiptFile, receiptGet } from "@/modules/purchasing/api";
import type { ReceiptView } from "@/modules/purchasing/server/receive.server";

/**
 * קבלה אחת (מודול הרכש, חלק 5): מה הגיע מול ההזמנה, צילום תעודת הספק, ומצב בחשבשבת.
 * בעלים ואדמיניסטרציה: "קובץ לחשבשבת (ת.מ. רכש)" — קוד 23 עם הקישור לשורות ההזמנה (שורות 61/55), כמו שנקלט ב־16.11.
 * חלק 6: הכמות שנקראה מהתעודה לכל שורה, מה שהתעודה אומרת אחרת, ובשורה שהגיע בה חסר — "הספק לא ישלים": בקשה לסגור את היתרה.
 */
type Receipt = ReceiptView & { canFile: boolean };

const STATE: Record<string, MessageKey> = { "": "rcv.dWait", file: "rcv.dFile", verified: "rcv.dVerified", mismatch: "rcv.dMismatch" };
const isPdf = (url: string) => url.startsWith("data:application/pdf") || /\.pdf($|\?)/i.test(url);

export function ReceiptPage({ id }: { id: string }) {
  const { t, server, num } = useT();
  const [r, setR] = useState<Receipt | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [closed, setClosed] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    const res = await receiptGet({ data: id });
    if (res.ok) setR(res.data);
    else setError(res.error);
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function download() {
    setBusy(true);
    const res = await receiptFile({ data: { id } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    for (const [name, b64] of [["IMOVEIN.DOC", res.data.doc], ["IMOVEIN.PRM", res.data.prm]] as const) {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
    setInfo(t("rcv.fileDone", { number: res.data.number }));
    void load();
  }

  async function askClose(baseLineId: number) {
    setBusy(true);
    const res = await closureRequest({ data: { baseLineId, reason } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setClosing(null);
    setReason("");
    setClosed((c) => ({ ...c, [baseLineId]: res.data.status }));
  }

  return (
    <Shell title={r ? t("rcv.receipt", { number: r.numberText }) : t("rcv.receiptPlain")} backTo="/receive">
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-3 p-3">
        <Note text={server(error) || info} />
        {!r && !error ? <p className="text-sm text-muted">{t("rcv.loading")}</p> : null}
        {r ? (
          <>
            <section className="flex flex-col gap-1 rounded-xl border border-line bg-card p-3 text-sm">
              <b className="text-lg text-title">{r.supplierName || r.supplierKey}</b>
              <span className="text-muted">
                {t("rcv.po", { number: r.poNumber ?? "—" })}
                {r.noteNumber ? ` · ${t("rcv.supplierNote", { number: r.noteNumber })}` : ""} · {fmtDateTime(r.at)} · {r.by}
              </span>
              {r.note ? <span>{r.note}</span> : null}
              <span className={`font-semibold ${r.hashState === "verified" ? "text-run-ink" : r.hashState === "mismatch" ? "text-late-ink" : "text-muted"}`}>
                {STATE[r.hashState] ? t(STATE[r.hashState]!) : r.hashState}
                {r.hashDiff ? `: ${r.hashDiff}` : ""}
              </span>
            </section>
            <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-card">
              {r.lines.map((l) => (
                <li key={l.lineNo} className="flex flex-col gap-1 px-3 py-2 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="min-w-0 flex-1">
                      <b className="block text-title">{l.itemName || l.itemKey}</b>
                      <span className="text-xs text-muted">
                        {l.itemKey} · {t("rcv.ordered", { n: num(l.ordered) })} · {t("rcv.openBefore", { n: num(l.openBefore) })}
                        {l.noteQty !== null ? ` · ${t("rcv.inNote", { n: num(l.noteQty) })}` : ""}
                      </span>
                    </span>
                    <b className={l.qty < l.openBefore ? "text-late-ink" : "text-title"}>{t("rcv.arrivedN", { n: num(l.qty) })}</b>
                  </div>
                  {r.status === "approved" && l.qty < l.openBefore - 1e-9 ? (
                    closed[l.baseLineId] ? (
                      <span className="text-xs font-semibold text-run-ink">{closed[l.baseLineId] === "pending" ? t("rcv.closePending") : t("rcv.closeApproved")}</span>
                    ) : closing === l.baseLineId ? (
                      <span className="flex flex-wrap items-center gap-2">
                        <input
                          id={`close-reason-${l.lineNo}`}
                          className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-card px-2"
                          placeholder={t("rcv.closeReason")}
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                        />
                        <BarButton disabled={busy} onClick={() => void askClose(l.baseLineId)}>
                          {t("rcv.closeSend")}
                        </BarButton>
                        <BarButton tone="ghost" disabled={busy} onClick={() => setClosing(null)}>
                          {t("rcv.back")}
                        </BarButton>
                      </span>
                    ) : (
                      <button type="button" className="self-start text-xs font-semibold text-action-ink underline" onClick={() => setClosing(l.baseLineId)}>
                        {t("rcv.closeRest")}
                      </button>
                    )
                  ) : null}
                </li>
              ))}
            </ul>
            {r.noteWarn ? (
              <section className="flex flex-col gap-1 rounded-xl border border-line bg-card p-3 text-sm">
                <b className="text-title">{t("rcv.noteWarn")}</b>
                {r.noteWarn.split("\n").map((w) => (
                  <span key={w} className="text-risk-ink">
                    ⚠ {server(w)}
                  </span>
                ))}
              </section>
            ) : null}
            {r.photo && isPdf(r.photo) ? (
              <a href={r.photo} target="_blank" rel="noreferrer" className="text-sm font-semibold text-action-ink underline">
                {t("rcv.scanOpen")}
              </a>
            ) : r.photo ? (
              <img src={r.photo} alt={t("rcv.photoAlt")} className="w-full rounded-xl border border-line" />
            ) : (
              <p className="text-sm text-muted">{t("rcv.noPhoto")}</p>
            )}
            {r.canFile && r.hashState !== "verified" && r.hashState !== "mismatch" && r.status === "approved" ? (
              <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3 text-sm">
                <p className="text-xs text-muted">{t("rcv.fileHow")}</p>
                <div>
                  <BarButton disabled={busy} onClick={() => void download()}>
                    {r.fileAt ? t("rcv.fileAgain") : t("rcv.fileBtn")}
                  </BarButton>
                </div>
              </section>
            ) : null}
          </>
        ) : null}
      </div>
    </Shell>
  );
}
