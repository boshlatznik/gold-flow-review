/**
 * /api/print-agent/* with a GOLD FLOW Server token (stage 9, docs/specs/gold-flow-server.md §5, §10; the rules in
 * rules/gold-server-print.ts). The old print agent's npa_ key keeps its own path in print-agent.server.ts, unchanged.
 *
 *   POST hello   { mode, counts… }  → { ok, owned: [printerId], formats }. Also closes this server's own stuck jobs (taken and not
 *                reported within SERVER_STUCK_MIN): "unknown", never handed out again (ADR-007 §6).
 *   POST jobs    { peek: true }     → { jobs: [{ id, printerId, target, format, copies, bytes, createdAt, seen }], wait }: the plant's
 *                queue as it is, without the payload and without taking anything (the module's watch mode).
 *   POST jobs    {}                 → { job, wait }: takes one job, only of a printer this server owns, only a server format, fresh as for
 *                the old agent. No owned printer: { job: null }.
 *   POST result  { id, ok, error, unknown? } → only a job this server took.
 *
 * Only a plant server whose modules include `print` gets here (serverMayCall). A supplier's server is stage 12: refused here.
 */
import type { Sql } from "@/lib/db";
import { getSql } from "@/lib/db";
import { serverAuthed, serverEvent, type ServerAuthed } from "@/lib/mes/gold-server.server";
import { notePrintWork } from "@/lib/mes/print-wake.server";
import { printerFindings } from "@/lib/mes/rules/gold-server";
import { LINE_NEVER_BACK } from "@/lib/mes/rules/print-wait";
import { PEEK_MAX, SERVER_PRINT_FORMATS, SERVER_STUCK_MIN, backupPrinterIds, mayOwn, printOwners, seenOf, serverAgentId, wantedQueues, type WantedQueue } from "@/lib/mes/rules/gold-server-print";
import { agentOnlineInterval } from "@/lib/mes/rules/agent-wait";

/** the same freshness as the old agent (print-agent.server.ts JOB_FRESH_MIN): a sign that waited longer is never printed by surprise */
const JOB_FRESH_MIN = 15;
const PEEK_WAIT_S = 60;
const IDLE_WAIT_S = 10;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\p{Cc}/gu, " ").trim().slice(0, max) : "");
const formats = [...SERVER_PRINT_FORMATS] as string[];

async function statusOf(sql: Sql, a: ServerAuthed): Promise<unknown> {
  // the server's own row, in its own plant (integration 10.12: the plant-scope audit; both come from the verified token)
  return (await sql<{ status: unknown }>`select status from servers where id = ${a.server.id} and plant_id = ${a.server.plant_id}`)[0]?.status ?? {};
}

/** the printers this server owns that are still plant printers of its plant (an owner left on a deleted or moved printer is ignored) */
async function ownedPrinters(sql: Sql, a: ServerAuthed): Promise<string[]> {
  const ids = printOwners(await statusOf(sql, a));
  if (!ids.length) return [];
  const rows = await sql<{ id: string }>`select id from printers where plant_id = ${a.server.plant_id} and partner_id = '' and id = any(${ids}::text[])`;
  return rows.map((r) => r.id);
}

/**
 * Backup (the owner 16.12.2026): the plant printers this server may print now because their own print computer is silent (the old agent's
 * last call older than agentOnlineInterval, or no agent at all), that it can print to, and that no other server owns.
 */
async function backupPrinters(sql: Sql, a: ServerAuthed, now = new Date()): Promise<string[]> {
  const rows = await sql<{ id: string; queue_name: string; partner_id: string; agent_id: string | null; online: boolean }>`
    select p.id, p.queue_name, p.partner_id, a.id as agent_id,
           coalesce(a.last_seen > now() - ${agentOnlineInterval(now)}::interval, false) as online
    from printers p left join print_agents a on a.id = p.agent_id and a.plant_id = p.plant_id
    where p.plant_id = ${a.server.plant_id} and p.partner_id = '' and p.active = true
  `;
  if (!rows.length) return [];
  // the old agent's quick heartbeat in memory counts as a call (as for "online" everywhere else)
  const { withHeartbeat } = await import("@/lib/mes/print-wake.server");
  const beat = new Map((await withHeartbeat(rows.filter((r) => r.agent_id).map((r) => ({ id: r.agent_id!, online: r.online })), now)).map((x) => [x.id, x.online]));
  const others = await sql<{ status: unknown }>`
    select status from servers where plant_id = ${a.server.plant_id} and id <> ${a.server.id} and revoked_at is null
  `;
  const ownedByOther = new Set(others.flatMap((o) => printOwners(o.status)));
  const mine = new Set(printOwners(await statusOf(sql, a)));
  const findings = printerFindings(await statusOf(sql, a));
  return backupPrinterIds(
    rows
      .filter((r) => !mine.has(r.id))
      .map((r) => ({ id: r.id, queue_name: r.queue_name, partner_id: r.partner_id, primaryOnline: r.agent_id ? beat.get(r.agent_id) === true : false, ownedByOther: ownedByOther.has(r.id) })),
    findings,
  );
}

