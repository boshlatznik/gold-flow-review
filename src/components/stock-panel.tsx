/**
 * מחסן סופרמרקט (ship?view=stock, בעלים 22.11.2026): שורה לכל לקוח + מק״ט, משיכות, הצעות סיווג, תכנית מלאי, מיקום משטח ו־CSV.
 * הנתונים והכללים בשרת (api/stock-calloff.ts, rules/stock-mode.ts). כל הטקסטים דרך t().
 */
import { Fragment, useCallback, useEffect, useState } from "react";
import { BarButton, DataTable, Note } from "@/components/mes-ui";
import { showToast } from "@/components/toast";
import { useT } from "@/lib/i18n";
import { useNavigate } from "@tanstack/react-router";
import { setStockBotScope, stockBotScope, cancelCalloff, computeSuggestions, createCalloff, createDirectCalloff, decideSuggestions, revertMigration, saveStockProgram, setPalletLocation, setSupplyMode, stockCsvExport, stockView } from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";
import { StockBuildPanel } from "@/components/stock-build-panel";
import { matchesWords, searchWords } from "@/lib/mes/rules/stock-search";
import type { StockRow, StockView } from "@/lib/mes/rules/stock-view";
import { DateInput } from "@/components/date-input";

const SIGNAL_TONE = { red: "bg-late text-late-ink", orange: "bg-setup text-ink", green: "bg-run text-run-ink" } as const;
const STATUS = { open: "stock.status.open", noted: "stock.status.noted", shipped: "stock.status.shipped", cancelled: "stock.status.cancelled" } as const;
const field = "h-11 rounded-md border border-line bg-card px-2 text-sm";

