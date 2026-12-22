/**
 * מסך דיוק הקריאה (לולאת הלמידה שלב 2, docs/intake-learning-loop.md): מה ללמד את הקורא עכשיו.
 *
 * מהיומן של כל שדה (order_field_audit, נכתב בכל שמירה של הזמנה ממסמך): לכל לקוח ופורמט (מפתח הפורמט של order_formats), לפי שבוע —
 * כמה הזמנות נקראו, כמה מהן בלי תיקון אחד, ולכל שדה כמה פעמים הקורא צדק (same), תוקן (changed) או מולא במשרד (filled).
 * ומעל הכול: השדות שתוקנו הכי הרבה, עם מה שנקרא ומה שנשמר זה לצד זה (האחרונים). ולצידם הדוח הקיים של הזמנות שהוקלדו ביד
 * (intake_learning, learningReport).
 *
 * הסדר: הגרוע למעלה — הכי הרבה תיקונים (changed + filled), ובשוויון שיעור הקריאה הנכונה הנמוך. המסך קיים כדי לבחור מה ללמד.
 * קריאה בלבד, למפעל אחד. מחזיר רק מה שהמסך מציג: limit קבוצות / שדות / שורות, והיתר נספר ("עוד").
 * לפני מיגרציה 0308 (אין עמודת format_key): אותו דוח, כל השורות בלי מפתח.
 */
import { getSql } from "@/lib/db";
import { learningCaptureOn, learningReport, type LearningWeek } from "@/lib/mes/mail/learning-capture.server";
import { listRules, type RulesView } from "@/lib/mes/mail/intake-rules.server";
import { missingFormatKey } from "@/lib/mes/order-audit.server";

export type AccuracyTally = { same: number; changed: number; filled: number };
export type AccuracyWeek = { week: string; orders: number; clean: number } & AccuracyTally;
export type AccuracyField = { field: string } & AccuracyTally;
export type AccuracyGroup = {
  customer: string;
  /** "" — קריאה בלי מפתח פורמט (ישנה, או גוף מייל בלי קובץ) */
  formatKey: string;
  orders: number;
  /** הזמנות שאף שדה שלהן לא תוקן ולא מולא ביד */
  clean: number;
  /** מהחדש לישן */
  weeks: AccuracyWeek[];
  /** השדה שתוקן הכי הרבה ראשון */
  fields: AccuracyField[];
} & AccuracyTally;
export type CorrectionExample = { orderNo: string; outcome: "changed" | "filled"; read: string; saved: string; at: string };
export type CorrectedField = { customer: string; formatKey: string; field: string; corrections: number; latest: CorrectionExample[] } & AccuracyTally;
export type IntakeAccuracy = {
  weeks: number;
  /** הזמנות שנשמרו ממסמך בתקופה */
  orders: number;
  groups: AccuracyGroup[];
  /** כמה קבוצות (לקוח + פורמט) יש מעבר למה שהוחזר */
  moreGroups: number;
  corrected: CorrectedField[];
  moreCorrected: boolean;
  /** הזמנות שהוקלדו ביד ונסגרו "כבר נפתחה" (intake_learning): הגרוע ראשון */
  learning: LearningWeek[];
  moreLearning: number;
  /** המתג של התיעוד הזה (plants.intake_learning_capture) */
  capture: boolean;
  /** הכללים שנלמדו מתיקונים (שלב B): המצב של המפעל, ומה שדורש עין קודם */
  rules: RulesView;
};

/** כמה דוגמאות אחרונות לכל שדה שתוקן */
export const EXAMPLES_PER_FIELD = 3;

/** שיעור הקריאה הנכונה מתוך הפעמים שיש בשדה ערך שמור (same + changed + filled). null — אין */
export function sharePct(t: AccuracyTally): number | null {
  const all = t.same + t.changed + t.filled;
  return all ? Math.round((t.same / all) * 100) : null;
}

