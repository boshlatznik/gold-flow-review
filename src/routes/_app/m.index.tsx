/**
 * DISPATCH-V2 — האפליקציה לפי תפקיד (the owner 1.12, אושר: "אפליקציה אחת, התפקיד קובע את מסך הבית"; הסקיצות docs/screens/dispatch-v2/png/m-*.png).
 * /m: הבית לפי התפקיד (rules/mobile-roles.ts). בעלים — היום במבט אחד; סדרן — הלוח בטלפון (משאיות, התראות, הזזה והעברה של תחנות);
 * מחסנאי — /m/warehouse (מסך עובד, כל השפות). הנהג נשאר באפליקציית הטלפון המצומד. מי שיש לו כמה תפקידים — מתג בראש המסך.
 */
import { startPolling } from "@/lib/poll";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Shell, useProfile } from "@/components/mes-ui";
import { canOpen } from "@/lib/mes/rules/roles";
import type { TodayDot } from "@/lib/mes/rules/admin-nav";
import { assignTrucks, computeDayPlan, dayPlanView, dispatchLive, dispatchMapView, ownerDayView, saveStopOrder, todayDot, type DayPlanView, type DispatchLive, type OwnerDay } from "@/lib/mes/api";
import { canIssueFromPhone, homeRole, mobileRoles, type MobileRole } from "@/lib/mes/rules/mobile-roles";
import { fmtDate, fmtTime, israelYmd } from "@/lib/mes/rules/dates";
import { REASON_NEEDED } from "@/lib/mes/rules/logix-trip";
import { liveEtas } from "@/lib/mes/rules/live-eta";
import { unplannedOnTruck } from "@/lib/mes/rules/board-v2";
import { dispatcherSteps, type DispatcherMove } from "@/lib/mes/rules/mobile-roles";
import { TRUCK_COLORS } from "@/components/dispatch/board-map";
import { OwnerLiveMap } from "@/components/dispatch/owner-map";
import { kmh, silentWarn } from "@/lib/mes/rules/company-device";
import { positionRows, truckAge, type DayRouteTruck, type OwnerMap, type OwnerMapTruck } from "@/lib/mes/rules/owner-map";
import { useT } from "@/lib/i18n";
import { ReadyChip } from "@/components/dispatch/ready-chip";
import { OrderSearch } from "@/components/dispatch/order-search";
import { safeCall } from "@/lib/safe-call";

type Search = { as?: MobileRole };
export const Route = createFileRoute("/_app/m/")({
  validateSearch: (s: Record<string, unknown>): Search => (s.as === "owner" || s.as === "dispatcher" || s.as === "warehouse" || s.as === "office" ? { as: s.as } : {}),
  component: MobileHome,
});

function MobileHome() {
  const { t } = useT();
  const profile = useProfile();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const roles = mobileRoles(profile, profile.machines);
  const role = homeRole(profile, profile.machines, search.as);
  useEffect(() => {
    if (role === "warehouse") void navigate({ to: "/m/warehouse" });
  }, [navigate, role]);
  return (
    <Shell title={t("mh.title")} backTo="/">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-3 p-3">
        {roles.length > 1 ? (
          <div role="tablist" aria-label={t("mh.roles")} className="flex gap-1 rounded-xl bg-soft p-1">
            {roles.map((r) => (
              <button key={r} type="button" role="tab" aria-selected={role === r} className={`h-10 flex-1 rounded-lg text-sm font-bold ${role === r ? "bg-card text-title shadow-sm" : "text-muted"}`} onClick={() => (r === "warehouse" ? void navigate({ to: "/m/warehouse" }) : void navigate({ to: "/m", search: { as: r } }))}>
                {t(`mh.role.${r}`)}
              </button>
            ))}
          </div>
        ) : null}
        {!role ? <p className="text-sm text-muted">{t("mh.none")}</p> : role === "owner" ? <OwnerHome /> : role === "dispatcher" ? <DispatcherHome /> : role === "office" ? <OfficeHome /> : null}
      </div>
    </Shell>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string | number; sub?: string; tone?: "bad" }) {
  return (
    <div className={`flex flex-col gap-0.5 rounded-2xl border bg-card p-3 ${tone === "bad" ? "border-[#F3B4AE]" : "border-line"}`}>
      <span className={`text-xs font-bold ${tone === "bad" ? "text-late-ink" : "text-muted"}`}>{label}</span>
      <b className={`text-3xl tabular-nums ${tone === "bad" ? "text-late-ink" : "text-title"}`}>{value}</b>
      {sub ? <span className="text-xs text-muted">{sub}</span> : null}
    </div>
  );
}

