/**
 * סידור משלוחים ← הגדרות (היה ניהול → משאיות; בעלים 4.11, לפי הסרטון של איתוראן: "האם תוכל לייצר ניראות כזאת"). מפה עם המשאית, נסיעות, ק"מ וזמן על הכביש,
 * ניווט ב־Waze. לפי משאית, לא לפי נהג. נטען בכניסה ובכפתור בלבד, בלי בדיקות ברקע.
 * המפה: המסלול המתוכנן בזהב, הנקודות בפועל והחתימות מעליו. MapLibre ו־OpenFreeMap, בלי חשבון ובלי תשלום. לא נטענה: הנתונים נשארים, וקישור למיקום.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { addDriverDevice, newPairCode, setPhoneKind, setTruckCapacity, createTruckShare, decidePairRequest, pairRequestsView, revokeDriverDevice, revokeTruckShare, trucksView, type PairRequestRow, type TruckRow } from "@/lib/mes/api";
import { loadMapLib, MAP_STYLE, type MapInstance } from "@/components/map-lib";
import { TruckSettingsForm } from "@/components/truck-settings";
import { QaScopeCard } from "@/components/dispatch/qa-panel";
import { LogisticsBotCard } from "@/components/logistics-bot-card";
import { VehiclesCard } from "@/components/vehicles-card";
import { useProfile } from "@/components/mes-ui";
import { hasRole } from "@/lib/mes/rules/roles";
import { moduleActive } from "@/lib/platform/module-registry";
import { decodePolyline } from "@/lib/mes/rules/route-plan";
import { fmtDateTime, fmtTime } from "@/lib/mes/rules/dates";
import { wazeLink } from "@/lib/mes/rules/truck-trips";
import { startPolling } from "@/lib/poll";
import { useT } from "@/lib/i18n";

const clock = (at: number | string) => fmtTime(typeof at === "number" ? new Date(at) : at);
const when = (at: string) => fmtDateTime(at);
const hours = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

/** מספר על המפה: תחנה מתוכננת, או חתימה בירוק */
function pin(text: string, color: string): HTMLElement {
  const el = document.createElement("div");
  el.textContent = text;
  el.style.cssText = `width:26px;height:26px;border-radius:50%;background:${color};color:#fff;font:700 13px sans-serif;display:grid;place-items:center;border:2px solid #fff`;
  return el;
}

