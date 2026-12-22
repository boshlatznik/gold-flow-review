/** MapLibre ו־OpenFreeMap: מפה בלי חשבון ובלי תשלום. נטען רק במסכים שמציגים מפה */
const MAP_VERSION = "4.7.1";

export type MapMarker = { setLngLat(p: [number, number]): { addTo(m: MapInstance): unknown } };
export type MapLib = { Map: new (o: unknown) => MapInstance; Marker: new (o?: unknown) => MapMarker };
export type MapInstance = { on(e: string, f: () => void): void; addSource(id: string, s: unknown): void; addLayer(l: unknown): void; fitBounds(b: [[number, number], [number, number]], o: unknown): void; remove(): void };

/**
 * The style of the element a map is drawn in, inline on purpose (the owner 3.12, the owner's empty map box): MapLibre's own stylesheet,
 * added to the page after the site's, sets `.maplibregl-map { position: relative }` on that element. A class such as Tailwind's
 * `absolute inset-0` loses to it (same weight, later rule), the element falls back to static flow with no content, 0 px high, and
 * the canvas and every pin are clipped away. Inline style wins over both.
 */
export const MAP_BOX_STYLE = { position: "absolute", inset: 0 } as const;

export const MAP_STYLE = "https://tiles.openfreemap.org/styles/liberty";

/** בלי התוסף הזה שמות בעברית על המפה יוצאים הפוכים ("קרב ינב" במקום "בני ברק") */
export const RTL_TEXT_PLUGIN = "https://cdn.jsdelivr.net/npm/@mapbox/mapbox-gl-rtl-text@0.2.3/mapbox-gl-rtl-text.min.js";

function addRtlText(lib: MapLib) {
  const l = lib as unknown as { getRTLTextPluginStatus?: () => string; setRTLTextPlugin?: (url: string, lazy: boolean) => Promise<void> | void };
  if (!l.setRTLTextPlugin || (l.getRTLTextPluginStatus && l.getRTLTextPluginStatus() !== "unavailable")) return;
  try {
    // לא בעצלות: העברית צריכה להיות נכונה כבר בציור הראשון
    void Promise.resolve(l.setRTLTextPlugin(RTL_TEXT_PLUGIN, false)).catch(() => undefined);
  } catch {
    // התוסף לא נטען: המפה עובדת, רק השמות בעברית הפוכים
  }
}

export function loadMapLib(): Promise<MapLib> {
  const w = window as unknown as { maplibregl?: MapLib; __mapLoading?: Promise<MapLib> };
  if (w.maplibregl) return Promise.resolve(w.maplibregl);
  w.__mapLoading ??= new Promise<MapLib>((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = `https://cdn.jsdelivr.net/npm/maplibre-gl@${MAP_VERSION}/dist/maplibre-gl.css`;
    document.head.appendChild(css);
    const js = document.createElement("script");
    js.src = `https://cdn.jsdelivr.net/npm/maplibre-gl@${MAP_VERSION}/dist/maplibre-gl.js`;
    // טעינה שנכשלה (אין רשת לרגע) לא נשמרת: הפעם הבאה שמסך מבקש מפה מנסה שוב, בלי לרענן את הדף
    const failed = () => {
      js.remove();
      css.remove();
      w.__mapLoading = undefined;
      reject(new Error("map library did not load"));
    };
    js.onload = () => {
      if (!w.maplibregl) return failed();
      addRtlText(w.maplibregl);
      resolve(w.maplibregl);
    };
    js.onerror = failed;
    document.head.appendChild(js);
  });
  return w.__mapLoading;
}
