/**
 * The customer's item memory (docs/specs/intake-learning-build.md §5, CTO 26.11.2026): the customer writes their own item code, or only a
 * description, and the office keeps typing OUR item code instead. After the same thing was saved twice in a row, the memory fills it.
 *
 * Pure: no database. The table, the mode and the hooks are in mail/item-memory.server.ts.
 *
 * Rules that hold here (spec §2):
 * - Only the item code is ever touched. Quantity, price, description and every other field of the line stay as they were read.
 * - Never silent: a filled line carries `memory` (what the reader gave, and by which key), and the audit records it under its own reader.
 * - It acts from the first time the office saved a line (owner 26.11: "מנגנון משתפר מהפעם הראשונה"). Until its value was kept three
 *   times the entry is on trial: marked strongly, and a correction replaces it at once with what was saved. After three hits it is
 *   established: the first correction flags it, the second stops it for good. The states are rules/learn-state.ts.
 * - A hit is a save that kept the value the entry offered (filled in mode on; would have been filled in shadow and off).
 */
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { itemKey, itemMatch, sameItem } from "@/lib/mes/rules/item-key";
import { LEARN_ESTABLISH_AT, learnActs, learnAfterSave, learnState, type LearnState } from "@/lib/mes/rules/learn-state";
import { PO_SPEC_KEYS, specEmpty } from "@/lib/mes/rules/po-spec";

export type MemoryMode = "off" | "shadow" | "on";
export const MEMORY_MODES: MemoryMode[] = ["off", "shadow", "on"];
export const asMemoryMode = (v: unknown): MemoryMode => (v === "shadow" || v === "on" ? v : "off");

/** order_field_audit.reader of a value the memory filled (mode on), and of one it would have filled (shadow) */
export const MEMORY_READER = "memory";
export const MEMORY_SHADOW_READER = "memory-shadow";
/** order_field_audit.reader of a die / spec / details / price value the index filled (INTAKE-E step 3), and of one it would have filled */
export const INDEX_READER = "index";
export const INDEX_SHADOW_READER = "index-shadow";
export const isMemoryReader = (reader: string) => reader === MEMORY_READER || reader === MEMORY_SHADOW_READER || reader === INDEX_READER || reader === INDEX_SHADOW_READER;

/** a description shorter than this (after normalising) is not a key: "קופסה" alone says nothing */
const MIN_DESC_KEY = 8;

export type MemoryKind = "code" | "desc";

/**
 * The index (INTAKE-E step 3, owner 30.11: "לולאת למידה ואינדקס שחוסך זמן וקרדיט"): besides OUR item code, what the office last saved on
 * the line for this key — the die and the rest of the line's spec, the details, the unit price — and how many saves in a row confirmed
 * exactly that (`count`). The last confirmed value wins: a save with other values replaces it and the count starts again at 1.
 * `order` / `at`: the order that confirmed it last, the source shown on the draft. Kept in customer_item_memory.fill (migration 0321).
 */
export type IndexFill = {
  spec?: Record<string, string>;
  details?: string;
  unitPrice?: string;
  count: number;
  order?: string;
  at?: string;
};
/** the fields the index may fill on a line, only when the read left them empty. Never the quantity, the item code (that is the memory above) or the description */
export const INDEX_FIELDS = ["spec", "details", "unitPrice"] as const;

export type MemoryEntry = {
  kind: MemoryKind;
  key: string;
  /** our item code, as the office saved it */
  itemCode: string;
  /** how many times a person saved this item for the key */
  seen: number;
  /** saves that kept the value this entry offered: three make it established */
  hits: number;
  /** corrections after it was established: one flags, two stop */
  contradicted: number;
  /** as read, for the screen */
  customerCode?: string;
  description?: string;
  /** the index: the rest of the line as the office last saved it (null — not learned yet, or before migration 0321) */
  fill?: IndexFill | null;
};
/** a line the memory filled, or would fill: line is the index in order.lines */
export type MemoryFill = { line: number; was: string; itemCode: string; by: MemoryKind; /** the entry is still on trial (kept fewer than three times) */ trial: boolean };

const text = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
/** the code as read; "—" (the document has no code) is empty */
const codeOf = (v: unknown) => (text(v) === "—" ? "" : text(v));

