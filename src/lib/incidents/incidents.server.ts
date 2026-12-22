/**
 * Incidents — the one pipeline every part of the site reports to (the owner 10.12.2026: "תמיד במצב חירום לשלוח דרך וואטסאפ כל תקלה …
 * התקלה נלמדת ומטופלת ומדווחת לי מיידית"). Rules: ./rules.ts. Screen: /incidents. Migration 0364.
 *
 * • `reportIncident({ plantId, area, kind, severity, key, message, detail, fixHint })`: one row per (plant, key). A repeat bumps the
 *   count; a repeat after "resolved" reopens the same row ("חזרה"). Everything is scrubbed before it is stored. It NEVER throws: a
 *   failure to report is logged and the caller's own behaviour is unchanged.
 * • high / critical → a WhatsApp to the platform owner at once, at any hour: a job in the meals WhatsApp queue (meal_wa_jobs, idem
 *   inc:<incident>:<cycle>:<level>, handed out by the relay whatever modules the plant has). When the WhatsApp worker is not alive, or no
 *   phone is set, the same text goes by mail. Re-alert after 30 minutes and 2 hours while open and not acknowledged; "נפתר" on resolve.
 * • `incidentTick` (every meals-tick): re-alerts, the cron heartbeat watchdog and the agents' heartbeats (work hours), the channel's
 *   daily self-test, the weekly summary. At night it opens the database only while something high is open (runtime-cache flag).
 * • `beat(name, phase)`: a Vercel cron's heartbeat; `/api/control/*` calls it, and a different cron watches it.
 * Who is told: the home plant's emergency WhatsApp (plant identity) and `incident_settings` mail, or else the owners of the home plant (members.phone,
 * the user table's mail). No number or address in code.
 */
import type { Sql } from "@/lib/db";
import { getSql } from "@/lib/db";
import { homePlantId } from "@/lib/mes/api/core";
import { israelYmd, minuteInIsrael } from "@/lib/mes/rules/dates";
import { isWorkTime } from "@/lib/mes/rules/agent-wait";
import { LOCAL_BACKUP_COPIES } from "@/lib/mes/rules/backup-health";
import { rolesOf } from "@/lib/mes/rules/roles";
import { makeT } from "@/lib/i18n/t";
import type { MessageKey } from "@/lib/i18n/he";
import {
  alertMessage,
  alertsNow,
  areaOf,
  cleanKey,
  CRON_LIMITS,
  dueAlerts,
  incIdem,
  isFlap,
  israeliMobile,
  isSeverity,
  JOB_INCIDENT_LIMITS,
  QUIET,
  scrubDetail,
  scrubText,
  selfTestDue,
  staleCrons,
  weeklyDue,
  weeklyMessage,
  type AlertLevel,
  type Area,
  type CronName,
  type IncidentStatus,
  type Severity,
  type Texts,
} from "./rules";


export type IncidentInput = {
  plantId?: string | null;
  area: Area | string;
  kind: string;
  severity?: Severity;
  key: string;
  message: string;
  detail?: unknown;
  fixHint?: string;
  /** a return within this many hours of a system clear opens quietly (rules.ts isFlap); default FLAP_HOURS. A printer: 1 (14.12.2026) */
  flapHours?: number;
};

export type Reported = { id: string; fresh: boolean; reopened: boolean };

/** what the pipeline needs from the outside; tests replace `mail` (no real mailbox) */
export const incidentDeps: {
  mail: (to: string[], subject: string, text: string) => Promise<void>;
} = {
  mail: async (to, subject, text) => {
    const { outPlant } = await import("@/lib/mes/trial-mail-hook");
    const from = (await outPlant()) || (await homePlantId());
    if (!from) throw new Error("no mailbox");
    const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
    await sendPlantMail(from, { to, subject, text, fromName: "GOLD FLOW · תקלות" });
  },
};

/** an alert mail never holds the caller (a cron, a server function): 15 s, then it counts as failed (audit #11: no SMTP timeout) */
export const MAIL_TIMEOUT_MS = 15_000;
const mailWithin = (to: string[], subject: string, text: string) =>
  Promise.race([incidentDeps.mail(to, subject, text), new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`mail timeout ${MAIL_TIMEOUT_MS / 1000}s`)), MAIL_TIMEOUT_MS))]);

export const siteOrigin = () => (process.env.SITE_URL?.trim() || "https://gold-mes.vercel.app").replace(/\/+$/, "");

const texts = (): Texts => {
  const { t } = makeT("he");
  return (key, vars) => t(key as MessageKey, vars);
};

// ───────────── report ─────────────

