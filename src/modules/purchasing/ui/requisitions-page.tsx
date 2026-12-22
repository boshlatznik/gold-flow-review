import { Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { useT, type MessageKey } from "@/lib/i18n";
import { fmtDate } from "@/lib/mes/rules/dates";
import { purchaseLinkTemp, purchaseReqConfirm, purchaseReqDismiss, purchaseReqPage, purchaseReqRaise, purchaseReqSettingsSave, type ReqPage } from "@/modules/purchasing/api-v2";
import type { ReqView } from "@/modules/purchasing/server/requisitions.server";
import { HubTabs } from "@/modules/purchasing/ui/hub-tabs";

/**
 * PURCHASING-V2 (docs/specs/purchasing-v2.md §5.4–5.5): "דרישות וטיוטות". הדרישות מהפקעות (חוסר אוטומטי, לחיצה בתחנה) שממתינות לייצור —
 * להזמין / יש במלאי / לא צריך; מה שאושר בלי טיוטה; הטיוטות שנפתחו מהדרישות עם הבדיקות (המשרד פותח ומאשר במסך ההזמנה);
 * הכרטיסים שממתינים לפתיחה בחשבשבת; והגדרות הבעלים. שום דבר לא יוצא לספק מכאן. מסך מנהל: עברית ואנגלית.
 */
const TONE: Record<string, string> = {
  proposed: "bg-risk text-risk-ink",
  confirmed: "bg-wait text-ink",
  drafted: "bg-wait text-ink",
  ordered: "bg-run text-run-ink",
  arrived: "bg-run text-run-ink",
  cancelled: "bg-paper text-muted",
  not_needed: "bg-paper text-muted",
  stock: "bg-paper text-muted",
};

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  const { t, num } = useT();
  return (
    <section className="overflow-hidden rounded-xl border border-line bg-card">
      <h2 className="border-b border-line px-3 py-2 text-sm font-bold text-title">
        {title} <span className="text-muted">· {num(count)}</span>
      </h2>
      {count ? <div className="divide-y divide-line">{children}</div> : <p className="px-3 py-3 text-sm text-muted">{t("pv2.none")}</p>}
    </section>
  );
}