const corrections = (t: AccuracyTally) => t.changed + t.filled;
/** הגרוע למעלה: הכי הרבה תיקונים, אחר כך השיעור הנמוך */
const worstFirst = (a: AccuracyTally, b: AccuracyTally) => corrections(b) - corrections(a) || (sharePct(a) ?? 101) - (sharePct(b) ?? 101);
const zero = (): AccuracyTally => ({ same: 0, changed: 0, filled: 0 });
function add(t: AccuracyTally, outcome: string, n: number) {
  if (outcome === "same" || outcome === "changed" || outcome === "filled") t[outcome] += n;
}

/** השורות של התקופה מקובצות להזמנה, והלקוח של כל הזמנה מההזמנה עצמה (מיזוג לקוחות נראה מיד) — פעם אחת להזמנה, לא לכל שורה ביומן */
const base = (fk: string) => `
  with a as (
    select a.order_code, coalesce(${fk}, '') as format_key, date_trunc('week', a.created_at) as wk, a.field, a.outcome, count(*)::int as n
    from order_field_audit a
    where a.plant_id = $1 and a.created_at > now() - make_interval(weeks => $2::int)
    group by 1, 2, 3, 4, 5
  ), o as (
    select c.order_code, coalesce((select x.customer from orders x where x.plant_id = $1 and x.order_code = c.order_code order by x.job_no limit 1), '') as customer
    from (select distinct order_code from a) c
  )`;

const tallySql = (fk: string) => `${base(fk)}
  select o.customer, a.format_key, to_char(a.wk, 'YYYY-MM-DD') as week, a.field, a.outcome, sum(a.n)::int as n
  from a join o using (order_code)
  where a.outcome in ('same', 'changed', 'filled')
  group by 1, 2, 3, 4, 5`;

const ordersSql = (fk: string) => `${base(fk)}
  select customer, format_key, week, count(*)::int as orders, (count(*) filter (where bad = 0))::int as clean
  from (
    select o.customer, a.format_key, to_char(a.wk, 'YYYY-MM-DD') as week, a.order_code,
           coalesce(sum(a.n) filter (where a.outcome in ('changed', 'filled')), 0) as bad
    from a join o using (order_code)
    group by 1, 2, 3, 4
  ) per_order
  group by 1, 2, 3`;

const correctedSql = (fk: string) => `
  with c as (
    select a.id, a.order_no, coalesce(${fk}, '') as format_key, a.field, a.outcome, a.read_value, a.saved_value, a.created_at,
           coalesce((select x.customer from orders x where x.plant_id = a.plant_id and x.order_code = a.order_code order by x.job_no limit 1), '') as customer
    from order_field_audit a
    where a.plant_id = $1 and a.created_at > now() - make_interval(weeks => $2::int) and a.outcome in ('changed', 'filled')
  ), r as (
    select c.*, count(*) over (partition by customer, format_key, field) as n,
           row_number() over (partition by customer, format_key, field order by created_at desc, id) as rn
    from c
  ), k as (
    select r.*, dense_rank() over (order by n desc, customer, format_key, field) as pos from r where rn <= $3::int
  )
  select customer, format_key, field, n::int as n, outcome, order_no, left(read_value, 200) as read_value, left(saved_value, 200) as saved_value, created_at::text as created_at
  from k where pos <= $4::int
  order by pos, rn`;

type TallyRow = { customer: string; format_key: string; week: string; field: string; outcome: string; n: number };
type OrdersRow = { customer: string; format_key: string; week: string; orders: number; clean: number };
type CorrectedRow = { customer: string; format_key: string; field: string; n: number; outcome: string; order_no: string; read_value: string; saved_value: string; created_at: string };

