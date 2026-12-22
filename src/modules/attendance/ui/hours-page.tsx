import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { CalendarDays, ChevronLeft, ChevronRight, Download, FileSpreadsheet, Mail, MessageCircle, Plus, Printer } from "lucide-react";
import { BarButton, Note, Shell, TextInput } from "@/components/mes-ui";
import { useT, type MessageKey } from "@/lib/i18n";
import { addDaysYmd, fmtDate, fmtTime, israelYmd } from "@/lib/mes/rules/dates";
import {
  ackHoursAlert,
  addAttendancePunch,
  attendanceExportFile,
  exportAttendance,
  fixAttendancePunch,
  getHoursAlerts,
  getHoursDay,
  getHoursExports,
  getHoursMonth,
  getHoursMonthCsv,
  getHoursReportPdf,
  getHoursXlsx,
  getReportLog,
  getReportTargets,
  saveHoursAlertSettings,
  sendHoursReports,
  voidAttendancePunch,
} from "@/modules/attendance/api";
import type { AlertRowView, AlertView, DayRowView, ExportRow, HoursDay, HoursMonth, HoursSettings, PairView, PunchView } from "@/modules/attendance/server/hours.server";
import type { ExportResult } from "@/modules/attendance/server/attendance.server";
import { ackable, ALERT_KINDS, matchesWorker, workerLabel, type AlertKind, type DayStatus, type WorkerRef } from "@/modules/attendance/rules/alerts";
import type { Direction } from "@/modules/attendance/rules/punch";
import { pairSides } from "@/modules/attendance/rules/punch-lines";
import { lumenLine, type LumenServerState } from "@/modules/attendance/rules/lumen-fill";
import { idleStage, type IdleStage } from "@/modules/attendance/rules/idle";
import { authClient } from "@/lib/auth/client";
import type { ReportTarget, SendLogRow, SendResult } from "@/modules/attendance/server/report.server";
import { at2, downloadBase64, downloadText, fromIlFields, ilFields, printPdf, XLSX, type R } from "./shared";

/**
 * /hours — "ניהול שעות" (the owner 9.12.2026 via the CTO; owner and administration only; sketch "Main / Alerts / Worker / Export"):
 * the day (pairs, minutes, breaks, alert badges, counters, corrections), the alerts (counts per kind, the WhatsApp settings, a correction
 * for each), the worker's month (and the monthly summary CSV) and the export to Adkanit. One date picker (a month grid Sun–Sat, each day
 * coloured from the plant's data) and one worker search (name, employee or card number) on the day and the worker views.
 */

type View = "day" | "alerts" | "worker" | "export";
type Search = { view?: View; date?: string; month?: string; u?: string };

export function HoursPage() {
  const { t } = useT();
  const s = useRouterState({ select: (x) => x.location.search as Search });
  const navigate = useNavigate();
  const view: View = s.view ?? "day";
  const today = israelYmd(new Date());
  const date = s.date && /^\d{4}-\d{2}-\d{2}$/.test(s.date) ? s.date : today;
  const go = (next: Search) => void navigate({ to: "/hours", search: { ...s, ...next } as never });
  const [openCount, setOpenCount] = useState<number | null>(null);
  const tabs: [View, MessageKey][] = [
    ["day", "att.h.tabDay"],
    ["alerts", "att.h.tabAlerts"],
    ["worker", "att.h.tabWorker"],
    ["export", "att.export.title"],
  ];
  return (
    <Shell title={t("att.h.title")} backTo="/">
      <div className="mx-auto grid w-full max-w-[1240px] gap-4 p-3" data-testid="hours">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted">{t("att.h.sub")}</p>
          <nav className="flex flex-wrap gap-2" aria-label={t("att.h.title")}>
            {tabs.map(([id, key]) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id}
                onClick={() => go({ view: id })}
                className={`min-h-11 rounded-xl px-4 font-semibold ${view === id ? "bg-header text-card" : "border border-line bg-card"}`}
              >
                {t(key)}
                {id === "alerts" && openCount ? <span className="ms-1 rounded-full bg-hold-ink px-2 text-xs text-card">{openCount}</span> : null}
              </button>
            ))}
          </nav>
        </div>
        {view === "day" ? <DayView date={date} today={today} onDate={(d) => go({ date: d })} onWorker={(u) => go({ view: "worker", u, month: date.slice(0, 7) })} onOpen={setOpenCount} /> : null}
        {view === "alerts" ? <AlertsView today={today} onOpen={setOpenCount} onDay={(d) => go({ view: "day", date: d })} /> : null}
        {view === "worker" ? <WorkerView month={s.month && /^\d{4}-\d{2}$/.test(s.month) ? s.month : date.slice(0, 7)} userId={s.u ?? ""} today={today} onPick={(u) => go({ u })} onMonth={(m) => go({ month: m })} onDay={(d) => go({ view: "day", date: d })} /> : null}
        {view === "export" ? <ExportView today={today} /> : null}
      </div>
      <StayPrompt onLeave={() => void navigate({ to: "/" })} />
    </Shell>
  );
}

// ---------------------------------------------------------------- shared pieces

const DOW: MessageKey[] = ["att.h.dow0", "att.h.dow1", "att.h.dow2", "att.h.dow3", "att.h.dow4", "att.h.dow5", "att.h.dow6"];
const dowOf = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay();

function useAct(after: () => Promise<void>) {
  const { server } = useT();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  async function act<T>(fn: () => Promise<R<T>>, ok?: (d: T) => void) {
    setBusy(true);
    setNote("");
    try {
      const r = await fn();
      if (!r.ok) return setNote(server(r.error));
      ok?.(r.data);
      await after();
    } finally {
      setBusy(false);
    }
  }
  return { busy, note, setNote, act };
}