/** קוד חיבור: 6 ספרות גדולות ו־QR (בעלים 17.11: "הנהג סורק או מקליד"). באפליקציה: "התחבר" → סריקה, או הקלדה בתיבות */
function PairCode({ code, expires }: { code: string; expires: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let live = true;
    void import("qrcode").then((q) => q.default.toString(code, { type: "svg", margin: 1, errorCorrectionLevel: "M" })).then((x) => live && setSvg(x)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [code]);
  return (
    <div className="flex flex-wrap items-center gap-5 rounded-xl bg-soft p-4" aria-label="קוד חיבור">
      {svg ? <div className="size-56 shrink-0 rounded-lg bg-white p-2" aria-label="QR לסריקה באפליקציה" role="img" dangerouslySetInnerHTML={{ __html: svg }} /> : null}
      <div className="grid gap-2">
        <b dir="ltr" data-testid="pair-code" className="text-6xl tracking-[0.25em] tabular-nums">{code}</b>
        <span className="text-sm">{expires ? `בתוקף עד ${clock(expires)}` : "בתוקף 30 דקות"}</span>
      </div>
    </div>
  );
}

function TruckMap({ truck }: { truck: TruckRow }) {
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const stops = (truck.plan?.stops ?? []).filter((s) => !s.blocked && !s.skipped && s.lat !== null && s.lng !== null);
  const line = truck.plan?.polyline ? decodePolyline(truck.plan.polyline) : stops.map((s) => [s.lng!, s.lat!] as [number, number]);
  const signed = truck.signed.filter((s) => s.lat !== null && s.lng !== null);
  const all = [...truck.route, ...line, ...signed.map((s) => [s.lng!, s.lat!] as [number, number])];
  const hasMap = all.length > 0;
  useEffect(() => {
    if (!box.current || !hasMap) return;
    let map: MapInstance | null = null;
    let live = true;
    loadMapLib()
      .then((lib) => {
        if (!live || !box.current) return;
        map = new lib.Map({ container: box.current, style: MAP_STYLE, center: all.at(-1), zoom: 11, attributionControl: { compact: true } });
        const m = map;
        m.on("load", () => {
          if (line.length > 1) {
            m.addSource("plan", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line } } });
            m.addLayer({ id: "plan", type: "line", source: "plan", paint: { "line-color": "#c79a37", "line-width": 5, "line-opacity": 0.75 } });
          }
          if (truck.route.length > 0) {
            m.addSource("actual", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "MultiPoint", coordinates: truck.route } } });
            m.addLayer({ id: "actual", type: "circle", source: "actual", paint: { "circle-color": "#14233a", "circle-radius": 4, "circle-stroke-color": "#fff", "circle-stroke-width": 1 } });
          }
          const lngs = all.map((p) => p[0]);
          const lats = all.map((p) => p[1]);
          if (all.length > 1) m.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 40, maxZoom: 15, duration: 0 });
        });
        stops.forEach((s, i) => new lib.Marker({ element: pin(String(i + 1), "#14233a") }).setLngLat([s.lng!, s.lat!]).addTo(m));
        signed.forEach((s) => new lib.Marker({ element: pin("✓", "#1b7a4b") }).setLngLat([s.lng!, s.lat!]).addTo(m));
        if (truck.route.length > 0) new lib.Marker({ color: "#d9ad4b" }).setLngLat(truck.route.at(-1)!).addTo(m);
      })
      .catch((e: unknown) => {
        // הנתונים נשארים על המסך. הסיבה ביומן הדפדפן: בלי רשת למפה, או דפדפן בלי WebGL
        console.warn("[truck-map]", e instanceof Error ? e.message : e);
        setFailed(true);
      });
    return () => {
      live = false;
      map?.remove();
    };
    // הנתונים מגיעים יחד בטעינה של המסך
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [truck]);
  if (!hasMap) return <div className="grid h-40 place-items-center rounded-lg bg-soft text-sm text-muted">עוד אין מיקום מהמשאית הזו</div>;
  if (failed) return <p className="rounded-lg bg-soft p-3 text-sm text-muted">המפה לא נטענה. המיקום האחרון בקישור למטה.</p>;
  return <div ref={box} data-testid="truck-map" className="h-64 overflow-hidden rounded-lg bg-soft" dir="ltr" />;
}

/** קישור שיתוף שפג. הקישור המלא מוצג פעם אחת, כי במסד נשמר רק ה־hash */
function Share({ truck, onChange }: { truck: TruckRow; onChange: () => void }) {
  const [hours, setHours] = useState(2);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  return (
    <div className="grid gap-2 rounded-lg border border-line p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <b>שיתוף מיקום</b>
        <select className="h-11 rounded-lg border border-line bg-card px-2" value={hours} onChange={(e) => setHours(Number(e.target.value))} aria-label="תוקף הקישור">
          <option value={2}>לשעתיים</option>
          <option value={8}>ל־8 שעות</option>
          <option value={24}>ליממה</option>
        </select>
        <button
          type="button"
          className="h-11 rounded-lg border border-line px-3 font-semibold"
          onClick={async () => {
            setError("");
            const r = await createTruckShare({ data: { deviceId: truck.id, hours } });
            if (!r.ok) return setError(r.error);
            setUrl(`${window.location.origin}/t/${r.data.token}`);
            onChange();
          }}
        >
          יצירת קישור
        </button>
      </div>
      {url ? (
        <p className="flex flex-wrap items-center gap-2">
          <bdi dir="ltr" className="min-w-0 break-all">{url}</bdi>
          <button type="button" className="h-11 rounded-lg border border-line px-3 font-semibold" onClick={() => void navigator.clipboard?.writeText(url)}>העתקה</button>
        </p>
      ) : null}
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
      {truck.shares.map((s) => (
        <p key={s.id} className="flex flex-wrap items-center justify-between gap-2">
          <span>קישור פעיל עד {when(s.expiresAt)}</span>
          <button
            type="button"
            className="h-11 px-2 font-semibold text-late-ink"
            onClick={async () => {
              await revokeTruckShare({ data: { id: s.id } });
              onChange();
            }}
          >
            ביטול הקישור
          </button>
        </p>
      ))}
    </div>
  );
}

