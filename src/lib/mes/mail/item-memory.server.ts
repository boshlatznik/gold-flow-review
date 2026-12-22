/**
 * The customer's item memory, server side (docs/specs/intake-learning-build.md §5; the rule is rules/intake-item-memory.ts).
 *
 * - withItemMemory: after a mail was read and before its proposal or draft is written. One query per plant and customer (the mode and
 *   the customer's entries together), kept for a minute with cacheByKey. No model call. off — the read comes back as it is.
 * - rememberSavedItems: after an order that came from a read was saved (next to auditSavedOrder). What the office saved is the truth:
 *   the entries are updated, and every value the memory filled (or, in shadow, would have filled) gets its own row in
 *   order_field_audit under the reader "memory" / "memory-shadow".
 *
 * Neither throws: a missing table (the migration has not run yet) or any other failure leaves the read and the save exactly as they
 * were, with one line in the server log. Every query is filtered by plant_id. A trial plant has no memory.
 */
import { dbSource, getSql } from "@/lib/db";
import type { PulledOrder } from "@/lib/mes/po-read";
import { cacheByKey } from "@/lib/mes/rules/cache-by-key";
import { applyItemMemory, asMemoryMode, learnFromSave, type IndexFill, type MemoryEntry, type MemoryMode, type SavedLine } from "@/lib/mes/rules/intake-item-memory";
import { PO_SPEC_KEYS } from "@/lib/mes/rules/po-spec";

export const ITEM_MEMORY_TTL_MS = 60_000;
/** a customer with more entries than this is read newest first (a safety limit, not a working one) */
const MAX_ENTRIES = 5000;

type Loaded = { mode: MemoryMode; entries: MemoryEntry[] };
type EntryRow = { mode: string; match_kind: string | null; match_key: string | null; item_code: string | null; seen: number | null; hits: number | null; contradicted: number | null; customer_code: string | null; description: string | null; fill?: unknown };

/** the error of the column fill before migration 0321 ran: the memory works as before, without the index */
export function missingFill(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  return /\bfill\b/.test(String(e?.message ?? "")) && (e?.code === "42703" || /does not exist/.test(String(e?.message ?? "")));
}

function fillOf(value: unknown): IndexFill | null {
  const v = parsed<IndexFill>(value);
  if (!v || typeof v !== "object" || !Number.isFinite(Number(v.count))) return null;
  return { ...v, count: Number(v.count) };
}

const sep = "\u0001";
const customerKey = (customer: string) => customer.trim();

async function load(key: string): Promise<Loaded> {
  const [plantId, customer] = key.split(sep) as [string, string];
  const sql = await getSql();
  const read = (withFill: boolean) => sql.query<EntryRow>(
    `select p.intake_item_memory as mode, m.match_kind, m.match_key, m.item_code, m.seen, m.hits, m.contradicted, m.customer_code, m.description${withFill ? ", m.fill" : ""}
     from plants p
     left join customer_item_memory m on m.plant_id = p.id and m.customer = $2
     where p.id = $1
     order by m.last_seen desc nulls last
     limit $3`,
    [plantId, customer, MAX_ENTRIES],
  );
  const rows = await read(true).catch((error: unknown) => {
    if (missingFill(error)) return read(false);
    throw error;
  });
  const entries: MemoryEntry[] = [];
  for (const r of rows) {
    if (!r.match_key || !r.item_code) continue;
    entries.push({ kind: r.match_kind === "desc" ? "desc" : "code", key: r.match_key, itemCode: r.item_code, seen: Number(r.seen ?? 0), hits: Number(r.hits ?? 0), contradicted: Number(r.contradicted ?? 0), customerCode: r.customer_code ?? "", description: r.description ?? "", fill: fillOf(r.fill) });
  }
  return { mode: asMemoryMode(rows[0]?.mode), entries };
}

const cached = cacheByKey(load, ITEM_MEMORY_TTL_MS, { max: 300 });
/** In tests (PGlite) there is no cache, as in requireMember: a test that saves and then reads sees the entry at once */
const loaded = (plantId: string, customer: string) => (dbSource === "neon" ? cached : load)(`${plantId}${sep}${customerKey(customer)}`);

