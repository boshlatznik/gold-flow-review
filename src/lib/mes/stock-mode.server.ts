/**
 * מחסן סופרמרקט, שלב ב׳: מסך המלאי (שורה = לקוח + מק״ט), הצעות לסיווג, ייצוא CSV.
 * הכמות מ־stockByOrder (המקום היחיד שמחשב "כמה יש במחסן"). הספים והאות ב־rules/stock-mode.ts.
 * שרת בלבד: מיובא מתוך handler (import דינמי).
 */
import { type Sql } from "@/lib/db";
import { SHIP_QUEUE_SQL, stockByOrder } from "@/lib/mes/api/stock";
import { parseSpec } from "@/lib/mes/catalog";
import { ageBucket, DEFAULT_LEAD_DAYS, dismissedRecently, shouldSuggest, stockSignal, suggestionSigns, surplusOf, weeklyRate, type Pull, type SignCode } from "@/lib/mes/rules/stock-mode";
import type { StockPallet, StockRow, StockView } from "@/lib/mes/rules/stock-view";

const DAY = 86_400_000;
const ymdOf = (v: unknown) => String(v instanceof Date ? v.toISOString() : v ?? "").slice(0, 10);

export type { CalloffRow, StockPallet, StockRow, StockView, SuggestionRow } from "@/lib/mes/rules/stock-view";

