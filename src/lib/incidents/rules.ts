/**
 * Incidents — the pure rules (the owner 10.12.2026: "תמיד במצב חירום לשלוח דרך וואטסאפ כל תקלה … התקלה נלמדת ומטופלת ומדווחת לי מיידית").
 *
 * One pipeline for the whole site: `reportIncident` (incidents.server.ts) writes one row per (plant, key), and this file decides:
 *   • what is kept: `scrubText` / `scrubDetail` take out secrets (keys, tokens, passwords, connection strings) and personal data
 *     (the support redaction: phone, mail, id numbers, prices, addresses, links, internal ids). Hebrew words stay: the owner reads them;
 *   • who is told and when: severity high / critical → WhatsApp to the platform owner at once, at any hour (no quiet hours for an
 *     emergency), again after 30 minutes and after 2 hours while still open and not acknowledged, and a short "נפתר" when resolved;
 *     normal / low → the screen and the weekly summary only;
 *   • which cron is late (`staleCrons`): every Vercel cron writes a heartbeat; another cron compares it with these limits.
 * No database, no clock of its own: everything takes `now`.
 */
import { redact } from "@/lib/mes/rules/support";
import { isWorkTime } from "@/lib/mes/rules/agent-wait";
import { minuteInIsrael } from "@/lib/mes/rules/dates";
import { waMobile } from "@/lib/mes/rules/wa-sign";

