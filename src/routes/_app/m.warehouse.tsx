/**
 * DISPATCH-V2 — הבית של המחסנאי (the owner 1.12; הסקיצה docs/screens/dispatch-v2/png/m-warehouse-*.png). מסך עובד: עברית, אנגלית, תאית, הינדי.
 * היום לפי משאית: כמה נסרקו מתוך המתוכנן; משאית — רשימת ההעמסה בסדר (מה שנמסר אחרון עולה ראשון), לכל פקע מתוכנן מול נסרק
 * ומספרי המשטחים שנסרקו. סריקה (מצלמה או הקלדה) מעלה משטח על המשאית: כל משטח של הפקע נספר. יותר מהמתוכנן — אזהרה, לא חסימה;
 * הזמנה שלא בסידור של המשאית — שואלים קודם.
 */
import { startPolling } from "@/lib/poll";
import { CustomerOrder } from "@/components/customer-order";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { missingByCustomer } from "@/lib/mes/rules/missing-by-customer";
import { Shell, useProfile } from "@/components/mes-ui";
import { Clock, FileText, HandHelping, PackageCheck, ScanLine } from "lucide-react";
import { PickupFlow } from "@/components/pickup-flow";
import { canOpen } from "@/lib/mes/rules/roles";
import { inApp } from "@/lib/app-bridge";
import { CameraScan } from "@/components/camera-scan";
import { scanOntoTruck, warehouseDayView, type TruckLoadRow, type WarehouseDay, type WarehouseTruck } from "@/lib/mes/api";
import { addDaysYmd, fmtTime, israelYmd, ymdShort } from "@/lib/mes/rules/dates";
import { nextWorkingDay } from "@/lib/mes/rules/owner-map";
import { ReadyChip } from "@/components/dispatch/ready-chip";
import { WhereLine } from "@/components/dispatch/v2/where";
import { OwnerLiveMap } from "@/components/dispatch/owner-map";
import { useT } from "@/lib/i18n";
import { safeCall } from "@/lib/safe-call";

type Search = { truck?: string; next?: boolean; pickup?: boolean };
export const Route = createFileRoute("/_app/m/warehouse")({
  validateSearch: (s: Record<string, unknown>): Search => ({ ...(typeof s.truck === "string" && s.truck ? { truck: s.truck } : {}), ...(s.next === true || s.next === "1" || s.next === 1 ? { next: true } : {}), ...(s.pickup === true || s.pickup === "1" || s.pickup === 1 ? { pickup: true } : {}) }),
  component: WarehouseHome,
});

const nf = (n: number) => n.toLocaleString("en-US");