/** One incident. Never throws; null = could not be recorded (logged) */
export async function reportIncident(input: IncidentInput, opts: { sql?: Sql; now?: Date; told?: boolean } = {}): Promise<Reported | null> {
  const now = opts.now ?? new Date();
  try {
    const sql = opts.sql ?? (await getSql());
    const plantId = input.plantId || null;
    const scope = plantId ?? "";
    const key = cleanKey(input.key);
    if (!key) return null;
    const severity: Severity = isSeverity(input.severity) ? input.severity : "normal";
    const area = areaOf(input.area);
    const kind = String(input.kind || "error").slice(0, 60);
    const message = scrubText(input.message, 400) || kind;
    const detail = JSON.stringify(scrubDetail(input.detail ?? {}) ?? {});
    // 700: numbered steps with two links (a printer that moved, 14.12.2026) did not fit in 300
    const fixHint = scrubText(input.fixHint ?? "", 700);
    const at = now.toISOString();
    console.error(`[incident] ${severity} ${area}/${kind} ${key}: ${message.slice(0, 160)}`);
    const fresh = await sql<{ id: string }>`
      insert into incidents (id, plant_id, plant_scope, area, kind, severity, key, message, detail, fix_hint, first_seen, last_seen, cycle_at)
      values (${crypto.randomUUID()}, ${plantId}, ${scope}, ${area}, ${kind}, ${severity}, ${key}, ${message}, ${detail}::jsonb, ${fixHint}, ${at}::timestamptz, ${at}::timestamptz, ${at}::timestamptz)
      on conflict (plant_scope, key) do nothing
      returning id
    `;
    let out: Reported;
    if (fresh[0]) out = { id: fresh[0].id, fresh: true, reopened: false };
    else {
      // a repeat: count + 1 and the latest text; after "resolved" the same row opens again as a new cycle ("חזרה"). Within a cycle the
      // severity only rises; a new cycle takes the severity reported now (14.12.2026: a check lowered to "normal" in code stayed "high" forever)
      const upd = await sql<{ id: string; was: IncidentStatus; was_by: string; was_at: string | null }>`
        with old as (select id, status, resolved_by, to_json(resolved_at)#>>'{}' as resolved_at from incidents where plant_scope = ${scope} and key = ${key} for update)
        update incidents i set
          count = i.count + 1,
          last_seen = ${at}::timestamptz,
          message = ${message},
          detail = ${detail}::jsonb,
          fix_hint = case when ${fixHint} <> '' then ${fixHint} else i.fix_hint end,
          severity = case when old.status = 'resolved' or array_position(array['low','normal','high','critical'], ${severity}) > array_position(array['low','normal','high','critical'], i.severity) then ${severity} else i.severity end,
          status = case when old.status = 'resolved' then 'open' else i.status end,
          returns = i.returns + case when old.status = 'resolved' then 1 else 0 end,
          cycle = i.cycle + case when old.status = 'resolved' then 1 else 0 end,
          cycle_at = case when old.status = 'resolved' then ${at}::timestamptz else i.cycle_at end,
          resolved_at = case when old.status = 'resolved' then null else i.resolved_at end,
          acknowledged_at = case when old.status = 'resolved' then null else i.acknowledged_at end,
          acknowledged_by = case when old.status = 'resolved' then '' else i.acknowledged_by end
        from old where i.id = old.id
        returning i.id, old.status as was, old.resolved_by as was_by, old.resolved_at as was_at
      `;
      if (!upd[0]) return null;
      out = { id: upd[0].id, fresh: false, reopened: upd[0].was === "resolved" };
      // a flap (rules.ts isFlap): back soon after the system cleared it by itself — this cycle opens quietly, no "חזרה" message now
      if (out.reopened && isFlap(upd[0].was_by, upd[0].was_at, now, input.flapHours)) await markTold(sql, out.id, now, QUIET);
    }
    if (out.fresh || out.reopened) {
      const sev = (await sql<{ severity: Severity }>`select severity from incidents where id = ${out.id}`)[0]?.severity ?? severity;
      if (alertsNow(sev)) {
        await markOpenFlag(true);
        // told: the caller has already sent the first message (meals alertTom) — the "open" level is marked sent, so only the
        // re-alerts and "נפתר" come from here and the owner never gets the same failure twice at once
        if (opts.told) await markTold(sql, out.id, now);
        await dispatch(sql, out.id, now);
      }
    }
    return out;
  } catch (e) {
    console.error(`[incident] not recorded (${input.key}): ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
    return null;
  }
}

async function markTold(sql: Sql, incidentId: string, now: Date, level: "open" | "resolved" | typeof QUIET = "open"): Promise<void> {
  const why = level === QUIET ? "a flap: back soon after a system clear, opened quietly" : "sent by the module itself";
  await sql`
    insert into incident_alerts (id, incident_id, cycle, level, channel, error, created_at)
    select ${crypto.randomUUID()}, id, cycle, ${level}, '', ${why}, ${now.toISOString()}::timestamptz from incidents where id = ${incidentId}
    on conflict (incident_id, cycle, level) do nothing
  `;
}

/** the problem is gone by itself (a cron beats again, the worker is back): resolve the open incident of this key, if any */
export async function clearIncident(sql: Sql, plantId: string | null, key: string, now: Date, why = "", opts: { told?: boolean } = {}): Promise<boolean> {
  const r = await sql<{ id: string }>`
    update incidents set status = 'resolved', resolved_at = ${now.toISOString()}::timestamptz, resolved_by = 'system', root_cause = case when root_cause = '' then ${why.slice(0, 300)} else root_cause end
    where plant_scope = ${plantId ?? ""} and key = ${cleanKey(key)} and status <> 'resolved'
    returning id
  `;
  for (const x of r) {
    // told: the caller has already said it is back (the meals "worker is up" mail), so no second "נפתר"
    if (opts.told) await markTold(sql, x.id, now, "resolved");
    await dispatch(sql, x.id, now);
  }
  return r.length > 0;
}

// ───────────── alerts ─────────────

type IncRow = {
  id: string;
  plant_id: string | null;
  plant_name: string | null;
  area: Area;
  severity: Severity;
  status: IncidentStatus;
  message: string;
  fix_hint: string;
  count: number;
  cycle: number;
  returns: number;
  first_seen: string;
  cycle_at: string;
};

const incRow = (sql: Sql, id: string) => sql<IncRow>`
  select i.id, i.plant_id, p.name as plant_name, i.area, i.severity, i.status, i.message, i.fix_hint, i.count, i.cycle, i.returns,
         to_json(i.first_seen)#>>'{}' as first_seen, to_json(i.cycle_at)#>>'{}' as cycle_at
  from incidents i left join plants p on p.id = i.plant_id where i.id = ${id}
`;

export type Target = { phone: string | null; emails: string[]; home: string };

/** a stored chat ("9725…@c.us" or a typed phone) → 9725XXXXXXXX, or null */
export const ownerChatPhone = (chat: string | null | undefined) => israeliMobile(String(chat ?? "").replace(/@c\.us$/i, ""));

/**
 * The platform owner's WhatsApp for incidents, the same order as every module (the owner 13.12.2026: one emergency number for all alerts):
 * the home plant's emergency WhatsApp (ניהול → פרטי המפעל, emergency-contact.server.ts), else its meals owner chat, else the home
 * plant owners' members.phone. No number in code.
 */
export async function alertPhone(sql: Sql, home: string, ownerPhones: string[]): Promise<string | null> {
  const { emergencyChats } = await import("@/lib/mes/emergency-contact.server");
  for (const c of await emergencyChats(sql, home)) {
    const p = ownerChatPhone(c);
    if (p) return p;
  }
  const chat = (await sql<{ owner_chat: string }>`select owner_chat from meal_auto_settings where plant_id = ${home}`)[0]?.owner_chat;
  return ownerChatPhone(chat) ?? ownerPhones.map((p) => israeliMobile(p)).find(Boolean) ?? null;
}

/** Who gets incidents: WhatsApp to alertPhone (one source for every module); mail to incident_settings.alert_email, else the owners' mail */
export async function alertTarget(sql: Sql): Promise<Target> {
  const home = await homePlantId(sql);
  const s = (await sql<{ alert_email: string }>`select alert_email from incident_settings where id = 'platform'`)[0];
  const owners = home
    ? await sql<{ phone: string; email: string; roles: string; role: string; partner_id: string | null }>`
        select m.phone, u.email, m.roles, m.role, m.partner_id from members m join "user" u on u.id = m.user_id
        where m.plant_id = ${home} order by m.created_at, m.user_id
      `
    : [];
  const own = owners.filter((o) => o.role === "manager" && !o.partner_id && rolesOf(o.roles).includes("owner"));
  const phone = home ? await alertPhone(sql, home, own.map((o) => o.phone)) : null;
  const emails = s?.alert_email && /@/.test(s.alert_email) ? [s.alert_email.trim()] : [...new Set(own.map((o) => o.email.trim().toLowerCase()).filter((e) => /@/.test(e)))];
  return { phone, emails, home };
}

/** is a WhatsApp worker alive now (connected and polling within 15 minutes)? */
export async function relayAlive(sql: Sql, now: Date): Promise<boolean> {
  const r = await sql<{ n: number }>`select count(*)::int as n from meal_relay_workers where ok_at > ${new Date(now.getTime() - 15 * 60_000).toISOString()}::timestamptz`;
  return Number(r[0]?.n ?? 0) > 0;
}

/** what is due for one incident, each level claimed once (incident_alerts unique) before it is sent */
export async function dispatch(sql: Sql, incidentId: string, now: Date): Promise<string[]> {
  const inc = (await incRow(sql, incidentId))[0];
  if (!inc) return [];
  const sent = new Set((await sql<{ level: string }>`select level from incident_alerts where incident_id = ${incidentId} and cycle = ${inc.cycle}`).map((r) => r.level));
  const due = dueAlerts({ severity: inc.severity, status: inc.status, cycleAt: inc.cycle_at }, sent, now);
  const out: string[] = [];
  for (const level of due) {
    const claimed = await sql<{ id: string }>`
      insert into incident_alerts (id, incident_id, cycle, level, created_at) values (${crypto.randomUUID()}, ${incidentId}, ${inc.cycle}, ${level}, ${now.toISOString()}::timestamptz)
      on conflict (incident_id, cycle, level) do nothing returning id
    `;
    if (!claimed[0]) continue;
    const r = await deliver(sql, inc, level, now);
    await sql`update incident_alerts set channel = ${r.channel}, wa_job_id = ${r.job}, error = ${r.error.slice(0, 300)} where id = ${claimed[0].id}`;
    out.push(`${level}:${r.channel}`);
  }
  return out;
}

async function deliver(sql: Sql, inc: IncRow, level: AlertLevel, now: Date): Promise<{ channel: "wa" | "mail" | "wa+mail" | "none"; job: string | null; error: string }> {
  const target = await alertTarget(sql);
  const t = texts();
  const body = `GOLD FLOW\n${alertMessage(t, { id: inc.id, area: inc.area, severity: inc.severity, message: inc.message, fixHint: inc.fix_hint, count: inc.count, returns: inc.returns, plantName: inc.plant_name ?? "", firstSeen: inc.first_seen }, level, siteOrigin())}`;
  let job: string | null = null;
  const plant = inc.plant_id ?? target.home;
  if (target.phone && plant) job = await queueWa(sql, plant, target.phone, body, incIdem(inc.id, inc.cycle, level), now);
  const alive = await relayAlive(sql, now);
  let mailed = false;
  let error = "";
  if (!job || !alive) {
    if (target.emails.length) {
      try {
        await mailWithin(target.emails, `${level === "resolved" ? "✅" : "🚨"} GOLD FLOW · ${t(`inc.area.${inc.area}`)}: ${inc.message.slice(0, 80)}`, body);
        mailed = true;
      } catch (e) {
        error = `mail: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`;
      }
    } else error = "no mail address";
    if (!job) error = `${error}${error ? "; " : ""}${target.phone ? "no plant" : "no phone"}`;
  }
  if (!job && !mailed) console.error(`[incident] alert ${level} for ${inc.id} NOT delivered: ${error}`);
  return { channel: job && mailed ? "wa+mail" : job ? "wa" : mailed ? "mail" : "none", job, error };
}

/** one send_text job, real (never dry), idempotent by idem; returns the job id (the existing one on a repeat) */
async function queueWa(sql: Sql, plantId: string, phone972: string, body: string, idem: string, now: Date): Promise<string | null> {
  const r = await sql<{ id: string }>`
    insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at)
    values (${crypto.randomUUID()}, ${plantId}, 'send_text', ${`${phone972}@c.us`}, ${body}, ${idem}, false, ${now.toISOString()}::timestamptz)
    on conflict (plant_id, idem) do nothing returning id
  `;
  if (r[0]) return r[0].id;
  return (await sql<{ id: string }>`select id from meal_wa_jobs where plant_id = ${plantId} and idem = ${idem}`)[0]?.id ?? null;
}

/**
 * A WhatsApp alert that nobody sent (14.12.2026: the worker on GOLD SERVER stopped at 12:41; the 12:45 printer alert was queued because
 * the worker had been seen 4 minutes earlier, and it sat "pending" all afternoon — the owner got nothing, by WhatsApp or by mail). Every tick:
 * an incident message still in the queue after STUCK_WA_MINUTES, while no worker is alive, goes by mail once (channel → wa+mail).
 * Only alerts of the last day; the WhatsApp job stays, so it still goes out when the worker is back.
 */
export const STUCK_WA_MINUTES = 10;
export async function mailStuckAlerts(sql: Sql, now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - STUCK_WA_MINUTES * 60_000).toISOString();
  const stuck = await sql<{ id: string; incident_id: string; level: string; body: string; area: Area; message: string; error: string }>`
    select a.id, a.incident_id, a.level, w.body, i.area, i.message, a.error
    from incident_alerts a join meal_wa_jobs w on w.id = a.wa_job_id join incidents i on i.id = a.incident_id
    where a.channel = 'wa' and w.status in ('pending', 'taken') and a.created_at < ${since}::timestamptz
      and a.created_at > ${new Date(now.getTime() - 86_400_000).toISOString()}::timestamptz
    order by a.created_at limit 20
  `;
  if (!stuck.length || (await relayAlive(sql, now))) return [];
  const target = await alertTarget(sql);
  const t = texts();
  const out: string[] = [];
  for (const a of stuck) {
    if (!target.emails.length) {
      await sql`update incident_alerts set error = ${"WhatsApp stuck in the queue; no mail address"} where id = ${a.id} and error = ''`;
      continue;
    }
    try {
      await mailWithin(target.emails, `${a.level === "resolved" ? "✅" : "🚨"} GOLD FLOW · ${t(`inc.area.${a.area}`)}: ${a.message.slice(0, 80)}`, `${a.body}\n\n${t("inc.msg.waStuck")}`);
      await sql`update incident_alerts set channel = 'wa+mail' where id = ${a.id}`;
      out.push(`${a.level}:mail`);
    } catch (e) {
      await sql`update incident_alerts set error = ${`WhatsApp stuck; mail: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`.slice(0, 300)} where id = ${a.id}`;
    }
  }
  return out;
}

// ───────────── acknowledge / resolve (the screen) ─────────────

export async function acknowledgeIncident(sql: Sql, id: string, by: string, now: Date): Promise<boolean> {
  const r = await sql<{ id: string }>`
    update incidents set status = 'acknowledged', acknowledged_at = ${now.toISOString()}::timestamptz, acknowledged_by = ${by.slice(0, 80)}
    where id = ${id} and status = 'open' returning id
  `;
  return r.length > 0;
}

export async function resolveIncident(sql: Sql, id: string, by: string, rootCause: string, fixRef: string, now: Date): Promise<boolean> {
  const r = await sql<{ id: string }>`
    update incidents set status = 'resolved', resolved_at = ${now.toISOString()}::timestamptz, resolved_by = ${by.slice(0, 80)},
      root_cause = ${scrubText(rootCause, 600)}, fix_ref = ${fixRef.trim().slice(0, 300)}
    where id = ${id} and status <> 'resolved' returning id
  `;
  if (r[0]) await dispatch(sql, id, now);
  return r.length > 0;
}

// ───────────── heartbeats ─────────────

/** a Vercel cron's heartbeat. Never throws */
export async function beat(name: CronName, phase: "start" | "ok" | "error", error = "", opts: { sql?: Sql; now?: Date } = {}): Promise<void> {
  const at = (opts.now ?? new Date()).toISOString();
  try {
    const sql = opts.sql ?? (await getSql());
    if (phase === "start") await sql`insert into cron_heartbeats (name, last_start_at) values (${name}, ${at}::timestamptz) on conflict (name) do update set last_start_at = excluded.last_start_at`;
    else if (phase === "ok") await sql`insert into cron_heartbeats (name, last_ok_at) values (${name}, ${at}::timestamptz) on conflict (name) do update set last_ok_at = excluded.last_ok_at`;
    else
      await sql`
        insert into cron_heartbeats (name, last_error, last_error_at) values (${name}, ${scrubText(error, 300)}, ${at}::timestamptz)
        on conflict (name) do update set last_error = excluded.last_error, last_error_at = excluded.last_error_at
      `;
  } catch (e) {
    console.error(`[heartbeat] ${name} ${phase}: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
  }
}