export async function buildStockView(sql: Sql, plantId: string, today: string): Promise<StockView> {
  const orders = await sql<{ id: string; job_no: string; customer: string; item_code: string; description: string; qty_ordered: number; spec: string }>`
    select id, job_no, customer, item_code, description, qty_ordered, spec from orders where plant_id = ${plantId} and supply_mode = 'stock' and cancelled_at is null order by created_at
  `;
  const ids = orders.map((o) => o.id);
  const stock = await stockByOrder(plantId, ids);
  const pallets = ids.length
    ? await sql<{ order_id: string; wo_no: string; qty: number; collected: boolean; fg_location: string; created_at: unknown }>`
        select w.order_id, w.wo_no, (w.qty + coalesce(w.boxed_here, 0))::int as qty, w.fg_location, w.created_at,
               exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where c.plant_id = ${plantId} and cl.plant_id = ${plantId} and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids)))) as collected
        from work_orders w
        where w.plant_id = ${plantId} and w.order_id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
          and w.status = 'released' and w.sheet_ups = 0 and (w.qty + coalesce(w.boxed_here, 0)) > 0
          and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
          and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
      `
    : [];
  const pulls = ids.length
    ? await sql<{ order_id: string; day: unknown; qty: number }>`
        select l.order_id, (d.issued_at at time zone 'Asia/Jerusalem')::date as day, sum(l.qty)::int as qty
        from delivery_lines l join deliveries d on d.id = l.delivery_id
        where d.plant_id = ${plantId} and d.status in ('issued', 'shipped') and d.issued_at is not null
          and l.order_id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
        group by l.order_id, d.id, day
      `
    : [];
  const programs = await sql<{ customer: string; item_code: string; min_qty: number; target_qty: number; lead_days: number }>`
    select customer, item_code, min_qty, target_qty, lead_days from stock_programs where plant_id = ${plantId} and active
  `;
  const open = await sql<{ customer: string; item_code: string; q: number }>`
    select customer, item_code, sum(greatest(0, qty - shipped_qty))::int as q from stock_calloffs where plant_id = ${plantId} and status in ('open', 'noted') group by customer, item_code
  `;
  const groups = new Map<string, typeof orders>();
  for (const o of orders) groups.set(`${o.customer}|${o.item_code}`, [...(groups.get(`${o.customer}|${o.item_code}`) ?? []), o]);
  const rows: StockRow[] = [];
  for (const [key, list] of groups) {
    const first = list[0]!;
    const mine = new Set(list.map((o) => o.id));
    const onHand = list.reduce((s, o) => s + (stock.get(o.id)?.available ?? 0), 0);
    const pl = pallets.filter((p) => mine.has(p.order_id));
    const places = new Map<string, number>();
    for (const p of pl) places.set(p.fg_location || "", (places.get(p.fg_location || "") ?? 0) + 1);
    const oldest = pl.length ? Math.min(...pl.map((p) => new Date(String(p.created_at)).getTime())) : null;
    const ageDays = oldest === null ? 0 : Math.max(0, Math.floor((new Date(`${today}T12:00:00Z`).getTime() - oldest) / DAY));
    const pv: Pull[] = pulls.filter((p) => mine.has(p.order_id)).map((p) => ({ day: ymdOf(p.day), qty: Number(p.qty) }));
    const lastPull = pv.length ? pv.map((p) => p.day).sort().at(-1)! : "";
    const rate = weeklyRate(pv, today);
    const program = programs.find((p) => p.customer === first.customer && p.item_code === first.item_code) ?? null;
    const sinceDays = lastPull ? Math.floor((new Date(`${today}T12:00:00Z`).getTime() - new Date(`${lastPull}T12:00:00Z`).getTime()) / DAY) : null;
    const { signal, cover } = stockSignal({ onHand, minQty: Number(program?.min_qty ?? 0), rate, leadDays: Number(program?.lead_days ?? DEFAULT_LEAD_DAYS), ageDays, daysSincePull: sinceDays });
    const price = Number(parseSpec(first.spec).unitPrice);
    const unitPrice = Number.isFinite(price) && price > 0 ? price : null;
    rows.push({
      key,
      customer: first.customer,
      itemCode: first.item_code,
      description: first.description,
      orders: list.map((o) => {
        const s = stock.get(o.id);
        return { id: o.id, jobNo: o.job_no, available: s?.available ?? 0, surplus: s ? surplusOf({ available: s.available, qtyOrdered: Number(o.qty_ordered), taken: s.taken }) : 0 };
      }),
      onHand,
      pallets: pl.length,
      palletList: pl
        .map((p): StockPallet => ({ woNo: p.wo_no, place: p.fg_location, ageDays: Math.max(0, Math.floor((new Date(`${today}T12:00:00Z`).getTime() - new Date(String(p.created_at)).getTime()) / DAY)), qty: Number(p.qty), collected: Boolean(p.collected) }))
        .sort((a, b) => b.ageDays - a.ageDays || a.woNo.localeCompare(b.woNo)),
      locations: [...places].map(([place, n]) => ({ place, n })).sort((a, b) => b.n - a.n),
      ageDays,
      ageBucket: ageBucket(ageDays),
      lastPull,
      weeklyRate: rate === null ? null : Math.round(rate),
      cover: cover === null ? null : Math.round(cover * 10) / 10,
      openCalloffs: Number(open.find((o) => o.customer === first.customer && o.item_code === first.item_code)?.q ?? 0),
      signal,
      surplus: 0,
      unitPrice,
      value: unitPrice === null ? null : Math.round(onHand * unitPrice),
      program: program ? { minQty: Number(program.min_qty), targetQty: Number(program.target_qty), leadDays: Number(program.lead_days) } : null,
    });
    rows.at(-1)!.surplus = rows.at(-1)!.orders.reduce((n, o) => n + o.surplus, 0);
  }
  // בלי מחיר על ההזמנה: המחיר האחרון שנקלט להזמנה אחרת של אותו לקוח ומק״ט (אותו מקור כמו קובץ חשבשבת: spec.unitPrice). אין מחיר: "—"
  // המחיר: קודם מה שחשבשבת החזיר (נרשם באירוע התעודה "מחיר מההזמנה בחשבשבת — <מק״ט>: <מחיר>"), ואז מחיר ההזמנה עצמה, ואז מחיר הזמנה קודמת של אותו לקוח ומק״ט
  const hashEvents = rows.length
    ? await sql<{ detail: string; customer: string }>`
        select e.detail, d.customer from delivery_events e join deliveries d on d.id = e.delivery_id
        where e.plant_id = ${plantId} and e.action = 'חשבשבת' and e.detail like 'מחיר מההזמנה בחשבשבת — %' order by e.created_at desc limit 500
      `
    : [];
  const hashPrice = new Map<string, number>();
  for (const e of hashEvents) {
    const m = /^מחיר מההזמנה בחשבשבת — (.+?): ([0-9]+(?:\.[0-9]+)?)/.exec(e.detail);
    // לפי לקוח + מק״ט (אותו מק״ט אצל לקוח אחר יכול להיות במחיר אחר); האחרון בכל זוג גובר
    const key = `${e.customer}|${m?.[1]?.trim()}`;
    if (m && !hashPrice.has(key)) hashPrice.set(key, Number(m[2]));
  }
  for (const r of rows) {
    const h = hashPrice.get(`${r.customer}|${r.itemCode.trim()}`);
    if (h && h > 0) {
      r.unitPrice = h;
      r.value = Math.round(r.onHand * h);
    }
  }
  const unpriced = rows.filter((r) => r.unitPrice === null);
  if (unpriced.length) {
    const earlier = await sql<{ customer: string; item_code: string; spec: string }>`
      select customer, item_code, spec from orders
      where plant_id = ${plantId} and item_code = any(${[...new Set(unpriced.map((r) => r.itemCode))]}::text[]) and customer = any(${[...new Set(unpriced.map((r) => r.customer))]}::text[])
      order by created_at desc limit 500
    `;
    for (const r of unpriced) {
      const hit = earlier.map((o) => (o.customer === r.customer && o.item_code === r.itemCode ? Number(parseSpec(o.spec).unitPrice) : 0)).find((n) => Number.isFinite(n) && n > 0);
      if (hit) {
        r.unitPrice = hit;
        r.value = Math.round(r.onHand * hit);
      }
    }
  }
  rows.sort((a, b) => a.customer.localeCompare(b.customer, "he") || a.itemCode.localeCompare(b.itemCode));
  const calloffRows = await sql<{ id: string; customer: string; item_code: string; qty: number; need_by: unknown; customer_ref: string; status: string; created_at: unknown; shipped_qty: number; doc_no: string | null; collected: number; source: string; created_by_name: string }>`
    select c.id, c.customer, c.item_code, c.qty, c.need_by, c.customer_ref, c.status, c.created_at, c.shipped_qty, d.doc_no, c.source, c.created_by_name,
           coalesce((select sum(w.qty + coalesce(w.boxed_here, 0)) from stock_calloff_lines cl join work_orders w on w.id in (select jsonb_array_elements_text(cl.wo_ids)) where cl.calloff_id = c.id and w.plant_id = ${plantId} and w.status <> 'cancelled'), 0)::int as collected
    from stock_calloffs c left join deliveries d on d.id = c.delivery_id
    where c.plant_id = ${plantId} and (c.status in ('open', 'noted') or c.created_at > now() - interval '30 days')
    order by c.created_at desc limit 100
  `;
  const sug = await sql<{ id: string; order_id: string; job_no: string; customer: string; item_code: string; description: string; score: number; reasons: { code: SignCode }[]; batch: string }>`
    select s.id, s.order_id, o.job_no, o.customer, o.item_code, o.description, s.score, s.reasons, s.batch
    from stock_mode_suggestions s join orders o on o.id = s.order_id
    where s.plant_id = ${plantId} and s.status = 'pending' and o.supply_mode = 'mto' order by o.customer, o.job_no
  `;
  const avail = await stockByOrder(plantId, sug.map((s) => s.order_id));
  const byCustomer = new Map<string, number | null>();
  for (const r of rows) byCustomer.set(r.customer, r.value === null ? (byCustomer.get(r.customer) ?? null) : (byCustomer.get(r.customer) ?? 0) + r.value);
  return {
    rows,
    calloffs: calloffRows.map((c) => ({ id: c.id, customer: c.customer, itemCode: c.item_code, qty: Number(c.qty), collected: Number(c.collected), needBy: ymdOf(c.need_by), customerRef: c.customer_ref, status: c.status, shipped: Number(c.shipped_qty), createdAt: ymdOf(c.created_at), docNo: c.doc_no ?? "", source: c.source, createdBy: c.created_by_name })),
    suggestions: sug.map((s) => ({ id: s.id, orderId: s.order_id, jobNo: s.job_no, customer: s.customer, itemCode: s.item_code, description: s.description, available: avail.get(s.order_id)?.available ?? 0, score: Number(s.score), codes: (s.reasons ?? []).map((r) => r.code), batch: s.batch })),
    customers: [...byCustomer].map(([customer, value]) => ({ customer, value })).sort((a, b) => a.customer.localeCompare(b.customer, "he")),
    migrationCount: Number((await sql<{ n: number }>`select count(*)::int as n from orders where plant_id = ${plantId} and supply_mode = 'stock' and supply_mode_source = 'migration'`)[0]?.n ?? 0),
  };
}

