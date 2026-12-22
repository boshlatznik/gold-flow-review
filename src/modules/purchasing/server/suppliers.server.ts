/**
 * PURCHASING-V2 (הבעלים 1.12.2026, docs/specs/purchasing-v2.md §5.2–5.3): הספקים והפריטים שלהם, ופריט / ספק חדש במקום.
 *
 * • הרשימה: הספקים שיש איתם הזמנות (הקריאה האחרונה מחשבשבת + ההזמנות שלנו) ועוד כרטיסים חדשים. ביצועים מהנתונים שכבר יש
 *   (rules/supplier-kpi.ts). מחיר ושווי — רק לבעלים ולאדמיניסטרציה.
 * • הפריטים של ספק (purchase_supplier_items): ממולאים מהקריאה (מחיר / תאריך / הזמנה אחרונה, source hash) ומכל הזמנה שאושרה; מה שאדם קבע
 *   (מק״ט אצל הספק, אריזה, מינימום, זמן אספקה, מועדף) לא נדרס לעולם.
 * • פריט חדש: מק״ט זמני NEW-0001 עד שהמשרד פותח אותו בחשבשבת; ספק חדש: כרטיס בלי מפתח. אפשר טיוטה, אישור — רק עם מפתחות אמיתיים
 *   (rules/order.ts checkOrder). החיבור: אדם מקליד את המפתח, או מאשר הצעה מהקריאה (אותו שם / ח.פ.). שום דבר לא נכתב לחשבשבת.
 */