export function StockPanel({ onChanged }: { onChanged: () => void }) {
  const { t } = useT();
  const [view, setView] = useState<StockView | null>(null);
  const [error, setError] = useState("");
  const [calloffFor, setCalloffFor] = useState<StockRow | null>(null);
  const [programFor, setProgramFor] = useState<StockRow | null>(null);
  const [locating, setLocating] = useState(false);
  const [directFor, setDirectFor] = useState<StockRow | null>(null);
  const [query, setQuery] = useState("");
  const [botScope, setBotScope] = useState<{ connected: boolean; on: boolean } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());

  const load = useCallback(() => {
    void stockView().then((res) => {
      if (res.ok) setView(res.data);
      else setError(res.error);
    });
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    void stockBotScope().then((res) => setBotScope(res.ok ? res.data : null));
  }, []);
  const changed = () => {
    load();
    onChanged();
  };
  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, done = "") => {
    setError("");
    const res = await fn();
    if (!res.ok) setError(res.error || t("stock.error"));
    else {
      if (done) showToast(done);
      changed();
    }
  };

  async function download() {
    const res = await stockCsvExport();
    if (!res.ok) return setError(res.error);
    const url = URL.createObjectURL(new Blob([res.data.csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = res.data.name;
    link.click();
    URL.revokeObjectURL(url);
  }

  if (!view) return <Note text={error || "…"} />;
  // חיפוש לפי לקוח, מק״ט, תיאור, פקע, מספר משטח או מקום (כל המילים)
  const words = searchWords(query);
  const shown = view.rows.filter((r) => matchesWords(words, [r.customer, r.itemCode, r.description, ...r.orders.map((o) => o.jobNo), ...r.palletList.flatMap((p) => [p.woNo, p.place])]));
  const byCustomer = [...new Set(shown.map((r) => r.customer))];
  const toggleRow = (key: string) => setOpen((cur) => {
    const next = new Set(cur);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  return (
    <section className="grid min-w-0 grid-cols-1 gap-3">
      <Note text={error} />
      <p className="text-sm text-muted">{t("stock.help")}</p>
      <input type="search" className="h-11 min-w-56 rounded-lg border border-line bg-card px-3 text-sm sm:max-w-md" placeholder={t("stock.search")} aria-label={t("stock.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="flex flex-wrap items-center gap-2">
        <BarButton tone="ghost" onClick={() => void run(async () => {
          const res = await computeSuggestions();
          if (res.ok) showToast(t("stock.computed", { n: heNum(res.data.suggested) }));
          return res;
        })}>
          {t("stock.compute")}
        </BarButton>
        <BarButton tone="ghost" onClick={() => setLocating(true)}>
          {t("stock.location")}
        </BarButton>
        <BarButton tone="ghost" onClick={() => void download()}>
          {t("stock.csv")}
        </BarButton>
        {botScope?.connected ? (
          <label className="flex h-11 items-center gap-2 text-sm text-muted">
            <input type="checkbox" className="size-5" checked={botScope.on} onChange={(e) => void setStockBotScope({ data: { on: e.target.checked } } as never).then((res) => { if (res.ok) setBotScope({ connected: true, on: res.data.on }); else setError(res.error); })} />
            {t("stock.botScope")}
          </label>
        ) : null}
        {view.migrationCount ? (
          <BarButton tone="ghost" onClick={() => void run(async () => {
            const res = await revertMigration();
            if (res.ok) {
              showToast(t("stock.reverted", { n: heNum(res.data.reverted) }));
              if (res.data.blocked.length) setError(res.data.blocked.join(" · "));
            }
            return res;
          })}>
            {t("stock.revertMigration", { n: heNum(view.migrationCount) })}
          </BarButton>
        ) : null}
      </div>

      <StockBuildPanel onChanged={changed} query={query} />

      {view.suggestions.length ? (
        <div className="rounded-xl border border-line bg-card p-3" aria-label={t("stock.suggestions", { n: heNum(view.suggestions.length) })}>
          <h3 className="mb-2 font-semibold">{t("stock.suggestions", { n: heNum(view.suggestions.length) })}</h3>
          <ul className="grid gap-2">
            {view.suggestions.filter((s) => matchesWords(words, [s.customer, s.itemCode, s.description, s.jobNo])).map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">{s.jobNo}</span>
                <span>{s.customer}</span>
                <span className="min-w-0 max-sm:basis-full">
                  <bdi className="text-muted">{s.itemCode}</bdi>
                  {s.description ? <span className="line-clamp-2 block text-xs text-muted max-sm:line-clamp-none">{s.description}</span> : null}
                </span>
                <span className="tabular-nums">{heNum(s.available)}</span>
                {s.batch === "migration" ? <span className="rounded bg-setup px-1.5 py-0.5 text-xs font-semibold text-ink">{t("stock.batchMigration")}</span> : null}
                {s.codes.map((c) => (
                  <span key={c} className="rounded bg-paper px-1.5 py-0.5 text-xs font-semibold">{t(`stock.sign.${c}`)}</span>
                ))}
                <span className="ms-auto flex gap-1">
                  <BarButton size="sm" onClick={() => void run(() => decideSuggestions({ data: { id: s.id, customer: "", accept: true } } as never).then(blockedNote))}>
                    {t("stock.accept")}
                  </BarButton>
                  <BarButton size="sm" tone="ghost" onClick={() => void run(() => decideSuggestions({ data: { id: s.id, customer: "", accept: false } } as never))}>
                    {t("stock.dismiss")}
                  </BarButton>
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap gap-2">
            {[...new Set(view.suggestions.map((s) => s.customer))].map((customer) => (
              <BarButton key={customer} size="sm" tone="ghost" onClick={() => void run(() => decideSuggestions({ data: { id: "", customer, accept: true } } as never).then(blockedNote))}>
                {t("stock.acceptAll")} · {customer}
              </BarButton>
            ))}
          </div>
        </div>
      ) : null}

      {shown.length === 0 ? <p className="text-sm text-muted">{t("stock.empty")}</p> : null}
      {byCustomer.map((customer) => {
        const rows = shown.filter((r) => r.customer === customer);
        const total = view.customers.find((c) => c.customer === customer)?.value ?? null;
        return (
          <div key={customer} className="grid gap-1">
            <h3 className="flex flex-wrap items-baseline gap-3 font-semibold">
              {customer}
              {total !== null ? <span className="text-sm font-normal text-muted">{t("stock.unbilled")}: <bdi className="tabular-nums">{heNum(total)}</bdi></span> : null}
            </h3>
            <DataTable>
              <thead>
                <tr>
                  <th className="px-2 py-2 text-right">{t("stock.col.item")}</th>
                  <th className="px-2 py-2 text-right">{t("stock.col.onHand")}</th>
                  <th className="px-2 py-2 text-right">{t("stock.col.pallets")}</th>
                  <th className="px-2 py-2 text-right">{t("stock.col.age")}</th>
                  <th className="px-2 py-2 text-right">{t("stock.col.lastPull")}</th>
                  <th className="px-2 py-2 text-right">{t("stock.col.rate")}</th>
                  <th className="px-2 py-2 text-right">{t("stock.col.cover")}</th>
                  <th className="px-2 py-2 text-right">{t("stock.col.calloffs")}</th>
                  <th className="px-2 py-2 text-right">{t("stock.col.signal")}</th>
                  <th className="px-2 py-2 text-right">{t("stock.col.value")}</th>
                  <th className="px-2 py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Fragment key={r.key}>
                  <tr className="even:bg-paper">
                    <td className="px-2 py-1">
                      <button type="button" className="me-1 inline-flex size-7 items-center justify-center rounded border border-line text-xs" aria-expanded={open.has(r.key)} aria-label={t("stock.expand")} onClick={() => toggleRow(r.key)}>{open.has(r.key) ? "−" : "+"}</button>
                      <bdi className="font-semibold">{r.itemCode}</bdi>
                      {r.surplus > 0 ? <span className="ms-1 rounded bg-setup px-1.5 py-0.5 text-xs font-semibold text-ink">{t("stock.surplusQty", { n: heNum(r.surplus) })}</span> : null}
                      <span className="block text-xs text-muted">{r.description}</span>
                      <span className="block text-xs text-muted">{t("stock.jobs")}: {r.orders.map((o) => o.jobNo).join(", ")}</span>
                    </td>
                    <td className="px-2 py-1 tabular-nums font-semibold">{heNum(r.onHand)}</td>
                    <td className="px-2 py-1 text-sm">
                      {heNum(r.pallets)} · {r.locations.map((l) => `${l.place || t("stock.noPlace")} ×${l.n}`).join(", ")}
                    </td>
                    <td className="px-2 py-1 text-sm">{t("stock.days", { n: heNum(r.ageDays) })}<span className="block text-xs text-muted">{r.ageBucket}</span></td>
                    <td className="px-2 py-1 text-sm">{r.lastPull || "—"}</td>
                    <td className="px-2 py-1 tabular-nums text-sm">{r.weeklyRate === null ? <span className="text-muted">{t("stock.noData")}</span> : heNum(r.weeklyRate)}</td>
                    <td className="px-2 py-1 tabular-nums text-sm">{r.cover === null ? "—" : r.cover}</td>
                    <td className="px-2 py-1 tabular-nums text-sm">{r.openCalloffs ? heNum(r.openCalloffs) : "—"}</td>
                    <td className="px-2 py-1">
                      <span className={`rounded px-2 py-0.5 text-xs font-semibold ${SIGNAL_TONE[r.signal]}`}>{t(`stock.signal.${r.signal}`)}</span>
                    </td>
                    <td className="px-2 py-1 tabular-nums text-sm">{r.value === null ? "—" : heNum(r.value)}</td>
                    <td className="px-2 py-1">
                      <div className="flex flex-wrap gap-1">
                        <BarButton size="sm" onClick={() => setCalloffFor(r)}>{t("stock.newCalloff")}</BarButton>
                        <BarButton size="sm" tone="ghost" onClick={() => setDirectFor(r)}>{t("stock.directNote")}</BarButton>
                        <BarButton size="sm" tone="ghost" onClick={() => setProgramFor(r)}>{t("stock.program")}</BarButton>
                        {r.orders.map((o) => (
                          <BarButton key={o.id} size="sm" tone="ghost" onClick={() => void run(() => setSupplyMode({ data: { orderId: o.id, mode: "mto" } } as never), t("ship.movedToMto"))}>
                            {t("ship.toMto")} · {o.jobNo}
                          </BarButton>
                        ))}
                      </div>
                    </td>
                  </tr>
                  {open.has(r.key) ? (
                    <tr className="bg-paper">
                      <td colSpan={11} className="px-3 py-2">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="text-muted">
                              <th className="px-2 text-right">{t("stock.palletNo")}</th>
                              <th className="px-2 text-right">{t("stock.place")}</th>
                              <th className="px-2 text-right">{t("stock.col.age")}</th>
                              <th className="px-2 text-right">{t("stock.qty")}</th>
                              <th className="px-2 text-right" />
                            </tr>
                          </thead>
                          <tbody>
                            {r.palletList.map((p) => (
                              <tr key={p.woNo}>
                                <td className="px-2 font-semibold"><bdi>{p.woNo}</bdi></td>
                                <td className="px-2">{p.place || t("stock.noPlace")}</td>
                                <td className="px-2">{t("stock.days", { n: heNum(p.ageDays) })}</td>
                                <td className="px-2 tabular-nums">{heNum(p.qty)}</td>
                                <td className="px-2 text-xs text-muted">{p.collected ? t("stock.collectedTag") : ""}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
                ))}
              </tbody>
            </DataTable>
          </div>
        );
      })}

      {view.calloffs.length ? (
        <div className="grid gap-1">
          <h3 className="font-semibold">{t("stock.calloffs")}</h3>
          <ul className="grid gap-1 text-sm">
            {view.calloffs.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-card px-3 py-2">
                <span className="font-semibold">{c.customer}</span>
                <bdi className="text-muted">{c.itemCode}</bdi>
                <span className="tabular-nums">{heNum(c.qty)}</span>
                <span className="text-muted">{t("stock.collected", { n: heNum(c.collected), m: heNum(c.qty) })}</span>
                {c.needBy ? <span className="text-muted">{c.needBy}</span> : null}
                {c.customerRef ? <span className="text-muted">{c.customerRef}</span> : null}
                {c.source === "scan" || c.source === "pick" ? <span className="rounded bg-action-tint px-1.5 py-0.5 text-xs font-semibold">{t(c.source === "pick" ? "stock.fromPick" : "stock.fromScan", { name: c.createdBy ?? "" })}</span> : null}
                <span className="rounded bg-paper px-1.5 py-0.5 text-xs font-semibold">{t(STATUS[c.status as keyof typeof STATUS] ?? "stock.status.open")}{c.docNo ? ` · ${c.docNo}` : ""}</span>
                {c.status === "open" ? (
                  <BarButton size="sm" tone="ghost" onClick={() => void run(() => cancelCalloff({ data: { id: c.id, reason: "" } } as never), t("stock.cancelled"))}>
                    {t("stock.cancelCalloff")}
                  </BarButton>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {calloffFor ? <CalloffDialog row={calloffFor} onClose={() => setCalloffFor(null)} onDone={changed} /> : null}
      {directFor ? <DirectDialog row={directFor} onClose={() => setDirectFor(null)} onDone={changed} /> : null}
      {programFor ? <ProgramDialog row={programFor} onClose={() => setProgramFor(null)} onDone={changed} /> : null}
      {locating ? <LocationDialog onClose={() => setLocating(false)} onDone={changed} /> : null}
    </section>
  );

  function blockedNote(res: { ok: boolean; data?: { blocked: string[] }; error?: string }) {
    if (res.ok && res.data?.blocked.length) setError(res.data.blocked.join(" · "));
    return res;
  }
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const { t } = useT();
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-3" role="dialog" aria-modal="true" aria-label={title}>
      <div className="grid w-full max-w-md gap-3 rounded-xl border border-line bg-card p-4 shadow-xl">
        <h3 className="font-semibold">{title}</h3>
        {children}
        <BarButton tone="ghost" onClick={onClose}>{t("stock.close")}</BarButton>
      </div>
    </div>
  );
}

function CalloffDialog({ row, onClose, onDone }: { row: StockRow; onClose: () => void; onDone: () => void }) {
  const { t } = useT();
  const [qty, setQty] = useState("");
  const [needBy, setNeedBy] = useState("");
  const [ref, setRef] = useState("");
  const [error, setError] = useState("");
  async function submit() {
    const res = await createCalloff({ data: { customer: row.customer, itemCode: row.itemCode, qty: Number(qty), needBy, customerRef: ref } } as never);
    if (!res.ok) return setError(res.error);
    showToast(t("stock.created", { n: heNum(res.data.collected), m: heNum(res.data.toCut) }));
    onDone();
    onClose();
  }
  return (
    <Dialog title={`${t("stock.newCalloff")} · ${row.customer} · ${row.itemCode}`} onClose={onClose}>
      <Note text={error} />
      <label className="grid gap-1 text-sm">{t("stock.qty")}<input className={field} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></label>
      <label className="grid gap-1 text-sm">{t("stock.needBy")}<DateInput className={field} value={needBy} onChange={(e) => setNeedBy(e.target.value)} /></label>
      <label className="grid gap-1 text-sm">{t("stock.ref")}<input className={field} value={ref} onChange={(e) => setRef(e.target.value)} /></label>
      <BarButton disabled={!(Number(qty) > 0)} onClick={() => void submit()}>{t("stock.create")}</BarButton>
    </Dialog>
  );
}

function ProgramDialog({ row, onClose, onDone }: { row: StockRow; onClose: () => void; onDone: () => void }) {
  const { t } = useT();
  const [min, setMin] = useState(String(row.program?.minQty ?? 0));
  const [target, setTarget] = useState(String(row.program?.targetQty ?? 0));
  const [lead, setLead] = useState(String(row.program?.leadDays ?? 14));
  const [error, setError] = useState("");
  async function submit() {
    const res = await saveStockProgram({ data: { customer: row.customer, itemCode: row.itemCode, minQty: Number(min), targetQty: Number(target), leadDays: Number(lead), active: true } } as never);
    if (!res.ok) return setError(res.error);
    showToast(t("stock.saved"));
    onDone();
    onClose();
  }
  return (
    <Dialog title={`${t("stock.program")} · ${row.customer} · ${row.itemCode}`} onClose={onClose}>
      <Note text={error} />
      <label className="grid gap-1 text-sm">{t("stock.min")}<input className={field} inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} /></label>
      <label className="grid gap-1 text-sm">{t("stock.target")}<input className={field} inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} /></label>
      <label className="grid gap-1 text-sm">{t("stock.lead")}<input className={field} inputMode="numeric" value={lead} onChange={(e) => setLead(e.target.value)} /></label>
      <BarButton onClick={() => void submit()}>{t("stock.save")}</BarButton>
    </Dialog>
  );
}

function LocationDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useT();
  const [woNo, setWoNo] = useState("");
  const [place, setPlace] = useState("");
  const [error, setError] = useState("");
  async function submit() {
    const res = await setPalletLocation({ data: { woNo: woNo.trim(), place: place.trim() } } as never);
    if (!res.ok) return setError(res.error);
    showToast(t("stock.saved"));
    onDone();
    setWoNo("");
  }
  return (
    <Dialog title={t("stock.location")} onClose={onClose}>
      <Note text={error} />
      <label className="grid gap-1 text-sm">{t("stock.palletNo")}<input className={field} value={woNo} onChange={(e) => setWoNo(e.target.value)} /></label>
      <label className="grid gap-1 text-sm">{t("stock.place")}<input className={field} value={place} onChange={(e) => setPlace(e.target.value)} /></label>
      <BarButton disabled={!woNo.trim()} onClick={() => void submit()}>{t("stock.save")}</BarButton>
    </Dialog>
  );
}

/**
 * תעודה ישירה מהסופרמרקט (§7.6): יוצרת משיכה אוטומטית על ההזמנה, ואז "המשך לתעודה" עובר להפקה בלשונית "ממתינות למשלוח".
 * סוגרים את החלון בלי להמשיך: המשיכה האוטומטית מתבטלת (ובשרת, כל משיכה כזו שלא הונפקה עליה תעודה מתבטלת אחרי 24 שעות).
 */
function DirectDialog({ row, onClose, onDone }: { row: StockRow; onClose: () => void; onDone: () => void }) {
  const { t } = useT();
  const navigate = useNavigate();
  const [orderId, setOrderId] = useState(row.orders[0]?.id ?? "");
  const [qty, setQty] = useState("");
  const [error, setError] = useState("");
  const [made, setMade] = useState<{ id: string; jobNo: string; collected: number } | null>(null);
  async function submit() {
    const res = await createDirectCalloff({ data: { orderId, qty: Number(qty) } } as never);
    if (!res.ok) return setError(res.error);
    setMade({ id: res.data.id, jobNo: res.data.jobNo, collected: res.data.collected });
    onDone();
  }
  async function close() {
    if (made) {
      await cancelCalloff({ data: { id: made.id, reason: "תעודה ישירה בוטלה לפני ההפקה" } } as never);
      showToast(t("stock.directAbandoned"));
      onDone();
    }
    onClose();
  }
  return (
    <Dialog title={`${t("stock.directNote")} · ${row.customer} · ${row.itemCode}`} onClose={() => void close()}>
      <Note text={error} />
      {made ? (
        <>
          <p className="text-sm">{t("stock.directCreated")}</p>
          <BarButton
            onClick={() => {
              const jobNo = made.jobNo;
              setMade(null);
              onClose();
              void navigate({ to: "/ship", search: { view: "new", q: jobNo } as never });
            }}
          >
            {t("stock.directContinue")}
          </BarButton>
        </>
      ) : (
        <>
          <label className="grid gap-1 text-sm">{t("stock.jobs")}
            <select className={field} value={orderId} onChange={(e) => setOrderId(e.target.value)}>
              {row.orders.map((o) => <option key={o.id} value={o.id}>{o.jobNo} · {heNum(o.available)}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">{t("stock.qty")}<input className={field} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></label>
          <BarButton disabled={!(Number(qty) > 0) || !orderId} onClick={() => void submit()}>{t("stock.directGo")}</BarButton>
        </>
      )}
    </Dialog>
  );
}