function Bars({ truck }: { truck: TruckRow }) {
  const top = Math.max(1, ...truck.days.map((d) => d.km));
  if (truck.days.length === 0) return null;
  return (
    <div className="flex h-24 items-end gap-2" role="img" aria-label="ק״מ לפי ימים">
      {truck.days.map((d) => (
        <div key={d.day} className="flex min-w-0 flex-1 flex-col items-center gap-1 text-xs text-muted">
          <span>{Math.round(d.km)}</span>
          <div className="w-full rounded-t bg-[#c79a37]" style={{ height: `${Math.max(4, (d.km / top) * 56)}px` }} />
          <span dir="ltr">{d.day.slice(8)}/{d.day.slice(5, 7)}</span>
        </div>
      ))}
    </div>
  );
}

function Truck({ truck, onChange }: { truck: TruckRow; onChange: () => void }) {
  const profile = useProfile();
  // a company device in the vehicle (the owner 2.12): owner and administration, with the new app on (also checked on the server)
  const companyOk = moduleActive(profile, "new_app") && hasRole(profile, "admin");
  const [range, setRange] = useState<"today" | "week" | "month">("today");
  const shown = truck[range];
  const last = truck.trips[0];
  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4" aria-label={truck.name}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-bold">{truck.name}</h3>
        {truck.paired ? <span data-testid="app-version" className={`rounded-full px-2 py-0.5 text-xs font-semibold ${truck.appVersion ? "bg-soft" : "bg-hold text-late-ink"}`}>{truck.appVersion ? `אפליקציה ${truck.appVersion}` : "אפליקציה ישנה (1.0.16 או לפני): לעדכן"}</span> : null}
        <span className="text-sm text-muted">{truck.last ? `מיקום אחרון ${when(truck.last.at)}${truck.last.battery !== null ? ` · סוללה ${truck.last.battery}%` : ""}` : truck.paired ? "מחובר, עוד אין מיקום" : "ממתין לחיבור"}</span>
      </div>
      <div className="grid gap-2 rounded-lg border border-line p-3 text-sm" role="group" aria-label={`סוג הטלפון, ${truck.name}`}>
        <div className={`grid gap-2 ${companyOk || truck.phoneKind === "vehicle" ? "grid-cols-3" : "grid-cols-2"}`}>
          {([["work", "טלפון עבודה"], ["personal", "טלפון אישי"], ...(companyOk || truck.phoneKind === "vehicle" ? ([["vehicle", "מכשיר חברה ברכב"]] as const) : [])] as const).map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              aria-pressed={truck.phoneKind === kind}
              className={`min-h-11 rounded-lg border px-3 font-semibold ${truck.phoneKind === kind ? "border-[#15324A] bg-[#15324A] text-white" : "border-line bg-card"}`}
              onClick={async () => {
                await setPhoneKind({ data: { deviceId: truck.id, kind } });
                onChange();
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="text-muted">{truck.phoneKind === "vehicle" ? "המכשיר נשאר ברכב ומשדר מיקום כל הזמן. המיקום האחרון מופיע תמיד במפה של הבעלים ושל הסדרן, ואחרי 15 דקות בלי שידור — \"לא שידר\"." : truck.phoneKind === "work" ? "המעקב מתחיל לבד בשעות העבודה (7:00–19:00) כשהאפליקציה פתוחה, וגם בלחיצה על ניווט לתחנה הראשונה." : "המעקב מתחיל בלחיצה: התחלה, או ניווט לתחנה הראשונה. אחרי 19:00 לא נשמר מיקום."}</p>
      </div>
      <form
        className="flex flex-wrap items-end gap-2 rounded-lg border border-line p-3 text-sm"
        aria-label={`קיבולת, ${truck.name}`}
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          await setTruckCapacity({ data: { deviceId: truck.id, capacity: Number(f.get("capacity")), trailer: Number(f.get("trailer")) } });
          onChange();
        }}
      >
        <label className="grid gap-1">
          משטחים במשאית
          <input name="capacity" type="number" min={1} max={60} defaultValue={truck.capacity} className="h-11 w-24 rounded-lg border border-line bg-card px-2" />
        </label>
        <label className="grid gap-1">
          עוד עם נגרר (0 = אין)
          <input name="trailer" type="number" min={0} max={40} defaultValue={truck.trailer} className="h-11 w-24 rounded-lg border border-line bg-card px-2" />
        </label>
        <button type="submit" className="h-11 rounded-lg border border-line px-3 font-semibold">שמירה</button>
      </form>
      {truck.pairCode ? <p className="rounded-lg bg-soft p-3 text-sm font-semibold">קוד חיבור פעיל: <bdi dir="ltr">{truck.pairCode}</bdi> · מוצג גדול בראש המסך</p> : null}
      <TruckMap truck={truck} />
      <div className="flex gap-2" role="group" aria-label="תקופה">
        {([["today", "היום"], ["week", "7 ימים"], ["month", "30 יום"]] as const).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={range === id} onClick={() => setRange(id)} className={`h-11 flex-1 rounded-lg border border-line text-sm font-semibold ${range === id ? "bg-action text-action-on" : ""}`}>
            {label}
          </button>
        ))}
      </div>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div className="rounded-lg border border-line p-3"><dt className="text-muted">ק״מ, בקירוב</dt><dd className="text-xl font-bold">{Math.round(shown.km)}</dd></div>
        <div className="rounded-lg border border-line p-3"><dt className="text-muted">זמן על הכביש</dt><dd className="text-xl font-bold" dir="ltr">{hours(shown.minutes)}</dd></div>
      </dl>
      <Bars truck={truck} />
      {last ? <p className="text-sm"><b>הנסיעה האחרונה:</b> {when(new Date(last.from).toISOString())} עד {clock(last.to)} · {last.km.toFixed(1)} ק״מ</p> : null}
      {truck.signed.length > 0 ? (
        <ul className="grid gap-1 text-sm">
          {truck.signed.slice(0, 6).map((s) => (
            <li key={s.id}><a className="font-semibold text-action-ink" href={`/ship/${s.id}`}><bdi dir="ltr">{s.docNo}</bdi></a> · {s.customer} · {s.signer} · {when(s.at)}</li>
          ))}
        </ul>
      ) : null}
      <Share truck={truck} onChange={onChange} />
      <div className="flex flex-wrap gap-2">
        {truck.last ? <a className="inline-flex h-11 items-center rounded-lg bg-action px-4 text-sm font-semibold text-action-on" href={wazeLink(truck.last.lat, truck.last.lng)} target="_blank" rel="noreferrer">ניווט ב־Waze</a> : null}
        <button
          type="button"
          className="h-11 rounded-lg border border-line px-4 text-sm"
          onClick={async () => {
            if (!window.confirm(`לנתק את ${truck.name}? הטלפון יפסיק לעבוד מול המערכת מיד.`)) return;
            await revokeDriverDevice({ data: { id: truck.id } });
            onChange();
          }}
        >
          ניתוק הטלפון
        </button>
      </div>
    </section>
  );
}