/** the crons' heartbeats against their limits: a stale one is a critical incident (platform), a fresh one clears it */
export async function watchCrons(sql: Sql, now: Date, except: CronName | null = null): Promise<string[]> {
  const beats = await sql<{ name: string; last_ok_at: string | null; last_start_at: string | null }>`
    select name, to_json(last_ok_at)#>>'{}' as last_ok_at, to_json(last_start_at)#>>'{}' as last_start_at from cron_heartbeats
  `;
  const stale = staleCrons(beats.map((b) => ({ name: b.name, lastOkAt: b.last_ok_at, lastStartAt: b.last_start_at })), now).filter((s) => s.name !== except);
  const out: string[] = [];
  for (const s of stale) {
    await reportIncident(
      { area: "cron", kind: "cron-stale", severity: CRON_LIMITS[s.name].severity, key: `cron:${s.name}`, message: texts()("inc.cron.stale", { name: s.name, min: s.minutes }), fixHint: texts()("inc.cron.fix"), detail: { cron: s.name, minutes: s.minutes } },
      { sql, now },
    );
    out.push(`stale:${s.name}`);
  }
  for (const b of beats) {
    if (b.name === except || stale.some((s) => s.name === b.name)) continue;
    if (await clearIncident(sql, null, `cron:${b.name}`, now, "the heartbeat is back")) out.push(`back:${b.name}`);
  }
  return out;
}

