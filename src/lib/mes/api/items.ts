/**
 * ניהול פריטים ומק״טים (בעלים 25.10.2026): רשימה עם חיפוש, כרטיס פריט עם היסטוריה, פריט חדש במק״ט רץ (GL-00001)
 * שלא יכול להתנגש, עריכה (המק״ט ננעל ברגע שנכנס להזמנה), ארכיון, וחשדות כפילות עם מיזוג שלא מוחק היסטוריה.
 * כללי המק״ט — rules/items.ts.
 *
 * לא עושה: לא משנה הזמנות קיימות (מיזוג מסמן את הפריט שבוטל כ"מוזג" ומפנה אליו; ההזמנות נשארות עם המק״ט שלהן).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { isItemStatus, itemCodeProblem, itemKey, itemNameProblem, descriptionKey, type ItemStatus } from "@/lib/mes/rules/items";
import { formatNumber, readFormat } from "@/lib/mes/rules/numbering-format";
import { MesError, num, obj, requireMember, requireRole, settle, str, type Member, type Result } from "./core";
import { agentScope } from "./scope";
import { hasRole } from "@/lib/mes/rules/roles";

const ITEM_ROLES = ["sales", "admin", "production", "prepress"] as const;

async function itemsMember(userId: string): Promise<Member> {
  const member = await requireMember(userId);
  requireRole(member, ...ITEM_ROLES);
  return member;
}

export type ItemRow = {
  id: string;
  code: string;
  description: string;
  customer: string;
  customerId: string;
  customerCode: string;
  barcode: string;
  dot: string;
  /** פרטים (LOT): טעם / גרסה / סניף — ממלא את "פרטים" בשורת ההזמנה */
  details: string;
  /** חומר עזר: לא נכנס לייצור, מחויב עם האספקה (בעלים 2.11) */
  aux: boolean;
  status: ItemStatus;
  lastOrder: string;
  orders: number;
};

export type ItemChange = { at: string; by: string; what: string };
export type ItemHistory = { kind: "quote" | "order"; ref: string; at: string; qty: number; code: string };
export type ItemCardView = ItemRow & {
  notes: string;
  origin: string;
  createdAt: string;
  /** המק״ט כבר בהזמנה — אי אפשר לשנות אותו */
  locked: boolean;
  mergedInto: string;
  /** מק״טים שמוזגו לתוכו */
  aliases: string[];
  history: ItemHistory[];
  changes: ItemChange[];
};

type RawRow = {
  id: string;
  item_code: string;
  description: string;
  customer_id: string | null;
  customer: string | null;
  customer_code: string;
  barcode: string;
  dot: string;
  details: string;
  aux: boolean;
  status: string;
  last_order: string | null;
  orders: number;
};

const toRow = (r: RawRow): ItemRow => ({
  aux: Boolean(r.aux),
  id: r.id,
  code: r.item_code,
  description: r.description,
  customer: r.customer ?? "",
  customerId: r.customer_id ?? "",
  customerCode: r.customer_code ?? "",
  barcode: r.barcode ?? "",
  dot: r.dot ?? "",
  details: r.details ?? "",
  status: isItemStatus(r.status) ? r.status : "active",
  lastOrder: r.last_order ?? "",
  orders: Number(r.orders) || 0,
});

const ROW_COLS = `i.id, i.item_code, i.description, i.customer_id, c.name as customer, i.customer_code, i.barcode, i.dot, i.details, i.aux, i.status,
  (select max(o.created_at)::text from orders o where o.plant_id = i.plant_id and o.item_code = i.item_code) as last_order,
  (select count(*)::int from orders o where o.plant_id = i.plant_id and o.item_code = i.item_code) as orders`;

/** מנהל מכירות בלבד: פריטים של הלקוחות שלו ופריטים בלי לקוח (תנאי SQL; הפרמטר — מזהה הסוכן) */
const MINE = (n: string) => `(${n} = '' or c.agent_user_id = ${n} or i.customer_id is null)`;

export const ITEMS_PAGE = 100;