/** בקשות חיבור שהטלפון שלח (בעלים 16.11): משאית חדשה, או במקום הטלפון של משאית קיימת */
function PairRequests({ trucks, onDone }: { trucks: TruckRow[]; onDone: () => void }) {
  const [rows, setRows] = useState<PairRequestRow[]>([]);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const res = await pairRequestsView();
    if (res.ok) setRows(res.data);
  }, []);
  // רק כשהלשונית מוצגת: מחשב שנשאר פתוח בלילה לא מעיר את המסד (מפרט 03a)
  useEffect(() => startPolling(() => void load(), 30_000), [load]);
  if (rows.length === 0) return null;
  return (
    <section className="grid gap-3 rounded-xl border-2 border-action bg-card p-4" aria-label="טלפונים שמבקשים להתחבר">
      <h3 className="text-lg font-bold">טלפונים שמבקשים להתחבר</h3>
      {error ? <p className="text-danger">{error}</p> : null}
      {rows.map((r) => (
        <PairRequestCard
          key={r.id}
          row={r}
          trucks={trucks}
          onDecide={async (approve, deviceId, name) => {
            setError("");
            const res = await decidePairRequest({ data: { id: r.id, approve, deviceId, name } });
            if (!res.ok) setError(res.error);
            await load();
            onDone();
          }}
        />
      ))}
    </section>
  );
}

