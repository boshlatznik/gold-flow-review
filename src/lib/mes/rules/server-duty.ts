/**
 * A real backup for every local need of the site (the owner 16.12.2026, 08:38: "תתקדם עם התכנית. תוכנת השרת היא גיבוי אמיתי. תוודא שכך יהיה
 * לכל צרכי האתר"). Every local role runs in GOLD FLOW Server on both GOLD SERVER and MAIN SERVER; when the one doing the work is silent
 * for 2 minutes, the other takes over by itself; the servers page shows per role who is primary, who is backup, and when a drill last
 * proved the backup; a drill runs every week off hours. Pure rules: no database, no network, no clock.
 *
 * Three kinds of duty:
 *   • "single": one computer does the work at a time (the Lumen clock read, the site-down monitor). Each server beats every 30 s
 *     (POST /api/server/beat) saying which of these it is ready for; the first ready server in rank order whose beat is fresh holds it.
 *     A holder silent for TAKEOVER_S loses it to the next. A drill takes the primary out for DRILL_MINUTES.
 *   • "both": every server that has it runs it all the time (the entrance clock page, the time source, the backup copy, the offline copy):
 *     nothing to take over, the backup must simply be healthy, which the drill checks.
 *   • "own": a duty with its own takeover elsewhere (WhatsApp: the meals relay's primary / standby; printing: the print module's backup
 *     printers, thread "Fix sticker printer not found"; Hashavshevet: only where it is installed, its jobs wait in the queue; CI: GitHub).
 */

/** the duties a server beats for (single holder) */
export const BEAT_DUTIES = ["lumen", "monitor"] as const;
export type BeatDuty = (typeof BEAT_DUTIES)[number];
export const isBeatDuty = (v: unknown): v is BeatDuty => typeof v === "string" && (BEAT_DUTIES as readonly string[]).includes(v);

/** every row of the servers page's "גיבוי לכל תפקיד" table, in the order shown */
export const DUTIES = ["whatsapp", "print", "hash", "kiosk", "time", "lumen", "adkanit", "backup", "monitor", "offline", "ci"] as const;
export type Duty = (typeof DUTIES)[number];
export type DutyKind = "single" | "both" | "own";
export const DUTY_KIND: Record<Duty, DutyKind> = {
  whatsapp: "own",
  print: "own",
  hash: "own",
  kiosk: "both",
  time: "both",
  lumen: "single",
  adkanit: "own",
  backup: "both",
  monitor: "single",
  offline: "both",
  ci: "own",
};
/** the module (status.modules key, as hello reports it) that does a duty on a server */
export const DUTY_MODULE: Record<Duty, string> = {
  whatsapp: "whatsapp",
  print: "print",
  hash: "erp-hashavshevet",
  kiosk: "kiosk",
  time: "time",
  lumen: "lumen",
  adkanit: "adkanit",
  backup: "backup",
  monitor: "monitor",
  offline: "offline",
  ci: "ci-runner",
};

/** how often a server beats, and after how long without a beat its duties pass to the next server (the owner: "2 דקות שקט") */
export const BEAT_EVERY_S = 30;
export const TAKEOVER_S = 120;
/** a beat is kept this long in the store (the servers page shows "silent" after TAKEOVER_S) */
export const BEAT_TTL_S = 600;
/** how long a drill takes the primary out of its single duties: a full takeover (2 min) and two passes of the backup */
export const DRILL_MINUTES = 6;
/** the weekly drill: Saturday 21:00 Israel time (off hours: the owner's rule "רק בחלון שקט"), once a week */
export const DRILL_DAY = 6; // 0 = Sunday … 6 = Saturday
export const DRILL_HOUR = 21;
/** a drill result older than this is "not proved" on the page */
export const DRILL_STALE_DAYS = 8;

export type BeatInput = { ready: Partial<Record<BeatDuty, boolean>>; did: Partial<Record<BeatDuty, string>>; version: string; wantWaKey: boolean };

const iso = (v: unknown): string | null => (typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);

