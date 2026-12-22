/**
 * מודול המשלוחים במסך (בעלים 17.11: "every capability must be fully operable by a human in the site UI too").
 * שלוש לשוניות ב"סידור משלוחים", באותם נתונים שהבוט מקבל: חוסרים, דוח יומי, יומן פעולות.
 */
import { useCallback, useEffect, useState } from "react";
import { otifView, type OtifView } from "@/lib/mes/api";
import { addComplaint, deliveriesChangesView, type ChangesView, decideCardProposal, deliveriesMissingView, deliveriesSummaryView, deliveryActionsView, setAgentPhone, setCardFields, type ActionsView, type MissingView, type SummaryView } from "@/lib/mes/api";
import { fmtDate, fmtTime } from "@/lib/mes/rules/dates";
import { waMeUrl } from "@/lib/mes/rules/wa-sign";
import { useT, type MessageKey } from "@/lib/i18n";
import { DateInput } from "@/components/date-input";

const CARD = "rounded-2xl border border-line bg-card p-4";

function useLoad<T>(load: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const run = useCallback(async () => {
    const r = await load();
    if (r.ok) setData(r.data);
    else setError(r.error);
  }, [load]);
  useEffect(() => {
    setData(null);
    void run();
  }, [run]);
  return { data, error, reload: run };
}

const MS_BADGE = "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold";
const MS_RED = `${MS_BADGE} bg-[#FDEEEE] text-late-ink`;
const MS_AMBER = `${MS_BADGE} bg-[#FBF5E6] text-[#7D5C12]`;
const MS_OK = `${MS_BADGE} bg-[#EAF5EE] text-ok-ink`;
const MS_SMALL = "min-h-9 rounded-lg border border-line bg-card px-3 text-xs font-semibold hover:bg-soft disabled:opacity-50";

/** מילוי חוסר במקום (שלב 2): אותה פעולה שהבוט עושה. אדם — נשמר; הבוט — רק שדה ריק */
function FixGap({ gap, onDone }: { gap: MissingView["gaps"][number]; onDone: () => Promise<void> }) {
  const { t } = useT();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async (fields: Record<string, string>) => {
    setBusy(true);
    setErr("");
    const r = gap.field === "agent_phone" ? await setAgentPhone({ data: { agent: gap.ask.name, phone: fields.phone ?? "" } }) : await setCardFields({ data: { locationId: gap.placeId ?? "", fields, reason: "" } });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    await onDone();
  };
  const choice = (opts: [string, MessageKey][], field: string) => (
    <span className="flex flex-wrap gap-1.5">
      {opts.map(([v, label]) => (
        <button key={v} type="button" disabled={busy} className={MS_SMALL} onClick={() => void save({ [field]: v })}>
          {t(label)}
        </button>
      ))}
    </span>
  );
  const typed = (field: string, placeholder: string) => (
    <span className="flex flex-wrap gap-1.5">
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={placeholder} className="h-9 min-w-0 flex-1 basis-40 rounded-lg border border-line bg-card px-2 text-sm" />
      <button type="button" disabled={busy || !text.trim()} className="min-h-9 rounded-lg bg-[#15324A] px-3 text-xs font-semibold text-white disabled:opacity-50" onClick={() => void save({ [field]: text.trim() })}>
        {t("ms.save")}
      </button>
    </span>
  );
  let control: React.ReactNode = null;
  if (gap.field === "unloadEquipment") control = choice([["forklift", "ms.forklift"], ["ramp", "ms.ramp"], ["pallet_jack", "ms.jackOnly"]], "unloadEquipment");
  else if (gap.field === "ramp") control = choice([["yes", "ms.hasRamp"], ["no", "ms.noRamp"]], "ramp");
  else if (gap.field === "hours" && gap.placeId) control = typed("hours", t("ms.hoursPh"));
  else if (gap.field === "contact_phone" && gap.placeId) control = typed("contactPhone", t("ms.contactPhonePh"));
  else if (gap.field === "agent_phone" && gap.ask.name) control = typed("phone", t("ms.agentPhonePh", { name: gap.ask.name }));
  if (!control) return null;
  return (
    <div className="grid gap-1">
      {control}
      {err ? <p className="break-words text-xs font-semibold text-late-ink">{err}</p> : null}
    </div>
  );
}