function WarehouseHome() {
  const { t } = useT();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/m/warehouse" });
  const today = israelYmd();
  // today and the next working day as tabs (the loading list for tomorrow: "2 מוכנים · 1 עדיין בייצור" before anything is loaded)
  const nextDay = nextWorkingDay(today);
  const day = search.next ? nextDay : today;
  const [view, setView] = useState<WarehouseDay | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const r = await safeCall(() => warehouseDayView({ data: { day } }), { label: "warehouseDayView" });
    if (r.ok) {
      setView(r.data);
      setError("");
    } else setError(r.error);
  }, [day]);
  useEffect(() => {
    return startPolling(() => void load(), 30_000);
  }, [load]);
  const truck = view?.trucks.find((x) => x.deviceId === search.truck) ?? null;
  return (
    <Shell title={t("mw.title")} backTo="/">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-3 p-3">
        {error ? <p role="alert" className="rounded-lg bg-late px-3 py-2 text-sm font-semibold text-late-ink">{error}</p> : null}
        {search.pickup ? (
          <PickupFlow onClose={() => void navigate({ search: {} })} />
        ) : !view ? <p className="text-sm text-muted">{t("mw.loading")}</p> : truck ? (
          <TruckLoading truck={truck} day={day} onBack={() => void navigate({ search: search.next ? { next: true } : {} })} onChanged={load} />
        ) : (
          <>
            {/* the live map (the owner 15.12): every truck where it is now, its stops numbered, ✓ when delivered; today only */}
            {view.map && view.map.trucks.length ? (
              <section className="flex flex-col gap-1" data-testid="wh-map">
                <b className="text-title">{t("mh.mapTitle")}</b>
                <OwnerLiveMap map={view.map} />
              </section>
            ) : null}
            <FlowTiles trucks={view.trucks} onPick={(deviceId) => void navigate({ search: { truck: deviceId, ...(search.next ? { next: true } : {}) } })} />
            <div role="tablist" aria-label={t("mw.title")} className="grid grid-cols-2 gap-1 rounded-xl bg-soft p-1">
              {[false, true].map((next) => (
                <button
                  key={String(next)}
                  type="button"
                  role="tab"
                  aria-selected={Boolean(search.next) === next}
                  className={`rounded-lg px-2 py-2 text-sm font-bold ${Boolean(search.next) === next ? "bg-card text-title shadow-sm" : "text-muted"}`}
                  onClick={() => { setView(null); void navigate({ search: next ? { next: true } : {} }); }}
                >
                  {!next ? t("mw.dayToday") : nextDay === addDaysYmd(today, 1) ? t("mw.dayNext") : t("mw.dayNextOn", { date: `${ymdShort(nextDay)}` })}
                </button>
              ))}
            </div>
            <p className="text-sm font-semibold text-muted">{t("mw.summary", { m: view.trucks.reduce((a, x) => a + x.scanned, 0), n: view.trucks.reduce((a, x) => a + x.planned, 0) })}</p>
            {view.trucks.length === 0 ? <p className="text-sm text-muted">{t("mw.noTrucks")}</p> : null}
            {view.trucks.map((x) => (
              <div key={x.deviceId} className="flex flex-col gap-2 rounded-2xl border border-line bg-card p-3" data-testid="wh-truck">
              <button type="button" onClick={() => void navigate({ search: { truck: x.deviceId, ...(search.next ? { next: true } : {}) } })} className="flex flex-col gap-2 text-start">
                <div className="flex items-center gap-2">
                  <b className="text-lg text-title">{x.name}</b>
                  {x.departAt ? <span className="text-sm text-muted">· {t("mw.departs", { at: fmtTime(x.departAt) })}</span> : null}
                  <span className="ms-auto rounded-full bg-soft px-2 py-0.5 text-xs font-bold text-ink">{t(`mw.trip.${x.trip}` as never)}</span>
                </div>
                <Bar m={x.scanned} n={x.planned} />
                <span className="text-sm font-semibold text-ink">{t("mw.scannedOf", { m: x.scanned, n: x.planned })}</span>
                {x.rows.some((r) => r.scanned < r.planned) ? (
                  <div className="flex flex-col gap-0.5" data-testid="short-list">
                    <span className="text-xs font-bold text-[#93650C]">{t("mw.shortHead")}</span>
                    {missingByCustomer(x.rows).map((m) => <span key={m.customer} className="text-xs font-semibold text-[#93650C]">{m.customer} · <span className="tabular-nums">{m.missing}</span></span>)}
                  </div>
                ) : null}
                {x.rows.some((r) => r.scanned > r.planned) ? <span className="text-xs font-bold text-late-ink">{t("mw.overList", { list: x.rows.filter((r) => r.scanned > r.planned).map((r) => r.customer).join(" · ") })}</span> : null}
              </button>
              {/* where the truck is (the owner 13.12): read only, with the Waze link; a carrier has no phone */}
              <WhereLine live={x.where} />
              </div>
            ))}
            <Link to="/ship-scan" className="text-center text-sm font-semibold text-muted underline">{t("mw.toNoteScan")}</Link>
          </>
        )}
      </div>
    </Shell>
  );
}

/** the other flows of the warehouse keeper, one tap away (one-app.md §5, sketch home-warehouse.png); the queue only inside the app */
function FlowTiles({ trucks, onPick }: { trucks: WarehouseTruck[]; onPick: (deviceId: string) => void }) {
  const { t } = useT();
  const profile = useProfile();
  const [app, setApp] = useState(false);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => setApp(inApp()), []);
  const tiles = [
    { to: "/m/warehouse", search: { pickup: true }, icon: <HandHelping className="size-6" aria-hidden />, label: t("pkf.tile"), hint: t("pkf.tileHint") },
    { to: "/ship-scan", icon: <FileText className="size-6" aria-hidden />, label: t("mw.tileNote"), hint: t("mw.tileNoteHint") },
    ...(canOpen(profile, "/receive/scan") ? [{ to: "/receive/scan", icon: <PackageCheck className="size-6" aria-hidden />, label: t("mw.tileReceive"), hint: t("mw.tileReceiveHint") }] : []),
    ...(app ? [{ to: "/m/queue", icon: <Clock className="size-6" aria-hidden />, label: t("mw.tileQueue"), hint: t("mw.tileQueueHint") }] : []),
  ];
  return (
    <nav aria-label={t("mw.flows")} className="grid grid-cols-2 gap-2">
      {/* the owner 7.12: this was a <span> with no handler. One truck goes straight to scanning; several ask which one first */}
      <button type="button" data-testid="load-truck" aria-expanded={choosing} onClick={() => (trucks.length === 1 ? onPick(trucks[0]!.deviceId) : setChoosing((c) => !c))} className="col-span-2 flex min-h-12 items-center gap-2 rounded-xl bg-action px-3 py-3 text-start font-extrabold text-action-on"><ScanLine className="size-6 shrink-0" aria-hidden />{t("mw.tileTruck")}</button>
      {choosing ? (
        <div role="group" aria-label={t("mw.pickTruck")} className="col-span-2 flex flex-col gap-1 rounded-xl border border-line bg-card p-2">
          <b className="text-sm text-title">{t("mw.pickTruck")}</b>
          {trucks.length === 0 ? <span className="text-sm text-muted">{t("mw.noTrucks")}</span> : null}
          {trucks.map((x) => <button key={x.deviceId} type="button" className="h-11 rounded-lg border border-line px-3 text-start font-bold text-title" onClick={() => onPick(x.deviceId)}>{x.name}{x.departAt ? ` · ${t("mw.departs", { at: fmtTime(x.departAt) })}` : ""}</button>)}
        </div>
      ) : null}
      {tiles.map((x) => (
        <Link key={`${x.to}${"search" in x ? "?pickup" : ""}`} to={x.to} search={"search" in x ? x.search : undefined} className="flex min-h-20 flex-col gap-1 rounded-xl border border-line bg-card p-3">
          <span className="flex items-center gap-2 font-bold text-title">{x.icon}{x.label}</span>
          <span className="text-xs text-muted">{x.hint}</span>
        </Link>
      ))}
    </nav>
  );
}