/** the calendar button + today + previous / next, and the month grid (Sun–Sat) coloured by the plant's days */
export function DatePicker({ value, today, mode, onPick }: { value: string; today: string; mode: "day" | "month"; onPick: (ymd: string) => void }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(value.slice(0, 7));
  const [statuses, setStatuses] = useState<Record<string, DayStatus>>({});
  useEffect(() => setMonth(value.slice(0, 7)), [value]);
  useEffect(() => {
    if (!open && mode === "day") return;
    void getHoursMonth({ data: { month, userId: "" } }).then((r) => r.ok && setStatuses(r.data.statuses));
  }, [open, month, mode]);
  const shift = (m: string, n: number) => {
    const [y, mm] = m.split("-").map(Number);
    const d = new Date(Date.UTC(y!, mm! - 1 + n, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  };
  const first = `${month}-01`;
  const lead = dowOf(first);
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const cells = [...Array(lead).fill(""), ...Array.from({ length: last }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`)];
  const label = mode === "day" ? `${t(DOW[dowOf(value)]!)} ${fmtDate(value)}` : t("att.h.monthOf", { m: month.slice(5, 7), y: month.slice(0, 4) });
  const step = (n: number) => (mode === "day" ? onPick(addDaysYmd(value, n)) : onPick(`${shift(month, n)}-01`));
  const tone = (d: string) => {
    const st = statuses[d] ?? "none";
    return st === "alert" ? "bg-hold text-hold-ink" : st === "ok" ? "bg-run text-run-ink" : "bg-paper text-muted";
  };
  const grid = (
    <section className="grid w-full max-w-sm gap-2 rounded-xl border border-line bg-card p-3" aria-label={t("att.h.calendar")} data-testid="att-calendar">
      <div className="flex items-center justify-between">
        <button type="button" aria-label={t("att.h.prevMonth")} className="size-11" onClick={() => setMonth(shift(month, -1))}>
          <ChevronRight className="mx-auto size-5" aria-hidden />
        </button>
        <b>{t("att.h.monthOf", { m: month.slice(5, 7), y: month.slice(0, 4) })}</b>
        <button type="button" aria-label={t("att.h.nextMonth")} className="size-11" onClick={() => setMonth(shift(month, 1))}>
          <ChevronLeft className="mx-auto size-5" aria-hidden />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-xs text-muted">
        {DOW.map((k) => (
          <div key={k}>{t(k).slice(0, 1)}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((d, i) =>
          d ? (
            <button
              key={d}
              type="button"
              data-status={statuses[d] ?? "none"}
              aria-label={fmtDate(d)}
              aria-current={d === value ? "date" : undefined}
              onClick={() => {
                onPick(d);
                setOpen(false);
              }}
              className={`h-10 rounded-lg text-sm ${tone(d)} ${d === value ? "ring-2 ring-action font-bold" : ""} ${d === today ? "underline" : ""}`}
            >
              {Number(d.slice(8, 10))}
            </button>
          ) : (
            <span key={`x${i}`} />
          ),
        )}
      </div>
      <p className="flex flex-wrap gap-3 text-xs text-muted">
        <span className="rounded bg-hold px-1 text-hold-ink">{t("att.h.legendAlert")}</span>
        <span className="rounded bg-run px-1 text-run-ink">{t("att.h.legendOk")}</span>
        <span className="rounded bg-paper px-1">{t("att.h.legendNone")}</span>
      </p>
    </section>
  );
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-label={t(mode === "day" ? "att.h.prevDay" : "att.h.prevMonth")} className="grid size-11 place-items-center rounded-lg border border-line bg-card" onClick={() => step(-1)}>
          <ChevronRight className="size-5" aria-hidden />
        </button>
        {mode === "day" ? (
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex h-11 items-center gap-2 rounded-lg border-2 border-action bg-card px-3 font-bold" data-testid="att-date">
            <CalendarDays className="size-5" aria-hidden />
            {label}
          </button>
        ) : (
          <b className="px-2" data-testid="att-month">
            {label}
          </b>
        )}
        <button type="button" className="h-11 rounded-lg border border-line bg-card px-3" onClick={() => onPick(today)}>
          {t("att.today")}
        </button>
        <button type="button" aria-label={t(mode === "day" ? "att.h.nextDay" : "att.h.nextMonth")} className="grid size-11 place-items-center rounded-lg border border-line bg-card" onClick={() => step(1)}>
          <ChevronLeft className="size-5" aria-hidden />
        </button>
      </div>
      {open || mode === "month" ? grid : null}
    </div>
  );
}

/** a combobox: pick from the list or type a name, employee number or card number */
function WorkerSearch({ workers, value, onChange, onPick }: { workers: WorkerRef[]; value: string; onChange: (q: string) => void; onPick?: (userId: string) => void }) {
  const { t } = useT();
  return (
    <>
      <input
        type="search"
        list="att-workers"
        value={value}
        placeholder={t("att.h.search")}
        aria-label={t("att.h.search")}
        className="h-11 min-w-64 rounded-lg border border-line bg-card px-3"
        data-testid="att-search"
        onChange={(e) => {
          const v = e.target.value;
          onChange(v);
          const hit = workers.find((w) => workerLabel(w) === v);
          if (hit && onPick) onPick(hit.userId);
        }}
      />
      <datalist id="att-workers">
        {workers.map((w) => (
          <option key={w.userId} value={workerLabel(w)} />
        ))}
      </datalist>
    </>
  );
}

function AlertBadge({ a }: { a: { kind: AlertKind; acked: boolean } }) {
  const { t } = useT();
  return <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${a.acked ? "bg-paper text-muted line-through" : "bg-hold text-hold-ink"}`}>{t(`att.alert.${a.kind}` as MessageKey)}</span>;
}

const timeOr = (iso: string, open: boolean, t: (k: MessageKey) => string) => (iso ? fmtTime(iso) : open ? t("att.inside") : "—");

// ---------------------------------------------------------------- the day

function DayView({ date, today, onDate, onWorker, onOpen }: { date: string; today: string; onDate: (d: string) => void; onWorker: (u: string) => void; onOpen: (n: number) => void }) {
  const { t, server } = useT();
  const [view, setView] = useState<HoursDay | null>(null);
  const [q, setQ] = useState("");
  const [onlyAlerts, setOnlyAlerts] = useState(false);
  const [adding, setAdding] = useState(false);
  const load = async () => {
    const r = await getHoursDay({ data: { date } });
    if (r.ok) {
      setView(r.data);
      onOpen(r.data.counts.open);
    } else setNote(server(r.error));
  };
  const { busy, note, setNote, act } = useAct(load);
  useEffect(() => void load(), [date]);
  const rows = (view?.rows ?? []).filter((r) => matchesWorker(r, q) && (!onlyAlerts || r.alerts.some((a) => !a.acked)));
  return (
    <div className="grid gap-3" data-testid="att-day-view">
      <div className="flex flex-wrap items-start gap-2">
        <DatePicker value={date} today={today} mode="day" onPick={onDate} />
        {view ? <WorkerSearch workers={view.workers} value={q} onChange={setQ} /> : null}
        <label className="flex h-11 items-center gap-2 text-sm">
          <input type="checkbox" className="size-5" checked={onlyAlerts} onChange={(e) => setOnlyAlerts(e.target.checked)} />
          {t("att.h.onlyAlerts")}
        </label>
        <button type="button" onClick={() => setAdding(!adding)} className="ms-auto inline-flex h-11 items-center gap-1 rounded-lg border border-dashed border-action px-3 font-semibold text-action-ink">
          <Plus className="size-4" aria-hidden />
          {t("att.add.title")}
        </button>
      </div>
      <Note text={note} />
      {adding && view ? <AddPunch workers={view.workers} date={date} busy={busy} onSave={(d) => act(() => addAttendancePunch({ data: d }), () => setAdding(false))} /> : null}
      {view ? (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {(
              [
                ["att.h.cInside", view.counts.inside],
                ["att.h.cLeft", view.counts.left],
                ["att.h.cNone", view.counts.none],
                ["att.h.cOpen", view.counts.open],
                ["att.h.cHours", view.counts.minutes],
              ] as [MessageKey, number | string][]
            ).map(([k, v]) => (
              <div key={k} className={`rounded-xl bg-card p-3 ${k === "att.h.cOpen" && Number(v) ? "border-2 border-hold-ink" : ""}`}>
                <div className="text-xs text-muted">{t(k)}</div>
                <div className="text-2xl font-extrabold">{v}</div>
              </div>
            ))}
          </div>
          <section className="overflow-x-auto rounded-xl bg-card">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="bg-paper text-muted">
                <tr>
                  <th className="p-2 text-start">{t("att.worker")}</th>
                  <th className="p-2 text-start">{t("att.cardNo")}</th>
                  <th className="p-2 text-start">{t("att.h.pairs")}</th>
                  <th className="p-2 text-start">{t("att.h.worked")}</th>
                  <th className="p-2 text-start">{t("att.h.breaks")}</th>
                  <th className="p-2 text-start">{t("att.h.tabAlerts")}</th>
                  <th className="p-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <DayRow key={r.userId} r={r} date={date} punches={view.punches} busy={busy} act={act} onOpen={() => onWorker(r.userId)} />
                ))}
              </tbody>
            </table>
            {!rows.length ? <p className="p-3 text-muted">{t("att.noWorkers")}</p> : null}
          </section>
          {view.plantAlerts.length ? (
            <div className="flex flex-wrap gap-2 text-sm">
              {view.plantAlerts.map((a) => (
                <AlertBadge key={a.key} a={a} />
              ))}
            </div>
          ) : null}
          <p className="text-xs text-muted">{t("att.h.footnote")}</p>
        </>
      ) : (
        <p className="text-muted">{t("att.loading")}</p>
      )}
    </div>
  );
}