export const SEVERITIES = ["low", "normal", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const isSeverity = (v: unknown): v is Severity => (SEVERITIES as readonly string[]).includes(String(v));
export const sevRank = (s: Severity) => SEVERITIES.indexOf(s);

export const STATUSES = ["open", "acknowledged", "resolved"] as const;
export type IncidentStatus = (typeof STATUSES)[number];
export const isStatus = (v: unknown): v is IncidentStatus => (STATUSES as readonly string[]).includes(String(v));

/** where in the site it happened: the screen's filter and the message's first word */
export const AREAS = ["meals", "cron", "server", "hash", "mail", "print", "attendance", "agents", "backup", "channel", "other"] as const;
export type Area = (typeof AREAS)[number];
export const areaOf = (v: unknown): Area => ((AREAS as readonly string[]).includes(String(v)) ? (v as Area) : "other");

/** WhatsApp at once (any hour, any day) — only from high up. Below: the screen and the weekly summary */
export const alertsNow = (s: Severity) => sevRank(s) >= sevRank("high");

// Quiet hours never hold a CRITICAL incident: an emergency at 03:00 on Saturday goes out at 03:00 (the owner 10.12). The notify module's quiet
// hours are for managers' routine faults and are not consulted here (tested in _test/db/incidents.test.ts).
//
// The night (14.12.2026, the owner: "קיבלתי המון התראות"; 32 WhatsApps in 36 hours, 12 of them between 23:35 and 02:50, none he could act on
// before morning): from 22:00 to 07:00 Israel only a critical incident's first message goes out. A high one opened at night is told at
// 07:00 if still open; a reminder never goes out at night, and one whose time passed in the night is dropped (the morning brings the
// "open" of what is still open, not a pile of "still open"); "נפתר" waits for 07:00 too.
export const NIGHT_FROM = 22 * 60;
export const NIGHT_TO = 7 * 60;
export const isNight = (now: Date) => {
  const m = minuteInIsrael(now);
  return m >= NIGHT_FROM || m < NIGHT_TO;
};
/** a reminder is sent within this many minutes of its time, never later (a tick that missed it does not send it hours late) */
export const REALERT_GRACE_MINUTES = 60;

/**
 * re-alert while still open and nobody acknowledged: once, 2 hours after the cycle opened. Until 14.12.2026 also at 30 minutes; the owner woke
 * to a phone full of "still open after 30 minutes" for things only he could fix later (AI credit, a clock nobody scanned): one reminder.
 * Old rows may still carry r30; it is only read, never sent again.
 */
export const REALERT_MINUTES = [120] as const;
export type AlertLevel = "open" | "r30" | "r120" | "resolved";

/**
 * A flap (14.12.2026): the system cleared an incident by itself (a heartbeat came back, a pull worked) and the same key failed again soon
 * after. Each such return used to open a new cycle with "חזרה", re-alerts and another "נפתר" — mail:pull went open / resolved / open all
 * night while the AI was out of credit. Within FLAP_HOURS of a system clear a return opens quietly: the `quiet` mark stands for "open"
 * (no message now), the 2-hour reminder still comes if it really stays open, and "נפתר" only follows a message that went out.
 * A return after a person resolved it is never quiet: the owner wrote a root cause, so a return is news.
 */
export const FLAP_HOURS = 24;
export const QUIET = "quiet";
export const isFlap = (resolvedBy: string | null | undefined, resolvedAt: string | null | undefined, now: Date, hours: number = FLAP_HOURS) =>
  resolvedBy === "system" && Boolean(resolvedAt) && now.getTime() - Date.parse(String(resolvedAt)) < (Number.isFinite(hours) && hours >= 0 ? hours : FLAP_HOURS) * 3_600_000;

export type AlertState = { severity: Severity; status: IncidentStatus; cycleAt: string };

/** which messages are due now for one cycle of one incident, given the levels already sent (or marked quiet) in this cycle */
export function dueAlerts(i: AlertState, sent: ReadonlySet<string>, now: Date): AlertLevel[] {
  if (!alertsNow(i.severity)) return [];
  const night = isNight(now);
  const quiet = sent.has(QUIET) && !sent.has("open");
  // what the owner has actually been told in this cycle
  const told = sent.has("open") || (quiet && [...sent].some((l) => /^r\d+$/.test(l)));
  if (i.status === "resolved") return told && !sent.has("resolved") && !night ? ["resolved"] : [];
  const out: AlertLevel[] = [];
  if (!sent.has("open") && !quiet && (!night || i.severity === "critical")) out.push("open");
  if (i.status === "acknowledged" || night) return out;
  const age = (now.getTime() - Date.parse(i.cycleAt)) / 60_000;
  // only the latest due re-alert, and only close to its time: a tick that was down (or the night) never sends it hours late
  const due = REALERT_MINUTES.filter((m) => age >= m && age < m + REALERT_GRACE_MINUTES);
  const last = due[due.length - 1];
  if (last !== undefined && (sent.has("open") || quiet) && !sent.has(`r${last}`)) out.push(`r${last}` as AlertLevel);
  return out;
}

/** the queue's idempotent key per incident, cycle and level (meal_wa_jobs.idem, unique per plant) */
export const INC_PREFIX = "inc";
export const incIdem = (incidentId: string, cycle: number, level: string) => `${INC_PREFIX}:${incidentId}:${cycle}:${level}`;
export const isIncIdem = (idem: string) => idem.startsWith(`${INC_PREFIX}:`);

/* ───────────── scrubbing ───────────── */

const SECRET_PATTERNS: [RegExp, string][] = [
  [/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|smtp|imap)s?:\/\/\S+/gi, "[conn]"],
  [/\bBearer\s+[\w.~+/=-]+/gi, "Bearer [secret]"],
  [/\bBasic\s+[A-Za-z0-9+/=]{8,}/g, "Basic [secret]"],
  [/\b(pass(?:word|wd)?|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|authorization|cookie|session|dsn|client[_-]?secret)(["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, "$1$2[secret]"],
  [/\b(?:sk|pk|rk|xox[abp]|ghp|gho|ghs|github_pat|vercel_blob_rw)[_-][A-Za-z0-9_-]{8,}/g, "[secret]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[secret]"],
  // a long run of key-like characters with letters AND digits (an API key, a hash): never a word the owner needs
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, "[secret]"],
];

/**
 * Links the owner needs in an alert ("להטענה: <link>") are kept when they point at a place he acts on: the site itself, Vercel's dashboard,
 * xAI's console, the repository on GitHub. 14.12.2026: the AI-credit re-alert reached him as "להטענה: [link]". Only a plain path: a link
 * with a query string, a user part or a port is scrubbed like any other (a token could ride in it).
 */
const SAFE_LINK = /\bhttps:\/\/(?:gold-mes\.vercel\.app|vercel\.com|console\.x\.ai|github\.com\/boshlatznik\/GOLD_MES)(?:\/[\w\-.~/]*)?(?:\?tab=[\w-]+)?(?![\w?#@:=&%/])/g;

/** a text before it is stored or sent: secrets first, then the personal data (support's `redact`). Cut to max */
export function scrubText(text: unknown, max = 600): string {
  let s = typeof text === "string" ? text : text == null ? "" : text instanceof Error ? text.message : String(text);
  const kept: string[] = [];
  s = s.replace(SAFE_LINK, (m) => `\uE000${kept.push(m) - 1}\uE000`);
  for (const [re, to] of SECRET_PATTERNS) s = s.replace(re, to);
  return redact(s, max).replace(/\uE000(\d+)\uE000/g, (_, n) => kept[Number(n)] ?? "[link]");
}

/** field names never kept, even after scrubbing */
const DROP_KEY = /pass|secret|token|key|cookie|auth|session|dsn|credential|email|mail|phone|tel|address|addr|price|cost|amount|iban|bank|card|national|id_?number/i;

/** a detail object: every string scrubbed, sensitive fields dropped, depth 4, 30 fields per level */
export function scrubDetail(value: unknown, depth = 0): unknown {
  if (depth > 4) return null;
  if (typeof value === "string") return scrubText(value, 300);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (value instanceof Error) return { error: scrubText(value.message, 300) };
  if (Array.isArray(value)) return value.slice(0, 30).map((v) => scrubDetail(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
      if (DROP_KEY.test(k)) continue;
      out[k] = scrubDetail(v, depth + 1);
    }
    return out;
  }
  return null;
}

/** a key is the caller's own stable name ("meals:photo-read", "cron:mail-pull"); digits that change per occurrence are not part of it */
export function cleanKey(key: string): string {
  return String(key ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 200);
}

/* ───────────── cron heartbeats ───────────── */

export type CronName = "meals-tick" | "mail-pull" | "nightly" | "ops-watch";
/** the limit after which a heartbeat is stale; `work` = counted only in work hours (the cron skips the database at night) */
export const CRON_LIMITS: Record<CronName, { minutes: number; work: boolean; severity: Severity }> = {
  "meals-tick": { minutes: 20, work: true, severity: "critical" },
  "mail-pull": { minutes: 40, work: true, severity: "critical" },
  nightly: { minutes: 26 * 60, work: false, severity: "critical" },
  // ops-watch (GitHub Actions) beats through POST /api/control/incident. Its schedule says every 30 minutes, but GitHub runs scheduled
  // workflows of this repository about twice a day (7.12–13.12: gaps of 9 to 15 hours), so the 2-hour limit was a false critical alarm
  // every night (14.12: "לא רצה 608 דקות" all night). It is a second watchdog, not the plant: stale = a whole day without a run, high
  "ops-watch": { minutes: 26 * 60, work: false, severity: "high" },
};

export type Beat = { name: string; lastOkAt: string | null; lastStartAt: string | null };

/**
 * Which crons are late now. A cron that never beat is not late (a new install, or this version not deployed long enough): it only
 * counts once it has a first heartbeat. A work-hours cron is late only in work hours, and only when its last beat is older than the
 * limit AND older than the start of today's work (so the first minutes of the morning don't alert for the night's planned silence).
 */
export function staleCrons(beats: Beat[], now: Date): { name: CronName; minutes: number }[] {
  const out: { name: CronName; minutes: number }[] = [];
  for (const [name, lim] of Object.entries(CRON_LIMITS) as [CronName, { minutes: number; work: boolean; severity: Severity }][]) {
    const b = beats.find((x) => x.name === name);
    const last = b?.lastStartAt ?? b?.lastOkAt;
    if (!last) continue;
    if (lim.work && !isWorkTime(now)) continue;
    const age = Math.floor((now.getTime() - Date.parse(last)) / 60_000);
    if (age < lim.minutes) continue;
    if (lim.work && !isWorkTime(new Date(now.getTime() - lim.minutes * 60_000))) continue;
    out.push({ name, minutes: age });
  }
  return out;
}

/** the agents' heartbeats (/api/health jobs) that are an incident in work hours: print agent, Hashavshevet sync, mail pull (the same
 * limits as scripts/ops-watch.mjs). The WhatsApp worker is `channel:relay` (selfTest / the meals relay watch) */
export const JOB_INCIDENT_LIMITS: Record<string, { minutes: number; severity: Severity; area: Area }> = {
  printAgent: { minutes: 30, severity: "high", area: "print" },
  // one of several silent two days while another prints (13.12: not the 30-minute rule, an office PC is off every evening)
  printAgentStale: { minutes: 48 * 60, severity: "normal", area: "print" },
  // an hourly scheduled task: one missed run (audit #14)
  hashSync: { minutes: 70, severity: "high", area: "hash" },
  // the Hashavshevet computer answers the site's reads all day: silent 5 minutes in work hours = an alert (the owner 16.12.2026, "גיבוי
  // אמיתי": Hashavshevet is on one computer only, so its jobs wait in the queue and the owner hears within 5 minutes)
  hashQuery: { minutes: 5, severity: "high", area: "hash" },
  mailPull: { minutes: 150, severity: "high", area: "mail" },
  // the local copy of the backup on the plant computer (audit #23): no new day for 36 hours
  localBackup: { minutes: 36 * 60, severity: "high", area: "backup" },
};

/* ───────────── texts ───────────── */

export type Texts = (key: string, vars?: Record<string, string | number>) => string;

export type AlertFacts = {
  id: string;
  area: Area;
  severity: Severity;
  message: string;
  fixHint: string;
  count: number;
  returns: number;
  plantName: string;
  firstSeen: string;
};

const deepLink = (origin: string, id: string) => `${origin}/incidents?id=${encodeURIComponent(id)}`;

/** the WhatsApp / mail text for one level. Short; the link opens the incident on the screen */
export function alertMessage(t: Texts, f: AlertFacts, level: AlertLevel, origin: string): string {
  const head = level === "resolved" ? `✅ ${t("inc.msg.resolved")}` : f.returns > 0 && level === "open" ? `🔁 ${t("inc.msg.back", { n: f.returns })}` : level === "open" ? `🚨 ${t("inc.msg.new")}` : `⏰ ${t("inc.msg.still", { min: level === "r30" ? 30 : 120 })}`;
  const lines = [`${head} · ${t(`inc.area.${f.area}`)}${f.plantName ? ` · ${f.plantName}` : ""}`, f.message];
  if (level !== "resolved") {
    if (f.count > 1) lines.push(t("inc.msg.count", { n: f.count }));
    if (f.fixHint) lines.push(`${t("inc.msg.fix")}: ${f.fixHint}`);
  }
  lines.push(deepLink(origin, f.id));
  return lines.filter(Boolean).join("\n");
}

export type WeekFacts = { opened: number; resolved: number; open: { area: Area; message: string; count: number }[]; top: { area: Area; message: string; count: number }[] };

export function weeklyMessage(t: Texts, w: WeekFacts, origin: string): string {
  const lines = [`📊 ${t("inc.week.title")}`, t("inc.week.counts", { opened: w.opened, resolved: w.resolved, open: w.open.length })];
  if (w.open.length) {
    lines.push("", t("inc.week.open"));
    for (const o of w.open.slice(0, 8)) lines.push(`• ${t(`inc.area.${o.area}`)}: ${o.message} (×${o.count})`);
  }
  if (w.top.length) {
    lines.push("", t("inc.week.top"));
    for (const o of w.top.slice(0, 5)) lines.push(`• ${t(`inc.area.${o.area}`)}: ${o.message} (×${o.count})`);
  }
  lines.push("", `${origin}/incidents`);
  return lines.join("\n");
}

/** the weekly summary: Sunday 08:00 Israel or later that day, once */
export function weeklyDue(now: Date, lastAt: string | null, israelDay: number, israelMinute: number): boolean {
  if (israelDay !== 0 || israelMinute < 8 * 60) return false;
  return !lastAt || now.getTime() - Date.parse(lastAt) > 3 * 86_400_000;
}

/** the daily self-test of the channel: once per Israeli day from 07:00 */
export function selfTestDue(now: Date, lastAt: string | null, israelMinute: number): boolean {
  if (israelMinute < 7 * 60) return false;
  return !lastAt || now.getTime() - Date.parse(lastAt) > 20 * 3_600_000;
}

/** an Israeli mobile as the WhatsApp queue wants it (9725XXXXXXXX), else null: the one rule in rules/wa-sign (code review 13.12, D1) */
export const israeliMobile = waMobile;
