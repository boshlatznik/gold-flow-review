import { useEffect, useState } from "react";
import { BarButton, DataTable, Note } from "@/components/mes-ui";
import { costReport, importUsage, saveUnitPrice, snapshotStorage, type CostReport } from "@/lib/mes/api";
import { costCsv, monthOf } from "@/lib/mes/rules/cost";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/he";

/**
 * עלות חודשית משוערת לכל מפעל (/platform/plants, בעל הפלטפורמה בלבד): המדידה × מחיר ליחידה, פירוט לפי ספק ולפי מדד, החשבון
 * האמיתי מספק (כשיובא) מחולק לפי החלק במדידה, ייצוא CSV, עריכת המחירים ליחידה, ותמונת נפח המסד בלחיצה.
 */
export function PlatformCosts() {
  const { t } = useT();
  const [month, setMonth] = useState(() => monthOf(undefined));
  const [report, setReport] = useState<CostReport | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState("");
  const [busy, setBusy] = useState(false);
  const [prices, setPrices] = useState<Record<string, { price: string; per: string }>>({});
  const msg = (e: string) => (e.startsWith("cost.") ? t(e as MessageKey) : e);

  const load = async (m = month) => {
    const res = await costReport({ data: { month: m } });
    if (!res.ok) return setError(msg(res.error));
    setError("");
    setReport(res.data);
    setPrices(Object.fromEntries(res.data.prices.map((p) => [p.metric, { price: String(p.price), per: String(p.per) }])));
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run(fn: () => Promise<{ ok: boolean; error?: string }>) {
    setBusy(true);
    try {
      const res = await fn();
      if (!res.ok) setError(msg(res.error ?? ""));
      else await load();
    } finally {
      setBusy(false);
    }
  }

  function downloadCsv() {
    if (!report) return;
    const blob = new Blob([costCsv(report.month, report.plants)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `gold-flow-costs-${report.month}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const usd = (n: number) => `$${n.toFixed(n < 1 ? 4 : 2)}`;
  const plantName = (id: string, name: string) => (id === "" ? t("cost.platform") : name);
  const input = "min-h-9 rounded-lg border border-line bg-paper px-2";

  return (
    <section className="grid gap-2" aria-label={t("cost.title")} data-testid="platform-costs">
      <h2 className="font-bold text-title">{t("cost.title")}</h2>
      <p className="text-sm text-muted">{t("cost.hint")}</p>
      <Note text={error} />
      <div className="flex flex-wrap items-center gap-2">
        <input type="month" className={input} value={month} onChange={(e) => { setMonth(e.target.value); void load(e.target.value); }} aria-label={t("cost.month")} />
        <BarButton size="sm" onClick={downloadCsv} disabled={!report}>{t("cost.csv")}</BarButton>
        <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => void run(() => snapshotStorage())}>{t("cost.snapshot")}</BarButton>
        {report?.storageAt ? <span className="text-xs text-muted">{t("cost.storageAt", { day: report.storageAt })}</span> : null}
      </div>
      {report ? (
        <DataTable>
          <thead>
            <tr className="border-b border-line text-muted">
              {(["pf.plant", "cost.vercel", "cost.neon", "cost.ai", "cost.other", "cost.total", "cost.actual", ""] as const).map((k, i) => (
                <th key={i} className="px-2 py-2 text-right font-semibold">{k ? t(k) : ""}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.plants.map((p) => (
              <tr key={p.plantId || "platform"} className="border-b border-line align-top" data-plant={p.plantId}>
                <td className="px-2 py-2 font-semibold">{plantName(p.plantId, p.name)}</td>
                <td className="px-2 py-2">{usd(p.byProvider.vercel ?? 0)}</td>
                <td className="px-2 py-2">{usd(p.byProvider.neon ?? 0)}</td>
                <td className="px-2 py-2">{usd(p.byProvider.ai ?? 0)}</td>
                <td className="px-2 py-2">{usd(Object.entries(p.byProvider).filter(([k]) => !["vercel", "neon", "ai"].includes(k)).reduce((s, [, v]) => s + v, 0))}</td>
                <td className="px-2 py-2 font-semibold" data-total>{usd(p.total)}</td>
                <td className="px-2 py-2">{Object.keys(p.actual).length ? Object.entries(p.actual).map(([k, v]) => `${k} ${usd(v)}`).join(" · ") : "—"}</td>
                <td className="px-2 py-2">
                  <BarButton size="sm" tone="ghost" onClick={() => setOpen(open === p.plantId ? "-" : p.plantId)}>{t("cost.breakdown")}</BarButton>
                  {open === p.plantId ? (
                    <div className="mt-2 grid gap-1 text-xs">
                      {p.lines.length ? p.lines.map((l) => (
                        <div key={l.metric}>{t(`cost.m.${l.metric}` as MessageKey)}: {l.qty.toLocaleString()} → {usd(l.cost)}</div>
                      )) : <div className="text-muted">{t("cost.noUsage")}</div>}
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
      {report ? (
        <div className="grid gap-2 rounded-xl border border-line bg-card p-3">
          <b>{t("cost.importTitle")}</b>
          <p className="text-xs text-muted">{t("cost.importHint")}</p>
          {report.imports.map((imp) => (
            <div key={imp.provider} className="flex flex-wrap items-center gap-2 text-sm" data-provider={imp.provider}>
              <b className="w-20">{imp.provider}</b>
              {imp.configured ? (
                <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => void run(() => importUsage({ data: { provider: imp.provider, month: report.month } }))}>{t("cost.import")}</BarButton>
              ) : (
                <span className="text-muted">{t("cost.notConfigured")}</span>
              )}
              {imp.total !== null ? <span>{usd(imp.total)} · {fmtDateTime(imp.importedAt)}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
      {report ? (
        <div className="grid gap-2">
          <b>{t("cost.prices")}</b>
          {report.prices.map((p) => (
            <div key={p.metric} className="grid items-center gap-2 rounded-xl border border-line bg-card p-2 text-sm sm:grid-cols-[2fr_1fr_1fr_auto]">
              <span>
                {t(`cost.m.${p.metric}` as MessageKey)}
                <span className="block text-xs text-muted" dir="ltr">{p.note}</span>
              </span>
              <label className="flex items-center gap-1">
                {p.currency}
                <input className={`${input} w-24`} inputMode="decimal" value={prices[p.metric]?.price ?? ""} onChange={(e) => setPrices({ ...prices, [p.metric]: { ...prices[p.metric]!, price: e.target.value } })} aria-label={t("cost.price")} />
              </label>
              <label className="flex items-center gap-1">
                {t("cost.per")}
                <input className={`${input} w-28`} inputMode="numeric" value={prices[p.metric]?.per ?? ""} onChange={(e) => setPrices({ ...prices, [p.metric]: { ...prices[p.metric]!, per: e.target.value } })} aria-label={t("cost.per")} />
              </label>
              <BarButton size="sm" disabled={busy} onClick={() => void run(() => saveUnitPrice({ data: { metric: p.metric, price: Number(prices[p.metric]?.price), per: Number(prices[p.metric]?.per), note: p.note } }))}>{t("pf.save")}</BarButton>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