/** the agents' heartbeats (/api/health): print agent, Hashavshevet sync, mail pull, WhatsApp worker. Work hours only */
export async function watchJobs(sql: Sql, now: Date, ages?: Record<string, unknown>): Promise<string[]> {
  if (!isWorkTime(now)) return [];
  const a = ages ?? ((await (await import("@/lib/mes/health.server")).jobAges()) as unknown as Record<string, unknown>);
  const out: string[] = [];
  // a Gmail box exists but none is connected: the pull can't run at all (audit #14: null was taken as "fine")
  if (a.mailPull === "disconnected") {
    await reportIncident({ area: "mail", kind: "mailbox-disconnected", severity: "high", key: "job:mailPull", message: texts()("inc.job.mailPull.disconnected"), fixHint: texts()("inc.job.mailPull.fix"), detail: { job: "mailPull" } }, { sql, now });
    out.push("disconnected:mailPull");
  }
  for (const [job, lim] of Object.entries(JOB_INCIDENT_LIMITS)) {
    const age = a[job];
    if (typeof age !== "number") continue;
    const key = job === "localBackup" ? "backup:local" : `job:${job}`;
    if (age > lim.minutes) {
      await reportIncident({ area: lim.area, kind: "heartbeat-stale", severity: lim.severity, key, message: texts()(`inc.job.${job}`, { min: age }), fixHint: texts()(`inc.job.${job}.fix`), detail: { job, minutes: age } }, { sql, now });
      out.push(`stale:${job}`);
    } else if (await clearIncident(sql, null, key, now, "the heartbeat is back")) out.push(`back:${job}`);
  }
  return out;
}