/** the key of a customer's item code ("" — too short to be a key), by rules/item-key */
export const memoryCodeKey = (code: unknown): string => itemMatch(codeOf(code)).key;
/** the key of a description ("" — too short) */
export function memoryDescKey(description: unknown): string {
  const k = itemKey(text(description));
  return k.length >= MIN_DESC_KEY ? k : "";
}

type Counted = Pick<MemoryEntry, "hits" | "contradicted">;
export const memoryState = (e: Counted): LearnState => learnState(e.hits, e.contradicted);
/** used from the first sighting, until it is stopped */
export const memoryUsable = (e: Counted & Pick<MemoryEntry, "seen">) => e.seen >= 1 && learnActs(memoryState(e));
export const memoryTrial = (e: Counted) => memoryState(e) === "trial";
export const memoryStopped = (e: Counted) => memoryState(e) === "off";

const indexOf = (entries: MemoryEntry[]) => new Map(entries.map((e) => [`${e.kind}:${e.key}`, e]));

type ReadLine = Pick<PulledLine, "itemCode" | "description" | "customerItemCode" | "aux" | "memory"> & Partial<Pick<PulledLine, "spec" | "details" | "unitPrice" | "history" | "priceUnit">> & { qty?: unknown };

/** what the reader itself gave for the line's item code (before the memory) */
const readerCode = (line: ReadLine) => codeOf(line.memory ? line.memory.was : line.itemCode);

/**
 * The entry that fills this line, or null. A code that was read: only an entry of that code, and only when the office replaces it
 * (an entry that says "the same code" fills nothing). No code: the customer's own code when the document gave one beside it, then
 * the description.
 */
function entryFor(line: ReadLine, index: Map<string, MemoryEntry>): { entry: MemoryEntry; by: MemoryKind } | null {
  if (line.aux) return null;
  const read = readerCode(line);
  if (read) {
    const key = memoryCodeKey(read);
    const entry = key ? index.get(`code:${key}`) : undefined;
    return entry && memoryUsable(entry) && !sameItem(entry.itemCode, read) ? { entry, by: "code" } : null;
  }
  const own = memoryCodeKey(line.customerItemCode);
  const byOwn = own ? index.get(`code:${own}`) : undefined;
  if (byOwn && memoryUsable(byOwn)) return { entry: byOwn, by: "code" };
  const desc = memoryDescKey(line.description);
  const byDesc = desc ? index.get(`desc:${desc}`) : undefined;
  return byDesc && memoryUsable(byDesc) ? { entry: byDesc, by: "desc" } : null;
}

/** which lines the memory fills, from the reader's own values */
export function planFills(order: Pick<PulledOrder, "lines"> | null | undefined, entries: MemoryEntry[]): MemoryFill[] {
  if (!order?.lines?.length || !entries.length) return [];
  const index = indexOf(entries);
  const out: MemoryFill[] = [];
  order.lines.forEach((line, i) => {
    const hit = entryFor(line, index);
    if (hit) out.push({ line: i, was: readerCode(line), itemCode: hit.entry.itemCode, by: hit.by, trial: memoryTrial(hit.entry) });
  });
  return out;
}

/** a line the index fills, or would fill (shadow): line is the index in order.lines */
export type HistoryFill = {
  line: number;
  /** the line's spec keys, "details", "unitPrice" — the ones it fills */
  fields: string[];
  spec: Record<string, string>;
  details: string;
  unitPrice: string;
  by: MemoryKind;
  count: number;
  order: string;
  at: string;
};

/** "1,000.50" and "1000.5" are one price */
const priceKey = (v: unknown) => {
  const n = Number(String(v ?? "").replace(/[,\s₪$]/g, ""));
  return Number.isFinite(n) && String(v ?? "").trim() ? String(n) : text(v);
};
const blank = (v: unknown) => specEmpty(text(v));

/**
 * Which lines the index fills, from a read whose item codes are final (the memory already ran). A line's fill comes from the first
 * usable entry of its keys (its code, the customer's code, the description) whose item is the line's item: a die of another item is
 * never written. Only fields the read left empty; nothing for a line without an item code.
 */