/** "להישאר מחובר?" after 4 quiet minutes; no answer within a minute = the page leaves (rules/idle) */
function StayPrompt({ onLeave }: { onLeave: () => void }) {
  const { t } = useT();
  const [last, setLast] = useState(() => Date.now());
  const [stage, setStage] = useState<IdleStage>({ stage: "active" });
  useEffect(() => {
    const touch = () => setLast((prev) => (idleStage(prev, Date.now()).stage === "active" ? Date.now() : prev));
    const events = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, touch, { passive: true });
    return () => {
      for (const e of events) window.removeEventListener(e, touch);
    };
  }, []);
  useEffect(() => {
    const tick = () => setStage(idleStage(last, Date.now()));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [last]);
  useEffect(() => {
    if (stage.stage === "exit") onLeave();
  }, [stage.stage]);
  if (stage.stage !== "warn") return null;
  const stay = () => {
    setLast(Date.now());
    // the session is read again from the server, so its cookie is renewed with the answer
    void authClient.getSession({ query: { disableCookieCache: true } }).catch(() => undefined);
  };
  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" data-testid="att-stay">
      <section role="alertdialog" aria-modal="true" aria-labelledby="att-stay-title" className="grid w-full max-w-sm gap-3 rounded-xl border border-line bg-card p-4 shadow-lg">
        <h2 id="att-stay-title" className="text-lg font-extrabold">
          {t("att.idle.title")}
        </h2>
        <p>{t("att.idle.body", { n: stage.secondsLeft })}</p>
        <div className="flex gap-2">
          <BarButton onClick={stay}>
            {t("att.idle.stay")}
          </BarButton>
          <BarButton tone="ghost" onClick={onLeave}>
            {t("att.idle.leave")}
          </BarButton>
        </div>
      </section>
    </div>
  );
}

/**
 * One worker's day. A pair ("08:00 → 16:15") is a button (the owner 16.12.2026: "תיקון יהיה בלחיצה על ההחתמה הספציפית של העובד באותו היום,
 * יקפיץ חלונית לתיקון"): it opens PairFix for that pair. The day's full list under the table is gone.
 */
function DayRow({ r, date, punches, busy, act, onOpen }: { r: DayRowView; date: string; punches: PunchView[]; busy: boolean; act: ReturnType<typeof useAct>["act"]; onOpen: () => void }) {
  const { t } = useT();
  const [open, setOpen] = useState<PairView | null>(null);
  return (
    <tr className="border-t border-line align-top" data-testid="att-day-row" data-user={r.userId}>
      <td className="p-2 font-semibold">{r.name}</td>
      <td className="p-2" dir="ltr">
        {r.cardNo ?? <span className="text-hold-ink">{t("att.noNumber")}</span>}
      </td>
      <td className="p-2">
        <div className="flex flex-wrap gap-1" dir="ltr">
          {r.pairs.map((p, i) => (
            <button
              key={i}
              type="button"
              data-testid="att-pair"
              aria-label={t("att.pair.fixTitle")}
              title={`${t("att.pair.fixTitle")}${p.minutes !== null ? ` · ${Math.floor(p.minutes / 60)}:${String(p.minutes % 60).padStart(2, "0")}` : ""}`}
              onClick={() => setOpen(p)}
              className={`cursor-pointer rounded-md border px-2 py-0.5 underline-offset-2 hover:underline ${!p.in || (!p.out && !p.open) ? "border-hold-ink/40 bg-hold" : p.open ? "border-action bg-action-tint" : "border-run-ink/30 bg-run"}`}
            >
              {timeOr(p.in, false, t)}
              {p.signs.length ? " ⚑" : ""} → {timeOr(p.out, p.open, t)}
            </button>
          ))}
        </div>
        {open ? <PairFix name={r.name} userId={r.userId} pair={open} date={date} punches={punches} busy={busy} act={act} onClose={() => setOpen(null)} /> : null}
      </td>
      <td className="p-2 font-bold">{r.worked || "—"}</td>
      <td className="p-2 text-muted">{r.breaks || "—"}</td>
      <td className="p-2">
        <div className="flex flex-wrap gap-1">
          {r.alerts.map((a) => (
            <AlertBadge key={a.key} a={a} />
          ))}
        </div>
      </td>
      <td className="p-2">
        <button type="button" className="font-semibold text-action-ink underline" onClick={onOpen}>
          {t("att.h.open")}
        </button>
      </td>
    </tr>
  );
}