// ───────────── backups and GOLD FLOW Servers ─────────────

/**
 * The nightly backup (backup_runs, written by .github/workflows/backup.yml): the newest run failed, or none in 26 hours → an incident of
 * the platform (critical: no backup is an emergency); a local copy that reported an error → high for its plant. Cleared when a good run
 * lands. A GOLD FLOW Server paired 10+ minutes ago that never said hello → high for its plant. Read only, a few small queries.
 */
export async function watchBackups(sql: Sql, now: Date): Promise<string[]> {
  const out: string[] = [];
  const last = (await sql<{ status: string; day: string; made_at: string; ok_at: string | null }>`
    select status, day::text as day, to_json(made_at)#>>'{}' as made_at, (select to_json(max(made_at))#>>'{}' from backup_runs where status in ('ok', 'server')) as ok_at
    from backup_runs where status <> 'server-making' order by made_at desc limit 1
  `)[0];
  // 17.12 (the owner: "למה אין גיבוי לילי?"): a night the plant server made itself (status 'server', no cloud backup by 04:00) is a good night;
  // its lease row ('server-making') is not a run
  const good = (status: string) => status === "ok" || status === "server";
  if (last) {
    // the age of the last GOOD backup, not of the last run (audit #1: from 4.11 every run was "no-files" and nothing said so)
    const ageH = (now.getTime() - Date.parse(last.ok_at ?? last.made_at)) / 3_600_000;
    if (!good(last.status) && !last.ok_at) {
      await reportIncident({ area: "backup", kind: "backup-failed", severity: "critical", key: "backup:nightly", message: `אין אף גיבוי לילי תקין; האחרון (${last.day}) במצב ${last.status}`, fixHint: "פתחו את ריצת ה־workflow Backup ב־GitHub ובדקו את הסיבה; הריצו שוב ידנית", detail: { day: last.day, status: last.status } }, { sql, now });
      out.push("failed");
    } else if (!good(last.status) && ageH > 26) {
      await reportIncident({ area: "backup", kind: "backup-failed", severity: "critical", key: "backup:nightly", message: `הגיבוי הלילי האחרון (${last.day}) במצב ${last.status}; הגיבוי התקין האחרון לפני ${Math.floor(ageH)} שעות`, fixHint: "פתחו את ריצת ה־workflow Backup ב־GitHub ובדקו את הסיבה; הריצו שוב ידנית", detail: { day: last.day, status: last.status, hours: Math.floor(ageH) } }, { sql, now });
      out.push("failed");
    } else if (last.status === "failed") {
      await reportIncident({ area: "backup", kind: "backup-failed", severity: "critical", key: "backup:nightly", message: `הגיבוי הלילי של ${last.day} נכשל`, fixHint: "פתחו את ריצת ה־workflow Backup ב־GitHub ובדקו את הסיבה; הריצו שוב ידנית", detail: { day: last.day } }, { sql, now });
      out.push("failed");
    } else if (ageH > 26) {
      await reportIncident({ area: "backup", kind: "backup-stale", severity: "critical", key: "backup:nightly", message: `אין גיבוי לילי ${Math.floor(ageH)} שעות`, fixHint: "בדקו ב־GitHub Actions שה־workflow Backup רץ הלילה", detail: { hours: Math.floor(ageH) } }, { sql, now });
      out.push("stale");
    } else if (await clearIncident(sql, null, "backup:nightly", now, "a good backup ran")) out.push("ok");
  }
  const copies = await sql.query<{ plant_id: string; computer: string; error: string }>(`select plant_id, computer, error from ${LOCAL_BACKUP_COPIES} c where error <> '' and reported_at > $1::timestamptz`, [new Date(now.getTime() - 2 * 86_400_000).toISOString()]);
  for (const c of copies) {
    await reportIncident({ plantId: c.plant_id, area: "backup", kind: "backup-copy", severity: "high", key: "backup:copy", message: `העותק המקומי של הגיבוי במחשב ${c.computer} דיווח על תקלה: ${c.error}`, fixHint: "ניהול ← גיבוי: בדקו את המקום הפנוי והמשימה המתוזמנת במחשב" }, { sql, now });
    out.push("copy");
  }
  // A pairing whose computer paired again and said hello since is abandoned (a wizard run over, the owner 13.12: "GOLD" "didn't say hello"
  // while GOLD SERVER ran 0.17.0): not an outage, so no alert. Its row is left for the servers screen to show and the owner to remove.
  const silent = await sql<{ plant_id: string; name: string; minutes: number }>`
    select s.plant_id, s.name, floor(extract(epoch from (${now.toISOString()}::timestamptz - s.paired_at)) / 60)::int as minutes from servers s
    where s.revoked_at is null and s.last_hello_at is null and s.paired_at < ${new Date(now.getTime() - 10 * 60_000).toISOString()}::timestamptz and s.paired_at > ${new Date(now.getTime() - 7 * 86_400_000).toISOString()}::timestamptz
      and not exists (
        select 1 from servers o where o.plant_id = s.plant_id and o.id <> s.id and o.revoked_at is null and o.last_hello_at > s.paired_at
          and ((s.computer <> '' and o.computer = s.computer) or (s.name <> '' and o.name = s.name))
      )
  `;
  // an alert of a server that said hello since (or was removed, or whose pairing was abandoned) ends: it no longer comes back every half hour
  const open = await sql<{ plant_id: string | null; key: string }>`select plant_id, key from incidents where kind = 'server-no-hello' and status <> 'resolved'`;
  for (const o of open) {
    if (silent.some((sv) => sv.plant_id === o.plant_id && `server:no-hello:${sv.name}` === o.key)) continue;
    if (await clearIncident(sql, o.plant_id, o.key, now, "the server said hello (or its pairing was abandoned)")) out.push("server-back");
  }
  for (const sv of silent) {
    await reportIncident({ plantId: sv.plant_id, area: "agents", kind: "server-no-hello", severity: "high", key: `server:no-hello:${sv.name}`, message: `GOLD FLOW Server "${sv.name}" חובר לפני ${sv.minutes} דקות ולא אמר שלום`, fixHint: "בדקו במחשב שהשירות GOLD FLOW Server פועל ושיש לו אינטרנט", detail: { minutes: sv.minutes } }, { sql, now });
    out.push("server");
  }
  return out;
}

