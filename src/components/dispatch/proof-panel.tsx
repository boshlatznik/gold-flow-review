/**
 * סידור משלוחים ← "מסירה ונייר" (LOGIX שלב 3): המתגים (בעלים), צילומי תעודות שנחתמו ביד שממתינים לאישור מנהל, חריגים אחרי N שעות,
 * ודוח השער לחשבשבת (קריאה בלבד, עם "אישור לחשבשבת בלי חתימה"). כבוי — רק המתגים, לבעלים.
 */
import { useCallback, useEffect, useState } from "react";
import { decidePaperProof, logixView, releaseHashWithoutSignature, setLogixSettings, setTruckTrial, uploadPaperProof, type LogixView } from "@/lib/mes/api";
import { fmtDate, fmtTime, israelYmd } from "@/lib/mes/rules/dates";
import { useT, type MessageKey } from "@/lib/i18n";

const CARD = "overflow-hidden rounded-2xl border border-line bg-card";
const HEAD = "flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-soft px-4 py-3";
const ROW = "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line p-3";
const BTN = "min-h-10 rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-soft disabled:opacity-50";
const MAIN = "min-h-10 rounded-lg bg-[#15324A] px-3 text-sm font-semibold text-white disabled:opacity-50";
const BADGE = "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold";
const RED = `${BADGE} bg-[#FDEEEE] text-late-ink`;
const AMBER = `${BADGE} bg-[#FBF5E6] text-[#7D5C12]`;
const GREY = `${BADGE} bg-soft text-muted`;
const MODE_LABEL: Record<LogixView["mode"], MessageKey> = { off: "lx.proof.modeOff", trial: "lx.proof.modeTrial", on: "lx.proof.modeOn" };

function readFile(file: File, failed: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ""));
    r.onerror = () => reject(new Error(failed));
    r.readAsDataURL(file);
  });
}