/** the popup of one pair: its entry and its exit, each fixed in place (time, direction, mark deleted) or added when missing */
function PairFix({ name, userId, pair, date, punches, busy, act, onClose }: { name: string; userId: string; pair: PairView; date: string; punches: PunchView[]; busy: boolean; act: ReturnType<typeof useAct>["act"]; onClose: () => void }) {
  const { t } = useT();
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []);
  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4 text-start" data-testid="att-pair-fix" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="att-pair-fix-title" className="grid max-h-[90vh] w-full max-w-2xl gap-3 overflow-y-auto rounded-xl border border-line bg-card p-4 shadow-lg" dir="rtl">
        <div className="flex items-start justify-between gap-2">
          <h2 id="att-pair-fix-title" className="text-lg font-extrabold">
            {t("att.pair.title", { name, date: fmtDate(date) })}
          </h2>
          <BarButton tone="ghost" onClick={onClose}>
            {t("att.pair.close")}
          </BarButton>
        </div>
        <p className="text-sm text-muted">{t("att.pair.hint")}</p>
        {pairSides(pair, date).map((side) => {
          const punch = "fix" in side ? punches.find((p) => p.id === side.fix) : undefined;
          return (
            <div key={side.direction} className="grid gap-1 rounded-lg border border-line p-2" data-testid={`att-pair-${side.direction}`}>
              <div className="flex flex-wrap items-center gap-2 font-bold">
                {t(side.direction === "in" ? "att.in" : "att.out")}
                {punch ? <PunchInfo p={punch} /> : <span className="font-normal text-hold-ink">{t(side.direction === "in" ? "att.line.noIn" : "att.line.none")}</span>}
              </div>
              {punch ? (
                <FixPunch punch={punch} busy={busy} act={act} onDone={onClose} />
              ) : "add" in side ? (
                <AddPunch
                  workers={[{ userId, name, empNo: null, cardNo: null }]}
                  date={date}
                  busy={busy}
                  preset={{ userId, direction: side.direction, at: side.add }}
                  onSave={(d) => void act(() => addAttendancePunch({ data: d }), onClose)}
                />
              ) : null}
            </div>
          );
        })}
        {/* the owner 16.12: a manual punch can always be added, even when the day already has punches (two or more) */}
        <details className="rounded-lg border border-dashed border-action p-2" data-testid="att-pair-extra">
          <summary className="cursor-pointer font-semibold text-action-ink">{t("att.pair.addMore")}</summary>
          <AddPunch
            workers={[{ userId, name, empNo: null, cardNo: null }]}
            date={date}
            busy={busy}
            preset={{ userId, direction: "in", at: pair.out || pair.in || `${date}T09:00:00+02:00` }}
            onSave={(d) => void act(() => addAttendancePunch({ data: d }), onClose)}
          />
        </details>
      </section>
    </div>
  );
}

function AddPunch({ workers, date, busy, onSave, preset }: { workers: WorkerRef[]; date: string; busy: boolean; onSave: (d: { userId: string; at: string; direction: Direction; reason: string }) => void; preset?: { userId: string; direction: Direction; at: string } }) {
  const { t } = useT();
  const [userId, setUserId] = useState(preset?.userId ?? "");
  const [when, setWhen] = useState(ilFields(preset?.at || (date === israelYmd(new Date()) ? "" : `${date}T09:00:00+02:00`)));
  const [direction, setDirection] = useState<Direction>(preset?.direction ?? "in");
  const [reason, setReason] = useState("");
  return (
    <section className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-card p-3" data-testid="att-add">
      {!preset ? (
        <label className="grid gap-1 text-sm">
          {t("att.worker")}
          <select className="h-11 rounded-lg border border-line bg-card px-2" value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">—</option>
            {workers.map((w) => (
              <option key={w.userId} value={w.userId}>
                {workerLabel(w)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <DirectionPick value={direction} onChange={setDirection} />
      <WhenFields value={when} onChange={setWhen} />
      <label className="grid min-w-56 flex-1 gap-1 text-sm">
        {t("att.reason")}
        <TextInput value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("att.reasonHint")} />
      </label>
      <BarButton disabled={busy || !userId} onClick={() => onSave({ userId, at: fromIlFields(when), direction, reason })}>
        <Plus className="size-4" aria-hidden />
        {t("att.add.go")}
      </BarButton>
    </section>
  );
}

/** the date DD/MM/YYYY and the 24-hour time, Israel time (the owner 16.12.2026): the browser's own field showed 12/16/2026, 10:45 AM */
function WhenFields({ value, onChange }: { value: { date: string; time: string }; onChange: (v: { date: string; time: string }) => void }) {
  const { t } = useT();
  const bad = !fromIlFields(value);
  return (
    <div className="grid gap-1 text-sm">
      <div className="flex gap-2">
        <label className="grid w-36 gap-1">
          {t("att.when.date")}
          <TextInput dir="ltr" inputMode="numeric" placeholder="DD/MM/YYYY" value={value.date} onChange={(e) => onChange({ ...value, date: e.target.value })} data-testid="att-when-date" />
        </label>
        <label className="grid w-24 gap-1">
          {t("att.time")}
          <TextInput dir="ltr" inputMode="numeric" placeholder="HH:MM" value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value })} data-testid="att-when-time" />
        </label>
      </div>
      {bad ? <span className="text-hold-ink">{t("att.when.bad")}</span> : null}
    </div>
  );
}

function DirectionPick({ value, onChange }: { value: Direction; onChange: (d: Direction) => void }) {
  const { t } = useT();
  return (
    <div className="flex gap-1" role="group">
      {(["in", "out"] as const).map((d) => (
        <button key={d} type="button" aria-pressed={value === d} onClick={() => onChange(d)} className={`h-11 rounded-lg px-3 font-semibold ${value === d ? "bg-header text-card" : "border border-line bg-card"}`}>
          {t(d === "in" ? "att.in" : "att.out")}
        </button>
      ))}
    </div>
  );
}

/** what a punch is: the time, how it was punched, the earlier value of a fix, the reason, exported */
function PunchInfo({ p }: { p: PunchView }) {
  const { t } = useT();
  return (
    <span className="flex flex-wrap items-center gap-2 rounded-md bg-paper px-2 py-0.5 font-normal" data-testid="att-punch" data-direction={p.direction}>
      <span className="font-mono">{at2(p.at)}</span>
      <span className="text-muted">{p.source === "qr" ? t("att.line.qr") : t("att.src.manual")}</span>
      {p.fixed ? <span className="text-risk-ink">{t("att.fixed", { orig: `${t(p.origDirection === "in" ? "att.in" : "att.out")} ${at2(p.origAt)}` })}</span> : null}
      {p.exported ? <span className="text-muted">{t("att.exported")}</span> : null}
      {p.reason ? <span className="text-muted">· {p.reason}</span> : null}
    </span>
  );
}

function FixPunch({ punch, busy, act, onDone }: { punch: { id: string; at: string; direction: Direction }; busy: boolean; act: ReturnType<typeof useAct>["act"]; onDone: () => void }) {
  const { t } = useT();
  const [when, setWhen] = useState(ilFields(punch.at));
  const [direction, setDirection] = useState<Direction>(punch.direction);
  const [reason, setReason] = useState("");
  return (
    <div className="flex flex-wrap items-end gap-2 border-t border-line pt-2">
      <DirectionPick value={direction} onChange={setDirection} />
      <WhenFields value={when} onChange={setWhen} />
      <label className="grid min-w-56 flex-1 gap-1 text-sm">
        {t("att.reason")}
        <TextInput value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("att.reasonHint")} />
      </label>
      <BarButton disabled={busy} onClick={() => void act(() => fixAttendancePunch({ data: { eventId: punch.id, at: fromIlFields(when), direction, reason } }), onDone)}>
        {t("att.save")}
      </BarButton>
      <BarButton tone="ghost" disabled={busy} onClick={() => void act(() => voidAttendancePunch({ data: { eventId: punch.id, reason } }), onDone)}>
        {t("att.void")}
      </BarButton>
    </div>
  );
}

// ---------------------------------------------------------------- the alerts

type AlertsData = { from: string; to: string; counts: Record<AlertKind, number>; alerts: AlertRowView[]; settings: HoursSettings; lumen: LumenServerState[] };

function AlertsView({ today, onOpen, onDay }: { today: string; onOpen: (n: number) => void; onDay: (d: string) => void }) {
  const { t, server } = useT();
  const [data, setData] = useState<AlertsData | null>(null);
  const [showAcked, setShowAcked] = useState(false);
  const load = async () => {
    const r = await getHoursAlerts({ data: { from: "", to: today } });
    if (r.ok) {
      setData(r.data);
      onOpen(r.data.alerts.filter((a) => !a.acked).length);
    } else setNote(server(r.error));
  };
  const { busy, note, setNote, act } = useAct(load);
  useEffect(() => void load(), []);
  if (!data) return <p className="text-muted">{t("att.loading")}</p>;
  const shown = data.alerts.filter((a) => showAcked || !a.acked);
  return (
    <div className="grid gap-3" data-testid="att-alerts-view">
      <h2 className="text-xl font-extrabold">{t("att.h.openTitle", { n: data.alerts.filter((a) => !a.acked).length, from: fmtDate(data.from), to: fmtDate(data.to) })}</h2>
      <div className="flex flex-wrap gap-2">
        {ALERT_KINDS.map((k) => (
          <span key={k} className="rounded-lg border border-line bg-card px-3 py-1 text-sm" data-testid="att-kind-count">
            {t(`att.alert.${k}` as MessageKey)} <b>{data.counts[k]}</b>
          </span>
        ))}
      </div>
      <Note text={note} />
      <AlertSettingsCard settings={data.settings} lumen={data.lumen} busy={busy} onSave={(s) => act(() => saveHoursAlertSettings({ data: s }))} />
      <label className="flex w-fit items-center gap-2 text-sm">
        <input type="checkbox" className="size-5" checked={showAcked} onChange={(e) => setShowAcked(e.target.checked)} />
        {t("att.h.showAcked")}
      </label>
      <section className="overflow-x-auto rounded-xl bg-card">
        <table className="w-full min-w-[960px] text-sm">
          <thead className="bg-paper text-muted">
            <tr>
              <th className="p-2 text-start">{t("att.date")}</th>
              <th className="p-2 text-start">{t("att.worker")}</th>
              <th className="p-2 text-start">{t("att.h.kind")}</th>
              <th className="p-2 text-start">{t("att.h.when")}</th>
              <th className="p-2 text-start">{t("att.in")}</th>
              <th className="p-2 text-start">{t("att.out")}</th>
              <th className="p-2 text-start">{t("att.fix")}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((a) => (
              <AlertRow key={a.key} a={a} busy={busy} act={act} onDay={() => onDay(a.date)} />
            ))}
          </tbody>
        </table>
        {!shown.length ? <p className="p-3 text-muted">{t("att.h.noAlerts")}</p> : null}
      </section>
      <p className="text-sm text-muted">{t("att.h.alertsFoot")}</p>
    </div>
  );
}

