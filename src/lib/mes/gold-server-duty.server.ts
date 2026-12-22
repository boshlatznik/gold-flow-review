/**
 * Who does each local duty now, and the weekly drill that proves the backup (the owner 16.12.2026: "תוכנת השרת היא גיבוי אמיתי. תוודא שכך
 * יהיה לכל צרכי האתר"). The rules are in rules/server-duty.ts; this file holds the state.
 *
 *   POST /api/server/beat  { version, ready: { lumen, monitor }, did: { lumen, monitor }, wantWaKey? }   every 30 s from every plant server
 *     → { active: ["lumen", …], every, peers: [{ computer, ip, holds }], monitor: { topic } | null, whatsapp?: { key, workerId } }
 *
 * • The beats live in the temporary store (hash-wake.server.ts store(): Vercel's runtime cache), not in Neon: 2 servers × 2 a minute
 *   must not keep the database awake day and night. A lost beat only means the next one, 30 s later, counts.
 * • The drill's results are written to Neon once a week, on the row of the server that proved them (servers.status.drills).
 * • The WhatsApp worker key for a server without one (a backup like MAIN SERVER) is issued here on its own authenticated beat, so no one
 *   copies a key by hand: a new key replaces the old one of that server's worker only. The key is answered once and only its sha256 kept.
 * • The monitor's ntfy topic: GOLD_MONITOR_NTFY_TOPIC when set (the old monitor's channel, so the phone needs nothing new), else one
 *   derived from the site's secret for this plant. Only plant servers with the monitor module get it.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { homePlantId } from "@/lib/mes/api/core";
import {
  BEAT_DUTIES,
  BEAT_EVERY_S,
  BEAT_TTL_S,
  DRILL_MINUTES,
  DUTY_MODULE,
  HEALTHY_STATES,
  bothVerdict,
  cleanBeat,
  cleanDrills,
  drillActive,
  drillDue,
  drillWindow,
  dutyHolders,
  dutyTable,
  fullBackupPlans,
  heldBy,
  rankServers,
  singleVerdict,
  type BeatDuty,
  type Drill,
  type DrillRecord,
  type DrillVerdict,
  type Duty,
  type DutyRow,
  type DutyServer,
  type FullBackupPlan,
  type StoredBeat,
} from "@/lib/mes/rules/server-duty";
import { backupFacts, modulesFor, statusSummary, type ServerKind } from "@/lib/mes/rules/gold-server";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

const beatKey = (sid: string) => `dutyb:${sid}`;
const serversKey = (plant: string) => `dutysrv:${plant}`;
const drillKey = (plant: string) => `dutydrill:${plant}`;
/** some plant has a drill not judged yet (the 5-minute tick opens the database for it) */
const PENDING_KEY = "dutydrill:pending";
const SERVERS_TTL_S = 300;
/** the drill stays in the store until it is judged (the 5-minute tick), and a while after so the page shows it */
const DRILL_TTL_S = (DRILL_MINUTES + 60) * 60;

async function store() {
  return (await import("@/lib/mes/hash-wake.server")).store();
}

type PlantServer = DutyServer & { modules: string[] };