/**
 * הצעות סיווג (לא משנה כלום בלי לחיצה): הזמנות mto עם מלאי, לפי הסימנים ב־rules/stock-mode.ts. נקראת מהלילה ומכפתור "חשב הצעות".
 * שתי שאילתות בסך הכל (תקציב הלילה, 3 במקסימום): אחת שמחזירה לכל הזמנת mto עם מלאי את כל הנתונים לסימנים, ואחת שכותבת את ההצעות.
 * התור הוא SHIP_QUEUE_SQL (אותו תנאי של stockByOrder), פקעות מהמערכת הישנה בפנים. המלאי: מה שבתור פחות הניפוקים ועוד תיקוני מלאי; בפקע ישנה בלי jobOutputs
 * (qty + boxed_here), כך שהמספר מדויק לתור ולא לכמות שיוצרה בפועל. המסך מציג את הכמות מ־stockByOrder.
 * ההצעה הראשונה של המפעל, רק כשהיא נוצרה בכפתור "חשב הצעות" (manual), מסומנת batch='migration' (אישורה נרשם כ־migration, ובעלים יכול להחזיר את כולה). הריצה הלילית אף פעם לא.
 */
export async function suggestStockMode(sql: Sql, plantId: string, today: string, opts: { dryRun?: boolean; manual?: boolean } = {}): Promise<{ suggested: number; signs?: Record<string, number> }> {
  // תור הממתינות למשלוח הוא SHIP_QUEUE_SQL (stock.ts), אותו תנאי של stockByOrder ושל רשימת הממתינות; פקע מהישנה בפנים (ready ≈ qty + boxed_here, בלי jobOutputs)
  const rows = await sql.query<{
    id: string; qty_ordered: number; due_date: unknown; ready: number; taken: number; pallets: number; notes: number;
    has_program: boolean; prior: boolean; pending: boolean; dismissed_at: unknown; first_batch: boolean;
  }>(
    `with mine as (
       select o.id, o.customer, o.item_code, o.qty_ordered, o.due_date from orders o
       where o.plant_id = $1 and o.supply_mode = 'mto' and o.cancelled_at is null
     ), ready as (
       select w.order_id, sum(w.qty + w.boxed_here)::int as q,
              count(*) filter (where exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
                               and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled'))::int as pallets
       from work_orders w
       where w.plant_id = $1 and w.order_id in (select id from mine) and ${SHIP_QUEUE_SQL}
       group by w.order_id
     ), taken as (
       select order_id, sum(qty)::int as q from delivery_stock_moves where plant_id = $1 and order_id in (select id from mine) group by order_id
     ), fixes as (
       select order_id, sum(qty)::int as q from stock_fixes where plant_id = $1 and undone_at is null and order_id in (select id from mine) group by order_id
     ), notes as (
       select l.order_id, count(distinct d.id)::int as n from delivery_lines l join deliveries d on d.id = l.delivery_id
       where d.plant_id = $1 and d.status in ('issued', 'shipped') and l.order_id in (select id from mine) group by l.order_id
     ), prior as (
       select distinct customer, item_code from orders where plant_id = $1 and supply_mode = 'stock'
     ), sug as (
       select order_id, bool_or(status = 'pending') as pending, max(decided_at) filter (where status = 'dismissed') as dismissed_at
       from stock_mode_suggestions where plant_id = $1 group by order_id
     )
     select m.id, m.qty_ordered, m.due_date, coalesce(r.q, 0) + coalesce(f.q, 0) as ready, coalesce(t.q, 0) as taken, coalesce(r.pallets, 0) as pallets, coalesce(n.n, 0) as notes,
            exists (select 1 from stock_programs p where p.plant_id = $1 and p.active and p.customer = m.customer and p.item_code = m.item_code) as has_program,
            exists (select 1 from prior pr where pr.customer = m.customer and pr.item_code = m.item_code) as prior,
            coalesce(s.pending, false) as pending, s.dismissed_at,
            not exists (select 1 from stock_mode_suggestions x where x.plant_id = $1) as first_batch
     from mine m join ready r on r.order_id = m.id left join taken t on t.order_id = m.id left join fixes f on f.order_id = m.id
          left join notes n on n.order_id = m.id left join sug s on s.order_id = m.id
     where coalesce(r.q, 0) + coalesce(f.q, 0) - coalesce(t.q, 0) > 0`,
    [plantId],
  );
  const now = new Date(`${today}T12:00:00Z`);
  const found: { id: string; order_id: string; score: number; reasons: { code: SignCode }[]; batch: string }[] = [];
  for (const o of rows) {
    const available = Number(o.ready) - Number(o.taken);
    const due = ymdOf(o.due_date);
    const signs = suggestionSigns({
      issuedNotes: Number(o.notes),
      available,
      qtyOrdered: Number(o.qty_ordered),
      taken: Number(o.taken),
      daysPastDue: due ? Math.floor((now.getTime() - new Date(`${due}T12:00:00Z`).getTime()) / DAY) : null,
      openPallets: Number(o.pallets),
      palletQty: Number(o.pallets) ? Math.round(available / Number(o.pallets)) : 0,
      hasProgram: o.has_program,
      priorStock: o.prior,
    });
    if (!shouldSuggest(signs)) continue;
    if (o.pending || (o.dismissed_at !== null && dismissedRecently(o.dismissed_at as string, now))) continue;
    found.push({ id: crypto.randomUUID(), order_id: o.id, score: signs.length, reasons: signs.map((code) => ({ code })), batch: o.first_batch && opts.manual ? "migration" : "" });
  }
  if (!found.length) return { suggested: 0 };
  // ספירה בלבד (הרצת ניסיון על ענף Neon לפני הפריסה): לא כותבים כלום, מחזירים כמה הצעות ובאיזה סימנים
  if (opts.dryRun) {
    const signs: Record<string, number> = {};
    for (const f of found) for (const r of f.reasons) signs[r.code] = (signs[r.code] ?? 0) + 1;
    return { suggested: found.length, signs };
  }
  await sql`
    insert into stock_mode_suggestions (id, plant_id, order_id, score, reasons, batch)
    select x.id, ${plantId}, x.order_id, x.score, x.reasons, x.batch
    from jsonb_to_recordset(${JSON.stringify(found)}::jsonb) as x(id text, order_id text, score int, reasons jsonb, batch text)
    on conflict do nothing
  `;
  return { suggested: found.length };
}

