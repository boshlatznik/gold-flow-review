/**
 * The attendance alerts outside the screen (the owner 9.12.2026 via the CTO), run by the 5-minute control tick for every plant whose module is
 * on:
 * - once a day, at the digest time, a task for the administration ("משימה") listing the alerts still open (rule_id attendance-alerts:<date>);
 * - the automatic WhatsApp alert to the administration group: the existing path of the notify module (a send_text job in meal_wa_jobs,
 *   idem ntf:att:<alert key>, the notify module's own switches, its test mode), no new transport. Each alert once
 *   (attendance_alert_sends). Each trigger has its switch. In the quiet hours (22:00–06:00) nothing is sent: what comes up then waits for
 *   the morning digest. The text carries the worker's name and the kind of alert, nothing personal beyond it, and the link to /hours.
 * server-only.
 */
import { incident, incidentClear } from "@/lib/incidents/hook";
import type { Sql } from "@/lib/db";
import { getSql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";
import { addDaysYmd, israelYmd, minuteInIsrael, ymdShort } from "@/lib/mes/rules/dates";
import { loadBook, makeT } from "@/lib/i18n/t";
import type { MessageKey } from "@/lib/i18n/he";
import { blocksExport, inQuietHours, KIOSK_SILENT_H, KIOSK_SILENT_SEVERITY, type Alert } from "@/modules/attendance/rules/alerts";
import { monthStep, MONTH_EXPORT_AT, MONTH_EXPORT_BY } from "@/modules/attendance/rules/month-export";
import type { Member } from "@/lib/mes/api/core";
import { hoursData, TRIGGER_KINDS, TRIGGERS, type HoursSettings } from "@/modules/attendance/server/hours.server";
import { notifyServerOn, plantSettings, siteOrigin } from "@/modules/notify/server/notify.server";
import { ntfIdem } from "@/modules/notify/rules/notify";

const hm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
export const attIdem = (key: string) => ntfIdem(`att:${key}`);
/** the daily summary lists at most this many alerts, then "ועוד N" */
export const DAILY_LINES = 40;

/** the alerts a plant's WhatsApp sends: open, of a trigger that is on */
export function sendable(alerts: readonly Alert[], s: HoursSettings): Alert[] {
  const kinds = new Set(TRIGGERS.filter((t) => s.triggers[t]).flatMap((t) => TRIGGER_KINDS[t]));
  return alerts.filter((a) => !a.acked && kinds.has(a.kind));
}

type Gate = { send: false; why: string } | { send: true; dryRun: boolean; chat: string };

async function waGate(sql: Sql, plantId: string, s: HoursSettings, env: Record<string, string | undefined>): Promise<Gate> {
  if (!s.waEnabled) return { send: false, why: "off" };
  if (!s.waTarget) return { send: false, why: "no-target" };
  if (!notifyServerOn(env)) return { send: false, why: "server-off" };
  if (!(await plantHasModule(plantId, "notify", sql))) return { send: false, why: "notify-off" };
  const n = await plantSettings(sql, plantId);
  if (!n.enabled) return { send: false, why: "notify-off" };
  return { send: true, dryRun: n.dryRun, chat: s.waTarget };
}

async function queue(sql: Sql, plantId: string, chat: string, key: string, body: string, dryRun: boolean, now: Date): Promise<string | null> {
  const id = crypto.randomUUID();
  const r = await sql<{ id: string }>`
    insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at)
    values (${id}, ${plantId}, 'send_text', ${chat}, ${body}, ${attIdem(key)}, ${dryRun}, ${now.toISOString()}::timestamptz)
    on conflict (plant_id, idem) do nothing returning id
  `;
  return r[0]?.id ?? null;
}

type TFn = ReturnType<typeof makeT>["t"];

async function addTask(sql: Sql, plantId: string, rule: string, title: string, description: string, today: string): Promise<void> {
  await sql`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, rule_id, kind)
    values (${crypto.randomUUID()}, ${plantId}, ${title}, ${description}, 'todo', 'high', 'admin', ${today}::date, ${today}::date, ${rule}, 'attendance')
  `;
}

/**
 * The month's automatic export (the owner 15.12.2026; rules/month-export.ts). Runs at most once a day per step (a row in attendance_alert_sends
 * marks the day): on the month's last working day, at the digest time, the days of the month still held back by an open alert; from the
 * 1st (06:30) to the 10th, the previous month: when no day is held, the batch is made (as by a manager on /hours, created_by
 * "auto-month") and the administration gets a task (and the WhatsApp, when it is on) with the link to download it; else the held days
 * and where to fix them. Once the batch exists, nothing more. The setting "ייצוא אוטומטי" off: nothing.
 */
async function monthExportStep(sql: Sql, plantId: string, now: Date, today: string, s: HoursSettings, gate: Gate, t: TFn): Promise<string> {
  const step = monthStep(today);
  if (!step || !s.autoExport || inQuietHours(now)) return "";
  const minute = minuteInIsrael(now);
  if (minute < hm(step.kind === "export" ? MONTH_EXPORT_AT : s.digestAt)) return "";
  const dayKey = `month:${step.kind}:${step.month}:${today}`;
  const done = await sql<{ n: number }>`
    select (select count(*)::int from attendance_alert_sends where plant_id = ${plantId} and alert_key = ${dayKey})
         + (select count(*)::int from attendance_exports where plant_id = ${plantId} and created_by = ${MONTH_EXPORT_BY} and date_from = ${step.from}::date and date_to = ${step.to}::date) as n
  `;
  if (Number(done[0]?.n)) return "";
  await sql`insert into attendance_alert_sends (plant_id, alert_key, kind, created_at) values (${plantId}, ${dayKey}, 'digest', ${now.toISOString()}) on conflict do nothing`;
  const mm = `${step.month.slice(5, 7)}/${step.month.slice(0, 4)}`;
  const send = async (key: string, lines: string[]) => {
    if (gate.send) await queue(sql, plantId, gate.chat, key, lines.join("\n"), gate.dryRun, now);
  };
  const d = await hoursData(sql, plantId, step.from, step.to, now);
  const names = new Map([...d.names, ...d.workers.map((w) => [w.userId, w.name] as const)]);
  const who = (userId: string) => names.get(userId) ?? "";
  const held = d.days.filter((x) => x.alerts.some((a) => !a.acked && blocksExport(a.kind)));
  const heldLines = held.slice(0, 40).map((x) => `• ${ymdShort(x.date)} ${who(x.userId)}: ${[...new Set(x.alerts.filter((a) => !a.acked && blocksExport(a.kind)).map((a) => t(`att.alert.${a.kind}` as MessageKey)))].join(", ")}`);
  if (held.length > 40) heldLines.push(t("att.wa.more", { n: held.length - 40 }));
  const fixLink = `${siteOrigin()}/hours?view=alerts`;
  if (held.length) {
    const title = t(step.kind === "remind" ? "att.month.remindTitle" : "att.month.heldTitle", { month: mm, n: held.length });
    const body = [...heldLines, t("att.month.fix", { link: fixLink })];
    await addTask(sql, plantId, `attendance-${dayKey}`, title, body.join("\n"), today);
    await send(dayKey, [`🔔 GOLD FLOW · ${title}`, ...body]);
    return `${step.kind}-held:${held.length}`;
  }
  if (step.kind === "remind") return "remind:clean";
  const { exportAdclock } = await import("@/modules/attendance/server/attendance.server");
  const robot = { plantId, userId: MONTH_EXPORT_BY } as unknown as Member;
  let r: Awaited<ReturnType<typeof exportAdclock>>;
  try {
    r = await exportAdclock(sql, robot, { from: step.from, to: step.to, again: false }, now);
  } catch (e) {
    // nothing new to export (a manager already exported the month) or no card for anyone: a task says which
    const why = e instanceof Error ? e.message : String(e);
    if (/אין החתמות חדשות/.test(why)) return "export:nothing";
    await addTask(sql, plantId, `attendance-${dayKey}`, t("att.month.failTitle", { month: mm }), `${why}\n${siteOrigin()}/hours?view=export`, today);
    return `export:error`;
  }
  if (!r.lines) return "export:nothing";
  const link = `${siteOrigin()}/hours?view=export`;
  const body = [t("att.month.readyBody", { link }), ...(r.missing.length ? [t("att.month.missing", { names: r.missing.map((x) => x.name).join(", ") })] : [])];
  const title = t("att.month.readyTitle", { month: mm, n: r.lines });
  await addTask(sql, plantId, `attendance-${dayKey}`, title, body.join("\n"), today);
  await send(dayKey, [`🔔 GOLD FLOW · ${title}`, ...body]);
  return `export:${r.lines}`;
}

/** one plant's tick; returns what it did, for the log */
export async function attendancePlantTick(sql: Sql, plantId: string, now: Date, env: Record<string, string | undefined> = process.env): Promise<string> {
  const today = israelYmd(now);
  const yesterday = addDaysYmd(today, -1);
  const d = await hoursData(sql, plantId, yesterday, today, now);
  const names = new Map([...d.names, ...d.workers.map((w) => [w.userId, w.name] as const)]);
  const open = [...d.days.flatMap((x) => x.alerts), ...d.plantAlerts].filter((a) => !a.acked);
  // a kiosk nobody scanned at for KIOSK_SILENT_H work hours: an incident of the plant (cleared when every kiosk scans again). "normal" =
  // the /incidents screen and the weekly summary, never a WhatsApp (14.12.2026): the clock has no heartbeat, so silence is only "no scan",
  // and while most workers still clock in Adkanit that is every day — it reached the owner at 07:00 as an emergency "recurred 43 times"
  const offline = d.plantAlerts.filter((a) => a.kind === "kioskOffline");
  if (offline.length) await incident({ plantId, area: "attendance", kind: "kiosk-offline", severity: KIOSK_SILENT_SEVERITY, key: "attendance:kiosk-offline", message: `${offline.length} מכשירי נוכחות בלי אף סריקה ${KIOSK_SILENT_H} שעות עבודה`, detail: { kiosks: offline.map((a) => a.eventId) }, fixHint: "אם עובדים כבר מחתימים בשעון: בדקו שמכשיר הנוכחות דולק ומחובר לרשת. אם עוד לא — אין תקלה" });
  else await incidentClear(plantId, "attendance:kiosk-offline", "every kiosk is back");
  await loadBook("he");
  const { t } = makeT("he");
  const kindText = (a: Alert) => t(`att.alert.${a.kind}` as MessageKey);
  const who = (a: Alert) => (a.userId ? names.get(a.userId) ?? "" : t("att.alert.plant"));
  const link = `${siteOrigin()}/hours`;
  const out: string[] = [];
  const digestDue = minuteInIsrael(now) >= hm(d.settings.digestAt) && !inQuietHours(now);

  // the day's task for the administration, once
  if (digestDue && open.length) {
    const rule = `attendance-alerts:${today}`;
    const has = await sql<{ id: string }>`select id from tasks where plant_id = ${plantId} and rule_id = ${rule} limit 1`;
    if (!has[0]) {
      const lines = open.slice(0, 40).map((a) => `• ${ymdShort(a.date)} ${who(a)}: ${kindText(a)}`);
      await sql`
        insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, rule_id, kind)
        values (${crypto.randomUUID()}, ${plantId}, ${t("att.task.title", { n: open.length })}, ${`${lines.join("\n")}\n${link}`}, 'todo', 'normal', 'admin',
          ${today}::date, ${today}::date, ${rule}, 'attendance')
      `;
      out.push(`task:${open.length}`);
    }
  }

  const gate = await waGate(sql, plantId, d.settings, env);
  const month = await monthExportStep(sql, plantId, now, today, d.settings, gate, t);
  if (month) out.push(month);
  // audit #19: the WhatsApp alert is on, alerts are waiting, and nothing can carry them (no group, the notify module or its server off):
  // before, a silent "no-target" in the log. Now an incident of the plant, cleared when they can go again or none waits
  const blocked = !gate.send && gate.why !== "off" && !inQuietHours(now) && sendable(open, d.settings).length > 0;
  if (blocked) await incident({ plantId, area: "attendance", kind: "wa-blocked", severity: "normal", key: "attendance:wa-blocked", message: `${sendable(open, d.settings).length} חריגי נוכחות מחכים ואינם נשלחים בוואטסאפ (${gate.why})`, detail: { why: gate.why }, fixHint: gate.why === "no-target" ? "הגדירו קבוצת וואטסאפ להתראות במסך שעות העבודה" : "הפעילו את מודול ההתראות (notify) במפעל" }, { sql });
  else await incidentClear(plantId, "attendance:wa-blocked", "nothing waits for the WhatsApp");
  if (!gate.send) return [...out, gate.why].join(" ");
  const want = sendable(open, d.settings);
  const sent = new Map(
    (await sql<{ alert_key: string; kind: string }>`select alert_key, kind from attendance_alert_sends where plant_id = ${plantId} and created_at > ${new Date(now.getTime() - 3 * 86400000).toISOString()}`).map((r) => [r.alert_key, r.kind]),
  );
  const fresh = want.filter((a) => !sent.has(a.key));
  // daily only (the owner 14.12): one message at the digest time with what came up since the last one, nothing in between. The tick reads
  // yesterday and today only, so turning it on never sends an older backlog (the /hours list's 14 days stay on the screen)
  if (d.settings.waMode === "daily") {
    const dailyKey = `daily:${today}`;
    if (!digestDue || sent.has(dailyKey)) return out.join(" ");
    // the same kind for the same worker and day once: a long shift that closes moves its key to the exit punch, and it is the same news
    const told = new Set([...sent.keys()].map((k) => k.slice(0, k.lastIndexOf(":"))));
    const news = fresh.filter((a) => !told.has(a.key.slice(0, a.key.lastIndexOf(":"))));
    for (const a of fresh.filter((x) => !news.includes(x))) await sql`insert into attendance_alert_sends (plant_id, alert_key, kind, created_at) values (${plantId}, ${a.key}, 'digest', ${now.toISOString()}) on conflict do nothing`;
    if (news.length) {
      const lines = news.slice(0, DAILY_LINES).map((a) => `• ${ymdShort(a.date)} ${who(a)}: ${kindText(a)}`);
      const more = news.length > DAILY_LINES ? [t("att.wa.more", { n: news.length - DAILY_LINES })] : [];
      const body = [t("att.wa.daily", { n: news.length }), ...lines, ...more, t("att.wa.fix", { link })].join("\n");
      const job = await queue(sql, plantId, gate.chat, dailyKey, body, gate.dryRun, now);
      for (const a of news) await sql`insert into attendance_alert_sends (plant_id, alert_key, kind, wa_job_id, created_at) values (${plantId}, ${a.key}, 'digest', ${job}, ${now.toISOString()}) on conflict do nothing`;
      out.push(`daily:${news.length}`);
    }
    await sql`insert into attendance_alert_sends (plant_id, alert_key, kind, created_at) values (${plantId}, ${dailyKey}, 'digest', ${now.toISOString()}) on conflict do nothing`;
    return out.join(" ");
  }
  if (inQuietHours(now)) {
    // nothing goes out at night: noted, for the morning digest
    for (const a of fresh) await sql`insert into attendance_alert_sends (plant_id, alert_key, kind, created_at) values (${plantId}, ${a.key}, 'deferred', ${now.toISOString()}) on conflict do nothing`;
    if (fresh.length) out.push(`deferred:${fresh.length}`);
    return out.join(" ");
  }
  // the morning digest: what waited from the night, once a day
  const digestKey = `digest:${today}`;
  if (digestDue && !sent.has(digestKey)) {
    const waiting = want.filter((a) => sent.get(a.key) === "deferred");
    if (waiting.length) {
      const body = [t("att.wa.digest"), ...waiting.map((a) => `• ${who(a)}: ${kindText(a)}`), t("att.wa.fix", { link })].join("\n");
      const job = await queue(sql, plantId, gate.chat, digestKey, body, gate.dryRun, now);
      for (const a of waiting) await sql`update attendance_alert_sends set kind = 'digest', wa_job_id = ${job} where plant_id = ${plantId} and alert_key = ${a.key}`;
      out.push(`digest:${waiting.length}`);
    }
    await sql`insert into attendance_alert_sends (plant_id, alert_key, kind, created_at) values (${plantId}, ${digestKey}, 'digest', ${now.toISOString()}) on conflict do nothing`;
  }
  // instant: each new alert once
  for (const a of fresh) {
    const body = [t("att.wa.head"), `${who(a)}: ${kindText(a)}`, t("att.wa.fix", { link })].join("\n");
    const job = await queue(sql, plantId, gate.chat, a.key, body, gate.dryRun, now);
    await sql`insert into attendance_alert_sends (plant_id, alert_key, kind, wa_job_id, created_at) values (${plantId}, ${a.key}, 'instant', ${job}, ${now.toISOString()}) on conflict do nothing`;
  }
  if (fresh.length) out.push(`sent:${fresh.length}`);
  return out.join(" ");
}

/**
 * The quiet hours (22:00–06:00) send nothing, so most of their ticks need no database (code review 13.12: this step opened Neon every
 * 5 minutes all night). Only the ticks of the last 10 minutes before the quiet hours end run: they note what came up in the night as
 * `deferred`, for the morning digest, exactly as every night tick did before.
 */
export const NIGHT_CATCH_UP_MS = 10 * 60_000;
export const attendanceNightSkip = (now: Date): boolean => inQuietHours(now) && inQuietHours(new Date(now.getTime() + NIGHT_CATCH_UP_MS));

/** every plant with the module on. Errors stay per plant */
export async function attendanceTick(now = new Date()): Promise<Record<string, string>> {
  if (attendanceNightSkip(now)) return {};
  const sql = await getSql();
  const plants = await sql<{ plant_id: string }>`select plant_id from plant_modules where module_id = 'attendance' and enabled`;
  const out: Record<string, string> = {};
  for (const { plant_id } of plants) {
    try {
      if (!(await plantHasModule(plant_id, "attendance", sql))) continue;
      const r = await attendancePlantTick(sql, plant_id, now);
      if (r) out[plant_id] = r;
    } catch (e) {
      out[plant_id] = `error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
      await incident({ plantId: plant_id, area: "attendance", kind: "tick-error", severity: "high", key: "attendance:tick-error", message: "בדיקת חריגי הנוכחות נכשלה", detail: { error: e } });
    }
  }
  return out;
}
