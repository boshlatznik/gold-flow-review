/**
 * מה שמחכה למשלוח, ללוח הסידור (בעלים 17.11): תעודות שהונפקו, וגם פקעות בממתין למשלוח שעוד אין להן תעודה.
 * כרטיס לכל לקוח ומקום אספקה (בעלים 23.11: "התצוגה על הפנים"): הכתובת המלאה למעלה, נשברת לשורות ולא נחתכת,
 * ובתוכו שורה לכל עבודה — העבודה, הפקע, כמה משטחים, אספקה מבוקשת ומספר התעודה. בלי גלילה הצידה בשום רוחב.
 * התראה כשללקוח יש עוד משטחים בממתין שלא שובצו. בוחרים כמה (גם כרטיס שלם) ומשבצים בפס שלמטה.
 * לפקע בלי תעודה: מקום אספקה אחר, ופיצול לפי משטחים (כל חלק למשאית ולמקום משלו) או איחוד.
 * מסך בלבד: הנתונים, הפעולות והמודולים כמו קודם.
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { customerPlaces, mergeJob, setDeliveryPlace, setGatePin, splitJob, type CustomerPlace, type DayNote } from "@/lib/mes/api";
import { palletsOfPart, partKey, partsOf, type WaitingJob } from "@/lib/mes/rules/job-parts";
import { fmtDate } from "@/lib/mes/rules/dates";
import { UNASSIGNED, type MapTruck } from "@/components/dispatch/board-map";
import { UNCONFIRMED_NOTES } from "@/lib/mes/rules/unconfirmed-notes";
import { useT, type MessageKey } from "@/lib/i18n";
import { PlaceSearchBox, WazeLink } from "@/components/mes-ui";
import { splitAddress, type FoundPlace } from "@/lib/mes/rules/place-search";

/** הסיבה נשמרת ביומן התעודה בעברית כמו קודם; במסך היא דרך הספר */
const REASONS: { value: string; key: MessageKey }[] = [
  { value: "יצא במערכת הישנה", key: "dp.reasonOld" },
  { value: "נמסר בלי חתימה", key: "dp.reasonNoSign" },
  { value: "הלקוח אסף בעצמו", key: "dp.reasonPickup" },
  { value: "אחר", key: "dp.reasonOther" },
];
const ageDays = (iso: string) => Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
const SMALL = "min-h-9 rounded-lg border border-line bg-card px-3 text-xs font-semibold hover:bg-soft disabled:opacity-50";
const BADGE = "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold";
const RED = `${BADGE} bg-[#FDEEEE] text-late-ink`;
const AMBER = `${BADGE} bg-[#FBF5E6] text-[#7D5C12]`;

type Filter = "open" | "all" | string;
type Say = ReturnType<typeof useT>["t"];

/** שורה ברשימה: תעודה, או חלק של פקע בלי תעודה */
type Item =
  | { kind: "note"; key: string; customer: string; deviceId: string; note: DayNote; pallets: number; address: string; text: string }
  | { kind: "job"; key: string; customer: string; deviceId: string; job: WaitingJob; part: number; pallets: number; otherDay: string; place: string; address: string; text: string };

const palText = (say: Say, n: number) => (n === 1 ? say("dp.pal1") : say("dp.palN", { n }));
const hoursText = (say: Say, h: string) => h.replace(/(\d{1,2}:\d{2})\s*[–-]\s*(\d{1,2}:\d{2})/g, (_all, a: string, b: string) => say("dp.hoursRange", { a, b }));

