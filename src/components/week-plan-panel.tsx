/**
 * סידור משלוחים → שבוע (בעלים 10.11, עיצוב מחדש 17.11, ושוב 23.11: כרטיסים נקיים, בלי גלילה הצידה).
 * למעלה: תמונת מצב ויום בכל כרטיס. אחר כך: טבלה, משאית בכל שורה ויום בכל עמודה (במסך רחב), או יום בכל כרטיס (טאבלט וטלפון).
 * לחיצה על תא פותחת את היום. למטה: מה אפשר לשבץ (ממתין למשלוח בלי תעודה ופקעות בייצור), עם יום ומשאית. חישוב רק בלחיצה.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { computeDayPlan, decideLogixProposal, planExtShipment, planJob, setPromisedDate, setRequestedDate, weekPlanView, type WeekExtWaiting, type WeekJob, type WeekPlanView } from "@/lib/mes/api";
import { addDaysYmd, fmtDate, fmtTime, israelYmd } from "@/lib/mes/rules/dates";
import { REASON_NEEDED } from "@/lib/mes/rules/logix-trip";
import { useT } from "@/lib/i18n";

import { WeeklyAssignmentConflicts } from "./weekly-assignment-conflicts";
import { DateInput } from "@/components/date-input";

const INPUT = "h-11 min-w-0 max-w-full rounded-lg border border-line bg-card px-2 text-sm";
const PICKED = "inline-flex min-h-10 items-center justify-center rounded-lg border border-[#15324A] bg-[#15324A] px-3 text-sm font-semibold text-white";
const BUTTON = "inline-flex min-h-10 items-center justify-center rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-soft disabled:opacity-50";
const SMALL = "min-h-9 rounded-lg border border-line bg-card px-3 text-xs font-semibold hover:bg-soft disabled:opacity-50";
const CARD = "min-w-0 overflow-hidden rounded-2xl border border-line bg-card";
const CARD_HEAD = "flex flex-wrap items-center justify-between gap-2 border-b border-line bg-soft px-4 py-3";
const BADGE = "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold";
const RED = `${BADGE} bg-[#FDEEEE] text-late-ink`;
const AMBER = `${BADGE} bg-[#FBF5E6] text-[#7D5C12]`;
const GREEN = `${BADGE} bg-ok text-ok-ink`;
const GREY = `${BADGE} bg-soft text-muted`;

type Say = ReturnType<typeof useT>["t"];
/** שם היום בשפת המסך */
const dayLabel = (say: Say, ymd: string) => say(`wk.day${new Date(`${ymd}T12:00:00Z`).getUTCDay()}` as "wk.day0");

