/**
 * המפה של לוח הסידור (בעלים 17.11): כל תעודה שמחכה כנקודה בצבע המשאית שלה (אפור = לא משובצת), התחנות של כל סידור
 * ממוספרות עם הקו, והמשאיות עצמן במקום האחרון שדיווחו. לחיצה על נקודה בוחרת את התעודה ברשימה.
 */
import { useEffect, useRef, useState } from "react";
import { loadMapLib, MAP_BOX_STYLE, MAP_STYLE, type MapInstance, type MapLib } from "@/components/map-lib";
import { decodePolyline, type PlanStop } from "@/lib/mes/rules/route-plan";
import type { DayNote, DayPlan } from "@/lib/mes/api";
import type { TruckLive } from "@/lib/mes/dispatch.server";

export const TRUCK_COLORS = ["#2563EB", "#D97706", "#059669", "#DC2626", "#7C3AED", "#0891B2", "#BE185D", "#4D7C0F"];
export const UNASSIGNED = "#8A94A6";

type Marker = { setLngLat(p: [number, number]): Marker; addTo(m: MapInstance): Marker; remove(): void };
type LiveMap = MapInstance & { getSource(id: string): { setData(d: unknown): void } | undefined; getLayer(id: string): unknown; resize(): void };

export type MapTruck = { id: string; name: string; color: string };

function dot(color: string, selected: boolean, label: string): HTMLElement {
  const el = document.createElement("button");
  el.type = "button";
  el.setAttribute("aria-label", label);
  el.title = label;
  el.style.cssText = `width:${selected ? 22 : 16}px;height:${selected ? 22 : 16}px;border-radius:50%;background:${color};border:${selected ? "4px solid #111" : "2px solid #fff"};box-shadow:0 1px 3px rgba(0,0,0,.35);cursor:pointer;padding:0`;
  return el;
}

function numbered(n: string, color: string, done: boolean): HTMLElement {
  const el = document.createElement("div");
  el.textContent = done ? "✓" : n;
  el.style.cssText = `min-width:26px;height:26px;padding:0 4px;border-radius:13px;background:${done ? "#fff" : color};color:${done ? color : "#fff"};font:700 13px system-ui,sans-serif;display:grid;place-items:center;border:2px solid ${done ? color : "#fff"};box-shadow:0 1px 3px rgba(0,0,0,.35)`;
  return el;
}

function truckPin(name: string, color: string, live: boolean): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h11v9H3zM14 10h4l3 3v3h-7z"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/></svg><span></span>`;
  el.querySelector("span")!.textContent = name;
  el.style.cssText = `display:flex;align-items:center;gap:4px;padding:3px 8px;border-radius:10px;background:${live ? color : "#fff"};color:${live ? "#fff" : color};border:2px solid ${color};font:700 12px system-ui,sans-serif;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,.35)`;
  return el;
}