export function PlacePicker({ day, itemKey, customer, onDone, onError }: { day: string; itemKey: string; customer: string; onDone: () => Promise<void>; onError: (t: string) => void }) {
  const { t: say } = useT();
  const [places, setPlaces] = useState<CustomerPlace[] | null>(null);
  const [fresh, setFresh] = useState(false);
  const [street, setStreet] = useState("");
  const [city, setCity] = useState("");
  const [contact, setContact] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  // מקום שנבחר בחיפוש מקום (הבעלים 3.12): שם ומיקום, ובחירה אם לשמור ברשימת המקומות (כן כברירת מחדל)
  const [found, setFound] = useState<{ name: string; lat: number; lng: number } | null>(null);
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [gateOpen, setGateOpen] = useState("");
  useEffect(() => {
    let live = true;
    void customerPlaces({ data: { customer } }).then((r) => live && setPlaces(r.ok ? r.data : []));
    return () => {
      live = false;
    };
  }, [customer]);
  if (places === null) return <p className="text-xs text-muted">{say("dp.placesLoading")}</p>;
  const pickFound = (p: FoundPlace) => {
    const a = splitAddress(p.address);
    setStreet(a.street || p.name);
    setCity(a.city);
    setFound({ name: p.name, lat: p.lat, lng: p.lng });
    setFresh(true);
  };
  const save = async (locationId: string, address: string, fields?: { street: string; city: string; contact: string; phone: string; note: string }) => {
    setBusy(true);
    const place = fields ? { keep, ...(found ? { label: found.name, lat: found.lat, lng: found.lng } : {}) } : {};
    const r = await setDeliveryPlace({ data: { day, key: itemKey, locationId, address, ...fields, ...place } });
    setBusy(false);
    if (!r.ok) return onError(r.error);
    await onDone();
  };
  /** the unloading gate of a place on the customer's card (0335): picked from the place search, or cleared */
  const gate = async (locationId: string, f: FoundPlace | null) => {
    setBusy(true);
    const r = await setGatePin({ data: { locationId, lat: f?.lat ?? null, lng: f?.lng ?? null, label: f?.name ?? "" } });
    setBusy(false);
    if (!r.ok) return onError(r.error);
    setPlaces((list) => (list ?? []).map((x) => (x.id === locationId ? { ...x, gate: r.data.gate } : x)));
  };
  const field = "h-10 min-w-0 rounded-lg border border-line bg-card px-2 text-sm";
  return (
    <div className="grid gap-2 rounded-xl bg-soft p-2.5" role="group" aria-label={say("dp.placeGroup", { customer })}>
      {places.map((p) => (
        <Fragment key={p.id}>
          <div className="flex items-stretch gap-1">
            <button type="button" disabled={busy} className="min-h-10 min-w-0 flex-1 rounded-lg border border-line bg-card px-3 text-start text-sm break-words disabled:opacity-50" onClick={() => void save(p.id, "")}>
              <b>{p.label || p.address}</b>
              {p.label ? <span className="text-muted"> · {p.address}</span> : null}
              {p.gate ? <span className="block text-xs font-semibold text-ok-ink">{say("gate.has", { label: p.gate.label || say("gate.pin") })}</span> : null}
            </button>
            <button type="button" aria-expanded={gateOpen === p.id} data-gate-open={p.id} className="rounded-lg border border-line bg-card px-2 text-xs font-bold" onClick={() => setGateOpen((g) => (g === p.id ? "" : p.id))}>{say("gate.pin")}</button>
          </div>
          {gateOpen === p.id ? (
            <div className="grid gap-1.5 rounded-lg border border-dashed border-line bg-card p-2" role="group" aria-label={say("gate.title")}>
              <span className="text-xs font-bold text-title">{say("gate.title")}</span>
              {p.gate ? (
                <span className="flex flex-wrap items-center gap-2 text-xs">
                  {p.gate.label || say("gate.pin")}
                  <WazeLink name={p.gate.label} address="" lat={p.gate.lat} lng={p.gate.lng} />
                  <button type="button" disabled={busy} className="font-semibold text-muted underline" onClick={() => void gate(p.id, null)}>{say("gate.clear")}</button>
                </span>
              ) : <span className="text-xs text-muted">{say("gate.hint")}</span>}
              <PlaceSearchBox onPick={(f) => void gate(p.id, f)} />
            </div>
          ) : null}
        </Fragment>
      ))}
      <PlaceSearchBox onPick={pickFound} />
      {found ? <p className="text-xs font-semibold text-ok-ink" role="status">{say("ps.picked", { name: found.name })}</p> : null}
      {!fresh ? (
        <button type="button" disabled={busy} className={SMALL} onClick={() => setFresh(true)}>{say("dp.newPlace")}</button>
      ) : (
        <div className="grid gap-2">
          <input value={street} onChange={(e) => { setStreet(e.target.value); setFound(null); }} placeholder={say("dp.street")} aria-label={say("dp.street")} className={field} />
          <input value={city} onChange={(e) => { setCity(e.target.value); setFound(null); }} placeholder={say("dp.cityRequired")} aria-label={say("dp.city")} aria-required="true" className={field} />
          <div className="grid grid-cols-2 gap-2">
            <input value={contact} onChange={(e) => setContact(e.target.value)} placeholder={say("dp.contactName")} aria-label={say("dp.contactName")} className={field} />
            <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" dir="ltr" placeholder={say("dp.contactPhone")} aria-label={say("dp.contactPhone")} className={field} />
          </div>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={say("dp.placeNote")} aria-label={say("dp.placeNote")} className={field} />
          <button type="button" disabled={busy || !street.trim() || (keep && !city.trim())} className={SMALL} onClick={() => void save("", "", { street, city, contact, phone, note })}>{say("dp.save")}</button>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" className="size-5" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            {say("ps.saveToList")}
          </label>
          {keep ? <p className="text-xs text-muted">{say("dp.newPlaceSaved")}</p> : null}
        </div>
      )}
      {!itemKey.startsWith("order:") ? <p className="text-xs text-muted">{say("dp.printedAddress")}</p> : null}
      {itemKey.startsWith("order:") ? <button type="button" disabled={busy} className="text-xs font-semibold text-muted underline" onClick={() => void save("", "")}>{say("dp.backToOrderAddress")}</button> : null}
    </div>
  );
}