/** LOGIX שלב 2 (מודול logix_ops): תאריך מבוקש ומובטח לפקע. מובטח נקבע רק על ידי אדם; הצעה פתוחה של הבוט / סוכן — מאשרים כאן או בלשונית "חריגים והצעות" */
function PromiseFields({ job, plannedDay, onChange, onError }: { job: WeekJob; plannedDay: string; onChange: () => Promise<void>; onError: (t: string) => void }) {
  const { t: say } = useT();
  const p = job.promise;
  const [requested, setRequested] = useState(p?.requested ?? "");
  const [promised, setPromised] = useState(p?.promised ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const changing = Boolean(p?.promised && promised && promised !== p.promised);
  const run = async (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    setBusy(true);
    onError("");
    try {
      const r = await fn();
      if (!r.ok) return onError(r.error);
      setReason("");
      await onChange();
    } catch {
      onError(say("lx.week.dateNotSaved"));
    } finally {
      setBusy(false);
    }
  };
  const late = p?.promised && plannedDay && plannedDay > p.promised ? say("lx.week.afterPromised", { date: fmtDate(p.promised) }) : "";
  return (
    <div className="grid gap-2 rounded-xl border border-line bg-soft p-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
          {say("lx.week.requested")}
          <DateInput className={INPUT} value={requested} disabled={busy} onChange={(e) => setRequested(e.target.value)}
            onBlur={() => { if (requested !== (p?.requested ?? "")) void run(() => setRequestedDate({ data: { orderId: job.orderId, part: 1, date: requested || null } })); }} />
        </label>
        <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
          {say("lx.week.promised")}
          <DateInput className={INPUT} value={promised} disabled={busy} onChange={(e) => setPromised(e.target.value)} />
        </label>
        {changing ? <input className={`${INPUT} flex-1 basis-40`} placeholder={say("lx.week.reasonRequired")} aria-label={say("lx.week.reasonAria")} value={reason} onChange={(e) => setReason(e.target.value)} /> : null}
        {promised && promised !== (p?.promised ?? "") ? (
          <button type="button" className={BUTTON} disabled={busy || (changing && !reason.trim())} onClick={() => void run(() => setPromisedDate({ data: { orderId: job.orderId, part: 1, date: promised, reason } }))}>
            {changing ? say("lx.week.changePromised") : say("lx.week.setPromised")}
          </button>
        ) : null}
        {p?.promised && !changing ? <span className={`${GREEN} mb-3`}>{say("lx.otif.promised")}{p.setBy ? ` · ${p.setBy}` : ""}</span> : null}
      </div>
      {p?.proposalId ? (
        <p className="flex flex-wrap items-center gap-2 text-xs font-semibold">
          <span className="break-words">{say("lx.week.proposal", { date: fmtDate(p.proposedDate), who: p.proposedBy })}</span>
          <button type="button" className="min-h-9 rounded-lg bg-[#15324A] px-3 text-white disabled:opacity-50" disabled={busy}
            onClick={() => {
              // שינוי של מובטח קיים צריך סיבה (כמו קביעה ישירה)
              const why = p.promised && p.promised !== p.proposedDate ? reason.trim() || (window.prompt(say("lx.week.reasonAria")) ?? "").trim() : "";
              if (p.promised && p.promised !== p.proposedDate && !why) return;
              void run(() => decideLogixProposal({ data: { id: p.proposalId, approve: true, reason: why } }));
            }}>{say("lx.approvePromise")}</button>
          <button type="button" className={SMALL} disabled={busy}
            onClick={() => void run(() => decideLogixProposal({ data: { id: p.proposalId, approve: false, reason: "" } }))}>{say("lx.reject")}</button>
        </p>
      ) : null}
      {late ? <p className={RED}>{late}</p> : null}
    </div>
  );
}

function JobRow({ job, view, onChange, onError }: { job: WeekJob; view: WeekPlanView; onChange: () => Promise<void>; onError: (t: string) => void }) {
  const { t: say } = useT();
  const [day, setDay] = useState(job.plannedDay || view.from);
  const [saving, setSaving] = useState(false);
  const late = job.source === "production" ? say("wk.stillProd") : "";
  const afterDue = job.due < day ? say("wk.afterDue") : "";
  return (
    <li className={`${CARD} grid content-start ${job.plannedDay ? "" : "border-[#D9AD4B]"}`}>
      <div className={`flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3 ${job.plannedDay ? "bg-soft" : "bg-[#FBF5E6]/60"}`}>
        <div className="min-w-0 flex-1">
          <p className="break-words font-bold text-title">{job.customer}</p>
          <p className="text-xs text-muted">{say("wk.jobNo", { no: job.jobNo })}</p>
        </div>
        <div className="flex flex-wrap gap-1">
          <span className={job.source === "waiting" ? GREEN : GREY}>{job.source === "waiting" ? say("wk.waiting") : say("wk.inProd")}</span>
          {job.plannedDay ? null : <span className={AMBER}>{say("wk.none")}</span>}
        </div>
      </div>
      <div className="grid gap-3 p-4 text-sm">
        <div className="grid gap-0.5">
          <p className="break-words">{job.description}</p>
          <p className="flex flex-wrap gap-x-2 text-xs text-muted">
            <span className="tabular-nums">{say("wk.units", { n: job.qty.toLocaleString("he-IL") })}</span>
            <span>· {say("wk.due", { date: fmtDate(job.due) })}</span>
            {job.station ? <span className="break-words">· {say("wk.atStation", { station: job.station })}</span> : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select className={`${INPUT} flex-1 basis-36`} aria-label={say("wk.dayFor", { no: job.jobNo })} value={day} onChange={(e) => setDay(e.target.value)}>
            {job.plannedDay && !view.days.some((d) => d.day === job.plannedDay) ? (
              <option value={job.plannedDay}>{say("wk.outside", { day: dayLabel(say, job.plannedDay), date: fmtDate(job.plannedDay) })}</option>
            ) : null}
            {view.days.map((d) => (
              <option key={d.day} value={d.day}>
                {dayLabel(say, d.day)} {fmtDate(d.day)}
              </option>
            ))}
          </select>
          <select
            className={`${INPUT} flex-1 basis-36`}
            aria-label={say("wk.truckFor", { no: job.jobNo })}
            value={job.plannedDay === day ? job.plannedDevice : ""}
            disabled={saving}
            onChange={async (e) => {
              if (saving) return;
              setSaving(true);
              onError("");
              try {
                let r = await planJob({ data: { day, orderId: job.orderId, deviceId: e.target.value } });
                // LOGIX שלב 4: סידור שהנהג כבר קיבל, והמתג דולק — שואלים סיבה ושולחים שוב
                const reason = !r.ok && r.error === REASON_NEEDED ? window.prompt(say("lx.reasonNeededPrompt"))?.trim() : "";
                if (reason) r = await planJob({ data: { day, orderId: job.orderId, deviceId: e.target.value, reason } });
                if (!r.ok) {
                  onError(r.error);
                  return;
                }
                await onChange();
              } catch {
                onError(say("wk.saveFailed"));
              } finally {
                setSaving(false);
              }
            }}
          >
            <option value="">{say("wk.none")}</option>
            {view.devices.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
        </div>
        {saving || job.plannedDay || late || afterDue ? (
          <div className="flex flex-wrap gap-1.5">
            {saving ? <span role="status" className={GREY}>{say("wk.saving")}</span> : null}
            {job.plannedDay ? <span className={GREEN}>{say("wk.plannedFor", { day: dayLabel(say, job.plannedDay), date: fmtDate(job.plannedDay) })}</span> : null}
            {afterDue ? <span className={RED}>{afterDue}</span> : null}
            {late ? <span className={AMBER}>{late}</span> : null}
          </div>
        ) : null}
        {view.logix ? <PromiseFields job={job} plannedDay={job.plannedDay} onChange={onChange} onError={onError} /> : null}
      </div>
    </li>
  );
}

/** ספק חיצוני (P4): יעדים אצל ספק שעוד לא שובצו למשאית — יום ומשאית, ו"שבץ למשאית". העצירה נכנסת לסידור של היום */
function ExtWaiting({ group, view, onChange, onError }: { group: WeekExtWaiting; view: WeekPlanView; onChange: () => Promise<void>; onError: (t: string) => void }) {
  const { t: say } = useT();
  const [day, setDay] = useState(view.days[0]?.day ?? "");
  const [truck, setTruck] = useState("");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[]>(() => group.allocations.map((a) => a.id));
  const assign = async () => {
    setBusy(true);
    onError("");
    try {
      const r = await planExtShipment({ data: { partnerId: group.partnerId, day, deviceId: truck, allocationIds: picked } });
      if (!r.ok) onError(r.error);
      else await onChange();
    } catch {
      onError("השיבוץ נכשל.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="grid gap-2 rounded-xl border border-line p-3">
      <b className="text-title">{group.partnerName}</b>
      <div className="grid gap-1">
        {group.allocations.map((a) => (
          <label key={a.id} className="flex min-h-9 items-center gap-2 text-sm">
            <input type="checkbox" checked={picked.includes(a.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, a.id] : p.filter((x) => x !== a.id)))} />
            <span dir="ltr">{a.woNo}</span> · {a.qty.toLocaleString("he-IL")} יח׳ {a.scanned ? "· נסרק במחסן" : "· עוד לא נסרק"}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs font-semibold text-muted">
          יום
          <select className={INPUT} value={day} onChange={(e) => setDay(e.target.value)}>
            {view.days.map((d) => (
              <option key={d.day} value={d.day}>{dayLabel(say, d.day)} {fmtDate(d.day)}</option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted">
          משאית
          <select className={INPUT} value={truck} onChange={(e) => setTruck(e.target.value)}>
            <option value="">בחרו משאית</option>
            {view.devices.filter((d) => !d.carrier).map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
        </label>
        <button type="button" className={BUTTON} disabled={busy || !truck || !day || picked.length === 0} onClick={() => void assign()}>שבץ למשאית</button>
      </div>
    </li>
  );
}

type Truck = WeekPlanView["days"][number]["trucks"][number];

/** תוכן התא של משאית ביום: תעודות, משובצות מראש, עומס, מצב, וכפתור חישוב */
function TruckCell({ t, devName, day, busy, onOpen, onCompute }: { t: Truck; devName: string; day: string; busy: string; onOpen: () => void; onCompute: () => void }) {
  const { t: say } = useT();
  const tone = t.stale ? "border-late-ink/40 bg-[#FDEEEE]/60" : t.status === "approved" ? "border-ok-ink/30 bg-ok/50" : t.status ? "border-[#D9AD4B] bg-[#FBF5E6]/70" : "border-line bg-soft";
  return (
    <div className={`grid min-w-0 gap-1.5 rounded-xl border p-2 ${tone}`}>
      <button type="button" className="grid min-w-0 gap-0.5 text-start" onClick={onOpen} aria-label={say("wk.cellAria", { truck: devName, day: dayLabel(say, day), date: fmtDate(day) })}>
        <b className="text-base tabular-nums">{say("wk.notesN", { n: t.notes })}</b>
        {t.jobs.length ? <span className="block text-xs text-muted">{say("wk.preplanned", { n: t.jobs.length })}</span> : null}
        {t.jobs.map((j, index) => (
          <span key={`${j.orderId}:${index}`} className="block break-words text-xs text-muted">{say("wk.jobLabel", { label: j.label })}</span>
        ))}
        {t.ext.map((x) => (
          <span key={x.id} className="block break-words text-xs font-semibold text-[#7D5C12]">ספק חיצוני: {x.partnerName} · {x.pallets} משטחים{x.status === "delivered" ? " · נמסר" : x.status === "loaded" ? " · הועמס" : ""}</span>
        ))}
        {t.load ? (
          <span className={`block break-words text-xs font-semibold ${t.load.over ? "text-late-ink" : "text-muted"}`} title={say("lx.week.loadTitle")}>
            {say("lx.week.loadPallets", { n: t.load.pallets, capacity: t.load.capacity })}{t.load.trailer ? say("lx.week.withTrailer") : ""}
            {t.load.over ? (t.load.withTrailerFits ? say("lx.week.overTrailerFits") : say("lx.week.over")) : ""}
          </span>
        ) : null}
        {t.status ? (
          <span className="mt-0.5 flex flex-wrap gap-1">
            <span className={t.stale ? RED : t.status === "approved" ? GREEN : AMBER}>
              {t.stale ? say("lx.week.stale") : t.status === "approved" ? t.trip?.label ?? say("lx.week.approved") : say("lx.week.waitingApproval")}
              {t.endAt && !t.stale ? say("wk.end", { time: fmtTime(t.endAt) }) : ""}
            </span>
          </span>
        ) : null}
      </button>
      <button type="button" className={SMALL} disabled={busy !== ""} onClick={onCompute}>
        {busy === `${day}|${t.deviceId}` ? say("wk.computing") : say("wk.compute")}
      </button>
    </div>
  );
}

export function WeekPlanPanel({ onOpenDay }: { onOpenDay?: (day: string) => void } = {}) {
  const { t: say } = useT();
  const [from, setFrom] = useState(israelYmd());
  const [view, setView] = useState<WeekPlanView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [jobFilter, setJobFilter] = useState<"all" | "unassigned" | "late">("all");
  const [jobSearch, setJobSearch] = useState("");
  const [jobSort, setJobSort] = useState<"due" | "customer">("due");
  const currentWeek = useRef(from);
  const latestRequest = useRef(0);
  function showWeek(next: string) {
    if (next === currentWeek.current) return;
    currentWeek.current = next;
    latestRequest.current++;
    setView(null);
    setBusy("");
    setError("");
    setFrom(next);
  }
  const load = useCallback(async () => {
    if (currentWeek.current !== from) return;
    const request = ++latestRequest.current;
    try {
      const r = await weekPlanView({ data: { from } });
      if (request !== latestRequest.current) return;
      if (r.ok) setView(r.data);
      else setError(r.error);
    } catch {
      if (request === latestRequest.current) setError(say("wk.loadFailed"));
    }
  }, [from, say]);
  useEffect(() => {
    void load();
  }, [load]);
  const today = israelYmd();
  const query = jobSearch.trim().toLocaleLowerCase("he-IL");
  const visibleJobs = (view?.jobs.filter((job) => {
    const matchesStatus = jobFilter === "all" || (jobFilter === "unassigned" ? !job.plannedDay : Boolean(job.plannedDay && job.due < job.plannedDay));
    const matchesSearch = !query || [job.customer, String(job.jobNo), job.description].some((value) => value.toLocaleLowerCase("he-IL").includes(query));
    return matchesStatus && matchesSearch;
  }) ?? []).sort((a, b) => jobSort === "due"
    ? a.due.localeCompare(b.due) || a.customer.localeCompare(b.customer, "he")
    : a.customer.localeCompare(b.customer, "he") || a.due.localeCompare(b.due));
  const open = (day: string) => (onOpenDay ? onOpenDay(day) : window.location.assign(`/dispatch?day=${day}`));
  const compute = async (day: string, dev: { id: string; name: string }) => {
    setBusy(`${day}|${dev.id}`);
    setError("");
    try {
      const r = await computeDayPlan({ data: { day, deviceId: dev.id } });
      if (currentWeek.current !== from) return;
      if (!r.ok) setError(`${dayLabel(say, day)} ${fmtDate(day)}, ${dev.name}: ${r.error}`);
      await load();
    } catch {
      if (currentWeek.current === from) setError(say("wk.computeFailed"));
    } finally {
      if (currentWeek.current === from) setBusy("");
    }
  };
  const isActive = (t: Truck) => t.notes + t.jobs.length + t.ext.length > 0;
  return (
    <div className="grid min-w-0 gap-5">
      <div className="flex flex-wrap items-center gap-2">
        {from > today ? <button type="button" className={BUTTON} onClick={() => showWeek(addDaysYmd(from, -7))}>{say("wk.prevWeek")}</button> : null}
        <button type="button" className={from === today ? PICKED : BUTTON} onClick={() => showWeek(today)}>{say("wk.thisWeek")}</button>
        <button type="button" className={BUTTON} onClick={() => showWeek(addDaysYmd(from, 7))}>{say("wk.nextWeek")}</button>
        <span className="rounded-full bg-soft px-3 py-1 text-sm font-semibold tabular-nums text-muted">{say("wk.range", { from: fmtDate(from), to: fmtDate(addDaysYmd(from, 6)) })}</span>
      </div>
      {error ? <p className="break-words rounded-2xl border border-late-ink/40 bg-[#FDEEEE] p-3 font-semibold text-late-ink" role="alert">{error}</p> : null}
      {view === null && !error ? <p className="text-sm text-muted">{say("wk.loading")}</p> : null}
      {view === null && error ? <button type="button" className={`${BUTTON} justify-self-start`} onClick={() => { setError(""); void load(); }}>{say("wk.reload")}</button> : null}
      {view ? (
        <section className={CARD} aria-label={say("wk.snapshot")}>
          <div className={CARD_HEAD}>
            <h3 className="text-lg font-bold text-title">{say("wk.snapshot")}</h3>
            <span className="text-xs text-muted">{say("wk.snapshotHint")}</span>
          </div>
          <div className="grid gap-3 p-4">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {([
                [say("wk.unassigned"), view.jobs.filter((j) => !j.plannedDay).length, "amber"],
                [say("wk.lateCount"), view.jobs.filter((j) => j.plannedDay && j.due < j.plannedDay).length, "red"],
                [say("wk.truckDays"), view.days.reduce((sum, d) => sum + d.trucks.filter(isActive).length, 0), ""],
              ] as const).map(([label, n, tone]) => (
                <div key={label} className={`flex min-w-0 items-center justify-between gap-3 rounded-xl border p-3 ${n > 0 && tone === "red" ? "border-late-ink/30 bg-[#FDEEEE]/60" : n > 0 && tone === "amber" ? "border-[#D9AD4B]/60 bg-[#FBF5E6]/60" : "border-line bg-soft"}`}>
                  <p className="min-w-0 break-words text-xs font-semibold text-muted">{label}</p>
                  <p className="text-2xl font-bold tabular-nums text-title">{n}</p>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
              {view.days.map((d) => {
                const active = d.trucks.filter(isActive);
                const stale = active.filter((t) => t.stale).length;
                const unapproved = active.filter((t) => t.status !== "approved" || t.stale).length;
                const isToday = d.day === today;
                return (
                  <button key={d.day} type="button" onClick={() => open(d.day)}
                    className={`grid min-w-0 content-start gap-1 rounded-xl border p-3 text-start hover:bg-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action ${isToday ? "border-[#D9AD4B] bg-[#FBF5E6]/60" : "border-line bg-card"}`}
                    aria-label={say("wk.dayAria", { day: dayLabel(say, d.day), date: fmtDate(d.day), active: active.length, unapproved })}>
                    <span className="flex flex-wrap items-center justify-between gap-1">
                      <span className="text-sm font-bold text-title">{dayLabel(say, d.day)}</span>
                      {isToday ? <span className={AMBER}>{say("wk.today")}</span> : null}
                    </span>
                    <span className="text-xs tabular-nums text-muted">{fmtDate(d.day)}</span>
                    <span className="mt-1 text-sm font-semibold">{say("wk.trucksN", { n: active.length })}</span>
                    <span className="text-xs text-muted">{say("wk.notesN", { n: active.reduce((sum, t) => sum + t.notes, 0) })}</span>
                    {unapproved > 0 || stale > 0 ? (
                      <span className="mt-1 flex flex-wrap gap-1">
                        {unapproved > 0 ? <span className={AMBER}>{say("wk.needApproval", { n: unapproved })}</span> : null}
                        {stale > 0 ? <span className={RED}>{say("wk.toRecompute", { n: stale })}</span> : null}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      ) : null}
      {view && view.devices.length === 0 ? <p className="rounded-2xl border border-line bg-soft p-4 text-sm">{say("wk.noTrucks")}</p> : null}
      {view && view.devices.length > 0 ? (
        <section className={CARD} aria-label={say("wk.weekDays")}>
          {/* מסך רחב: טבלה, משאית בשורה ויום בעמודה. בלי רוחב מינימום — התאים נשברים */}
          <table className="hidden w-full table-fixed border-collapse text-sm lg:table">
            <thead>
              <tr className="bg-soft">
                <th className="w-[12%] border-b border-line p-3 text-start text-xs font-semibold text-muted">{say("wk.truck")}</th>
                {view.days.map((d) => (
                  <th key={d.day} scope="col" className={`border-b border-line p-3 text-start ${d.day === today ? "bg-[#FBF5E6]" : ""}`}>
                    <span className="block font-bold text-title">{dayLabel(say, d.day)}</span>
                    <span className="block text-xs font-normal tabular-nums text-muted">{fmtDate(d.day)}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.devices.map((dev) => (
                <tr key={dev.id}>
                  <th scope="row" className="break-words border-b border-line p-3 text-start align-top font-bold text-title">
                    {dev.name}
                    {dev.carrier ? <span className="block text-xs font-semibold text-muted">{say("lx.carrierNoTracking")}</span> : null}
                  </th>
                  {view.days.map((d) => {
                    const t = d.trucks.find((x) => x.deviceId === dev.id);
                    return (
                      <td key={d.day} className={`border-b border-line p-1.5 align-top ${d.day === today ? "bg-[#FBF5E6]/40" : ""}`}>
                        {!t || !isActive(t) ? (
                          <span className="block p-2 text-xs text-muted">—</span>
                        ) : (
                          <TruckCell t={t} devName={dev.name} day={d.day} busy={busy} onOpen={() => open(d.day)} onCompute={() => void compute(d.day, dev)} />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {/* טאבלט וטלפון: יום בכל כרטיס, משאית בכל שורה */}
          <ul className="grid gap-3 p-3 sm:grid-cols-2 lg:hidden">
            {view.days.map((d) => {
              const isToday = d.day === today;
              const active = view.devices.map((dev) => ({ dev, t: d.trucks.find((x) => x.deviceId === dev.id) })).filter((x) => x.t && isActive(x.t));
              return (
                <li key={d.day} className={`min-w-0 overflow-hidden rounded-xl border ${isToday ? "border-[#D9AD4B]" : "border-line"}`}>
                  <button type="button" onClick={() => open(d.day)} className={`flex w-full flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2 text-start ${isToday ? "bg-[#FBF5E6]" : "bg-soft"}`}>
                    <span className="font-bold text-title">{dayLabel(say, d.day)} <span className="text-xs font-normal tabular-nums text-muted">{fmtDate(d.day)}</span></span>
                    {isToday ? <span className={AMBER}>{say("wk.today")}</span> : null}
                  </button>
                  {active.length === 0 ? (
                    <p className="p-3 text-xs text-muted">{say("wk.empty")}</p>
                  ) : (
                    <div className="grid gap-2 p-2">
                      {active.map(({ dev, t }) => (
                        <div key={dev.id} className="grid min-w-0 gap-1">
                          <p className="break-words px-1 text-xs font-bold text-title">
                            {dev.name}
                            {dev.carrier ? <span className="font-semibold text-muted"> · {say("lx.carrierNoTracking")}</span> : null}
                          </p>
                          <TruckCell t={t!} devName={dev.name} day={d.day} busy={busy} onOpen={() => open(d.day)} onCompute={() => void compute(d.day, dev)} />
                        </div>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {view && view.extWaiting.length > 0 ? (
        <section className="grid gap-3 rounded-2xl border border-line bg-card p-4" aria-label="לספק חיצוני">
          <h3 className="text-lg font-bold text-title">לספק חיצוני: לשבץ למשאית</h3>
          <p className="text-sm text-muted">משטחים שנותבו לספק ועוד לא שובצו. העצירה אצל הספק נכנסת לסידור של היום והמשאית, כמו עצירת לקוח, בלי חתימה.</p>
          <ul className="grid gap-2 lg:grid-cols-2">
            {view.extWaiting.map((g) => (
              <ExtWaiting key={g.partnerId} group={g} view={view} onChange={load} onError={(message) => { if (currentWeek.current === from) setError(message); }} />
            ))}
          </ul>
        </section>
      ) : null}
      {view?.assignmentConflicts?.length ? <WeeklyAssignmentConflicts conflicts={view.assignmentConflicts} /> : null}
      {view ? (
        <section className={CARD} aria-label={say("wk.toPlan")}>
          <div className={CARD_HEAD}>
            <h3 className="min-w-0 break-words text-lg font-bold text-title">{say("wk.toPlanTitle")}</h3>
            <span className={GREY}>{view.jobs.length}</span>
          </div>
          <div className="grid gap-3 p-4">
            <div className="flex flex-wrap gap-2" role="group" aria-label={say("wk.filterAria")}>
              {([
                ["all", say("wk.fAll"), view.jobs.length],
                ["unassigned", say("wk.fUnassigned"), view.jobs.filter((j) => !j.plannedDay).length],
                ["late", say("wk.fLate"), view.jobs.filter((j) => Boolean(j.plannedDay && j.due < j.plannedDay)).length],
              ] as const).map(([key, label, count]) => (
                <button key={key} type="button" aria-pressed={jobFilter === key}
                  className={jobFilter === key ? PICKED : BUTTON} onClick={() => setJobFilter(key)}>
                  {label} ({count})
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid min-w-0 flex-1 basis-52 gap-1 text-xs font-semibold text-muted">
                {say("wk.searchLabel")}
                <input type="search" className={INPUT} value={jobSearch} onChange={(e) => setJobSearch(e.target.value)} placeholder={say("wk.searchPh")} />
              </label>
              <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
                {say("wk.sort")}
                <select className={INPUT} value={jobSort} onChange={(e) => setJobSort(e.target.value as "due" | "customer")}>
                  <option value="due">{say("wk.sortDue")}</option>
                  <option value="customer">{say("wk.sortCustomer")}</option>
                </select>
              </label>
              <span className="pb-3 text-xs text-muted" role="status">{say("wk.shown", { n: visibleJobs.length, total: view.jobs.length })}</span>
            </div>
            <p className="text-sm text-muted">{say("wk.explain")}</p>
            {visibleJobs.length === 0 ? <p className="rounded-xl bg-soft p-3 text-sm text-muted">{view.jobs.length === 0 ? say("wk.nothing") : say("wk.noMatch")}</p> : null}
            <ul className="grid gap-3 lg:grid-cols-2">
              {visibleJobs.map((j) => (
                <JobRow key={`${j.orderId}:${j.plannedDay}`} job={j} view={view} onChange={load} onError={(message) => { if (currentWeek.current === from) setError(message); }} />
              ))}
            </ul>
          </div>
        </section>
      ) : null}
    </div>
  );
}