function Bar({ m, n }: { m: number; n: number }) {
  const pct = n > 0 ? Math.min(1, m / n) : 0;
  return (
    <div className="h-2 overflow-hidden rounded-full bg-soft">
      <i className="block h-full" style={{ width: `${pct * 100}%`, background: m > n ? "#B42318" : m === n && n > 0 ? "#1B7A4B" : "#D99A1E" }} />
    </div>
  );
}

function TruckLoading({ truck, day, onBack, onChanged }: { truck: WarehouseTruck; day: string; onBack: () => void; onChanged: () => Promise<void> }) {
  const { t } = useT();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<{ tone: "ok" | "warn" | "bad"; text: string } | null>(null);
  const [ask, setAsk] = useState<{ code: string; text: string } | null>(null);
  const [pick, setPick] = useState<{ jobNo: string; pallets: string[] } | null>(null);
  const submit = useCallback(
    async (code: string, force = false) => {
      if (!code.trim()) return;
      setBusy(true);
      const r = await safeCall(() => scanOntoTruck({ data: { day, deviceId: truck.deviceId, code, force } }), { label: "scanOntoTruck" });
      setBusy(false);
      if (!r.ok) return setFlash({ tone: "bad", text: r.error });
      const d = r.data;
      if (!d.ok) {
        if (d.reason === "pick") return setPick({ jobNo: d.jobNo ?? "", pallets: d.pallets ?? [] });
        if (d.reason === "not_planned") return setAsk({ code, text: t("mw.askNotPlanned", { job: d.jobNo ?? "", customer: d.customer ?? "", truck: truck.name }) });
        return setFlash({ tone: "bad", text: t("mw.notFound", { code }) });
      }
      setTyped("");
      setPick(null);
      const counted = d.planned !== null ? t("mw.counted", { customer: d.customer, m: d.scanned ?? 0, n: d.planned }) : t("mw.loadedNoPlan", { customer: d.customer });
      const again = d.warning === "again" ? (d.againAt ? t("mw.againAt", { truck: d.againTruck || truck.name, at: fmtTime(d.againAt) }) : t("mw.again")) : "";
      setFlash({ tone: d.warning ? "warn" : "ok", text: `${d.woNo} · ${counted}${d.warning === "over" ? ` · ${t("mw.over")}` : again ? ` · ${again}` : d.warning === "note_differs" ? ` · ${t("mw.noteDiffers")}` : ""}${d.swappedFor ? ` · ${t("mw.swapped", { wo: d.swappedFor })}` : ""}` });
      await onChanged();
    },
    [day, onChanged, t, truck.deviceId, truck.name],
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <button type="button" className="text-sm font-semibold text-muted underline" onClick={onBack}>{t("mw.allTrucks")}</button>
        <b className="ms-auto text-lg text-title">{truck.name}</b>
      </div>
      <WhereLine live={truck.where} />
      <Bar m={truck.scanned} n={truck.planned} />
      <p className="text-sm font-semibold text-ink">{t("mw.scannedOf", { m: truck.scanned, n: truck.planned })} · {t("mw.loadOrderHint")}</p>
      <CameraScan onCode={(code) => void submit(code)} paused={busy || Boolean(ask || pick)} feedback={flash} />
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void submit(typed); }}>
        <input className="h-12 min-w-0 flex-1 rounded-xl border border-line bg-card px-3 text-lg" dir="ltr" inputMode="text" placeholder="245353/2" aria-label={t("mw.typeCode")} value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button type="submit" disabled={busy} className="h-12 rounded-xl bg-action px-4 font-bold text-action-on">{t("mw.load")}</button>
      </form>
      {flash ? <p role="status" className={`rounded-xl px-3 py-2 text-sm font-bold ${flash.tone === "ok" ? "bg-ok text-ok-ink" : flash.tone === "warn" ? "bg-[#FDF4E2] text-[#93650C]" : "bg-late text-late-ink"}`}>{flash.text}</p> : null}
      {ask ? (
        <div role="dialog" aria-label={t("mw.askTitle")} className="flex flex-col gap-2 rounded-xl border-2 border-[#D99A1E] bg-card p-3">
          <b className="text-title">{ask.text}</b>
          <div className="flex gap-2">
            <button type="button" className="h-11 flex-1 rounded-xl bg-action font-bold text-action-on" onClick={() => { const a = ask; setAsk(null); void submit(a.code, true); }}>{t("mw.loadAnyway")}</button>
            <button type="button" className="h-11 flex-1 rounded-xl border border-line font-bold" onClick={() => setAsk(null)}>{t("mw.cancel")}</button>
          </div>
        </div>
      ) : null}
      {pick ? (
        <div role="dialog" aria-label={t("mw.pickTitle", { job: pick.jobNo })} className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3">
          <b className="text-title">{t("mw.pickTitle", { job: pick.jobNo })}</b>
          <div className="flex flex-wrap gap-2">
            {pick.pallets.map((p) => <button key={p} type="button" dir="ltr" className="rounded-lg border border-line px-3 py-2 font-bold tabular-nums" onClick={() => void submit(p)}>{p}</button>)}
          </div>
          <button type="button" className="text-sm text-muted underline" onClick={() => setPick(null)}>{t("mw.cancel")}</button>
        </div>
      ) : null}
      <ol className="flex flex-col gap-2">
        {truck.rows.map((r) => <LoadCard key={`${r.kind}:${r.orderId}:${r.docNo}`} row={r} />)}
      </ol>
    </div>
  );
}