import type { Sql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import { MesError } from "@/lib/mes/api/core";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import type { PurchaseLine } from "@/modules/purchasing/rules/status";
import { isTempKey, tempKey } from "@/modules/purchasing/rules/board";
import { leadDays, onTime, priceChange, promised, qtyAccuracy, type KpiLine } from "@/modules/purchasing/rules/supplier-kpi";

const norm = (s: string) => s.replace(/[״"'׳]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
const numOrNull = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const CARD = "card:";
/** מפתח הספק בטבלת הפריטים: מפתח חשבשבת, או card:<id> לספק חדש */
export const supplierRef = (key: string, cardId?: string) => (key ? key : `${CARD}${cardId ?? ""}`);

async function snapshotLines(sql: Sql, plantId: string): Promise<PurchaseLine[]> {
  const row = (await sql<{ lines: PurchaseLine[] | string }>`select lines from purchase_snapshot where plant_id = ${plantId}`)[0];
  if (!row) return [];
  return typeof row.lines === "string" ? (JSON.parse(row.lines) as PurchaseLine[]) : row.lines;
}

/** הקריאה מחשבשבת → הפריטים של כל ספק: שם, מחיר, תאריך והזמנה אחרונה. רק אלה, ורק כשהשורה חדשה יותר */
export async function seedSupplierItems(sql: Sql, plantId: string, lines?: PurchaseLine[]): Promise<number> {
  const all = lines ?? (await snapshotLines(sql, plantId));
  const last = new Map<string, PurchaseLine>();
  for (const l of all) {
    if (!l.accountKey || !l.itemKey) continue;
    const k = `${l.accountKey.toUpperCase()}|${l.itemKey.toUpperCase()}`;
    const p = last.get(k);
    if (!p || (l.date ?? "") > (p.date ?? "") || ((l.date ?? "") === (p.date ?? "") && l.number > p.number)) last.set(k, l);
  }
  let n = 0;
  for (const l of last.values()) {
    await sql`
      insert into purchase_supplier_items (plant_id, supplier_key, item_key, supplier_name, item_name, last_price, last_currency, last_date, last_number, source)
      values (${plantId}, ${l.accountKey}, ${l.itemKey}, ${l.accountName}, ${l.itemName}, ${l.price || null}, ${l.currency || ""}, ${l.date}::date, ${l.number || null}, 'hash')
      on conflict (plant_id, supplier_key, item_key) do update set
        supplier_name = case when excluded.supplier_name <> '' then excluded.supplier_name else purchase_supplier_items.supplier_name end,
        item_name = case when purchase_supplier_items.item_name = '' then excluded.item_name else purchase_supplier_items.item_name end,
        last_price = excluded.last_price, last_currency = excluded.last_currency, last_date = excluded.last_date, last_number = excluded.last_number, updated_at = now()
      where purchase_supplier_items.last_date is null or excluded.last_date >= purchase_supplier_items.last_date
    `;
    n++;
  }
  return n;
}

/** הזמנה שאושרה מעדכנת את המחיר האחרון של כל פריט אצל הספק */
export async function learnFromApproved(sql: Sql, plantId: string, orderId: string): Promise<void> {
  const rows = await sql<{ supplier_key: string; supplier_name: string; item_key: string; item_name: string; price: string; currency: string; number: string | null; doc_date: string | null }>`
    select o.supplier_key, o.supplier_name, l.item_key, l.item_name, l.price, l.currency, o.number, o.doc_date::text as doc_date
    from purchase_lines l join purchase_orders o on o.id = l.order_id where o.id = ${orderId} and o.plant_id = ${plantId} and o.status = 'approved'
  `;
  for (const r of rows) {
    if (!r.supplier_key || !r.item_key || isTempKey(r.item_key) || !(Number(r.price) > 0)) continue;
    await sql`
      insert into purchase_supplier_items (plant_id, supplier_key, item_key, supplier_name, item_name, last_price, last_currency, last_date, last_number, source)
      values (${plantId}, ${r.supplier_key}, ${r.item_key}, ${r.supplier_name}, ${r.item_name}, ${Number(r.price)}, ${r.currency}, ${r.doc_date}::date, ${numOrNull(r.number)}, 'hash')
      on conflict (plant_id, supplier_key, item_key) do update set last_price = excluded.last_price, last_currency = excluded.last_currency,
        last_date = excluded.last_date, last_number = excluded.last_number, updated_at = now()
    `;
  }
}

// ───────────── פריט חדש / ספק חדש ─────────────

async function nextTemp(sql: Sql, plantId: string, kind: string): Promise<number> {
  const r = (await sql<{ last: number }>`
    insert into purchase_temp_counters (plant_id, kind, last) values (${plantId}, ${kind}, 1)
    on conflict (plant_id, kind) do update set last = purchase_temp_counters.last + 1 returning last
  `)[0]!;
  return Number(r.last);
}

export type ItemInput = {
  name: string;
  unit: string;
  family: string;
  packQty: number | null;
  minQty: number | null;
  reorderPoint: number | null;
  materialKey: string;
  /** מק״ט קיים בחשבשבת; ריק = מק״ט זמני */
  itemKey: string;
  suppliers: { supplierKey: string; cardId?: string; supplierCode: string; price: number | null; leadDays: number | null; preferred: boolean }[];
};

const FAMILIES = ["paper", "board", "ink", "glue", "film", "carton", "pallet", "plate", "foil", "other"];

/** פריטים דומים (אותן מילים / מספרים) — כדי לא לפתוח פעמיים את אותו פריט */
export async function similarItems(sql: Sql, plantId: string, name: string): Promise<{ itemKey: string; name: string }[]> {
  const words = norm(name).split(/[\s×x*/]+/).filter((w) => w.length > 1);
  if (!words.length) return [];
  const rows = await sql<{ item_key: string; name: string }>`
    select m.item_key, m.item_name as name from material_items m where m.plant_id = ${plantId}
    union select p.item_key, p.name from purchase_items p where p.plant_id = ${plantId}
  `;
  const scored = rows
    .map((r) => {
      const w = new Set(norm(r.name).split(/[\s×x*/]+/));
      const hit = words.filter((x) => w.has(x)).length;
      return { itemKey: r.item_key, name: r.name, score: hit / words.length };
    })
    .filter((r) => r.score >= 0.5)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, 5).map(({ itemKey, name }) => ({ itemKey, name }));
}

export async function createItem(sql: Sql, member: Member, input: ItemInput): Promise<{ itemKey: string; temp: boolean }> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 100) throw new MesError("שם הפריט — 2 עד 100 תווים");
  if (!FAMILIES.includes(input.family)) throw new MesError("משפחת פריט לא מוכרת");
  let itemKey = input.itemKey.trim();
  if (itemKey && (itemKey.length > 20 || isTempKey(itemKey))) throw new MesError("מק״ט לא תקין");
  const temp = !itemKey;
  if (temp) itemKey = tempKey(await nextTemp(sql, member.plantId, "item"));
  const exists = (await sql<{ item_key: string }>`select item_key from purchase_items where plant_id = ${member.plantId} and upper(item_key) = upper(${itemKey})`)[0];
  if (exists) throw new MesError(`לפריט ${itemKey} כבר יש כרטיס`);
  for (const v of [input.packQty, input.minQty, input.reorderPoint]) if (v !== null && !(v > 0 && v <= 999_999)) throw new MesError("כמות לא תקינה");
  await sql`
    insert into purchase_items (plant_id, item_key, name, family, unit, pack_qty, min_qty, reorder_point, material_key, temp, created_by_name)
    values (${member.plantId}, ${itemKey}, ${name}, ${input.family}, ${input.unit.trim().slice(0, 20)}, ${input.packQty}, ${input.minQty}, ${input.reorderPoint},
      ${input.materialKey.trim()}, ${temp}, ${member.displayName})
  `;
  for (const s of input.suppliers.slice(0, 10)) await saveSupplierItem(sql, member, { ...s, itemKey, itemName: name, unit: input.unit, packQty: input.packQty, minQty: input.minQty });
  return { itemKey, temp };
}

