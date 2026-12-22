import { Link, useNavigate } from "@tanstack/react-router";
import { Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { useT, type MessageKey } from "@/lib/i18n";
import { fmtDate } from "@/lib/mes/rules/dates";
import { purchaseSuppliers } from "@/modules/purchasing/api-v2";
import type { SupplierRow } from "@/modules/purchasing/server/suppliers.server";
import { ItemDrawer, SupplierDrawer } from "@/modules/purchasing/ui/create-drawers";
import { HubTabs } from "@/modules/purchasing/ui/hub-tabs";

/**
 * PURCHASING-V2 (docs/specs/purchasing-v2.md §5.2): הספקים — מה קונים מכל אחד, הזמנות פתוחות, צפוי השבוע, איחורים, אספקה בזמן,
 * זמן אספקה, הזמנה אחרונה ואיך שולחים. ספק חדש ופריט חדש במגירה. מחיר ושווי רק לבעלים ולאדמיניסטרציה. מסך מנהל: עברית ואנגלית.
 */
type Filter = "all" | "open" | "late" | "new";
const supplierRef = (s: Pick<SupplierRow, "key" | "cardId">) => (s.key ? s.key : `card:${s.cardId}`);

export function SuppliersPage() {
  const { t, num, server } = useT();
  const nav = useNavigate();
  const [rows, setRows] = useState<SupplierRow[] | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [drawer, setDrawer] = useState<"" | "supplier" | "item">("");
  const load = useCallback(async () => {
    const r = await purchaseSuppliers();
    if (!r.ok) return setError(server(r.error));
    setRows(r.data);
    setError("");
  }, [server]);
  useEffect(() => {
    void load();
  }, [load]);
  const prices = Boolean(rows?.some((r) => r.openValue !== null));
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (rows ?? []).filter(
      (r) =>
        (!s || r.name.toLowerCase().includes(s) || r.key.toLowerCase().includes(s)) &&
        (filter === "all" || (filter === "open" && r.openLines > 0) || (filter === "late" && r.late > 0) || (filter === "new" && r.fresh)),
    );
  }, [rows, q, filter]);
  const sum = (f: (r: SupplierRow) => number) => (rows ?? []).reduce((a, r) => a + f(r), 0);
  const kpis: [string, string, string][] = rows
    ? [
        [t("pv2.k.suppliers"), num(rows.length), ""],
        [t("pv2.k.openLines"), num(sum((r) => r.openLines)), ""],
        ...(prices ? ([[t("pv2.k.value"), `₪${num(sum((r) => r.openValue ?? 0))}`, ""]] as [string, string, string][]) : []),
        [t("pv2.k.week"), num(sum((r) => r.dueWeek)), ""],
        [t("pv2.k.late"), num(sum((r) => r.late)), "text-late-ink"],
      ]
    : [];
  const FILTERS: [Filter, MessageKey][] = [
    ["all", "pv2.sup.f.all"],
    ["open", "pv2.sup.f.open"],
    ["late", "pv2.sup.f.late"],
    ["new", "pv2.sup.f.new"],
  ];
  return (
    <Shell
      title={t("pv2.sup.title")}
      backTo="/purchasing"
      actions={
        <>
          {prices ? (
            <>
              <BarButton tone="ghost" onClick={() => setDrawer("item")}>
                <Plus size={16} /> {t("pv2.sup.newItem")}
              </BarButton>
              <BarButton onClick={() => setDrawer("supplier")}>
                <Plus size={16} /> {t("pv2.sup.new")}
              </BarButton>
            </>
          ) : null}
          <BarButton tone="ghost" onClick={() => void load()}>
            <RefreshCw size={16} /> {t("pv2.refresh")}
          </BarButton>
        </>
      }
    >
      <div className="grid flex-1 content-start gap-3 p-3">
        <HubTabs />
        {error ? <p className="rounded-lg bg-late px-3 py-2 text-sm font-bold text-late-ink">{error}</p> : null}
        <Note text={info} />
        {!prices && rows ? <p className="text-xs text-muted">{t("pv2.sup.noPrices")}</p> : null}
        <div className="flex flex-wrap gap-2">
          {kpis.map(([k, v, tone]) => (
            <div key={k} className="grid min-w-[140px] gap-0.5 rounded-xl border border-line bg-card px-3 py-2">
              <span className={`text-xl font-extrabold text-title ${tone}`}>{v}</span>
              <span className="text-xs font-bold text-muted">{k}</span>
            </div>
          ))}
        </div>
        <section className="overflow-hidden rounded-xl border border-line bg-card">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
            <input className="h-9 w-64 rounded-lg border border-line px-2 text-sm" placeholder={t("pv2.sup.search")} value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="flex rounded-lg bg-paper p-0.5 text-xs font-bold">
              {FILTERS.map(([f, k]) => (
                <button key={f} type="button" className={`rounded-md px-3 py-1 ${filter === f ? "bg-card text-title shadow-sm" : "text-muted"}`} onClick={() => setFilter(f)}>
                  {t(k)}
                </button>
              ))}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="bg-paper text-xs text-muted">
                <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:text-start [&>th]:font-bold">
                  <th>{t("pv2.sup.c.name")}</th>
                  <th>{t("pv2.sup.c.items")}</th>
                  <th>{t("pv2.sup.c.open")}</th>
                  {prices ? <th>{t("pv2.sup.c.value")}</th> : null}
                  <th>{t("pv2.sup.c.week")}</th>
                  <th>{t("pv2.sup.c.late")}</th>
                  <th>{t("pv2.sup.c.ontime")}</th>
                  <th>{t("pv2.sup.c.lead")}</th>
                  <th>{t("pv2.sup.c.last")}</th>
                  <th>{t("pv2.sup.c.send")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((r) => (
                  <tr key={supplierRef(r)} className={`cursor-pointer hover:bg-paper [&>td]:px-3 [&>td]:py-2 ${r.fresh ? "bg-risk/40" : ""}`} onClick={() => void nav({ to: "/purchasing/suppliers/$ref", params: { ref: supplierRef(r) } })}>
                    <td>
                      <Link to="/purchasing/suppliers/$ref" params={{ ref: supplierRef(r) }} className="font-bold text-title hover:underline">
                        {r.name}
                      </Link>
                      <div className="text-xs text-muted">{r.fresh ? <span className="font-bold text-risk-ink">{t("pv2.sup.fresh")}</span> : <span dir="ltr">{t("pv2.sup.key", { key: r.key })}</span>}</div>
                    </td>
                    <td>{num(r.items)}</td>
                    <td>{r.openLines ? num(r.openLines) : t("pv2.dash")}</td>
                    {prices ? <td>{r.openValue ? `₪${num(r.openValue)}` : t("pv2.dash")}</td> : null}
                    <td>{r.dueWeek ? <b>{num(r.dueWeek)}</b> : t("pv2.dash")}</td>
                    <td>{r.late ? <span className="rounded-full bg-late px-2 py-0.5 text-xs font-bold text-late-ink">{t("pv2.sup.lateN", { n: r.late })}</span> : t("pv2.dash")}</td>
                    <td>
                      {r.onTimePct === null ? (
                        t("pv2.dash")
                      ) : (
                        <span className="flex items-center gap-2">
                          <span className="h-2 w-16 overflow-hidden rounded-full bg-paper">
                            <span className={`block h-full ${r.onTimePct < 80 ? "bg-late-ink" : r.onTimePct < 90 ? "bg-risk-ink" : "bg-run-ink"}`} style={{ width: `${r.onTimePct}%` }} />
                          </span>
                          <b className={r.onTimePct < 80 ? "text-late-ink" : "text-title"}>{r.onTimePct}%</b>
                        </span>
                      )}
                    </td>
                    <td>{r.leadDays !== null ? t("pv2.days", { n: num(r.leadDays) }) : t("pv2.dash")}</td>
                    <td>{r.lastOrder ? fmtDate(r.lastOrder) : t("pv2.dash")}</td>
                    <td>{r.mail ? <span className="rounded-full bg-run px-2 py-0.5 text-xs font-bold text-run-ink">{t("pv2.sup.mail")}</span> : <span className="text-xs text-muted">{t("pv2.sup.noMail")}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows && !shown.length ? <p className="px-3 py-3 text-sm text-muted">{t("pv2.none")}</p> : null}
        </section>
      </div>
      {drawer === "supplier" ? (
        <SupplierDrawer
          onClose={() => setDrawer("")}
          onDone={(r) => {
            setDrawer("");
            setInfo(t("pv2.saved"));
            void nav({ to: "/purchasing/suppliers/$ref", params: { ref: r.supplierKey || `card:${r.id}` } });
          }}
        />
      ) : null}
      {drawer === "item" ? (
        <ItemDrawer
          suppliers={(rows ?? []).map((r) => ({ key: r.key, cardId: r.cardId, name: r.name }))}
          onClose={() => setDrawer("")}
          onDone={(key) => {
            setDrawer("");
            setInfo(t("pv2.item.created", { key }));
            void load();
          }}
        />
      ) : null}
    </Shell>
  );
}
