// The Hashavshevet import read on the site (stage 14 slice of docs/specs/gold-flow-server.md; the owner 9.12: a new plant imports its
// customers and items "מחשבשבת או מקובץ"). Read only end to end:
//   • the setup asks for a page: one server command erp-read { kind, page, company } (rules/gold-server.ts checkCommand: the closed list,
//     args rebuilt from those three fields only), queued only for THIS plant's own plant server whose modules include the Hashavshevet
//     connector. A supplier's computer, another plant's server, a disconnected or a silent one: refused with a clear reason.
//   • the ERP module takes it from its watch call (hash-parity.server.ts serverHashWatch → takeErpReads), reads one page through the
//     host's read-only SQL, and posts it to /api/server/erp-rows (serverMayCall: only a plant server with the module). The page is kept
//     in erp_read_pages for that plant only; nothing from a row is logged.
//   • the setup polls its command; a page comes back as rows for builder C's import pipeline
//     (importRows({ kind, source: "hashavshevet", rows, mapping })), with the default mapping below.
// Nothing here writes to Hashavshevet, starts a program there, or opens /api/hash-* for a server token (that rule stays).
import type { Sql } from "@/lib/db";
import {
  ERP_COMPANY_RE,
  ERP_MAX_PAGE,
  ERP_PAGE_SIZE,
  ERP_STUDY_KIND,
  ERP_STUDY_MAX,
  checkCommand,
  cleanErpRows,
  isErpReadKind,
  modulesFor,
  serverState,
  type ErpReadKind,
  type ServerKind,
} from "@/lib/mes/rules/gold-server";
import { store } from "@/lib/mes/hash-wake.server";

/** a plant's own server that may run the read: plant kind, the Hashavshevet module, not disconnected */
type ErpServer = { id: string; name: string; last_hello_at: string | null; modules: unknown; kind: ServerKind };

export class ErpReadError extends Error {
  readonly code: "no-server" | "offline" | "bad" | "unknown";
  constructor(code: "no-server" | "offline" | "bad" | "unknown") {
    super(code);
    this.code = code;
  }
}

/** the default mapping of builder C's pipeline: the pipeline's field ← the column of a Hashavshevet row */
export const ERP_DEFAULT_MAPPING: Record<ErpReadKind, Record<string, string>> = {
  customers: { customerNo: "key", name: "name", taxId: "taxId", address: "address", city: "city", phone: "phone", email: "email", paymentTerms: "terms" },
  items: { code: "key", description: "name", dot: "alterNum" },
};

/** the watch call reads Neon for erp-read only when a read is waiting for that server (no load on a quiet poll) */
const flagKey = (serverId: string) => `er:${serverId}`;
const FLAG_TTL_S = 30 * 60;

async function plantErpServers(sql: Sql, plantId: string): Promise<ErpServer[]> {
  const rows = await sql<ErpServer>`
    select id, name, last_hello_at::text as last_hello_at, modules, kind
    from servers where plant_id = ${plantId} and kind = 'plant' and revoked_at is null
    order by last_hello_at desc nulls last
  `;
  return rows.filter((r) => modulesFor(r.kind, r.modules).includes("erp-hashavshevet"));
}

/** the wizard's question: is there a server of this plant, with the Hashavshevet role, online now? */
export async function erpImportAvailable(sql: Sql, plantId: string, now = new Date()): Promise<{ available: boolean; serverName?: string }> {
  const up = (await plantErpServers(sql, plantId)).find((s) => serverState({ revokedAt: null, lastHelloAt: s.last_hello_at }, now) === "online");
  return up ? { available: true, serverName: up.name } : { available: false };
}