function ReqLine({ r, actions, onDone }: { r: ReqView; actions: boolean; onDone: (msg: string) => void }) {
  const { t, num, server } = useT();
  const [qty, setQty] = useState(String(r.qty));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true);
    setError("");
    const res = (await fn()) as { ok: true } | { ok: false; error: string };
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    onDone(t("pv2.saved"));
  };
  return (
    <div className="grid gap-1 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-title">{r.itemName}</b>
        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${TONE[r.state] ?? ""}`}>{t(`pv2.req.st.${r.state}` as MessageKey)}</span>
        <span className="rounded-full bg-paper px-2 py-0.5 text-xs font-bold text-muted ring-1 ring-line">{t(`pv2.req.src.${r.source}` as MessageKey)}</span>
        {r.escalated ? <span className="rounded-full bg-late px-2 py-0.5 text-xs font-bold text-late-ink">{t("pv2.req.escalated")}</span> : null}
        {r.temp ? <span className="rounded-full bg-risk px-2 py-0.5 text-xs font-bold text-risk-ink">{t("pv2.req.temp")}</span> : null}
        <span className="ms-auto font-bold text-title">
          {num(r.qty)} {r.unit}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        {r.woNo ? <span>{t("pv2.req.job", { no: r.woNo })}</span> : null}
        {r.needBy ? <span>{t("pv2.req.needBy", { date: fmtDate(r.needBy) })}</span> : null}
        {r.supplierName ? <span>{r.supplierName}</span> : null}
        <span>{t("pv2.req.by", { name: r.confirmedBy || r.by, at: fmtDate(r.createdAt) })}</span>
        {r.reason ? <span>{server(r.reason)}</span> : null}
        {r.orderId ? (
          <Link to="/purchasing/$id" params={{ id: r.orderId }} className="font-bold text-action-ink underline">
            {t("pv2.draft.open")}
          </Link>
        ) : null}
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1 text-xs font-bold text-muted">
            {t("pv2.req.qty")}
            <input className="h-8 w-24 rounded-lg border border-line px-2 text-sm text-title" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />
          </label>
          <button type="button" disabled={busy} className="rounded-lg bg-action px-3 py-1.5 text-sm font-bold text-title disabled:opacity-50" onClick={() => void run(() => purchaseReqConfirm({ data: { id: r.id, qty: Number(qty.replace(/,/g, "")) } }))}>
            {r.state === "confirmed" ? t("pv2.req.toDraft") : t("pv2.req.order")}
          </button>
          <button type="button" disabled={busy} className="rounded-lg border border-line px-3 py-1.5 text-sm font-bold text-title" onClick={() => void run(() => purchaseReqDismiss({ data: { id: r.id, why: "stock" } }))}>
            {t("pv2.req.stock")}
          </button>
          <button type="button" disabled={busy} className="rounded-lg border border-line px-3 py-1.5 text-sm font-bold text-muted" onClick={() => void run(() => purchaseReqDismiss({ data: { id: r.id, why: "not_needed" } }))}>
            {t("pv2.req.notNeeded")}
          </button>
          {error ? <span className="text-xs font-bold text-late-ink">{error}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

function TempRow({ c, onDone }: { c: ReqPage["temps"][number]; onDone: (msg: string) => void }) {
  const { t, server } = useT();
  const [real, setReal] = useState(c.suggestion?.real ?? "");
  const [error, setError] = useState("");
  const link = async () => {
    const r = await purchaseLinkTemp({ data: { kind: c.kind, temp: c.temp, cardId: c.cardId, real } });
    if (!r.ok) return setError(server(r.error));
    onDone(t("pv2.saved"));
  };
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
      <b className="text-title">{c.kind === "item" ? t("pv2.temp.item", { key: c.temp, name: c.name }) : t("pv2.temp.supplier", { name: c.name })}</b>
      {c.suggestion ? <span className="text-xs font-bold text-run-ink">{t("pv2.temp.suggest", { real: c.suggestion.real, name: c.suggestion.name })}</span> : null}
      <input className="ms-auto h-8 w-32 rounded-lg border border-line px-2 text-sm" dir="ltr" placeholder={t("pv2.temp.realKey")} value={real} maxLength={20} onChange={(e) => setReal(e.target.value)} />
      <button type="button" disabled={!real.trim()} className="rounded-lg bg-header px-3 py-1.5 text-sm font-bold text-card disabled:opacity-50" onClick={() => void link()}>
        {t("pv2.temp.link")}
      </button>
      {error ? <span className="w-full text-xs font-bold text-late-ink">{error}</span> : null}
    </div>
  );
}

export function RequisitionsPage() {
  const { t, num, server } = useT();
  const [view, setView] = useState<ReqPage | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [set, setSet] = useState({ wastePct: "", escalateHour: "" });
  const load = useCallback(async () => {
    const r = await purchaseReqPage();
    if (!r.ok) return setError(server(r.error));
    setView(r.data);
    setSet({ wastePct: String(r.data.settings.wastePct), escalateHour: String(r.data.settings.escalateHour) });
    setError("");
  }, [server]);
  useEffect(() => {
    void load();
  }, [load]);
  const done = (msg: string) => {
    setInfo(msg);
    void load();
  };
  const raise = async () => {
    setBusy(true);
    const r = await purchaseReqRaise();
    setBusy(false);
    if (!r.ok) return setError(server(r.error));
    done(t("pv2.req.raised", { raised: r.data.raised, updated: r.data.updated, drafted: r.data.drafted, cancelled: r.data.cancelled }));
  };
  const saveSettings = async () => {
    const r = await purchaseReqSettingsSave({ data: { wastePct: Number(set.wastePct), escalateHour: Number(set.escalateHour) } });
    if (!r.ok) return setError(server(r.error));
    done(t("pv2.saved"));
  };
  const reqs = view?.reqs ?? [];
  const proposed = reqs.filter((r) => r.state === "proposed");
  const confirmed = reqs.filter((r) => r.state === "confirmed");
  const rest = reqs.filter((r) => r.state !== "proposed" && r.state !== "confirmed");
  return (
    <Shell
      title={t("pv2.req.title")}
      backTo="/purchasing"
      actions={
        <>
          <BarButton tone="ghost" disabled={busy} onClick={() => void raise()}>
            {t("pv2.req.raise")}
          </BarButton>
          <BarButton tone="ghost" onClick={() => void load()}>
            <RefreshCw size={16} /> {t("pv2.refresh")}
          </BarButton>
        </>
      }
    >
      <div className="grid flex-1 content-start gap-3 p-3">
        <HubTabs />
        <p className="text-sm text-muted">{t("pv2.req.hint")}</p>
        {error ? <p className="rounded-lg bg-late px-3 py-2 text-sm font-bold text-late-ink">{error}</p> : null}
        <Note text={info} />
        {view ? (
          <div className="grid gap-3 xl:grid-cols-2">
            <div className="grid content-start gap-3">
              <Section title={t("pv2.req.proposed")} count={proposed.length}>
                {proposed.map((r) => (
                  <ReqLine key={r.id} r={r} actions onDone={done} />
                ))}
              </Section>
              <Section title={t("pv2.req.confirmed")} count={confirmed.length}>
                {confirmed.map((r) => (
                  <ReqLine key={r.id} r={r} actions={view.office} onDone={done} />
                ))}
              </Section>
              <Section title={t("pv2.req.recent")} count={rest.length}>
                {rest.map((r) => (
                  <ReqLine key={r.id} r={r} actions={false} onDone={done} />
                ))}
              </Section>
            </div>
            <div className="grid content-start gap-3">
              {view.office ? (
                <Section title={t("pv2.req.drafts")} count={view.drafts.length}>
                  {view.drafts.map((d) => (
                    <div key={d.orderId} className="grid gap-1 px-3 py-2 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <b className="text-title">{d.supplierName || d.supplierKey || t("pv2.draft.noSupplier")}</b>
                        {d.supplierKey ? <span className="text-xs text-muted" dir="ltr">{d.supplierKey}</span> : null}
                        <span className="text-xs text-muted">{t("pv2.draft.lines", { n: d.lines.length })}</span>
                        {d.stop.length ? (
                          <span className="rounded-full bg-late px-2 py-0.5 text-xs font-bold text-late-ink">{t("pv2.draft.stops", { n: d.stop.length })}</span>
                        ) : d.warn.length ? (
                          <span className="rounded-full bg-risk px-2 py-0.5 text-xs font-bold text-risk-ink">{t("pv2.draft.warns", { n: d.warn.length })}</span>
                        ) : (
                          <span className="rounded-full bg-run px-2 py-0.5 text-xs font-bold text-run-ink">{t("pv2.draft.ready")}</span>
                        )}
                        {d.total !== null ? <span className="ms-auto font-bold text-title">{t("pv2.draft.total", { sum: `₪${num(d.total)}` })}</span> : null}
                      </div>
                      <ul className="grid gap-0.5 text-xs text-ink">
                        {d.lines.map((l) => (
                          <li key={l.lineId} className="flex flex-wrap gap-x-2">
                            <span className={l.temp ? "font-bold text-risk-ink" : "text-muted"} dir="ltr">
                              {l.itemKey || "—"}
                            </span>
                            <span className="font-semibold text-title">{l.itemName}</span>
                            <span>
                              {num(l.qty)} {l.unit}
                            </span>
                            {l.due ? <span className="text-muted">{fmtDate(l.due)}</span> : null}
                            {l.jobs.length ? <span className="text-muted">{t("pv2.draft.forJobs", { list: l.jobs.join(", ") })}</span> : null}
                          </li>
                        ))}
                      </ul>
                      {[...d.stop, ...d.warn].length ? <p className="text-xs text-late-ink">{[...d.stop, ...d.warn].map(server).join(" · ")}</p> : null}
                      <Link to="/purchasing/$id" params={{ id: d.orderId }} className="justify-self-start rounded-lg bg-action px-3 py-1.5 text-sm font-bold text-title">
                        {t("pv2.draft.open")}
                      </Link>
                    </div>
                  ))}
                </Section>
              ) : null}
              {view.office ? (
                <Section title={t("pv2.temp.title")} count={view.temps.length}>
                  <p className="px-3 pt-2 text-xs text-muted">{t("pv2.temp.hint")}</p>
                  {view.temps.map((c) => (
                    <TempRow key={c.temp || c.cardId} c={c} onDone={done} />
                  ))}
                </Section>
              ) : null}
              {view.owner ? (
                <section className="grid gap-2 rounded-xl border border-line bg-card px-3 py-2">
                  <h2 className="text-sm font-bold text-title">{t("pv2.set.title")}</h2>
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="grid gap-1 text-xs font-bold text-muted">
                      {t("pv2.set.waste")}
                      <input className="h-9 w-24 rounded-lg border border-line px-2 text-sm" inputMode="decimal" value={set.wastePct} onChange={(e) => setSet({ ...set, wastePct: e.target.value })} />
                    </label>
                    <label className="grid gap-1 text-xs font-bold text-muted">
                      {t("pv2.set.hour")}
                      <input className="h-9 w-24 rounded-lg border border-line px-2 text-sm" inputMode="numeric" value={set.escalateHour} onChange={(e) => setSet({ ...set, escalateHour: e.target.value })} />
                    </label>
                    <button type="button" className="h-9 rounded-lg bg-header px-3 text-sm font-bold text-card" onClick={() => void saveSettings()}>
                      {t("pv2.save")}
                    </button>
                  </div>
                </section>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </Shell>
  );
}