export function BoardMap({
  notes,
  plans,
  trucks,
  live,
  selected,
  depot,
  onToggle,
  doneIds,
  focus = null,
}: {
  notes: DayNote[];
  plans: DayPlan[];
  trucks: MapTruck[];
  live: TruckLive[];
  selected: Set<string>;
  depot: [number, number] | null;
  onToggle: (id: string) => void;
  doneIds: Set<string>;
  /** centre on this truck's last position (the dispatcher clicked its line); n changes on every click, so the same truck centres again */
  focus?: { id: string; n: number } | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<LiveMap | null>(null);
  const lib = useRef<MapLib | null>(null);
  const markers = useRef<Marker[]>([]);
  const fitted = useRef(false);
  const observer = useRef<ResizeObserver | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const toggle = useRef(onToggle);
  toggle.current = onToggle;

  useEffect(() => {
    let alive = true;
    loadMapLib()
      .then((l) => {
        if (!alive || !box.current) return;
        lib.current = l;
        const m = new l.Map({ container: box.current, style: MAP_STYLE, center: depot ?? [34.85, 32.1], zoom: 9, attributionControl: { compact: true } }) as LiveMap;
        map.current = m;
        m.on("load", () => alive && setReady(true));
        // QA 17.11: מפה שנוצרה בלשונית מוסתרת (בטלפון או בטאבלט) נשארה ריקה כשנפתחה — מתעדכנים לכל שינוי גודל
        if (typeof ResizeObserver !== "undefined" && box.current) {
          const ro = new ResizeObserver(() => map.current?.resize());
          ro.observe(box.current);
          observer.current = ro;
        }
      })
      .catch((e: unknown) => {
        console.warn("[board-map]", e instanceof Error ? e.message : e);
        setFailed(true);
      });
    return () => {
      alive = false;
      observer.current?.disconnect();
      map.current?.remove();
      map.current = null;
    };
    // המפה נבנית פעם אחת; הנתונים מתעדכנים באפקט הבא
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    const l = lib.current;
    if (!ready || !m || !l) return;
    for (const mk of markers.current) mk.remove();
    markers.current = [];
    const add = (el: HTMLElement, at: [number, number]) => {
      const mk = (new l.Marker({ element: el }) as unknown as Marker).setLngLat(at).addTo(m);
      markers.current.push(mk);
    };
    const colorOf = (deviceId: string) => trucks.find((t) => t.id === deviceId)?.color ?? UNASSIGNED;
    const all: [number, number][] = [];
    // קווי הסידור, מקור אחד לכל משאית
    for (const t of trucks) {
      const plan = plans.find((p) => p.deviceId === t.id);
      const route = (plan?.stops ?? []).filter((s) => !s.blocked && !s.skipped && s.lat !== null && s.lng !== null);
      const line: [number, number][] = plan?.polyline ? decodePolyline(plan.polyline) : depot && route.length ? [depot, ...route.map((s) => [s.lng!, s.lat!] as [number, number])] : [];
      const id = `plan-${t.id}`;
      const data = { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line.length > 1 ? line : [] } };
      const src = m.getSource(id);
      if (src) src.setData(data);
      else {
        m.addSource(id, { type: "geojson", data });
        m.addLayer({ id, type: "line", source: id, paint: { "line-color": t.color, "line-width": 4, "line-opacity": plan?.stale ? 0.35 : 0.8 }, layout: { "line-cap": "round", "line-join": "round" } });
      }
      route.forEach((s: PlanStop, i) => {
        const done = s.noteIds.length > 0 && s.noteIds.every((id) => doneIds.has(id));
        add(numbered(String(i + 1), t.color, done), [s.lng!, s.lat!]);
        all.push([s.lng!, s.lat!]);
      });
    }
    // תעודות שעוד לא בסידור של המשאית שלהן (או בכלל לא משובצות)
    const inPlan = new Set(plans.flatMap((p) => p.stops.flatMap((s) => s.noteIds)));
    for (const n of notes) {
      if (n.lat === null || n.lng === null) continue;
      all.push([n.lng, n.lat]);
      if (inPlan.has(n.id) && !selected.has(n.id)) continue;
      add(Object.assign(dot(n.deviceId ? colorOf(n.deviceId) : UNASSIGNED, selected.has(n.id), `${n.customer} ${n.docNo}`), { onclick: () => toggle.current(n.id) }), [n.lng, n.lat]);
    }
    if (depot) {
      const el = document.createElement("div");
      el.textContent = "המפעל";
      el.style.cssText = "padding:2px 8px;border-radius:8px;background:#14233a;color:#fff;font:700 12px system-ui,sans-serif";
      add(el, depot);
      all.push(depot);
    }
    for (const lv of live) {
      if (!lv.last) continue;
      const t = trucks.find((x) => x.id === lv.deviceId);
      if (!t) continue;
      const pin = truckPin(t.name, t.color, lv.live);
      pin.title = `${t.name} · ${Math.max(0, Math.floor((Date.now() - Date.parse(lv.last.at)) / 60_000))}′`;
      add(pin, [lv.last.lng, lv.last.lat]);
      if (lv.live) all.push([lv.last.lng, lv.last.lat]);
    }
    m.resize();
    if (!fitted.current && all.length > 1 && (box.current?.clientWidth ?? 0) > 0) {
      fitted.current = true;
      const lngs = all.map((p) => p[0]);
      const lats = all.map((p) => p[1]);
      m.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 50, maxZoom: 13, duration: 0 });
    }
  }, [ready, notes, plans, trucks, live, selected, depot, doneIds]);

  useEffect(() => {
    const m = map.current;
    const at = focus ? live.find((x) => x.deviceId === focus.id)?.last : null;
    if (!ready || !m || !at) return;
    m.resize();
    (m as unknown as { easeTo(o: { center: [number, number]; zoom: number; duration: number }): void }).easeTo({ center: [at.lng, at.lat], zoom: 14, duration: 500 });
    // only a new click moves the map; the 45 s refresh of `live` must not pull it back
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.n, ready]);

  if (failed) return <div className="grid h-full min-h-60 place-items-center rounded-2xl bg-soft p-4 text-center text-sm text-muted">המפה לא נטענה. הרשימה והסידור עובדים בלעדיה.</div>;
  return (
    <div className="relative h-full min-h-[300px] overflow-hidden rounded-2xl border border-line bg-soft" data-testid="board-map">
      <div ref={box} style={MAP_BOX_STYLE} dir="ltr" />
      <div className="pointer-events-none absolute bottom-2 start-2 flex flex-wrap gap-1.5 rounded-lg bg-card/90 px-2 py-1 text-xs font-semibold shadow">
        <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full" style={{ background: UNASSIGNED }} />לא משובצת</span>
        {trucks.map((t) => (
          <span key={t.id} className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full" style={{ background: t.color }} />{t.name}</span>
        ))}
      </div>
    </div>
  );
}