export function MissingPanel({ day }: { day: string }) {
  const { t } = useT();
  const load = useCallback(() => deliveriesMissingView({ data: { day } }), [day]);
  const { data, error, reload } = useLoad<MissingView>(load);
  if (error) return <p className="break-words font-semibold text-late-ink" role="alert">{error}</p>;
  if (!data) return <p className="text-sm text-muted">{t("ms.loading")}</p>;
  const by = new Map<string, MissingView["gaps"]>();
  for (const g of data.gaps) by.set(g.customer, [...(by.get(g.customer) ?? []), g]);
  const askText = (g: MissingView["gaps"][number]) =>
    g.ask.who === "agent" ? t("ms.askAgent", { name: g.ask.name }) : g.ask.who === "contact" ? t("ms.askContact", { name: g.ask.name || t("ms.theContact") }) : t("ms.office");
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-card p-4">
        <p className="min-w-0 flex-1 basis-64 break-words text-sm text-muted">{t("ms.intro")}</p>
        {data.count ? <span className={MS_RED}>{t("ms.count", { n: data.count })}</span> : <span className={`${MS_BADGE} bg-[#E8F5EC] text-ok-ink`}>{t("ms.none")}</span>}
        {data.pendingProposals.length ? <span className={MS_AMBER}>{t("ms.proposalsCount", { n: data.pendingProposals.length })}</span> : null}
      </div>
      {data.pendingProposals.length ? (
        <section className="grid min-w-0 gap-2 rounded-2xl border-2 border-[#D9AD4B] bg-[#FBF5E6] p-3" aria-label="הצעות לשינוי בכרטיס">
          <h3 className="font-bold text-title">{t("ms.proposals", { n: data.pendingProposals.length })}</h3>
          <p className="text-xs text-muted">{t("ms.proposalsNote")}</p>
          {data.pendingProposals.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-card p-3 text-sm">
              <span className="min-w-0 flex-1 basis-56 break-words">
                <b>{p.customer}</b> · {p.place} · {p.label}: <s className="text-muted">{p.oldValue || "—"}</s> ← <b>{p.newValue || "—"}</b>
                <span className="block text-xs text-muted">
                  {p.by}
                  {p.reason ? ` · ${p.reason}` : ""}
                </span>
              </span>
              <span className="flex flex-wrap gap-1.5">
                <button type="button" className="min-h-9 rounded-lg bg-action px-3 text-xs font-bold text-action-on" onClick={async () => { await decideCardProposal({ data: { id: p.id, approve: true } }); await reload(); }}>
                  {t("ms.approve")}
                </button>
                <button type="button" className={MS_SMALL} onClick={async () => { await decideCardProposal({ data: { id: p.id, approve: false } }); await reload(); }}>
                  {t("ms.reject")}
                </button>
              </span>
            </div>
          ))}
        </section>
      ) : null}
      <div className="grid min-w-0 gap-3 lg:grid-cols-2 lg:items-start">
        {[...by.entries()].map(([customer, gaps]) => {
          const groups = new Map<string, MissingView["gaps"]>();
          for (const g of gaps) groups.set(g.about, [...(groups.get(g.about) ?? []), g]);
          return (
            <section key={customer} className="min-w-0 overflow-hidden rounded-2xl border border-line bg-card shadow-sm" aria-label={`חוסרים, ${customer}`}>
              <header className="flex flex-wrap items-center gap-2 border-b border-line bg-soft px-4 py-3">
                <h3 className="min-w-0 flex-1 break-words text-base font-bold text-title">{customer}</h3>
                <span className={MS_RED}>{t("ms.count", { n: gaps.length })}</span>
              </header>
              <div className="grid gap-3 p-3">
                {[...groups.entries()].map(([about, items]) => (
                  <div key={about} className="grid min-w-0 gap-1.5">
                    <p className="break-words text-xs font-bold text-muted">{about}</p>
                    <ul className="grid gap-2">
                      {items.map((g, i) => (
                        <li key={`${g.field}-${i}`} className="grid min-w-0 gap-1.5 rounded-xl bg-soft p-2.5 text-sm">
                          <p className="break-words font-semibold text-title">{g.problem}</p>
                          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                            <span className="break-words">{askText(g)}</span>
                            {g.ask.phone ? (
                              <>
                                <a className="font-semibold text-title underline" href={`tel:${g.ask.phone}`}>
                                  <bdi dir="ltr">{g.ask.phone}</bdi>
                                </a>
                                {waMeUrl(g.ask.phone) ? (
                                  <a className="font-semibold text-ok-ink underline" href={waMeUrl(g.ask.phone) ?? undefined} target="_blank" rel="noreferrer">
                                    WhatsApp
                                  </a>
                                ) : null}
                              </>
                            ) : null}
                          </p>
                          <FixGap gap={g} onDone={reload} />
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ComplaintForm({ day, onDone }: { day: string; onDone: () => Promise<void> }) {
  const { t } = useT();
  const [customer, setCustomer] = useState("");
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  return (
    <form
      className="grid min-w-0 gap-3 overflow-hidden rounded-2xl border border-line bg-card shadow-sm"
      aria-label="תלונת לקוח"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await addComplaint({ data: { customer, text, day, deliveryId: "" } });
        if (!r.ok) return setErr(r.error);
        setCustomer("");
        setText("");
        await onDone();
      }}
    >
      <header className="border-b border-line bg-soft px-4 py-3">
        <h3 className="break-words text-base font-bold text-title">{t("rp.cTitle")}</h3>
      </header>
      <div className="grid min-w-0 gap-2 px-4 pb-4">
        <input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder={t("rp.cCustomer")} aria-label="לקוח" className="h-11 min-w-0 rounded-lg border border-line bg-card px-3 text-sm" />
        <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={t("rp.cText")} aria-label="התלונה" rows={2} className="min-w-0 rounded-lg border border-line bg-card p-3 text-sm" />
        {err ? <p className="break-words text-sm font-semibold text-late-ink">{err}</p> : null}
        <button type="submit" className="min-h-11 w-fit max-w-full rounded-lg bg-[#15324A] px-4 text-sm font-semibold text-white">
          {t("rp.cSubmit")}
        </button>
      </div>
    </form>
  );
}

type RpStop = SummaryView["trucks"][number]["perStop"][number];
const RP_STATE: Record<RpStop["state"], [MessageKey, string]> = {
  delivered: ["rp.sDelivered", `${MS_BADGE} bg-[#E8F5EC] text-ok-ink`],
  not_delivered: ["rp.sNot", MS_RED],
  partly: ["rp.sPartly", MS_AMBER],
  open: ["rp.sOpen", `${MS_BADGE} bg-soft text-muted`],
};
const RP_CHIP = "break-words rounded-lg bg-soft px-2.5 py-1";

export function SummaryPanel({ day }: { day: string }) {
  const { t } = useT();
  const load = useCallback(() => deliveriesSummaryView({ data: { day } }), [day]);
  const { data, error, reload } = useLoad<SummaryView>(load);
  if (error) return <p className="break-words font-semibold text-late-ink" role="alert">{error}</p>;
  if (!data) return <p className="text-sm text-muted">{t("rp.loading")}</p>;
  const mins = (m: number | null) => (m === null ? "—" : m > 0 ? t("rp.late", { n: m }) : m < 0 ? t("rp.early", { n: -m }) : t("rp.onTime"));
  const kpis: [MessageKey, number, boolean][] = [
    ["rp.kMissing", data.missingDataCount, data.missingDataCount > 0],
    ["rp.kNoSig", data.notesMarkedDeliveredWithoutSignature, data.notesMarkedDeliveredWithoutSignature > 0],
    ["rp.kTrucks", data.trucks.length, false],
    ["rp.kComplaints", data.customerComplaints.length, data.customerComplaints.length > 0],
  ];
  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4">
        {kpis.map(([k, n, warn]) => (
          <div key={k} className={`min-w-0 rounded-2xl border bg-card p-4 shadow-sm ${warn ? "border-[#E8B4B4]" : "border-line"}`}>
            <p className="break-words text-xs font-semibold text-muted">{t(k)}</p>
            <p className={`text-3xl font-bold tabular-nums ${warn ? "text-late-ink" : "text-title"}`}>{n}</p>
          </div>
        ))}
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2 lg:items-start">
        {data.customerComplaints.length ? (
          <section className="min-w-0 overflow-hidden rounded-2xl border border-line bg-card shadow-sm">
            <header className="flex flex-wrap items-center gap-2 border-b border-line bg-soft px-4 py-3">
              <h3 className="min-w-0 flex-1 break-words text-base font-bold text-title">{t("rp.complaintsToday")}</h3>
              <span className={MS_RED}>{data.customerComplaints.length}</span>
            </header>
            <ul className="grid gap-2 p-3 text-sm" aria-label="תלונות היום">
              {data.customerComplaints.map((c, i) => (
                <li key={i} className="grid min-w-0 gap-1 rounded-xl bg-soft p-2.5">
                  <p className="flex flex-wrap items-center gap-2">
                    <b className="min-w-0 break-words text-title">{c.customer}</b>
                    {c.status === "done" ? <span className={`${MS_BADGE} bg-[#E8F5EC] text-ok-ink`}>{t("rp.handled")}</span> : null}
                  </p>
                  <p className="break-words">{c.text}</p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <ComplaintForm day={day} onDone={reload} />
      </div>
      {data.trucks.length === 0 ? <p className="rounded-2xl border border-line bg-card p-4 text-center text-sm text-muted">{t("rp.noData", { day: fmtDate(day) })}</p> : null}
      {data.trucks.map((tr) => (
        <section key={tr.truckId} className="min-w-0 overflow-hidden rounded-2xl border border-line bg-card shadow-sm" aria-label={`דוח ${tr.truck}`}>
          <header className="grid gap-2 border-b border-line bg-soft px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 flex-1 break-words text-lg font-bold text-title">{tr.truck}</h3>
              {tr.notDelivered.length ? <span className={MS_RED}>{t("rp.notDelivered", { n: tr.notDelivered.length })}</span> : null}
              {tr.palletCount.mismatch ? <span className={MS_RED}>{t("rp.pallets", { c: tr.palletCount.counted ?? "—", e: tr.palletCount.expected ?? "—" })}</span> : null}
              {tr.plannedJobsWithoutNote ? <span className={MS_AMBER}>{t("rp.noNote", { n: tr.plannedJobsWithoutNote })}</span> : null}
            </div>
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              <span>
                {t("rp.planned")} <b className="tabular-nums">{tr.plannedDeparture ? fmtTime(tr.plannedDeparture) : "—"}</b>
              </span>
              <span>
                {t("rp.actual")} <b className="tabular-nums">{tr.actualDeparture ? fmtTime(tr.actualDeparture) : t("rp.notLeft")}</b>
                {tr.departureLateMinutes !== null ? ` (${mins(tr.departureLateMinutes)})` : ""}
              </span>
            </p>
          </header>
          <div className="grid min-w-0 gap-3 p-3">
            <div className="flex flex-wrap gap-2 text-sm">
              <span className={RP_CHIP}>{t("rp.delivered", { n: tr.delivered, of: tr.stops })}</span>
              <span className={RP_CHIP}>{t("rp.notDelivered", { n: tr.notDelivered.length })}</span>
              {tr.partly ? <span className={RP_CHIP}>{t("rp.partly", { n: tr.partly })}</span> : null}
              <span className={RP_CHIP}>{t("rp.onTimeCount", { n: tr.onTime, of: tr.timedStops })}</span>
              {tr.averageLateMinutes !== null ? <span className={RP_CHIP}>{t("rp.avg", { v: mins(tr.averageLateMinutes) })}</span> : null}
              <span className={RP_CHIP}>{t("rp.requests", { a: tr.routeRequests.approved, d: tr.routeRequests.declined, p: tr.routeRequests.pending })}</span>
            </div>
            {tr.perStop.length ? (
              <ul className="grid min-w-0 gap-2 md:grid-cols-2" aria-label={t("rp.stops")}>
                {tr.perStop.map((s, i) => {
                  const [label, cls] = RP_STATE[s.state];
                  return (
                    <li key={`${s.customer}-${i}`} className={`grid min-w-0 gap-1.5 rounded-xl border p-2.5 text-sm ${s.state === "not_delivered" ? "border-[#E8B4B4] bg-[#FDEEEE]" : "border-line bg-card"}`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 flex-1 break-words font-semibold text-title">{s.customer}</p>
                        <span className={cls}>{t(label)}</span>
                      </div>
                      {s.state === "not_delivered" && s.reason ? <p className="break-words text-xs font-semibold text-late-ink">{s.reason}</p> : null}
                      <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
                        <span>
                          {t("rp.eta")} <b className="tabular-nums text-title">{s.eta ? fmtTime(s.eta) : "—"}</b>
                        </span>
                        <span>
                          {t("rp.signed")} <b className="tabular-nums text-title">{s.signedAt ? fmtTime(s.signedAt) : "—"}</b>
                        </span>
                        <span>
                          {t("rp.diff")} <b className={s.minutesLate !== null && s.minutesLate > 15 ? "text-late-ink" : "text-title"}>{mins(s.minutesLate)}</b>
                        </span>
                      </p>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        </section>
      ))}
    </div>
  );
}

const CHANGE_LABEL: Record<string, string> = {
  "note.issued": "הונפקה תעודה",
  "note.cancelled": "תעודה בוטלה",
  "note.marked_delivered": "סומנה נמסרה בלי חתימה",
  "note.place_changed": "מקום אספקה שונה",
  "stop.delivered": "נמסר",
  "stop.not_delivered": "לא נמסר",
  "stop.skipped": "הנהג דילג",
  "route.request": "בקשה מהנהג",
  "route.decided": "הוחלט על בקשה",
  "plan.approved": "סידור אושר",
  "truck.departed": "המשאית יצאה",
  "job.ready": "משטח הגיע לממתין למשלוח",
  "count.mismatch": "ספירת משטחים לא התאימה",
  complaint: "תלונת לקוח",
  task: "משימה",
  "user.action": "שינוי בסידור",
  "bot.action": "הבוט",
};

/** מה השתנה היום, מהשטח ומהמשרד — אותה רשימה שהבוט מקבל ב־changes (שלב 3) */
export function ChangesPanel({ day }: { day: string }) {
  const load = useCallback(() => deliveriesChangesView({ data: { day } }), [day]);
  const { data, error, reload } = useLoad<ChangesView>(load);
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && void reload(), 60_000);
    return () => clearInterval(t);
  }, [reload]);
  if (error) return <p className="font-semibold text-late-ink" role="alert">{error}</p>;
  if (!data) return <p className="text-sm text-muted">טוען…</p>;
  if (!data.events.length) return <p className={`${CARD} text-center text-sm text-muted`}>עוד לא קרה כלום היום.</p>;
  return (
    <ul className={`${CARD} divide-y divide-line p-0`} aria-label="מה השתנה">
      {[...data.events].reverse().map((e, i) => (
        <li key={`${e.at}-${i}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
          <span className="tabular-nums text-muted">{fmtTime(e.at)}</span>
          <b className={e.type === "stop.not_delivered" || e.type === "complaint" || e.type === "count.mismatch" ? "text-late-ink" : e.type === "stop.delivered" || e.type === "truck.departed" ? "text-ok-ink" : ""}>{CHANGE_LABEL[e.type] ?? e.type}</b>
          {e.customer ? <span>{e.customer}</span> : null}
          {e.docNo ? <bdi dir="ltr" className="text-xs text-muted">{e.docNo}</bdi> : null}
          {e.detail ? <span className="text-muted">{e.detail}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** כל פעולה ביומן — דרך הספר (he+en) */
const ACTION_KEY: Record<string, MessageKey> = {
  assignTruck: "lx.act.assignTruck",
  assignTrucks: "lx.act.assignTrucks",
  computeDayPlan: "lx.act.computeDayPlan",
  saveStopOrder: "lx.act.saveStopOrder",
  approveDayPlan: "lx.act.approveDayPlan",
  setNotePlace: "lx.act.setNotePlace",
  saveTruckSettings: "lx.act.saveTruckSettings",
  setDeparture: "lx.act.setDeparture",
  markDelivered: "lx.act.markDelivered",
  decideRouteRequest: "lx.act.decideRouteRequest",
  setPhoneKind: "lx.act.setPhoneKind",
  splitJob: "lx.act.splitJob",
  mergeJob: "lx.act.mergeJob",
  setDeliveryPlace: "lx.act.setDeliveryPlace",
  planJob: "lx.act.planJob",
  createLogisticsBotKey: "lx.act.createLogisticsBotKey",
  revokeLogisticsBotKey: "lx.act.revokeLogisticsBotKey",
  feedback: "lx.act.feedback",
  setTrailer: "lx.act.setTrailer",
  setDriverName: "lx.act.setDriverName",
  setStopNote: "lx.act.setStopNote",
  setLoaded: "lx.act.setLoaded",
  setTruckCapacity: "lx.act.setTruckCapacity",
  setCardFields: "lx.act.setCardFields",
  decideCardProposal: "lx.act.decideCardProposal",
  addComplaint: "lx.act.addComplaint",
  setAgentPhone: "lx.act.setAgentPhone",
  addCardPlace: "lx.act.addCardPlace",
  decideDuplicate: "lx.act.decideDuplicate",
  lockedChange: "lx.act.lockedChange",
  saveVehicle: "lx.act.saveVehicle",
};

/**
 * OTIF (LOGIX שלב 5), קריאה בלבד: בזמן = נמסר עד התאריך המובטח (בלי מובטח — תאריך האספקה של ההזמנה), במלואה = נמסר ≥ הוזמן פחות הסבולת.
 */
export function OtifPanel() {
  const { t } = useT();
  const [by, setBy] = useState<"customer" | "week" | "month">("customer");
  const [tolerance, setTolerance] = useState(0);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState(false);
  const load = useCallback(() => otifView({ data: { by, tolerance, ...(from ? { from } : {}), ...(to ? { to } : {}) } }), [by, tolerance, from, to]);
  const { data, error } = useLoad<OtifView>(load);
  const pct = (v: number | null) => (v === null ? "—" : `${v}%`);
  // צבע לפי הערך: 95+ ירוק, 80+ ענבר, מתחת — אדום (תצוגה בלבד)
  const tone = (v: number | null) => (v === null ? "bg-[#D9DEE5]" : v >= 95 ? "bg-[#1F7A4D]" : v >= 80 ? "bg-[#C9962B]" : "bg-[#B42318]");
  const bar = (v: number | null) => (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E6EAF0]" aria-hidden="true">
      <div className={`h-full rounded-full ${tone(v)}`} style={{ width: `${Math.max(0, Math.min(100, v ?? 0))}%` }} />
    </div>
  );
  const pick = (id: typeof by, label: string) => (
    <button type="button" aria-pressed={by === id} onClick={() => setBy(id)} className={`inline-flex h-9 items-center rounded-full border px-4 text-sm font-semibold ${by === id ? "border-[#15324A] bg-[#15324A] text-white" : "border-line bg-card hover:bg-soft"}`}>
      {label}
    </button>
  );
  const keyLabel = (k: string) => (by === "week" ? t("lx.otif.week", { date: fmtDate(k) }) : by === "month" ? `${k.slice(5, 7)}.${k.slice(0, 4)}` : k);
  const FIELD = "h-10 w-full min-w-0 rounded-lg border border-line bg-card px-2 text-sm";
  const kpi = (label: string, value: string, v: number | null, strong = false) => (
    <div className={`grid gap-2 rounded-2xl border p-4 ${strong ? "border-[#15324A] bg-[#15324A] text-white" : "border-line bg-card"}`}>
      <p className={`text-xs font-semibold ${strong ? "text-white/80" : "text-muted"}`}>{label}</p>
      <p className="text-3xl font-bold tabular-nums">{value}</p>
      {bar(v)}
    </div>
  );
  return (
    <section className="grid min-w-0 gap-4" aria-label={t("otb.panel")}>
      <div className="grid gap-3 rounded-2xl border border-line bg-card p-3 sm:p-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("lx.otif.groupBy")}>
          {pick("customer", t("lx.otif.byCustomer"))}
          {pick("week", t("lx.otif.byWeek"))}
          {pick("month", t("lx.otif.byMonth"))}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end">
          <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">{t("lx.otif.from")}<DateInput className={FIELD} value={from || data?.from || ""} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">{t("lx.otif.to")}<DateInput className={FIELD} value={to || data?.to || ""} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="col-span-2 grid min-w-0 gap-1 text-xs font-semibold text-muted sm:col-span-1">
            {t("lx.otif.tolerance")}
            <select className={FIELD} value={tolerance} onChange={(e) => setTolerance(Number(e.target.value))}>
              <option value={0}>{t("lx.otif.fullQty")}</option>
              <option value={0.05}>{t("lx.otif.less", { n: 5 })}</option>
              <option value={0.1}>{t("lx.otif.less", { n: 10 })}</option>
            </select>
          </label>
        </div>
      </div>
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
      {!data && !error ? <p className="text-sm text-muted">{t("lx.loading")}</p> : null}
      {data ? (
        <>
          <p className="break-words text-xs text-muted">{data.promisedTable ? t("lx.otif.hintPromised") : t("lx.otif.hint")}</p>
          {data.total ? (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="grid gap-2 rounded-2xl border border-line bg-card p-4">
                <p className="text-xs font-semibold text-muted">{t("lx.otif.delivered")}</p>
                <p className="text-3xl font-bold tabular-nums">{data.total.orders}</p>
              </div>
              {kpi(t("lx.otif.onTime"), pct(data.total.pctOnTime), data.total.pctOnTime)}
              {kpi(t("lx.otif.inFull"), pct(data.total.pctInFull), data.total.pctInFull)}
              {kpi("OTIF", pct(data.total.pctOtif), data.total.pctOtif, true)}
            </div>
          ) : (
            <p className={`${CARD} text-center text-sm text-muted`}>{t("lx.otif.empty")}</p>
          )}
          {data.rows.length ? (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="OTIF">
              {data.rows.map((r) => (
                <li key={r.key} className="min-w-0 overflow-hidden rounded-2xl border border-line bg-card">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-soft px-4 py-2.5">
                    <div className="grid min-w-0 gap-0.5">
                      <span className="text-xs font-semibold text-muted">{t(by === "week" ? "lx.otif.colWeek" : by === "month" ? "lx.otif.colMonth" : "lx.otif.colCustomer")}</span>
                      <p className="min-w-0 break-words font-bold text-title">{keyLabel(r.key)}</p>
                    </div>
                    <span className="text-xs font-semibold text-muted">{t("lx.otif.colOrders")}: <span className="tabular-nums">{r.orders}</span></span>
                  </div>
                  <div className="grid gap-3 p-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-muted">OTIF</span>
                      <span className="text-2xl font-bold tabular-nums">{pct(r.pctOtif)}</span>
                    </div>
                    {bar(r.pctOtif)}
                    <div className="grid grid-cols-2 gap-2 text-sm">
                      <div className="grid gap-1 rounded-xl bg-soft p-2.5">
                        <span className="text-xs text-muted">{t("lx.otif.onTime")}</span>
                        <span className="font-bold tabular-nums">{pct(r.pctOnTime)} <span className="text-xs font-normal text-muted">({r.onTime}/{r.dated})</span></span>
                      </div>
                      <div className="grid gap-1 rounded-xl bg-soft p-2.5">
                        <span className="text-xs text-muted">{t("lx.otif.inFull")}</span>
                        <span className="font-bold tabular-nums">{pct(r.pctInFull)} <span className="text-xs font-normal text-muted">({r.inFull}/{r.orders})</span></span>
                      </div>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {data.lines.length ? (
            <details className="overflow-hidden rounded-2xl border border-line bg-card" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
              <summary className="cursor-pointer bg-soft px-4 py-3 text-sm font-semibold">{t("lx.otif.lines", { n: data.lines.length })}</summary>
              <ul className="grid gap-2 p-3">
                {data.lines.map((l) => (
                  <li key={l.orderId} className="grid gap-1.5 rounded-xl border border-line p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <b>{t("lx.wo", { no: l.jobNo })}</b>
                      <span className="min-w-0 break-words">{l.customer}</span>
                      <span className="ms-auto flex flex-wrap gap-1">
                        {l.onTime === null ? null : l.onTime ? <span className={MS_OK}>{t("lx.otif.onTime")}</span> : <span className={MS_RED}>{t("lx.otif.late")}</span>}
                        {l.inFull ? <span className={MS_OK}>{t("lx.otif.inFull")}</span> : <span className={MS_AMBER}>{t("lx.otif.short")}</span>}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
                      <span>{t("lx.otif.deliveredOn", { date: fmtDate(l.deliveredDay) })}{l.promised ? ` · ${l.promisedFrom === "promised" ? t("lx.otif.promised") : t("lx.otif.supply")} ${fmtDate(l.promised)}` : ` · ${t("lx.otif.noDate")}`}</span>
                      <span className="tabular-nums">{l.delivered.toLocaleString("he-IL")} / {l.ordered.toLocaleString("he-IL")}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** פרטי הפעולה כצמדי שדה:ערך לקריאה — תצוגה בלבד; קלט שאינו אובייקט מוצג כמו שהוא */
function inputPairs(raw: string): [string, string][] | null {
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    return Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, Array.isArray(x) ? x.join(", ") : typeof x === "object" && x ? JSON.stringify(x) : String(x)]);
  } catch {
    return null;
  }
}

const LOG_BADGE = "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold";

export function ActionsPanel({ day }: { day: string }) {
  const { t } = useT();
  const [actor, setActor] = useState<"all" | "user" | "bot">("all");
  const [reads, setReads] = useState(false);
  const load = useCallback(() => deliveryActionsView({ data: { day, actor, writesOnly: !reads } }), [day, actor, reads]);
  const { data, error } = useLoad<ActionsView>(load);
  const pick = (id: typeof actor, label: string) => (
    <button type="button" aria-pressed={actor === id} onClick={() => setActor(id)} className={`inline-flex h-9 items-center rounded-full border px-3 text-sm font-semibold ${actor === id ? "border-[#15324A] bg-[#15324A] text-white" : "border-line bg-card hover:bg-soft"}`}>
      {label}
    </button>
  );
  const fails = data ? data.filter((a) => !a.ok).length : 0;
  const bots = data ? data.filter((a) => a.actorKind === "bot").length : 0;
  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-card">
      <header className="grid gap-2 border-b border-line bg-soft px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-bold">{t("lx.log.list")}</h3>
          {data ? <span className={`${LOG_BADGE} bg-card`}>{t("lx.log.count", { n: data.length })}</span> : null}
          {data && bots ? <span className={`${LOG_BADGE} bg-[#EEF3FB] text-[#1E40AF]`}>{t("lx.log.botCount", { n: bots })}</span> : null}
          {data && data.length - bots ? <span className={`${LOG_BADGE} bg-card`}>{t("lx.log.peopleCount", { n: data.length - bots })}</span> : null}
          {fails ? <span className={`${LOG_BADGE} bg-[#FDEEEE] text-late-ink`}>{t("lx.log.failCount", { n: fails })}</span> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("lx.log.who")}>
          {pick("all", t("lx.log.all"))}
          {pick("user", t("lx.log.people"))}
          {pick("bot", t("lx.log.bot"))}
          <label className="ms-auto inline-flex min-h-9 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" checked={reads} onChange={(e) => setReads(e.target.checked)} />
            {t("lx.log.reads")}
          </label>
        </div>
      </header>
      {error ? <p className="px-4 py-3 font-semibold text-late-ink" role="alert">{error}</p> : null}
      {!data && !error ? <p className="px-4 py-3 text-sm text-muted">{t("lx.log.loading")}</p> : null}
      {data && data.length === 0 ? <p className="px-4 py-6 text-center text-sm text-muted">{t("lx.log.empty")}</p> : null}
      {data && data.length ? (
        <ul className="divide-y divide-line" aria-label={t("lx.log.list")}>
          {data.map((a) => {
            const pairs = a.input && a.input !== "{}" ? inputPairs(a.input) : null;
            return (
              <li key={a.id} className={`grid min-w-0 gap-1.5 px-4 py-3 text-sm ${a.ok ? "" : "bg-[#FDEEEE]/40"}`}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="rounded-md bg-soft px-1.5 py-0.5 text-xs font-semibold tabular-nums text-muted">{fmtTime(a.at)}</span>
                  <b className="break-words">{ACTION_KEY[a.action] ? t(ACTION_KEY[a.action]!) : a.action}</b>
                  <span className={`${LOG_BADGE} break-words ${a.actorKind === "bot" ? "bg-[#EEF3FB] text-[#1E40AF]" : "bg-soft"}`}>{a.actorName}</span>
                  {!a.ok ? <span className={`${LOG_BADGE} bg-[#FDEEEE] text-late-ink`}>{t("lx.log.failed")}</span> : null}
                </div>
                {!a.ok && a.error ? <p className="break-words font-semibold text-late-ink">{a.error}</p> : null}
                {pairs && pairs.length ? (
                  <dl className="flex flex-wrap gap-1.5 text-xs">
                    {pairs.map(([k, v]) => (
                      <div key={k} className="inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-1 rounded-lg bg-soft px-2 py-1">
                        <dt className="font-mono text-muted" dir="ltr">{k}</dt>
                        <dd className="min-w-0 break-words [overflow-wrap:anywhere]">{v}</dd>
                      </div>
                    ))}
                  </dl>
                ) : a.input && a.input !== "{}" ? (
                  <code className="block whitespace-pre-wrap rounded-lg bg-soft px-2 py-1 text-xs text-muted [overflow-wrap:anywhere]" dir="ltr">{a.input}</code>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
