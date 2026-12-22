/**
 * מחסן סופרמרקט, ייצור למלאי בלי הזמנה (0304, הבעלים 24.11): יתרה לכל לקוח+מק״ט (יוצר / נמשך / נשאר / פנוי), "ייצור למלאי" (הזמנה פנימית בלי מספר הזמנה,
 * לפי תכנית המלאי), והזמנות לקוח שמחכות לפתיחה ויש להן מלאי פנוי — "ספק מהמלאי" (משיכה עם מספר ההזמנה; היתרה נשארת לייצור). כל הטקסטים דרך t().
 */
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { showToast } from "@/components/toast";
import { useT } from "@/lib/i18n";
import { calloffForOrder, createStockBuild, stockBalanceView, type StockBalanceView } from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";
import { israelYmd, addDaysYmd } from "@/lib/mes/rules/dates";
import { matchesWords, searchWords } from "@/lib/mes/rules/stock-search";
import { DateInput } from "@/components/date-input";

const field = "h-11 rounded-md border border-line bg-card px-2 text-sm";

export function StockBuildPanel({ onChanged, query = "" }: { onChanged: () => void; query?: string }) {
  const { t, server } = useT();
  const [view, setView] = useState<StockBalanceView | null>(null);
  const [error, setError] = useState("");
  const [buildFor, setBuildFor] = useState<{ customer: string; itemCode: string } | null>(null);
  const [qty, setQty] = useState("");
  const [due, setDue] = useState(addDaysYmd(israelYmd(), 14));
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    void stockBalanceView().then((res) => {
      if (res.ok) setView(res.data);
      else setError(server(res.error));
    });
  }, [server]);
  useEffect(load, [load]);

  const done = () => {
    load();
    onChanged();
  };

  async function build() {
    if (!buildFor) return;
    setBusy(true);
    setError("");
    const res = await createStockBuild({ data: { ...buildFor, qty: Number(qty), dueDate: due } });
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    showToast(t("stockBuild.created", { job: res.data.jobNo }));
    setBuildFor(null);
    setQty("");
    done();
  }

  async function supply(orderId: string, jobNo: string) {
    setBusy(true);
    setError("");
    const res = await calloffForOrder({ data: { orderId } });
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    showToast(res.data.toProduce > 0 ? t("stockBuild.suppliedPart", { job: jobNo, n: heNum(res.data.fromStock), rest: heNum(res.data.toProduce) }) : t("stockBuild.supplied", { job: jobNo, n: heNum(res.data.fromStock) }));
    done();
  }

  if (!view) return error ? <Note text={error} /> : null;
  const words = searchWords(query);
  const rows = view.rows.filter((r) => matchesWords(words, [r.customer, r.itemCode, r.description]));
  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-3" aria-label={t("stockBuild.title")}>
      <h3 className="font-semibold">{t("stockBuild.title")}</h3>
      <p className="text-sm text-muted">{t("stockBuild.help")}</p>
      <Note text={error} />
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t("stockBuild.empty")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="text-muted">
              <tr>
                <th className="px-2 py-2 text-right">{t("stockBuild.col.customer")}</th>
                <th className="px-2 py-2 text-right">{t("stock.col.item")}</th>
                <th className="px-2 py-2 text-right">{t("stockBuild.col.built")}</th>
                <th className="px-2 py-2 text-right">{t("stockBuild.col.calledOff")}</th>
                <th className="px-2 py-2 text-right">{t("stockBuild.col.remaining")}</th>
                <th className="px-2 py-2 text-right">{t("stockBuild.col.free")}</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.customer}|${r.itemCode}`} className="border-t border-line">
                  <td className="px-2 py-2">{r.customer}</td>
                  <td className="px-2 py-2">
                    <bdi dir="ltr">{r.itemCode}</bdi>
                    {r.description ? <span className="line-clamp-2 block max-w-xs text-xs text-muted max-sm:line-clamp-none max-sm:max-w-none">{r.description}</span> : null}
                  </td>
                  <td className="px-2 py-2 tabular-nums">{heNum(r.built)}</td>
                  <td className="px-2 py-2 tabular-nums">{heNum(r.calledOff)}</td>
                  <td className="px-2 py-2 tabular-nums">{heNum(r.remaining)}</td>
                  <td className="px-2 py-2 tabular-nums">{heNum(r.free)}</td>
                  <td className="px-2 py-2">
                    <button type="button" className="min-h-10 rounded-md border border-line px-3 text-sm font-semibold" onClick={() => setBuildFor({ customer: r.customer, itemCode: r.itemCode })}>
                      {t("stockBuild.build")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {buildFor ? (
        <div className="grid gap-2 rounded-lg border border-line p-2" role="group" aria-label={t("stockBuild.build")}>
          <b>
            {t("stockBuild.build")} · {buildFor.customer} · <bdi dir="ltr">{buildFor.itemCode}</bdi>
          </b>
          <label className="grid gap-1 text-sm">
            {t("stockBuild.qty")}
            <input className={field} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^0-9]/g, ""))} />
          </label>
          <label className="grid gap-1 text-sm">
            {t("stockBuild.due")}
            <DateInput className={field} value={due} onChange={(e) => setDue(e.target.value)} />
          </label>
          <div className="flex gap-2">
            <BarButton disabled={busy || !Number(qty)} onClick={() => void build()}>
              {t("stockBuild.create")}
            </BarButton>
            <BarButton tone="ghost" onClick={() => setBuildFor(null)}>
              {t("common.close")}
            </BarButton>
          </div>
        </div>
      ) : null}
      {view.waiting.length ? (
        <div className="grid gap-2">
          <h4 className="text-sm font-semibold">{t("stockBuild.waiting")}</h4>
          <ul className="grid gap-1">
            {view.waiting.map((w) => (
              <li key={w.orderId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-2 text-sm">
                <span>
                  {w.customer} · <bdi dir="ltr">{w.itemCode}</bdi> · {t("stockBuild.order", { no: w.orderNo, job: w.jobNo })} · {heNum(w.qty - w.fromStock)}
                </span>
                <button type="button" disabled={busy} className="min-h-10 rounded-md border border-line px-3 font-semibold disabled:opacity-50" onClick={() => void supply(w.orderId, w.jobNo)}>
                  {t("stockBuild.supply")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