export type SupplierInput = { name: string; supplierKey: string; taxId: string; phone: string; contact: string; email: string; sendPref: "mail" | "phone" | "whatsapp"; leadDays: number | null };

export async function createSupplier(sql: Sql, member: Member, input: SupplierInput): Promise<{ id: string; supplierKey: string }> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80) throw new MesError("שם הספק — 2 עד 80 תווים");
  const key = input.supplierKey.trim();
  if (key.length > 15) throw new MesError("מפתח הספק ארוך מ־15 תווים");
  const taxId = input.taxId.replace(/\D/g, "");
  if (taxId && taxId.length !== 9) throw new MesError("ח.פ. — 9 ספרות");
  if (!["mail", "phone", "whatsapp"].includes(input.sendPref)) throw new MesError("איך שולחים — מייל / טלפון / וואטסאפ");
  const dup = (await sql<{ id: string; name: string }>`
    select id, name from purchase_supplier_cards where plant_id = ${member.plantId}
      and ((${key} <> '' and upper(supplier_key) = upper(${key})) or (${taxId} <> '' and tax_id = ${taxId}) or lower(name) = lower(${name}))
    limit 1
  `)[0];
  if (dup) throw new MesError(`כבר יש כרטיס לספק הזה (${dup.name})`);
  const id = crypto.randomUUID();
  await sql`
    insert into purchase_supplier_cards (id, plant_id, supplier_key, name, tax_id, phone, contact, send_pref, lead_days, created_by, created_by_name, hash_linked_at)
    values (${id}, ${member.plantId}, ${key}, ${name}, ${taxId}, ${input.phone.trim().slice(0, 30)}, ${input.contact.trim().slice(0, 80)}, ${input.sendPref}, ${input.leadDays},
      ${member.userId}, ${member.displayName}, ${key ? new Date().toISOString() : null}::timestamptz)
  `;
  const emails = input.email.trim();
  if (key && emails) {
    await sql`
      insert into purchase_suppliers (plant_id, supplier_key, emails) values (${member.plantId}, ${key}, ${emails})
      on conflict (plant_id, supplier_key) do update set emails = excluded.emails, updated_at = now()
    `;
  }
  return { id, supplierKey: key };
}