export function planHistory(order: Pick<PulledOrder, "lines"> | null | undefined, entries: MemoryEntry[]): HistoryFill[] {
  if (!order?.lines?.length || !entries.some((e) => e.fill)) return [];
  const index = indexOf(entries);
  const out: HistoryFill[] = [];
  order.lines.forEach((line, i) => {
    const code = codeOf(line.itemCode);
    if (line.aux || !code || line.history) return;
    const keys: { kind: MemoryKind; key: string }[] = [
      { kind: "code", key: memoryCodeKey(line.memory ? line.memory.was : code) },
      { kind: "code", key: memoryCodeKey(code) },
      { kind: "code", key: memoryCodeKey(line.customerItemCode) },
      { kind: "desc", key: memoryDescKey(line.description) },
    ];
    for (const k of keys) {
      const e = k.key ? index.get(`${k.kind}:${k.key}`) : undefined;
      if (!e?.fill || !memoryUsable(e) || !sameItem(e.itemCode, code)) continue;
      const fields: string[] = [];
      const spec: Record<string, string> = {};
      for (const [key, value] of Object.entries(e.fill.spec ?? {})) {
        if (!blank(value) && blank(line.spec?.[key])) {
          spec[key] = value;
          fields.push(key);
        }
      }
      const details = blank(line.details) && !blank(e.fill.details) ? text(e.fill.details) : "";
      if (details) fields.push("details");
      // the saved price is per unit: a line priced per 1,000 is never filled
      const unitPrice = blank(line.unitPrice) && line.priceUnit !== 1000 && !blank(e.fill.unitPrice) ? text(e.fill.unitPrice) : "";
      if (unitPrice) fields.push("unitPrice");
      if (fields.length) out.push({ line: i, fields, spec, details, unitPrice, by: k.kind, count: e.fill.count, order: e.fill.order ?? "", at: e.fill.at ?? "" });
      return;
    }
  });
  return out;
}

/**
 * The read with the memory applied. off: the same object. shadow: nothing changes, the would-be fills are recorded on the order
 * (`memoryShadow`, `historyShadow`). on: the item code of each filled line, with the mark on the line, and then the index: the empty
 * die / spec / details / price of a known item, with the mark `line.history` (what it filled, from which order, confirmed how many times).
 * The quantity, the description and every value the reader gave stay as they were.
 */
export function applyItemMemory<T extends PulledOrder | null>(order: T, entries: MemoryEntry[], mode: MemoryMode): T {
  if (!order || mode === "off") return order;
  const fills = planFills(order, entries);
  if (mode === "shadow") {
    // what the index would fill, on top of what the memory would fill
    const would = new Map(fills.map((f) => [f.line, f]));
    const history = planHistory({ lines: order.lines.map((l, i) => (would.has(i) ? { ...l, itemCode: would.get(i)!.itemCode } : l)) }, entries);
    if (!fills.length && !history.length) return order;
    return { ...order, ...(fills.length ? { memoryShadow: fills } : {}), ...(history.length ? { historyShadow: history } : {}) };
  }
  const byLine = new Map(fills.map((f) => [f.line, f]));
  const coded = fills.length
    ? order.lines.map((line, i) => {
        const f = byLine.get(i);
        return f ? { ...line, itemCode: f.itemCode, memory: { was: f.was, by: f.by, ...(f.trial ? { trial: true } : {}) } } : line;
      })
    : order.lines;
  const history = new Map(planHistory({ lines: coded }, entries).map((h) => [h.line, h]));
  if (!fills.length && !history.size) return order;
  return {
    ...order,
    lines: coded.map((line, i) => {
      const h = history.get(i);
      if (!h) return line;
      return {
        ...line,
        ...(Object.keys(h.spec).length ? { spec: { ...(line.spec ?? {}), ...h.spec } } : {}),
        ...(h.details ? { details: h.details } : {}),
        ...(h.unitPrice ? { unitPrice: h.unitPrice } : {}),
        history: { fields: h.fields, by: h.by, count: h.count, order: h.order, at: h.at, ...(h.count < LEARN_ESTABLISH_AT ? { trial: true } : {}) },
      };
    }),
  };
}