/** כניסה לסריקת משטח והפקת תעודה (/ship-scan), בבית של כל תפקיד שמותר לו לסרוק: בעלים, סדרן, משרד (the owner 6.12) */
function NoteTile() {
  const { t } = useT();
  const profile = useProfile();
  if (!canIssueFromPhone(profile, profile.machines ?? [])) return null;
  return (
    <Link to="/ship-scan" data-testid="issue-note-tile" className="flex min-h-16 flex-col gap-0.5 rounded-2xl bg-action px-4 py-3 text-action-on">
      <b className="text-lg">{t("mh.issueNote")}</b>
      <span className="text-xs opacity-90">{t("mh.issueNoteHint")}</span>
    </Link>
  );
}

/** הבעלים: היום במבט אחד. קריאה בלבד (חוץ מכניסה להפקת תעודה) */
function OwnerHome() {
  const { t } = useT();
  const [d, setD] = useState<OwnerDay | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const load = async () => {
      const r = await safeCall(() => ownerDayView(), { label: "ownerDayView" });
      if (r.ok) setD(r.data);
      else setError(r.error);
    };
    return startPolling(() => void load(), 60_000);
  }, []);
  if (error) return <p role="alert" className="text-sm font-semibold text-late-ink">{error}</p>;
  if (!d) return <p className="text-sm text-muted">{t("mh.loading")}</p>;
  const out = d.trucks.filter((x) => x.trip === "out").length;
  return (
    <>
      <NoteTile />
      <OrderSearch />
      <div className="flex items-end gap-4 rounded-2xl bg-[#14233A] p-4 text-white">
        <div>
          <span className="text-xs text-[#CBD5E1]">{t("mh.otifWeek")}</span>
          <b className="block text-4xl tabular-nums text-[#D9AD4B]">{d.otif.week === null ? "—" : `${Math.round(d.otif.week)}%`}</b>
        </div>
        <div className="flex-1 text-xs text-[#CBD5E1]">
          <p>{t("mh.stopsToday", { done: d.stops.done, total: d.stops.total })}</p>
          <div className="my-1 h-2 overflow-hidden rounded-full bg-white/15"><i className="block h-full bg-[#D9AD4B]" style={{ width: `${d.stops.total ? (d.stops.done / d.stops.total) * 100 : 0}%` }} /></div>
          {d.otif.lastWeek !== null ? <p>{t("mh.lastWeek", { n: Math.round(d.otif.lastWeek) })}</p> : null}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Tile label={t("mh.trucksOut")} value={`${out}/${d.trucks.length}`} />
        <Tile label={t("mh.lateNow")} value={d.lateNow} tone={d.lateNow ? "bad" : undefined} />
        <Tile label={t("mh.waiting")} value={d.waiting.notes} sub={t("mh.waitingSub", { late: d.waiting.late, days: d.waiting.oldestDays ?? 0 })} />
        <Tile label={t("mh.problems")} value={d.problems.stopped + d.problems.skipped + d.problems.requests} sub={t("mh.problemsSub", { stopped: d.problems.stopped, skipped: d.problems.skipped, requests: d.problems.requests })} tone={d.problems.stopped ? "bad" : undefined} />
      </div>
      <section className="flex flex-col gap-1" data-testid="today-plan">
        <b className="text-title">{t("mh.todayTitle")}</b>
        <span className="text-xs text-muted">{fmtDate(d.day)}</span>
        <ul className="flex flex-col rounded-2xl border border-line bg-card px-3">
          {d.today.map((r) => {
            const x = d.trucks.find((tr) => tr.deviceId === r.deviceId);
            return (
              <RouteRow key={r.deviceId} route={r}>
                {x ? (
                  <>
                    <span className="text-xs text-muted">{t(`mh.trip.${x.trip}` as never)} · {t("mh.truckLine", { done: x.done, total: x.total, pallets: x.pallets })}{x.endAt ? ` · ${t("mh.endsAt", { at: fmtTime(x.endAt) })}` : ""}</span>
                    {x.stopped !== null ? <span className="text-xs font-bold text-late-ink">{t("mh.stoppedFor", { n: x.stopped })}</span> : x.lateMin !== null && x.lateMin > 0 ? <span className="text-xs font-bold text-[#93650C]">{t("mh.lateBy", { n: x.lateMin })}</span> : null}
                    <CompanyLine company={d.map.trucks.find((m) => m.deviceId === x.deviceId)?.company ?? null} at={d.map.trucks.find((m) => m.deviceId === x.deviceId)?.at?.time ?? ""} />
                  </>
                ) : null}
              </RouteRow>
            );
          })}
          {d.today.length === 0 ? <li className="py-3 text-sm text-muted">{t("mh.noRoutesToday")}</li> : null}
        </ul>
      </section>
      <TruckLocations map={d.map} />
      <section className="flex flex-col gap-1" data-testid="tomorrow-plan">
        <b className="text-title">{t("mh.tomorrowTitle")}</b>
        <span className="text-xs text-muted">{d.tomorrow.isTomorrow ? fmtDate(d.tomorrow.day) : t("mh.tomorrowNext", { date: fmtDate(d.tomorrow.day) })}</span>
        <ul className="flex flex-col rounded-2xl border border-line bg-card px-3">
          {d.tomorrow.trucks.map((r) => <RouteRow key={r.deviceId} route={r} future />)}
        </ul>
      </section>
      <div className="flex flex-col gap-1 rounded-2xl border border-[#F2D39A] bg-[#FFFCF4] p-3">
        <div className="flex items-center gap-2"><b className="text-title">{t("mh.notInHash")}</b><span className="ms-auto rounded-full bg-action-tint px-2 py-0.5 text-xs font-bold text-action-ink">{t("mh.readOnly")}</span></div>
        <div className="flex items-baseline gap-2"><b className="text-3xl tabular-nums text-title">{d.notInHash.count}</b><span className="text-sm text-muted">{t("mh.notInHashSub")}</span></div>
        {d.notInHash.oldestDays !== null ? <span className="text-xs text-muted">{t("mh.oldest", { n: d.notInHash.oldestDays })}</span> : null}
      </div>
      <Link to="/m" search={{ as: "dispatcher" }} className="text-center text-sm font-semibold text-muted underline">{t("mh.toDispatcher")}</Link>
    </>
  );
}