/** a beat's body, checked: only the known duties, booleans and dates; everything else dropped */
export function cleanBeat(input: unknown): BeatInput {
  const o = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const r = o.ready && typeof o.ready === "object" ? (o.ready as Record<string, unknown>) : {};
  const d = o.did && typeof o.did === "object" ? (o.did as Record<string, unknown>) : {};
  const ready: BeatInput["ready"] = {};
  const did: BeatInput["did"] = {};
  for (const k of BEAT_DUTIES) {
    if (typeof r[k] === "boolean") ready[k] = r[k] as boolean;
    const at = iso(d[k]);
    if (at) did[k] = at;
  }
  const version = typeof o.version === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(o.version) ? o.version : "";
  return { ready, did, version, wantWaKey: o.wantWaKey === true };
}

/** a beat as the store keeps it */
export type StoredBeat = { at: number; ready: BeatInput["ready"]; did: BeatInput["did"]; version: string };

/** a plant server as the duty rules see it */
export type DutyServer = { id: string; computer: string; name: string; profile: string; ring: "first" | "main"; pairedAt: string; ip: string };

/** the order in which servers hold a duty: GOLD SERVER's profile first, then the first update ring, then the oldest pairing */
export function rankServers<T extends Pick<DutyServer, "id" | "profile" | "ring" | "pairedAt">>(servers: readonly T[]): T[] {
  const weight = (s: T) => (s.profile === "gold-server" ? 0 : s.ring === "first" ? 1 : 2);
  return [...servers].sort((a, b) => weight(a) - weight(b) || Date.parse(a.pairedAt) - Date.parse(b.pairedAt) || a.id.localeCompare(b.id));
}

export type Drill = { id: string; at: number; until: number; off: string; duties: BeatDuty[]; by: string };

export const drillActive = (d: Drill | null | undefined, nowMs: number): d is Drill => !!d && nowMs >= d.at && nowMs < d.until;

const fresh = (b: StoredBeat | null | undefined, nowMs: number) => !!b && nowMs - b.at <= TAKEOVER_S * 1000;

/**
 * Who holds each single duty now: the first server in rank order whose beat is fresh and says ready. During a drill the primary (`off`)
 * is left out of the drill's duties, exactly as if it were silent. No one ready = null (the page says "no backup").
 */
export function dutyHolders(ranked: readonly Pick<DutyServer, "id">[], beats: ReadonlyMap<string, StoredBeat>, nowMs: number, drill: Drill | null = null): Record<BeatDuty, string | null> {
  const out = {} as Record<BeatDuty, string | null>;
  for (const duty of BEAT_DUTIES) {
    const skip = drillActive(drill, nowMs) && drill.duties.includes(duty) ? drill.off : null;
    out[duty] = ranked.find((s) => s.id !== skip && fresh(beats.get(s.id), nowMs) && beats.get(s.id)!.ready[duty] === true)?.id ?? null;
  }
  return out;
}

/** the duties a server holds now (the beat's answer) */
export const heldBy = (holders: Record<BeatDuty, string | null>, serverId: string): BeatDuty[] => BEAT_DUTIES.filter((d) => holders[d] === serverId);

/** the weekly drill's window: Saturday 21:00–22:59 Israel time (the 5-minute tick opens the database for drills only then) */
export function drillWindow(now: Date): boolean {
  const { day, hour } = israelDayHour(now);
  return day === DRILL_DAY && hour >= DRILL_HOUR && hour < DRILL_HOUR + 2;
}

function israelDayHour(now: Date): { day: number; hour: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  return { day: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday ?? ""), hour: Number(parts.hour) };
}

/** is it time for the weekly drill: Saturday from 21:00 Israel time, and none has run in the last 6 days */
export function drillDue(now: Date, lastAt: number | null): boolean {
  if (!drillWindow(now)) return false;
  return lastAt === null || now.getTime() - lastAt > 6 * 86_400_000;
}

// ── the drill's verdict per duty ──

export type DrillVerdict = { duty: Duty; ok: boolean; by: string; why: string };