// ───────────── the channel's self-test ─────────────

export type ChannelState = { phoneSet: boolean; phoneTail: string; mailSet: boolean; relayAlive: boolean; lastTestAt: string | null; lastTestStatus: string };

export async function channelState(sql: Sql, now: Date): Promise<ChannelState> {
  const t = await alertTarget(sql);
  const last = (await sql<{ at: string; status: string; error: string }>`
    select to_json(created_at)#>>'{}' as at, status, error from meal_wa_jobs where split_part(idem, ':', 1) = 'inc' and split_part(idem, ':', 2) = 'test' order by created_at desc limit 1
  `)[0];
  return { phoneSet: Boolean(t.phone), phoneTail: t.phone ? t.phone.slice(-3) : "", mailSet: t.emails.length > 0, relayAlive: await relayAlive(sql, now), lastTestAt: last?.at ?? null, lastTestStatus: last ? `${last.status}${last.error ? `: ${last.error}` : ""}` : "" };
}

/** "בדיקת ערוץ": one real WhatsApp to the platform owner now. One a minute */
export async function queueChannelTest(sql: Sql, now: Date): Promise<"queued" | "no-phone" | "rate"> {
  const target = await alertTarget(sql);
  if (!target.phone || !target.home) return "no-phone";
  const recent = await sql`select 1 from meal_wa_jobs where split_part(idem, ':', 1) = 'inc' and split_part(idem, ':', 2) = 'test' and created_at > ${new Date(now.getTime() - 60_000).toISOString()}::timestamptz`;
  if (recent.length) return "rate";
  const m = minuteInIsrael(now);
  const hm = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  await queueWa(sql, target.home, target.phone, `GOLD FLOW\n✅ ${texts()("inc.test.msg", { hm })}\n${siteOrigin()}/incidents`, `inc:test:${crypto.randomUUID()}`, now);
  return "queued";
}

