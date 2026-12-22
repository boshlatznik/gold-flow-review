/**
 * The plant's printers that no computer can print now → one high incident per computer that holds them (rules/print-reach.ts; sticker
 * printer outage 16.12.2026). Runs in the incident tick (every 5 minutes, work hours). Read only apart from the incident rows.
 *
 * Watched: active plant printers (not a supplier's) that printed something in the last 14 days, so a printer left in the list from an
 * old computer does not alert every morning. An agent counts as up for this alert when it called in within DOWN_MIN minutes (the
 * in-memory heartbeat of the fast path included): a restart that is back within that does not alert.
 */
import type { Sql } from "@/lib/db";
import { makeT } from "@/lib/i18n/t";
import type { MessageKey } from "@/lib/i18n/he";
import { withHeartbeat } from "@/lib/mes/print-wake.server";
import { queuesOf, unreachable, type ReachAgent, type ReachPrinter } from "@/lib/mes/rules/print-reach";

/** minutes without a call before an agent's printers count as down (an agent calls every 1-2 minutes in work hours) */
export const DOWN_MIN = 5;
export const printDownKey = (holder: string) => `print:down:${holder || "none"}`;

const t = () => {
  const { t: tt } = makeT("he");
  return (key: string, vars?: Record<string, string | number>) => tt(key as MessageKey, vars);
};
const origin = () => (process.env.SITE_URL?.trim() || "https://gold-mes.vercel.app").replace(/\/+$/, "");

/** the plant's agents with their Windows queues; online = called in within `minutes` (DB or the fast path's heartbeat) */
export async function reachAgents(sql: Sql, plantId: string, now: Date, minutes: number): Promise<(ReachAgent & { ageMin: number | null })[]> {
  const rows = await sql<{ id: string; computer: string; name: string; discovered: string; age: number | string | null }>`
    select id, computer, name, coalesce(discovered, '') as discovered, extract(epoch from (${now.toISOString()}::timestamptz - last_seen)) / 60 as age
    from print_agents where plant_id = ${plantId} and partner_id = '' and last_seen > ${now.toISOString()}::timestamptz - interval '30 days'
  `;
  const beats = await withHeartbeat(rows.map((r) => ({ id: r.id, online: false })), now);
  return rows.map((r, i) => {
    const dbAge = r.age == null ? null : Number(r.age);
    const seenAt = beats[i]?.seenAt ?? null;
    const memAge = seenAt == null ? null : (now.getTime() - seenAt) / 60_000;
    const ageMin = dbAge == null ? memAge : memAge == null ? dbAge : Math.min(dbAge, memAge);
    let discovered: unknown = [];
    try {
      discovered = JSON.parse(r.discovered || "[]");
    } catch {
      discovered = [];
    }
    return { id: r.id, computer: r.computer || r.name || r.id.slice(0, 8), online: ageMin != null && ageMin < minutes, queues: queuesOf(discovered), ageMin: ageMin == null ? null : Math.floor(ageMin) };
  });
}

/** the printers a GOLD FLOW Server that said hello within `minutes` owns (stage 9) */
async function serverOwned(sql: Sql, plantId: string, now: Date, minutes: number): Promise<Set<string>> {
  const rows = await sql<{ id: string }>`
    select jsonb_object_keys(s.status->'printOwner') as id from servers s
    where s.plant_id = ${plantId} and s.kind = 'plant' and s.revoked_at is null and jsonb_typeof(s.status->'printOwner') = 'object'
      and s.last_hello_at > ${now.toISOString()}::timestamptz - make_interval(mins => ${minutes})
  `;
  return new Set(rows.map((r) => r.id));
}

export async function watchPrintReach(sql: Sql, now: Date): Promise<string[]> {
  const { reportIncident, clearIncident } = await import("@/lib/incidents/incidents.server");
  const out: string[] = [];
  const printers = await sql<{ plant_id: string; id: string; name: string; target: string }>`
    select p.plant_id, p.id, p.name, p.queue_name as target from printers p
    where p.active = true and p.partner_id = ''
      and exists (select 1 from print_jobs j where j.printer_id = p.id and j.status = 'done' and j.created_at > ${now.toISOString()}::timestamptz - interval '14 days')
    order by p.plant_id, p.name
  `;
  // open incidents of this kind, to clear the ones whose printers are back
  const open = await sql<{ plant_id: string; key: string }>`select plant_id, key from incidents where kind = 'print-down' and status <> 'resolved' and plant_id is not null`;
  const plants = [...new Set([...printers.map((p) => p.plant_id), ...open.map((o) => o.plant_id)])];
  const tt = t();
  for (const plantId of plants) {
    const agents = await reachAgents(sql, plantId, now, DOWN_MIN);
    const owned = await serverOwned(sql, plantId, now, DOWN_MIN);
    const list: ReachPrinter[] = printers.filter((p) => p.plant_id === plantId).map((p) => ({ id: p.id, name: p.name, target: p.target, serverOwned: owned.has(p.id) }));
    const down = unreachable(list, agents);
    const keys = new Set<string>();
    for (const g of down) {
      const key = printDownKey(g.holder);
      keys.add(key);
      const holder = agents.find((a) => a.computer === g.holder);
      const min = holder?.ageMin ?? 0;
      const computer = g.holder || "-";
      await reportIncident(
        {
          plantId,
          area: "print",
          kind: "print-down",
          severity: "high",
          key,
          message: tt("inc.print.down", { count: g.printers.length, names: g.printers.map((p) => p.name).join(", "), computer, min }),
          fixHint: tt("inc.print.down.fix", { computer, printers: `${origin()}/manage?tab=printers` }),
          detail: { computer, minutes: min, printers: g.printers },
        },
        { sql, now },
      );
      out.push(`down:${computer}`);
    }
    for (const o of open.filter((x) => x.plant_id === plantId && !keys.has(x.key))) {
      if (await clearIncident(sql, plantId, o.key, now, "a computer prints these printers again")) out.push(`back:${o.key}`);
    }
  }
  return out;
}
