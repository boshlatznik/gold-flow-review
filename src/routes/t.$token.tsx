import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadMapLib, MAP_STYLE, type MapInstance } from "@/components/map-lib";
import { truckShareView, type TruckShareView } from "@/lib/mes/api";
import { fmtDateTime } from "@/lib/mes/rules/dates";

/**
 * /t/<קוד> — קישור שיתוף מיקום של משאית (בעלים 4.11). בלי התחברות: שם המשאית והמיקום האחרון בלבד.
 * הקישור פג לבד, ואז נשאר דף כללי. רענון בכפתור, בלי בדיקות ברקע.
 */
export const Route = createFileRoute("/t/$token")({
  component: SharePage,
  head: () => ({ meta: [{ title: "מיקום משאית · GOLD FLOW" }, { name: "robots", content: "noindex" }] }),
});

function SharePage() {
  const { token } = Route.useParams();
  const [view, setView] = useState<TruckShareView | null | undefined>(undefined);
  const box = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    const r = await truckShareView({ data: { token } }).catch(() => null);
    setView(r && r.ok ? r.data : null);
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);
  const last = view?.last;
  useEffect(() => {
    if (!last || !box.current) return;
    let map: MapInstance | null = null;
    let live = true;
    loadMapLib()
      .then((lib) => {
        if (!live || !box.current) return;
        map = new lib.Map({ container: box.current, style: MAP_STYLE, center: [last.lng, last.lat], zoom: 12, attributionControl: { compact: true } });
        new lib.Marker({ color: "#14233a" }).setLngLat([last.lng, last.lat]).addTo(map);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      map?.remove();
    };
  }, [last]);
  if (view === undefined) return <main dir="rtl" className="grid min-h-screen place-items-center bg-background p-6 text-sm text-muted">טוען…</main>;
  if (view === null) {
    return (
      <main dir="rtl" className="grid min-h-screen place-items-center bg-background p-6 text-center">
        <div className="grid max-w-sm gap-2">
          <h1 className="text-xl font-bold">הקישור כבר לא פעיל</h1>
          <p className="text-sm text-muted">אפשר לבקש קישור חדש מאות הזהב.</p>
        </div>
      </main>
    );
  }
  return (
    <main dir="rtl" className="mx-auto grid min-h-screen max-w-2xl content-start gap-3 bg-background p-4">
      <h1 className="text-xl font-bold">{view.name}</h1>
      {last ? <div ref={box} data-testid="share-map" className="h-96 overflow-hidden rounded-lg bg-soft" dir="ltr" /> : <p className="text-sm text-muted">עוד אין מיקום מהמשאית הזו.</p>}
      <p className="text-sm">{last ? `עודכן ${fmtDateTime(last.at)}. ` : ""}הקישור בתוקף עד {fmtDateTime(view.expiresAt)}.</p>
      <button type="button" className="h-11 rounded-lg bg-action px-4 text-sm font-semibold text-action-on" onClick={() => void load()}>
        רענון
      </button>
    </main>
  );
}
