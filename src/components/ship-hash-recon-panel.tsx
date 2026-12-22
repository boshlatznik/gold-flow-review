/**
 * הגדרות → חשבשבת → ממתין למשלוח מול חשבשבת (the owner 1.12.2026). בעלים בלבד.
 * טוען את הפקעות שבתחנת המשלוח (shipHashJobs), שואל את חשבשבת דרך הסוכן את דוח "יתרה לאספקה" לכל פריט ולקוח (קריאה בלבד),
 * מסווג (rules/ship-hash-recon.ts) ומציג. סגירה — רק של מה שבטוח, דרך ההתאמה הקיימת (hashReconcile): תצוגה מקדימה, ואז החלה.
 * כל שורה נשמרת: הפקע עוד בתחנה ועם אותה כמות, אחרת לא נרשם כלום. מסמך H שנרשם מסומן שהוא כבר בחשבשבת, ולכן לא נשלח לשם.
 */
import { useMemo, useState } from "react";
import { hashAsk, hashReconcile, hashWait, shipHashJobs, type ReconcileLine } from "@/lib/mes/api";
import type { BalanceReport } from "@/lib/mes/rules/hash-balance";
import { classifyShipJobs, driveShipBatches, reconcileRowsOf, shipBatches, SHIP_RECON_REASON, type BatchFailure, type OrderFacts, type ShipBatch, type ShipClass, type ShipJob } from "@/lib/mes/rules/ship-hash-recon";
import { useT } from "@/lib/i18n";
import { needsReload } from "@/lib/skew";
import { israelYmd } from "@/lib/mes/rules/dates";
import type { MessageKey } from "@/lib/i18n/he";

const ORDER: ShipClass[] = ["sure", "partial", "doubt", "none"];
/** הפסקה בין שאלות לסוכן: אותו לקוח / לקוח חדש */
const ASK_GAP_MS = 500;
const CUSTOMER_GAP_MS = 2000;
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function askBalance(key: string, account: string): Promise<BalanceReport | null> {
  const started = Date.now();
  let got = await hashAsk({ data: { kind: "balance", params: { key, account } } });
  while (got.ok && !got.data.done && Date.now() - started < 120_000) got = await hashWait({ data: got.data.id });
  if (!got.ok || !got.data.done) return null;
  return (got.data.data as { report?: BalanceReport }).report ?? null;
}