type Res = { ok: true } | { ok: false; error: string };

/** הסדרן בטלפון: משאיות, התראות (עצירה, בקשות נהג), התחנות של משאית; להזיז, להעביר, להוציא. אותן פעולות כמו בלוח */
function DispatcherHome() {
  const { t } = useT();
  const day = israelYmd();
  const [view, setView] = useState<DayPlanView | null>(null);
  const [live, setLive] = useState<DispatchLive | null>(null);
  const [map, setMap] = useState<OwnerMap | null>(null);
  const [pick, setPick] = useState<string>("");
  const [sheet, setSheet] = useState<string>("");
  const [msg, setMsg] = useState("");
  const load = useCallback(async () => {
    const [v, l, m] = await Promise.all([safeCall(() => dayPlanView({ data: { day } }), { label: "dayPlanView" }), safeCall(() => dispatchLive({ data: { day } }), { label: "dispatchLive" }), safeCall(() => dispatchMapView(), { label: "dispatchMapView" })]);
    if (v.ok) setView(v.data);
    else setMsg(v.error);
    if (l.ok) setLive(l.data);
    if (m.ok) setMap(m.data);
  }, [day]);
  useEffect(() => {
    return startPolling(() => void load(), 45_000);
  }, [load]);
  /** פעולת סדרן = רצף קריאות (dispatcherSteps). סידור חי: הסיבה נשאלת פעם אחת ונשלחת בכל השלבים; כשל עוצר, והחלון נשאר פתוח */
  const run = useCallback(
    async (move: DispatcherMove, keys: string[], deviceId: string) => {
      let reason = "";
      let error = "";
      for (const step of dispatcherSteps(move, keys)) {
        const call = (why: string): Promise<Res> =>
          step.call === "order"
            ? (saveStopOrder({ data: { day, deviceId, keys: step.keys, reason: why } }) as Promise<Res>)
            : step.call === "assign"
              ? (assignTrucks({ data: { day, ids: step.ids, deviceId: step.deviceId, reason: why } }) as Promise<Res>)
              : (computeDayPlan({ data: { day, deviceId: step.deviceId, reason: why } }) as Promise<Res>);
        let r = await call(reason);
        if (!r.ok && r.error === REASON_NEEDED) {
          const why = (window.prompt(t("mh.reasonAsk")) ?? "").trim();
          if (!why) {
            await load();
            return;
          }
          reason = why;
          r = await call(why);
        }
        if (!r.ok) {
          error = r.error;
          break;
        }
      }
      setMsg(error || t("mh.saved"));
      if (!error) setSheet("");
      await load();
    },
    [day, load, t],
  );
  const trucks = useMemo(() => (view?.devices ?? []).map((d, i) => ({ ...d, color: TRUCK_COLORS[i % TRUCK_COLORS.length]! })), [view?.devices]);
  if (!view) return <p className="text-sm text-muted">{msg || t("mh.loading")}</p>;
  const selected = pick || trucks[0]?.id || "";
  const plan = view.plans.find((p) => p.deviceId === selected);
  const stops = plan?.stops ?? [];
  const keys = stops.map((s) => s.key);
  const s = stops.find((x) => x.key === sheet);
  const shipped = new Set(view.shippedIds);
  // the times update with the truck (the owner 16.12): pending stops from its last GPS point and now (rules/live-eta.ts)
  const at = map?.trucks.find((x) => x.deviceId === selected)?.at ?? null;
  const liveEta = plan?.status === "approved" ? liveEtas({ stops, done: new Set(stops.filter((st) => st.noteIds.length > 0 && st.noteIds.every((id) => shipped.has(id))).map((st) => st.key)), at: at ? { lat: at.lat, lng: at.lng } : null, nowMs: Date.now() }).etas : null;
  const alerts = live?.alerts ?? [];
  // שובצו למשאית ועוד לא בסידור המחושב
  const waitingOn = unplannedOnTruck(selected, stops, view.notes, view.planned).map((id) => view.notes.find((n) => n.id === id)?.customer ?? view.planned.find((p) => p.key === id)?.label ?? id);
  const requests = (live?.requests ?? []).filter((r) => r.status === "pending");
  return (
    <>
      <div className="flex gap-2 overflow-x-auto">
        {trucks.map((x) => {
          const p = view.plans.find((pl) => pl.deviceId === x.id);
          return (
            <button key={x.id} type="button" aria-pressed={selected === x.id} onClick={() => setPick(x.id)} className={`flex min-w-28 flex-col gap-0.5 rounded-xl border p-2 text-start ${selected === x.id ? "border-[#15324A] bg-card" : "border-line bg-soft"}`} style={{ borderTop: `4px solid ${x.color}` }}>
              <b className="text-sm text-title">{x.name}</b>
              <span className="text-xs text-muted">{p?.trip?.label ?? t("mh.noPlan")} · {t("mh.stopsN", { n: p?.stops.length ?? 0 })}</span>
              {(() => {
                const l = live?.live.find((v) => v.deviceId === x.id);
                return l?.phoneKind === "vehicle" ? <CompanyLine company={{ silentMin: l.silentMin, kmh: kmh(l.last?.speed), moving: l.moving }} at={l.last?.at ?? ""} /> : null;
              })()}
            </button>
          );
        })}
      </div>
      {alerts.map((a) => <p key={a.deviceId} role="alert" className="rounded-xl bg-late px-3 py-2 text-sm font-bold text-late-ink">{t("mh.alertStopped", { truck: a.truck, n: a.minutes })}</p>)}
      {requests.map((r) => <p key={r.id} className="rounded-xl bg-[#EEF3FB] px-3 py-2 text-sm font-bold text-[#1E40AF]">{t("mh.alertRequest", { truck: r.truck, kind: r.kindLabel, reason: r.reason })}</p>)}
      {msg ? <p role="status" className="text-sm font-semibold text-muted">{msg}</p> : null}
      <ol className="flex flex-col rounded-2xl border border-line bg-card px-3">
        {stops.length === 0 && !waitingOn.length ? <li className="py-3 text-sm text-muted">{t("mh.noStops")}</li> : null}
        {waitingOn.length ? <li className="py-2 text-xs font-bold text-[#93650C]">{t("mh.notComputed", { n: waitingOn.length })}: {waitingOn.join(" · ")}</li> : null}
        {stops.map((st, i) => {
          const done = st.noteIds.length > 0 && st.noteIds.every((id) => shipped.has(id));
          return (
            <li key={st.key} className={`flex items-center gap-2 border-b border-line py-2 last:border-0 ${done ? "opacity-55" : ""}`}>
              <span className="grid size-7 place-items-center rounded-full text-xs font-bold text-white" style={{ background: done ? "#CBD5E1" : trucks.find((x) => x.id === selected)?.color }}>{done ? "✓" : i + 1}</span>
              <div className="flex min-w-0 flex-1 flex-col">
                <b className="truncate text-title">{st.customer}</b>
                <span className="truncate text-xs text-muted">{st.address}{st.hours ? ` · ${st.hours}` : ""}</span>
              </div>
              <span className="flex flex-col items-end text-sm font-bold tabular-nums" dir="ltr">{st.eta ? fmtTime(liveEta?.get(st.key) ?? st.eta) : "—"}{liveEta?.get(st.key) && liveEta.get(st.key) !== st.eta ? <s className="text-xs font-normal text-muted">{fmtTime(st.eta)}</s> : null}</span>
              {!done ? <button type="button" className="rounded-lg border border-line px-2 py-1 text-xs font-bold" aria-label={t("mh.actionsFor", { customer: st.customer })} onClick={() => setSheet(st.key)}>⋯</button> : null}
            </li>
          );
        })}
      </ol>
      {map ? <TruckLocations map={map} /> : null}
      {s ? (
        <div role="dialog" aria-label={s.customer} className="fixed inset-x-0 bottom-0 z-50 flex flex-col gap-2 rounded-t-2xl border-t border-line bg-card p-4 shadow-2xl">
          <b className="text-lg text-title">{s.customer}</b>
          <span className="text-xs text-muted">{s.address}</span>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="h-11 rounded-xl border border-line font-bold" disabled={keys.indexOf(s.key) === 0} onClick={() => void run({ kind: "earlier", key: s.key }, keys, selected)}>↑ {t("mh.earlier")}</button>
            <button type="button" className="h-11 rounded-xl border border-line font-bold" disabled={keys.indexOf(s.key) === keys.length - 1} onClick={() => void run({ kind: "later", key: s.key }, keys, selected)}>↓ {t("mh.later")}</button>
          </div>
          <span className="text-xs font-bold text-muted">{t("mh.moveTo")}</span>
          <div className="grid grid-cols-3 gap-2">
            {trucks.filter((x) => x.id !== selected).map((x) => (
              <button key={x.id} type="button" className="h-12 rounded-xl border border-line text-sm font-bold" style={{ borderTop: `4px solid ${x.color}` }} onClick={() => void run({ kind: "transfer", ids: s.noteIds, to: x.id }, keys, selected)}>{x.name}</button>
            ))}
          </div>
          <button type="button" className="h-11 rounded-xl border border-line font-bold text-late-ink" onClick={() => void run({ kind: "takeOff", ids: s.noteIds }, keys, selected)}>{t("mh.takeOff")}</button>
          <button type="button" className="text-sm text-muted underline" onClick={() => setSheet("")}>{t("mh.close")}</button>
          {plan?.trip && ["with_driver", "out"].includes(plan.trip.state) ? <span className="text-center text-xs text-muted">{t("mh.liveHint")}</span> : null}
        </div>
      ) : null}
      <Link to="/dispatch" className="text-center text-sm font-semibold text-muted underline">{t("mh.toBoard")}</Link>
    </>
  );
}

