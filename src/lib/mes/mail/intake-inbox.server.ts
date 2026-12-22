/**
 * תיבת ההזמנות, תיקוני המשרד (the owner 1.12): הנתונים של המסך המקובץ לפי לקוח / לפי כלל (rules/intake-inbox.ts, components/intake-inbox-view.tsx).
 *
 * ארבע שאילתות במקביל, בלי N+1 ובלי טבלה חדשה: הסיכום לפי לקוח × שדה × תוצאה, ההזמנות הנקיות לפי לקוח, הדוגמאות האחרונות
 * (עד EXAMPLES לכל לקוח ושדה, בגבול כולל), והמילוי שהאינדקס למד (customer_item_memory.fill, עד LEARNED_PER_CUSTOMER לכל לקוח).
 * הלקוח של כל הזמנה מההזמנה עצמה, פעם אחת להזמנה. קריאה בלבד, למפעל אחד. לפני מיגרציה 0321 (אין עמודת fill): בלי המילוי.
 */
import { getSql } from "@/lib/db";
import { missingFill } from "@/lib/mes/mail/item-memory.server";
import type { InboxExample, InboxLearned, InboxOrdersRow, InboxRaw, InboxTallyRow } from "@/lib/mes/rules/intake-inbox";

export type { InboxRaw } from "@/lib/mes/rules/intake-inbox";

export const EXAMPLES = 5;
export const LEARNED_PER_CUSTOMER = 3;
/** the most example rows one screen load carries */
const EXAMPLE_CAP = 3000;
export const PERIODS = [7, 30, 90] as const;

const cust = `coalesce((select x.customer from orders x where x.plant_id = $1 and x.order_code = c.order_code order by x.job_no limit 1), '')`;
const window = `a.plant_id = $1 and a.created_at > now() - make_interval(days => $2::int)`;

const tallySql = `
  with a as (select a.order_code, a.field, a.outcome, a.created_at from order_field_audit a where ${window} and a.outcome in ('same', 'changed', 'filled')),
  o as (select c.order_code, ${cust} as customer from (select distinct order_code from a) c)
  select o.customer, a.field, a.outcome, count(*)::int as n, max(a.created_at)::text as last_at
  from a join o using (order_code) group by 1, 2, 3`;

const ordersSql = `
  with a as (select a.order_code, a.outcome from order_field_audit a where ${window} and a.outcome in ('same', 'changed', 'filled')),
  o as (select c.order_code, ${cust} as customer from (select distinct order_code from a) c),
  per as (select o.customer, a.order_code, count(*) filter (where a.outcome in ('changed', 'filled')) as bad from a join o using (order_code) group by 1, 2)
  select customer, count(*)::int as orders, (count(*) filter (where bad = 0))::int as clean from per group by 1`;

const examplesSql = `
  with c as (
    select a.id, a.order_no, a.field, a.outcome, a.read_value, a.saved_value, a.created_at,
           coalesce((select x.customer from orders x where x.plant_id = a.plant_id and x.order_code = a.order_code order by x.job_no limit 1), '') as customer
    from order_field_audit a where ${window} and a.outcome in ('changed', 'filled')
  ), r as (select c.*, row_number() over (partition by customer, field order by created_at desc, id) as rn from c)
  select customer, field, outcome, order_no, left(read_value, 300) as read_value, left(saved_value, 300) as saved_value, created_at::text as created_at
  from r where rn <= $3::int order by created_at desc limit ${EXAMPLE_CAP}`;

const learnedSql = (withFill: boolean) => `
  select customer, item_code, customer_code, description, ${withFill ? "fill" : "null::jsonb as fill"}
  from (
    select m.*, row_number() over (partition by m.customer order by m.last_seen desc) as rn
    from customer_item_memory m where m.plant_id = $1 and (${withFill ? "m.fill is not null or " : ""}coalesce(m.item_code, '') <> '')
  ) k where rn <= $2::int`;

type TallyRow = { customer: string; field: string; outcome: string; n: number; last_at: string };
type ExampleRow = { customer: string; field: string; outcome: string; order_no: string; read_value: string; saved_value: string; created_at: string };
type LearnedRow = { customer: string; item_code: string | null; customer_code: string | null; description: string | null; fill: unknown };

function fillObject(value: unknown): { spec?: Record<string, string>; details?: string; unitPrice?: string; count: number } | null {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== "object") return null;
  const f = v as { spec?: unknown; details?: unknown; unitPrice?: unknown; count?: unknown };
  const spec: Record<string, string> = {};
  if (f.spec && typeof f.spec === "object") for (const [k, x] of Object.entries(f.spec as Record<string, unknown>)) if (String(x ?? "").trim()) spec[k] = String(x);
  return { spec: Object.keys(spec).length ? spec : undefined, details: String(f.details ?? "").trim() || undefined, unitPrice: String(f.unitPrice ?? "").trim() || undefined, count: Number(f.count) || 0 };
}

export async function intakeInbox(plantId: string, opts: { days?: number } = {}): Promise<InboxRaw> {
  const sql = await getSql();
  const days = (PERIODS as readonly number[]).includes(Number(opts.days)) ? Number(opts.days) : 30;
  const learned = (withFill: boolean) => sql.query<LearnedRow>(learnedSql(withFill), [plantId, LEARNED_PER_CUSTOMER]);
  const [tallies, orders, examples, memory] = await Promise.all([
    sql.query<TallyRow>(tallySql, [plantId, days]),
    sql.query<InboxOrdersRow>(ordersSql, [plantId, days]),
    sql.query<ExampleRow>(examplesSql, [plantId, days, EXAMPLES]),
    learned(true).catch((error) => {
      if (!missingFill(error)) throw error;
      return learned(false);
    }),
  ]);
  const entries: InboxLearned[] = [];
  for (const r of memory) {
    const fill = fillObject(r.fill);
    entries.push({ customer: r.customer ?? "", itemCode: r.item_code ?? "", customerCode: r.customer_code ?? "", description: r.description ?? "", spec: fill?.spec, details: fill?.details, unitPrice: fill?.unitPrice, count: fill?.count ?? 0 });
  }
  return {
    days,
    tallies: tallies.map((r): InboxTallyRow => ({ customer: r.customer ?? "", field: r.field, outcome: r.outcome, n: Number(r.n), lastAt: r.last_at ?? "" })),
    orders: orders.map((r) => ({ customer: r.customer ?? "", orders: Number(r.orders), clean: Number(r.clean) })),
    examples: examples.map((r): InboxExample => ({ customer: r.customer ?? "", field: r.field, outcome: r.outcome === "filled" ? "filled" : "changed", orderNo: r.order_no ?? "", read: r.read_value ?? "", saved: r.saved_value ?? "", at: r.created_at })),
    learned: entries,
  };
}
