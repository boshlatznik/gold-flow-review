import { Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { paperCount, paperNeeds, paperReview, paperSyncDrafts } from "@/modules/purchasing/api-paper";
import { poNumberText } from "@/modules/purchasing/rules/order";
import { parseSheetSize } from "@/modules/purchasing/rules/paper";
import type { PaperNeedsView } from "@/modules/purchasing/server/paper.server";
import { HubTabs } from "@/modules/purchasing/ui/hub-tabs";

/**
 * "נייר לפקעות" (הבעלים 30.11.2026: "הזמנה אוטומטית של חומרים מתוך הג'וב עצמו"): מה הפקעות הפתוחות צריכות, מה יש במלאי, מה כבר הוזמן,
 * ומה חסר — לפי ספק וסוג נייר. "עדכון טיוטות" פותח / מעדכן טיוטות הזמנת רכש מקושרות לפקעות; האישור והשליחה לספק — במסך ההזמנה,
 * כמו היום (שום דבר לא נשלח מכאן). קליטות נייר עם פער או בלי הזמנה — לבדיקה. ספירת מלאי. מסך מנהל: עברית ואנגלית.
 */
export function PaperPage() {
  const { t, server, num } = useT();
  const [view, setView] = useState<PaperNeedsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [count, setCount] = useState({ material: "", gsm: "", size: "", sheets: "" });

  const load = useCallback(async () => {
    const res = await paperNeeds();
    if (res.ok) {
      setView(res.data);
      setError("");
    } else setError(res.error);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function sync() {
    setBusy(true);
    const res = await paperSyncDrafts();
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setInfo(t("pneed.synced", { lines: res.data.lines, removed: res.data.removed }));
    void load();
  }
  async function review(id: string) {
    const res = await paperReview({ data: { id } });
    if (!res.ok) return setError(res.error);
    void load();
  }
  async function saveCount() {
    const size = parseSheetSize(count.size);
    setBusy(true);
    const res = await paperCount({ data: { material: count.material, gsm: Number(count.gsm), w: size?.w ?? 0, l: size?.l ?? 0, sheets: Number(count.sheets), note: "" } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setInfo(t("pneed.counted", { diff: num(res.data.diff) }));
    setCount({ material: "", gsm: "", size: "", sheets: "" });
    void load();
  }

  const toCheck = (view?.receipts ?? []).filter((r) => r.warn.length && !r.reviewed);
  return (
    <Shell
      title={t("pneed.title")}
      backTo="/purchasing"
      actions={
        <BarButton tone="ghost" onClick={() => void load()}>
          <RefreshCw className="size-4" aria-hidden /> {t("rcv.refresh")}
        </BarButton>
      }
    >
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-3">
        <HubTabs />
        <Note text={server(error)} />
        <Note text={info} />
        {!view ? <p className="text-sm text-muted">{t("rcv.loading")}</p> : null}
        {view ? (
          <>
            <section className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-title">{t("pneed.short")}</h2>
                <BarButton disabled={busy || !view.stale} onClick={() => void sync()}>
                  {view.stale ? t("pneed.sync") : t("pneed.inSync")}
                </BarButton>
              </div>
              <p className="text-sm text-muted">{t("pneed.syncHint")}</p>
              {view.groups.length ? (
                <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-card">
                  {view.groups.map((g) => (
                    <li key={`${g.supplier}|${g.key}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                      <span className="min-w-0 flex-1">
                        <b className="block text-title">{g.name}</b>
                        <span className="text-muted">
                          {g.supplier || t("pneed.noSupplier")} · {t("pneed.forJobs", { jobs: g.jobs.map((j) => j.woNo).join(", ") })}
                          {g.due ? ` · ${t("rcv.due", { date: fmtDate(g.due) })}` : ""}
                        </span>
                      </span>
                      <span className="font-bold text-late-ink">{t("pin.sheetsN", { n: num(g.sheets) })}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${g.inDraft !== null && Math.abs(g.inDraft - g.sheets) <= 0.5 ? "bg-run text-run-ink" : "bg-wait text-ink"}`}>
                        {g.inDraft === null ? t("pneed.notInDraft") : Math.abs(g.inDraft - g.sheets) <= 0.5 ? t("pneed.inDraft") : t("pneed.draftDiff", { n: num(g.inDraft) })}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted">{t("pneed.nothingShort")}</p>
              )}
            </section>

            {view.lines.length ? (
              <section className="flex flex-col gap-2">
                <h2 className="text-lg font-bold text-title">{t("pneed.lines")}</h2>
                <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-card">
                  {view.lines.map((l) => (
                    <li key={l.lineId} className="flex flex-col gap-1 px-3 py-2 text-sm">
                      <span className="flex flex-wrap items-center justify-between gap-2">
                        <Link to="/purchasing/$id" params={{ id: l.orderId }} className="font-semibold text-action-ink underline">
                          {l.status === "draft" ? t("pneed.draftOf", { supplier: l.supplierName || t("pneed.noSupplier") }) : t("rcv.po", { number: poNumberText(l.number) || "—" })}
                        </Link>
                        <span className="text-muted">
                          {l.name} · {t("pin.sheetsN", { n: num(l.sheets) })} · {l.jobs.join(", ")}
                        </span>
                      </span>
                      {l.flags.map((f) => (
                        <span key={f.woId} className="text-risk-ink">
                          ⚠ {f.now === 0 ? t("pneed.flagGone", { job: f.woNo, n: num(f.was) }) : t("pneed.flagChanged", { job: f.woNo, was: num(f.was), now: num(f.now) })}
                          {l.status === "draft" ? "" : ` · ${t("pneed.flagApproved")}`}
                        </span>
                      ))}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <section className="flex flex-col gap-2">
              <h2 className="text-lg font-bold text-title">{t("pneed.byPaper")}</h2>
              {view.keys.length ? (
                <div className="overflow-x-auto rounded-xl border border-line bg-card">
                  <table className="w-full text-sm">
                    <thead className="text-muted">
                      <tr>
                        <th className="px-3 py-2 text-start">{t("pin.material")}</th>
                        <th className="px-3 py-2 text-end">{t("pneed.need")}</th>
                        <th className="px-3 py-2 text-end">{t("pneed.onHand")}</th>
                        <th className="px-3 py-2 text-end">{t("pneed.onOrder")}</th>
                        <th className="px-3 py-2 text-end">{t("pneed.missing")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {view.keys.map((k) => (
                        <tr key={k.key}>
                          <td className="px-3 py-2 font-semibold text-title">{k.name}</td>
                          <td className="px-3 py-2 text-end">{num(k.need)}</td>
                          <td className="px-3 py-2 text-end">{num(k.onHand)}</td>
                          <td className="px-3 py-2 text-end">{num(k.onOrder)}</td>
                          <td className={`px-3 py-2 text-end font-bold ${k.short > 0 ? "text-late-ink" : "text-run-ink"}`}>{num(k.short)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-sm text-muted">{t("pneed.noJobs")}</p>
              )}
              {view.nodata.length ? <p className="text-sm text-risk-ink">{t("pneed.nodata", { jobs: view.nodata.map((j) => j.woNo).join(", ") })}</p> : null}
            </section>

            <section className="flex flex-col gap-2">
              <h2 className="text-lg font-bold text-title">{t("pneed.receipts")}</h2>
              {view.receipts.length ? (
                <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-card">
                  {view.receipts.map((r) => (
                    <li key={r.id} className="flex flex-col gap-1 px-3 py-2 text-sm">
                      <span className="flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 flex-1 text-title">
                          {r.supplierName || "—"} · {r.withoutPo ? t("pin.noPo") : t("rcv.po", { number: poNumberText(r.poNumber) || "—" })} · {t("pin.sheetsN", { n: num(r.sheets) })} · {fmtDateTime(r.at)} · {r.by}
                        </span>
                        {r.photo ? (
                          <a href={r.photo} target="_blank" rel="noreferrer" className="font-semibold text-action-ink underline">
                            {t("pneed.photo")}
                          </a>
                        ) : null}
                        {r.warn.length && !r.reviewed ? (
                          <BarButton size="sm" tone="ghost" onClick={() => void review(r.id)}>
                            {t("pneed.markReviewed")}
                          </BarButton>
                        ) : r.reviewed ? (
                          <span className="text-xs text-muted">{t("pneed.reviewedBy", { name: r.reviewed })}</span>
                        ) : null}
                      </span>
                      {r.warn.map((w) => (
                        <span key={w} className="text-risk-ink">
                          ⚠ {server(w)}
                        </span>
                      ))}
                      {r.hashNote ? <span className="text-muted">{server(r.hashNote)}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted">{t("pneed.noReceipts")}</p>
              )}
              {toCheck.length ? <p className="text-sm font-semibold text-risk-ink">{t("pneed.toCheckN", { n: toCheck.length })}</p> : null}
            </section>

            <section className="flex flex-col gap-2">
              <h2 className="text-lg font-bold text-title">{t("pneed.stock")}</h2>
              {view.stock.length ? (
                <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-card">
                  {view.stock.map((s) => (
                    <li key={s.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                      <span className="font-semibold text-title">{s.name}</span>
                      <span className="text-muted">
                        {t("pin.sheetsN", { n: num(s.sheets) })} · {t("pneed.kg", { n: num(s.kg) })}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted">{t("pneed.noStock")}</p>
              )}
              <div className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-card p-3">
                <span className="w-full text-sm font-semibold text-title">{t("pneed.count")}</span>
                <label className="flex flex-col gap-1 text-sm">
                  {t("pin.material")}
                  <input id="count-material" className="h-11 rounded-lg border border-line bg-card px-2" value={count.material} onChange={(e) => setCount((c) => ({ ...c, material: e.target.value }))} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  {t("pin.gsm")}
                  <input id="count-gsm" className="h-11 w-24 rounded-lg border border-line bg-card px-2" inputMode="decimal" value={count.gsm} onChange={(e) => setCount((c) => ({ ...c, gsm: e.target.value }))} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  {t("pin.size")}
                  <input id="count-size" className="h-11 w-28 rounded-lg border border-line bg-card px-2" dir="ltr" placeholder="70/100" value={count.size} onChange={(e) => setCount((c) => ({ ...c, size: e.target.value }))} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  {t("pneed.countSheets")}
                  <input id="count-sheets" className="h-11 w-32 rounded-lg border border-line bg-card px-2" inputMode="numeric" value={count.sheets} onChange={(e) => setCount((c) => ({ ...c, sheets: e.target.value }))} />
                </label>
                <BarButton disabled={busy || !count.sheets || !count.gsm || !count.size} onClick={() => void saveCount()}>
                  {t("pneed.countSave")}
                </BarButton>
              </div>
            </section>
          </>
        ) : null}
      </div>
    </Shell>
  );
}