/** השדות של אדם בפריט אצל ספק. מועדף אחד לפריט */
export async function saveSupplierItem(
  sql: Sql,
  member: Member,
  s: { supplierKey: string; cardId?: string; itemKey: string; itemName?: string; supplierCode: string; unit?: string; packQty?: number | null; minQty?: number | null; price?: number | null; leadDays: number | null; preferred: boolean; active?: boolean },
): Promise<void> {
  const ref = supplierRef(s.supplierKey.trim(), s.cardId);
  if (ref === CARD) throw new MesError("חסר ספק");
  const itemKey = s.itemKey.trim();
  if (!itemKey || itemKey.length > 20) throw new MesError("מק״ט לא תקין");
  if (s.leadDays !== null && !(Number.isInteger(s.leadDays) && s.leadDays >= 0 && s.leadDays <= 365)) throw new MesError("זמן אספקה — ימים, 0 עד 365");
  if (s.price !== undefined && s.price !== null && !(s.price >= 0 && s.price <= 999_999)) throw new MesError("מחיר לא תקין");
  let name = "";
  if (ref.startsWith(CARD)) name = (await sql<{ name: string }>`select name from purchase_supplier_cards where id = ${ref.slice(CARD.length)} and plant_id = ${member.plantId}`)[0]?.name ?? "";
  else name = (await sql<{ name: string }>`select name from purchase_supplier_cards where plant_id = ${member.plantId} and upper(supplier_key) = upper(${ref})`)[0]?.name ?? "";
  if (s.preferred) await sql`update purchase_supplier_items set preferred = false, updated_at = now() where plant_id = ${member.plantId} and item_key = ${itemKey} and supplier_key <> ${ref} and preferred`;
  await sql`
    insert into purchase_supplier_items (plant_id, supplier_key, item_key, supplier_name, item_name, supplier_code, unit, pack_qty, min_qty, lead_days, preferred, active, last_price, last_currency, source)
    values (${member.plantId}, ${ref}, ${itemKey}, ${name}, ${s.itemName ?? ""}, ${s.supplierCode.trim().slice(0, 40)}, ${s.unit ?? ""}, ${s.packQty ?? null}, ${s.minQty ?? null}, ${s.leadDays},
      ${s.preferred}, ${s.active ?? true}, ${s.price ?? null}, ${s.price ? 'ש"ח' : ""}, 'manual')
    on conflict (plant_id, supplier_key, item_key) do update set supplier_code = excluded.supplier_code,
      pack_qty = coalesce(excluded.pack_qty, purchase_supplier_items.pack_qty), min_qty = coalesce(excluded.min_qty, purchase_supplier_items.min_qty),
      lead_days = excluded.lead_days, preferred = excluded.preferred, active = excluded.active,
      last_price = coalesce(excluded.last_price, purchase_supplier_items.last_price),
      last_currency = case when excluded.last_price is not null then excluded.last_currency else purchase_supplier_items.last_currency end,
      supplier_name = case when excluded.supplier_name <> '' then excluded.supplier_name else purchase_supplier_items.supplier_name end,
      item_name = case when excluded.item_name <> '' then excluded.item_name else purchase_supplier_items.item_name end,
      updated_at = now()
  `;
}

/** מק״ט זמני → המק״ט האמיתי מחשבשבת: בכרטיס, בשורות של טיוטות, בדרישות ובפריטים של הספקים */
export async function linkItemKey(sql: Sql, member: Member, temp: string, real: string): Promise<void> {
  const from = temp.trim();
  const to = real.trim();
  if (!isTempKey(from)) throw new MesError("זה לא מק״ט זמני");
  if (!to || to.length > 20 || isTempKey(to)) throw new MesError("המק״ט מחשבשבת לא תקין");
  const row = (await sql<{ item_key: string }>`select item_key from purchase_items where plant_id = ${member.plantId} and item_key = ${from} and temp`)[0];
  if (!row) throw new MesError("הפריט הזמני לא נמצא");
  if ((await sql<{ k: string }>`select item_key as k from purchase_items where plant_id = ${member.plantId} and upper(item_key) = upper(${to})`)[0]) throw new MesError(`לפריט ${to} כבר יש כרטיס`);
  await sql`update purchase_items set item_key = ${to}, temp = false, linked_from = ${from}, hash_linked_at = now(), updated_at = now() where plant_id = ${member.plantId} and item_key = ${from}`;
  await sql`
    update purchase_lines l set item_key = ${to} from purchase_orders o
    where o.id = l.order_id and l.plant_id = ${member.plantId} and o.status = 'draft' and l.item_key = ${from}
  `;
  await sql`update purchase_requisitions set item_key = ${to}, updated_at = now() where plant_id = ${member.plantId} and item_key = ${from}`;
  await sql`update purchase_supplier_items set item_key = ${to}, updated_at = now() where plant_id = ${member.plantId} and item_key = ${from}`;
}

