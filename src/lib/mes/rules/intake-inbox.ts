/**
 * תיבת ההזמנות, תיקוני המשרד (the owner 1.12: "לבדוק איך להפוך את הדף ליעיל יותר, לפי לקוחות / לפי כללים. ושהכול ייראה הרבה יותר אסתטי").
 *
 * Pure, no database and no *.server import: the grouping, the summary, the filters and the human labels of the corrections screen.
 * The rows come from mail/intake-inbox.server.ts (one summary query, no N+1); the screen is components/intake-inbox-view.tsx.
 *
 * Two views of the same rows:
 * - by customer (default): one card per customer, worst first (most corrections, then lowest read-correct share);
 * - by rule (field): one card per field, the customers under it, and what the index has learned for each customer.
 * Never shown to the office: a format key (tax:…|text), a raw spec key (lengthMm), an empty string. Those go through the labels below.
 */
export type InboxTally = { same: number; changed: number; filled: number };
/** one row per customer × field × outcome in the period */
export type InboxTallyRow = { customer: string; field: string; outcome: string; n: number; lastAt: string };
export type InboxOrdersRow = { customer: string; orders: number; clean: number };
export type InboxExample = { customer: string; field: string; outcome: "changed" | "filled"; orderNo: string; read: string; saved: string; at: string };
/** what the index kept for one item of a customer (customer_item_memory): shown as "will be filled from history" */
export type InboxLearned = {
  customer: string;
  itemCode: string;
  customerCode: string;
  description: string;
  spec?: Record<string, string>;
  details?: string;
  unitPrice?: string;
  /** saves in a row that confirmed exactly this */
  count: number;
};
export type InboxRaw = { days: number; tallies: InboxTallyRow[]; orders: InboxOrdersRow[]; examples: InboxExample[]; learned: InboxLearned[] };

export type InboxView = "customer" | "rule";
export type InboxFilter = {
  search: string;
  /** "" — all fields */
  field: string;
  /** keep only customers whose read-correct share is below this number (percent); 0 / null — no limit */
  below: number | null;
};

/** below this read-correct share the number turns red: the only place the screen uses red */
export const LOW_ACCURACY = 70;

const zero = (): InboxTally => ({ same: 0, changed: 0, filled: 0 });
const bump = (t: InboxTally, outcome: string, n: number) => {
  if (outcome === "same" || outcome === "changed" || outcome === "filled") t[outcome] += n;
};
const all = (t: InboxTally) => t.same + t.changed + t.filled;
export const correctionsOf = (t: InboxTally) => t.changed + t.filled;
/** share of the saved values that the reader got right; null — nothing saved yet */
export const accuracyOf = (t: InboxTally): number | null => (all(t) ? Math.round((t.same / all(t)) * 100) : null);
export const isLow = (accuracy: number | null) => accuracy !== null && accuracy < LOW_ACCURACY;

export type FieldBlock = { field: string; corrections: number; accuracy: number | null; lastAt: string; examples: InboxExample[] } & InboxTally;
export type CustomerCard = {
  customer: string;
  orders: number;
  clean: number;
  corrections: number;
  accuracy: number | null;
  lastAt: string;
  /** newest correction first: the chips and the blocks */
  fields: FieldBlock[];
  learned: InboxLearned[];
} & InboxTally;
export type RuleCustomer = { customer: string; corrections: number; accuracy: number | null; lastAt: string; examples: InboxExample[]; learned: InboxLearned[] };
export type RuleCard = { field: string; corrections: number; accuracy: number | null; lastAt: string; customers: RuleCustomer[] } & InboxTally;
export type InboxSummary = { customers: number; corrections: number; orders: number; accuracy: number | null };
export type InboxResult = { summary: InboxSummary; customers: CustomerCard[]; rules: RuleCard[]; fields: string[] };

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const newer = (a: string, b: string) => (a > b ? a : b);
const byWorst = (a: { corrections: number; accuracy: number | null }, b: { corrections: number; accuracy: number | null }) =>
  b.corrections - a.corrections || (a.accuracy ?? 101) - (b.accuracy ?? 101);

/**
 * Group the raw rows. `field` narrows every number to that field; `search` keeps customers whose name, or an order number among their
 * examples, contains the text; `below` keeps customers (after the field narrowing) under that share. Sorting: worst first.
 * `fields` is the list for the filter: every field that has a row in the period, whatever the current filter is.
 */
