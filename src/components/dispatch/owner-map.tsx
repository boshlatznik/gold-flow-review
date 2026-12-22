/**
 * DISPATCH-V2 — the owner's live map (the owner 1.12 via the CTO) on the phone home. Read only: each truck where it is now (a stopped
 * truck in red), its stops numbered in order (✓ when done), and the depot. The data is OwnerDay.map (rules/owner-map.ts).
 */
import { silentWarn } from "@/lib/mes/rules/company-device";
import { useEffect, useRef, useState } from "react";
import { loadMapLib, MAP_BOX_STYLE, MAP_STYLE, type MapInstance, type MapLib } from "@/components/map-lib";
import { TRUCK_COLORS } from "@/components/dispatch/board-map";
import { truckAge, type OwnerMap } from "@/lib/mes/rules/owner-map";
import { useT } from "@/lib/i18n";

type Marker = { setLngLat(p: [number, number]): Marker; addTo(m: MapInstance): Marker; remove(): void };
type LiveMap = MapInstance & { resize(): void };

const STOPPED = "#DC2626";

function pin(text: string, css: string): HTMLElement {
  const el = document.createElement("div");
  el.textContent = text;
  // the box is dir="ltr" for MapLibre; a Hebrew truck name with its age reads right to left
  el.dir = "auto";
  el.style.cssText = css;
  return el;
}

/** how long the library and the map's first full draw may take before the box says so (a phone's WebView on a slow line) */
export const MAP_WAIT_MS = 12_000;

/**
 * the owner 3.12, the phone showed an empty white box: the pins and the fit waited for MapLibre's "load", which fires only once the
 * style, sprites, glyphs and every tile of the first view arrived. A request that never finishes (a slow or stuck tile host in the
 * WebView) left the canvas blank with no pin and no message. Now the pins are DOM markers placed as soon as the map exists (they
 * need no style), the box says while it is still loading, and a library that does not load in MAP_WAIT_MS gives the message. The
 * positions list under the map (owner home) never depends on any of this.
 */
export function OwnerLiveMap({ map }: { map: OwnerMap }) {
  const { t } = useT();
  const box = useRef<HTMLDivElement>(null);
  const [inst, setInst] = useState<LiveMap | null>(null);
  const lib = useRef<MapLib | null>(null);
  const markers = useRef<Marker[]>([]);
  const fitted = useRef(false);
  const [phase, setPhase] = useState<"loading" | "ready" | "slow" | "failed">("loading");

  useEffect(() => {
    let alive = true;
    let ro: ResizeObserver | null = null;
    let made: LiveMap | null = null;
    const timer = setTimeout(() => alive && setPhase((p) => (p === "ready" ? p : made ? "slow" : "failed")), MAP_WAIT_MS);
    const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("map library late")), MAP_WAIT_MS));
    Promise.race([loadMapLib(), late])
      .then((l) => {
        if (!alive || !box.current) return;
        lib.current = l;
        made = new l.Map({ container: box.current, style: MAP_STYLE, center: map.depot ?? [34.85, 32.1], zoom: 9, attributionControl: { compact: true } }) as LiveMap;
        made.on("load", () => alive && setPhase("ready"));
        setInst(made);
        if (typeof ResizeObserver !== "undefined") {
          ro = new ResizeObserver(() => made?.resize());
          ro.observe(box.current);
        }
      })
      .catch(() => alive && setPhase("failed"));
    return () => {
      alive = false;
      clearTimeout(timer);
      ro?.disconnect();
      made?.remove();
    };
    // built once; the markers follow the data below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const l = lib.current;
    if (!inst || !l) return;
    for (const mk of markers.current) mk.remove();
    markers.current = [];
    const add = (el: HTMLElement, at: [number, number]) => markers.current.push((new l.Marker({ element: el }) as unknown as Marker).setLngLat(at).addTo(inst));
    if (map.depot) add(pin(t("mh.depot"), "padding:2px 8px;border-radius:8px;background:#14233a;color:#fff;font:700 12px system-ui,sans-serif"), map.depot);
    map.trucks.forEach((tr, i) => {
      const color = TRUCK_COLORS[i % TRUCK_COLORS.length]!;
      for (const s of tr.stops) {
        add(
          pin(s.done ? "✓" : String(s.n), `min-width:22px;height:22px;padding:0 3px;border-radius:11px;background:${s.done ? "#fff" : color};color:${s.done ? color : "#fff"};font:700 12px system-ui,sans-serif;display:grid;place-items:center;border:2px solid ${s.done ? color : "#fff"};box-shadow:0 1px 3px rgba(0,0,0,.35)`),
          [s.lng, s.lat],
        );
      }
      if (tr.at) {
        const c = tr.stopped !== null ? STOPPED : color;
        // stale (> 30 min): a grey dashed pin with the age in it, never the solid live one
        const age = truckAge(tr.at.time, Date.now());
        const ageText = age.unit === "min" ? t("mh.ageMin", { n: age.n }) : age.unit === "hour" ? t("mh.ageHour", { n: age.n }) : age.stamp;
        add(
          pin(
            tr.at.stale ? `${tr.name} · ${ageText}` : tr.stopped !== null ? `${tr.name} · ${t("mh.stoppedFor", { n: tr.stopped })}` : tr.company && silentWarn(tr.company.silentMin) ? `${tr.name} · ${t("mh.silentFor", { n: tr.company.silentMin ?? 0 })}` : tr.name,
            tr.at.stale
              ? `padding:3px 8px;border-radius:10px;background:#E5E7EB;color:#4B5563;border:2px dashed #6B7280;font:700 12px system-ui,sans-serif;white-space:nowrap;opacity:.9`
              : `padding:3px 8px;border-radius:10px;background:${tr.at.live ? c : "#fff"};color:${tr.at.live ? "#fff" : c};border:2px solid ${c};font:700 12px system-ui,sans-serif;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,.35)`,
          ),
          [tr.at.lng, tr.at.lat],
        );
      }
    });
    inst.resize();
    if (!fitted.current && map.bounds && (box.current?.clientWidth ?? 0) > 0) {
      fitted.current = true;
      inst.fitBounds(map.bounds, { padding: 40, maxZoom: 13, duration: 0 });
    }
  }, [inst, map, t]);

  if (phase === "failed") return <p className="rounded-2xl bg-soft p-3 text-center text-sm text-muted" data-testid="owner-map-failed">{t("mh.mapFailed")}</p>;
  return (
    <div className="relative h-72 overflow-hidden rounded-2xl border border-line bg-soft" data-testid="owner-map" data-phase={phase}>
      <div ref={box} style={MAP_BOX_STYLE} dir="ltr" />
      {phase !== "ready" ? (
        <span className="pointer-events-none absolute inset-x-2 top-2 z-10 rounded-lg bg-card/90 px-2 py-1 text-center text-xs font-bold text-muted shadow-sm" role="status">
          {phase === "slow" ? t("mh.mapSlow") : t("mh.mapLoading")}
        </span>
      ) : null}
    </div>
  );
}
