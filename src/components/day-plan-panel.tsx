/**
 * סידור משלוחים → יום. לוח סידור (בעלים 4.11; עיצוב מחדש 17.11: "לא מספיק נח ואינטואיטיבי ... תבצע את הכל ... אלגנטי מודרני ואינטואיטיבי").
 * מימין: התעודות שמחכות, מקובצות לפי לקוח, בחירה של כמה ושיבוץ בלחיצה. במרכז: מפה — תעודות בצבע המשאית, התחנות והקו, והמשאיות
 * במקום שבו הן עכשיו. מתחת: כרטיס לכל משאית — מצב חי, התקדמות, שעת יציאה, ציר התחנות, אישור, הדפסה ורשימת העמסה למחסן.
 * למעלה: בקשות שינוי מסלול מהנהגים. שינוי שיבוץ מחשב את הסידור לבד אחרי רגע. תעודות שכבר חויבו בחשבשבת יוצאות לבד.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  approvalChecksView,
  approveDayPlan,
  assignTrucks,
  addressPickNeeds,
  checkNotesInHash,
  computeDayPlan,
  dayPlanView,
  dispatchLive,
  locateNotes,
  markDelivered,
  replanHere,
  saveStopOrder,
  setDeparture,
  setNotePlace,
  findPlaces,
  setDriverName,
  setStopNote,
  setTrailer,
  setVehiclePhone,
  type DayPlan,
  type DayPlanView,
  type DispatchLive,
} from "@/lib/mes/api";
import { addDaysYmd, fmtDate, fmtTime, israelYmd } from "@/lib/mes/rules/dates";
import { clockInput, clockText, fromClockInput } from "@/lib/mes/rules/receiving-hours";
import { loadingOrder, type PlanStop } from "@/lib/mes/rules/route-plan";
import { palletsOfPart, partKey, partsOf } from "@/lib/mes/rules/job-parts";
import { UNCONFIRMED_NOTES } from "@/lib/mes/rules/unconfirmed-notes";
import { StopConfirmBox } from "@/components/stop-confirm-box";
import { WazeLink } from "@/components/mes-ui";
import { BoardMap, TRUCK_COLORS, type MapTruck } from "@/components/dispatch/board-map";
import { NotesPanel, PlacePicker } from "@/components/dispatch/notes-panel";
import { RequestsPanel } from "@/components/dispatch/requests-panel";
import { LoadingList } from "@/components/dispatch/loading-list";
import { lockedState, REASON_NEEDED } from "@/lib/mes/rules/logix-trip";
import { useT } from "@/lib/i18n";
import { safeCall } from "@/lib/safe-call";
import { escapeHtml } from "@/lib/html-escape";
import { TimeInput } from "@/components/date-input";

type TruckLive = DispatchLive["live"][number];
type Res = { ok: true } | { ok: false; error: string };

/**
 * LOGIX שלב 4: סידור שהנהג כבר קיבל — שואלים סיבה לפני השינוי (ביטול = לא משנים). כשהמתג כבוי אפשר להשאיר ריק, ונרשמת אזהרה ביומן;
 * כשהוא דולק השרת עונה REASON_NEEDED, ושואלים שוב.
 */
async function withReason<R extends Res>(question: string, locked: boolean, call: (reason: string) => Promise<R>): Promise<R | Res> {
  const ask = () => (typeof window === "undefined" ? "" : window.prompt(question));
  // שואלים רק כשהשרת דורש סיבה (מתג logix_blocks דולק). מתג כבוי: עובר, ונרשמת אזהרה ביומן בלבד ("warnings in the log only")
  void locked;
  const reason = "";
  const res = await call(reason);
  if (!res.ok && res.error === REASON_NEEDED) {
    const typed = ask()?.trim();
    if (typed) return call(typed);
  }
  return res;
}

const INPUT = "h-11 rounded-lg border border-line bg-card px-2 text-sm";
const BUTTON = "inline-flex min-h-11 items-center justify-center rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-soft disabled:opacity-50";
const PICKED = "inline-flex min-h-11 items-center justify-center rounded-lg border border-[#15324A] bg-[#15324A] px-3 text-sm font-semibold text-white";
const GOLD = "inline-flex min-h-11 items-center justify-center rounded-lg bg-action px-5 text-sm font-bold text-action-on hover:bg-action-deep disabled:opacity-50";
const DAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
export const dayName = (ymd: string) => DAY_NAMES[new Date(`${ymd}T12:00:00Z`).getUTCDay()]!;

const etaText = (s: PlanStop) => (s.eta ? `${s.estimated ? "בערך " : ""}${fmtTime(s.eta)}` : "");
const hoursText = (h: string) => h.replace(/(\d{1,2}:\d{2})\s*[–-]\s*(\d{1,2}:\d{2})/g, "$1 עד $2");
const pal = (n: number) => (n === 1 ? "משטח אחד" : `${n.toLocaleString("he-IL")} משטחים`);
const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return m < 1 ? "עכשיו" : m < 60 ? `לפני ${m} דק׳` : `לפני ${Math.floor(m / 60)} שע׳`;
};
const LIVE_EVERY_MS = 45_000;
const COMPUTE_AFTER_MS = 1_500;