/** the printer queues every print-role server should have (rules wantedQueues): from every plant server's discovery and every old agent's scan */
async function wanted(sql: Sql, a: ServerAuthed): Promise<WantedQueue[]> {
  const printers = await sql<{ queue_name: string; partner_id: string }>`
    select queue_name, partner_id from printers where plant_id = ${a.server.plant_id} and partner_id = '' and active = true order by name
  `;
  const servers = await sql<{ status: unknown }>`select status from servers where plant_id = ${a.server.plant_id} and kind = 'plant' and revoked_at is null`;
  const agents = await sql<{ discovered: string }>`select coalesce(discovered, '') as discovered from print_agents where plant_id = ${a.server.plant_id} and partner_id = ''`;
  const seen = agents.flatMap((r) => {
    try {
      const v = JSON.parse(r.discovered || "[]") as unknown;
      return Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as { target?: string; ip?: string; fax?: boolean }[]) : [];
    } catch {
      return [];
    }
  });
  return wantedQueues(printers, servers.flatMap((s) => printerFindings(s.status).local), seen);
}

async function hello(sql: Sql, a: ServerAuthed) {
  const agent = serverAgentId(a.server.id);
  // this server's jobs taken and not reported: unknown. A kept job (a delivery note) keeps its file for "send again" in ניהול ← מדפסות
  await sql`
    update print_jobs
    set status = 'failed', finished_at = now(), payload = case when keep then payload else null end,
        error = 'לא ידוע אם הודפס — השרת לא דיווח. לבדוק במדפסת לפני הדפסה חוזרת'
    where plant_id = ${a.server.plant_id} and agent_id = ${agent} and status = 'printing'
      and claimed_at < now() - make_interval(mins => ${SERVER_STUCK_MIN})
  `;
  const owned = await ownedPrinters(sql, a);
  // a sign / label that waited for the line (rules/print-wait.ts) and the line did not come back in 12 hours: not printed
  if (owned.length) {
    await sql`
      update print_jobs set status = 'failed', finished_at = now(), payload = null, error = ${LINE_NEVER_BACK}
      where plant_id = ${a.server.plant_id} and status = 'queued' and not keep and expires_at is not null and expires_at <= now()
        and format not in ('fax', 'fax-probe') and printer_id = any(${owned}::text[])
    `;
  }
  return { ok: true, owned, formats, backup: await backupPrinters(sql, a), wanted: await wanted(sql, a) };
}

async function peek(sql: Sql, a: ServerAuthed) {
  const rows = await sql<{ id: string; printer_id: string; target: string; format: string; copies: number; bytes: number; created_at: string }>`
    select j.id, j.printer_id, j.target, j.format, j.copies, coalesce(octet_length(j.payload), 0)::int as bytes, to_json(j.created_at)#>>'{}' as created_at
    from print_jobs j join printers p on p.id = j.printer_id
    where j.plant_id = ${a.server.plant_id} and p.plant_id = ${a.server.plant_id} and p.partner_id = '' and j.status = 'queued'
      and (j.keep or (j.expires_at is not null and j.expires_at > now()) or (j.expires_at is null and j.created_at > now() - make_interval(mins => ${JOB_FRESH_MIN})))
    order by j.created_at
    limit ${PEEK_MAX}
  `;
  const findings = printerFindings(await statusOf(sql, a));
  const backup = new Set(await backupPrinters(sql, a));
  return {
    // jobs this server should print now as backup (their print computer is silent): the module then takes them (jobs {})
    backup: rows.filter((r) => backup.has(r.printer_id)).length,
    jobs: rows.map((r) => ({
      id: r.id,
      printerId: r.printer_id,
      target: r.target,
      format: r.format,
      copies: Number(r.copies) || 1,
      bytes: Number(r.bytes) || 0,
      createdAt: r.created_at,
      ...(r.target.startsWith("win:") ? { seen: seenOf(r.target, findings) } : {}),
    })),
    wait: PEEK_WAIT_S,
  };
}

async function claim(sql: Sql, a: ServerAuthed) {
  // its own printers, and as backup the printers whose print computer is silent (backupPrinters)
  const owned = [...new Set([...(await ownedPrinters(sql, a)), ...(await backupPrinters(sql, a))])];
  if (!owned.length) return { job: null, wait: PEEK_WAIT_S };
  const rows = await sql<{ id: string; target: string; format: string; payload: string; copies: number }>`
    update print_jobs set status = 'printing', claimed_at = now(), agent_id = ${serverAgentId(a.server.id)}
    where id = (
      select id from print_jobs
      where plant_id = ${a.server.plant_id} and status = 'queued'
        and printer_id = any(${owned}::text[]) and format = any(${formats}::text[])
        and (keep or (expires_at is not null and expires_at > now()) or (expires_at is null and created_at > now() - make_interval(mins => ${JOB_FRESH_MIN})))
        and (not_before is null or not_before <= now())
      order by created_at
      limit 1
      for update skip locked
    )
    returning id, target, format, payload, copies
  `;
  const row = rows[0];
  if (!row) return { job: null, wait: IDLE_WAIT_S };
  const findings = row.target.startsWith("win:") ? printerFindings(await statusOf(sql, a)) : null;
  return {
    job: { id: row.id, target: row.target, format: row.format, payload: row.payload, copies: Number(row.copies) || 1, ...(findings ? { seen: seenOf(row.target, findings) } : {}) },
    wait: 0,
  };
}