/** How many of the order's lines the index or the memory filled, and how many are the reader's alone (INTAKE-E step 3, the measure) */
export function indexStats(order: Pick<PulledOrder, "lines" | "readBy"> | null | undefined): { lines: number; fromIndex: number; fromReader: number; ai: boolean } {
  const lines = (order?.lines ?? []).filter((l) => !l.aux);
  const fromIndex = lines.filter((l) => l.memory || l.history).length;
  return { lines: lines.length, fromIndex, fromReader: lines.length - fromIndex, ai: order?.readBy?.source === "ai" };
}

/** The read as the reader gave it: filled item codes go back to what was read. For the reader's own audit rows */
export function withoutMemory<T extends Pick<PulledOrder, "lines">>(order: T): T {
  const plain = withoutHistory(order);
  if (!plain.lines?.some((l) => l.memory)) return plain;
  return { ...plain, lines: plain.lines.map((l) => (l.memory ? { ...l, itemCode: l.memory.was } : l)) };
}

/**
 * The read without what the index filled (die, spec, details, price go back to empty), the memory's item codes kept. For comparing a
 * document with an order already opened (mail/order-update.server.ts): a price from history is not a change the customer asked for.
 */
export function withoutHistory<T extends Pick<PulledOrder, "lines">>(order: T): T {
  if (!order.lines?.some((l) => l.history)) return order;
  return {
    ...order,
    lines: order.lines.map((l) => {
      if (!l.history) return l;
      // the index filled only fields the read left empty: they go back to empty
      const fields = new Set(l.history.fields);
      const line = { ...l, ...(fields.has("details") ? { details: "" } : {}), ...(fields.has("unitPrice") ? { unitPrice: "" } : {}) };
      if (l.spec) {
        const spec = Object.fromEntries(Object.entries(l.spec).filter(([k]) => !fields.has(k)));
        if (Object.keys(spec).length) line.spec = spec;
        else delete line.spec;
      }
      return line;
    }),
  };
}

/**
 * A saved line. `spec` is the line's effective spec (its own, and what the head of the form gave every line: the caller merges them,
 * as the audit does); spec / details / unitPrice missing — a caller from before the index, then the index learns nothing from the line.
 */
export type SavedLine = { itemCode: string; description: string; qty: number | string; spec?: Record<string, string | undefined>; details?: string; unitPrice?: string };

/** what the saved line says the index should fill next time; null — the caller sent no values (an older caller) */
export function savedFillOf(s: SavedLine): Omit<IndexFill, "count" | "order" | "at"> | null {
  if (s.spec === undefined && s.details === undefined && s.unitPrice === undefined) return null;
  const spec: Record<string, string> = {};
  for (const key of PO_SPEC_KEYS) if (!blank(s.spec?.[key])) spec[key] = text(s.spec?.[key]).slice(0, 200);
  return { ...(Object.keys(spec).length ? { spec } : {}), ...(!blank(s.details) ? { details: text(s.details).slice(0, 600) } : {}), ...(!blank(s.unitPrice) ? { unitPrice: text(s.unitPrice).slice(0, 30) } : {}) };
}

const fillSig = (f: Pick<IndexFill, "spec" | "details" | "unitPrice"> | null | undefined) =>
  JSON.stringify([Object.entries(f?.spec ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, itemKey(v)]), itemKey(f?.details ?? ""), priceKey(f?.unitPrice ?? "")]);

/** The last confirmed value wins: the same values as before — one more confirmation; other values — they replace it, counted once */
export function nextFill(prev: IndexFill | null | undefined, saved: Omit<IndexFill, "count" | "order" | "at">, source: { order: string; at: string }, sameItemAsBefore = true): IndexFill | null {
  const empty = !saved.spec && !saved.details && !saved.unitPrice;
  if (empty) return prev && sameItemAsBefore ? prev : null;
  const count = prev && sameItemAsBefore && fillSig(prev) === fillSig(saved) ? prev.count + 1 : 1;
  return { ...saved, count, order: source.order, at: source.at };
}

/**
 * Which saved line is which read line, for teaching the memory. Only sure pairs: the same item code (the reader's or the filled one),
 * then the same description, then the same quantity when it is the only one on both sides, and last a single line against a single line.
 * A line left without a pair teaches nothing. Returns, per saved line, the index of the read line or -1.
 */