/** דף הדפסה נפרד: סדר נסיעה, ובצדו סדר העמסה הפוך */
function printPlan(truck: string, day: string, plan: DayPlan) {
  const onRoute = plan.stops.filter((s) => !s.blocked && !s.skipped);
  const off = plan.stops.filter((s) => s.blocked || s.skipped);
  const row = (s: PlanStop, n: number) => `<tr><td>${n}</td><td>${escapeHtml(s.customer)}<br>${escapeHtml(s.address)}</td><td>${s.docNos.map(escapeHtml).join("<br>")}</td><td>${escapeHtml(etaText(s))}</td><td>${escapeHtml(s.hours)}</td><td>${s.warnings.map(escapeHtml).join("<br>")}</td></tr>`;
  const win = window.open("", "_blank");
  if (!win) return;
  win.document.write(`<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>סידור יום · ${escapeHtml(truck)}</title>
<style>body{font:bold 13px sans-serif;color:#000;margin:12mm}h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:16px 0 4px}table{width:100%;border-collapse:collapse}td,th{border:.6mm solid #000;padding:4px;text-align:right;vertical-align:top}</style></head><body>
<h1>סידור יום · ${escapeHtml(truck)} · ${escapeHtml(fmtDate(day))}</h1>
<h2>סדר נסיעה</h2><table><tr><th>#</th><th>לקוח וכתובת</th><th>תעודות</th><th>הגעה</th><th>שעות קבלה</th><th>הערות</th></tr>${onRoute.map((s, i) => row(s, i + 1)).join("")}</table>
<h2>סדר העמסה (הראשון עולה ראשון, ויורד אחרון)</h2><table><tr><th>#</th><th>לקוח וכתובת</th><th>תעודות</th><th>הגעה</th><th>שעות קבלה</th><th>הערות</th></tr>${loadingOrder(plan.stops).map((s, i) => row(s, i + 1)).join("")}</table>
${off.length > 0 ? `<h2>לא במסלול</h2><table><tr><th>#</th><th>לקוח וכתובת</th><th>תעודות</th><th>הגעה</th><th>שעות קבלה</th><th>סיבה</th></tr>${off.map((s, i) => row(s, i + 1)).join("")}</table>` : ""}
</body></html>`);
  win.document.close();
  win.focus();
  win.print();
}

function Pill({ tone, children }: { tone: "ok" | "warn" | "risk" | "idle" | "busy"; children: React.ReactNode }) {
  const cls = { ok: "bg-ok text-ok-ink", warn: "bg-[#FBF5E6] text-[#7D5C12]", risk: "bg-[#FDEEEE] text-late-ink", idle: "bg-soft text-muted", busy: "bg-[#EEF3FB] text-[#1E40AF]" }[tone];
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-bold ${cls}`}>{children}</span>;
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "risk" | "ok" }) {
  return (
    <div className="rounded-xl border border-line bg-card px-4 py-2.5">
      <p className="text-xs font-semibold text-muted">{label}</p>
      <p className={`text-2xl font-bold tabular-nums ${tone === "risk" ? "text-late-ink" : tone === "ok" ? "text-ok-ink" : "text-title"}`}>{value}</p>
    </div>
  );
}