/** ספק חדש → המפתח שלו בחשבשבת: בכרטיס, בטיוטות שלו (בלי מפתח, באותו שם), ובפריטים שלו */
export async function linkSupplierKey(sql: Sql, member: Member, cardId: string, real: string): Promise<void> {
  const key = real.trim();
  if (!key || key.length > 15) throw new MesError("מפתח הספק לא תקין");
  const card = (await sql<{ id: string; name: string; supplier_key: string }>`select id, name, supplier_key from purchase_supplier_cards where id = ${cardId} and plant_id = ${member.plantId}`)[0];
  if (!card) throw new MesError("הכרטיס לא נמצא");
  if (card.supplier_key) throw new MesError("לספק הזה כבר יש מפתח");
  if ((await sql<{ id: string }>`select id from purchase_supplier_cards where plant_id = ${member.plantId} and upper(supplier_key) = upper(${key})`)[0]) throw new MesError(`למפתח ${key} כבר יש כרטיס`);
  await sql`update purchase_supplier_cards set supplier_key = ${key}, hash_linked_at = now(), updated_at = now() where id = ${cardId} and plant_id = ${member.plantId}`;
  await sql`update purchase_orders set supplier_key = ${key}, updated_at = now() where plant_id = ${member.plantId} and status = 'draft' and supplier_key = '' and lower(supplier_name) = lower(${card.name})`;
  await sql`update purchase_requisitions set supplier_key = ${key}, updated_at = now() where plant_id = ${member.plantId} and supplier_key = '' and lower(supplier_name) = lower(${card.name})`;
  await sql`update purchase_supplier_items set supplier_key = ${key}, supplier_name = ${card.name}, updated_at = now() where plant_id = ${member.plantId} and supplier_key = ${CARD + cardId}`;
}

export type LinkSuggestion = { kind: "item" | "supplier"; temp: string; cardId?: string; name: string; real: string; realName: string };

/** כרטיסים זמניים שהקריאה מחשבשבת כבר מכירה: אותו שם בדיוק (פריט), אותו שם (ספק). אדם מאשר */
export async function linkSuggestions(sql: Sql, plantId: string): Promise<LinkSuggestion[]> {
  const out: LinkSuggestion[] = [];
  const items = await sql<{ item_key: string; name: string }>`select item_key, name from purchase_items where plant_id = ${plantId} and temp`;
  if (items.length) {
    const known = await sql<{ item_key: string; item_name: string }>`select item_key, item_name from material_items where plant_id = ${plantId}`;
    for (const t of items) {
      const hit = known.find((k) => norm(k.item_name) === norm(t.name));
      if (hit) out.push({ kind: "item", temp: t.item_key, name: t.name, real: hit.item_key, realName: hit.item_name });
    }
  }
  const cards = await sql<{ id: string; name: string }>`select id, name from purchase_supplier_cards where plant_id = ${plantId} and supplier_key = ''`;
  if (cards.length) {
    const lines = await snapshotLines(sql, plantId);
    for (const c of cards) {
      const hit = lines.find((l) => l.accountKey && norm(l.accountName) === norm(c.name));
      if (hit) out.push({ kind: "supplier", temp: "", cardId: c.id, name: c.name, real: hit.accountKey, realName: hit.accountName });
    }
  }
  return out;
}

// ───────────── הרשימה והכרטיס ─────────────

type OurPo = { number: string | null; supplier_key: string; supplier_name: string; supplier_date: string | null; status: string; created_at: string };

async function ourPos(sql: Sql, plantId: string): Promise<OurPo[]> {
  return sql<OurPo>`
    select number::text as number, supplier_key, supplier_name, supplier_date::text as supplier_date, status, created_at::text as created_at
    from purchase_orders where plant_id = ${plantId} and status <> 'cancelled' and created_at > now() - interval '400 days'
  `;
}

function kpiLines(lines: PurchaseLine[], confirmed: Map<string, string>): KpiLine[] {
  return lines.map((l) => ({
    itemKey: l.itemKey,
    date: l.date,
    due: l.due,
    confirmed: confirmed.get(String(l.number)) ?? null,
    receivedAt: l.receivedAt,
    qty: l.qty,
    open: l.open,
    received: l.received,
    price: l.price,
  }));
}

const addDays = addDaysYmd;

export type SupplierRow = {
  key: string;
  cardId: string | null;
  name: string;
  fresh: boolean;
  families: string[];
  items: number;
  openLines: number;
  openPos: number;
  openValue: number | null;
  dueWeek: number;
  late: number;
  onTimePct: number | null;
  leadDays: number | null;
  lastOrder: string | null;
  mail: boolean;
};