/** one truck's route of a day: driver, departure, the stops in order, each delivered or pending (tomorrow: no status) */
function RouteRow({ route, future, children }: { route: DayRouteTruck; future?: boolean; children?: ReactNode }) {
  const { t } = useT();
  return (
    <li className="flex flex-col gap-0.5 border-b border-line py-2 last:border-0">
      <div className="flex flex-wrap items-center gap-x-2">
        <b className="text-title">{route.name}</b>
        {route.driver ? <span className="text-xs text-muted">{route.driver}</span> : null}
        {route.departAt ? <span className="text-xs font-bold text-ink">{t("mh.departAt", { at: fmtTime(route.departAt) })}</span> : null}
        <span className="ms-auto rounded-full bg-soft px-2 py-0.5 text-xs font-bold text-ink">{route.stops.length ? t("mh.stopsN", { n: route.stops.length }) : t("mh.noPlan")}</span>
      </div>
      {children}
      {route.stops.length ? (
        <ol className="mt-1 flex flex-col gap-1">
          {route.stops.map((st, i) => (
            <li key={i} className="flex items-start gap-2 text-sm">
              <span className={`grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold ${!future && st.status === "delivered" ? "bg-[#DCFCE7] text-[#15803D]" : "bg-soft text-ink"}`}>{!future && st.status === "delivered" ? "✓" : i + 1}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <b className="truncate text-title">{st.customer}</b>
                {st.address || st.eta ? <span className="truncate text-xs text-muted">{[st.address, st.eta ? fmtTime(st.eta) : ""].filter(Boolean).join(" · ")}{!future && st.planned && st.status !== "delivered" ? <s className="ms-1" data-testid="planned-eta">{t("mh.plannedAt", { at: fmtTime(st.planned) })}</s> : null}</span> : null}
                {st.ready && st.status !== "delivered" ? <ReadyChip ready={st.ready.ready} inProduction={st.ready.left} /> : null}
              </span>
              {!future ? <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${st.status === "delivered" ? "bg-[#DCFCE7] text-[#15803D]" : "bg-soft text-muted"}`} data-status={st.status}>{t(st.status === "delivered" ? "mh.stopDelivered" : "mh.stopPending")}</span> : null}
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  );
}

/** where the trucks are (owner home and dispatcher home, the owner 7.12): the map, every truck with its last-known time, and GPS is not proof of delivery */
function TruckLocations({ map }: { map: OwnerMap }) {
  const { t } = useT();
  return (
    <section className="flex flex-col gap-1" data-testid="truck-locations">
      <b className="text-title">{t("mh.mapTitle")}</b>
      <OwnerLiveMap map={map} />
      {/* every truck with its last position, also when the map does not load (never an empty box) */}
      <ul className="flex flex-col rounded-2xl border border-line bg-card px-3" data-testid="positions">
        {positionRows(map, Date.now()).map((p) => (
          <li key={p.deviceId} className="flex items-center gap-2 border-b border-line py-2 last:border-0" data-state={p.state}>
            <b className={`text-sm ${p.state === "stale" ? "text-[#6B7280]" : "text-title"}`}>{p.name}</b>
            <span className="ms-auto"><PositionAge at={map.trucks.find((m) => m.deviceId === p.deviceId)?.at ?? null} /></span>
          </li>
        ))}
      </ul>
      <span className="text-xs text-muted">{t("mh.gpsNote")}</span>
    </section>
  );
}

/** the last known position of a truck: how old, and a stale one (> 30 min) looks different from a live one */
function PositionAge({ at }: { at: OwnerMapTruck["at"] }) {
  const { t } = useT();
  if (!at) return <span className="text-xs text-muted">{t("mh.noLocation")}</span>;
  const age = truckAge(at.time, Date.now());
  const text = age.unit === "min" ? t("mh.ageMin", { n: age.n }) : age.unit === "hour" ? t("mh.ageHour", { n: age.n }) : age.stamp;
  return at.stale ? <span className="text-xs font-bold text-[#6B7280]">{t("mh.positionStale", { age: text })}</span> : <span className="text-xs font-bold text-[#15803D]">{t("mh.positionLive", { age: text })}</span>;
}

/** a company device in the vehicle (the owner 2.12): always where it is — last seen, speed, moving or standing; "לא שידר X דק׳" after 15 minutes */
function CompanyLine({ company, at }: { company: OwnerMapTruck["company"]; at: string }) {
  const { t } = useT();
  if (!company) return null;
  if (silentWarn(company.silentMin)) return <span className="text-xs font-bold text-late-ink">{t("mh.silentFor", { n: company.silentMin ?? 0 })}{at ? ` · ${t("mh.seenAt", { at: fmtTime(at) })}` : ""}</span>;
  if (!at) return <span className="text-xs text-muted">{t("mh.noPointYet")}</span>;
  return (
    <span className="text-xs text-muted">
      {t("mh.seenAt", { at: fmtTime(at) })}
      {company.kmh !== null ? ` · ${t("mh.kmh", { n: company.kmh })}` : ""} · {company.moving ? t("mh.moving") : t("mh.standing")}
    </span>
  );
}

/** המשרד בטלפון (האפליקציה האחת, the owner 2.12): מה שמחכה לי, ובלחיצה אחת למסך. כל אריח רק אם המסך נפתח לי (canOpen); הספירות של הנקודה של «היום» */
function OfficeHome() {
  const { t } = useT();
  const profile = useProfile();
  const [dot, setDot] = useState<TodayDot | null>(null);
  useEffect(() => {
    void safeCall(() => todayDot(), { label: "todayDot" }).then((r) => r.ok && setDot(r.data));
  }, []);
  const tiles = [
    { to: "/tasks", label: t("mh.office.tasks"), count: dot?.overdue ?? null, countLabel: t("mh.office.overdue") },
    { to: "/approvals", label: t("mh.office.approvals"), count: dot?.waiting ?? null, countLabel: t("mh.office.waiting") },
    { to: "/ship-sign", label: t("mh.office.sign"), count: null, countLabel: "" },
    { to: "/ship", label: t("mh.office.notes"), count: null, countLabel: "" },
    { to: "/order", label: t("mh.office.order"), count: null, countLabel: "" },
    { to: "/lookup", label: t("mh.office.lookup"), count: null, countLabel: "" },
    { to: "/hash", label: t("mh.office.hash"), count: null, countLabel: "" },
  ].filter((x) => canOpen(profile, x.to));
  return (
    <nav aria-label={t("mh.role.office")} className="grid grid-cols-2 gap-2">
      <div className="col-span-2 contents"><NoteTile /></div>
      {tiles.map((x) => (
        <Link key={x.to} to={x.to} className={`flex min-h-24 flex-col gap-1 rounded-2xl border bg-card p-3 ${x.count ? "border-[#D99A1E]" : "border-line"}`}>
          <b className="text-title">{x.label}</b>
          {x.count ? <span className="text-sm font-bold text-[#93650C]">{x.countLabel}: {x.count}</span> : null}
        </Link>
      ))}
    </nav>
  );
}