function PairRequestCard({ row, trucks, onDecide }: { row: PairRequestRow; trucks: TruckRow[]; onDecide: (approve: boolean, deviceId: string, name: string) => Promise<void> }) {
  // משאית קיימת באותו שם: ברירת המחדל היא להחליף את הטלפון שלה, לא לפתוח משאית כפולה (Grok, סקירה 16.11)
  const same = trucks.find((t) => t.name.trim().toLowerCase() === row.name.trim().toLowerCase());
  const [target, setTarget] = useState(same?.id ?? "");
  const [name, setName] = useState(row.name);
  const [busy, setBusy] = useState(false);
  const run = async (approve: boolean) => {
    setBusy(true);
    try {
      await onDecide(approve, approve ? target : "", name.trim());
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-2 border-t border-line pt-3 first:border-t-0 first:pt-0">
      <p>
        <b>{row.name}</b>
        <span className="text-sm text-muted">
          {row.model ? ` · ${row.model}` : ""} · נשלחה {fmtTime(row.createdAt)}
        </span>
      </p>
      {row.match ? (
        <p className="text-sm">
          קוד אימות: <b dir="ltr" className="text-lg tracking-widest">{row.match}</b> · מאשרים רק אם זה הקוד שמופיע בטלפון של הנהג
        </p>
      ) : null}
      {same && target === "" ? <p className="text-sm font-semibold text-danger">יש כבר משאית בשם {same.name}. אם זה טלפון חדש שלה, בוחרים "במקום הטלפון של {same.name}".</p> : null}
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">
          לחבר בתור
          <select className="h-12 rounded-lg border border-line bg-card px-3" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">משאית חדשה</option>
            {trucks.map((t) => (
              <option key={t.id} value={t.id}>
                {`במקום הטלפון של ${t.name}`}
              </option>
            ))}
          </select>
        </label>
        {target === "" ? (
          <label className="grid gap-1 text-sm">
            שם המשאית
            <input className="h-12 rounded-lg border border-line bg-card px-3" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        ) : null}
        <button type="button" disabled={busy || (target === "" && !name.trim())} className="h-12 rounded-lg bg-action px-4 font-semibold text-action-on disabled:opacity-50" onClick={() => void run(true)}>
          אישור
        </button>
        <button type="button" disabled={busy} className="h-12 rounded-lg border border-line px-4" onClick={() => void run(false)}>
          דחייה
        </button>
      </div>
      {target !== "" ? <p className="text-sm text-muted">הטלפון הקודם של המשאית יתנתק. הנסיעות, החתימות והסידורים שלה נשארים.</p> : null}
    </div>
  );
}

/**
 * "הקוד מהמשרד" בראש המסך (בעלים 19.11: באפליקציה כתוב "פנה למנהל המחסן, והוא ייתן לך קוד", ובמשרד לא היה איפה למצוא אותו).
 * קוד פעיל: 6 ספרות גדולות ו־QR. משאית שממתינה לחיבור: כפתור שמציג קוד. משאית חדשה: שם וקוד.
 */
function OfficeCodes({ trucks, onChange }: { trucks: TruckRow[]; onChange: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const active = trucks.filter((t) => t.active);
  const withCode = active.filter((t) => t.pairCode);
  const waiting = active.filter((t) => !t.pairCode && !t.paired);
  const paired = active.filter((t) => !t.pairCode && t.paired);
  // קוד שפג יורד מהמסך לבד
  useEffect(() => {
    const ends = withCode.map((t) => Date.parse(t.pairExpires)).filter((n) => Number.isFinite(n));
    if (ends.length === 0) return;
    const t = setTimeout(onChange, Math.max(1_000, Math.min(...ends) - Date.now() + 1_000));
    return () => clearTimeout(t);
  }, [withCode, onChange]);
  const show = async (t: TruckRow) => {
    if (t.paired && !window.confirm(`קוד לטלפון חלופי ל־${t.name}? כשטלפון אחר יתחבר בקוד, הטלפון הנוכחי יתנתק.`)) return;
    setError("");
    setBusy(t.id);
    const r = await newPairCode({ data: { deviceId: t.id } });
    setBusy("");
    if (!r.ok) setError(r.error);
    onChange();
  };
  return (
    <section className="grid gap-4 rounded-2xl border-2 border-action bg-card p-4" aria-label="הקוד מהמשרד">
      <div>
        <h3 className="text-xl font-bold text-title">הקוד מהמשרד, לאפליקציית הנהג</h3>
        <p className="text-sm text-muted">באפליקציה: "הקוד מהמשרד". הנהג לוחץ "סריקת הקוד מהמסך במשרד" וסורק את הריבוע, או מקליד את 6 הספרות. כל קוד בתוקף 30 דקות.</p>
      </div>
      {withCode.map((t) => (
        <div key={t.id} className="grid gap-2">
          <b className="text-lg">{t.name}</b>
          <PairCode code={t.pairCode} expires={t.pairExpires} />
        </div>
      ))}
      {waiting.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {waiting.map((t) => (
            <button key={t.id} type="button" disabled={busy === t.id} className="min-h-12 rounded-lg bg-action px-4 font-bold text-action-on disabled:opacity-50" onClick={() => void show(t)}>
              הצגת קוד ל־{t.name}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">
          משאית חדשה
          <input className="h-12 rounded-lg border border-line bg-card px-3" value={name} onChange={(e) => setName(e.target.value)} placeholder="משאית 1" />
        </label>
        <button
          type="button"
          disabled={!name.trim() || busy === "new"}
          className="h-12 rounded-lg border border-line px-4 font-semibold disabled:opacity-50"
          onClick={async () => {
            setError("");
            setBusy("new");
            const res = await addDriverDevice({ data: { name: name.trim() } });
            setBusy("");
            if (!res.ok) setError(res.error);
            else setName("");
            onChange();
          }}
        >
          יצירת קוד
        </button>
      </div>
      {paired.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer">טלפון חלופי למשאית מחוברת</summary>
          <div className="mt-2 flex flex-wrap gap-2">
            {paired.map((t) => (
              <button key={t.id} type="button" disabled={busy === t.id} className="min-h-11 rounded-lg border border-line px-3 font-semibold disabled:opacity-50" onClick={() => void show(t)}>
                קוד ל־{t.name}
              </button>
            ))}
          </div>
        </details>
      ) : null}
      {error ? <p className="font-semibold text-danger" role="alert">{error}</p> : null}
    </section>
  );
}

/**
 * סידור משלוחים ← הגדרות (‎/dispatch?view=settings‎, הבעלים 14.12.2026, הגדרות חלופה A שלב 5 — היה הגדרות ← "משאית"): הקוד מהמשרד,
 * הרכבים, בקשות החיבור, כרטיס לכל משאית, הגדרות החישוב, היקף ה־QA ומפתח בוט הלוגיסטיקה. טלפוני הסוכנים עברו להגדרות ← אנשים
 * (‎?tab=agents‎), והחתימה בוואטסאפ להגדרות ← חיבורים (‎?tab=wasign‎) — אותם תפקידים.
 */
export function TrucksPanel() {
  const { t } = useT();
  const [trucks, setTrucks] = useState<TruckRow[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const res = await trucksView();
    if (res.ok) setTrucks(res.data);
    else setError(res.error);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <div className="grid gap-4">
      <div className="grid gap-1 rounded-2xl border border-line bg-card p-4">
        <h3 className="text-lg font-bold text-title">{t("disp.set.title")}</h3>
        <p className="text-sm text-muted">{t("disp.set.hint")}</p>
      </div>
      {trucks ? <OfficeCodes trucks={trucks} onChange={() => void load()} /> : null}
      {trucks ? <VehiclesCard trucks={trucks} onChange={() => void load()} /> : null}
      <PairRequests trucks={trucks ?? []} onDone={() => void load()} />
      <p className="text-sm text-muted">טלפון חדש: מתקינים את האפליקציה מ־gold-flow-driver-site.vercel.app ולוחצים בה "חיבור למערכת". הבקשה מופיעה כאן לאישור. או בקוד: "הקוד מהמשרד" למעלה.</p>
      <div>
        <button type="button" className="h-12 rounded-lg border border-line px-4" onClick={() => void load()}>
          רענון
        </button>
      </div>
      {error ? <p className="text-danger">{error}</p> : null}
      {trucks === null ? <p className="text-sm text-muted">טוען…</p> : null}
      {trucks?.length === 0 ? <p className="text-sm text-muted">עוד אין טלפון מחובר. לוחצים "חיבור למערכת" באפליקציה בטלפון.</p> : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {trucks?.filter((t) => t.active).map((t) => <Truck key={t.id} truck={t} onChange={() => void load()} />)}
      </div>
      <TruckSettingsForm />
      <QaScopeCard />
      <LogisticsBotCard />
    </div>
  );
}