function StopRow({
  stop,
  n,
  color,
  done,
  day,
  deviceId,
  locked,
  canUp,
  canDown,
  onMove,
  onRemove,
  onDone,
  onError,
  note,
  onNote,
}: {
  stop: PlanStop;
  n: number;
  color: string;
  done: boolean;
  day: string;
  deviceId: string;
  locked: boolean;
  canUp: boolean;
  canDown: boolean;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
  onDone: () => void;
  onError: (t: string) => void;
  note: string;
  onNote: (text: string) => void;
}) {
  const { t: say } = useT();
  const [place, setPlace] = useState("");
  const [found, setFound] = useState<{ name: string; address: string; lat: number; lng: number }[] | null>(null);
  const [searching, setSearching] = useState(false);
  const off = stop.blocked || stop.skipped;
  const save = async (at: string) => {
    const r = await setNotePlace({ data: { day, deviceId, noteId: stop.noteIds[0]!, place: at } });
    if (r.ok) onDone();
    else onError(r.error);
  };
  // קישור או מספרים: נשמר מיד. שם או כתובת: חיפוש בגוגל ובוחרים (בעלים 18.11)
  const findOrSave = async () => {
    const text = place.trim();
    if (/^(https?:\/\/|www\.|waze\.com|-?\d{1,2}\.\d+\s*[, ]\s*-?\d)/i.test(text)) return save(text);
    setSearching(true);
    const r = await findPlaces({ data: { text: text || stop.address } });
    setSearching(false);
    if (!r.ok) return onError(r.error);
    // "לא הופעל" / "עצור": הודעה ברורה, ויש קישור לווייז בכל מקרה
    if (r.data.state !== "ok") return onError(r.data.state === "disabled" ? `${say("ps.disabled")}. ${say("ps.disabledHint")}` : say("ps.limit"));
    setFound(r.data.places);
  };
  return (
    <li className="relative flex gap-3 pb-3 last:pb-0">
      <span aria-hidden className="absolute bottom-0 start-[15px] top-8 w-0.5 bg-line" />
      <span
        className="relative z-[1] grid size-8 shrink-0 place-items-center rounded-full text-sm font-bold"
        style={off ? { background: "#FDEEEE", color: "#9B1C1C" } : done ? { background: "#fff", color, border: `2px solid ${color}` } : { background: color, color: "#fff" }}
      >
        {off ? "!" : done ? "✓" : n}
      </span>
      <div className={`grid min-w-0 flex-1 gap-1 rounded-xl border p-3 ${off ? "border-late-ink/40 bg-[#FDEEEE]/40" : done ? "border-line bg-soft/60" : "border-line bg-card"}`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className={`font-bold text-title ${done ? "line-through decoration-1" : ""}`}>{off ? "לא במסלול · " : ""}{stop.customer}</p>
            <p className="text-sm text-muted">{stop.address}</p>
          </div>
          {!off && stop.eta ? (
            <div className="text-end">
              <p className="text-lg font-bold tabular-nums text-title">{done ? "נמסר" : etaText(stop)}</p>
              {!done && stop.margin !== null ? <p className="text-xs text-muted">עוד {clockText(stop.margin)} עד הסגירה</p> : null}
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs">
          <span className="rounded-full bg-soft px-2 py-0.5 font-semibold"><bdi dir="ltr">{stop.docNos.join(", ")}</bdi></span>
          {stop.hours ? <span className="rounded-full bg-ok px-2 py-0.5 font-semibold text-ok-ink">{hoursText(stop.hours)}</span> : null}
          {stop.pallets ? <span className="rounded-full bg-soft px-2 py-0.5 font-semibold">{pal(stop.pallets)}</span> : null}
          <span className="rounded-full bg-soft px-2 py-0.5 font-semibold">פריקה {stop.minutes} דק׳{stop.learned ? " · נלמד" : ""}</span>
        </div>
        {stop.warnings.map((w) => (
          <p key={w} className="text-sm font-semibold text-late-ink">{w}</p>
        ))}
        {!done && !off ? (
          <input
            key={note}
            defaultValue={note}
            placeholder="הערה לנהג בתחנה הזו"
            aria-label={`הערה לנהג, ${stop.customer}`}
            className={`${INPUT} h-10 w-full ${note ? "border-[#D9AD4B] bg-[#FBF5E6] font-semibold" : ""}`}
            onBlur={(e) => e.target.value.trim() !== note && onNote(e.target.value.trim())}
          />
        ) : note ? <p className="text-sm font-semibold text-[#7D5C12]">הערה לנהג: {note}</p> : null}
        {stop.lat === null ? (
          <>
          <div className="flex flex-wrap gap-2">
            <WazeLink name={place.trim() || stop.address} lat={stop.lat} lng={stop.lng} className={`${BUTTON} inline-flex items-center`} />
            <input
              className={`${INPUT} min-w-0 flex-1`}
              dir="auto"
              name={`place-${stop.noteIds[0]}`}
              autoComplete="off"
              value={place}
              onChange={(e) => {
                setPlace(e.target.value);
                setFound(null);
              }}
              onKeyDown={(e) => e.key === "Enter" && void findOrSave()}
              placeholder="שם המקום (למשל לקוח כב), כתובת, או קישור מוויז"
              aria-label={`מיקום מהמפה, ${stop.customer}`}
            />
            <button type="button" className={BUTTON} disabled={searching} onClick={() => void findOrSave()}>
              {searching ? "מחפש…" : "חיפוש"}
            </button>
          </div>
          {found ? (
            <ul className="grid gap-1" aria-label={`מקומות שגוגל מצא, ${stop.customer}`}>
              {found.length === 0 ? <li className="text-sm text-muted">לא נמצא</li> : null}
              {found.map((p) => (
                <li key={`${p.lat},${p.lng}`}>
                  <button type="button" className="w-full rounded-lg border border-line bg-card px-3 py-2 text-start hover:bg-soft" onClick={() => void save(`${p.lat}, ${p.lng}`)}>
                    <b className="text-title">{p.name}</b>
                    {p.address ? <span className="block text-xs text-muted">{p.address}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          </>
        ) : null}
        {!locked && !done ? (
          <div className="flex flex-wrap gap-2">
            {!off ? (
              <>
                <button type="button" className={`${BUTTON} !min-h-9`} disabled={!canUp} aria-label={`להקדים את ${stop.customer}`} onClick={() => onMove(-1)}>▲ הקדמה</button>
                <button type="button" className={`${BUTTON} !min-h-9`} disabled={!canDown} aria-label={`לאחר את ${stop.customer}`} onClick={() => onMove(1)}>▼ איחור</button>
              </>
            ) : null}
            {stop.noteIds.some((id) => id.startsWith("ext:")) ? (
              <span className="ms-auto rounded-lg bg-soft px-3 py-2 text-xs font-semibold text-muted">ספק חיצוני — משנים ב־ממתין למשלוח › לספק חיצוני</span>
            ) : (
              <button type="button" className={`${BUTTON} !min-h-9 ms-auto text-late-ink`} aria-label={`הוצאה מהמשאית: ${stop.customer}`} onClick={onRemove}>× הוצאה</button>
            )}
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** שעת יציאה ליום: מה שנקבע, אחרת ההגדרה; להיום לא לפני עכשיו */
function Departure({ view, device, plan, onChange, onError }: { view: DayPlanView; device: { id: string; name: string }; plan: DayPlan | undefined; onChange: () => Promise<void>; onError: (t: string) => void }) {
  const { t: say } = useT();
  const base = plan?.departMinute ?? view.settings.startMinute;
  const today = view.day === israelYmd();
  const effective = today ? Math.max(base, view.nowMinute) : base;
  const save = async (minute: number | null) => {
    onError("");
    const r = await withReason(say("lx.reasonNeededPrompt"), Boolean(plan && lockedState(plan.trip.state)), (reason) => setDeparture({ data: { day: view.day, deviceId: device.id, minute, reason } }));
    if (!r.ok) onError(r.error);
    await onChange();
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label className="inline-flex items-center gap-2 font-semibold">
        יציאה
        <TimeInput className={`${INPUT} h-10 w-28`} aria-label={`שעת יציאה, ${device.name}`} value={clockInput(effective)} onChange={(e) => e.target.value && void save(fromClockInput(e.target.value))} />
      </label>
      {plan?.departMinute != null ? (
        <button type="button" className="text-xs font-semibold text-muted underline" onClick={() => void save(null)}>לפי ההגדרות ({clockInput(view.settings.startMinute)})</button>
      ) : today && effective > base ? (
        <span className="text-xs text-muted">לפי השעה עכשיו (בהגדרות {clockInput(base)})</span>
      ) : null}
    </div>
  );
}

function LiveLine({ live }: { live: TruckLive | undefined }) {
  if (!live?.last) return <span className="text-sm text-muted">עוד לא דיווח מיקום</span>;
  const late = live.lateMin;
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      <span className={`inline-flex items-center gap-1.5 font-semibold ${live.live ? "text-ok-ink" : "text-muted"}`}>
        <i className={`inline-block size-2.5 rounded-full ${live.live ? "animate-pulse bg-ok-ink" : "bg-muted"}`} />
        {live.live ? (live.moving ? "בנסיעה" : "עומד") : "לא פעיל"} · {ago(live.last.at)}
      </span>
      {live.next ? <span className="text-muted">הבא: <b className="text-title">{live.next.customer}</b></span> : null}
      {late !== null && live.next ? (late > 5 ? <Pill tone="risk">מאחר {late} דק׳</Pill> : late < -10 ? <Pill tone="ok">מקדים {-late} דק׳</Pill> : <Pill tone="ok">בזמן</Pill>) : null}
    </span>
  );
}

function TruckPlan({
  view,
  device,
  color,
  live,
  doneIds,
  computing,
  onChange,
  onError,
  onRemove,
  onLoading,
}: {
  view: DayPlanView;
  device: { id: string; name: string; phoneKind: "personal" | "work"; carrier: boolean };
  color: string;
  live: TruckLive | undefined;
  doneIds: Set<string>;
  computing: boolean;
  onChange: () => Promise<void>;
  onError: (t: string) => void;
  onRemove: (ids: string[]) => Promise<void>;
  onLoading: () => void;
}) {
  const { t: say } = useT();
  const askReason = say("lx.reasonNeededPrompt");
  const [busy, setBusy] = useState(false);
  const plan = view.plans.find((p) => p.deviceId === device.id);
  const planned = view.planned.filter((p) => p.deviceId === device.id);
  const count = view.notes.filter((n) => n.deviceId === device.id).length + planned.length;
  // לקוחות במשאית שיש להם עוד משטחים בממתין, בלי תעודה ובלי שיבוץ להיום
  const here = new Set([...view.notes.filter((n) => n.deviceId === device.id).map((n) => n.customer), ...view.jobs.filter((j) => planned.some((p) => p.orderId === j.orderId)).map((j) => j.customer)]);
  const loose = [...here].flatMap((c) => {
    const n = view.jobs
      .filter((j) => j.customer === c)
      .flatMap((j) => partsOf(j).filter((p) => !view.planned.some((x) => x.key === partKey(j.orderId, p))).map((p) => palletsOfPart(j, p).length))
      .reduce((a, b) => a + b, 0);
    return n > 0 ? [`${c} (${n})`] : [];
  });
  const run = async (work: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    setBusy(true);
    onError("");
    const r = await work();
    if (!r.ok) onError(r.error);
    await onChange();
    setBusy(false);
  };
  if (count === 0 && !(plan && plan.stops.length)) return null;
  const check = view.checks.find((c) => c.deviceId === device.id);
  const cap = view.capacities.find((c) => c.id === device.id);
  const vp = view.vehiclePhones.find((x) => x.deviceId === device.id);
  const approved = plan?.status === "approved";
  const locked = Boolean(plan && lockedState(plan.trip.state));
  const route = plan?.stops.filter((s) => !s.blocked && !s.skipped) ?? [];
  const off = plan?.stops.filter((s) => s.blocked || s.skipped) ?? [];
  const pallets = route.reduce((n, s) => n + (s.pallets ?? 0), 0);
  const isDone = (s: PlanStop) => s.noteIds.length > 0 && s.noteIds.every((id) => doneIds.has(id));
  const delivered = route.filter(isDone).length;
  const end = plan?.endAt ? fmtTime(plan.endAt) : "";
  const overEnd = plan?.endAt && Number(fmtTime(plan.endAt).replace(":", "")) > Number(clockInput(view.settings.endMinute).replace(":", ""));
  const move = (key: string, dir: -1 | 1) => {
    const list = [...route];
    const i = list.findIndex((s) => s.key === key);
    const [one] = list.splice(i, 1);
    list.splice(i + dir, 0, one!);
    void run(() => withReason(askReason, locked, (reason) => saveStopOrder({ data: { day: view.day, deviceId: device.id, keys: [...list, ...off].map((s) => s.key), reason } })));
  };
  const status = computing || busy ? (
    <Pill tone="busy">מחשב…</Pill>
  ) : !plan?.stops.length ? (
    <Pill tone="idle">עוד לא חושב</Pill>
  ) : approved ? (
    <Pill tone="ok">אושר ע״י {plan.approvedBy}</Pill>
  ) : plan.stale ? (
    <Pill tone="risk">התעודות השתנו, צריך לחשב שוב</Pill>
  ) : plan.manual ? (
    <Pill tone="warn">סדר ידני, לא אושר</Pill>
  ) : (
    <Pill tone="warn">מחכה לאישור</Pill>
  );
  return (
    <section className="grid gap-4 overflow-hidden rounded-2xl border border-line bg-card p-4 shadow-sm sm:p-5" style={{ borderTop: `5px solid ${color}` }} aria-label={`סידור ${device.name}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-xl text-white" style={{ background: color }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7h11v9H3zM14 10h4l3 3v3h-7z" /><circle cx="7" cy="17.5" r="1.8" /><circle cx="17" cy="17.5" r="1.8" /></svg>
          </span>
          <div className="min-w-0">
            <h3 className="text-xl font-bold text-title">{device.name} · {count} תעודות</h3>
            <p className="text-xs font-semibold text-muted">{device.carrier ? say("lx.carrierNoPhone") : device.phoneKind === "work" ? say("lx.phoneWork") : say("lx.phonePersonal")}</p>
          </div>
        </div>
        <span className="flex flex-wrap items-center gap-2">
          {plan && plan.trip.state !== "none" && plan.trip.state !== "draft" && plan.trip.state !== "approved" ? (
            <Pill tone={plan.trip.state === "done" ? "ok" : "busy"}>{plan.trip.label}{plan.trip.receivedAt && plan.trip.state === "with_driver" ? ` · ${fmtTime(plan.trip.receivedAt)}` : ""}</Pill>
          ) : null}
          {status}
        </span>
      </div>
      <LiveLine live={live} />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-line px-4 py-3 text-sm">
        <span>
          משטחים <b className={`tabular-nums ${check && check.pallets > check.capacity ? "text-late-ink" : ""}`}>{check?.pallets ?? 0}</b> מתוך {check?.capacity ?? cap?.capacity ?? 0}
        </span>
        {cap && cap.trailer > 0 ? (
          <button
            type="button"
            aria-pressed={Boolean(check?.trailer)}
            disabled={busy}
            className={`min-h-10 rounded-lg border px-3 font-semibold ${check?.trailer ? "border-[#15324A] bg-[#15324A] text-white" : "border-line bg-card"}`}
            onClick={() => void run(() => setTrailer({ data: { day: view.day, deviceId: device.id, on: !check?.trailer } }))}
          >
            נגרר: {check?.trailer ? `כן (+${cap.trailer})` : "לא"}
          </button>
        ) : null}
        <label className="inline-flex items-center gap-2">
          נהג
          <input
            key={check?.driverName ?? ""}
            defaultValue={check?.driverName ?? ""}
            placeholder="שם הנהג היום"
            aria-label={`נהג היום, ${device.name}`}
            className={`${INPUT} h-10 w-36`}
            onBlur={(e) => e.target.value.trim() !== (check?.driverName ?? "") && void run(() => setDriverName({ data: { day: view.day, deviceId: device.id, name: e.target.value.trim() } }))}
          />
        </label>
        {view.phones.length ? (
          <label className="inline-flex items-center gap-2">
            טלפון היום
            <select
              aria-label={`טלפון היום, ${device.name}`}
              className={`${INPUT} h-10`}
              value={vp?.phoneId || vp?.usual || ""}
              onChange={(e) => void run(() => setVehiclePhone({ data: { day: view.day, deviceId: device.id, phoneId: e.target.value === vp?.usual ? "" : e.target.value } }))}
            >
              <option value="">— בלי —</option>
              {view.phones.map((p) => (
                <option key={p.id} value={p.id}>{p.name}{p.id === vp?.usual ? " (קבוע)" : ""}</option>
              ))}
            </select>
          </label>
        ) : null}
        {check && check.loaded.total ? <span className={check.loaded.done === check.loaded.total ? "font-semibold text-ok-ink" : ""}>הועמסו {check.loaded.done} מתוך {check.loaded.total}</span> : null}
      </div>
      {plan?.stops.length && check ? (
        check.problems.length ? (
          <ul className="grid gap-1 rounded-xl border border-late-ink/40 bg-[#FDEEEE] px-4 py-3 text-sm font-semibold text-late-ink" aria-label={`בעיות בסידור, ${device.name}`}>
            {check.problems.map((p) => (
              <li key={p}>• {p}</li>
            ))}
          </ul>
        ) : (
          <p className="rounded-xl bg-ok px-4 py-2 text-sm font-semibold text-ok-ink">✓ הסידור אפשרי: הכול נכנס בזמן ובמשאית</p>
        )
      ) : null}
      {route.length ? (
        <div className="grid gap-1.5">
          <div className="flex items-baseline justify-between text-sm">
            <span className="font-semibold">נמסרו {delivered} מתוך {route.length}</span>
            <span className="text-muted">{pal(pallets)}</span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-soft" role="progressbar" aria-valuemin={0} aria-valuemax={route.length} aria-valuenow={delivered} aria-label={`התקדמות ${device.name}`}>
            <div className="h-full rounded-full transition-all" style={{ width: `${(delivered / route.length) * 100}%`, background: color }} />
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl bg-soft px-4 py-3">
        <Departure view={view} device={device} plan={plan} onChange={onChange} onError={onError} />
        {end ? <span className="text-sm">סיום משוער <b className={`tabular-nums ${overEnd ? "text-late-ink" : ""}`}>{end}</b>{overEnd ? " · אחרי סוף היום" : ""}</span> : null}
        {route.length ? <span className="text-sm">{route.length} תחנות</span> : null}
      </div>
      {planned.length > 0 ? <p className="text-sm text-muted">משובצות מראש, עוד בלי תעודה: {planned.map((p) => p.label).join(" · ")}</p> : null}
      {planned.length > 0 ? <p className="rounded-lg bg-[#FBF5E6] px-3 py-2 text-sm font-semibold text-[#7D5C12]">להנפיק תעודה ל־{planned.length === 1 ? "פקע אחת" : `${planned.length} פקעות`} לפני היציאה, אחרת הנהג לא יוכל להחתים.</p> : null}
      {loose.length > 0 ? <p className="rounded-lg border border-[#D9AD4B] bg-[#FBF5E6] px-3 py-2 text-sm font-semibold text-[#7D5C12]">⚠ בממתין למשלוח יש עוד משטחים של לקוחות שבמשאית הזו: {loose.join(" · ")}</p> : null}
      {plan?.manual ? <p className="text-sm text-muted">אחרי שינוי ביד שעות ההגעה הן הערכה לפי מרחק, בלי עומסי תנועה.</p> : null}
      {plan?.trafficWarning ? <p className="text-sm font-semibold text-late-ink">לפי עומסי התנועה ייתכן איחור בחלק מהתחנות.</p> : null}
      {plan && plan.stops.length ? (
        <ol className="grid">
          {[...route, ...off].map((s, i) => (
            <StopRow
              key={s.key}
              stop={s}
              n={i + 1}
              color={color}
              done={isDone(s)}
              day={view.day}
              deviceId={device.id}
              locked={approved || busy || computing}
              canUp={i > 0}
              canDown={i < route.length - 1}
              onMove={(dir) => move(s.key, dir)}
              onRemove={() => void onRemove(s.noteIds.filter((id) => !/^(order|ext|task):/.test(id)))}
              note={check?.stopNotes[s.key] ?? ""}
              onNote={(text) => void run(() => setStopNote({ data: { day: view.day, deviceId: device.id, key: s.key, text } }))}
              onDone={() => void onChange()}
              onError={onError}
            />
          ))}
        </ol>
      ) : count > 0 ? (
        <p className="rounded-xl border border-dashed border-line p-4 text-center text-sm text-muted">{view.ready ? "הסידור מחושב לבד אחרי השיבוץ…" : "משובץ. החישוב יופיע כשגוגל יחובר."}</p>
      ) : null}
      <StopConfirmBox
        day={view.day}
        confirms={view.confirms}
        onChange={onChange}
        items={[
          ...view.notes.filter((n) => n.deviceId === device.id).map((n) => ({ kind: "delivery" as const, id: n.id, label: `תעודה ${n.docNo}`, customer: n.customer, eta: plan?.stops.find((st) => st.noteIds.includes(n.id))?.eta ?? "" })),
          ...planned.filter((p) => p.part === 1).map((p) => ({ kind: "order" as const, id: p.orderId, label: p.label.split(" · ")[0]!, customer: p.label.split(" · ").slice(1).join(" · "), eta: plan?.stops.find((st) => st.noteIds.includes(`order:${p.orderId}`))?.eta ?? "" })),
        ]}
      />
      <div className="flex flex-wrap gap-2 border-t border-line pt-4">
        {plan && plan.stops.length && !approved ? (
          <button
            type="button"
            className={GOLD}
            disabled={busy || computing || plan.stale}
            onClick={() =>
              void run(async () => {
                // LOGIX שלב 4: קיבולת, תעודה גם ביום אחר, רכב לא פעיל — אזהרה לאישור, או חסימה כשהמתג דולק
                const c = await approvalChecksView({ data: { day: view.day, deviceId: device.id } });
                // מתג כבוי: מאשרים מיד כמו קודם, והאזהרות נרשמות ביומן בשרת בלבד
                if (c.ok && c.data.blocking && c.data.problems.length) return { ok: false as const, error: say("lx.cannotApprove", { problems: c.data.problems.join(" · ") }) };
                return approveDayPlan({ data: { day: view.day, deviceId: device.id } });
              })
            }
          >
            אישור
          </button>
        ) : null}
        <button type="button" className={plan?.stops.length ? BUTTON : GOLD} disabled={busy || computing || approved || (count === 0 && !plan?.stops.length) || !view.ready} onClick={() => void run(() => withReason(askReason, locked, (reason) => computeDayPlan({ data: { day: view.day, deviceId: device.id, reason } })))}>
          {busy || computing ? "מחשב…" : plan?.stops.length && count === 0 ? "ניקוי הסידור" : plan?.stops.length ? "חישוב מחדש" : "חישוב סידור"}
        </button>
        {approved ? <button type="button" className={BUTTON} disabled={busy} onClick={() => void run(() => withReason(askReason, locked, (reason) => approveDayPlan({ data: { day: view.day, deviceId: device.id, approve: false, reason } })))}>{say("lx.unapprove")}</button> : null}
        {plan?.stops.length ? <button type="button" className={BUTTON} onClick={onLoading}>רשימת העמסה</button> : null}
        {plan?.stops.length ? <button type="button" className={BUTTON} onClick={() => printPlan(device.name, view.day, plan)}>הדפסה</button> : null}
      </div>
    </section>
  );
}

export function DayPlanPanel({ day: dayProp, onDay }: { day?: string; onDay?: (day: string) => void } = {}) {
  const { t: say } = useT();
  const [own, setOwn] = useState(() => {
    const fromLink = typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("day") ?? "";
    return /^\d{4}-\d{2}-\d{2}$/.test(fromLink) ? fromLink : israelYmd();
  });
  const day = dayProp ?? own;
  const setDay = (d: string) => (onDay ? onDay(d) : setOwn(d));
  const [view, setView] = useState<DayPlanView | null>(null);
  const [live, setLive] = useState<DispatchLive | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [computing, setComputing] = useState<Set<string>>(new Set());
  const [loadingFor, setLoadingFor] = useState("");
  const [tab, setTab] = useState<"notes" | "map" | "trucks">("trucks");
  // משאית אחת בכל פעם בצד הסידור (בעלים 18.11): בוחרים איזו משאית מסדרים עכשיו
  const [truckId, setTruckId] = useState("");
  const [hashBusy, setHashBusy] = useState(false);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const located = useRef("");

  const load = useCallback(async () => {
    // תשובה חסרה / גרסה ישנה (Sentry ARROW-E): לא שוברת את המסך; הודעה רק כשהשרת אמר משהו
    const r = await safeCall(() => dayPlanView({ data: { day } }), { label: "dayPlanView" });
    if (r.ok) setView(r.data);
    else if (r.error) setError(r.error);
  }, [day]);
  const loadLive = useCallback(async () => {
    const r = await safeCall(() => dispatchLive({ data: { day } }), { label: "dispatchLive" });
    if (r.ok) setLive(r.data);
  }, [day]);
  const refresh = useCallback(async () => {
    await Promise.all([load(), loadLive()]);
  }, [load, loadLive]);

  useEffect(() => {
    setSelected(new Set());
    void refresh();
  }, [refresh]);

  // מצב חי: כל 45 שניות כשהמסך גלוי
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void loadLive();
    }, LIVE_EVERY_MS);
    return () => clearInterval(t);
  }, [loadLive]);

  const hashCheck = useCallback(
    async (force: boolean) => {
      setHashBusy(true);
      const r = await checkNotesInHash({ data: { force } });
      setHashBusy(false);
      if (!r.ok) return force ? setError(r.error) : undefined;
      // POD-UNDO: תעודה שמנהל החזיר ל"הונפקה" לא מסומנת שוב; בלחיצה אומרים איזו דולגה ולמה
      // וגם תעודה שמשובצת למשאית של היום או של יום שעוד לא הגיע (14.12, Custr): מחויבת, ולא מסומנת עד אחרי יום המשאית
      const skipped =
        (force && r.data.skipped.length ? ` ${say("plan.hashSkipped", { list: r.data.skipped.join(", ") })}` : "") +
        (force && r.data.onTruck.length ? ` ${say("plan.hashOnTruck", { list: r.data.onTruck.join(", ") })}` : "");
      if (r.data.marked.length) {
        setInfo(`לפי חשבשבת כבר סופקו ${r.data.marked.length} תעודות, והן יצאו מהרשימה: ${r.data.marked.join(", ")}.${skipped}`);
        await refresh();
      } else if (force) setInfo(r.data.error || `נבדק מול חשבשבת: ${r.data.checked} תעודות, אף אחת עוד לא חויבה.${skipped}`);
    },
    [refresh, say],
  );
  // פעם אחת בכניסה (השרת לא שואל יותר מפעם בשעה)
  useEffect(() => {
    void hashCheck(false);
  }, [hashCheck]);

  // מקום במפה לתעודות שעוד אין להן, פעם אחת ליום שנפתח
  useEffect(() => {
    if (!view || located.current === view.day || !view.ready) return;
    located.current = view.day;
    const missing = view.notes.filter((n) => n.lat === null && n.address.trim()).map((n) => n.id).slice(0, 25);
    if (!missing.length) return;
    void locateNotes({ data: { ids: missing } }).then((r) => {
      if (r.ok && r.data.found) void load();
    });
  }, [view, load]);

  const trucks: MapTruck[] = useMemo(() => (view?.devices ?? []).map((d, i) => ({ id: d.id, name: d.name, color: TRUCK_COLORS[i % TRUCK_COLORS.length]! })), [view?.devices]);
  const colorOf = (id: string) => trucks.find((t) => t.id === id)?.color ?? "#8A94A6";
  const doneIds = useMemo(() => new Set(view?.shippedIds ?? []), [view]);

  /** אחרי שיבוץ: חישוב לבד אחרי רגע, כדי ששיבוץ של כמה ברצף יחושב פעם אחת */
  const computeSoon = (deviceId: string) => {
    if (!view?.ready || !deviceId) return;
    const t = timers.current.get(deviceId);
    if (t) clearTimeout(t);
    setComputing((c) => new Set(c).add(deviceId));
    timers.current.set(
      deviceId,
      setTimeout(async () => {
        timers.current.delete(deviceId);
        const r = await computeDayPlan({ data: { day, deviceId } });
        if (!r.ok) setError(r.error);
        await load();
        setComputing((c) => {
          const n = new Set(c);
          n.delete(deviceId);
          return n;
        });
      }, COMPUTE_AFTER_MS),
    );
  };

  const [picking, setPicking] = useState<{ ids: string[]; deviceId: string; key: string; customer: string } | null>(null);
  const assign = async (ids: string[], deviceId: string) => {
    setBusy(true);
    setError("");
    setInfo("");
    // לקוח עם "נדרשת בחירת כתובת" (הבעלים 30.11): קודם בוחרים כתובת מהרשימה, ורק אז משבצים
    if (deviceId) {
      const need = await addressPickNeeds({ data: { ids } });
      if (need.ok && need.data.length) {
        setBusy(false);
        setPicking({ ids, deviceId, key: need.data[0]!.key, customer: need.data[0]!.customer });
        return;
      }
    }
    // סידור שהנהג קיבל — של המשאית שמקבלת או של זו שהתעודה יוצאת ממנה
    const from = ids.map((id) => view?.notes.find((n) => n.id === id)?.deviceId ?? view?.planned.find((p) => p.key === id)?.deviceId ?? "");
    const locked = [deviceId, ...from].some((d) => d && view?.plans.some((p) => p.deviceId === d && lockedState(p.trip.state)));
    const r = await withReason(say("lx.reasonNeededPrompt"), locked, (reason) => assignTrucks({ data: { day, ids, deviceId, reason } }));
    setBusy(false);
    // מה ששובץ — המשאית שלו עולה בצד הסידור
    if (r.ok && deviceId) setTruckId(deviceId);
    if (!r.ok) setError(r.error);
    else setSelected(new Set());
    await load();
    if (r.ok && deviceId) computeSoon(deviceId);
  };
  const delivered = async (ids: string[], reason: string) => {
    setBusy(true);
    setError("");
    const r = await markDelivered({ data: { ids, reason } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setSelected(new Set());
    setInfo(`סומנו כנמסרו: ${r.data.marked.join(", ")}. אפשר לבטל מהתעודה.`);
    await refresh();
  };
  // LOGIX 0 באג 1: "הסחורה כאן, לשבץ מחדש" — פעולת אדם מתועדת
  const replan = async (ids: string[]) => {
    setBusy(true);
    setError("");
    const r = await replanHere({ data: { ids } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setInfo(say("lx.replanned", { list: r.data.replanned.join(", ") }));
    await load();
  };
  const toggleOne = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const today = israelYmd();
  const unassigned = view?.notes.filter((n) => !n.deviceId && !(UNCONFIRMED_NOTES.group && n.unconfirmed)) ?? [];
  const working = view ? view.devices.filter((d) => view.notes.some((n) => n.deviceId === d.id) || view.planned.some((p) => p.deviceId === d.id) || view.plans.some((p) => p.deviceId === d.id && p.stops.length)) : [];
  const moving = live?.live.filter((l) => l.moving).length ?? 0;
  const doneAll = live?.live.reduce((a, l) => a + l.done, 0) ?? 0;
  const totalAll = live?.live.reduce((a, l) => a + l.total, 0) ?? 0;
  const pendingReq = live?.requests.filter((r) => r.status === "pending").length ?? 0;
  const depot: [number, number] | null = view && view.settings.depotLat !== null && view.settings.depotLng !== null ? [view.settings.depotLng, view.settings.depotLat] : null;
  const loadingDevice = view?.devices.find((d) => d.id === loadingFor);
  const loadingPlan = view?.plans.find((p) => p.deviceId === loadingFor);
  const mobileTab = (id: typeof tab, label: string, n?: number) => (
    <button type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`min-h-11 flex-1 rounded-lg px-3 text-sm font-bold ${tab === id ? "bg-card text-title shadow-sm" : "text-muted"}`}>
      {label}
      {n ? <span className="ms-1 rounded-full bg-[#FDEEEE] px-1.5 text-xs text-late-ink">{n}</span> : null}
    </button>
  );
  const show = (id: typeof tab) => (tab === id ? "" : "hidden lg:flex");
  const current = view?.devices.find((d) => d.id === truckId) ?? view?.devices[0];
  const countOf = (id: string) => (view ? view.notes.filter((n) => n.deviceId === id).length + view.planned.filter((p) => p.deviceId === id).length : 0);
  const palletsOf = (id: string) => (view ? view.notes.filter((n) => n.deviceId === id).reduce((a, n) => a + n.pallets, 0) : 0);

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center rounded-xl border border-line bg-card p-1">
          <button type="button" className="grid size-10 place-items-center rounded-lg text-lg hover:bg-soft" aria-label="יום קודם" onClick={() => setDay(addDaysYmd(day, -1))}>›</button>
          <label className="px-2 text-sm font-bold">
            <span className="sr-only">יום</span>
            {dayName(day)} {fmtDate(day)}
            <input type="date" className="sr-only" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="יום" />
          </label>
          <button type="button" className="grid size-10 place-items-center rounded-lg text-lg hover:bg-soft" aria-label="יום הבא" onClick={() => setDay(addDaysYmd(day, 1))}>‹</button>
        </div>
        <button type="button" className={day === today ? PICKED : BUTTON} onClick={() => setDay(today)}>היום</button>
        <button type="button" className={day === addDaysYmd(today, 1) ? PICKED : BUTTON} onClick={() => setDay(addDaysYmd(today, 1))}>מחר</button>
        <button type="button" className={BUTTON} disabled={hashBusy} onClick={() => void hashCheck(true)} title={view?.hashCheck ? `נבדק ${ago(view.hashCheck.at)}` : ""}>
          {hashBusy ? "בודק מול חשבשבת…" : "בדיקה מול חשבשבת"}
        </button>
        {view ? <span className="ms-auto text-xs text-muted">{view.hashCheck ? `חשבשבת: נבדק ${ago(view.hashCheck.at)} · ` : ""}החודש {view.used.toLocaleString("he-IL")} מתוך {view.limit.toLocaleString("he-IL")} תחנות בגוגל</span> : null}
      </div>
      {error ? (
        <p className="flex items-start justify-between gap-3 rounded-xl border border-late-ink/40 bg-[#FDEEEE] p-3 font-semibold text-late-ink" role="alert">
          {error}
          <button type="button" aria-label="סגירה" className="text-lg leading-none" onClick={() => setError("")}>×</button>
        </p>
      ) : null}
      {info ? (
        <p className="flex items-start justify-between gap-3 rounded-xl border border-ok-ink/30 bg-ok p-3 font-semibold text-ok-ink" role="status">
          {info}
          <button type="button" aria-label="סגירה" className="text-lg leading-none" onClick={() => setInfo("")}>×</button>
        </p>
      ) : null}
      {view === null ? <p className="text-sm text-muted">טוען…</p> : null}
      {view && !view.ready ? <p className="rounded-xl bg-soft p-3 text-sm">החישוב עוד לא מחובר לגוגל. אפשר כבר לשייך תעודות למשאיות.</p> : null}
      {view && view.devices.length === 0 ? <p className="rounded-xl bg-soft p-3 text-sm">{say("disp.noTrucks")} <Link to="/dispatch" search={{ view: "settings" } as never} className="font-semibold underline">{say("disp.settings")}</Link>.</p> : null}
      {live ? <RequestsPanel requests={live.requests} colorOf={colorOf} onChange={refresh} /> : null}
      {view ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="תעודות שלא נחתמו · פקעות בלי תעודה" value={`${view.notes.length} · ${view.jobs.length}`} />
          <Stat label="לא משובצות" value={unassigned.length.toLocaleString("he-IL")} tone={unassigned.length ? "risk" : undefined} />
          <Stat label="משאיות בנסיעה" value={`${moving} מתוך ${view.devices.length}`} />
          <Stat label="נמסרו היום" value={totalAll ? `${doneAll} מתוך ${totalAll}` : "—"} tone={totalAll && doneAll === totalAll ? "ok" : undefined} />
        </div>
      ) : null}
      {view ? (
        <>
          <div role="tablist" aria-label="תצוגה בטלפון" className="flex rounded-xl bg-soft p-1 lg:hidden">
            {mobileTab("trucks", "משאיות", pendingReq)}
            {mobileTab("notes", `תעודות (${unassigned.length})`)}
            {mobileTab("map", "מפה")}
          </div>
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(400px,1fr)]">
            <div className={`${show("notes")} min-w-0 flex-col xl:sticky xl:top-3 xl:max-h-[calc(100vh-1.5rem)]`}>
              {picking ? (
                <div className="mb-2 grid gap-2 rounded-xl border-2 border-line p-2" role="dialog" aria-label={say("dp.pickNeeded", { customer: picking.customer })}>
                  <p className="text-sm font-bold">{say("dp.pickNeeded", { customer: picking.customer })}</p>
                  <PlacePicker day={day} itemKey={picking.key} customer={picking.customer} onError={setError} onDone={async () => { const p = picking; setPicking(null); await load(); await assign(p.ids, p.deviceId); }} />
                  <button type="button" className="min-h-9 justify-self-start rounded-lg border border-line bg-card px-3 text-xs font-semibold" onClick={() => setPicking(null)}>{say("dp.pickBack")}</button>
                </div>
              ) : null}
              <NotesPanel day={day} notes={view.notes} jobs={view.jobs} planned={view.planned} trucks={trucks} selected={selected} setSelected={setSelected} onAssign={assign} onDelivered={delivered} onReplan={replan} onChanged={load} onError={setError} busy={busy} />
            </div>
            <div className="grid min-w-0 gap-4">
              <div className={`${show("trucks")} flex-col gap-4`}>
                {view.devices.length > 1 ? (
                  <div role="tablist" aria-label="איזו משאית מסדרים" className="flex flex-wrap gap-2">
                    {view.devices.map((d) => {
                      const on = current?.id === d.id;
                      const n = countOf(d.id);
                      return (
                        <button
                          key={d.id}
                          type="button"
                          role="tab"
                          aria-selected={on}
                          onClick={() => setTruckId(d.id)}
                          className={`flex min-h-11 items-center gap-2 rounded-xl border-2 px-3 text-sm font-bold ${on ? "bg-card text-title shadow-sm" : "border-line bg-soft text-muted hover:bg-card"}`}
                          style={on ? { borderColor: colorOf(d.id) } : undefined}
                        >
                          <i className="inline-block size-3 rounded-full" style={{ background: colorOf(d.id) }} />
                          {d.name}
                          <span className="text-xs font-semibold text-muted">{n ? `${n} · ${palletsOf(d.id)} מש׳` : "ריקה"}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                {current ? (
                  <TruckPlan
                    key={current.id}
                    view={view}
                    device={current}
                    color={colorOf(current.id)}
                    live={live?.live.find((l) => l.deviceId === current.id)}
                    doneIds={doneIds}
                    computing={computing.has(current.id)}
                    onChange={refresh}
                    onError={setError}
                    onRemove={(ids) => assign(ids, "")}
                    onLoading={() => setLoadingFor(current.id)}
                  />
                ) : null}
              </div>
              <div className={`${show("map")} h-[60vh] flex-col xl:h-[420px]`}>
                <BoardMap notes={view.notes} plans={view.plans} trucks={trucks} live={live?.live ?? []} selected={selected} depot={depot} onToggle={toggleOne} doneIds={doneIds} />
              </div>
              {selected.size > 0 ? <p className={`${show("map")} text-sm font-semibold text-muted`}>נבחרו {selected.size} תעודות. השיבוץ בפס שבתחתית הרשימה.</p> : null}
              <div className={`${show("trucks")} flex-col gap-4`}>
                {working.length === 0 && view.devices.length > 0 ? <p className="rounded-2xl border border-dashed border-line p-6 text-center text-sm text-muted">בוחרים תעודות ברשימה או במפה ומשבצים למשאית. הסידור מחושב לבד.</p> : null}
                <p className="text-sm text-muted" data-testid="learned">
                  {view.learned.samples >= 5
                    ? `הערכת זמנים לפי ${view.learned.samples} ביקורים: פריקה ${view.learned.base} דק׳ ועוד ${view.learned.perPallet} לכל משטח, ותיקון לכל לקוח.`
                    : `הערכת זמנים: עוד אין מספיק ביקורים (${view.learned.samples} מתוך 5), ולכן הפריקה לפי ההגדרות.`}
                  {view.learned.factor !== 1 ? ` המשאית נוסעת פי ${view.learned.factor} מהזמן של גוגל, לפי ${view.learned.legs} קטעים.` : ""}
                </p>
              </div>
            </div>
          </div>
        </>
      ) : null}
      {loadingDevice && loadingPlan ? <LoadingList truck={loadingDevice.name} deviceId={loadingDevice.id} color={colorOf(loadingDevice.id)} day={day} plan={loadingPlan} notes={view?.notes ?? []} jobs={view?.jobs ?? []} loadedNos={view?.loadedPallets ?? []} onClose={() => { setLoadingFor(""); void load(); }} /> : null}
    </div>
  );
}