/** the corrections an alert offers; "ביטול כפילות" is one click (its reason is written for the manager) */
function AlertRow({ a, busy, act, onDay }: { a: AlertRowView; busy: boolean; act: ReturnType<typeof useAct>["act"]; onDay: () => void }) {
  const { t } = useT();
  const [mode, setMode] = useState<"" | "ack" | "add" | "fixTime">("");
  const [reason, setReason] = useState("");
  const turn = (to: Direction) => act(() => fixAttendancePunch({ data: { eventId: a.eventId, at: a.at, direction: to, reason: reason || t("att.h.reasonTurn") } }));
  const actions: { key: MessageKey; run: () => void }[] = [];
  if (a.kind === "dupScan") actions.push({ key: "att.h.cancelDup", run: () => void act(() => voidAttendancePunch({ data: { eventId: a.eventId, reason: t("att.h.reasonDup") } })) });
  if (a.kind === "doubleIn") actions.push({ key: "att.h.turnOut", run: () => void turn("out") }, { key: "att.h.addOut", run: () => setMode("add") });
  if (a.kind === "doubleOut" || a.kind === "exitNoEntry") actions.push({ key: "att.h.addIn", run: () => setMode("add") }, { key: "att.h.turnIn", run: () => void turn("in") });
  if (a.kind === "missingExit") actions.push({ key: "att.h.addOut", run: () => setMode("add") });
  if (a.eventId && a.userId && a.kind !== "dupScan") actions.push({ key: "att.h.fixTime", run: () => setMode("fixTime") });
  if (ackable(a.kind) && !a.acked) actions.push({ key: "att.h.ack", run: () => setMode("ack") });
  return (
    <>
      <tr className="border-t border-line" data-testid="att-alert-row" data-kind={a.kind}>
        <td className="p-2">
          <button type="button" className="underline" onClick={onDay}>
            {fmtDate(a.date)}
          </button>
        </td>
        <td className="p-2 font-semibold">{a.name || "—"}</td>
        <td className="p-2">
          <AlertBadge a={a} />
        </td>
        <td className="p-2 text-muted">{a.at ? at2(a.at) : ""}</td>
        <td className="p-2 tabular-nums" data-testid="att-alert-in">
          {a.pairs.map((p, i) => (
            <div key={i}>{p.in ? fmtTime(p.in) : "—"}</div>
          ))}
        </td>
        <td className="p-2 tabular-nums" data-testid="att-alert-out">
          {a.pairs.map((p, i) => (
            <div key={i}>{p.out ? fmtTime(p.out) : "—"}</div>
          ))}
        </td>
        <td className="p-2">
          <div className="flex flex-wrap gap-1">
            {a.kind === "noCard" ? (
              <Link to="/manage" search={{ tab: "people" } as never} className="rounded-md border border-line px-2 py-1">
                {t("att.h.setCard")}
              </Link>
            ) : null}
            {actions.map((x) => (
              <button key={x.key} type="button" disabled={busy} onClick={x.run} className="rounded-md border border-header bg-header px-2 py-1 text-card disabled:opacity-50 [&:not(:first-child)]:bg-card [&:not(:first-child)]:text-ink">
                {t(x.key)}
              </button>
            ))}
          </div>
        </td>
      </tr>
      {mode ? (
        <tr>
          <td colSpan={7} className="p-2">
            {mode === "ack" ? (
              <div className="flex flex-wrap items-end gap-2">
                <label className="grid min-w-64 flex-1 gap-1 text-sm">
                  {t("att.reason")}
                  <TextInput value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("att.h.ackHint")} />
                </label>
                <span data-testid="att-ack-go">
                  <BarButton disabled={busy} onClick={() => void act(() => ackHoursAlert({ data: { key: a.key, reason } }), () => setMode(""))}>
                    {t("att.h.ack")}
                  </BarButton>
                </span>
              </div>
            ) : mode === "add" ? (
              <AddPunch
                workers={[{ userId: a.userId, name: a.name, empNo: null, cardNo: null }]}
                date={a.date}
                busy={busy}
                preset={{ userId: a.userId, direction: a.kind === "missingExit" || a.kind === "doubleIn" ? "out" : "in", at: a.at }}
                onSave={(d) => void act(() => addAttendancePunch({ data: d }), () => setMode(""))}
              />
            ) : (
              <FixPunch punch={{ id: a.eventId, at: a.at, direction: a.kind === "doubleOut" || a.kind === "exitNoEntry" ? "out" : "in" }} busy={busy} act={act} onDone={() => setMode("")} />
            )}
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** what each server's Lumen bridge last said: one line per server, or that no server runs it yet */
function LumenLines({ servers }: { servers: LumenServerState[] }) {
  const { t } = useT();
  const now = Date.now();
  if (!servers.length) return <p className="text-xs text-muted" data-testid="att-lumen-status">{t("att.h.lumenNone")}</p>;
  return (
    <ul className="grid gap-1 text-xs" data-testid="att-lumen-status">
      {servers.map((s) => {
        const l = lumenLine(s, now);
        const when = l.at ? `${fmtDate(israelYmd(new Date(l.at)))} ${fmtTime(l.at)}` : "—";
        return <li key={s.computer}>{t(l.key, { computer: s.computer, at: when, n: l.n, u: l.u, why: l.why })}</li>;
      })}
    </ul>
  );
}

function AlertSettingsCard({ settings, lumen, busy, onSave }: { settings: HoursSettings; lumen: LumenServerState[]; busy: boolean; onSave: (s: HoursSettings) => void }) {
  const { t } = useT();
  const [s, setS] = useState(settings);
  useEffect(() => setS(settings), [settings]);
  const set = <K extends keyof HoursSettings>(k: K, v: HoursSettings[K]) => setS({ ...s, [k]: v });
  const trig = (k: keyof HoursSettings["triggers"], label: MessageKey) => (
    <label key={k} className="flex items-center gap-2">
      <input type="checkbox" className="size-5" checked={s.triggers[k]} onChange={(e) => set("triggers", { ...s.triggers, [k]: e.target.checked })} />
      {t(label, { h: s.longShiftHours, at: s.noPunchBy })}
    </label>
  );
  return (
    <section className="grid gap-3 rounded-xl border-2 border-run-ink/50 bg-card p-3" data-testid="att-alert-settings">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <b className="text-lg">{t("att.h.waTitle")}</b>
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-5" checked={s.waEnabled} onChange={(e) => set("waEnabled", e.target.checked)} />
          {t("att.h.waOn")}
        </label>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="grid gap-1 text-sm">
          {t("att.h.waTarget")}
          <TextInput dir="ltr" value={s.waTarget} placeholder="120363000000000000@g.us" onChange={(e) => set("waTarget", e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          {t("att.h.longShift")}
          <TextInput type="number" min={4} max={24} value={String(s.longShiftHours)} onChange={(e) => set("longShiftHours", Number(e.target.value))} />
        </label>
        <label className="grid gap-1 text-sm">
          {t("att.h.waMode")}
          <select className="h-11 rounded-lg border border-line bg-card px-2" data-testid="att-wa-mode" value={s.waMode} onChange={(e) => set("waMode", e.target.value === "instant" ? "instant" : "daily")}>
            <option value="daily">{t("att.h.waModeDaily")}</option>
            <option value="instant">{t("att.h.waModeInstant")}</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          {t(s.waMode === "daily" ? "att.h.dailyAt" : "att.h.digestAt")}
          <TextInput type="time" value={s.digestAt} onChange={(e) => set("digestAt", e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          {t("att.h.noPunchBy")}
          <TextInput type="time" value={s.noPunchBy} onChange={(e) => set("noPunchBy", e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          {t("att.h.workFrom")}
          <TextInput type="time" value={s.workFrom} onChange={(e) => set("workFrom", e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          {t("att.h.workTo")}
          <TextInput type="time" value={s.workTo} onChange={(e) => set("workTo", e.target.value)} />
        </label>
      </div>
      <div className="flex flex-wrap gap-3 text-sm">
        {trig("long_shift", "att.h.trLong")}
        {trig("missing_exit", "att.h.trMissing")}
        {trig("no_punch", "att.h.trNoPunch")}
        {trig("double", "att.h.trDouble")}
        {trig("outside", "att.h.trOutside")}
        {trig("kiosk_offline", "att.h.trKiosk")}
      </div>
      <label className="flex w-fit items-center gap-2 text-sm" data-testid="att-auto-export">
        <input type="checkbox" className="size-5" checked={s.autoExport} onChange={(e) => set("autoExport", e.target.checked)} />
        {t("att.h.autoExport")}
      </label>
      <label className="flex w-fit items-center gap-2 text-sm" data-testid="att-lumen-live">
        <input type="checkbox" className="size-5" checked={s.lumenLive} onChange={(e) => set("lumenLive", e.target.checked)} />
        {t("att.h.lumenLive")}
      </label>
      <p className="text-xs text-muted">{t("att.h.lumenFoot")}</p>
      <LumenLines servers={lumen} />
      <p className="text-xs text-muted">{t("att.h.waFoot")}</p>
      <div>
        <BarButton disabled={busy} onClick={() => onSave(s)}>
          {t("att.save")}
        </BarButton>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the worker's month

function WorkerView({ month, userId, today, onPick, onMonth, onDay }: { month: string; userId: string; today: string; onPick: (u: string) => void; onMonth: (m: string) => void; onDay: (d: string) => void }) {
  const { t, server } = useT();
  const [data, setData] = useState<HoursMonth | null>(null);
  const [q, setQ] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    void getHoursMonth({ data: { month, userId } }).then((r) => (r.ok ? setData(r.data) : setNote(server(r.error))));
  }, [month, userId]);
  const me = data?.summary.find((x) => x.userId === userId) ?? null;
  const headers = useMemo(() => (["att.worker", "att.empNo", "att.cardNo", "att.h.days", "att.h.worked", "att.h.cOpen", "att.exported"] as MessageKey[]).map((k) => t(k)), [t]);
  async function csv() {
    const r = await getHoursMonthCsv({ data: { month, headers } });
    if (r.ok) downloadText(`hours-${month}.csv`, r.data, "text/csv");
    else setNote(server(r.error));
  }
  return (
    <div className="grid gap-3" data-testid="att-worker-view">
      <div className="flex flex-wrap items-start gap-2">
        <DatePicker value={`${month}-01`} today={today} mode="month" onPick={(d) => (d.slice(0, 7) === month && d !== `${month}-01` ? onDay(d) : onMonth(d.slice(0, 7)))} />
        <div className="grid gap-2">
          {data ? (
            <>
              <select aria-label={t("att.h.pickWorker")} className="h-11 rounded-lg border border-line bg-card px-2" value={userId} onChange={(e) => onPick(e.target.value)}>
                <option value="">{t("att.h.allWorkers")}</option>
                {data.workers.map((w) => (
                  <option key={w.userId} value={w.userId}>
                    {workerLabel(w)}
                  </option>
                ))}
              </select>
              <WorkerSearch workers={data.workers} value={q} onChange={setQ} onPick={onPick} />
            </>
          ) : null}
          <BarButton tone="ghost" onClick={() => void csv()}>
            <Download className="size-4" aria-hidden />
            {t("att.h.csv")}
          </BarButton>
        </div>
      </div>
      <Note text={note} />
      {data && me && data.worker ? (
        <>
          <h2 className="text-xl font-extrabold">{t("att.h.workerMonth", { name: me.name, m: month.slice(5, 7), y: month.slice(0, 4) })}</h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              [
                ["att.h.days", me.days],
                ["att.h.worked", me.minutes],
                ["att.h.cOpen", me.openAlerts],
                ["att.exported", `${me.exported} / ${me.punches}`],
              ] as [MessageKey, string | number][]
            ).map(([k, v]) => (
              <div key={k} className="rounded-xl bg-card p-3">
                <div className="text-xs text-muted">{t(k)}</div>
                <div className="text-2xl font-extrabold">{v}</div>
              </div>
            ))}
          </div>
          <ReportActions userId={userId} from={`${month}-01`} to={monthEnd(month)} />
          <section className="overflow-x-auto rounded-xl bg-card">
            <table className="w-full min-w-[700px] text-sm">
              <thead className="bg-paper text-muted">
                <tr>
                  <th className="p-2 text-start">{t("att.date")}</th>
                  <th className="p-2 text-start">{t("att.h.pairs")}</th>
                  <th className="p-2 text-start">{t("att.h.worked")}</th>
                  <th className="p-2 text-start">{t("att.h.breaks")}</th>
                  <th className="p-2 text-start">{t("att.h.tabAlerts")}</th>
                  <th className="p-2 text-start">{t("att.export.title")}</th>
                </tr>
              </thead>
              <tbody>
                {data.worker.days.map((d) => (
                  <tr key={d.date} className={`border-t border-line ${d.alerts.some((a) => !a.acked) ? "bg-hold/40" : ""}`} data-testid="att-month-day">
                    <td className="p-2">
                      <button type="button" className="underline" onClick={() => onDay(d.date)}>
                        {t(DOW[dowOf(d.date)]!)} {fmtDate(d.date)}
                      </button>
                    </td>
                    <td className="p-2" dir="ltr">
                      {d.pairs.map((p) => `${timeOr(p.in, false, t)} → ${timeOr(p.out, p.open, t)}`).join(" · ")}
                    </td>
                    <td className="p-2 font-bold">{d.worked || "—"}</td>
                    <td className="p-2">{d.breaks || "—"}</td>
                    <td className="p-2">
                      <div className="flex flex-wrap gap-1">
                        {d.alerts.map((a) => (
                          <AlertBadge key={a.key} a={a} />
                        ))}
                      </div>
                    </td>
                    <td className="p-2">{t(d.exported === "all" ? "att.h.expAll" : d.exported === "some" ? "att.h.expSome" : "att.h.expNone")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : data ? (
        <section className="overflow-x-auto rounded-xl bg-card" data-testid="att-month-summary">
          <table className="w-full min-w-[700px] text-sm">
            <thead className="bg-paper text-muted">
              <tr>
                {headers.map((h) => (
                  <th key={h} className="p-2 text-start">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.summary
                .filter((x) => matchesWorker(x, q))
                .map((x) => (
                  <tr key={x.userId} className="border-t border-line">
                    <td className="p-2">
                      <button type="button" className="font-semibold underline" onClick={() => onPick(x.userId)}>
                        {x.name}
                      </button>
                    </td>
                    <td className="p-2">{x.empNo ?? ""}</td>
                    <td className="p-2">{x.cardNo ?? ""}</td>
                    <td className="p-2">{x.days}</td>
                    <td className="p-2 font-bold">{x.minutes}</td>
                    <td className={`p-2 ${x.openAlerts ? "font-bold text-hold-ink" : ""}`}>{x.openAlerts}</td>
                    <td className="p-2">
                      {x.exported} / {x.punches}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </section>
      ) : (
        <p className="text-muted">{t("att.loading")}</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- the hours report: Excel, PDF, print, send (one worker or each)

const monthEnd = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(y!, m!, 0)).getUTCDate()).padStart(2, "0")}`;
};

type Pending = { channel: "whatsapp" | "email"; targets: ReportTarget[] };

/**
 * userId: the worker's page (that worker, the month); none: the export screen (the range; send = each worker their own report).
 * A send always passes the confirm panel, which shows where each report goes (masked) and who has nowhere to send
 */
function ReportActions({ userId, from, to }: { userId?: string; from: string; to: string }) {
  const { t, server } = useT();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [results, setResults] = useState<SendResult[] | null>(null);
  const [log, setLog] = useState<SendLogRow[]>([]);
  const loadLog = () => (userId ? void getReportLog({ data: { userId } }).then((r) => r.ok && setLog(r.data)) : undefined);
  useEffect(() => {
    setPending(null);
    setResults(null);
    loadLog();
  }, [userId, from, to]);
  async function run<T>(fn: () => Promise<R<T>>, ok: (v: T) => void) {
    setBusy(true);
    setNote("");
    try {
      const r = await fn();
      if (r.ok) ok(r.data);
      else setNote(server(r.error));
    } catch {
      setNote(t("att.err.network"));
    } finally {
      setBusy(false);
    }
  }
  const ask = (channel: "whatsapp" | "email") =>
    run(
      () => getReportTargets({ data: { userIds: userId ? [userId] : [], from, to, channel } }),
      (targets) => {
        setResults(null);
        setPending({ channel, targets });
      },
    );
  const send = (p: Pending) =>
    run(
      () => sendHoursReports({ data: { userIds: p.targets.filter((x) => x.dest).map((x) => x.userId), from, to, channel: p.channel } }),
      (r) => {
        setPending(null);
        setResults(r);
        loadLog();
      },
    );
  const ready = pending?.targets.filter((x) => x.dest) ?? [];
  return (
    <section className="grid gap-2 rounded-xl bg-card p-3" data-testid="att-report">
      <div className="flex flex-wrap gap-2">
        <BarButton tone="ghost" disabled={busy} data-testid="att-rep-xlsx" onClick={() => void run(() => getHoursXlsx({ data: { from, to, userId: userId ?? "" } }), (f) => downloadBase64(f.name, f.base64, XLSX))}>
          <FileSpreadsheet className="size-4" aria-hidden />
          {t("att.rep.xlsx")}
        </BarButton>
        {userId ? (
          <>
            <BarButton tone="ghost" disabled={busy} data-testid="att-rep-pdf" onClick={() => void run(() => getHoursReportPdf({ data: { from, to, userId, print: false } }), (f) => downloadBase64(f.name, f.base64, "application/pdf"))}>
              <Download className="size-4" aria-hidden />
              {t("att.rep.pdf")}
            </BarButton>
            <BarButton
              tone="ghost"
              disabled={busy}
              data-testid="att-rep-print"
              onClick={() =>
                void run(
                  () => getHoursReportPdf({ data: { from, to, userId, print: true } }),
                  (f) => {
                    printPdf(f.base64);
                    loadLog();
                  },
                )
              }
            >
              <Printer className="size-4" aria-hidden />
              {t("att.rep.print")}
            </BarButton>
          </>
        ) : null}
        <BarButton tone="ghost" disabled={busy} data-testid="att-rep-wa" onClick={() => void ask("whatsapp")}>
          <MessageCircle className="size-4" aria-hidden />
          {t(userId ? "att.rep.sendWa" : "att.rep.bulkWa")}
        </BarButton>
        <BarButton tone="ghost" disabled={busy} data-testid="att-rep-mail" onClick={() => void ask("email")}>
          <Mail className="size-4" aria-hidden />
          {t(userId ? "att.rep.sendMail" : "att.rep.bulkMail")}
        </BarButton>
      </div>
      {pending ? (
        <div className="grid gap-2 rounded-lg border border-action/60 p-3 text-sm" role="dialog" aria-label={t("att.rep.confirmTitle")} data-testid="att-rep-confirm">
          <b>{t(pending.channel === "whatsapp" ? "att.rep.confirmWa" : "att.rep.confirmMail", { from: fmtDate(from), to: fmtDate(to) })}</b>
          <ul className="grid gap-0.5">
            {pending.targets.map((x) => (
              <li key={x.userId} className={x.dest ? "" : "text-risk-ink"}>
                {x.name} — {x.dest ? <span dir="ltr">{x.dest}</span> : t("att.rep.noDest")}
              </li>
            ))}
            {!pending.targets.length ? <li className="text-muted">{t("att.rep.nobody")}</li> : null}
          </ul>
          <div className="flex flex-wrap gap-2">
            <BarButton disabled={busy || !ready.length} data-testid="att-rep-go" onClick={() => void send(pending)}>
              {t("att.rep.sendN", { n: ready.length })}
            </BarButton>
            <BarButton tone="ghost" disabled={busy} onClick={() => setPending(null)}>
              {t("att.rep.cancel")}
            </BarButton>
          </div>
        </div>
      ) : null}
      {results ? (
        <ul className="grid gap-0.5 text-sm" role="status" data-testid="att-rep-results">
          {results.map((x) => (
            <li key={x.userId} className={x.state === "sent" || x.state === "dry" ? "" : "text-hold-ink"}>
              {x.name} — {t(`att.rep.st.${x.state}` as MessageKey)} {x.dest ? <span dir="ltr">({x.dest})</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <Note text={note} />
      {log.length ? (
        <details className="text-xs text-muted" data-testid="att-rep-log">
          <summary className="cursor-pointer">{t("att.rep.log", { n: log.length })}</summary>
          <ul className="grid gap-0.5 pt-1">
            {log.map((x, i) => (
              <li key={i}>
                {at2(x.at)} · {t(`att.rep.ch.${x.channel}` as MessageKey)} {x.dest ? <span dir="ltr">{x.dest}</span> : null} · {t(`att.rep.ls.${x.status}` as MessageKey)} · {x.by} ·{" "}
                {fmtDate(x.from)}–{fmtDate(x.to)}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------- export to Adkanit

function ExportView({ today }: { today: string }) {
  const { t, server } = useT();
  const [from, setFrom] = useState(addDaysYmd(today, -7));
  const [to, setTo] = useState(addDaysYmd(today, -1));
  const [again, setAgain] = useState(false);
  const [anyway, setAnyway] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [batches, setBatches] = useState<ExportRow[]>([]);
  const load = async () => {
    const r = await getHoursExports();
    if (r.ok) setBatches(r.data);
    else setNote(server(r.error));
  };
  const { busy, note, setNote, act } = useAct(load);
  useEffect(() => void load(), []);
  return (
    <div className="grid gap-3" data-testid="att-export">
      <section className="grid gap-3 rounded-xl bg-card p-3">
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-sm">
            {t("att.from")}
            <TextInput type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">
            {t("att.to")}
            <TextInput type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        <p className="text-sm text-muted">{t("att.export.hint", { from: fmtDate(from), to: fmtDate(to) })}</p>
        <label className="flex w-fit items-center gap-2 text-sm">
          <input type="checkbox" className="size-5" checked={again} onChange={(e) => setAgain(e.target.checked)} />
          {t("att.export.again")}
        </label>
        {result?.blocked.length ? (
          <div className="grid gap-1 rounded-lg bg-hold p-3 text-sm text-hold-ink" role="alert" data-testid="att-export-blocked">
            <b>{t("att.h.blocked")}</b>
            <span>{result.blocked.map((b) => `${b.name} ${fmtDate(b.date)} (${b.kinds.map((k) => t(`att.alert.${k}` as MessageKey)).join(", ")})`).join(" · ")}</span>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="size-5" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} />
              {t("att.h.anyway")}
            </label>
          </div>
        ) : null}
        <div>
          <BarButton
            disabled={busy}
            onClick={() =>
              void act(
                () => exportAttendance({ data: { from, to, again, anyway } }),
                (r) => {
                  setResult(r);
                  if (r.lines) downloadText("adclock.dat", r.file, "application/octet-stream");
                },
              )
            }
          >
            <Download className="size-4" aria-hidden />
            {t("att.export.go")}
          </BarButton>
        </div>
        <Note text={note} />
        {result && result.lines ? (
          <div className="grid gap-1 text-sm" role="status" data-testid="att-export-result">
            <p className="font-semibold">{t("att.export.done", { n: result.lines })}</p>
            {result.missing.length ? <p className="text-hold-ink">{t("att.export.missing", { list: result.missing.map((x) => `${x.name} (${x.punches})`).join(", ") })}</p> : null}
            <pre className="max-h-48 overflow-auto rounded bg-paper p-2 font-mono text-xs" dir="ltr" data-testid="att-file">
              {result.file.replace(/\r\n/g, "↵\n")}
            </pre>
          </div>
        ) : null}
        <p className="text-xs text-muted">{t("att.h.exportFoot")}</p>
      </section>
      <ReportActions from={from} to={to} />
      {batches.length ? (
        <section className="grid gap-1 rounded-xl bg-card p-3 text-sm">
          {batches.map((x) => (
            <div key={x.id} className="flex flex-wrap items-center gap-2 border-t border-line pt-1 first:border-0">
              <b>{at2(x.at)}</b>
              <span>
                {fmtDate(x.from)} – {fmtDate(x.to)}
              </span>
              <span>{t("att.export.lines", { n: x.lines })}</span>
              {x.again ? <span className="text-risk-ink">{t("att.export.wasAgain")}</span> : null}
              <span className="text-muted">{x.by}</span>
              <button type="button" className="text-action-ink underline" onClick={() => void act(() => attendanceExportFile({ data: { id: x.id } }), (file) => downloadText("adclock.dat", file, "application/octet-stream"))}>
                {t("att.export.redownload")}
              </button>
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}