function Splitter({ day, job, part, onDone, onError }: { day: string; job: WaitingJob; part: number; onDone: () => Promise<void>; onError: (t: string) => void }) {
  const { t: say } = useT();
  const mine = palletsOfPart(job, part);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid gap-2 rounded-xl bg-soft p-2.5" role="group" aria-label={say("dp.splitGroup", { job: job.jobNo })}>
      <p className="text-xs font-semibold">{say("dp.splitPick")}</p>
      <div className="flex flex-wrap gap-1.5">
        {mine.map((p) => (
          <button
            key={p.woId}
            type="button"
            aria-pressed={pick.has(p.woId)}
            onClick={() => setPick((c) => {
              const n = new Set(c);
              if (n.has(p.woId)) n.delete(p.woId);
              else n.add(p.woId);
              return n;
            })}
            className={`min-h-10 rounded-lg border-2 px-3 text-sm font-bold tabular-nums ${pick.has(p.woId) ? "border-[#15324A] bg-[#15324A] text-white" : "border-line bg-card"}`}
          >
            <bdi dir="ltr">{p.woNo}</bdi>
          </button>
        ))}
      </div>
      <button
        type="button"
        disabled={busy || pick.size === 0 || pick.size >= mine.length}
        className="min-h-10 rounded-lg bg-[#15324A] px-3 text-sm font-bold text-white disabled:opacity-50"
        onClick={async () => {
          setBusy(true);
          const r = await splitJob({ data: { day, orderId: job.orderId, woIds: [...pick] } });
          setBusy(false);
          if (!r.ok) return onError(r.error);
          await onDone();
        }}
      >
        {pick.size ? say("dp.splitDoN", { pallets: palText(say, pick.size) }) : say("dp.splitDo")}
      </button>
    </div>
  );
}

/** "סמן נמסר" בשורה (LOGIX 0 באג 5): למה אין חתימה. רק במסך, לאדם; לבוט אין את הפעולה */
function DeliveredPicker({ docNo, busy, onPick, onBack, many }: { docNo: string; busy: boolean; onPick: (reason: string) => Promise<void>; onBack: () => void; many?: boolean }) {
  const { t: say } = useT();
  return (
    <div className="grid gap-2 rounded-xl bg-soft p-2.5" role="group" aria-label={many ? say("dp.whyNoSignMany") : say("dp.whyNoSignGroup", { doc: docNo })}>
      <p className="text-sm font-semibold">{many ? say("dp.whyNoSignManyQ") : say("dp.whyNoSignQ")}</p>
      <div className="grid grid-cols-2 gap-2">
        {REASONS.map((r) => (
          <button key={r.value} type="button" disabled={busy} className="min-h-11 rounded-lg border border-line bg-card px-2 text-sm font-semibold hover:bg-soft disabled:opacity-50" onClick={() => void onPick(r.value)}>
            {say(r.key)}
          </button>
        ))}
      </div>
      <button type="button" className="text-sm font-semibold text-muted underline" onClick={onBack}>{say("dp.back")}</button>
    </div>
  );
}

