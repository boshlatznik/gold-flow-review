/**
 * The hours of a day and its alerts ("חריגים"; the owner 9.12.2026 via the CTO: "כולל מספר כניסות ויציאות ביום אחד, כולל התראה על כניסה כפולה
 * או יציאה כפולה וכו׳"). Derived from the punches every time, never stored: a correction (fix the time, add the missing punch, mark one
 * deleted, turn in↔out) clears its alert by itself. Alerts that are only a sign are resolved by an acknowledgement with a reason.
 * - A worker may have several in/out pairs a day (a break, leaving and coming back). Pairs in order; each pair's minutes, the day's total
 *   worked and breaks. A shift that crosses midnight belongs to the day it started (an out within 16 h of an in of an earlier day).
 * Pure: the screens, the export and the WhatsApp tick share it.
 */
import { israelYmd, minuteInIsrael } from "@/lib/mes/rules/dates";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { DRIFT_WARN_S } from "./code";
import type { Direction } from "./punch";

export const ALERT_KINDS = [
  "doubleIn",
  "doubleOut",
  "dupScan",
  "missingExit",
  "longShift",
  "exitNoEntry",
  "shortPair",
  "outsideHours",
  "notWifi",
  "kioskDrift",
  "lumenPunch",
  "noCard",
  "noPunch",
  "kioskOffline",
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

/** an accidental double scan: the same type again within this */
export const DUP_SCAN_MIN = 2;
/** a pair shorter than this is an alert */
export const SHORT_PAIR_MIN = 5;
/** an out this soon after an in of an earlier day is that shift's end */
export const NIGHT_SHIFT_H = 16;
/** a live kiosk with no genuine scan for this long, in working hours on a working day */
export const KIOSK_SILENT_H = 2;
/** the incident of a silent kiosk: the screen and the weekly summary, not a WhatsApp (14.12.2026: "no scan" is not "device down") */
export const KIOSK_SILENT_SEVERITY = "normal" as const;
export const QUIET_FROM = "22:00";
export const QUIET_TO = "06:00";

export type AlertSettings = { longShiftHours: number; workFrom: string; workTo: string; noPunchBy: string };
export const DEFAULT_ALERT_SETTINGS: AlertSettings = { longShiftHours: 12, workFrom: "05:00", workTo: "22:00", noPunchBy: "08:00" };

export type APunch = { id: string; userId: string; at: Date; direction: Direction; plantWifi: boolean | null; driftS: number | null };
/** since: the worker's first GOLD FLOW punch (Israel date); before it a day with no punch is not an alert (they punched on Lumen) */
export type AWorker = { userId: string; name: string; cardNo: number | null; since?: string };
export type Pair = { inId: string | null; outId: string | null; in: Date | null; out: Date | null; minutes: number | null; open: boolean };
export type Alert = {
  key: string;
  kind: AlertKind;
  userId: string;
  date: string;
  /** the punch it is about (the later of two, for a double) */
  eventId: string;
  /** the other punch of a double */
  otherId: string;
  at: string;
  acked: boolean;
};
export type WorkerDay = { userId: string; date: string; pairs: Pair[]; workedMin: number; breakMin: number; punches: number; alerts: Alert[] };

export const alertKey = (kind: AlertKind, userId: string, date: string, eventId = "") => `${kind}:${userId}:${date}:${eventId}`;

/** resolved by an acknowledgement with a reason ("אישור"); a missing card is resolved by setting it */
export const ackable = (k: AlertKind) => k !== "noCard";
/** signs only (plan-v3: the network is never a block): shown and acknowledged, never holding back the export */
export const SIGN_KINDS: readonly AlertKind[] = ["notWifi", "kioskDrift", "outsideHours"];
/** keeps the day out of the Adkanit file until it is resolved (unless the manager exports the clean days anyway) */
export const blocksExport = (k: AlertKind) => !SIGN_KINDS.includes(k) && k !== "noCard" && k !== "noPunch" && k !== "lumenPunch" && k !== "kioskOffline";

const hm = (s: string) => {
  const [h, m] = s.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
const minutesBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 60_000);
export const isWorkday = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return isBusinessDay(new Date(y!, m! - 1, d!));
};
/** inside 22:00–06:00 Israel time */
export const inQuietHours = (now: Date) => {
  const m = minuteInIsrael(now);
  return m >= hm(QUIET_FROM) || m < hm(QUIET_TO);
};