export function buildInbox(raw: InboxRaw, filter: InboxFilter): InboxResult {
  const who = (c: string) => c.trim();
  const fieldSet = new Set<string>();
  type Acc = { tally: InboxTally; lastAt: string; byField: Map<string, FieldBlock> };
  const customers = new Map<string, Acc>();
  const accOf = (customer: string) => {
    let a = customers.get(customer);
    if (!a) customers.set(customer, (a = { tally: zero(), lastAt: "", byField: new Map() }));
    return a;
  };
  for (const r of raw.tallies) {
    fieldSet.add(r.field);
    if (filter.field && r.field !== filter.field) continue;
    const a = accOf(who(r.customer));
    const n = Number(r.n) || 0;
    bump(a.tally, r.outcome, n);
    let f = a.byField.get(r.field);
    if (!f) a.byField.set(r.field, (f = { field: r.field, ...zero(), corrections: 0, accuracy: null, lastAt: "", examples: [] }));
    bump(f, r.outcome, n);
    if (r.outcome !== "same" && r.lastAt) {
      f.lastAt = newer(f.lastAt, r.lastAt);
      a.lastAt = newer(a.lastAt, r.lastAt);
    }
  }
  const examples = new Map<string, InboxExample[]>();
  for (const e of raw.examples) {
    if (filter.field && e.field !== filter.field) continue;
    const k = `${who(e.customer)}\u0000${e.field}`;
    const list = examples.get(k) ?? [];
    list.push(e);
    examples.set(k, list);
  }
  const learned = new Map<string, InboxLearned[]>();
  for (const l of raw.learned) learned.set(who(l.customer), [...(learned.get(who(l.customer)) ?? []), l]);
  const counted = new Map<string, InboxOrdersRow>();
  for (const o of raw.orders) {
    const c = counted.get(who(o.customer)) ?? { customer: who(o.customer), orders: 0, clean: 0 };
    c.orders += Number(o.orders) || 0;
    c.clean += Number(o.clean) || 0;
    counted.set(c.customer, c);
  }

  const needle = norm(filter.search);
  const cards: CustomerCard[] = [];
  for (const [customer, a] of customers) {
    const fields = [...a.byField.values()].map((f) => ({
      ...f,
      corrections: correctionsOf(f),
      accuracy: accuracyOf(f),
      examples: (examples.get(`${customer}\u0000${f.field}`) ?? []).slice().sort((x, y) => y.at.localeCompare(x.at)),
    }));
    fields.sort((x, y) => y.lastAt.localeCompare(x.lastAt) || y.corrections - x.corrections || x.field.localeCompare(y.field));
    const card: CustomerCard = {
      customer,
      orders: counted.get(customer)?.orders ?? 0,
      clean: counted.get(customer)?.clean ?? 0,
      ...a.tally,
      corrections: correctionsOf(a.tally),
      accuracy: accuracyOf(a.tally),
      lastAt: a.lastAt,
      fields,
      learned: learned.get(customer) ?? [],
    };
    if (needle && !norm(customer).includes(needle) && !fields.some((f) => f.examples.some((e) => norm(e.orderNo).includes(needle)))) continue;
    if (filter.below && !(card.accuracy !== null && card.accuracy < filter.below)) continue;
    cards.push(card);
  }
  cards.sort((a, b) => byWorst(a, b) || b.orders - a.orders || a.customer.localeCompare(b.customer, "he"));

  // by rule: the same cards turned around — only the fields that were corrected, the customers under each
  const rules = new Map<string, RuleCard>();
  for (const c of cards) {
    for (const f of c.fields) {
      if (!f.corrections) continue;
      let r = rules.get(f.field);
      if (!r) rules.set(f.field, (r = { field: f.field, ...zero(), corrections: 0, accuracy: null, lastAt: "", customers: [] }));
      r.same += f.same;
      r.changed += f.changed;
      r.filled += f.filled;
      r.lastAt = newer(r.lastAt, f.lastAt);
      r.customers.push({ customer: c.customer, corrections: f.corrections, accuracy: f.accuracy, lastAt: f.lastAt, examples: f.examples, learned: learnedFor(f.field, c.learned) });
    }
  }
  const ruleCards = [...rules.values()].map((r) => ({ ...r, corrections: correctionsOf(r), accuracy: accuracyOf(r), customers: r.customers.sort(byWorst) }));
  ruleCards.sort((a, b) => byWorst(a, b) || a.field.localeCompare(b.field));

  const total = zero();
  let orders = 0;
  for (const c of cards) {
    total.same += c.same;
    total.changed += c.changed;
    total.filled += c.filled;
    orders += c.orders;
  }
  return {
    summary: { customers: cards.length, corrections: correctionsOf(total), orders, accuracy: accuracyOf(total) },
    customers: cards,
    rules: ruleCards,
    fields: [...fieldSet].sort(),
  };
}

/** the index entries that bear on a field: the item code mapping for the code, spec / details / unit price for their own fields */
export function learnedFor(field: string, learned: InboxLearned[]): InboxLearned[] {
  if (field === "itemCode") return learned.filter((l) => l.itemCode);
  if (field === "spec") return learned.filter((l) => l.spec && Object.keys(l.spec).length);
  if (field === "details") return learned.filter((l) => l.details);
  if (field === "unitPrice") return learned.filter((l) => l.unitPrice);
  return [];
}

// ---------------------------------------------------------------- labels