const BOM = String.fromCharCode(0xfeff);
/** תא שמתחיל ב־= + - @ או בטאב / מעבר שורה עלול להיפתח כנוסחה באקסל: מקדימים גרש. תא עם פסיק, מרכאות או שורה חדשה בתוך מרכאות */
const csvCell = (v: string | number | null): string => {
  const raw = v === null ? "" : String(v);
  const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(s) || s !== raw ? `"${s.replace(/"/g, '""')}"` : s;
};

/** ייצוא לספירת מלאי מוגמר: לקוח, מק״ט, פקע, משטחים, מיקום, כמות, איש ה־IT לשעבר, מחיר, שווי, משיכה אחרונה. שורה לכל הזמנה. UTF-8 עם BOM לאקסל */
export function stockCsv(rows: StockRow[]): string {
  const head = ["customer", "item", "job", "pallets", "location", "qty", "age_days", "unit_price", "value", "last_pull", "surplus"];
  const lines = [head.join(",")];
  for (const r of rows) {
    const where = r.locations.map((l) => `${l.place || "—"} x${l.n}`).join("; ");
    r.orders.forEach((o, i) => {
      // מספר המשטחים והמקום פעם אחת לכל לקוח + מק״ט (בשורה הראשונה), לא בכל פקע: אחרת סיכום העמודה סופר פעמיים
      lines.push([r.customer, r.itemCode, o.jobNo, i === 0 ? r.pallets : null, i === 0 ? where : null, o.available, r.ageDays, r.unitPrice, r.unitPrice === null ? null : Math.round(o.available * r.unitPrice), r.lastPull, o.surplus > 0 ? String(o.surplus) : ""].map(csvCell).join(","));
    });
  }
  return `${BOM}${lines.join("\r\n")}\r\n`;
}
