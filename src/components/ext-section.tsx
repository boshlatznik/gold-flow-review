/**
 * "לספק חיצוני" ב־/ship (בעלים 23.11): עבודות שהגיעו לשלב ספק חיצוני — מנהל הייצור מנתב כל אחת לספק או למפעל ומחלק את הכמות.
 * הסכום חייב להיות הכמות בדיוק (נבדק גם בשרת ובמסד). אדמיניסטרציה רואה בלבד. כל המחרוזות דרך t() (ext.*).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { BarButton, Note, PlaceSearchBox } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { heNum } from "@/lib/mes/catalog";
import { correctExtRoute, extFixInfo, listExtSection, listExtShipments, planExtShipment, routeExt, setExtShipmentStatus, setPartnerShip, type ExtFixAlloc, type ExtRow, type ExtSection, type ExtShipmentView } from "@/lib/mes/api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { checkSplit, type ExtAfter } from "@/lib/mes/rules/ext-route";
import { splitAddress } from "@/lib/mes/rules/place-search";
import { DateInput } from "@/components/date-input";

export function ExtSectionPanel({ onChanged }: { onChanged?: () => void }) {
  const { t, server } = useT();
  const [data, setData] = useState<ExtSection | null>(null);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<ExtRow | null>(null);
  const [fix, setFix] = useState<ExtRow | null>(null);
  const load = useCallback(() => {
    void listExtSection().then((res) => (res.ok ? (setData(res.data), setError("")) : setError(server(res.error))));
  }, [server]);
  useEffect(load, [load]);

  const rows = data?.rows ?? [];
  return (
    <section className="grid gap-2" aria-label={t("ext.tab")}>
      <p className="text-sm text-muted">{t("ext.hint")}</p>
      <Note text={error} />
      {data && !rows.length ? <p className="rounded-lg border border-line bg-card p-4 text-center text-muted">{t("ext.none")}</p> : null}
      <ul className="grid gap-2">
        {rows.map((r) => (
          <li key={r.routeId} className="grid gap-2 rounded-xl border border-line bg-card p-3" data-testid="ext-row">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="font-bold">{r.woNo}</span>
                <span className="mx-2 text-sm text-muted">{r.customer}</span>
                <span className="text-sm">{r.itemCode}</span>
              </div>
              <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${r.status === "pending_routing" ? "bg-setup text-ink" : "bg-action-tint"}`}>{t(r.status === "pending_routing" ? "ext.unrouted" : "ext.routed")}</span>
            </div>
            <p className="text-sm text-muted">
              {server(r.description)} · {heNum(r.qty)} {t("unit.units")} · {t("ext.waiting", { n: r.waitingDays })}
            </p>
            {r.allocations.length ? (
              <ul className="flex flex-wrap gap-1 text-sm">
                {r.allocations.map((a) => (
                  <li key={a.id} className="rounded-md border border-line bg-paper px-2 py-0.5">
                    {a.partnerName || t("ext.inHouse")} · {heNum(a.qty)}
                    {a.partnerId ? ` · ${t(a.after === "direct" ? "ext.direct" : "ext.returns")}` : ""}
                    {a.partnerId && a.returnedQty > 0 ? ` · ${t("ext.returnedOf", { n: heNum(a.returnedQty), of: heNum(a.qty) })}` : ""}
                    {a.partnerId ? ` · ${a.po ? t(a.po.status === "draft" ? "ext.poDraft" : "ext.poApproved", { no: a.po.number || "" }) : t("ext.poNone")}` : ""}
                    {a.partnerId && a.po && a.po.hashState === "verified" ? ` ✓ ${t("ext.poInHash")}` : ""}
                  </li>
                ))}
              </ul>
            ) : null}
            {r.canRoute ? (
              <div>
                <BarButton onClick={() => setDialog(r)}>{t(r.status === "pending_routing" ? "ext.route" : "ext.reroute")}</BarButton>
              </div>
            ) : r.allocations.some((a) => a.partnerId && ["shipped_to_supplier", "at_supplier", "returned"].includes(a.status)) ? (
              // תיקון ניתוב אחרי שנסרק לספק (בעלים 26.11: "חייב שינוי דרך האתר עצמו"): מה שהספק עוד לא טיפל בו חוזר למפעל
              <div>
                <BarButton tone="ghost" onClick={() => setFix(r)}>
                  {t("ext.fix")}
                </BarButton>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      <Shipments rows={rows} onChanged={load} />
      {fix ? (
        <FixDialog
          row={fix}
          onClose={() => setFix(null)}
          onSaved={() => {
            load();
            onChanged?.();
          }}
        />
      ) : null}
      {dialog ? (
        <RouteDialog
          row={dialog}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            load();
            onChanged?.();
          }}
        />
      ) : null}
    </section>
  );
}

function RouteDialog({ row, onClose, onSaved }: { row: ExtRow; onClose: () => void; onSaved: () => void }) {
  const { t, server } = useT();
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(row.allocations.map((a) => [a.machineId, String(a.qty)])));
  const [after, setAfter] = useState<Record<string, ExtAfter>>(() => Object.fromEntries(row.destinations.map((d) => [d.machineId, row.allocations.find((a) => a.machineId === d.machineId)?.after ?? row.defaultAfter])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const picked = useMemo(() => row.destinations.map((d) => ({ d, n: Number(qty[d.machineId] || 0) })).filter((x) => x.n > 0), [row.destinations, qty]);
  const problem = checkSplit(row.qty, picked.map((x) => ({ machineId: x.d.machineId, qty: x.n })));
  const remainder = row.qty - picked.reduce((s, x) => s + (Number.isFinite(x.n) ? x.n : 0), 0);

  async function save() {
    setBusy(true);
    setError("");
    const res = await routeExt({ data: { routeId: row.routeId, allocations: picked.map((x) => ({ machineId: x.d.machineId, qty: x.n, after: x.d.partnerId ? (after[x.d.machineId] ?? row.defaultAfter) : "return" })) } });
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    onSaved();
  }

  return (
    <div className="fixed inset-0 z-40 grid place-items-end bg-header/50 p-3 sm:place-items-center" role="dialog" aria-label={t("ext.dialogTitle", { no: row.woNo })}>
      <div className="grid max-h-[90dvh] w-full max-w-md gap-3 overflow-auto rounded-xl bg-card p-4">
        <h2 className="text-lg font-bold">{t("ext.dialogTitle", { no: row.woNo })}</h2>
        <p className="text-sm text-muted">
          {row.customer} · {server(row.description)} · {heNum(row.qty)} {t("unit.units")}
        </p>
        <div className="grid gap-2">
          {row.destinations.map((d) => (
            <div key={d.machineId} className="grid gap-1 rounded-lg border border-line p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">{d.partnerName || t("ext.inHouse")}</span>
                <button type="button" className="text-xs font-semibold text-action-ink" onClick={() => setQty(Object.fromEntries(row.destinations.map((x) => [x.machineId, x.machineId === d.machineId ? String(row.qty) : ""])))}>
                  {t("ext.allTo", { name: d.partnerName || t("ext.inHouse") })}
                </button>
              </div>
              <span className="text-xs text-muted">{d.name}</span>
              <label className="grid gap-1 text-sm">
                {t("ext.qty")}
                <input
                  inputMode="numeric"
                  pattern="[0-9]*"
                  aria-label={`${d.partnerName || t("ext.inHouse")} ${t("ext.qty")}`}
                  className="h-11 rounded-lg border border-line bg-card px-3 text-base"
                  value={qty[d.machineId] ?? ""}
                  onChange={(e) => setQty((q) => ({ ...q, [d.machineId]: e.target.value.replace(/[^0-9]/g, "") }))}
                />
              </label>
              {d.partnerId && Number(qty[d.machineId] || 0) > 0 ? (
                <label className="grid gap-1 text-sm">
                  {t("ext.after")}
                  <select className="h-11 rounded-lg border border-line bg-card px-2" value={after[d.machineId] ?? row.defaultAfter} onChange={(e) => setAfter((a) => ({ ...a, [d.machineId]: e.target.value as ExtAfter }))}>
                    <option value="return">{t("ext.returns")}</option>
                    <option value="direct">{t("ext.direct")}</option>
                  </select>
                  <span className="text-xs text-muted">{t("ext.afterDefault", { v: t(row.defaultAfter === "direct" ? "ext.direct" : "ext.returns") })}</span>
                </label>
              ) : null}
            </div>
          ))}
        </div>
        <p className={`text-sm font-semibold ${remainder === 0 ? "text-muted" : "text-hold-ink"}`} role="status">
          {t("ext.remain", { n: heNum(remainder) })}
        </p>
        <Note text={error} />
        <div className="grid grid-cols-2 gap-2">
          <BarButton tone="ghost" onClick={onClose}>
            {t("common.close")}
          </BarButton>
          <BarButton disabled={busy || Boolean(problem)} onClick={() => void save()}>
            {t("ext.save")}
          </BarButton>
        </div>
      </div>
    </div>
  );
}

/** תיקון ניתוב: לכל יעד של ספק — כמות שעוד לא נעשתה ומשטחים בלי רישום של הספק חוזרים למפעל, עם סיבה. מה שהספק טיפל בו מוצג קבוע */
function FixDialog({ row, onClose, onSaved }: { row: ExtRow; onClose: () => void; onSaved: () => void }) {
  const { t, server } = useT();
  const [allocs, setAllocs] = useState<ExtFixAlloc[] | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const load = useCallback(() => {
    void extFixInfo({ data: { routeId: row.routeId } }).then((res) => (res.ok ? setAllocs(res.data) : setError(server(res.error))));
  }, [row.routeId, server]);
  useEffect(load, [load]);
  const why = (w: string, ref: string) => t(`ext.fixed.${w}` as "ext.fixed.note", { ref: server(ref) });

  async function save(a: ExtFixAlloc) {
    setBusy(true);
    setError("");
    setDone("");
    const res = await correctExtRoute({ data: { routeId: row.routeId, allocationId: a.allocationId, qty: Number(qty[a.allocationId] || 0), palletWoIds: a.pallets.filter((p) => picked[p.woId]).map((p) => p.woId), reason } });
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    setDone(t("ext.fixDone", { n: heNum(res.data.moved) }));
    setQty({});
    setPicked({});
    load();
    onSaved();
  }

  return (
    <div className="fixed inset-0 z-40 grid place-items-end bg-header/50 p-3 sm:place-items-center" role="dialog" aria-label={t("ext.fixTitle", { no: row.woNo })}>
      <div className="grid max-h-[90dvh] w-full max-w-md gap-3 overflow-auto rounded-xl bg-card p-4">
        <h2 className="text-lg font-bold">{t("ext.fixTitle", { no: row.woNo })}</h2>
        <p className="text-sm text-muted">{t("ext.fixHint")}</p>
        <label className="grid gap-1 text-sm">
          {t("ext.fixReason")}
          <textarea className="min-h-16 rounded-lg border border-line bg-card px-3 py-2 text-base" value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        {(allocs ?? []).map((a) => {
          const any = Number(qty[a.allocationId] || 0) > 0 || a.pallets.some((p) => picked[p.woId]);
          return (
            <div key={a.allocationId} className="grid gap-2 rounded-lg border border-line p-2" data-testid="ext-fix-alloc">
              <span className="font-semibold">
                {a.partnerName} · {heNum(a.qty)} · {t(a.after === "direct" ? "ext.direct" : "ext.returns")}
              </span>
              {a.qtyFixed ? (
                <span className="text-xs text-muted">{why(a.qtyFixed, "")}</span>
              ) : a.movableQty > 0 ? (
                <label className="grid gap-1 text-sm">
                  {t("ext.fixQty", { n: heNum(a.movableQty) })}
                  <input
                    inputMode="numeric"
                    pattern="[0-9]*"
                    className="h-11 rounded-lg border border-line bg-card px-3 text-base"
                    value={qty[a.allocationId] ?? ""}
                    onChange={(e) => setQty((q) => ({ ...q, [a.allocationId]: e.target.value.replace(/[^0-9]/g, "") }))}
                  />
                </label>
              ) : null}
              {a.pallets.length ? (
                <fieldset className="grid gap-1 text-sm">
                  <legend className="text-xs text-muted">{t("ext.fixPallets")}</legend>
                  {a.pallets.map((p) => (
                    <label key={p.woId} className={`flex items-center gap-2 ${p.fixed ? "text-muted" : ""}`}>
                      <input type="checkbox" disabled={Boolean(p.fixed)} checked={Boolean(picked[p.woId])} onChange={(e) => setPicked((x) => ({ ...x, [p.woId]: e.target.checked }))} />
                      <span>
                        {p.woNo} · {heNum(p.qty)}
                        {p.fixed ? ` · ${why(p.fixed, p.ref)}` : ""}
                      </span>
                    </label>
                  ))}
                </fieldset>
              ) : null}
              {!a.movableQty && !a.pallets.some((p) => !p.fixed) ? <span className="text-xs text-muted">{t("ext.fixNone")}</span> : null}
              {a.movableQty > 0 || a.pallets.some((p) => !p.fixed) ? (
                <BarButton disabled={busy || !any || reason.trim().length < 2} onClick={() => void save(a)}>
                  {t("ext.fixSave")}
                </BarButton>
              ) : null}
            </div>
          );
        })}
        {done ? (
          <p className="text-sm font-semibold text-run-ink" role="status">
            {done}
          </p>
        ) : null}
        <Note text={error} />
        <BarButton tone="ghost" onClick={onClose}>
          {t("common.close")}
        </BarButton>
      </div>
    </div>
  );
}