export async function intakeAccuracy(plantId: string, opts: { weeks?: number; limit?: number; lite?: boolean } = {}): Promise<IntakeAccuracy> {
  const sql = await getSql();
  const weeks = Math.min(Math.max(Math.round(opts.weeks ?? 8) || 8, 1), 52);
  const limit = Math.min(Math.max(Math.round(opts.limit ?? 10) || 10, 1), 200);
  // lite: the corrections screen (intake-inbox) has its own summary; this call is then only the rules and the hand-typed report
  const read = (fk: string) =>
    opts.lite
      ? Promise.resolve([[], [], []] as [TallyRow[], OrdersRow[], CorrectedRow[]])
      : Promise.all([
      sql.query<TallyRow>(tallySql(fk), [plantId, weeks]),
      sql.query<OrdersRow>(ordersSql(fk), [plantId, weeks]),
      sql.query<CorrectedRow>(correctedSql(fk), [plantId, weeks, EXAMPLES_PER_FIELD, limit + 1]),
    ]);
  const [[tallies, counted, examples], learned, capture, rules] = await Promise.all([
    read("a.format_key").catch((error) => {
      if (!missingFormatKey(error)) throw error;
      return read("null::text");
    }),
    learningReport(plantId, weeks),
    learningCaptureOn(plantId),
    listRules(plantId, limit),
  ]);

  const key = (customer: string, formatKey: string) => `${customer}\u0000${formatKey}`;
  const groups = new Map<string, AccuracyGroup & { byWeek: Map<string, AccuracyWeek>; byField: Map<string, AccuracyField> }>();
  const groupOf = (customer: string, formatKey: string) => {
    const k = key(customer, formatKey);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { customer, formatKey, orders: 0, clean: 0, ...zero(), weeks: [], fields: [], byWeek: new Map(), byField: new Map() }));
    return g;
  };
  const weekOf = (g: { byWeek: Map<string, AccuracyWeek> }, week: string) => {
    let w = g.byWeek.get(week);
    if (!w) g.byWeek.set(week, (w = { week, orders: 0, clean: 0, ...zero() }));
    return w;
  };
  for (const r of tallies) {
    const g = groupOf(r.customer, r.format_key);
    const n = Number(r.n);
    add(g, r.outcome, n);
    add(weekOf(g, r.week), r.outcome, n);
    let f = g.byField.get(r.field);
    if (!f) g.byField.set(r.field, (f = { field: r.field, ...zero() }));
    add(f, r.outcome, n);
  }
  let orders = 0;
  for (const r of counted) {
    const g = groupOf(r.customer, r.format_key);
    const w = weekOf(g, r.week);
    w.orders += Number(r.orders);
    w.clean += Number(r.clean);
    g.orders += Number(r.orders);
    g.clean += Number(r.clean);
    orders += Number(r.orders);
  }
  const all = [...groups.values()]
    .map(({ byWeek, byField, ...g }) => ({
      ...g,
      weeks: [...byWeek.values()].sort((a, b) => b.week.localeCompare(a.week)),
      fields: [...byField.values()].sort((a, b) => worstFirst(a, b) || a.field.localeCompare(b.field)),
    }))
    .sort((a, b) => worstFirst(a, b) || b.orders - a.orders || a.customer.localeCompare(b.customer, "he") || a.formatKey.localeCompare(b.formatKey));

  // השדות שתוקנו הכי הרבה: השאילתה כבר מסודרת (הכי הרבה תיקונים ראשון) ומחזירה עד limit + 1 שדות, עם הדוגמאות האחרונות של כל אחד
  const corrected: CorrectedField[] = [];
  for (const r of examples) {
    let last = corrected[corrected.length - 1];
    if (!last || last.customer !== r.customer || last.formatKey !== r.format_key || last.field !== r.field) {
      const tally = groups.get(key(r.customer, r.format_key))?.byField.get(r.field) ?? zero();
      corrected.push((last = { customer: r.customer, formatKey: r.format_key, field: r.field, corrections: Number(r.n), same: tally.same, changed: tally.changed, filled: tally.filled, latest: [] }));
    }
    last.latest.push({ orderNo: r.order_no, outcome: r.outcome === "filled" ? "filled" : "changed", read: r.read_value, saved: r.saved_value, at: r.created_at });
  }

  const learning = [...learned].sort((a, b) => b.reads - b.clean - (a.reads - a.clean) || b.week.localeCompare(a.week) || a.customer.localeCompare(b.customer, "he"));
  return {
    weeks,
    orders,
    groups: all.slice(0, limit),
    moreGroups: Math.max(all.length - limit, 0),
    corrected: corrected.slice(0, limit),
    moreCorrected: corrected.length > limit,
    learning: learning.slice(0, limit),
    moreLearning: Math.max(learning.length - limit, 0),
    capture,
    rules,
  };
}