export async function listSuppliers(sql: Sql, plantId: string, prices: boolean): Promise<SupplierRow[]> {
  const today = israelYmd();
  const [lines, pos, cards, items, settings] = await Promise.all([
    snapshotLines(sql, plantId),
    ourPos(sql, plantId),
    sql<{ id: string; supplier_key: string; name: string; lead_days: number | null }>`select id, supplier_key, name, lead_days from purchase_supplier_cards where plant_id = ${plantId}`,
    sql<{ supplier_key: string; n: number; families: string[] | string | null }>`
      select si.supplier_key, count(*)::int as n, array_remove(array_agg(distinct pi.family), null) as families
      from purchase_supplier_items si left join purchase_items pi on pi.plant_id = si.plant_id and pi.item_key = si.item_key
      where si.plant_id = ${plantId} and si.active group by si.supplier_key
    `,
    sql<{ mail_suppliers: string[] | string | null }>`select mail_suppliers from purchase_settings where plant_id = ${plantId}`,
  ]);
  const mailKeys = new Set(
    (Array.isArray(settings[0]?.mail_suppliers) ? settings[0]!.mail_suppliers : String(settings[0]?.mail_suppliers ?? "").replace(/^\{|\}$/g, "").split(",")).filter(Boolean).map((k) => String(k).toUpperCase()),
  );
  const confirmed = new Map(pos.filter((p) => p.number && p.supplier_date).map((p) => [p.number!, p.supplier_date!]));
  const by = new Map<string, { name: string; lines: PurchaseLine[] }>();
  for (const l of lines) {
    if (!l.accountKey) continue;
    const k = l.accountKey.toUpperCase();
    const e = by.get(k) ?? { name: l.accountName, lines: [] };
    e.lines.push(l);
    by.set(k, e);
  }
  for (const p of pos) if (p.supplier_key && !by.has(p.supplier_key.toUpperCase())) by.set(p.supplier_key.toUpperCase(), { name: p.supplier_name, lines: [] });
  for (const c of cards) if (c.supplier_key && !by.has(c.supplier_key.toUpperCase())) by.set(c.supplier_key.toUpperCase(), { name: c.name, lines: [] });
  const itemsOf = (ref: string) => items.find((i) => i.supplier_key.toUpperCase() === ref.toUpperCase());
  const fams = (v: string[] | string | null | undefined) => (Array.isArray(v) ? v : String(v ?? "").replace(/^\{|\}$/g, "").split(",")).filter(Boolean);
  const since90 = addDays(today, -90);
  const week = addDays(today, 7);
  const out: SupplierRow[] = [];
  for (const [k, e] of by) {
    const card = cards.find((c) => c.supplier_key.toUpperCase() === k);
    const key = card?.supplier_key || e.lines[0]?.accountKey || pos.find((p) => p.supplier_key.toUpperCase() === k)?.supplier_key || k;
    const kl = kpiLines(e.lines, confirmed);
    const open = e.lines.filter((l) => l.open > 0 && !l.docClosed);
    const recent = kl.filter((l) => (promised(l) ?? "") >= since90);
    const it = itemsOf(key);
    out.push({
      key,
      cardId: card?.id ?? null,
      name: card?.name || e.name || key,
      fresh: false,
      families: fams(it?.families),
      items: it?.n ?? new Set(e.lines.map((l) => l.itemKey)).size,
      openLines: open.length,
      openPos: new Set(open.map((l) => l.number)).size,
      openValue: prices ? Math.round(open.reduce((s, l) => s + l.open * (l.price || 0), 0)) : null,
      dueWeek: open.filter((l) => {
        const p = promised({ due: l.due, confirmed: confirmed.get(String(l.number)) });
        return p && p >= today && p <= week;
      }).length,
      late: onTime(kl.filter((l) => l.open > 0), today).late,
      onTimePct: onTime(recent, today).pct,
      leadDays: leadDays(kl) ?? card?.lead_days ?? null,
      lastOrder: e.lines.map((l) => l.date ?? "").sort().pop() || pos.filter((p) => p.supplier_key.toUpperCase() === k).map((p) => p.created_at.slice(0, 10)).sort().pop() || null,
      mail: mailKeys.has(k),
    });
  }
  for (const c of cards.filter((x) => !x.supplier_key)) {
    const it = itemsOf(CARD + c.id);
    out.push({ key: "", cardId: c.id, name: c.name, fresh: true, families: fams(it?.families), items: it?.n ?? 0, openLines: 0, openPos: 0, openValue: prices ? 0 : null, dueWeek: 0, late: 0, onTimePct: null, leadDays: c.lead_days, lastOrder: null, mail: false });
  }
  return out.sort((a, b) => b.openLines - a.openLines || a.name.localeCompare(b.name, "he"));
}