/** one page asked of the plant's own Hashavshevet server. Throws ErpReadError with a code the screen turns into words */
export async function queueErpRead(
  sql: Sql,
  o: { plantId: string; userId: string; kind: unknown; page?: unknown; company?: unknown },
  now = new Date(),
): Promise<{ id: string }> {
  const servers = await plantErpServers(sql, o.plantId);
  if (!servers.length) throw new ErpReadError("no-server");
  const up = servers.find((s) => serverState({ revokedAt: null, lastHelloAt: s.last_hello_at }, now) === "online");
  if (!up) throw new ErpReadError("offline");
  const cmd = checkCommand("plant", "erp-read", { kind: o.kind, page: o.page ?? 0, company: o.company ?? "" });
  if ("error" in cmd) throw new ErpReadError("bad");
  const id = crypto.randomUUID();
  await sql`
    insert into server_commands (id, server_id, verb, args, created_by, created_at)
    values (${id}, ${up.id}, 'erp-read', ${JSON.stringify(cmd.args)}::jsonb, ${o.userId}, ${now.toISOString()}::timestamptz)
  `;
  await store().set(flagKey(up.id), now.getTime(), FLAG_TTL_S);
  return { id };
}

/** the reads waiting for this server, handed over once (status sent). Called by the ERP module's watch call; plant from the token */
export async function takeErpReads(sql: Sql, o: { serverId: string; plantId: string }, now = new Date()): Promise<{ id: string; kind: string; page: number; company: string }[]> {
  if (!(await store().get<number>(flagKey(o.serverId)))) return [];
  await store().set(flagKey(o.serverId), null, 1);
  const rows = await sql<{ id: string; args: Record<string, string> }>`
    update server_commands c set status = 'sent', sent_at = ${now.toISOString()}::timestamptz
    from servers s
    where c.server_id = ${o.serverId} and s.id = c.server_id and s.plant_id = ${o.plantId} and s.revoked_at is null
      and c.verb = 'erp-read' and c.status = 'pending'
    returning c.id, c.args
  `;
  return rows.map((r) => ({ id: r.id, kind: String(r.args?.kind ?? ""), page: Number(r.args?.page ?? 0), company: String(r.args?.company ?? "") }));
}

/**
 * POST /api/server/erp-rows from the ERP module: one page, for a read of THIS server (and so of its plant) that was handed to it.
 * A page for another server's read, an unknown or already answered read: refused. Only the kind's columns are kept.
 */
export async function receiveErpRows(sql: Sql, a: { serverId: string; plantId: string }, input: Record<string, unknown>, now = new Date()): Promise<{ status: number; body: Record<string, unknown> }> {
  const id = typeof input.id === "string" ? input.id.slice(0, 60) : "";
  const cmd = (
    await sql<{ args: Record<string, string> }>`
      select c.args from server_commands c join servers s on s.id = c.server_id
      where c.id = ${id} and c.server_id = ${a.serverId} and s.plant_id = ${a.plantId} and c.verb = 'erp-read' and c.status in ('pending', 'sent')
    `
  )[0];
  if (!cmd) return { status: 404, body: { ok: false, error: "unknown read" } };
  const kind = String(cmd.args?.kind ?? "");
  if (!isErpReadKind(kind)) return { status: 400, body: { ok: false, error: "kind" } };
  const ok = input.ok === true;
  if (!ok) {
    const error = typeof input.error === "string" ? input.error.slice(0, 160) : "failed";
    const companies = (Array.isArray(input.companies) ? input.companies : []).filter((c): c is string => typeof c === "string" && ERP_COMPANY_RE.test(c)).slice(0, 20);
    await sql`
      update server_commands set status = 'failed', result = ${JSON.stringify({ error, companies })}::jsonb, done_at = ${now.toISOString()}::timestamptz
      where id = ${id} and status in ('pending', 'sent')
    `;
    return { status: 200, body: { ok: true } };
  }
  const rows = cleanErpRows(kind, input.rows);
  const page = Number(cmd.args?.page ?? 0);
  const company = String(input.company ?? cmd.args?.company ?? "");
  const done = rows.length < ERP_PAGE_SIZE || input.done === true;
  await sql`
    insert into erp_read_pages (command_id, plant_id, server_id, kind, page, company, rows, done, received_at)
    values (${id}, ${a.plantId}, ${a.serverId}, ${kind}, ${page}, ${ERP_COMPANY_RE.test(company) ? company : ""}, ${JSON.stringify(rows)}::jsonb, ${done}, ${now.toISOString()}::timestamptz)
    on conflict (command_id) do nothing
  `;
  await sql`
    update server_commands set status = 'done', result = ${JSON.stringify({ rows: rows.length, done })}::jsonb, done_at = ${now.toISOString()}::timestamptz
    where id = ${id} and status in ('pending', 'sent')
  `;
  return { status: 200, body: { ok: true, rows: rows.length } };
}