/** כרטיס פקע ברשימת ההעמסה (the owner 1.12): הפריט מודגש, הלקוח, הפרטים, מתוכנן מול נסרק, ומספרי המשטחים שנסרקו */
function LoadCard({ row }: { row: TruckLoadRow }) {
  const { t } = useT();
  const tone = row.scanned === row.planned ? "bg-ok text-ok-ink" : row.scanned > row.planned ? "bg-late text-late-ink" : row.scanned ? "bg-[#FDF4E2] text-[#93650C]" : "bg-soft text-muted";
  return (
    <li className="flex flex-col gap-1 rounded-2xl border border-line bg-card p-3">
      <div className="flex items-start gap-2">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-[#15324A] text-xs font-bold text-white">{row.loadIndex}</span>
        <b className="flex-1 leading-tight text-title">{row.item || row.jobNo}</b>
        <span className={`rounded-full px-2 py-0.5 text-sm font-extrabold tabular-nums ${tone}`}>{row.scanned}/{row.planned}{row.unit === "qty" ? ` ${t("mw.units")}` : ""}</span>
      </div>
      <span className="text-xs font-semibold text-muted">{row.customer} · <span dir="ltr">{row.jobNo}</span>{row.docNo ? <> · <span dir="ltr">{row.docNo}</span></> : null}</span>
      <CustomerOrder orderNo={row.orderNo} className="text-xs font-semibold" />
      {row.details ? <span className="line-clamp-2 text-xs text-ink">{row.details}</span> : null}
      {row.kind === "plan" ? <ReadyChip ready={row.ready} inProduction={row.inProduction} bar /> : null}
      {row.perPallet ? <span className="text-xs text-ink">{t("mw.planLine", { n: row.planned, per: nf(row.perPallet), total: nf(row.planned * row.perPallet) })}</span> : null}
      {row.scannedPallets.length ? (
        <div className="flex flex-wrap gap-1">
          {row.scannedPallets.map((p) => <span key={p} dir="ltr" className="rounded-full bg-ok px-2 py-0.5 text-xs font-bold tabular-nums text-ok-ink">✓ {p}</span>)}
        </div>
      ) : null}
      {row.scanned < row.planned ? (
        <span className="text-xs font-bold text-[#93650C]">{t("mw.missingN", { n: row.planned - row.scanned })}{row.kind === "plan" ? ` · ${t("mw.shelf", { n: row.shelf })}` : ""}</span>
      ) : row.scanned > row.planned ? (
        <span className="text-xs font-bold text-late-ink">{t("mw.overN", { n: row.scanned - row.planned })}</span>
      ) : null}
    </li>
  );
}