/** הרשימה: חיפוש במק״ט (כולל בלי מקפים / רווחים), תיאור, לקוח, מק״ט לקוח, DOT וברקוד; סינון לפי מצב */
export const listItemsPage = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    // בלי סינון — הפעילים (פעיל + חדש מהצעה); "" במפורש — הכל
    const status = o.status === undefined ? "open" : str(o.status, 12);
    // customer — רק הפריטים של הלקוח (בהצעת מחיר: "פריט קיים של הלקוח")
    return { q: str(o.q, 80), status: isItemStatus(status) || status === "" || status === "open" ? status : "open", offset: Math.max(0, Math.floor(num(o.offset))), customer: str(o.customer, 120) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ rows: ItemRow[]; total: number }>> => {
    return settle(async () => {
      const member = await itemsMember(context.userId);
      const sql = await getSql();
      const like = `%${data.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
      const key = itemKey(data.q);
      const rows = await sql.query<RawRow & { total: number }>(
        `select ${ROW_COLS}, count(*) over () as total
         from items i left join customers c on c.id = i.customer_id
         where i.plant_id = $1
           and ($2 = '' or i.item_code ilike $3 or i.description ilike $3 or c.name ilike $3 or i.customer_code ilike $3 or i.dot ilike $3 or i.barcode ilike $3
                or ($4 <> '' and i.code_key like '%' || $4 || '%'))
           and ($5 = '' or ($5 = 'open' and i.status in ('active', 'prospect')) or i.status = $5)
           and ${MINE("$7")}
           and ($8 = '' or c.name = $8)
         order by i.updated_at desc, i.item_code
         limit ${ITEMS_PAGE} offset $6`,
        [member.plantId, data.q, like, key, data.status, data.offset, agentScope(member), data.customer],
      );
      return { rows: rows.map(toRow), total: Number(rows[0]?.total ?? 0) };
    });
  });

async function loadRow(sql: Sql, plantId: string, id: string): Promise<(RawRow & { notes: string; origin: string; created_at: string; merged_into: string | null }) | undefined> {
  return (
    await sql.query<RawRow & { notes: string; origin: string; created_at: string; merged_into: string | null }>(
      `select ${ROW_COLS}, i.notes, i.origin, i.created_at::text as created_at, i.merged_into
       from items i left join customers c on c.id = i.customer_id where i.plant_id = $1 and i.id = $2`,
      [plantId, id],
    )
  )[0];
}

/** כרטיס פריט: הפרטים, ההיסטוריה (הצעות והזמנות — גם של מק״טים שמוזגו אליו) ויומן השינויים */
export const getItemCard = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<ItemCardView>> => {
    return settle(async () => {
      const member = await itemsMember(context.userId);
      const sql = await getSql();
      const row = await loadRow(sql, member.plantId, id);
      if (!row) throw new MesError("הפריט לא נמצא");
      await assertItemScope(sql, member, row.customer_id);
      const aliases = (await sql<{ item_code: string }>`select item_code from items where plant_id = ${member.plantId} and merged_into = ${id} order by item_code`).map((a) => a.item_code);
      const codes = [row.item_code, ...aliases];
      const orders = await sql<{ order_code: string; at: string; qty: number; item_code: string }>`
        select order_code, created_at::text as at, qty_ordered as qty, item_code from orders
        where plant_id = ${member.plantId} and item_code = any(${codes}) order by created_at desc limit 50
      `;
      const quotes = await sql<{ quote_no: string; at: string; qty: number; item_code: string }>`
        select quote_no, created_at::text as at, 0 as qty, item_code from quotes
        where plant_id = ${member.plantId} and item_code = any(${codes}) order by created_at desc limit 50
      `;
      const changes = await sql<{ at: string; by_user: string; what: string }>`
        select at::text as at, by_user, what from item_changes where plant_id = ${member.plantId} and item_id = ${id} order by at desc limit 50
      `;
      const merged = row.merged_into ? (await sql<{ item_code: string }>`select item_code from items where id = ${row.merged_into} and plant_id = ${member.plantId}`)[0]?.item_code ?? "" : "";
      return {
        ...toRow(row),
        notes: row.notes ?? "",
        origin: row.origin ?? "",
        createdAt: row.created_at,
        locked: Number(row.orders) > 0,
        mergedInto: merged,
        aliases,
        history: [
          ...orders.map((o) => ({ kind: "order" as const, ref: o.order_code, at: o.at, qty: Number(o.qty) || 0, code: o.item_code })),
          ...quotes.map((q) => ({ kind: "quote" as const, ref: q.quote_no, at: q.at, qty: 0, code: q.item_code })),
        ].sort((a, b) => (a.at < b.at ? 1 : -1)),
        changes: changes.map((c) => ({ at: c.at, by: c.by_user, what: c.what })),
      };
    });
  });

async function assertItemScope(sql: Sql, member: Member, customerId: string | null) {
  const agent = agentScope(member);
  if (!agent || !customerId) return;
  const own = (await sql<{ n: number }>`select count(*)::int as n from customers where id = ${customerId} and plant_id = ${member.plantId} and agent_user_id = ${agent}`)[0];
  if (!Number(own?.n)) throw new MesError("הפריט שייך ללקוח של סוכן אחר");
}

/** פריט קיים עם אותו מפתח מק״ט (בלי הבדלי אותיות / רווחים / מקפים) */
async function sameCode(sql: Sql, plantId: string, code: string, exceptId = ""): Promise<{ id: string; item_code: string; status: string } | undefined> {
  return (await sql<{ id: string; item_code: string; status: string }>`
    select id, item_code, status from items where plant_id = ${plantId} and code_key = ${itemKey(code)} and id <> ${exceptId} limit 1
  `)[0];
}

/** הפריט עם המק״ט הזה במפעל (גם בכתיב אחר), או undefined — ייבוא ההתקנה מתאים לפיו כשמעדכנים */
export async function itemByCode(sql: Sql, plantId: string, code: string): Promise<(ItemRow & { notes: string }) | undefined> {
  const hit = await sameCode(sql, plantId, code);
  const row = hit ? await loadRow(sql, plantId, hit.id) : undefined;
  return row ? { ...toRow(row), notes: row.notes ?? "" } : undefined;
}

/** המק״ט הבא (GL-00001 כברירת מחדל, או הפורמט שהמפעל בחר במסך המספור): מהמונה של המפעל, מדלג על מספר שכבר קיים (גם בכתיב אחר) */
export async function nextItemCode(sql: Sql, plantId: string): Promise<string> {
  const year = new Date().getFullYear();
  await sql`insert into plant_counters (plant_id, next_order, next_job, order_year) values (${plantId}, 1, 1, ${year}) on conflict (plant_id) do nothing`;
  const fmt = readFormat((await sql<{ f: unknown }>`select number_formats -> 'item' as f from plant_counters where plant_id = ${plantId}`)[0]?.f, "item");
  const resets = fmt.reset && fmt.year !== "none";
  for (let tries = 0; tries < 1000; tries++) {
    // איפוס שנתי: המק״ט הראשון בשנה חדשה הוא 1. בלי איפוס (ברירת המחדל) — המונה רק עולה, כמו תמיד
    const n = Number(
      (
        await sql<{ n: number }>`
          update plant_counters
          set next_item = case when ${resets}::boolean and item_year < ${year} then 2 else next_item + 1 end,
              item_year = case when ${resets}::boolean then ${year} else item_year end
          where plant_id = ${plantId}
          returning next_item - 1 as n
        `
      )[0]?.n,
    );
    if (!n) throw new MesError("לא הצלחתי למספר את הפריט");
    const code = formatNumber(fmt, n, year);
    if (!(await sameCode(sql, plantId, code))) return code;
  }
  throw new MesError("לא נמצא מק״ט פנוי");
}

async function customerIdOf(sql: Sql, plantId: string, customerId: string, customer: string): Promise<string | null> {
  if (customerId) {
    const row = (await sql<{ id: string }>`select id from customers where plant_id = ${plantId} and id = ${customerId}`)[0];
    if (!row) throw new MesError("הלקוח לא נמצא");
    return row.id;
  }
  if (!customer.trim()) return null;
  const row = (await sql<{ id: string }>`select id from customers where plant_id = ${plantId} and name = ${customer.trim()}`)[0];
  if (!row) throw new MesError(`הלקוח ״${customer.trim()}״ לא קיים — פותחים אותו קודם בקליטת לקוח`);
  return row.id;
}

async function logChange(sql: Sql, plantId: string, itemId: string, by: string, what: string) {
  await sql`insert into item_changes (id, plant_id, item_id, by_user, what) values (${crypto.randomUUID()}, ${plantId}, ${itemId}, ${by}, ${what})`;
}

export type NewItem = {
  description: string;
  customerId?: string;
  customer?: string;
  customerCode?: string;
  barcode?: string;
  dot?: string;
  details?: string;
  notes?: string;
  /** חומר עזר: לא נכנס לייצור, מחויב עם האספקה. רק אדמיניסטרציה (createItem) */
  aux?: boolean;
  /** מק״ט שהוקלד ביד (מק״ט קיים מהלקוח / מהמערכת הישנה). ריק — GL-xxxxx */
  code?: string;
  status?: "active" | "prospect";
  origin?: "manual" | "quote" | "order";
};

/**
 * פריט חדש: מק״ט רץ (או שהוקלד — נבדק מול כל הכתיבים הקיימים). תיאור חובה. אותו לקוח עם אותו תיאור — נעצר
 * ("כבר קיים"), כדי שלא ייפתח אותו פריט פעמיים.
 */
export async function createItemCore(sql: Sql, member: Member, data: NewItem): Promise<ItemRow> {
  const description = data.description.trim();
  if (!description) throw new MesError("חסר תיאור לפריט");
  // שם הפריט בחשבשבת: עד 100 תווים (CTO 24.11, rules/hash-limits)
  const tooLong = itemNameProblem(description);
  if (tooLong) throw new MesError(tooLong);
  const customerId = await customerIdOf(sql, member.plantId, data.customerId ?? "", data.customer ?? "");
  let code = (data.code ?? "").trim();
  if (code) {
    const problem = itemCodeProblem(code);
    if (problem) throw new MesError(problem);
    const clash = await sameCode(sql, member.plantId, code);
    if (clash) throw new MesError(`המק״ט ${code} כבר קיים (${clash.item_code}) — אי אפשר לפתוח אותו שוב`);
  }
  if (customerId) {
    const twin = (await sql<{ item_code: string; description: string }>`
      select item_code, description from items where plant_id = ${member.plantId} and customer_id = ${customerId} and status <> 'merged'
    `).find((r) => descriptionKey(r.description) === descriptionKey(description));
    if (twin) throw new MesError(`ללקוח כבר יש פריט ״${twin.description}״ (${twin.item_code}) — בוחרים אותו, או משנים את התיאור`);
  }
  if (!code) code = await nextItemCode(sql, member.plantId);
  const id = crypto.randomUUID();
  await sql`
    insert into items (id, plant_id, customer_id, item_code, barcode, description, customer_code, dot, details, notes, status, origin, created_by, aux)
    values (${id}, ${member.plantId}, ${customerId}, ${code}, ${(data.barcode ?? "").trim()}, ${description}, ${(data.customerCode ?? "").trim()},
            ${(data.dot ?? "").trim()}, ${(data.details ?? "").trim()}, ${(data.notes ?? "").trim()}, ${data.status ?? "active"}, ${data.origin ?? "manual"}, ${member.userId}, ${Boolean(data.aux)})
  `;
  await logChange(sql, member.plantId, id, member.displayName || "", `נפתח ${code} · ${description}`);
  const row = await loadRow(sql, member.plantId, id);
  return toRow(row!);
}

function readNewItem(input: unknown): NewItem {
  const o = obj(input);
  return {
    description: str(o.description, 200),
    customerId: str(o.customerId, 80),
    customer: str(o.customer, 120),
    customerCode: str(o.customerCode, 60),
    barcode: str(o.barcode, 60),
    dot: str(o.dot, 40),
    details: str(o.details, 500),
    notes: str(o.notes, 500),
    aux: o.aux === true,
    code: str(o.code, 40),
    status: o.status === "prospect" ? "prospect" : "active",
    origin: o.origin === "quote" ? "quote" : o.origin === "order" ? "order" : "manual",
  };
}

/**
 * פריט לשורה בלי מק״ט (CTO 24.11.2026, תוכנית C: בחשבשבת אין שורה בלי מק״ט). הפריט של הלקוח באותו תיאור, אם יש — כדי לא לפתוח כפול;
 * אחרת פריט חדש GL-… מהתיאור, כמו "עבודה חדשה — מק״ט חדש". לקוח שעוד לא נקלט — הפריט נפתח בלי לקוח. הפיכת הצעה להזמנה (convertQuote)
 */
export async function itemForLine(sql: Sql, member: Member, data: { description: string; customer: string; customerCode?: string; dot?: string; origin: "quote" | "order" }): Promise<string> {
  const description = data.description.trim();
  const customer = (await sql<{ id: string }>`select id from customers where plant_id = ${member.plantId} and name = ${data.customer.trim()} limit 1`)[0];
  if (customer) {
    const twin = (await sql<{ item_code: string; description: string }>`
      select item_code, description from items
      where plant_id = ${member.plantId} and customer_id = ${customer.id} and status <> 'merged' and not aux
      order by created_at
    `).find((r) => descriptionKey(r.description) === descriptionKey(description));
    if (twin) return twin.item_code;
  }
  return (await createItemCore(sql, member, { description, customer: customer ? data.customer.trim() : "", customerCode: data.customerCode, dot: data.dot, origin: data.origin })).code;
}

export const createItem = createServerFn({ method: "POST" })
  .validator(readNewItem)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ItemRow>> => {
    return settle(async () => {
      const member = await itemsMember(context.userId);
      return withTransaction((sql) => createItemCore(sql, member, { ...data, aux: Boolean(data.aux) && hasRole(member, "admin") }));
    });
  });

/**
 * עריכה — כל מה שיש בפתיחת פריט (בעלים 1.11): תיאור, לקוח, מק״ט לקוח, ברקוד, DOT, פרטים (LOT), הערות; המק״ט עצמו — מוקלד
 * או מק״ט חדש אוטומטי (GL-…, autoCode) — רק כל עוד אין הזמנה עם המק״ט
 */
export async function updateItemCore(sql: Sql, member: Member, data: NewItem & { id: string; autoCode?: boolean }): Promise<ItemRow> {
  const cur = await loadRow(sql, member.plantId, data.id);
  if (!cur) throw new MesError("הפריט לא נמצא");
  await assertItemScope(sql, member, cur.customer_id);
  if (cur.status === "merged") throw new MesError("הפריט מוזג לפריט אחר — עורכים את הפריט שנשאר");
  const description = data.description.trim() || cur.description;
  // תיאור שהשתנה — עד 100 תווים (שם הפריט בחשבשבת). תיאור קיים ארוך יותר נשאר: לא בדיעבד (CTO 24.11)
  if (description !== cur.description) {
    const tooLong = itemNameProblem(description);
    if (tooLong) throw new MesError(tooLong);
  }
  const customerId = data.customerId || data.customer ? await customerIdOf(sql, member.plantId, data.customerId ?? "", data.customer ?? "") : cur.customer_id;
  if (data.autoCode && Number(cur.orders) > 0) throw new MesError(`המק״ט ${cur.item_code} כבר בהזמנה — הוא נעול. לפריט אחר פותחים פריט חדש`);
  const code = data.autoCode ? await nextItemCode(sql, member.plantId) : (data.code ?? "").trim() || cur.item_code;
  if (code !== cur.item_code && !data.autoCode) {
    if (Number(cur.orders) > 0) throw new MesError(`המק״ט ${cur.item_code} כבר בהזמנה — הוא נעול. לפריט אחר פותחים פריט חדש`);
    const problem = itemCodeProblem(code);
    if (problem) throw new MesError(problem);
    const clash = await sameCode(sql, member.plantId, code, cur.id);
    if (clash) throw new MesError(`המק״ט ${code} כבר קיים (${clash.item_code})`);
  }
  await sql`
    update items set item_code = ${code}, description = ${description}, customer_id = ${customerId}, customer_code = ${(data.customerCode ?? "").trim()},
           barcode = ${(data.barcode ?? "").trim()}, dot = ${(data.dot ?? "").trim()}, details = ${(data.details ?? "").trim()}, notes = ${(data.notes ?? "").trim()}, updated_at = now()
    where id = ${cur.id} and plant_id = ${member.plantId}
  `;
  const what = [
    code !== cur.item_code ? `מק״ט ${cur.item_code} → ${code}` : "",
    description !== cur.description ? `תיאור: ${cur.description || "—"} → ${description}` : "",
    (customerId ?? null) !== (cur.customer_id ?? null) ? "לקוח שונה" : "",
    (data.customerCode ?? "").trim() !== (cur.customer_code ?? "") ? `מק״ט לקוח: ${cur.customer_code || "—"} → ${(data.customerCode ?? "").trim() || "—"}` : "",
    (data.dot ?? "").trim() !== (cur.dot ?? "") ? `DOT: ${cur.dot || "—"} → ${(data.dot ?? "").trim() || "—"}` : "",
    (data.details ?? "").trim() !== (cur.details ?? "") ? `פרטים: ${cur.details || "—"} → ${(data.details ?? "").trim() || "—"}` : "",
  ].filter(Boolean);
  if (what.length) await logChange(sql, member.plantId, cur.id, member.displayName || "", what.join(" · "));
  return toRow((await loadRow(sql, member.plantId, cur.id))!);
}

export const updateItem = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80), autoCode: obj(input).autoCode === true, ...readNewItem(input) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ItemRow>> => {
    return settle(async () => {
      const member = await itemsMember(context.userId);
      return withTransaction((sql) => updateItemCore(sql, member, data));
    });
  });

/** ארכיון / חזרה לפעילים. פריט לא נמחק */
export const setItemStatus = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), status: o.status === "archived" ? ("archived" as const) : ("active" as const) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await itemsMember(context.userId);
      const sql = await getSql();
      const cur = await loadRow(sql, member.plantId, data.id);
      if (!cur) throw new MesError("הפריט לא נמצא");
      await assertItemScope(sql, member, cur.customer_id);
      if (cur.status === "merged") throw new MesError("הפריט מוזג לפריט אחר");
      await sql`update items set status = ${data.status}, updated_at = now() where id = ${cur.id} and plant_id = ${member.plantId}`;
      await logChange(sql, member.plantId, cur.id, member.displayName || "", data.status === "archived" ? "הועבר לארכיון" : "חזר לפעילים");
      return true;
    });
  });

export type DuplicateGroup = { reason: "code" | "description"; label: string; items: ItemRow[] };

/** חשדות כפילות: אותו מק״ט בכתיב אחר (PAC16002-D2 / pac16002-d2), ואותו תיאור אצל אותו לקוח */
export const itemDuplicates = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<DuplicateGroup[]>> => {
    return settle(async () => {
      const member = await itemsMember(context.userId);
      const sql = await getSql();
      const rows = await sql.query<RawRow & { code_key: string }>(
        `select ${ROW_COLS}, i.code_key from items i left join customers c on c.id = i.customer_id
         where i.plant_id = $1 and i.status <> 'merged' and ${MINE("$2")}
           and (i.code_key in (select code_key from items where plant_id = $1 and status <> 'merged' and code_key <> '' group by code_key having count(*) > 1)
                or i.customer_id in (select customer_id from items where plant_id = $1 and status <> 'merged' and customer_id is not null group by customer_id having count(*) > 1))
         order by i.item_code limit 2000`,
        [member.plantId, agentScope(member)],
      );
      const groups: DuplicateGroup[] = [];
      const byKey = new Map<string, RawRow[]>();
      for (const r of rows) if (r.code_key) byKey.set(r.code_key, [...(byKey.get(r.code_key) ?? []), r]);
      for (const list of byKey.values()) if (list.length > 1) groups.push({ reason: "code", label: `אותו מק״ט בכתיב אחר: ${list.map((r) => r.item_code).join(" / ")}`, items: list.map(toRow) });
      const byDesc = new Map<string, RawRow[]>();
      for (const r of rows) {
        if (!r.customer_id || !descriptionKey(r.description)) continue;
        const k = `${r.customer_id}|${descriptionKey(r.description)}`;
        byDesc.set(k, [...(byDesc.get(k) ?? []), r]);
      }
      for (const list of byDesc.values()) {
        if (list.length < 2) continue;
        if (groups.some((g) => g.reason === "code" && list.every((r) => g.items.some((i) => i.id === r.id)))) continue;
        groups.push({ reason: "description", label: `״${list[0]!.description}״ אצל ${list[0]!.customer} — ${list.map((r) => r.item_code).join(", ")}`, items: list.map(toRow) });
      }
      return groups.slice(0, 200);
    });
  });

/**
 * מיזוג: הפריט שנשאר מקבל את מה שחסר לו (לקוח, מק״ט לקוח, ברקוד, DOT); הפריטים האחרים מסומנים "מוזג" ומפנים אליו.
 * הזמנות והצעות לא משתנות — ההיסטוריה של שני המק״טים מוצגת בכרטיס של הפריט שנשאר.
 */
export const mergeItems = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const drop = Array.isArray(o.dropIds) ? o.dropIds.slice(0, 20).map((v) => str(v, 80)).filter(Boolean) : [];
    return { keepId: str(o.keepId, 80), dropIds: [...new Set(drop)] };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ItemRow>> => {
    return settle(async () => {
      const member = await itemsMember(context.userId);
      if (!data.dropIds.length || data.dropIds.includes(data.keepId)) throw new MesError("בוחרים פריט שנשאר ולפחות פריט אחד למיזוג");
      return withTransaction(async (sql) => {
        const keep = await loadRow(sql, member.plantId, data.keepId);
        if (!keep || keep.status === "merged") throw new MesError("הפריט שנשאר לא נמצא");
        await assertItemScope(sql, member, keep.customer_id);
        const fill = { customer_id: keep.customer_id, customer_code: keep.customer_code, barcode: keep.barcode, dot: keep.dot };
        const codes: string[] = [];
        for (const id of data.dropIds) {
          const drop = await loadRow(sql, member.plantId, id);
          if (!drop || drop.status === "merged") throw new MesError("אחד הפריטים כבר לא קיים או מוזג");
          await assertItemScope(sql, member, drop.customer_id);
          if (Boolean(keep.aux) !== Boolean(drop.aux)) throw new MesError(`רק אחד מ־${keep.item_code} ו־${drop.item_code} מסומן חומר עזר. קודם מיישרים את הסימון`);
          if (keep.customer_id && drop.customer_id && keep.customer_id !== drop.customer_id) throw new MesError(`${drop.item_code} שייך ללקוח אחר — לא ממזגים פריטים של לקוחות שונים`);
          fill.customer_id ??= drop.customer_id;
          fill.customer_code ||= drop.customer_code;
          fill.barcode ||= drop.barcode;
          fill.dot ||= drop.dot;
          await sql`update items set status = 'merged', merged_into = ${keep.id}, updated_at = now() where id = ${drop.id} and plant_id = ${member.plantId}`;
          await logChange(sql, member.plantId, drop.id, member.displayName || "", `מוזג לתוך ${keep.item_code}`);
          codes.push(drop.item_code);
        }
        await sql`
          update items set customer_id = ${fill.customer_id}, customer_code = ${fill.customer_code}, barcode = ${fill.barcode}, dot = ${fill.dot}, updated_at = now()
          where id = ${keep.id} and plant_id = ${member.plantId}
        `;
        await logChange(sql, member.plantId, keep.id, member.displayName || "", `מוזגו לתוכו: ${codes.join(", ")}`);
        return toRow((await loadRow(sql, member.plantId, keep.id))!);
      });
    });
  });