/** every date from..to (YYYY-MM-DD), inclusive */
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T12:00:00Z`); israelYmd(d) <= to && out.length < 400; d = new Date(d.getTime() + 86400000)) out.push(israelYmd(d));
  return out;
}

/** the work day of each punch of one worker (sorted): an out within 16 h of an in of an earlier day belongs to that day */
export function workDates(sorted: readonly APunch[]): string[] {
  const out: string[] = [];
  sorted.forEach((p, i) => {
    const prev = sorted[i - 1];
    const own = israelYmd(p.at);
    if (p.direction === "out" && prev && prev.direction === "in" && out[i - 1]! < own && minutesBetween(prev.at, p.at) <= NIGHT_SHIFT_H * 60) out.push(out[i - 1]!);
    else out.push(own);
  });
  return out;
}

type Ctx = { settings: AlertSettings; now: Date; today: string };

/** one worker's days in from..to: pairs, minutes and alerts (acks not applied) */
export function workerDays(worker: AWorker, punches: readonly APunch[], from: string, to: string, ctx: Ctx): WorkerDay[] {
  const sorted = [...punches].filter((p) => p.userId === worker.userId).sort((a, b) => a.at.getTime() - b.at.getTime());
  const dates = workDates(sorted);
  const byDate = new Map<string, APunch[]>();
  sorted.forEach((p, i) => byDate.set(dates[i]!, [...(byDate.get(dates[i]!) ?? []), p]));
  const days: WorkerDay[] = [];
  for (const date of datesBetween(from, to)) {
    const list = byDate.get(date) ?? [];
    const alerts: Alert[] = [];
    const add = (kind: AlertKind, p?: APunch, other?: APunch) =>
      alerts.push({ key: alertKey(kind, worker.userId, date, p?.id ?? ""), kind, userId: worker.userId, date, eventId: p?.id ?? "", otherId: other?.id ?? "", at: p ? p.at.toISOString() : "", acked: false });
    const pairs: Pair[] = [];
    let pending: APunch | null = null;
    list.forEach((p, i) => {
      const prev = list[i - 1];
      const dup = prev && prev.direction === p.direction && minutesBetween(prev.at, p.at) <= DUP_SCAN_MIN;
      if (p.direction === "in") {
        if (pending) {
          pairs.push({ inId: pending.id, outId: null, in: pending.at, out: null, minutes: null, open: false });
          add(dup ? "dupScan" : "doubleIn", p, pending);
        }
        pending = p;
      } else if (pending) {
        const minutes = minutesBetween(pending.at, p.at);
        pairs.push({ inId: pending.id, outId: p.id, in: pending.at, out: p.at, minutes, open: false });
        if (minutes < SHORT_PAIR_MIN) add("shortPair", p, pending);
        if (minutes > ctx.settings.longShiftHours * 60) add("longShift", p, pending);
        pending = null;
      } else {
        pairs.push({ inId: null, outId: p.id, in: null, out: p.at, minutes: null, open: false });
        if (prev && prev.direction === "out") add(dup ? "dupScan" : "doubleOut", p, prev);
        else add("exitNoEntry", p);
      }
      const m = minuteInIsrael(p.at);
      if (!isWorkday(israelYmd(p.at)) || m < hm(ctx.settings.workFrom) || m > hm(ctx.settings.workTo)) add("outsideHours", p);
      if (p.plantWifi === false) add("notWifi", p);
      if (p.driftS !== null && Math.abs(p.driftS) > DRIFT_WARN_S) add("kioskDrift", p);
    });
    if (pending) {
      const p: APunch = pending;
      const sofar = minutesBetween(p.at, ctx.now);
      pairs.push({ inId: p.id, outId: null, in: p.at, out: null, minutes: date === ctx.today ? Math.max(0, sofar) : null, open: true });
      if (date < ctx.today) add("missingExit", p);
      else if (sofar > ctx.settings.longShiftHours * 60) add("longShift", p);
    }
    if (list.length && worker.cardNo === null) add("noCard");
    if (!list.length && date <= ctx.today && (!worker.since || date >= worker.since) && isWorkday(date) && (date < ctx.today || minuteInIsrael(ctx.now) >= hm(ctx.settings.noPunchBy))) add("noPunch");
    const closed = pairs.filter((x) => x.minutes !== null && x.in && (x.out || x.open));
    const workedMin = closed.reduce((s, x) => s + (x.minutes ?? 0), 0);
    let breakMin = 0;
    for (let i = 1; i < pairs.length; i++) {
      const a = pairs[i - 1]!;
      const b = pairs[i]!;
      if (a.out && b.in && b.in > a.out) breakMin += minutesBetween(a.out, b.in);
    }
    days.push({ userId: worker.userId, date, pairs, workedMin, breakMin, punches: list.length, alerts });
  }
  return days;
}

export type Refused = { userId: string; at: Date };
export type KioskRef = { id: string; lastScanAt: Date | null; createdAt: Date };

/** the plant's days and alerts for from..to, the acknowledgements applied */
export function plantDays(
  workers: readonly AWorker[],
  punches: readonly APunch[],
  from: string,
  to: string,
  ctx: Ctx & { refused?: readonly Refused[]; kiosks?: readonly KioskRef[]; acks?: ReadonlySet<string> },
): { days: WorkerDay[]; plantAlerts: Alert[] } {
  const days = workers.flatMap((w) => workerDays(w, punches, from, to, ctx));
  const index = new Map(days.map((d) => [`${d.userId}|${d.date}`, d]));
  // a Lumen worker who scanned here: refused, logged, and shown (they are not on the GOLD FLOW list, so it is a plant-level alert)
  const plantAlerts: Alert[] = [];
  for (const r of ctx.refused ?? []) {
    const date = israelYmd(r.at);
    if (date < from || date > to) continue;
    const key = alertKey("lumenPunch", r.userId, date);
    const list = index.get(`${r.userId}|${date}`)?.alerts ?? plantAlerts;
    if (!list.some((a) => a.key === key) && !plantAlerts.some((a) => a.key === key)) list.push({ key, kind: "lumenPunch", userId: r.userId, date, eventId: "", otherId: "", at: r.at.toISOString(), acked: false });
  }
  const m = minuteInIsrael(ctx.now);
  if (ctx.today >= from && ctx.today <= to && isWorkday(ctx.today) && m >= hm(ctx.settings.workFrom) && m <= hm(ctx.settings.workTo)) {
    for (const k of ctx.kiosks ?? []) {
      const last = k.lastScanAt ?? k.createdAt;
      if (ctx.now.getTime() - last.getTime() > KIOSK_SILENT_H * 3600_000)
        plantAlerts.push({ key: alertKey("kioskOffline", "", ctx.today, k.id), kind: "kioskOffline", userId: "", date: ctx.today, eventId: k.id, otherId: "", at: last.toISOString(), acked: false });
    }
  }
  const acks = ctx.acks ?? new Set<string>();
  for (const a of [...days.flatMap((d) => d.alerts), ...plantAlerts]) a.acked = acks.has(a.key) && ackable(a.kind);
  return { days, plantAlerts };
}

export const openAlerts = (days: readonly WorkerDay[], extra: readonly Alert[] = []) => [...days.flatMap((d) => d.alerts), ...extra].filter((a) => !a.acked);

export type DayStatus = "alert" | "ok" | "none";
/** the calendar: red = an open alert on a day with punches, green = punches and nothing open, neutral = no punches or the future */
export function dayStatuses(days: readonly WorkerDay[], today: string, extra: readonly Alert[] = []): Record<string, DayStatus> {
  const punched = new Set(days.filter((d) => d.punches).map((d) => d.date));
  const open = new Set([...days.flatMap((d) => d.alerts), ...extra].filter((a) => !a.acked).map((a) => a.date));
  const out: Record<string, DayStatus> = {};
  for (const d of new Set(days.map((x) => x.date))) out[d] = d > today || !punched.has(d) ? "none" : open.has(d) ? "alert" : "ok";
  return out;
}

export const fmtMin = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;

export type WorkerRef = { userId: string; name: string; empNo: number | null; cardNo: number | null };
export const workerLabel = (w: WorkerRef) => [w.name, w.empNo, w.cardNo].filter((x) => x !== null && x !== "").join(" · ");
/** the worker search: typed text against the name, the employee number and the card number */
export const matchesWorker = (w: WorkerRef, q: string) => {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return workerLabel(w).toLowerCase().includes(s) || String(w.empNo ?? "") === s || String(w.cardNo ?? "") === s;
};