// ── the customer accounts study (the owner 13.12.2026) ──
// Before GOLD FLOW writes a new customer's account into Hashavshevet, the plant's own ERP server reads how the existing accounts look
// (gold-flow-server/app/src/erp-hashavshevet/accounts-study.mjs, read only). The site asks by itself, once: the watch call queues one
// erp-read { kind: accounts-study } for the plant's ERP server when none was answered; a failed one is asked again after an hour.
// Neon is read at most every 10 minutes per server for this (a flag in the temporary store), and once a day after it was answered.
const studyKey = (serverId: string) => `as:${serverId}`;
const STUDY_CHECK_S = 10 * 60;
const STUDY_DONE_S = 24 * 3600;
const STUDY_RESEND_MS = 30 * 60_000;
const STUDY_RETRY_MS = 60 * 60_000;

export async function ensureAccountsStudy(sql: Sql, o: { serverId: string; plantId: string }, now = new Date()): Promise<"asked" | "waiting" | "done" | "skipped"> {
  if (await store().get<number>(studyKey(o.serverId))) return "skipped";
  // only a plant that sends to Hashavshevet (hash_sync on), and only its own ERP server
  const uses = (await sql<{ n: number }>`select count(*)::int as n from hash_sync where plant_id = ${o.plantId} and mode <> 'off'`)[0]?.n ?? 0;
  const mine = uses > 0 && (await plantErpServers(sql, o.plantId)).some((s) => s.id === o.serverId);
  if (!mine) {
    await store().set(studyKey(o.serverId), now.getTime(), STUDY_DONE_S);
    return "skipped";
  }
  const last = (
    await sql<{ id: string; status: string; sent_at: string | null; done_at: string | null }>`
      select id, status, sent_at::text as sent_at, done_at::text as done_at from server_commands
      where server_id = ${o.serverId} and verb = 'erp-read' and args->>'kind' = ${ERP_STUDY_KIND}
      order by created_at desc limit 1
    `
  )[0];
  const t = now.getTime();
  if (last?.status === "done") {
    await store().set(studyKey(o.serverId), t, STUDY_DONE_S);
    return "done";
  }
  await store().set(studyKey(o.serverId), t, STUDY_CHECK_S);
  if (last && (last.status === "pending" || (last.status === "sent" && last.sent_at && t - Date.parse(last.sent_at) < STUDY_RESEND_MS))) {
    if (last.status === "pending") await store().set(flagKey(o.serverId), t, FLAG_TTL_S);
    return "waiting";
  }
  if (last?.status === "sent") {
    // handed over and never answered (the module restarted, or an older version that does not know the kind): once more
    await sql`update server_commands set status = 'pending' where id = ${last.id} and status = 'sent'`;
    await store().set(flagKey(o.serverId), t, FLAG_TTL_S);
    return "asked";
  }
  if (last?.status === "failed" && last.done_at && t - Date.parse(last.done_at) < STUDY_RETRY_MS) return "waiting";
  const cmd = checkCommand("plant", "erp-read", { kind: ERP_STUDY_KIND });
  if ("error" in cmd) return "skipped";
  await sql`
    insert into server_commands (id, server_id, verb, args, created_by, created_at)
    values (${crypto.randomUUID()}, ${o.serverId}, 'erp-read', ${JSON.stringify(cmd.args)}::jsonb, 'system:accounts-study', ${now.toISOString()}::timestamptz)
  `;
  await store().set(flagKey(o.serverId), t, FLAG_TTL_S);
  return "asked";
}

