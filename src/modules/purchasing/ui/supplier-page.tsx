import { useParams } from "@tanstack/react-router";
import { Plus, RefreshCw, Star } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { fmtDate } from "@/lib/mes/rules/dates";
import { poNumberText } from "@/modules/purchasing/rules/order";
import { purchaseSupplierCard, purchaseSupplierItemSave } from "@/modules/purchasing/api-v2";
import type { SupplierCard, SupplierItemView } from "@/modules/purchasing/server/suppliers.server";
import { ItemDrawer } from "@/modules/purchasing/ui/create-drawers";
import { HubTabs } from "@/modules/purchasing/ui/hub-tabs";

/**
 * PURCHASING-V2 (docs/specs/purchasing-v2.md §5.2): כרטיס ספק — הפרטים, ביצועים (בזמן מול התאריך שהספק אישר, זמן אספקה בפועל,
 * שינוי מחיר, כמות מדויקת), הפריטים שלו (מועדף, מק״ט אצל הספק, אריזה, מינימום, ימי אספקה — נשמרים לכל שורה; מחיר אחרון ו־6 חודשים),
 * השורות הפתוחות ומשלוחים צפויים, ביצועים לפי חודש. מחירים רק לבעלים ולאדמיניסטרציה. מסך מנהל: עברית ואנגלית.
 */
function Spark({ pts }: { pts: number[] }) {
  if (pts.length < 2) return <span className="text-muted">—</span>;
  const w = 80;
  const h = 22;
  const mx = Math.max(...pts);
  const mn = Math.min(...pts);
  const r = mx - mn || 1;
  const d = pts.map((p, i) => `${i ? "L" : "M"}${(i / (pts.length - 1)) * (w - 4) + 2} ${h - 3 - ((p - mn) / r) * (h - 6)}`).join(" ");
  const up = pts[pts.length - 1]! > pts[0]!;
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <path d={d} fill="none" stroke={up ? "#b42318" : "#1b7a4b"} strokeWidth={2} strokeLinejoin="round" />
    </svg>
  );
}

function ItemRow({ it, supplier, office, onSaved }: { it: SupplierItemView; supplier: SupplierCard; office: boolean; onSaved: (msg: string) => void }) {
  const { t, num, server } = useT();
  const [f, setF] = useState({ code: it.supplierCode, pack: it.packQty ? String(it.packQty) : "", min: it.minQty ? String(it.minQty) : "", lead: it.leadDays !== null ? String(it.leadDays) : "", preferred: it.preferred });
  const [error, setError] = useState("");
  const dirty = f.code !== it.supplierCode || f.pack !== (it.packQty ? String(it.packQty) : "") || f.min !== (it.minQty ? String(it.minQty) : "") || f.lead !== (it.leadDays !== null ? String(it.leadDays) : "") || f.preferred !== it.preferred;
  const n = (v: string) => (v.trim() ? Number(v.replace(/,/g, "")) : null);
  const save = async (next = f) => {
    const r = await purchaseSupplierItemSave({
      data: { supplierKey: supplier.key, cardId: supplier.cardId ?? undefined, itemKey: it.itemKey, supplierCode: next.code, packQty: n(next.pack), minQty: n(next.min), leadDays: n(next.lead), preferred: next.preferred },
    });
    if (!r.ok) return setError(server(r.error));
    setError("");
    onSaved(t("pv2.saved"));
  };
  const cell = "h-8 w-full rounded-md border border-line px-1.5 text-sm";
  return (
    <tr className="[&>td]:px-2 [&>td]:py-1.5">
      <td>
        <button
          type="button"
          disabled={!office}
          aria-label={t("pv2.card.i.pref")}
          className={f.preferred ? "text-action-deep" : "text-line"}
          onClick={() => {
            const next = { ...f, preferred: !f.preferred };
            setF(next);
            void save(next);
          }}
        >
          <Star size={18} fill={f.preferred ? "currentColor" : "none"} />
        </button>
      </td>
      <td dir="ltr" className={it.temp ? "font-bold text-risk-ink" : "text-muted"}>
        {it.itemKey}
      </td>
      <td className="font-bold text-title">{it.name}</td>
      <td>{office ? <input className={`${cell} min-w-36`} dir="ltr" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /> : it.supplierCode || "—"}</td>
      <td>{it.unit}</td>
      <td>{office ? <input className={`${cell} w-20`} inputMode="numeric" value={f.pack} onChange={(e) => setF({ ...f, pack: e.target.value })} /> : it.packQty ?? "—"}</td>
      <td>{office ? <input className={`${cell} w-20`} inputMode="numeric" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /> : it.minQty ?? "—"}</td>
      <td>{office ? <input className={`${cell} w-16`} inputMode="numeric" value={f.lead} onChange={(e) => setF({ ...f, lead: e.target.value })} /> : it.leadDays ?? "—"}</td>
      {office ? <td className="font-bold text-title">{it.lastPrice !== null ? `${it.lastCurrency === 'ש"ח' || !it.lastCurrency ? "₪" : it.lastCurrency + " "}${num(it.lastPrice)}` : "—"}</td> : null}
      {office ? (
        <td>
          <Spark pts={it.prices} />
        </td>
      ) : null}
      <td>{it.lastDate ? fmtDate(it.lastDate) : "—"}</td>
      <td>{it.open ? <span className="rounded-full bg-wait px-2 py-0.5 text-xs font-bold text-ink">{num(it.open)}</span> : "—"}</td>
      <td>
        {office && dirty ? (
          <button type="button" className="rounded-md bg-header px-2 py-1 text-xs font-bold text-card" onClick={() => void save()}>
            {t("pv2.save")}
          </button>
        ) : null}
        {error ? <span className="block text-xs text-late-ink">{error}</span> : null}
      </td>
    </tr>
  );
}