/**
 * The channel itself, every tick in work hours: nowhere to send (no phone and no mail) → a critical incident (seen on the screen and in
 * the log even though it can't be sent); a phone but no live WhatsApp worker → high (it goes by mail). Daily: records the self-test.
 */
export async function selfTest(sql: Sql, now: Date): Promise<string[]> {
  const out: string[] = [];
  const target = await alertTarget(sql);
  const t = texts();
  if (!target.phone && !target.emails.length) {
    await reportIncident({ area: "channel", kind: "channel-unset", severity: "critical", key: "channel:unset", message: t("inc.channel.unset"), fixHint: t("inc.channel.unset.fix") }, { sql, now });
    out.push("unset");
  } else if (await clearIncident(sql, null, "channel:unset", now, "a phone or mail was set")) out.push("set");
  if (isWorkTime(now)) {
    if (target.phone && !(await relayAlive(sql, now))) {
      await reportIncident({ area: "channel", kind: "relay-down", severity: "high", key: "channel:relay", message: t("inc.channel.relay"), fixHint: t("inc.channel.relay.fix") }, { sql, now });
      out.push("relay-down");
    } else if (await clearIncident(sql, null, "channel:relay", now, "the WhatsApp worker is back")) out.push("relay-up");
  }
  const s = (await sql<{ last_selftest_at: string | null }>`select to_json(last_selftest_at)#>>'{}' as last_selftest_at from incident_settings where id = 'platform'`)[0];
  if (selfTestDue(now, s?.last_selftest_at ?? null, minuteInIsrael(now))) {
    await sql`insert into incident_settings (id, last_selftest_at) values ('platform', ${now.toISOString()}::timestamptz) on conflict (id) do update set last_selftest_at = excluded.last_selftest_at`;
    out.push("daily");
  }
  return out;
}

// ───────────── the weekly summary ─────────────