export function ShipHashReconPanel() {
  const { t } = useT();
  // jobs: רק הפקעות של קבוצות שנבדקו (קבוצה שנכשלה לא נכנסת לטבלה ולא לסגירה)
  const [jobs, setJobs] = useState<ShipJob[]>([]);
  const [reports, setReports] = useState<Map<string, BalanceReport | null>>(new Map());
  const [failed, setFailed] = useState<BatchFailure[]>([]);
  const [stale, setStale] = useState(false);
  const [actions, setActions] = useState<Map<string, ReconcileLine["action"]>>(new Map());
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [previewed, setPreviewed] = useState(false);
  const [facts, setFacts] = useState<OrderFacts[]>([]);
  const draftOf = useMemo(() => new Map(facts.map((f) => [f.orderId, f.draftQty ?? 0])), [facts]);

  const verdicts = useMemo(() => classifyShipJobs(jobs, reports, facts), [jobs, reports, facts]);
  const rows = useMemo(() => reconcileRowsOf(jobs, verdicts).map((r) => ({ ...r, reason: SHIP_RECON_REASON })), [jobs, verdicts]);
  const jobOf = useMemo(() => new Map(jobs.map((j) => [j.woId, j])), [jobs]);
  const count = (c: ShipClass) => verdicts.filter((v) => v.cls === c).length;

  /** קבוצות שנבדקו נכנסות לטבלה מיד; נכשלות נשארות ב־failed עם "נסה שוב" לכל אחת */
  async function runBatches(batches: ShipBatch[]) {
    const out = await driveShipBatches({
      batches,
      ask: (p) => askBalance(p.itemCode.trim(), p.customerKey.trim()),
      pause,
      isFatal: needsReload,
      askGapMs: ASK_GAP_MS,
      customerGapMs: CUSTOMER_GAP_MS,
      onProgress: (b) => setBusy(t("shr.batch", { i: String(b.customerNo), n: String(b.customers) })),
      onBatchDone: (b, got) => {
        setReports((m) => new Map([...m, ...got]));
        setJobs((js) => [...js, ...b.jobs]);
      },
    });
    setFailed((f) => [...f.filter((x) => !batches.some((b) => b.id === x.batch.id)), ...out.failed]);
    if (out.fatal) setStale(true);
  }

  async function check() {
    setMsg(null);
    setJobs([]);
    setReports(new Map());
    setFailed([]);
    setStale(false);
    setActions(new Map());
    setPreviewed(false);
    setBusy(t("shr.loading"));
    try {
      const res = await shipHashJobs();
      if (!res.ok) throw new Error(res.error);
      const { jobs: list, facts } = res.data;
      if (!list.length) {
        setMsg({ ok: true, text: t("shr.empty") });
        return;
      }
      setFacts(facts);
      await runBatches(shipBatches(list));
    } catch (e) {
      if (needsReload(e)) setStale(true);
      else setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy("");
    }
  }

  async function retry(b: ShipBatch) {
    setMsg(null);
    setStale(false);
    setActions(new Map());
    setPreviewed(false);
    try {
      await runBatches([b]);
    } finally {
      setBusy("");
    }
  }

  async function run(apply: boolean) {
    if (!rows.length) return;
    if (apply && !window.confirm(t("shr.confirm", { n: String(rows.length) }))) return;
    setBusy(t(apply ? "shr.apply" : "shr.preview", { n: String(rows.length) }));
    const res = await hashReconcile({ data: { apply, rows } });
    setBusy("");
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    const byJob = new Map(res.data.lines.map((l) => [l.job, l.action]));
    setActions(new Map(verdicts.map((v) => [v.woId, byJob.get(v.woNo)!]).filter((x): x is [string, ReconcileLine["action"]] => Boolean(x[1]))));
    setPreviewed(!apply);
    if (apply) {
      const n = (a: ReconcileLine["action"]) => String(res.data.lines.filter((l) => l.action === a).length);
      setMsg({ ok: true, text: t("shr.applied", { close: n("close"), changed: n("changed"), done: n("done"), missing: n("missing") }) });
    }
  }

  function download() {
    const table = verdicts.map((v) => {
      const j = jobOf.get(v.woId)!;
      return { draftQty: draftOf.get(j.orderId) ?? 0, job: v.woNo, customer: j.customer, item: j.itemCode, customerOrder: j.orderNo, qty: j.qty, cls: v.cls, reason: v.reason, hashOrder: v.hashOrder, supplied: v.supplied, need: v.need, group: v.group, docs: v.docs, record: v.record };
    });
    const url = URL.createObjectURL(new Blob([JSON.stringify(table, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `ship-hash-recon-${israelYmd()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const shown = [...verdicts].sort((a, b) => ORDER.indexOf(a.cls) - ORDER.indexOf(b.cls) || a.woNo.localeCompare(b.woNo));

  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3" aria-label={t("shr.title")}>
      <h2 className="text-lg font-bold text-title">{t("shr.title")}</h2>
      <p className="text-sm text-muted">{t("shr.intro")}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="h-10 rounded-md border border-line px-4 text-sm font-semibold disabled:opacity-50" disabled={Boolean(busy)} onClick={() => void check()}>
          {t("shr.check")}
        </button>
        {rows.length ? (
          <button type="button" className="h-10 rounded-md border border-line px-4 text-sm font-semibold disabled:opacity-50" disabled={Boolean(busy)} onClick={() => void run(false)}>
            {t("shr.preview")}
          </button>
        ) : null}
        {rows.length && previewed ? (
          <button type="button" className="h-10 rounded-md bg-action px-4 text-sm font-bold text-header disabled:opacity-50" disabled={Boolean(busy)} onClick={() => void run(true)}>
            {t("shr.apply", { n: String(rows.length) })}
          </button>
        ) : null}
        {verdicts.length ? (
          <button type="button" className="h-10 rounded-md border border-line px-4 text-sm font-semibold disabled:opacity-50" onClick={download}>
            {t("shr.download")}
          </button>
        ) : null}
      </div>
      {busy ? <p className="text-sm text-muted">{busy}</p> : null}
      {stale ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm font-semibold text-red-700">
          <span>{t("shr.skew")}</span>
          <button type="button" className="h-9 rounded-md bg-action px-3 text-sm font-bold text-header" onClick={() => window.location.reload()}>
            {t("shr.reload")}
          </button>
        </div>
      ) : null}
      {failed.length ? (
        <div className="grid gap-1 text-sm">
          <p className="font-semibold text-red-700">{t("shr.partial", { n: String(failed.length) })}</p>
          {failed.map((f) => (
            <div key={f.batch.id} className="flex flex-wrap items-center gap-2 text-red-700">
              <span>{t("shr.batchFailed", { customer: f.batch.customer, error: f.error })}</span>
              <button type="button" className="h-8 rounded-md border border-line px-3 text-sm font-semibold text-title disabled:opacity-50" disabled={Boolean(busy)} onClick={() => void retry(f.batch)}>
                {t("shr.retry")}
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {msg ? <p className={msg.ok ? "text-sm font-semibold text-emerald-700" : "text-sm font-semibold text-red-700"}>{msg.text}</p> : null}
      {verdicts.length ? (
        <>
          <p className="text-sm font-semibold">{t("shr.sum", { sure: String(count("sure")), partial: String(count("partial")), doubt: String(count("doubt")), none: String(count("none")) })}</p>
          <div className="max-h-[32rem] overflow-auto rounded-lg border border-line">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-start">
                  <th className="p-1 text-start">{t("shr.col.job")}</th>
                  <th className="p-1 text-start">{t("shr.col.customer")}</th>
                  <th className="p-1 text-start">{t("shr.col.item")}</th>
                  <th className="p-1 text-start">{t("shr.col.qty")}</th>
                  <th className="p-1 text-start">{t("shr.col.order")}</th>
                  <th className="p-1 text-start">{t("shr.col.supplied")}</th>
                  <th className="p-1 text-start">{t("shr.col.docs")}</th>
                  <th className="p-1 text-start">{t("shr.col.draft")}</th>
                  <th className="p-1 text-start">{t("shr.col.cls")}</th>
                  <th className="p-1 text-start">{t("shr.col.reason")}</th>
                  {actions.size ? <th className="p-1 text-start">{t("shr.col.action")}</th> : null}
                </tr>
              </thead>
              <tbody>
                {shown.map((v) => {
                  const j = jobOf.get(v.woId)!;
                  const action = actions.get(v.woId);
                  return (
                    <tr key={v.woId} className="border-t border-line align-top">
                      <td className="p-1 font-mono">{v.woNo}</td>
                      <td className="p-1">{j.customer}</td>
                      <td className="p-1 font-mono">{j.itemCode}</td>
                      <td className="p-1 tabular-nums">{j.qty.toLocaleString("he-IL")}</td>
                      <td className="p-1 font-mono">{v.hashOrder}</td>
                      <td className="p-1 tabular-nums">{v.supplied ? `${v.supplied.toLocaleString("he-IL")} / ${v.need.toLocaleString("he-IL")}` : ""}</td>
                      <td className="p-1 font-mono text-xs">{v.docs.map((d) => `${d.n} (${d.q.toLocaleString("he-IL")}, ${d.d.slice(6, 8)}.${d.d.slice(4, 6)}.${d.d.slice(2, 4)})`).join(" · ")}</td>
                      <td className="p-1 tabular-nums">{draftOf.get(j.orderId) ? draftOf.get(j.orderId)!.toLocaleString("he-IL") : ""}</td>
                      <td className="p-1 font-semibold">{t(`shr.cls.${v.cls}` as MessageKey)}</td>
                      <td className="p-1">{t(`shr.r.${v.reason}` as MessageKey)}</td>
                      {actions.size ? <td className="p-1">{action ? t(`shr.a.${action}` as MessageKey) : ""}</td> : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  );
}