export function pairLines(lines: ReadLine[], saved: SavedLine[]): number[] {
  const used = new Set<number>();
  const out = saved.map(() => -1);
  const pass = (pick: (r: ReadLine, s: SavedLine) => boolean) =>
    saved.forEach((s, si) => {
      if (out[si] !== -1) return;
      const ri = lines.findIndex((r, i) => !used.has(i) && !r.aux && pick(r, s));
      if (ri === -1) return;
      used.add(ri);
      out[si] = ri;
    });
  const code = (v: unknown) => codeOf(v).toLowerCase().replace(/\s+/g, "");
  pass((r, s) => Boolean(code(s.itemCode)) && (code(r.itemCode) === code(s.itemCode) || code(readerCode(r)) === code(s.itemCode)));
  pass((r, s) => Boolean(memoryDescKey(s.description)) && memoryDescKey(r.description) === memoryDescKey(s.description));
  const num = (v: unknown) => Number(String(v ?? "").replace(/[,\s]/g, ""));
  const once = <X,>(list: X[], same: (x: X) => boolean) => list.filter(same).length === 1;
  pass((r, s) => {
    const q = num(s.qty);
    if (!Number.isFinite(q) || q <= 0 || num(r.qty) !== q) return false;
    return once(lines.filter((x, i) => !used.has(i) && !x.aux), (x) => num(x.qty) === q) && once(saved.filter((_, i) => out[i] === -1), (x) => num(x.qty) === q);
  });
  const freeRead = lines.map((r, i) => ({ r, i })).filter(({ r, i }) => !used.has(i) && !r.aux);
  const freeSaved = out.map((v, i) => ({ v, i })).filter(({ v }) => v === -1);
  if (freeRead.length === 1 && freeSaved.length === 1 && lines.filter((r) => !r.aux).length === 1 && saved.length === 1) out[freeSaved[0]!.i] = freeRead[0]!.i;
  return out;
}

/** a value the memory filled (mode on) or would have filled (shadow), against what was saved: one audit row */
export type MemoryAuditRow = { lineNo: number; reader: string; outcome: "same" | "changed"; read: string; saved: string; /** the audit field: itemCode for the memory; unitPrice / details / spec:<key> for the index */ field?: string };

export type MemoryLearning = {
  /** entries to write: new, or with new numbers */
  upserts: MemoryEntry[];
  audit: MemoryAuditRow[];
};

/**
 * After a save: what the memory learns from it, and its audit rows. `read` is the stored read (with the marks of a fill, and
 * `memoryShadow` in shadow); `entries` are the customer's entries now.
 *
 * Per paired line, for each key the read gives (the reader's code, the customer's own code, the description):
 * - no entry: a new one, seen once, on trial. It fills the next read.
 * - the entry is the one that offered this line's value (it filled it, or would have): kept — a hit (three establish it);
 *   corrected on trial — replaced at once by what was saved; corrected when established — a contradiction, and it keeps its item.
 * - any other entry: the same item is one more sighting; another item replaces it and it starts again on trial.
 *   A stopped entry never changes.
 */