async function result(sql: Sql, a: ServerAuthed, input: Record<string, unknown>) {
  const ok = input.ok === true;
  const unknown = !ok && input.unknown === true;
  const error = ok ? "" : text(input.error, 300) || (unknown ? "לא ידוע אם הודפס" : "ההדפסה נכשלה");
  const done = await sql<{ id: string; format: string }>`
    update print_jobs
    set status = ${ok ? "done" : "failed"}, finished_at = now(), error = ${error},
        payload = case when keep and not ${ok} then payload else null end
    where id = ${text(input.id, 80)} and plant_id = ${a.server.plant_id} and agent_id = ${serverAgentId(a.server.id)} and status = 'printing'
    returning id, format
  `;
  // a failed print is the printer's incident, as from a print agent (print-incident.server.ts, 14.12.2026: a server's failure alerted nobody)
  if (done[0]) {
    const pi = await import("@/lib/mes/print-incident.server");
    if (!ok) await pi.reportPrintFailure(sql, { plantId: a.server.plant_id, jobId: done[0].id, error, agentId: serverAgentId(a.server.id), computer: a.server.name, format: done[0].format });
    else await pi.clearPrintFailure(sql, a.server.plant_id, done[0].id, done[0].format);
  }
  return { ok: Boolean(done[0]) };
}

export async function handleServerPrintAgent(request: Request, action: string, input: Record<string, unknown>, now = new Date()): Promise<Response> {
  const sql = await getSql();
  const a = await serverAuthed(sql, request, `/api/print-agent/${action}`, now);
  if (a instanceof Response) return a;
  // a supplier's server prints through supplier-print (stage 12), not through this path
  if (a.server.kind !== "plant") return json({ ok: false, error: "not in this version" }, 403);
  if (action === "hello") return json(await hello(sql, a));
  if (action === "jobs") return json(input.peek === true ? await peek(sql, a) : await claim(sql, a));
  if (action === "result") return json(await result(sql, a, input));
  return json({ error: "unknown action" }, 404);
}

/**
 * Give a printer to a server, or take it back (the per-printer owner, §10). Only the plant's owner role calls this (api/servers.ts);
 * a printer has one owner at most; the server must be a plant server of the same plant with the print module; the printer must be one
 * the server can print (mayOwn). Recorded as a "cutover" event. Taking it back returns the printer to the old agent at once.
 */
export async function setPrintOwner(
  sql: Sql,
  o: { plantId: string; userId: string; serverId: unknown; printerId: unknown; own: boolean },
  now = new Date(),
): Promise<{ ok: true } | { ok: false; why: string }> {
  const serverId = text(o.serverId, 60);
  const printerId = text(o.printerId, 80);
  const server = (
    await sql<{ id: string; kind: string; modules: unknown; status: unknown; revoked: boolean }>`
      select id, kind, modules, status, revoked_at is not null as revoked from servers where id = ${serverId} and plant_id = ${o.plantId}
    `
  )[0];
  if (!server || server.revoked) return { ok: false, why: "server" };
  const printer = (await sql<{ id: string; queue_name: string; partner_id: string }>`select id, queue_name, partner_id from printers where id = ${printerId} and plant_id = ${o.plantId}`)[0];
  if (!printer) return { ok: false, why: "printer" };
  if (o.own) {
    if (server.kind !== "plant" || !(Array.isArray(server.modules) && server.modules.includes("print"))) return { ok: false, why: "module" };
    const may = mayOwn(printer, printerFindings(server.status));
    if (!may.ok) return { ok: false, why: may.why };
    // one owner: taken from every other server of the plant first
    await sql`
      update servers set status = status #- ${["printOwner", printer.id]}::text[]
      where plant_id = ${o.plantId} and id <> ${server.id} and status->'printOwner' ? ${printer.id}
    `;
    await sql`
      update servers set status = jsonb_set(
        case when jsonb_typeof(status) = 'object' then status else '{}'::jsonb end, '{printOwner}',
        coalesce(status->'printOwner', '{}'::jsonb) || jsonb_build_object(${printer.id}::text, jsonb_build_object('at', ${now.toISOString()}::text, 'by', ${o.userId}::text))
      ) where id = ${server.id}
    `;
  } else {
    await sql`update servers set status = status #- ${["printOwner", printer.id]}::text[] where id = ${server.id}`;
  }
  await serverEvent(sql, "cutover", { serverId: server.id, plantId: o.plantId, detail: { module: "print", printerId: printer.id, owner: o.own ? "server" : "agent", by: o.userId } }, now);
  // the old agent or the server may now take what waits for this printer
  await notePrintWork(o.plantId);
  return { ok: true };
}