type Tr = (key: string, params?: Record<string, string | number>) => string;
const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
/** a dash, an ellipsis or nothing at all: empty on the screen (rendered as a muted dash) */
const isBlank = (v: string) => v === "" || v === "—" || v === "–" || v === "-" || v === "(ריק)";

const SPEC_KEYS = ["lengthMm", "widthMm", "heightMm", "material", "gsm", "sheetW", "sheetL", "colorsFace", "varnish", "lamination", "die", "dieTool", "packUnits", "packType", "finishNote"] as const;
const SPEC_KEY_SET = new Set<string>(SPEC_KEYS);

/**
 * The audit stores a spec as "key: value · key: value" (a changed key as "key: old → new"). `side` picks which half of a changed key
 * is meant; text cut at the end of the column (a half pair with no colon) and keys we do not know are dropped, never shown raw.
 */
export function parseSpec(text: string, side: "read" | "saved" = "saved"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(text ?? "").split("·")) {
    const m = /^\s*([A-Za-z]+)\s*:\s*(.*?)\s*$/.exec(part);
    if (!m || !SPEC_KEY_SET.has(m[1]!)) continue;
    const [before, after] = m[2]!.split("→").map((s) => s.trim()) as [string, string | undefined];
    const v = after === undefined ? before : side === "read" ? before : after;
    if (!isBlank(v)) out[m[1]!] = v;
  }
  return out;
}

/** 362×278×30 מ״מ · 40 יח׳ באריזה · חומר DP-320 · לכה: אין · מבלט: לא */
export function specLabel(spec: Record<string, string | undefined>, tr: Tr): string {
  const v = (k: string) => clean(spec[k]);
  const parts: string[] = [];
  const mm = tr("inbox.spec.mm");
  const [l, w, h] = [v("lengthMm"), v("widthMm"), v("heightMm")];
  if (l && w) parts.push(`${[l, w, h].filter(Boolean).join("×")} ${mm}`);
  else {
    if (l) parts.push(`${tr("inbox.spec.length")} ${l} ${mm}`);
    if (w) parts.push(`${tr("inbox.spec.width")} ${w} ${mm}`);
    if (h) parts.push(`${tr("inbox.spec.height")} ${h} ${mm}`);
  }
  if (v("packUnits")) parts.push(tr("inbox.spec.pack", { n: v("packUnits") }));
  if (v("material")) parts.push(tr("inbox.spec.material", { v: v("material") }));
  if (v("gsm")) parts.push(tr("inbox.spec.gsm", { v: v("gsm") }));
  if (v("sheetW") && v("sheetL")) parts.push(tr("inbox.spec.sheet", { w: v("sheetW"), l: v("sheetL") }));
  if (v("colorsFace")) parts.push(tr("inbox.spec.colors", { v: v("colorsFace") }));
  if (v("varnish")) parts.push(tr("inbox.spec.varnish", { v: v("varnish") }));
  if (v("lamination")) parts.push(tr("inbox.spec.lamination", { v: v("lamination") }));
  if (v("die")) parts.push(tr("inbox.spec.die", { v: v("die") }));
  if (v("dieTool")) parts.push(tr("inbox.spec.dieTool", { v: v("dieTool") }));
  if (v("packType")) parts.push(tr("inbox.spec.packType", { v: v("packType") }));
  if (v("finishNote")) parts.push(tr("inbox.spec.finish", { v: v("finishNote") }));
  return parts.join(" · ");
}

/**
 * What the office sees for a value read or saved in a field. null — empty (the screen draws a muted dash). Never the raw key:
 * a spec is turned into the sentence above, any other text is only tidied.
 */
export function valueLabel(field: string, value: string, tr: Tr, side: "read" | "saved" = "saved"): string | null {
  const raw = clean(value);
  if (isBlank(raw)) return null;
  if (field === "spec") return specLabel(parseSpec(raw, side), tr) || null;
  return raw;
}

/** the learned entry as one line: the item, then what will be filled */
export function learnedLabel(l: InboxLearned, tr: Tr): { item: string; fill: string } {
  const item = clean(l.customerCode) || clean(l.description) || clean(l.itemCode);
  const bits: string[] = [];
  if (l.itemCode && clean(l.customerCode)) bits.push(tr("inbox.learned.code", { v: l.itemCode }));
  if (l.spec) {
    const s = specLabel(l.spec, tr);
    if (s) bits.push(s);
  }
  if (clean(l.details)) bits.push(tr("inbox.learned.details", { v: clean(l.details) }));
  if (clean(l.unitPrice)) bits.push(tr("inbox.learned.price", { v: clean(l.unitPrice) }));
  return { item, fill: bits.join(" · ") };
}

/** dd/MM/yy HH:mm from the stored timestamp, already in the plant's clock and date format by fmtDateTime (any separator) */
export function shortWhen(formatted: string): string {
  return formatted.replace(/^(\d{2}([./])\d{2}\2)\d{2}(\d{2})/, "$1$3");
}