/**
 * A single duty in a drill: proved when a server other than the primary did the work after the drill began (its beat's `did`). The
 * reason otherwise says which step failed, in words for the page.
 */
export function singleVerdict(duty: BeatDuty, drill: Drill, ranked: readonly Pick<DutyServer, "id" | "name">[], beats: ReadonlyMap<string, StoredBeat>): DrillVerdict {
  const others = ranked.filter((s) => s.id !== drill.off);
  if (!others.length) return { duty, ok: false, by: "", why: "no-backup" };
  for (const s of others) {
    const b = beats.get(s.id);
    const did = b?.did[duty] ? Date.parse(b.did[duty]!) : NaN;
    if (Number.isFinite(did) && did >= drill.at) return { duty, ok: true, by: s.name, why: "" };
  }
  const ready = others.find((s) => beats.get(s.id)?.ready[duty] === true);
  return { duty, ok: false, by: ready?.name ?? "", why: ready ? "backup-idle" : "backup-not-ready" };
}

/** a "both" duty in a drill: every server that has the module reports it healthy */
export function bothVerdict(duty: Duty, servers: readonly { name: string; state: string | null; healthy: boolean }[]): DrillVerdict {
  const have = servers.filter((s) => s.state !== null);
  if (have.length < 2) return { duty, ok: false, by: have.map((s) => s.name).join(", "), why: have.length ? "one-computer" : "none" };
  const bad = have.find((s) => !s.healthy);
  return bad ? { duty, ok: false, by: bad.name, why: "unhealthy" } : { duty, ok: true, by: have.map((s) => s.name).join(", "), why: "" };
}

/** module states that mean "doing the work" per "both" duty (any other state, or a stale copy, is not healthy) */
export const HEALTHY_STATES: Partial<Record<Duty, readonly string[]>> = {
  kiosk: ["listening"],
  time: ["running"],
  backup: ["ok"],
  offline: ["running"],
};

/** the drill results kept on a server row (status.drills): one per duty, the newest */
export type DrillRecord = { at: string; ok: boolean; by: string; why: string };
export function cleanDrills(v: unknown): Partial<Record<Duty, DrillRecord>> {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const out: Partial<Record<Duty, DrillRecord>> = {};
  for (const d of DUTIES) {
    const r = o[d] && typeof o[d] === "object" ? (o[d] as Record<string, unknown>) : null;
    const at = r ? iso(r.at) : null;
    if (!r || !at) continue;
    const s = (x: unknown, n: number) => (typeof x === "string" ? x.replace(/\p{Cc}/gu, " ").slice(0, n) : "");
    out[d] = { at, ok: r.ok === true, by: s(r.by, 80), why: s(r.why, 40) };
  }
  return out;
}

// ── the servers page's table ──

export type DutyCell = { serverId: string; name: string; state: string | null; healthy: boolean };
export type DutyRow = {
  duty: Duty;
  kind: DutyKind;
  /** the first server in rank order that has the duty, and the next one (null = none) */
  primary: DutyCell | null;
  backup: DutyCell | null;
  /** single duties: who holds it now (null = no one ready) */
  acting: string | null;
  /** what is missing for a real backup, as an i18n key under srv.duty.gap.* (null = nothing) */
  gap: string | null;
  drill: DrillRecord | null;
};

export type DutyServerFacts = DutyServer & { modules: readonly string[]; moduleStates: Readonly<Record<string, string>>; online: boolean; backupFresh: boolean };

/**
 * One row per duty for the servers page. A server "has" a duty when its module is on (hello's modules); a cell is healthy when the
 * server is online and the module's state is a working one (or, for single duties, its beat is ready).
 */