export type SupplierItemView = {
  itemKey: string;
  name: string;
  supplierCode: string;
  unit: string;
  packQty: number | null;
  minQty: number | null;
  leadDays: number | null;
  preferred: boolean;
  lastPrice: number | null;
  lastCurrency: string;
  lastDate: string | null;
  lastNumber: number | null;
  /** המחירים ב־6 החודשים האחרונים, מהישן לחדש */
  prices: number[];
  open: number;
  temp: boolean;
};

export type SupplierCard = {
  key: string;
  cardId: string | null;
  name: string;
  taxId: string;
  phone: string;
  contact: string;
  emails: string;
  sendPref: string;
  mail: boolean;
  fresh: boolean;
  kpi: { onTimePct: number | null; onTime: number; total: number; leadDays: number | null; setLeadDays: number | null; openValue: number | null; openPos: number; late: number; priceChange: number | null; qtyAccuracy: number | null };
  items: SupplierItemView[];
  open: { number: number; itemKey: string; itemName: string; qty: number; received: number; due: string | null; confirmed: string | null; late: boolean }[];
  months: { month: string; pct: number | null; total: number }[];
};

export async function supplierCard(sql: Sql, plantId: string, ref: { key?: string; cardId?: string }, prices: boolean): Promise<SupplierCard> {
  const today = israelYmd();
  const card = (
    await sql<{ id: string; supplier_key: string; name: string; tax_id: string; phone: string; contact: string; send_pref: string; lead_days: number | null }>`
      select id, supplier_key, name, tax_id, phone, contact, send_pref, lead_days from purchase_supplier_cards
      where plant_id = ${plantId} and ((${ref.cardId ?? ""} <> '' and id = ${ref.cardId ?? ""}) or (${ref.key ?? ""} <> '' and upper(supplier_key) = upper(${ref.key ?? ""})))
      limit 1
    `
  )[0];
  const key = card?.supplier_key || ref.key || "";
  const all = await snapshotLines(sql, plantId);
  const lines = key ? all.filter((l) => l.accountKey.toUpperCase() === key.toUpperCase()) : [];
  if (!card && !lines.length && !key) throw new MesError("הספק לא נמצא");
  const pos = await ourPos(sql, plantId);
  const confirmed = new Map(pos.filter((p) => p.number && p.supplier_date).map((p) => [p.number!, p.supplier_date!]));
  const kl = kpiLines(lines, confirmed);
  const since90 = addDays(today, -90);
  const since180 = addDays(today, -183);
  const ot = onTime(kl.filter((l) => (promised(l) ?? "") >= since90), today);
  const open = lines.filter((l) => l.open > 0 && !l.docClosed);
  const emails = key ? ((await sql<{ emails: string }>`select emails from purchase_suppliers where plant_id = ${plantId} and upper(supplier_key) = upper(${key})`)[0]?.emails ?? "") : "";
  const mailRow = (await sql<{ mail_suppliers: string[] | string | null }>`select mail_suppliers from purchase_settings where plant_id = ${plantId}`)[0];
  const mailKeys = (Array.isArray(mailRow?.mail_suppliers) ? mailRow!.mail_suppliers : String(mailRow?.mail_suppliers ?? "").replace(/^\{|\}$/g, "").split(",")).map((k) => String(k).toUpperCase());
  const itemRef = key || (card ? CARD + card.id : "");
  const si = await sql<{ item_key: string; item_name: string; supplier_code: string; unit: string; pack_qty: string | null; min_qty: string | null; lead_days: number | null; preferred: boolean; last_price: string | null; last_currency: string; last_date: string | null; last_number: string | null }>`
    select item_key, item_name, supplier_code, unit, pack_qty, min_qty, lead_days, preferred, last_price, last_currency, last_date::text as last_date, last_number
    from purchase_supplier_items where plant_id = ${plantId} and upper(supplier_key) = upper(${itemRef}) and active
    order by preferred desc, last_date desc nulls last, item_name limit 400
  `;
  const items: SupplierItemView[] = si.map((r) => {
    const hist = lines.filter((l) => l.itemKey.toUpperCase() === r.item_key.toUpperCase() && (l.date ?? "") >= since180 && l.price > 0).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
    return {
      itemKey: r.item_key,
      name: r.item_name,
      supplierCode: r.supplier_code,
      unit: r.unit,
      packQty: numOrNull(r.pack_qty),
      minQty: numOrNull(r.min_qty),
      leadDays: r.lead_days,
      preferred: r.preferred,
      lastPrice: prices ? numOrNull(r.last_price) : null,
      lastCurrency: prices ? r.last_currency : "",
      lastDate: r.last_date,
      lastNumber: numOrNull(r.last_number),
      prices: prices ? hist.map((l) => l.price) : [],
      open: open.filter((l) => l.itemKey.toUpperCase() === r.item_key.toUpperCase()).reduce((s, l) => s + l.open, 0),
      temp: isTempKey(r.item_key),
    };
  });
  const months: SupplierCard["months"] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.parse(`${today.slice(0, 7)}-15T12:00:00Z`));
    d.setUTCMonth(d.getUTCMonth() - i);
    const m = d.toISOString().slice(0, 7);
    const r = onTime(kl.filter((l) => (promised(l) ?? "").slice(0, 7) === m), today);
    months.push({ month: m, pct: r.pct, total: r.total });
  }
  return {
    key,
    cardId: card?.id ?? null,
    name: card?.name || lines[0]?.accountName || key,
    taxId: card?.tax_id ?? "",
    phone: card?.phone ?? "",
    contact: card?.contact ?? "",
    emails,
    sendPref: card?.send_pref ?? "mail",
    mail: Boolean(key && mailKeys.includes(key.toUpperCase())),
    fresh: Boolean(card && !card.supplier_key),
    kpi: {
      onTimePct: ot.pct,
      onTime: ot.onTime,
      total: ot.total,
      leadDays: leadDays(kl),
      setLeadDays: card?.lead_days ?? null,
      openValue: prices ? Math.round(open.reduce((s, l) => s + l.open * (l.price || 0), 0)) : null,
      openPos: new Set(open.map((l) => l.number)).size,
      late: onTime(kl.filter((l) => l.open > 0), today).late,
      priceChange: prices ? priceChange(kl, since180) : null,
      qtyAccuracy: qtyAccuracy(kl),
    },
    items,
    open: open.map((l) => {
      const c = confirmed.get(String(l.number)) ?? null;
      const p = c || l.due;
      return { number: l.number, itemKey: l.itemKey, itemName: l.itemName, qty: l.qty, received: l.received, due: l.due, confirmed: c, late: Boolean(p && p < today) };
    }),
    months,
  };
}

