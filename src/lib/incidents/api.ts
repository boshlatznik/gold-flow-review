/**
 * The "תקלות" screen's server functions (/incidents, the owner 10.12.2026). Owner and administration manager of a plant see their plant's
 * incidents; the platform owner (owner of the home plant) sees every plant's and the platform's own (cron, channel) and sets the alert
 * phone / mail. Acknowledge and resolve (root cause + a link, e.g. the PR) are for owner / admin of the incident's plant, or the platform
 * owner. Everything else about incidents is server-only (incidents.server.ts), imported inside the handlers.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { MesError, obj, requireMember, requireRole, settle, str, type Member, type Result } from "@/lib/mes/api/core";
import { AREAS, isSeverity, isStatus, type Area, type IncidentStatus, type Severity } from "./rules";

export type IncidentRow = {
  id: string;
  plantId: string | null;
  plantName: string;
  area: Area;
  kind: string;
  severity: Severity;
  status: IncidentStatus;
  message: string;
  fixHint: string;
  count: number;
  returns: number;
  firstSeen: string;
  lastSeen: string;
  acknowledgedAt: string | null;
  acknowledgedBy: string;
  resolvedAt: string | null;
  resolvedBy: string;
  rootCause: string;
  fixRef: string;
};
export type IncidentDetail = IncidentRow & { key: string; detail: string; alerts: { cycle: number; level: string; channel: string; error: string; at: string; job: string }[] };
export type ChannelView = { phoneSet: boolean; phoneTail: string; mailSet: boolean; relayAlive: boolean; lastTestAt: string | null; lastTestStatus: string; ownPhone: string; ownMail: string };
export type IncidentsView = { platform: boolean; rows: IncidentRow[]; open: number; plants: { id: string; name: string }[]; channel: ChannelView | null };

async function who(userId: string): Promise<{ m: Member; platform: boolean; sql: Sql }> {
  const m = await requireMember(userId);
  requireRole(m, "admin");
  const sql = await getSql();
  const { isPlatformOwner } = await import("@/lib/mes/support-mail.server");
  return { m, platform: await isPlatformOwner(sql, m), sql };
}

type Raw = {
  id: string;
  plant_id: string | null;
  plant_name: string | null;
  area: Area;
  kind: string;
  severity: Severity;
  status: IncidentStatus;
  message: string;
  fix_hint: string;
  count: number;
  returns: number;
  first_seen: string;
  last_seen: string;
  acknowledged_at: string | null;
  acknowledged_by: string;
  resolved_at: string | null;
  resolved_by: string;
  root_cause: string;
  fix_ref: string;
};

const toRow = (r: Raw): IncidentRow => ({
  id: r.id,
  plantId: r.plant_id,
  plantName: r.plant_name ?? "",
  area: r.area,
  kind: r.kind,
  severity: r.severity,
  status: r.status,
  message: r.message,
  fixHint: r.fix_hint,
  count: r.count,
  returns: r.returns,
  firstSeen: r.first_seen,
  lastSeen: r.last_seen,
  acknowledgedAt: r.acknowledged_at,
  acknowledgedBy: r.acknowledged_by,
  resolvedAt: r.resolved_at,
  resolvedBy: r.resolved_by,
  rootCause: r.root_cause,
  fixRef: r.fix_ref,
});

export type ListInput = { status: IncidentStatus | "" | "active"; area: Area | ""; plant: string; q: string };

const listInput = (input: unknown): ListInput => {
  const o = obj(input);
  const status = str(o.status, 20);
  const area = str(o.area, 20);
  return {
    status: status === "active" || isStatus(status) ? (status as ListInput["status"]) : "",
    area: (AREAS as readonly string[]).includes(area) ? (area as Area) : "",
    plant: str(o.plant, 80),
    q: str(o.q, 80),
  };
};

/** the list: open (and acknowledged) first by severity, then the newest. A plant manager: their plant only. Platform owner: all + platform */
export async function listIncidents(sql: Sql, scope: { plantId: string; platform: boolean }, f: ListInput): Promise<IncidentRow[]> {
  const q = f.q ? `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : "";
  const rows = await sql<Raw>`
    select i.id, i.plant_id, p.name as plant_name, i.area, i.kind, i.severity, i.status, i.message, i.fix_hint, i.count, i.returns,
           to_json(i.first_seen)#>>'{}' as first_seen, to_json(i.last_seen)#>>'{}' as last_seen, to_json(i.acknowledged_at)#>>'{}' as acknowledged_at,
           i.acknowledged_by, to_json(i.resolved_at)#>>'{}' as resolved_at, i.resolved_by, i.root_cause, i.fix_ref
    from incidents i left join plants p on p.id = i.plant_id
    where (${scope.platform}::boolean or i.plant_scope = ${scope.plantId})
      and (${f.plant} = '' or i.plant_scope = ${f.plant === "platform" ? "" : f.plant})
      and (${f.status} = '' or (${f.status} = 'active' and i.status <> 'resolved') or i.status = ${f.status})
      and (${f.area} = '' or i.area = ${f.area})
      and (${q} = '' or i.message ilike ${q} or i.kind ilike ${q} or i.key ilike ${q} or i.root_cause ilike ${q} or i.fix_ref ilike ${q})
    order by case when i.status = 'resolved' then 1 else 0 end, array_position(array['critical','high','normal','low'], i.severity), i.last_seen desc
    limit 300
  `;
  return rows.map(toRow);
}

async function view(sql: Sql, m: Member, platform: boolean, f: ListInput): Promise<IncidentsView> {
  const rows = await listIncidents(sql, { plantId: m.plantId, platform }, f);
  const open = (await sql<{ n: number }>`select count(*)::int as n from incidents where status <> 'resolved' and (${platform}::boolean or plant_scope = ${m.plantId})`)[0]?.n ?? 0;
  const plants = platform ? await sql<{ id: string; name: string }>`select distinct p.id, p.name from incidents i join plants p on p.id = i.plant_id order by p.name` : [];
  let channel: ChannelView | null = null;
  if (platform) {
    const srv = await import("@/lib/incidents/incidents.server");
    const st = await srv.channelState(sql, new Date());
    const own = (await sql<{ alert_email: string }>`select alert_email from incident_settings where id = 'platform'`)[0];
    const { homePlantId } = await import("@/lib/mes/api/core");
    // the number itself is set in one place, the plant identity's emergency WhatsApp (the owner 13.12.2026); the screen only shows it
    const home = await homePlantId(sql);
    const phone = home ? await srv.alertPhone(sql, home, []) : null;
    channel = { ...st, ownPhone: phone ?? "", ownMail: own?.alert_email ?? "" };
  }
  return { platform, rows, open, plants, channel };
}

export const getIncidents = createServerFn({ method: "POST" })
  .validator(listInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<IncidentsView>> =>
    settle(async () => {
      const { m, platform, sql } = await who(context.userId);
      return view(sql, m, platform, data);
    }),
  );

/** one incident a member may see: their plant's, or any for the platform owner */
async function mine(sql: Sql, id: string, m: Member, platform: boolean): Promise<Raw & { key: string; detail: unknown; plant_scope: string }> {
  const r = (await sql<Raw & { key: string; detail: unknown; plant_scope: string }>`
    select i.id, i.plant_id, p.name as plant_name, i.area, i.kind, i.severity, i.status, i.message, i.fix_hint, i.count, i.returns,
           to_json(i.first_seen)#>>'{}' as first_seen, to_json(i.last_seen)#>>'{}' as last_seen, to_json(i.acknowledged_at)#>>'{}' as acknowledged_at,
           i.acknowledged_by, to_json(i.resolved_at)#>>'{}' as resolved_at, i.resolved_by, i.root_cause, i.fix_ref, i.key, i.detail, i.plant_scope from incidents i left join plants p on p.id = i.plant_id where i.id = ${id}
  `)[0];
  if (!r || (!platform && r.plant_scope !== m.plantId)) throw new MesError("inc.err.notFound");
  return r;
}

export const getIncident = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<IncidentDetail>> =>
    settle(async () => {
      const { m, platform, sql } = await who(context.userId);
      const r = await mine(sql, data.id, m, platform);
      const alerts = await sql<{ cycle: number; level: string; channel: string; error: string; at: string; job_status: string | null }>`
        select a.cycle, a.level, a.channel, a.error, to_json(a.created_at)#>>'{}' as at, j.status as job_status
        from incident_alerts a left join meal_wa_jobs j on j.id = a.wa_job_id where a.incident_id = ${r.id} order by a.created_at, a.level
      `;
      return {
        ...toRow(r),
        key: r.key,
        detail: JSON.stringify(typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail, null, 2),
        alerts: alerts.map((a) => ({ cycle: a.cycle, level: a.level, channel: a.channel, error: a.error, at: a.at, job: a.job_status ?? "" })),
      };
    }),
  );

export const actOnIncident = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const action = str(o.action, 20);
    return { id: str(o.id, 80), action: action === "resolve" ? ("resolve" as const) : ("ack" as const), rootCause: str(o.rootCause, 600), fixRef: str(o.fixRef, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: boolean }>> =>
    settle(async () => {
      const { m, platform, sql } = await who(context.userId);
      await mine(sql, data.id, m, platform);
      const srv = await import("@/lib/incidents/incidents.server");
      const by = m.displayName || m.userId;
      if (data.action === "ack") return { ok: await srv.acknowledgeIncident(sql, data.id, by, new Date()) };
      if (!data.rootCause.trim()) throw new MesError("inc.err.rootCause");
      return { ok: await srv.resolveIncident(sql, data.id, by, data.rootCause, data.fixRef, new Date()) };
    }),
  );

/** the platform owner: the incidents mail (empty = the home plant owners' own). The WhatsApp number is the plant identity's emergency WhatsApp */
export const saveIncidentChannel = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ mail: str(obj(input).mail, 120) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: boolean }>> =>
    settle(async () => {
      const { m, platform, sql } = await who(context.userId);
      if (!platform) throw new MesError("inc.err.platform");
      if (data.mail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.mail)) throw new MesError("inc.err.mail");
      await sql`
        insert into incident_settings (id, alert_email, updated_at, updated_by) values ('platform', ${data.mail}, now(), ${m.userId})
        on conflict (id) do update set alert_email = excluded.alert_email, updated_at = now(), updated_by = excluded.updated_by
      `;
      return { ok: true };
    }),
  );

export const testIncidentChannel = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ status: "queued" | "no-phone" | "rate" }>> =>
    settle(async () => {
      const { platform, sql } = await who(context.userId);
      if (!platform) throw new MesError("inc.err.platform");
      const srv = await import("@/lib/incidents/incidents.server");
      return { status: await srv.queueChannelTest(sql, new Date()) };
    }),
  );