export function learnFromSave(read: Pick<PulledOrder, "lines" | "memoryShadow" | "historyShadow">, saved: SavedLine[], entries: MemoryEntry[], source: { order: string; at: string } = { order: "", at: "" }): MemoryLearning {
  const index = indexOf(entries.map((e) => ({ ...e })));
  const touched = new Map<string, MemoryEntry>();
  const audit: MemoryAuditRow[] = [];
  const pairs = pairLines(read.lines ?? [], saved);
  const own = withoutMemory(read);
  // what would fill, from the reader's own values and the entries as they are now (off and shadow: nothing was written on the line)
  const would = new Map(planFills(own, entries).map((f) => [f.line, f]));
  const shadow = new Map((read.memoryShadow ?? []).map((f) => [f.line, f]));
  saved.forEach((s, si) => {
    const ri = pairs[si]!;
    const line = ri === -1 ? undefined : read.lines[ri];
    const truth = codeOf(s.itemCode);
    if (!line || line.aux || !truth) return;
    const filled = line.memory ? { was: line.memory.was, itemCode: codeOf(line.itemCode), by: line.memory.by } : null;
    if (filled) audit.push({ lineNo: si + 1, reader: MEMORY_READER, outcome: sameItem(filled.itemCode, truth) ? "same" : "changed", read: filled.itemCode, saved: truth });
    const shadowed = !filled ? shadow.get(ri) : undefined;
    if (shadowed) audit.push({ lineNo: si + 1, reader: MEMORY_SHADOW_READER, outcome: sameItem(shadowed.itemCode, truth) ? "same" : "changed", read: shadowed.itemCode, saved: truth });
    // the index's own values (filled in mode on, or would have been in shadow), against what was saved: a row per field
    const indexed = line.history ? { reader: INDEX_READER, fields: line.history.fields, value: (f: string) => (f === "details" ? text(line.details) : f === "unitPrice" ? text(line.unitPrice) : text(line.spec?.[f])) } : null;
    const shadowHistory = !indexed ? (read.historyShadow ?? []).find((h) => h.line === ri) : undefined;
    const audited = indexed ?? (shadowHistory ? { reader: INDEX_SHADOW_READER, fields: shadowHistory.fields, value: (f: string) => (f === "details" ? shadowHistory.details : f === "unitPrice" ? shadowHistory.unitPrice : shadowHistory.spec[f] ?? "") } : null);
    if (audited) {
      for (const f of audited.fields) {
        const was = audited.value(f);
        const now = f === "details" ? text(s.details) : f === "unitPrice" ? text(s.unitPrice) : text(s.spec?.[f]);
        const same = f === "unitPrice" ? priceKey(was) === priceKey(now) : itemKey(was) === itemKey(now);
        audit.push({ lineNo: si + 1, reader: audited.reader, field: f === "details" || f === "unitPrice" ? f : `spec:${f}`, outcome: same ? "same" : "changed", read: was, saved: now });
      }
    }
    const savedFill = savedFillOf(s);
    const inUse = filled ?? would.get(ri) ?? null;
    const readCode = readerCode(line);
    const keys: { kind: MemoryKind; key: string }[] = [];
    const add = (kind: MemoryKind, key: string) => {
      if (key && !keys.some((k) => k.kind === kind && k.key === key)) keys.push({ kind, key });
    };
    add("code", memoryCodeKey(readCode));
    add("code", memoryCodeKey(line.customerItemCode));
    add("desc", memoryDescKey(line.description));
    for (const k of keys) {
      const id = `${k.kind}:${k.key}`;
      const entry = index.get(id);
      const display = { customerCode: k.kind === "code" ? (memoryCodeKey(readCode) === k.key ? readCode : text(line.customerItemCode)) : "", description: text(line.description).slice(0, 300) };
      if (!entry) {
        const fresh: MemoryEntry = { kind: k.kind, key: k.key, itemCode: truth, seen: 1, hits: 0, contradicted: 0, ...display, fill: savedFill ? nextFill(null, savedFill, source) : null };
        index.set(id, fresh);
        touched.set(id, fresh);
        continue;
      }
      if (memoryStopped(entry)) continue;
      const itemBefore = entry.itemCode;
      const kept = sameItem(entry.itemCode, truth);
      // this entry is the one that filled the line (or would have): the same kind, and its item is the value that was offered
      const offered = Boolean(inUse && inUse.by === k.kind && sameItem(inUse.itemCode, entry.itemCode) && memoryUsable(entry));
      if (offered) {
        const next = learnAfterSave(entry.hits, entry.contradicted, kept);
        entry.hits = next.hits;
        entry.contradicted = next.misses;
        // a value the memory itself wrote on the line is not a new sighting by a person; one the office typed is
        if (kept && !filled) entry.seen += 1;
        if (next.replace) Object.assign(entry, { itemCode: truth, seen: 1 }, display);
      } else if (kept) entry.seen += 1;
      else Object.assign(entry, { itemCode: truth, seen: 1, hits: 0, contradicted: 0 }, display);
      // the index follows what was saved for the item the entry now holds (a flagged entry keeps its item: its fill is left as it was)
      if (savedFill && sameItem(entry.itemCode, truth)) entry.fill = nextFill(entry.fill, savedFill, source, sameItem(itemBefore, entry.itemCode));
      touched.set(id, entry);
    }
  });
  return { upserts: [...touched.values()], audit };
}