export function SupplierPage() {
  const { t, num, server } = useT();
  const { ref } = useParams({ strict: false }) as { ref?: string };
  const [card, setCard] = useState<SupplierCard | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [drawer, setDrawer] = useState(false);
  const raw = decodeURIComponent(ref ?? "");
  const load = useCallback(async () => {
    const data = raw.startsWith("card:") ? { cardId: raw.slice(5), key: "" } : { key: raw, cardId: "" };
    const r = await purchaseSupplierCard({ data });
    if (!r.ok) return setError(server(r.error));
    setCard(r.data);
    setError("");
  }, [raw, server]);
  useEffect(() => {
    void load();
  }, [load]);
  const office = Boolean(card && card.kpi.openValue !== null);
  const k = card?.kpi;
  const tiles: [string, string, string][] = k
    ? [
        [t("pv2.card.k.ontime", { ok: k.onTime, total: k.total }), k.onTimePct === null ? "—" : `${k.onTimePct}%`, k.onTimePct !== null && k.onTimePct < 80 ? "text-late-ink" : ""],
        [`${t("pv2.card.k.lead")}${k.setLeadDays !== null ? ` · ${t("pv2.card.k.leadSet", { n: k.setLeadDays })}` : ""}`, k.leadDays === null ? "—" : t("pv2.days", { n: num(k.leadDays) }), ""],
        ...(office ? ([[t("pv2.k.value"), `₪${num(k.openValue ?? 0)}`, ""]] as [string, string, string][]) : []),
        [t("pv2.k.late"), num(k.late), k.late ? "text-late-ink" : ""],
        ...(office ? ([[t("pv2.card.k.price"), k.priceChange === null ? "—" : `\u2066${k.priceChange > 0 ? "+" : ""}${k.priceChange}%\u2069`, k.priceChange && k.priceChange > 0 ? "text-risk-ink" : ""]] as [string, string, string][]) : []),
        [t("pv2.card.k.acc"), k.qtyAccuracy === null ? "—" : `${k.qtyAccuracy}%`, ""],
      ]
    : [];
  return (
    <Shell
      title={card?.name ?? t("pv2.sup.title")}
      backTo="/purchasing/suppliers"
      actions={
        <>
          {office ? (
            <BarButton onClick={() => setDrawer(true)}>
              <Plus size={16} /> {t("pv2.card.addItem")}
            </BarButton>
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
        {card ? (
          <>
            <section className="flex flex-wrap items-stretch gap-3 rounded-xl border border-line bg-card p-3">
              <div className="grid min-w-[260px] content-center gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xl font-extrabold text-title">{card.name}</h2>
                  {card.mail ? <span className="rounded-full bg-run px-2 py-0.5 text-xs font-bold text-run-ink">{t("pv2.sup.mail")}</span> : null}
                  {card.fresh ? <span className="rounded-full bg-risk px-2 py-0.5 text-xs font-bold text-risk-ink">{t("pv2.sup.fresh")}</span> : null}
                </div>
                <span className="text-xs text-muted">
                  {card.key ? <span dir="ltr">{t("pv2.sup.key", { key: card.key })}</span> : null}
                  {card.taxId ? ` · ${t("pv2.card.taxId", { v: card.taxId })}` : ""}
                </span>
                {card.contact || card.phone || card.emails ? (
                  <span className="text-xs text-ink">
                    {[card.contact, card.phone, card.emails].filter(Boolean).join(" · ")}
                  </span>
                ) : null}
              </div>
              <div className="flex flex-1 flex-wrap gap-2">
                {tiles.map(([label, v, tone]) => (
                  <div key={label} className="grid min-w-[150px] gap-0.5 rounded-xl border border-line px-3 py-2">
                    <span className={`text-xl font-extrabold text-title ${tone}`}>{v}</span>
                    <span className="text-xs font-bold text-muted">{label}</span>
                  </div>
                ))}
              </div>
            </section>
            <div className="grid gap-3 min-[1800px]:grid-cols-[1fr_480px]">
              <section className="overflow-hidden rounded-xl border border-line bg-card">
                <h3 className="border-b border-line px-3 py-2 text-sm font-bold text-title">
                  {t("pv2.card.items")} <span className="text-muted">· {num(card.items.length)}</span>
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[860px] text-sm">
                    <thead className="bg-paper text-xs text-muted">
                      <tr className="[&>th]:px-2 [&>th]:py-2 [&>th]:text-start [&>th]:font-bold">
                        <th>{t("pv2.card.i.pref")}</th>
                        <th>{t("pv2.card.i.key")}</th>
                        <th>{t("pv2.card.i.name")}</th>
                        <th>{t("pv2.card.i.code")}</th>
                        <th>{t("pv2.card.i.unit")}</th>
                        <th>{t("pv2.card.i.pack")}</th>
                        <th>{t("pv2.card.i.min")}</th>
                        <th>{t("pv2.card.i.lead")}</th>
                        {office ? <th>{t("pv2.card.i.price")}</th> : null}
                        {office ? <th>{t("pv2.card.i.trend")}</th> : null}
                        <th>{t("pv2.card.i.last")}</th>
                        <th>{t("pv2.card.i.open")}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {card.items.map((it) => (
                        <ItemRow key={it.itemKey} it={it} supplier={card} office={office} onSaved={(m) => {
                          setInfo(m);
                          void load();
                        }} />
                      ))}
                    </tbody>
                  </table>
                </div>
                {!card.items.length ? <p className="px-3 py-3 text-sm text-muted">{t("pv2.none")}</p> : null}
              </section>
              <div className="grid content-start gap-3">
                <section className="overflow-hidden rounded-xl border border-line bg-card">
                  <h3 className="border-b border-line px-3 py-2 text-sm font-bold text-title">{t("pv2.card.open")}</h3>
                  {card.open.length ? (
                    <div className="divide-y divide-line">
                      {card.open.map((l, i) => (
                        <div key={`${l.number}-${l.itemKey}-${i}`} className="grid gap-1 px-3 py-2 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <b dir="ltr">{poNumberText(l.number)}</b>
                            <span className="min-w-0 flex-1 truncate">{l.itemName}</span>
                            <b>{num(l.qty)}</b>
                          </div>
                          <div className={`text-xs ${l.late ? "font-bold text-late-ink" : "text-muted"}`}>
                            {l.due ? t("pv2.card.asked", { date: fmtDate(l.due) }) : ""} · {l.confirmed ? t("pv2.card.conf", { date: fmtDate(l.confirmed) }) : t("pv2.card.noConf")}
                            {l.late ? ` · ${t("pv2.card.lateChip")}` : ""}
                          </div>
                          <div className="flex items-center gap-2 text-xs text-muted">
                            <span className="h-2 flex-1 overflow-hidden rounded-full bg-paper">
                              <span className="block h-full bg-header" style={{ width: `${l.qty ? Math.min(100, (l.received / l.qty) * 100) : 0}%` }} />
                            </span>
                            {t("pv2.card.got", { got: num(l.received), qty: num(l.qty) })}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="px-3 py-3 text-sm text-muted">{t("pv2.none")}</p>
                  )}
                </section>
                <section className="rounded-xl border border-line bg-card">
                  <h3 className="border-b border-line px-3 py-2 text-sm font-bold text-title">{t("pv2.card.months")}</h3>
                  <div className="grid h-40 grid-cols-6 items-end gap-2 px-3 py-2">
                    {card.months.map((m) => (
                      <div key={m.month} className="grid justify-items-center gap-1">
                        <b className={`text-xs ${m.pct !== null && m.pct < 80 ? "text-late-ink" : "text-title"}`}>{m.pct === null ? "—" : `${m.pct}%`}</b>
                        <div className={`w-8 rounded-t-md ${m.pct !== null && m.pct < 80 ? "bg-late-ink" : "bg-run-ink"}`} style={{ height: `${m.pct ?? 0}px` }} />
                        <span className="text-xs text-muted" dir="ltr">
                          {m.month.slice(5)}/{m.month.slice(2, 4)}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          </>
        ) : null}
      </div>
      {drawer && card ? (
        <ItemDrawer
          suppliers={[{ key: card.key, cardId: card.cardId, name: card.name }]}
          initialSupplier={{ key: card.key, cardId: card.cardId, name: card.name }}
          onClose={() => setDrawer(false)}
          onDone={(key) => {
            setDrawer(false);
            setInfo(t("pv2.item.created", { key }));
            void load();
          }}
        />
      ) : null}
    </Shell>
  );
}