/** the plant's paired servers (plant kind, not revoked), from the store for 5 minutes */
async function plantServers(sql: Sql, plantId: string, fresh = false): Promise<PlantServer[]> {
  const s = await store();
  if (!fresh) {
    const hit = await s.get<PlantServer[]>(serversKey(plantId));
    if (hit) return hit;
  }
  const rows = await sql<{ id: string; computer: string; name: string; profile: string | null; ring: "first" | "main"; paired_at: string; ip: string | null; modules: unknown; kind: ServerKind }>`
    select id, computer, name, profile, ring, to_json(paired_at)#>>'{}' as paired_at, status->'modules'->'kiosk'->>'ip' as ip, modules, kind
    from servers where plant_id = ${plantId} and kind = 'plant' and revoked_at is null
    order by paired_at limit 20
  `;
  const out = rows.map((r) => ({
    id: r.id,
    computer: r.computer,
    name: r.name || r.computer,
    profile: r.profile ?? "",
    ring: r.ring,
    pairedAt: r.paired_at,
    ip: typeof r.ip === "string" && /^(10|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(r.ip) ? r.ip : "",
    modules: modulesFor(r.kind, r.modules),
  }));
  await s.set(serversKey(plantId), out, SERVERS_TTL_S);
  return out;
}

async function beatsOf(ids: readonly string[]): Promise<Map<string, StoredBeat>> {
  const s = await store();
  const out = new Map<string, StoredBeat>();
  for (const id of ids) {
    const b = await s.get<StoredBeat>(beatKey(id));
    if (b && typeof b.at === "number") out.set(id, b);
  }
  return out;
}

async function currentDrill(plantId: string): Promise<(Drill & { done?: boolean; waJob?: string; waWorker?: string }) | null> {
  return (await (await store()).get<Drill & { done?: boolean; waJob?: string; waWorker?: string }>(drillKey(plantId))) ?? null;
}

/** the monitor's ntfy topic for a plant (see the header) */
export function monitorTopic(plantId: string, env: Record<string, string | undefined> = process.env): string | null {
  const set = env.GOLD_MONITOR_NTFY_TOPIC?.trim();
  if (set && /^[A-Za-z0-9_-]{6,64}$/.test(set)) return set;
  const secret = env.GOLD_SERVER_TOKEN_SECRET?.trim();
  if (!secret || secret.length < 32) return null;
  return `goldflow-${createHmac("sha256", secret).update(`ntfy\n${plantId}`).digest("hex").slice(0, 24)}`;
}

/** the meals worker id of a server that gets its key here: stable per server, never "bot-box" or "gold-server" (the existing ones) */
export const serverWorkerId = (serverId: string) => `gfs-${serverId.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 12)}`;

/** a new worker key for this server's own worker (standby): the old key of that worker stops at once */
async function issueWorkerKey(sql: Sql, serverId: string, computer: string): Promise<{ key: string; workerId: string }> {
  const workerId = serverWorkerId(serverId);
  const key = `gfw_${randomBytes(24).toString("hex")}`;
  const hash = createHash("sha256").update(key).digest("hex");
  await sql`
    insert into meal_relay_workers (worker_id, role, token_hash, token_created_at, computer)
    values (${workerId}, 'standby', ${hash}, now(), ${computer.slice(0, 60)})
    on conflict (worker_id) do update set token_hash = excluded.token_hash, token_created_at = excluded.token_created_at
  `;
  console.log(`[server-duty] worker key issued to ${workerId} (${computer})`);
  return { key, workerId };
}

/** POST /api/server/beat (the token already passed the cached check: a plant server, not revoked, of this plant) */
export async function handleBeat(sql: Sql, claims: { sid: string; pid: string; kind: ServerKind }, input: Record<string, unknown>, now: Date): Promise<Response> {
  if (claims.kind !== "plant") return json({ ok: false, error: "plant servers only" }, 403);
  const b = cleanBeat(input);
  const s = await store();
  const mine: StoredBeat = { at: now.getTime(), ready: b.ready, did: b.did, version: b.version };
  await s.set(beatKey(claims.sid), mine, BEAT_TTL_S);
  let servers = await plantServers(sql, claims.pid);
  // a server paired after the list was cached: read it again once
  if (!servers.some((x) => x.id === claims.sid)) servers = await plantServers(sql, claims.pid, true);
  const ranked = rankServers(servers);
  const beats = await beatsOf(ranked.filter((x) => x.id !== claims.sid).map((x) => x.id));
  beats.set(claims.sid, mine);
  const drill = await currentDrill(claims.pid);
  const holders = dutyHolders(ranked, beats, now.getTime(), drill);
  const me = ranked.find((x) => x.id === claims.sid);
  const modules = me?.modules ?? [];
  let whatsapp: { key: string; workerId: string } | undefined;
  // the meals relay is shared and has no plant column (0319): only the home plant's servers get a worker of their own
  if (b.wantWaKey && modules.includes("whatsapp") && me && claims.pid === (await homePlantId(sql))) whatsapp = await issueWorkerKey(sql, me.id, me.computer || me.name);
  const server = { id: claims.sid, plant_id: claims.pid };
  const topic = modules.includes("monitor") ? monitorTopic(server.plant_id) : null;
  return json({
    ok: true,
    active: heldBy(holders, server.id),
    every: BEAT_EVERY_S,
    drill: drillActive(drill, now.getTime()) ? { until: new Date(drill.until).toISOString(), off: drill.off === server.id } : null,
    // the other servers: their LAN address and what they hold, so a backup can tell from the LAN whether the holder lives (monitor)
    peers: ranked.filter((x) => x.id !== server.id).map((x) => ({ computer: x.computer, ip: x.ip, holds: heldBy(holders, x.id) })),
    monitor: topic ? { topic } : null,
    ...(whatsapp ? { whatsapp } : {}),
  });
}

// ── the servers page ──

export type DutyScreen = { rows: DutyRow[]; drill: { at: string; until: string; running: boolean; by: string } | null; lastDrillAt: string | null; topic: string | null; full: FullBackupPlan[] };

type StatusRow = { id: string; computer: string; name: string; profile: string | null; ring: "first" | "main"; paired_at: string; kind: ServerKind; roles: unknown; modules: unknown; status: Record<string, unknown> | null; last_hello_at: string | null };

async function statusRows(sql: Sql, plantId: string): Promise<StatusRow[]> {
  return sql<StatusRow>`
    select id, computer, name, profile, ring, to_json(paired_at)#>>'{}' as paired_at, kind, roles, modules, status, to_json(last_hello_at)#>>'{}' as last_hello_at
    from servers where plant_id = ${plantId} and kind = 'plant' and revoked_at is null order by paired_at limit 20
  `;
}

const ONLINE_MS = 35 * 60_000;
const BACKUP_FRESH_MS = 36 * 3_600_000;

function factsOf(rows: readonly StatusRow[], nowMs: number) {
  return rows.map((r) => {
    const sum = statusSummary(r.status);
    const bk = backupFacts((r.status?.modules as Record<string, unknown> | undefined)?.backup);
    const newest = bk?.latestDay ? Date.parse(`${bk.latestDay}T23:59:59Z`) : NaN;
    return {
      id: r.id,
      computer: r.computer,
      name: r.name || r.computer,
      profile: r.profile ?? "",
      ring: r.ring,
      pairedAt: r.paired_at,
      ip: "",
      modules: modulesFor(r.kind, r.modules) as string[],
      moduleStates: sum.moduleStates,
      online: !!r.last_hello_at && nowMs - Date.parse(r.last_hello_at) <= ONLINE_MS,
      backupFresh: Number.isFinite(newest) && nowMs - newest <= BACKUP_FRESH_MS,
    };
  });
}

/** every drill result kept on the plant's rows: the newest per duty */
function drillsOf(rows: readonly StatusRow[]): Partial<Record<Duty, DrillRecord>> {
  const out: Partial<Record<Duty, DrillRecord>> = {};
  for (const r of rows)
    for (const [d, rec] of Object.entries(cleanDrills(r.status?.drills)) as [Duty, DrillRecord][])
      if (!out[d] || Date.parse(rec.at) > Date.parse(out[d]!.at)) out[d] = rec;
  return out;
}

async function waWorkers(sql: Sql, plantId: string, now: Date): Promise<{ whatsappWorkers: number; whatsappLive: number }> {
  // the shared relay (no plant column, 0319) is the home plant's: another plant has no WhatsApp backup to show
  if (plantId !== (await homePlantId(sql))) return { whatsappWorkers: 0, whatsappLive: 0 };
  const rows = await sql<{ seen_at: string | null; ok_at: string | null; wa_state: string }>`
    select to_json(seen_at)#>>'{}' as seen_at, to_json(ok_at)#>>'{}' as ok_at, wa_state from meal_relay_workers
  `.catch(() => []);
  const seen = rows.filter((w) => w.seen_at && now.getTime() - Date.parse(w.seen_at) < 7 * 86_400_000);
  const live = seen.filter((w) => w.wa_state === "connected" && w.ok_at && now.getTime() - Date.parse(w.ok_at) < 10 * 60_000);
  return { whatsappWorkers: seen.length, whatsappLive: live.length };
}

export async function dutyScreen(sql: Sql, plantId: string, now = new Date()): Promise<DutyScreen> {
  const rows = await statusRows(sql, plantId);
  const facts = factsOf(rows, now.getTime());
  const ranked = rankServers(facts);
  const beats = await beatsOf(ranked.map((x) => x.id));
  const drill = await currentDrill(plantId);
  const holders = dutyHolders(ranked, beats, now.getTime(), drill);
  const drills = drillsOf(rows);
  const table = dutyTable(facts, beats, holders, drills, await waWorkers(sql, plantId, now), now.getTime());
  const last = Object.values(drills).reduce<string | null>((m, d) => (d && (!m || Date.parse(d.at) > Date.parse(m)) ? d.at : m), null);
  return {
    rows: table,
    drill: drill ? { at: new Date(drill.at).toISOString(), until: new Date(drill.until).toISOString(), running: !drill.done, by: drill.by } : null,
    lastDrillAt: last,
    topic: facts.some((f) => f.modules.includes("monitor")) ? monitorTopic(plantId) : null,
    full: fullBackupPlans(
      rows.map((r) => {
        const bk = (r.status?.modules as Record<string, unknown> | undefined)?.backup;
        const mode = bk && typeof bk === "object" ? (bk as Record<string, unknown>).mode : null;
        const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
        return { id: r.id, name: r.name || r.computer, profile: r.profile ?? "", roles: list(r.roles), modules: list(r.modules), backupMode: typeof mode === "string" ? mode : null };
      }),
    ),
  };
}

// ── the drill ──

export class DrillError extends Error {}

/**
 * Start a drill now: the primary (first in rank) leaves its single duties for DRILL_MINUTES, and a WhatsApp test goes out through the
 * backup worker only. Nothing is stopped on any computer: the site simply answers the primary's beat without the duties.
 */
export async function startDrill(sql: Sql, plantId: string, by: string, now = new Date()): Promise<Drill> {
  const existing = await currentDrill(plantId);
  if (existing && !existing.done) throw new DrillError("running");
  const ranked = rankServers(await plantServers(sql, plantId, true));
  if (ranked.length < 2) throw new DrillError("one-computer");
  const drill: Drill & { waJob?: string; waWorker?: string } = {
    id: crypto.randomUUID(),
    at: now.getTime(),
    until: now.getTime() + DRILL_MINUTES * 60_000,
    off: ranked[0]!.id,
    duties: [...BEAT_DUTIES],
    by: by.slice(0, 60),
  };
  const wa = await queueWhatsappDrill(sql, plantId, now).catch((e) => {
    console.error("[server-duty] whatsapp drill", e instanceof Error ? e.message : e);
    return null;
  });
  if (wa) Object.assign(drill, wa);
  await (await store()).set(drillKey(plantId), drill, DRILL_TTL_S);
  await (await store()).set(PENDING_KEY, true, DRILL_TTL_S);
  console.log(`[server-duty] drill ${drill.id} for ${plantId}: ${ranked[0]!.computer} leaves ${drill.duties.join(", ")} until ${new Date(drill.until).toISOString()}`);
  return drill;
}

/** a test message through a connected worker that is NOT the meals primary: proves the WhatsApp backup sends */
async function queueWhatsappDrill(sql: Sql, plantId: string, now: Date): Promise<{ waJob: string; waWorker: string } | null> {
  const { alertPhone } = await import("@/lib/incidents/incidents.server");
  const phone = await alertPhone(sql, plantId, []);
  if (!phone || plantId !== (await homePlantId(sql))) return null;
  const edge = new Date(now.getTime() - 10 * 60_000).toISOString();
  const w = (
    await sql<{ worker_id: string }>`
      select worker_id from meal_relay_workers where role = 'standby' and wa_state = 'connected' and ok_at > ${edge}::timestamptz order by ok_at desc limit 1
    `
  )[0];
  if (!w) return null;
  const id = crypto.randomUUID();
  const hm = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  await sql`
    insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at)
    values (${id}, ${plantId}, 'send_text', ${`${phone}@c.us`}, ${`GOLD FLOW · תרגיל גיבוי שבועי ${hm}: ההודעה הזו נשלחה מעותק הגיבוי של הוואטסאפ (${w.worker_id}). אין צורך לעשות כלום.`},
      ${`wtest:${w.worker_id}:${crypto.randomUUID()}`}, false, ${now.toISOString()}::timestamptz)
  `;
  return { waJob: id, waWorker: w.worker_id };
}

/** a finished drill's verdicts (pure apart from the reads), one per duty the drill could judge */
export async function judgeDrill(sql: Sql, plantId: string, drill: Drill & { waJob?: string; waWorker?: string }): Promise<DrillVerdict[]> {
  const rows = await statusRows(sql, plantId);
  const facts = factsOf(rows, drill.until);
  const ranked = rankServers(facts);
  const beats = await beatsOf(ranked.map((x) => x.id));
  const out: DrillVerdict[] = BEAT_DUTIES.filter((d) => drill.duties.includes(d)).map((d) => singleVerdict(d, drill, ranked, beats));
  for (const duty of ["kiosk", "time", "backup", "offline"] as Duty[]) {
    const mod = DUTY_MODULE[duty];
    const have = facts.filter((f) => f.modules.includes(mod) || f.moduleStates[mod] !== undefined);
    out.push(
      bothVerdict(
        duty,
        have.map((f) => {
          const state = f.moduleStates[mod] ?? null;
          const healthy = f.online && (HEALTHY_STATES[duty] ?? []).includes(state ?? "") && (duty !== "backup" || f.backupFresh);
          return { name: f.name, state, healthy };
        }),
      ),
    );
  }
  if (drill.waJob) {
    const job = (await sql<{ status: string }>`select status from meal_wa_jobs where id = ${drill.waJob} and plant_id = ${plantId}`)[0];
    out.push({ duty: "whatsapp", ok: job?.status === "done", by: drill.waWorker ?? "", why: job?.status === "done" ? "" : `job-${job?.status ?? "missing"}` });
  } else out.push({ duty: "whatsapp", ok: false, by: "", why: "no-backup" });
  return out;
}

/** keep each verdict on the row of the server that proved it (or the primary's), merged into status.drills */
async function keepVerdicts(sql: Sql, plantId: string, drill: Drill, verdicts: DrillVerdict[]) {
  const servers = await plantServers(sql, plantId, true);
  const byName = new Map(servers.map((s) => [s.name, s.id]));
  const at = new Date(drill.until).toISOString();
  const per = new Map<string, Record<string, DrillRecord>>();
  for (const v of verdicts) {
    const sid = byName.get(v.by.split(", ")[0] ?? "") ?? drill.off;
    const m = per.get(sid) ?? {};
    m[v.duty] = { at, ok: v.ok, by: v.by, why: v.why };
    per.set(sid, m);
  }
  for (const [sid, recs] of per) {
    await sql`
      update servers set status = jsonb_set(case when jsonb_typeof(status) = 'object' then status else '{}'::jsonb end, '{drills}',
        coalesce(status->'drills', '{}'::jsonb) || ${JSON.stringify(recs)}::jsonb)
      where id = ${sid} and plant_id = ${plantId}
    `;
  }
}

const DUTY_HE: Record<Duty, string> = {
  whatsapp: "וואטסאפ",
  print: "הדפסה",
  hash: "חשבשבת",
  kiosk: "שעון כניסה",
  time: "מקור זמן",
  lumen: "שעון לומן",
  adkanit: "עדכנית",
  backup: "גיבוי מקומי",
  monitor: "ניטור האתר",
  offline: "עותק לא מקוון",
  ci: "בדיקות CI",
};
const WHY_HE: Record<string, string> = {
  "no-backup": "אין מחשב גיבוי",
  "backup-idle": "הגיבוי מוכן אבל לא עבד",
  "backup-not-ready": "הגיבוי לא מוכן",
  "one-computer": "רק במחשב אחד",
  none: "לא מותקן",
  unhealthy: "לא תקין",
};

/** the WhatsApp / mail text of a drill's result (a message, not a screen) */
export function drillSummary(verdicts: DrillVerdict[]): string {
  const bad = verdicts.filter((v) => !v.ok);
  const lines = verdicts.map((v) => `${v.ok ? "✅" : "❌"} ${DUTY_HE[v.duty]}${v.by ? ` · ${v.by}` : ""}${v.ok ? "" : ` · ${WHY_HE[v.why] ?? v.why}`}`);
  return [bad.length ? `תרגיל הגיבוי השבועי: ${bad.length} תפקידים בלי גיבוי שעובד` : "תרגיל הגיבוי השבועי: כל הגיבויים עבדו", ...lines].join("\n");
}

async function sendSummary(sql: Sql, plantId: string, drillId: string, text: string, now: Date) {
  const { alertPhone } = await import("@/lib/incidents/incidents.server");
  const phone = await alertPhone(sql, plantId, []);
  if (!phone) return;
  await sql`
    insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at)
    values (${crypto.randomUUID()}, ${plantId}, 'send_text', ${`${phone}@c.us`}, ${`GOLD FLOW · ${text}`}, ${`drill:${drillId}`}, false, ${now.toISOString()}::timestamptz)
    on conflict do nothing
  `;
}

/**
 * The 5-minute tick (/api/control/meals-tick): start the weekly drill on Saturday from 21:00 Israel time, and judge a drill whose time
 * is over: verdicts on the rows, one incident when something failed (cleared when all pass), and the summary to the owner.
 */
export async function drillTick(getSql: () => Promise<Sql>, now = new Date()): Promise<string[]> {
  const out: string[] = [];
  // the database only when a drill waits to be judged or the weekly window is open: Neon sleeps the rest of the night
  const pending = await (await store()).get<boolean>(PENDING_KEY);
  if (!pending && !drillWindow(now)) return out;
  const sql = await getSql();
  let running = false;
  const plants = await sql<{ plant_id: string }>`select plant_id from servers where kind = 'plant' and revoked_at is null group by plant_id having count(*) >= 2`;
  for (const { plant_id: plantId } of plants) {
    const drill = await currentDrill(plantId);
    if (drill && !drill.done && now.getTime() >= drill.until) {
      const verdicts = await judgeDrill(sql, plantId, drill);
      await keepVerdicts(sql, plantId, drill, verdicts);
      await (await store()).set(drillKey(plantId), { ...drill, done: true }, DRILL_TTL_S);
      const summary = drillSummary(verdicts);
      const { reportIncident, clearIncident } = await import("@/lib/incidents/incidents.server");
      const bad = verdicts.filter((v) => !v.ok);
      if (bad.length)
        await reportIncident(
          { plantId, area: "server", kind: "backup-drill", severity: "normal", key: `drill:${plantId}`, message: summary, fixHint: "ניהול → שרתים → גיבוי לכל תפקיד: מה חסר בכל שורה" },
          { sql, now },
        );
      else await clearIncident(sql, plantId, `drill:${plantId}`, now, "every backup worked in the drill");
      // the weekly result to the owner (the owner's rule: "פעם בשבוע תקבל תוצאת תרגיל הגיבוי"), through whichever worker sends now
      await sendSummary(sql, plantId, drill.id, summary, now).catch((e) => console.error("[server-duty] summary", e instanceof Error ? e.message : e));
      out.push(`drill:${plantId}:${bad.length ? "failed" : "ok"}`);
      continue;
    }
    if (drill && !drill.done) {
      running = true;
      continue;
    }
    const rows = await statusRows(sql, plantId);
    const last = Object.values(drillsOf(rows)).reduce<number | null>((m, d) => (d ? Math.max(m ?? 0, Date.parse(d.at)) : m), null);
    if (drillDue(now, last)) {
      const started = await startDrill(sql, plantId, "weekly", now).then(
        () => true,
        (e) => (out.push(`drill:${plantId}:not-started:${e instanceof Error ? e.message : e}`), false),
      );
      if (started) {
        running = true;
        out.push(`drill:${plantId}:started`);
      }
    }
  }
  if (!running && pending) await (await store()).set(PENDING_KEY, false, 60);
  return out;
}

export type { BeatDuty };
