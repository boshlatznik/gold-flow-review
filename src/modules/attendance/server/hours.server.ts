/**
 * "ניהול שעות" (/hours, the owner 9.12.2026 via the CTO; owner and administration only): the day of every GOLD FLOW worker in pairs, the alerts,
 * the worker's month, the monthly summary (CSV), the calendar's day colours, the alert settings and the acknowledgements.
 * One read of the punches for the whole range, and the days and alerts are derived in rules/alerts.ts: the calendar of a month is one query,
 * not one per day. Every statement is bound to the plant. server-only.
 */
import type { Sql } from "@/lib/db";
import { MesError, type Member } from "@/lib/mes/api/core";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import {
  ackable,
  ALERT_KINDS,
  DEFAULT_ALERT_SETTINGS,
  dayStatuses,
  fmtMin,
  plantDays,
  type Alert,
  type AlertKind,
  type AlertSettings,
  type APunch,
  type AWorker,
  type DayStatus,
  type WorkerDay,
} from "@/modules/attendance/rules/alerts";
import { mayFixOwn, OWN_FIX_REFUSED, type Direction } from "@/modules/attendance/rules/punch";

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : "");
const hmOk = (v: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

export const TRIGGERS = ["long_shift", "missing_exit", "no_punch", "double", "outside", "kiosk_offline"] as const;
export type Trigger = (typeof TRIGGERS)[number];
export type Triggers = Record<Trigger, boolean>;
/** kiosk_offline is on by default (audit 10.12 #18): it only ever fires in a plant with a kiosk, so on = on where there is one */
export const DEFAULT_TRIGGERS: Triggers = { long_shift: true, missing_exit: true, no_punch: true, double: true, outside: true, kiosk_offline: true };
/** which alerts each WhatsApp trigger sends */
export const TRIGGER_KINDS: Record<Trigger, AlertKind[]> = {
  long_shift: ["longShift"],
  missing_exit: ["missingExit"],
  no_punch: ["noPunch"],
  double: ["doubleIn", "doubleOut", "dupScan"],
  outside: ["notWifi"],
  kiosk_offline: ["kioskOffline"],
};

/**
 * How the WhatsApp goes out (the owner 14.12.2026 via the CTO: "סיכום יומי אחד, לא הודעה על כל חריג"): "daily" = ONE message a day at
 * `digestAt`, listing the alerts that came up since the last one; "instant" = each alert when it comes up (the night into the morning
 * digest). Most workers still clock on Lumen, which reaches the site only in the 20:00 fill-in, so before it every morning would say
 * "did not punch by 08:00" for ~35 workers: daily is the default. Kept inside the `triggers` jsonb (key `mode`), no migration.
 */
export const WA_MODES = ["daily", "instant"] as const;
export type WaMode = (typeof WA_MODES)[number];
export const DEFAULT_WA_MODE: WaMode = "daily";

/**
 * autoExport (the owner 15.12.2026, "ייצוא סוף חודש אוטומטי"): the site makes the month's Adkanit batch by itself from the 1st (rules/month-export.ts).
 * On by default; kept in the `triggers` jsonb (key `autoExport`), no migration.
 * lumenLive (the owner 15.12.2026, the Lumen bridge in GOLD FLOW Server): off = the server's Lumen punches are only counted ("watch"); on = the
 * site adds the ones it is missing (lumen.server.ts). Off by default; the same jsonb (key `lumenLive`).
 */
export type HoursSettings = AlertSettings & { waEnabled: boolean; waTarget: string; digestAt: string; waMode: WaMode; autoExport: boolean; lumenLive: boolean; triggers: Triggers };

export async function hoursSettings(sql: Sql, plantId: string): Promise<HoursSettings> {
  const r = (
    await sql<{ long_shift_hours: number; work_from: string; work_to: string; no_punch_by: string; wa_enabled: boolean; wa_target: string; digest_at: string; triggers: unknown }>`
      select long_shift_hours, work_from, work_to, no_punch_by, wa_enabled, wa_target, digest_at, triggers from attendance_alert_settings where plant_id = ${plantId}
    `
  )[0];
  const raw = (typeof r?.triggers === "string" ? JSON.parse(r.triggers) : (r?.triggers ?? {})) as Partial<Triggers> & { mode?: unknown; autoExport?: unknown; lumenLive?: unknown };
  return {
    longShiftHours: r ? Number(r.long_shift_hours) : DEFAULT_ALERT_SETTINGS.longShiftHours,
    workFrom: r?.work_from ?? DEFAULT_ALERT_SETTINGS.workFrom,
    workTo: r?.work_to ?? DEFAULT_ALERT_SETTINGS.workTo,
    noPunchBy: r?.no_punch_by ?? DEFAULT_ALERT_SETTINGS.noPunchBy,
    waEnabled: Boolean(r?.wa_enabled),
    waTarget: r?.wa_target ?? "",
    digestAt: r?.digest_at ?? "09:30",
    waMode: WA_MODES.includes(raw.mode as WaMode) ? (raw.mode as WaMode) : DEFAULT_WA_MODE,
    autoExport: typeof raw.autoExport === "boolean" ? raw.autoExport : true,
    lumenLive: raw.lumenLive === true,
    triggers: Object.fromEntries(TRIGGERS.map((t) => [t, typeof raw[t] === "boolean" ? raw[t] : DEFAULT_TRIGGERS[t]])) as Triggers,
  };
}

export async function saveHoursSettings(sql: Sql, m: Member, s: HoursSettings): Promise<void> {
  if (!Number.isInteger(s.longShiftHours) || s.longShiftHours < 4 || s.longShiftHours > 24) throw new MesError("משמרת ארוכה: 4 עד 24 שעות");
  for (const v of [s.workFrom, s.workTo, s.noPunchBy, s.digestAt]) if (!hmOk(v)) throw new MesError("שעה לא תקינה");
  const target = s.waTarget.trim();
  if (target && !/^[0-9-]{5,40}@g\.us$/.test(target)) throw new MesError("מזהה קבוצת וואטסאפ לא תקין (…@g.us)");
  if (!WA_MODES.includes(s.waMode)) throw new MesError("אופן השליחה לא תקין: בחרו \"סיכום יומי\" או \"מיד\"");
  await sql`
    insert into attendance_alert_settings (plant_id, long_shift_hours, work_from, work_to, no_punch_by, wa_enabled, wa_target, digest_at, triggers, updated_by, updated_at)
    values (${m.plantId}, ${s.longShiftHours}, ${s.workFrom}, ${s.workTo}, ${s.noPunchBy}, ${s.waEnabled}, ${target}, ${s.digestAt}, ${JSON.stringify({ ...s.triggers, mode: s.waMode, autoExport: s.autoExport !== false, lumenLive: s.lumenLive === true })}::jsonb, ${m.userId}, now())
    on conflict (plant_id) do update set long_shift_hours = excluded.long_shift_hours, work_from = excluded.work_from, work_to = excluded.work_to,
      no_punch_by = excluded.no_punch_by, wa_enabled = excluded.wa_enabled, wa_target = excluded.wa_target, digest_at = excluded.digest_at,
      triggers = excluded.triggers, updated_by = excluded.updated_by, updated_at = now()
  `;
}

export type HoursWorker = AWorker & { empNo: number | null };
export type HoursPunch = APunch & { source: "qr" | "manual"; voided: boolean; fixed: boolean; origAt: string; origDirection: Direction; reason: string; exported: boolean };

export type HoursData = { workers: HoursWorker[]; punches: HoursPunch[]; days: WorkerDay[]; plantAlerts: Alert[]; settings: HoursSettings; names: Map<string, string> };

/** one read of everything a range needs (a day either side, for night shifts), then the days and alerts */
export async function hoursData(sql: Sql, plantId: string, from: string, to: string, now: Date): Promise<HoursData> {
  const lo = addDaysYmd(from, -1);
  const hi = addDaysYmd(to, 1);
  const [workers, events, refused, kiosks, acks, settings, lumen, firsts] = await Promise.all([
    sql<{ user_id: string; display_name: string; adkanit_emp_no: number | null; adkanit_card_no: number | null }>`
      select user_id, display_name, adkanit_emp_no, adkanit_card_no from members where plant_id = ${plantId} and punch_source = 'goldflow' order by display_name
    `,
    sql<{ id: string; user_id: string; direction: Direction; at: string; cur_dir: Direction; cur_at: string; source: "qr" | "manual"; drift_s: number | null; plant_wifi: boolean | null; voided_at: string | null; reason: string; exported: boolean }>`
      select e.id, e.user_id, e.direction, to_json(e.at)#>>'{}' as at, e.cur_dir, to_json(e.cur_at)#>>'{}' as cur_at, e.source, e.drift_s, e.plant_wifi,
        to_json(e.voided_at)#>>'{}' as voided_at, e.reason,
        exists (select 1 from attendance_export_items i join attendance_exports x on x.id = i.export_id and x.plant_id = e.plant_id where i.event_id = e.id) as exported
      from attendance_events e
      where e.plant_id = ${plantId} and (e.cur_at at time zone 'Asia/Jerusalem')::date between ${lo}::date and ${hi}::date
      order by e.cur_at
    `,
    sql<{ user_id: string; at: string }>`
      select user_id, to_json(at)#>>'{}' as at from attendance_attempts
      where plant_id = ${plantId} and result = 'lumen' and (at at time zone 'Asia/Jerusalem')::date between ${from}::date and ${to}::date
    `,
    sql<{ id: string; last_scan_at: string | null; created_at: string }>`
      select id, to_json(last_scan_at)#>>'{}' as last_scan_at, to_json(created_at)#>>'{}' as created_at from attendance_devices where plant_id = ${plantId} and revoked_at is null
    `,
    sql<{ alert_key: string }>`select alert_key from attendance_alert_acks where plant_id = ${plantId}`,
    hoursSettings(sql, plantId),
    sql<{ user_id: string; display_name: string }>`select user_id, display_name from members where plant_id = ${plantId}`,
    sql<{ user_id: string; first: string }>`
      select user_id, to_char(min(cur_at at time zone 'Asia/Jerusalem'), 'YYYY-MM-DD') as first from attendance_events
      where plant_id = ${plantId} and voided_at is null group by user_id
    `,
  ]);
  const since = new Map(firsts.map((f) => [f.user_id, f.first]));
  const hw: HoursWorker[] = workers.map((w) => ({
    userId: w.user_id,
    name: w.display_name,
    empNo: w.adkanit_emp_no === null ? null : Number(w.adkanit_emp_no),
    cardNo: w.adkanit_card_no === null ? null : Number(w.adkanit_card_no),
    // a worker who never punched here yet has no "no punch" days at all
    since: since.get(w.user_id) ?? "9999-12-31",
  }));
  const punches: HoursPunch[] = events.map((e) => ({
    id: e.id,
    userId: e.user_id,
    at: new Date(e.cur_at),
    direction: e.cur_dir,
    plantWifi: e.plant_wifi,
    driftS: e.drift_s === null ? null : Number(e.drift_s),
    source: e.source,
    voided: Boolean(e.voided_at),
    fixed: iso(e.at) !== iso(e.cur_at) || e.direction !== e.cur_dir,
    origAt: iso(e.at),
    origDirection: e.direction,
    reason: e.reason,
    exported: Boolean(e.exported),
  }));
  const today = israelYmd(now);
  const { days, plantAlerts } = plantDays(
    hw,
    punches.filter((p) => !p.voided),
    from,
    to,
    {
      settings,
      now,
      today,
      refused: refused.map((r) => ({ userId: r.user_id, at: new Date(r.at) })),
      kiosks: kiosks.map((k) => ({ id: k.id, lastScanAt: k.last_scan_at ? new Date(k.last_scan_at) : null, createdAt: new Date(k.created_at) })),
      acks: new Set(acks.map((a) => a.alert_key)),
    },
  );
  return { workers: hw, punches, days, plantAlerts, settings, names: new Map(lumen.map((x) => [x.user_id, x.display_name])) };
}

// ---------------------------------------------------------------- the day

export type PairView = { inId: string; outId: string; in: string; out: string; minutes: number | null; open: boolean; signs: string[] };
export type AlertView = Alert & { name: string };
export type DayRowView = { userId: string; name: string; empNo: number | null; cardNo: number | null; pairs: PairView[]; worked: string; breaks: string; alerts: AlertView[] };
export type PunchView = { id: string; userId: string; direction: Direction; at: string; source: "qr" | "manual"; voided: boolean; fixed: boolean; origAt: string; origDirection: Direction; reason: string; exported: boolean };
export type HoursDay = {
  date: string;
  today: string;
  rows: DayRowView[];
  counts: { inside: number; left: number; none: number; open: number; minutes: string };
  punches: PunchView[];
  plantAlerts: AlertView[];
  workers: { userId: string; name: string; empNo: number | null; cardNo: number | null }[];
};

const alertView = (names: Map<string, string>) => (a: Alert): AlertView => ({ ...a, name: names.get(a.userId) ?? "" });

export function dayView(d: HoursData, date: string, today: string): HoursDay {
  const names = new Map([...d.names, ...d.workers.map((w) => [w.userId, w.name] as const)]);
  const byId = new Map(d.punches.map((p) => [p.id, p]));
  const days = d.days.filter((x) => x.date === date);
  const rows: DayRowView[] = d.workers.map((w) => {
    const day = days.find((x) => x.userId === w.userId);
    return {
      userId: w.userId,
      name: w.name,
      empNo: w.empNo,
      cardNo: w.cardNo,
      pairs: (day?.pairs ?? []).map((p) => {
        const signs = [p.inId, p.outId].flatMap((id) => (id && byId.get(id)?.plantWifi === false ? ["notWifi"] : []));
        return { inId: p.inId ?? "", outId: p.outId ?? "", in: p.in ? p.in.toISOString() : "", out: p.out ? p.out.toISOString() : "", minutes: p.minutes, open: p.open, signs };
      }),
      worked: day && day.workedMin ? fmtMin(day.workedMin) : "",
      breaks: day && day.breakMin ? fmtMin(day.breakMin) : "",
      alerts: (day?.alerts ?? []).map(alertView(names)),
    };
  });
  const ids = new Set(days.flatMap((x) => x.pairs.flatMap((p) => [p.inId, p.outId]).filter(Boolean) as string[]));
  const voidedToday = d.punches.filter((p) => p.voided && israelYmd(p.at) === date);
  const punches = [...d.punches.filter((p) => ids.has(p.id)), ...voidedToday]
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .map((p) => ({ id: p.id, userId: p.userId, direction: p.direction, at: p.at.toISOString(), source: p.source, voided: p.voided, fixed: p.fixed, origAt: p.origAt, origDirection: p.origDirection, reason: p.reason, exported: p.exported }));
  const lastOf = (r: DayRowView) => r.pairs[r.pairs.length - 1];
  return {
    date,
    today,
    rows,
    counts: {
      inside: rows.filter((r) => lastOf(r)?.open).length,
      left: rows.filter((r) => r.pairs.length && !lastOf(r)?.open).length,
      none: rows.filter((r) => !r.pairs.length).length,
      open: [...days.flatMap((x) => x.alerts), ...d.plantAlerts.filter((a) => a.date === date)].filter((a) => !a.acked).length,
      minutes: fmtMin(days.reduce((s, x) => s + x.workedMin, 0)),
    },
    punches,
    plantAlerts: d.plantAlerts.filter((a) => a.date === date).map(alertView(names)),
    workers: d.workers.map((w) => ({ userId: w.userId, name: w.name, empNo: w.empNo, cardNo: w.cardNo })),
  };
}

// ---------------------------------------------------------------- the alerts list

/** an alert with the worker's ins and outs of that day (the owner 14.12: "להציג את הכניסה והיציאה של העובד באותו יום", not only "מתי") */
export type AlertRowView = AlertView & { pairs: { in: string; out: string }[] };
export type HoursAlerts = { from: string; to: string; counts: Record<AlertKind, number>; alerts: AlertRowView[]; settings: HoursSettings; mealsGroup: boolean };

export function alertsView(d: HoursData, from: string, to: string): Omit<HoursAlerts, "mealsGroup"> {
  const names = new Map([...d.names, ...d.workers.map((w) => [w.userId, w.name] as const)]);
  const pairsOf = new Map(d.days.map((x) => [`${x.userId}:${x.date}`, x.pairs.map((p) => ({ in: p.in ? p.in.toISOString() : "", out: p.out ? p.out.toISOString() : "" }))]));
  const all = [...d.days.flatMap((x) => x.alerts), ...d.plantAlerts]
    .map((a): AlertRowView => ({ ...alertView(names)(a), pairs: a.userId ? (pairsOf.get(`${a.userId}:${a.date}`) ?? []) : [] }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  const counts = Object.fromEntries(ALERT_KINDS.map((k) => [k, all.filter((a) => a.kind === k && !a.acked).length])) as Record<AlertKind, number>;
  return { from, to, counts, alerts: all, settings: d.settings };
}

// ---------------------------------------------------------------- the month

export type MonthSummary = { userId: string; name: string; empNo: number | null; cardNo: number | null; days: number; minutes: string; openAlerts: number; exported: number; punches: number };
export type HoursMonth = {
  month: string;
  today: string;
  statuses: Record<string, DayStatus>;
  summary: MonthSummary[];
  worker: { userId: string; days: (DayRowView & { date: string; exported: string })[] } | null;
  workers: { userId: string; name: string; empNo: number | null; cardNo: number | null }[];
};

export const monthRange = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
};

export function monthView(d: HoursData, month: string, today: string, userId: string): HoursMonth {
  const statuses = dayStatuses(d.days, today, d.plantAlerts);
  const summary: MonthSummary[] = d.workers.map((w) => {
    const mine = d.days.filter((x) => x.userId === w.userId);
    const ids = new Set(mine.flatMap((x) => x.pairs.flatMap((p) => [p.inId, p.outId])).filter(Boolean) as string[]);
    const ps = d.punches.filter((p) => ids.has(p.id));
    return {
      userId: w.userId,
      name: w.name,
      empNo: w.empNo,
      cardNo: w.cardNo,
      days: mine.filter((x) => x.punches).length,
      minutes: fmtMin(mine.reduce((s, x) => s + x.workedMin, 0)),
      openAlerts: mine.flatMap((x) => x.alerts).filter((a) => !a.acked).length,
      exported: ps.filter((p) => p.exported).length,
      punches: ps.length,
    };
  });
  let worker: HoursMonth["worker"] = null;
  if (userId && d.workers.some((w) => w.userId === userId)) {
    const dates = [...new Set(d.days.filter((x) => x.userId === userId && x.punches).map((x) => x.date))].sort();
    worker = {
      userId,
      days: dates.map((date) => {
        const row = dayView(d, date, today).rows.find((r) => r.userId === userId)!;
        const day = d.days.find((x) => x.userId === userId && x.date === date)!;
        const ids = day.pairs.flatMap((p) => [p.inId, p.outId]).filter(Boolean) as string[];
        const ps = d.punches.filter((p) => ids.includes(p.id));
        return { ...row, date, exported: ps.length && ps.every((p) => p.exported) ? "all" : ps.some((p) => p.exported) ? "some" : "none" };
      }),
    };
  }
  return { month, today, statuses, summary, worker, workers: d.workers.map((w) => ({ userId: w.userId, name: w.name, empNo: w.empNo, cardNo: w.cardNo })) };
}

/** the monthly summary as CSV (UTF-8 with a BOM, so Excel shows Hebrew): one line per worker */
export function monthCsv(v: HoursMonth, headers: string[]): string {
  const q = (s: string | number | null) => {
    const t = s === null ? "" : String(s);
    return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const lines = [headers.map(q).join(","), ...v.summary.map((s) => [s.name, s.empNo, s.cardNo, s.days, s.minutes, s.openAlerts, `${s.exported}/${s.punches}`].map(q).join(","))];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

// ---------------------------------------------------------------- acknowledgements

const KEY = new RegExp(`^(${ALERT_KINDS.join("|")}):[A-Za-z0-9_-]{0,80}:\\d{4}-\\d{2}-\\d{2}:[A-Za-z0-9_-]{0,80}$`);

/** "אישור" of an alert that is only a sign, with a reason (who / when / why is kept). A missing card is resolved by setting it */
export async function ackAlert(sql: Sql, m: Member, key: string, reason: string): Promise<void> {
  const r = reason.trim().slice(0, 300);
  if (r.length < 2) throw new MesError("חובה לכתוב סיבה");
  if (!KEY.test(key)) throw new MesError("חריג לא מוכר");
  const kind = key.split(":")[0] as AlertKind;
  if (!ackable(kind)) throw new MesError("את החריג הזה מתקנים, לא מאשרים");
  const userId = key.split(":")[1]!;
  if (userId === m.userId && !mayFixOwn(m)) throw new MesError(OWN_FIX_REFUSED);
  if (userId) {
    const who = await sql<{ n: number }>`select count(*)::int as n from members where plant_id = ${m.plantId} and user_id = ${userId}`;
    if (!Number(who[0]?.n)) throw new MesError("העובד לא נמצא במפעל");
  }
  await sql`
    insert into attendance_alert_acks (plant_id, alert_key, reason, by_user, at) values (${m.plantId}, ${key}, ${r}, ${m.userId}, now())
    on conflict (plant_id, alert_key) do update set reason = excluded.reason, by_user = excluded.by_user, at = now()
  `;
}


export type ExportRow = { id: string; from: string; to: string; lines: number; again: boolean; by: string; at: string };

export async function exportBatches(sql: Sql, plantId: string): Promise<ExportRow[]> {
  const r = await sql<{ id: string; date_from: string; date_to: string; lines: number; again: boolean; by_name: string | null; created_at: string }>`
    select x.id, to_char(x.date_from, 'YYYY-MM-DD') as date_from, to_char(x.date_to, 'YYYY-MM-DD') as date_to, x.lines, x.again, m.display_name as by_name,
      to_json(x.created_at)#>>'{}' as created_at
    from attendance_exports x left join members m on m.user_id = x.created_by and m.plant_id = x.plant_id
    where x.plant_id = ${plantId} order by x.created_at desc limit 30
  `;
  return r.map((x) => ({ id: x.id, from: x.date_from, to: x.date_to, lines: Number(x.lines), again: Boolean(x.again), by: x.by_name ?? "", at: iso(x.created_at) }));
}