const said = (what: string, error: unknown) => console.error(`item memory ${what} failed: ${error instanceof Error ? error.message : String(error)}`);

export async function itemMemoryMode(plantId: string): Promise<MemoryMode> {
  try {
    const sql = await getSql();
    return asMemoryMode((await sql<{ mode: string }>`select intake_item_memory as mode from plants where id = ${plantId}`)[0]?.mode);
  } catch {
    // the column is not there yet
    return "off";
  }
}

export async function setItemMemoryMode(plantId: string, mode: MemoryMode): Promise<MemoryMode> {
  const sql = await getSql();
  await sql`update plants set intake_item_memory = ${mode} where id = ${plantId}`;
  return mode;
}

/** The read, with the customer's item memory applied by the plant's mode. Never throws; without a customer or lines — unchanged */
export async function withItemMemory<T extends PulledOrder | null>(plantId: string, order: T): Promise<T> {
  return (await withItemIndex(plantId, order)).order;
}

/** withItemMemory, and the plant's mode it ran in ("off" also when there was nothing to look up, or it failed) */
export async function withItemIndex<T extends PulledOrder | null>(plantId: string, order: T): Promise<{ order: T; mode: MemoryMode }> {
  try {
    if (!order || !order.lines?.length || !customerKey(order.customer ?? "")) return { order, mode: "off" };
    const got = await loaded(plantId, order.customer);
    if (!got || got.mode === "off") return { order, mode: "off" };
    return { order: got.entries.length ? applyItemMemory(order, got.entries, got.mode) : order, mode: got.mode };
  } catch (error) {
    said("read", error);
    return { order, mode: "off" };
  }
}

/**
 * After the save: the customer's entries learn from every line that pairs with a read line, and the memory's own values are audited.
 * Returns how many entries were written (0 — nothing to learn, a trial plant, or a failure). Runs in every mode: the memory is
 * built while the switch is off, so shadow has something to show on its first day.
 */
export async function rememberSavedItems(
  member: { plantId: string; displayName: string; trial?: unknown },
  read: Pick<PulledOrder, "lines" | "memoryShadow" | "historyShadow"> | null,
  saved: { customer: string; lines: SavedLine[]; /** the head of the form: its spec applies to every line that has none of its own, as in the audit */ spec?: Record<string, string | undefined> },
  order: { orderCode: string; orderNo: string; origin?: string },
): Promise<number> {
  try {
    const customer = customerKey(saved.customer ?? "");
    if (member.trial || !read?.lines?.length || !saved.lines.length || !customer) return 0;
    const sql = await getSql();
    const got = await load(`${member.plantId}${sep}${customer}`);
    const lines = saved.spec ? saved.lines.map((l) => (l.spec === undefined ? l : { ...l, spec: Object.fromEntries(PO_SPEC_KEYS.map((k) => [k, String(l.spec?.[k] ?? "").trim() || String(saved.spec?.[k] ?? "").trim()])) })) : saved.lines;
    const { upserts, audit } = learnFromSave(read, lines, got.entries, { order: order.orderCode, at: new Date().toISOString() });
    if (upserts.length) {
      const payload = upserts.map((e) => ({ id: crypto.randomUUID(), kind: e.kind, key: e.key, item_code: e.itemCode.slice(0, 120), seen: e.seen, hits: e.hits, contradicted: e.contradicted, customer_code: (e.customerCode ?? "").slice(0, 120), description: (e.description ?? "").slice(0, 300), fill: e.fill ?? null }));
      const write = (withFill: boolean) => sql.query(
        `insert into customer_item_memory (id, plant_id, customer, match_kind, match_key, item_code, seen, hits, contradicted, customer_code, description, last_seen${withFill ? ", fill" : ""})
         select x.id, $1, $2, x.kind, x.key, x.item_code, x.seen, x.hits, x.contradicted, x.customer_code, x.description, now()${withFill ? ", x.fill" : ""}
         from jsonb_to_recordset($3::jsonb) as x(id text, kind text, key text, item_code text, seen int, hits int, contradicted int, customer_code text, description text, fill jsonb)
         on conflict (plant_id, customer, match_kind, match_key) do update
           set item_code = excluded.item_code, seen = excluded.seen, hits = excluded.hits, contradicted = excluded.contradicted,
               customer_code = excluded.customer_code, description = excluded.description, last_seen = now()${withFill ? ", fill = excluded.fill" : ""}`,
        [member.plantId, customer, JSON.stringify(payload)],
      );
      await write(true).catch((error: unknown) => {
        if (missingFill(error)) return write(false);
        throw error;
      });
    }
    if (audit.length) {
      const rows = audit.map((r) => ({ id: crypto.randomUUID(), line_no: r.lineNo, reader: r.reader, field: r.field ?? "itemCode", outcome: r.outcome, read_value: r.read.slice(0, 300), saved_value: r.saved.slice(0, 300) }));
      await sql`
        insert into order_field_audit (id, plant_id, order_code, order_no, origin, reader, template, confidence, line_no, field, outcome, read_value, saved_value, created_by_name)
        select x.id, ${member.plantId}, ${order.orderCode}, ${order.orderNo.slice(0, 80)}, ${order.origin ?? "memory"}, x.reader, '', null, x.line_no, x.field, x.outcome, x.read_value, x.saved_value, ${member.displayName}
        from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(id text, line_no int, reader text, field text, outcome text, read_value text, saved_value text)
      `;
    }
    return upserts.length;
  } catch (error) {
    said("save", error);
    return 0;
  }
}