export async function weeklySummary(sql: Sql, now: Date): Promise<boolean> {
  const s = (await sql<{ last_weekly_at: string | null }>`select to_json(last_weekly_at)#>>'{}' as last_weekly_at from incident_settings where id = 'platform'`)[0];
  const day = new Date(`${israelYmd(now)}T12:00:00Z`).getUTCDay();
  if (!weeklyDue(now, s?.last_weekly_at ?? null, day, minuteInIsrael(now))) return false;
  await sql`insert into incident_settings (id, last_weekly_at) values ('platform', ${now.toISOString()}::timestamptz) on conflict (id) do update set last_weekly_at = excluded.last_weekly_at`;
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const [opened, resolved, open, top] = await Promise.all([
    sql<{ n: number }>`select count(*)::int as n from incidents where first_seen > ${since}::timestamptz or (returns > 0 and cycle_at > ${since}::timestamptz)`,
    sql<{ n: number }>`select count(*)::int as n from incidents where resolved_at > ${since}::timestamptz`,
    sql<{ area: Area; message: string; count: number }>`select area, message, count from incidents where status <> 'resolved' order by array_position(array['critical','high','normal','low'], severity), last_seen desc limit 8`,
    sql<{ area: Area; message: string; count: number }>`select area, message, count from incidents where last_seen > ${since}::timestamptz order by count desc limit 5`,
  ]);
  const body = `GOLD FLOW\n${weeklyMessage(texts(), { opened: opened[0]?.n ?? 0, resolved: resolved[0]?.n ?? 0, open, top }, siteOrigin())}`;
  const target = await alertTarget(sql);
  if (target.phone && target.home) await queueWa(sql, target.home, target.phone, body, `inc:weekly:${israelYmd(now)}`, now);
  if (target.emails.length) {
    try {
      await mailWithin(target.emails, `GOLD FLOW · ${texts()("inc.week.title")}`, body);
    } catch (e) {
      console.error(`[incident] weekly mail: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
    }
  }
  return true;
}

// ───────────── the tick ─────────────

const FLAG_NS = "gold-incidents";

async function markOpenFlag(on: boolean): Promise<void> {
  if (!process.env.VERCEL) return;
  try {
    const { runtimeCacheAvailable } = await import("@/lib/mes/hash-sync-flag");
    if (!runtimeCacheAvailable()) return;
    const { getCache } = await import("@vercel/functions");
    if (on) await getCache({ namespace: FLAG_NS }).set("open", "1", { ttl: 7 * 86_400, name: "incidents" });
    else await getCache({ namespace: FLAG_NS }).delete("open");
  } catch {
    // unknown: the next work-hours tick reads the database anyway
  }
}

/** outside work hours: open the database only when something high was flagged open (else Neon sleeps all night) */
async function nightSkip(now: Date): Promise<boolean> {
  if (isWorkTime(now) || !process.env.VERCEL) return false;
  try {
    const { runtimeCacheAvailable } = await import("@/lib/mes/hash-sync-flag");
    if (!runtimeCacheAvailable()) return false;
    const { getCache } = await import("@vercel/functions");
    return !Number(await getCache({ namespace: FLAG_NS }).get("open"));
  } catch {
    return false;
  }
}

/** every meals-tick (5 minutes). `except` = the cron running now (its own heartbeat was just written). Never throws */
export async function incidentTick(now = new Date(), opts: { sql?: Sql; except?: CronName | null; ages?: Record<string, unknown> } = {}): Promise<Record<string, string>> {
  if (!opts.sql && (await nightSkip(now))) return {};
  const out: Record<string, string> = {};
  const step = async (name: string, fn: () => Promise<string[] | boolean | number>) => {
    try {
      const r = await fn();
      if (Array.isArray(r) ? r.length : r) out[name] = Array.isArray(r) ? r.join(",") : String(r);
    } catch (e) {
      out[name] = `error: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`;
    }
  };
  let sql: Sql;
  try {
    sql = opts.sql ?? (await getSql());
  } catch (e) {
    return { error: e instanceof Error ? e.message.slice(0, 160) : String(e) };
  }
  await step("crons", () => watchCrons(sql, now, opts.except ?? null));
  if (isWorkTime(now)) {
    await step("jobs", () => watchJobs(sql, now, opts.ages));
    // a printer no computer can print (16.12.2026: GOLD-SERVER's agent down after a restart while the NUC called in, no alert)
    await step("printDown", async () => (await import("@/lib/mes/print-reach.server")).watchPrintReach(sql, now));
    await step("backup", () => watchBackups(sql, now));
    // notes stuck in "sent" to Hashavshevet: alert after 2 h, back to the queue after 3 h (audit #15, the owner's yes 13.12.2026)
    await step("stuck", async () => (await import("@/lib/mes/hash-stuck.server")).stuckSentTick(sql, now));
  }
  await step("channel", () => selfTest(sql, now));
  await step("alerts", async () => {
    // open high incidents (re-alerts) and resolved ones in the last day ("נפתר" not yet sent)
    const rows = await sql<{ id: string }>`
      select id from incidents where severity in ('high', 'critical') and (status <> 'resolved' or resolved_at > ${new Date(now.getTime() - 86_400_000).toISOString()}::timestamptz)
    `;
    const did: string[] = [];
    for (const r of rows) did.push(...(await dispatch(sql, r.id, now)));
    did.push(...(await mailStuckAlerts(sql, now)));
    const open = (await sql<{ n: number }>`select count(*)::int as n from incidents where severity in ('high', 'critical') and status <> 'resolved'`)[0]?.n ?? 0;
    await markOpenFlag(open > 0);
    return did;
  });
  await step("weekly", () => weeklySummary(sql, now));
  return out;
}