export function dutyTable(
  servers: readonly DutyServerFacts[],
  beats: ReadonlyMap<string, StoredBeat>,
  holders: Record<BeatDuty, string | null>,
  drills: Partial<Record<Duty, DrillRecord>>,
  extra: { whatsappWorkers: number; whatsappLive: number },
  nowMs: number,
): DutyRow[] {
  const ranked = rankServers(servers);
  return DUTIES.map((duty) => {
    const mod = DUTY_MODULE[duty];
    const kind = DUTY_KIND[duty];
    const have = ranked.filter((s) => s.modules.includes(mod) || s.moduleStates[mod] !== undefined);
    const cell = (s: DutyServerFacts): DutyCell => {
      const state = s.moduleStates[mod] ?? null;
      const b = beats.get(s.id);
      const healthy =
        s.online &&
        (isBeatDuty(duty)
          ? fresh(b, nowMs) && b!.ready[duty] === true
          : duty === "backup"
            ? state === "ok" && s.backupFresh
            : HEALTHY_STATES[duty]
              ? HEALTHY_STATES[duty]!.includes(state ?? "")
              : state !== null && !["error", "failed", "refused", "stopped", "restarting"].includes(state));
      return { serverId: s.id, name: s.name || s.computer, state, healthy };
    };
    const primary = have[0] ? cell(have[0]) : null;
    const backup = have[1] ? cell(have[1]) : null;
    const acting = isBeatDuty(duty) ? (servers.find((s) => s.id === holders[duty])?.name ?? null) : null;
    let gap: string | null = null;
    if (duty === "whatsapp") gap = extra.whatsappLive >= 2 ? null : extra.whatsappWorkers >= 2 ? "waScan" : "waOne";
    else if (duty === "hash") gap = "hashOne";
    else if (duty === "ci") gap = "ciGithub";
    else if (duty === "adkanit") gap = have.length === 0 ? "none" : "adkanitOne";
    else if (!primary) gap = "none";
    else if (!backup) gap = "noBackup";
    else if (!primary.healthy || !backup.healthy) gap = "unhealthy";
    const drill = drills[duty] ?? null;
    if (!gap && kind !== "own" && (!drill || !drill.ok || nowMs - Date.parse(drill.at) > DRILL_STALE_DAYS * 86_400_000)) gap = "notDrilled";
    return { duty, kind, primary, backup, acting, gap, drill };
  });
}

// ── "complete as a full backup" (the owner 16.12: "התקנה של תוכנת השרת ב main server כגיבוי הייתה צריכה להתקין גם את ..."): one tap sends the
// server the roles and the setup ticks it lacks, the same set-roles command the roles editor sends (RolesRequest.cs applies it) ──

/** every local role a backup must have (GOLD SERVER's own profile; never Hashavshevet, CI or a supplier's printing) */
export const FULL_BACKUP_ROLES = ["main", "print", "whatsapp", "attendance", "kiosk"] as const;

export type FullBackupPlan = { serverId: string; name: string; on: string[]; tickOn: string[] };

/**
 * What each GOLD SERVER / MAIN SERVER still lacks to be a full backup: the roles it is missing and the ticks that are off (time source,
 * offline copy, backup copy live: the site's SITE_TICKS less the files mirror, which is not a backup of anything). A tick is
 * read from what the server runs: the time source = host module "time", the offline copy = module "offline", the backup copy live =
 * the backup module's mode "live". An empty plan is left out.
 */
export function fullBackupPlans(
  servers: readonly { id: string; name: string; profile: string; roles: readonly string[]; modules: readonly string[]; backupMode: string | null }[],
): FullBackupPlan[] {
  const out: FullBackupPlan[] = [];
  for (const s of servers) {
    if (s.profile !== "gold-server" && s.profile !== "main-server") continue;
    const on = FULL_BACKUP_ROLES.filter((r) => !s.roles.includes(r));
    const willRun = (r: string) => s.roles.includes(r) || on.includes(r as (typeof FULL_BACKUP_ROLES)[number]);
    const tickOn: string[] = [];
    if (!s.modules.includes("time")) tickOn.push("time");
    if (willRun("main") && !s.modules.includes("offline")) tickOn.push("offline-copy");
    if (willRun("main") && s.backupMode !== "live") tickOn.push("backup");
    if (on.length || tickOn.length) out.push({ serverId: s.id, name: s.name, on: [...on], tickOn });
  }
  return out;
}