/**
 * The hook of createPurchaseOrder (one line there): the read this order came from — the mail proposal, or the file that was dropped on
 * the screen — and then rememberSavedItems. An order with no read teaches nothing here.
 */
export async function rememberFromSave(
  member: { plantId: string; displayName: string; trial?: unknown },
  ref: { mailProposalId?: string; readId?: string },
  saved: { customer: string; lines: SavedLine[]; spec?: Record<string, string | undefined> },
  order: { orderCode: string; orderNo: string },
): Promise<number> {
  try {
    if (member.trial || (!ref.mailProposalId && !ref.readId)) return 0;
    const sql = await getSql();
    let read: PulledOrder | null = null;
    let origin = "";
    if (ref.mailProposalId) {
      const row = (await sql<{ payload: string }>`select payload from mail_proposals where id = ${ref.mailProposalId} and plant_id = ${member.plantId}`)[0];
      read = row ? (parsed<{ order?: PulledOrder | null }>(row.payload)?.order ?? null) : null;
      origin = "mail";
    }
    if (!read?.lines?.length && ref.readId) {
      const row = (await sql<{ read: unknown }>`select read from order_read_snapshots where id = ${ref.readId} and plant_id = ${member.plantId}`)[0];
      read = row ? parsed<PulledOrder>(row.read) : null;
      origin = "file";
    }
    if (!read || !Array.isArray(read.lines)) return 0;
    return await rememberSavedItems(member, read, saved, { ...order, origin });
  } catch (error) {
    said("save", error);
    return 0;
  }
}

function parsed<T>(value: unknown): T | null {
  if (value && typeof value === "object") return value as T;
  try {
    return JSON.parse(String(value ?? "")) as T;
  } catch {
    return null;
  }
}

export type MemoryEntryCard = { kind: "code" | "desc"; customer: string; customerCode: string; description: string; itemCode: string; seen: number; contradicted: number; lastSeen: string };

/** For the owner: the entries that were contradicted (flagged, or stopped), newest first */
export async function contradictedEntries(plantId: string, limit = 50): Promise<MemoryEntryCard[]> {
  try {
    const sql = await getSql();
    const rows = await sql<{ match_kind: string; customer: string; customer_code: string; description: string; item_code: string; seen: number; contradicted: number; last_seen: Date | string }>`
      select match_kind, customer, customer_code, description, item_code, seen, contradicted, last_seen from customer_item_memory
      where plant_id = ${plantId} and contradicted > 0 order by last_seen desc limit ${Math.min(Math.max(limit, 1), 200)}
    `;
    return rows.map((r) => ({ kind: r.match_kind === "desc" ? "desc" : "code", customer: r.customer, customerCode: r.customer_code, description: r.description, itemCode: r.item_code, seen: Number(r.seen), contradicted: Number(r.contradicted), lastSeen: new Date(r.last_seen).toISOString() }));
  } catch {
    return [];
  }
}