export function NotesPanel({
  day,
  notes,
  jobs,
  planned,
  trucks,
  selected,
  setSelected,
  onAssign,
  onDelivered,
  onReplan,
  onChanged,
  onError,
  busy,
}: {
  day: string;
  notes: DayNote[];
  jobs: WaitingJob[];
  planned: { key: string; deviceId: string }[];
  trucks: MapTruck[];
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
  onAssign: (ids: string[], deviceId: string) => Promise<void>;
  onDelivered: (ids: string[], reason: string) => Promise<void>;
  onReplan: (ids: string[]) => Promise<void>;
  onChanged: () => Promise<void>;
  onError: (t: string) => void;
  busy: boolean;
}) {
  const { t: say } = useT();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("open");
  const [asking, setAsking] = useState(false);
  const [open, setOpen] = useState<{ key: string; what: "place" | "split" | "delivered" } | null>(null);
  const pal = (n: number) => palText(say, n);

  // LOGIX 0 באג 1: יצאה ביום שעבר ולא נחתמה — לא חוזרת ל"לשיבוץ" כאילו היא חדשה, אלא בקבוצה משלה עד "הסחורה כאן"
  const unknown = useMemo(() => (UNCONFIRMED_NOTES.group ? notes.filter((n) => n.unconfirmed) : []), [notes]);
  const items: Item[] = useMemo(() => {
    const out: Item[] = notes.filter((n) => !(UNCONFIRMED_NOTES.group && n.unconfirmed)).map((n) => ({
      kind: "note" as const,
      key: n.id,
      customer: n.customer,
      deviceId: n.deviceId,
      note: n,
      pallets: n.jobs.reduce((a, j) => a + j.pallets, 0) || n.pallets,
      address: n.address,
      text: [n.customer, n.docNo, n.address, ...n.palletNos, ...n.jobs.flatMap((j) => [j.jobNo, j.description])].join(" "),
    }));
    for (const j of jobs) {
      for (const part of partsOf(j)) {
        const mine = palletsOfPart(j, part);
        if (!mine.length) continue;
        const key = partKey(j.orderId, part);
        const own = j.parts.find((p) => p.part === part);
        const today = planned.find((p) => p.key === key);
        out.push({
          kind: "job",
          key,
          customer: j.customer,
          deviceId: today?.deviceId ?? "",
          job: j,
          part,
          pallets: mine.length,
          otherDay: own?.deviceId && own.day !== day ? own.day : "",
          place: own?.address ?? "",
          address: own?.address || j.address,
          text: [j.customer, j.jobNo, j.description, j.address, own?.address ?? "", ...mine.map((p) => p.woNo)].join(" "),
        });
      }
    }
    return out;
  }, [notes, jobs, planned, day]);

  const unassignedCount = items.filter((i) => !i.deviceId).length;
  const shown = useMemo(() => {
    const t = q.trim();
    return items.filter((i) => (filter === "all" || (filter === "open" ? !i.deviceId : i.deviceId === filter)) && (!t || i.text.includes(t)));
  }, [items, q, filter]);
  /** כרטיס לכל לקוח ומקום אספקה, לפי סדר ההופעה; כרטיסי אותו לקוח צמודים */
  const cards = useMemo(() => {
    const by = new Map<string, { customer: string; address: string; list: Item[] }>();
    const order: string[] = [];
    for (const i of shown) {
      const k = `${i.customer}\u0000${i.address.trim()}`;
      if (!by.has(k)) {
        by.set(k, { customer: i.customer, address: i.address.trim(), list: [] });
        order.push(k);
      }
      by.get(k)!.list.push(i);
    }
    const customers = [...new Set(order.map((k) => by.get(k)!.customer))];
    return customers.flatMap((c) => order.filter((k) => by.get(k)!.customer === c).map((k) => ({ id: k, ...by.get(k)! })));
  }, [shown]);
  const truckOf = (id: string) => trucks.find((t) => t.id === id);
  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(selected);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setSelected(next);
  };
  const chosen = [...selected].filter((id) => items.some((i) => i.key === id));
  const chosenNotes = chosen.filter((id) => !id.startsWith("order:"));
  const chip = (id: Filter, label: string, n: number, color?: string) => (
    <button
      key={id}
      type="button"
      aria-pressed={filter === id}
      onClick={() => setFilter(id)}
      className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold ${filter === id ? "border-[#15324A] bg-[#15324A] text-white" : "border-line bg-card hover:bg-soft"}`}
    >
      {color ? <i className="inline-block size-2.5 rounded-full" style={{ background: color }} /> : null}
      {label}
      <span className={`tabular-nums ${filter === id ? "text-white/80" : "text-muted"}`}>{n}</span>
    </button>
  );
  const truckButtons = (i: Item, label: string) => (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label={label}>
      {trucks.map((d) => (
        <button
          key={d.id}
          type="button"
          disabled={busy}
          aria-pressed={i.deviceId === d.id}
          onClick={() => void onAssign([i.key], i.deviceId === d.id ? "" : d.id)}
          className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-semibold disabled:opacity-50 ${i.deviceId === d.id ? "text-white" : "border-line bg-card hover:bg-soft"}`}
          style={i.deviceId === d.id ? { background: d.color, borderColor: d.color } : undefined}
        >
          {i.deviceId === d.id ? null : <i className="inline-block size-2 rounded-full" style={{ background: d.color }} />}
          {d.name}
        </button>
      ))}
    </div>
  );
  const dueBadge = (due: string) => {
    if (!due) return <span className="text-muted">{say("dp.noDue")}</span>;
    const days = Math.round((Date.parse(`${due}T12:00:00Z`) - Date.parse(`${day}T12:00:00Z`)) / 86_400_000);
    if (days < 0) return <span className={RED}>{say("dp.overdue", { date: fmtDate(due), n: -days })}</span>;
    if (days <= 2) return <span className={AMBER}>{say("dp.dueSoon", { date: fmtDate(due) })}</span>;
    return <span className="tabular-nums">{say("dp.due", { date: fmtDate(due) })}</span>;
  };

  return (
    <section className="flex min-h-0 min-w-0 flex-col rounded-2xl border border-line bg-card" aria-label={say("dp.panel")}>
      <div className="grid gap-3 border-b border-line p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="text-lg font-bold text-title">{say("dp.title")}</h3>
          <span className="text-sm text-muted">{say("dp.counts", { notes: notes.length, jobs: jobs.length })}</span>
        </div>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={say("dp.searchPlaceholder")}
          aria-label={say("dp.search")}
          className="h-11 min-w-0 rounded-xl border border-line bg-soft px-3 text-sm"
        />
        <div className="flex flex-wrap gap-1.5" aria-label={say("dp.filter")}>
          {chip("open", say("dp.filterOpen"), unassignedCount)}
          {chip("all", say("dp.filterAll"), items.length)}
          {trucks.map((t) => chip(t.id, t.name, items.filter((i) => i.deviceId === t.id).length, t.color))}
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden p-3">
        {unknown.length > 0 ? (
          <div className="grid gap-2 rounded-2xl border-2 border-[#D9AD4B] bg-[#FBF5E6] p-3" role="region" aria-label={say("dp.unconfirmed")}>
            <p className="text-sm font-bold text-[#7D5C12]">⚠ {say("dp.unconfirmed")} · {unknown.length}</p>
            <p className="text-xs text-[#7D5C12]">{say("dp.unconfirmedHelp")}</p>
            {unknown.map((n) => (
              <div key={n.id} className="grid gap-2 rounded-xl border border-line bg-card p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="grid min-w-0 gap-0.5">
                    <b className="break-words text-title">{n.customer}</b>
                    <span className="text-xs text-muted">{say("dp.noteNo")} <bdi dir="ltr">{n.docNo}</bdi> · {pal(n.pallets)}</span>
                    <span className="text-xs font-semibold text-[#7D5C12]">{n.unconfirmed!.truck ? say("dp.leftOnTruck", { date: fmtDate(n.unconfirmed!.day), truck: n.unconfirmed!.truck }) : say("dp.leftOn", { date: fmtDate(n.unconfirmed!.day) })}</span>
                  </div>
                  <span className="flex flex-wrap gap-1.5">
                    <button type="button" disabled={busy} className="min-h-10 rounded-lg bg-[#15324A] px-3 text-sm font-bold text-white disabled:opacity-50" onClick={() => void onReplan([n.id])}>{say("dp.replan")}</button>
                    <button type="button" disabled={busy} className={SMALL} aria-expanded={open?.key === n.id && open.what === "delivered"} onClick={() => setOpen(open?.key === n.id && open.what === "delivered" ? null : { key: n.id, what: "delivered" })}>{say("dp.markDelivered")}</button>
                  </span>
                </div>
                {open?.key === n.id && open.what === "delivered" ? <DeliveredPicker docNo={n.docNo} busy={busy} onPick={async (r) => { await onDelivered([n.id], r); setOpen(null); }} onBack={() => setOpen(null)} /> : null}
              </div>
            ))}
          </div>
        ) : null}
        {items.length === 0 ? <p className="p-3 text-sm text-muted">{say("dp.empty")}</p> : null}
        {items.length > 0 && shown.length === 0 ? <p className="p-3 text-sm text-muted">{filter === "open" ? say("dp.allAssigned") : say("dp.noMatch")}</p> : null}
        {cards.map((card) => {
          const { customer, address, list } = card;
          const ids = list.map((i) => i.key);
          const all = ids.every((id) => selected.has(id));
          const pallets = list.reduce((a, i) => a + i.pallets, 0);
          // התראה (בעלים 17.11: "המערכת תתריע שיש עוד משטחים בממתין למשלוח של אותו הלקוח")
          const every = items.filter((i) => i.customer === customer);
          const loose = every.filter((i) => i.kind === "job" && !i.deviceId).reduce((a, i) => a + i.pallets, 0);
          const someOnTruck = every.some((i) => i.deviceId);
          const hasNotes = every.some((i) => i.kind === "note");
          const first = cards.find((c) => c.customer === customer) === card;
          const many = first && cards.filter((c) => c.customer === customer).length > 1;
          const everyIds = every.map((i) => i.key);
          return (
            <article key={card.id} className={`min-w-0 overflow-hidden rounded-2xl border bg-card shadow-sm ${all ? "border-[#15324A]" : "border-line"}`} aria-label={say("dp.cardLabel", { customer, address: address || say("dp.noAddress") })}>
              <header className="flex items-start gap-3 bg-soft p-3">
                <input type="checkbox" className="mt-1 size-5 shrink-0 accent-[#15324A]" checked={all} onChange={(e) => toggle(ids, e.target.checked)} aria-label={say("dp.selectCard", { customer, address: address || say("dp.noAddress") })} />
                <div className="grid min-w-0 flex-1 gap-1">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h4 className="break-words text-base font-bold text-title">{customer}</h4>
                    <span className="text-xs font-semibold text-muted">{pal(pallets)} · {list.length === 1 ? say("dp.rows1") : say("dp.rowsN", { n: list.length })}</span>
                  </div>
                  <p className="break-words text-sm leading-snug">
                    <span aria-hidden="true">📍 </span>
                    {address ? address : <span className="font-semibold text-[#7D5C12]">{say("dp.noAddress")}</span>}
                  </p>
                  {many || (first && loose > 0 && (someOnTruck || hasNotes)) ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {many ? (
                        <button type="button" className="text-xs font-semibold text-[#15324A] underline" aria-pressed={everyIds.every((id) => selected.has(id))} onClick={() => toggle(everyIds, !everyIds.every((id) => selected.has(id)))}>
                          {say("dp.selectCustomer", { customer })}
                        </button>
                      ) : null}
                      {first && loose > 0 && (someOnTruck || hasNotes) ? (
                        <span className={AMBER} role="note">⚠ {someOnTruck ? say("dp.looseNotOnTruck", { pallets: pal(loose) }) : say("dp.loose", { pallets: pal(loose) })}</span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </header>
              <ul className="grid divide-y divide-line">
                {list.map((i) => {
                  const t = truckOf(i.deviceId);
                  const isOpen = open?.key === i.key ? open.what : null;
                  const due = i.kind === "note" ? i.note.jobs.map((j) => j.due).filter(Boolean).sort()[0] ?? "" : i.job.due;
                  const status = (
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted">
                      <i className="inline-block size-2.5 rounded-full" style={{ background: t?.color ?? UNASSIGNED }} />
                      {t?.name ?? say("dp.unassigned")}
                    </span>
                  );
                  const shell = (body: ReactNode, actions: ReactNode, truckLabel: string, select: string, extra: ReactNode, accent = false) => (
                    <li className={`grid gap-2 p-3 ${selected.has(i.key) ? "bg-[#EEF3FB]" : ""} ${accent ? "border-s-4 border-s-[#D9AD4B]" : ""}`}>
                      <div className="flex items-start gap-3">
                        <input type="checkbox" className="mt-1 size-5 shrink-0 accent-[#15324A]" checked={selected.has(i.key)} onChange={(e) => toggle([i.key], e.target.checked)} aria-label={select} />
                        <div className="grid min-w-0 flex-1 gap-1.5">{body}</div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 ps-8">
                        <div className="flex flex-wrap items-center gap-2">
                          {status}
                          {trucks.length > 0 ? truckButtons(i, truckLabel) : null}
                        </div>
                        <span className="flex flex-wrap gap-1">{actions}</span>
                      </div>
                      {extra ? <div className="ps-8">{extra}</div> : null}
                    </li>
                  );
                  if (i.kind === "note") {
                    const n = i.note;
                    const old = ageDays(n.issuedAt);
                    const title = n.jobs.length ? n.jobs.map((j) => j.description).filter(Boolean).join(" · ") : say("dp.noteWord");
                    return (
                      <Fragment key={i.key}>
                        {shell(
                          <>
                            <p className="break-words font-bold leading-snug text-title">{title}</p>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                              <span className="tabular-nums">
                                {say("dp.job")} {n.jobs.map((j, k) => <span key={j.orderId}>{k ? ", " : ""}<bdi dir="ltr">{j.jobNo}</bdi>{n.jobs.length > 1 ? ` (${j.pallets})` : ""}</span>)}
                              </span>
                              <span className="font-bold tabular-nums">{pal(i.pallets)}</span>
                              {dueBadge(due)}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span className="text-muted">{say("dp.noteNo")} <bdi dir="ltr">{n.docNo}</bdi></span>
                              {old >= 3 ? <span className={RED}>{say("dp.waitingDays", { n: old })}</span> : null}
                              {n.hours ? <span className="text-muted">🕘 {hoursText(say, n.hours)}</span> : null}
                              {n.lat === null ? <span className={AMBER}>{say("dp.noMap")}</span> : null}
                            </div>
                          </>,
                          <>
                            <button type="button" className={SMALL} aria-expanded={isOpen === "place"} onClick={() => setOpen(isOpen === "place" ? null : { key: i.key, what: "place" })}>{say("dp.otherPlace")}</button>
                            <button type="button" className={SMALL} disabled={busy} aria-expanded={isOpen === "delivered"} onClick={() => setOpen(isOpen === "delivered" ? null : { key: i.key, what: "delivered" })}>{say("dp.markDelivered")}</button>
                          </>,
                          say("dp.truckForNote", { doc: n.docNo }),
                          say("dp.selectNote", { doc: n.docNo }),
                          isOpen === "place" ? (
                            <PlacePicker day={day} itemKey={i.key} customer={customer} onDone={async () => { setOpen(null); await onChanged(); }} onError={onError} />
                          ) : isOpen === "delivered" ? (
                            <DeliveredPicker docNo={n.docNo} busy={busy} onPick={async (r) => { await onDelivered([i.key], r); setOpen(null); }} onBack={() => setOpen(null)} />
                          ) : null,
                        )}
                      </Fragment>
                    );
                  }
                  const j = i.job;
                  const parts = partsOf(j).filter((p) => palletsOfPart(j, p).length > 0);
                  const partSuffix = i.part > 1 ? say("dp.partSuffix", { n: i.part }) : "";
                  return (
                    <Fragment key={i.key}>
                      {shell(
                        <>
                          <p className="break-words font-bold leading-snug text-title">{j.description || say("dp.jobTitle", { job: j.jobNo })}</p>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                            <span className="tabular-nums">{say("dp.job")} <bdi dir="ltr">{j.jobNo}</bdi>{parts.length > 1 ? <span className="text-xs text-muted"> · {say("dp.partOf", { n: i.part, of: parts.length })}</span> : null}</span>
                            <span className="font-bold tabular-nums">{pal(i.pallets)}</span>
                            {dueBadge(j.due)}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className={AMBER}>{say("dp.noNote")}</span>
                            {i.place ? <b className="text-title">📍 {say("dp.placeChosen", { place: i.place })}</b> : null}
                            {i.deviceId ? <span className="font-semibold text-[#7D5C12]">{say("dp.issueBefore")}</span> : null}
                            {i.otherDay ? <span className="text-muted">{say("dp.plannedFor", { date: fmtDate(i.otherDay) })}</span> : null}
                          </div>
                        </>,
                        <>
                          <button type="button" className={SMALL} aria-expanded={isOpen === "place"} onClick={() => setOpen(isOpen === "place" ? null : { key: i.key, what: "place" })}>{say("dp.place")}</button>
                          {i.pallets > 1 ? <button type="button" className={SMALL} aria-expanded={isOpen === "split"} onClick={() => setOpen(isOpen === "split" ? null : { key: i.key, what: "split" })}>{say("dp.split")}</button> : null}
                          {parts.length > 1 && i.part === parts[0] ? (
                            <button
                              type="button"
                              className={SMALL}
                              disabled={busy}
                              onClick={async () => {
                                const r = await mergeJob({ data: { orderId: j.orderId } });
                                if (!r.ok) onError(r.error);
                                await onChanged();
                              }}
                            >
                              {say("dp.merge")}
                            </button>
                          ) : null}
                        </>,
                        say("dp.truckForJob", { job: j.jobNo, part: partSuffix }),
                        say("dp.selectJob", { job: j.jobNo, part: partSuffix }),
                        isOpen === "place" ? (
                          <PlacePicker day={day} itemKey={i.key} customer={customer} onDone={async () => { setOpen(null); await onChanged(); }} onError={onError} />
                        ) : isOpen === "split" ? (
                          <Splitter day={day} job={j} part={i.part} onDone={async () => { setOpen(null); await onChanged(); }} onError={onError} />
                        ) : null,
                        true,
                      )}
                    </Fragment>
                  );
                })}
              </ul>
            </article>
          );
        })}
      </div>
      {chosen.length > 0 ? (
        <div className="sticky bottom-0 grid gap-2 rounded-b-2xl border-t-2 border-[#15324A] bg-card p-3 shadow-[0_-6px_16px_rgba(0,0,0,.08)]" role="region" aria-label={say("dp.chosenRegion")}>
          <div className="flex items-center justify-between gap-2">
            <b>{say("dp.chosen", { n: chosen.length })}</b>
            <button type="button" className="text-sm font-semibold text-muted underline" onClick={() => setSelected(new Set())}>{say("dp.clear")}</button>
          </div>
          {asking ? (
            <DeliveredPicker
              many
              docNo=""
              busy={busy}
              onPick={async (r) => {
                await onDelivered(chosenNotes, r);
                setAsking(false);
              }}
              onBack={() => setAsking(false)}
            />
          ) : (
            <>
              <div className="flex flex-wrap gap-2" role="group" aria-label={say("dp.assignChosen")}>
                {trucks.map((t) => (
                  <button key={t.id} type="button" disabled={busy} className="min-h-11 flex-1 rounded-lg px-3 text-sm font-bold text-white disabled:opacity-50" style={{ background: t.color }} onClick={() => void onAssign(chosen, t.id)}>
                    {say("dp.toTruck", { truck: t.name })}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} className="min-h-11 flex-1 rounded-lg border border-line px-3 text-sm font-semibold disabled:opacity-50" onClick={() => void onAssign(chosen, "")}>{say("dp.offTruck")}</button>
                {chosenNotes.length ? <button type="button" disabled={busy} className="min-h-11 flex-1 rounded-lg border border-line px-3 text-sm font-semibold disabled:opacity-50" onClick={() => setAsking(true)}>{say("dp.alreadyDelivered")}</button> : null}
              </div>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