/** הכרטיסים הזמניים: פריטים עם NEW-… וספקים בלי מפתח, עם ההצעה מהקריאה */
export type TempCard = { kind: "item" | "supplier"; temp: string; cardId: string; name: string; suggestion: { real: string; name: string } | null };
export async function tempCards(sql: Sql, plantId: string): Promise<TempCard[]> {
  const sug = await linkSuggestions(sql, plantId);
  const items = await sql<{ item_key: string; name: string }>`select item_key, name from purchase_items where plant_id = ${plantId} and temp order by created_at`;
  const cards = await sql<{ id: string; name: string }>`select id, name from purchase_supplier_cards where plant_id = ${plantId} and supplier_key = '' order by created_at`;
  return [
    ...items.map((i) => {
      const s = sug.find((x) => x.kind === "item" && x.temp === i.item_key);
      return { kind: "item" as const, temp: i.item_key, cardId: "", name: i.name, suggestion: s ? { real: s.real, name: s.realName } : null };
    }),
    ...cards.map((c) => {
      const s = sug.find((x) => x.kind === "supplier" && x.cardId === c.id);
      return { kind: "supplier" as const, temp: "", cardId: c.id, name: c.name, suggestion: s ? { real: s.real, name: s.realName } : null };
    }),
  ];
}