/** POST /api/server/erp-study from the ERP module: the study's text, for a study command of THIS server that is still open */
export async function receiveErpStudy(sql: Sql, a: { serverId: string; plantId: string }, input: Record<string, unknown>, now = new Date()): Promise<{ status: number; body: Record<string, unknown> }> {
  const id = typeof input.id === "string" ? input.id.slice(0, 60) : "";
  const cmd = (
    await sql<{ id: string }>`
      select c.id from server_commands c join servers s on s.id = c.server_id
      where c.id = ${id} and c.server_id = ${a.serverId} and s.plant_id = ${a.plantId} and c.verb = 'erp-read'
        and c.args->>'kind' = ${ERP_STUDY_KIND} and c.status in ('pending', 'sent')
    `
  )[0];
  if (!cmd) return { status: 404, body: { ok: false, error: "unknown study" } };
  const ok = input.ok === true && typeof input.text === "string";
  const company = typeof input.company === "string" && ERP_COMPANY_RE.test(input.company) ? input.company : "";
  const result = ok
    ? { company, chars: (input.text as string).length, text: (input.text as string).slice(0, ERP_STUDY_MAX) }
    : { error: typeof input.error === "string" ? input.error.slice(0, 160) : "failed" };
  await sql`
    update server_commands set status = ${ok ? "done" : "failed"}, result = ${JSON.stringify(result)}::jsonb, done_at = ${now.toISOString()}::timestamptz
    where id = ${id} and status in ('pending', 'sent')
  `;
  if (ok) await store().set(studyKey(a.serverId), now.getTime(), STUDY_DONE_S);
  return { status: 200, body: { ok: true } };
}

export type ErpReadState =
  | { state: "waiting" }
  | { state: "failed"; error: string; companies: string[] }
  | { state: "done"; kind: ErpReadKind; page: number; done: boolean; nextPage: number | null; batch: { kind: ErpReadKind; source: "hashavshevet"; rows: Record<string, string>[]; mapping: Record<string, string> } };

/** the setup's poll of its read: only a read of a server of the caller's own plant */
export async function erpReadState(sql: Sql, o: { plantId: string; id: unknown }): Promise<ErpReadState> {
  const id = typeof o.id === "string" ? o.id.slice(0, 60) : "";
  const c = (
    await sql<{ status: string; result: { error?: string; companies?: string[] } | null; kind: string | null; page: number | null; rows: Record<string, string>[] | null; done: boolean | null }>`
      select c.status, c.result, p.kind, p.page, p.rows, p.done
      from server_commands c join servers s on s.id = c.server_id
      left join erp_read_pages p on p.command_id = c.id and p.plant_id = ${o.plantId}
      where c.id = ${id} and c.verb = 'erp-read' and s.plant_id = ${o.plantId}
    `
  )[0];
  if (!c) throw new ErpReadError("unknown");
  if (c.status === "failed" || c.status === "cancelled") return { state: "failed", error: c.result?.error ?? c.status, companies: c.result?.companies ?? [] };
  if (c.status !== "done" || !c.kind || !isErpReadKind(c.kind)) return { state: "waiting" };
  const done = c.done === true;
  const page = c.page ?? 0;
  return {
    state: "done",
    kind: c.kind,
    page,
    done,
    nextPage: done || page >= ERP_MAX_PAGE ? null : page + 1,
    batch: toImportBatch(c.kind, c.rows ?? []),
  };
}

/** the rows of a page as builder C's pipeline takes them */
export function toImportBatch(kind: ErpReadKind, rows: Record<string, string>[]) {
  return { kind, source: "hashavshevet" as const, rows: cleanErpRows(kind, rows), mapping: ERP_DEFAULT_MAPPING[kind] };
}

/**
 * Hand a page to the import pipeline. `importRows` is builder C's (api/data-import.ts runImportRows); passed in, so this slice does
 * not depend on its merge. The member is the caller's (an administrator of the same plant): the pipeline checks its own rights.
 */
export async function importErpPage<R>(
  sql: Sql,
  o: { plantId: string; id: unknown },
  importRows: (batch: ReturnType<typeof toImportBatch>) => Promise<R>,
): Promise<{ result: R; nextPage: number | null }> {
  const s = await erpReadState(sql, o);
  if (s.state !== "done") throw new ErpReadError(s.state === "failed" ? "bad" : "unknown");
  return { result: await importRows(s.batch), nextPage: s.nextPage };
}