export function ProofPanel() {
  const { t } = useT();
  const [data, setData] = useState<LogixView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const r = await logixView();
    if (r.ok) setData(r.data);
    else setError(r.error);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const run = async (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    setBusy(true);
    setError("");
    const r = await fn();
    setBusy(false);
    if (!r.ok) return setError(r.error);
    await load();
  };
  if (!data) return <p className="text-sm text-muted">{error || t("lx.loading")}</p>;
  const save = (next: Partial<Pick<LogixView, "mode" | "paperHours" | "hashGate">>) =>
    run(() => setLogixSettings({ data: { mode: next.mode ?? data.mode, paperHours: next.paperHours ?? data.paperHours, hashGate: next.hashGate ?? data.hashGate } }));
  const upload = async (id: string, file: File | undefined) => {
    if (!file) return;
    const url = await readFile(file, t("lx.proof.fileNotRead"));
    await run(() => uploadPaperProof({ data: { id, mime: file.type || "image/jpeg", data: url } }));
  };
  const gateText = data.hashGate ? t("lx.proof.gateOn") : t("lx.proof.gateOff");
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {error ? <p role="alert" className="break-words rounded-xl bg-[#FDECEA] p-3 text-sm font-semibold text-[#8A1C12]">{error}</p> : null}
      <section className={CARD} aria-label={t("lx.proof.switches")}>
        <header className={HEAD}>
          <h3 className="min-w-0 break-words text-lg font-bold">{t("lx.proof.title", { mode: t(MODE_LABEL[data.mode]) })}</h3>
          <span className={data.hashGate ? RED : GREY}>
            {t("lxp.gate")}: {gateText}
          </span>
        </header>
        <div className="flex flex-col gap-3 p-4">
          <p className="break-words text-sm text-muted">{t("lx.proof.hint", { hours: data.paperHours, gate: gateText })}</p>
          {data.owner ? (
            <>
              <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-bold text-muted">{t("lxp.mode")}</span>
                  <div className="flex flex-wrap gap-1 rounded-xl bg-soft p-1" role="group" aria-label={t("lxp.mode")}>
                    {(["off", "trial", "on"] as const).map((m) => (
                      <button key={m} type="button" disabled={busy || data.mode === m} aria-pressed={data.mode === m} className={data.mode === m ? MAIN : `${BTN} border-transparent bg-transparent`} onClick={() => void save({ mode: m })}>
                        {t(MODE_LABEL[m])}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-bold text-muted">{t("lxp.gate")}</span>
                  <button type="button" disabled={busy} className={BTN} onClick={() => window.confirm(data.hashGate ? t("lx.proof.confirmGateOff") : t("lx.proof.confirmGateOn")) && void save({ hashGate: !data.hashGate })}>
                    {data.hashGate ? t("lx.proof.gateTurnOff") : t("lx.proof.gateTurnOn")}
                  </button>
                </div>
                <label className="flex flex-col gap-1.5 text-xs font-bold text-muted">
                  {t("lx.proof.hoursLabel")}
                  <input type="number" min={1} max={720} defaultValue={data.paperHours} className="h-10 w-24 rounded-lg border border-line bg-card px-2 text-sm" onBlur={(e) => Number(e.target.value) !== data.paperHours && void save({ paperHours: Number(e.target.value) })} />
                </label>
              </div>
              {data.mode === "trial" ? (
                <ul className="flex flex-wrap gap-2" aria-label={t("lx.proof.trialTrucks")}>
                  {data.trucks.map((tr) => {
                    const on = Boolean(tr.trialUntil) && tr.trialUntil >= israelYmd();
                    return (
                      <li key={tr.id} className="min-w-0 max-w-full">
                        <button type="button" disabled={busy} className={`${on ? MAIN : BTN} max-w-full break-words py-2 text-start`} onClick={() => void run(() => setTruckTrial({ data: { deviceId: tr.id, on: !on } }))}>
                          {tr.name}
                          {on ? ` · ${t("lx.proof.trialUntil", { date: fmtDate(tr.trialUntil) })}` : ` · ${t("lx.proof.startTrial")}`}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </>
          ) : null}
        </div>
      </section>

      {data.mode !== "off" ? (
        <section className={CARD} aria-label={t("lx.proof.photosAria")}>
          <header className={HEAD}>
            <h3 className="min-w-0 break-words text-lg font-bold">{t("lx.proof.photosTitle", { n: data.proofs.length })}</h3>
          </header>
          <div className="p-4">
            {data.proofs.length === 0 ? <p className="text-sm text-muted">{t("lx.proof.noPhotos")}</p> : null}
            <ul className="grid gap-3 lg:grid-cols-2">
              {data.proofs.map((p) => (
                <li key={p.id} className="flex min-w-0 items-start gap-3 rounded-xl border border-line p-3">
                  <a href={p.url} target="_blank" rel="noreferrer" className="shrink-0">
                    {p.mime.startsWith("image/") ? <img src={p.url} alt={t("lx.proof.photoAlt", { no: p.docNo })} className="h-28 w-24 rounded-lg border border-line object-cover" /> : <span className="underline">{t("lx.proof.openFile")}</span>}
                  </a>
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <p className="break-words font-bold">
                      <bdi dir="ltr">{p.docNo}</bdi> · {p.customer}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      <span className={GREY}>{p.kind === "driver" ? t("lx.proof.fromPhone") : t("lx.proof.fromOffice")}</span>
                      {p.hours >= data.paperHours ? <span className={RED}>{t("lx.proof.waitingTooLong")}</span> : null}
                    </div>
                    <p className="break-words text-xs text-muted">
                      {p.by} · {fmtDate(p.at)} {fmtTime(p.at)}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-2">
                      <button type="button" disabled={busy} className={MAIN} onClick={() => void run(() => decidePaperProof({ data: { id: p.id, approve: true, note: "" } }))}>
                        {t("lx.proof.approveDelivered")}
                      </button>
                      <button type="button" disabled={busy} className={BTN} onClick={() => { const note = window.prompt(t("lx.proof.whyRejected")) ?? ""; if (note.trim()) void run(() => decidePaperProof({ data: { id: p.id, approve: false, note } })); }}>
                        {t("lx.reject")}
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {data.mode !== "off" ? (
        <section className={CARD} aria-label={t("lx.exceptions")}>
          <header className={HEAD}>
            <h3 className="min-w-0 break-words text-lg font-bold">{t("lx.proof.unsignedTitle", { hours: data.paperHours, n: data.exceptions.length })}</h3>
          </header>
          <div className="p-4">
            {data.exceptions.length === 0 ? <p className="text-sm text-muted">{t("lx.proof.noneOk")}</p> : null}
            <ul className="flex flex-col gap-2">
              {data.exceptions.map((e) => (
                <li key={e.deliveryId} className={ROW}>
                  <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
                    <p className="break-words text-sm">
                      <b>
                        <bdi dir="ltr">{e.docNo}</bdi>
                      </b>{" "}
                      · {e.customer}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      <span className={RED}>{t("lx.proof.hours", { n: e.hours })}</span>
                      {e.truck ? <span className={GREY}>{e.truck}</span> : null}
                      {e.proof ? <span className={AMBER}>{t("lx.proof.photoWaiting")}</span> : null}
                    </div>
                  </div>
                  <label className={`${BTN} inline-flex cursor-pointer items-center`}>
                    {t("lx.proof.uploadSigned")}
                    <input type="file" accept="image/*,application/pdf" className="sr-only" disabled={busy} onChange={(ev) => void upload(e.deliveryId, ev.target.files?.[0])} />
                  </label>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      <section className={CARD} aria-label={t("lx.proof.gateAria")}>
        <header className={HEAD}>
          <h3 className="min-w-0 break-words text-lg font-bold">{data.hashGate ? t("lx.proof.gateStopped", { n: data.gate.length }) : t("lx.proof.gateWouldStop", { n: data.gate.length })}</h3>
          <span className={data.hashGate ? RED : GREY}>{gateText}</span>
        </header>
        <div className="flex flex-col gap-3 p-4">
          <p className="break-words text-sm text-muted">{t("lx.proof.gateHint")}</p>
          <ul className="flex flex-col gap-2">
            {data.gate.slice(0, 100).map((g) => (
              <li key={g.id} className={ROW}>
                <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
                  <p className="break-words text-sm">
                    <b>
                      <bdi dir="ltr">{g.docNo}</bdi>
                    </b>{" "}
                    · {g.customer}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <span className={data.hashGate ? RED : AMBER}>{g.why}</span>
                  </div>
                </div>
                <button type="button" disabled={busy} className={BTN} onClick={() => { const reason = window.prompt(t("lx.proof.whyNoSignature")) ?? ""; if (reason.trim()) void run(() => releaseHashWithoutSignature({ data: { id: g.id, reason } })); }}>
                  {t("lx.proof.releaseNoSignature")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