/** משלוחים לספקים על המשאית (P4): שיבוץ יעדים של ספק ליום ומשאית, והמצב של כל משלוח. בלי תעודת משלוח ובלי חתימה */
function Shipments({ rows, onChanged }: { rows: ExtRow[]; onChanged: () => void }) {
  const { t, server } = useT();
  const [day, setDay] = useState(() => israelYmd());
  const [data, setData] = useState<{ shipments: ExtShipmentView[]; trucks: { id: string; name: string }[] } | null>(null);
  const [truck, setTruck] = useState("");
  const [error, setError] = useState("");
  const [addr, setAddr] = useState<Record<string, { address: string; city: string; lat?: number; lng?: number }>>({});
  const load = useCallback(() => {
    void listExtShipments({ data: { day } }).then((res) => (res.ok ? (setData(res.data), setError("")) : setError(server(res.error))));
  }, [day, server]);
  useEffect(load, [load]);
  // יעדים של ספק שעוד לא משובצים למשלוח (נותבו או נסרקו)
  const open = useMemo(() => {
    const by = new Map<string, { partnerId: string; partnerName: string; ids: string[]; qty: number }>();
    for (const r of rows)
      for (const a of r.allocations) {
        if (!a.partnerId || a.shipmentId || !["routed", "shipped_to_supplier"].includes(a.status)) continue;
        const g = by.get(a.partnerId) ?? { partnerId: a.partnerId, partnerName: a.partnerName, ids: [], qty: 0 };
        g.ids.push(a.id);
        g.qty += a.qty;
        by.set(a.partnerId, g);
      }
    return [...by.values()];
  }, [rows]);
  if (!data || (!data.shipments.length && !open.length)) return null;
  const act = async (fn: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>) => {
    const res = await fn();
    if (!res.ok) return setError(server(res.error));
    setError("");
    load();
    onChanged();
  };
  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3" aria-label={t("ext.ship.title")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold">{t("ext.ship.title")}</h3>
        <DateInput aria-label={t("ext.ship.day")} className="h-11 rounded-lg border border-line bg-card px-2" value={day} onChange={(e) => setDay(e.target.value)} />
      </div>
      <Note text={error} />
      {open.map((g) => (
        <div key={g.partnerId} className="grid gap-2 rounded-lg border border-line p-2">
          <span className="font-semibold">
            {g.partnerName} · {g.ids.length} {t("ext.ship.pallets")} · {heNum(g.qty)}
          </span>
          {/* חיפוש מקום כמו בווייז (הבעלים 3.12): ספק בלי כתובת — כותבים את שמו ובוחרים את המקום */}
          <PlaceSearchBox
            initialText={g.partnerName}
            onPick={(f) => {
              const a = splitAddress(f.address);
              setAddr((cur) => ({ ...cur, [g.partnerId]: { address: a.street || f.name, city: a.city, lat: f.lat, lng: f.lng } }));
            }}
          />
          <div className="grid gap-1 sm:grid-cols-2">
            <input
              className="h-11 rounded-lg border border-line bg-card px-3 text-sm"
              placeholder={t("ext.ship.address")}
              value={addr[g.partnerId]?.address ?? ""}
              onChange={(e) => setAddr((a) => ({ ...a, [g.partnerId]: { address: e.target.value, city: a[g.partnerId]?.city ?? "" } }))}
            />
            <input
              className="h-11 rounded-lg border border-line bg-card px-3 text-sm"
              placeholder={t("ext.ship.city")}
              value={addr[g.partnerId]?.city ?? ""}
              onChange={(e) => setAddr((a) => ({ ...a, [g.partnerId]: { address: a[g.partnerId]?.address ?? "", city: e.target.value } }))}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <select className="h-11 rounded-lg border border-line bg-card px-2" aria-label={t("ext.ship.truck")} value={truck} onChange={(e) => setTruck(e.target.value)}>
              <option value="">{t("ext.ship.pickTruck")}</option>
              {data.trucks.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <BarButton disabled={!truck} onClick={() => void act(async () => {
              const a = addr[g.partnerId];
              if (a && (a.address.trim() || a.city.trim())) {
                const saved = await setPartnerShip({ data: { partnerId: g.partnerId, address: a.address, city: a.city, lat: a.lat, lng: a.lng } });
                if (!saved.ok) return saved;
              }
              return planExtShipment({ data: { partnerId: g.partnerId, day, deviceId: truck, allocationIds: g.ids } });
            })}>
              {t("ext.ship.assign")}
            </BarButton>
          </div>
        </div>
      ))}
      <ul className="grid gap-2">
        {data.shipments.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-paper p-2" data-testid="ext-shipment">
            <span className="text-sm">
              <b>{s.partnerName}</b> · {s.deviceName} · {s.pallets} {t("ext.ship.pallets")} · {heNum(s.qty)} · {[s.address, s.city].filter(Boolean).join(", ") || t("ext.ship.noAddress")} · {t(`ext.ship.st.${s.status}` as never)}
            </span>
            <span className="flex gap-1">
              {s.status === "planned" ? (
                <BarButton size="sm" tone="ghost" disabled={!s.allScanned} onClick={() => void act(() => setExtShipmentStatus({ data: { id: s.id, status: "loaded" } }))}>
                  {t("ext.ship.loaded")}
                </BarButton>
              ) : null}
              {s.status !== "delivered" ? (
                <BarButton size="sm" disabled={!s.allScanned} onClick={() => void act(() => setExtShipmentStatus({ data: { id: s.id, status: "delivered" } }))}>
                  {t("ext.ship.delivered")}
                </BarButton>
              ) : null}
              {s.status !== "delivered" ? (
                <BarButton size="sm" tone="ghost" onClick={() => void act(() => setExtShipmentStatus({ data: { id: s.id, status: "cancelled" } }))}>
                  {t("ext.ship.cancel")}
                </BarButton>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
