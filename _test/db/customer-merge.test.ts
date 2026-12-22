// מחיקת לקוח ומיזוג כפילות (בעלים, 1.11.2026: "Custr International Corp" לצד "Custr International Corp").
// ההיסטוריה מצביעה על שם הלקוח, לכן: לקוח בלי היסטוריה נמחק, ולקוח עם היסטוריה ממוזג אל הכרטיס האמיתי.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { CUSTOMER_REFS, MERGE_FILL_TEXT } from "@/lib/mes/rules/customer-refs";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function setup(name: string) {
  const uid = `cm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: name }));
  return { uid, plantId };
}

async function card(plantId: string, name: string, fields: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  const keys = Object.keys(fields);
  await raw(`insert into customers (id, plant_id, name${keys.map((k) => `, ${k}`).join("")}) values ($1, $2, $3${keys.map((_, i) => `, $${i + 4}`).join("")})`, [id, plantId, name, ...Object.values(fields)]);
  return id;
}

const order = async (orderNo: string, customer: string) =>
  must(await api.createPurchaseOrder({ customer, orderNo, dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, lines: [{ itemCode: orderNo, description: "פריט", qty: 10, unitPrice: "", due: "", details: "" }], registerCustomer: false } as never));

const count = async (table: string, column: string, plantId: string, value: string) =>
  ((await raw(`select count(*)::int as n from ${table} where plant_id = $1 and ${column} = $2`, [plantId, value]))[0] as { n: number }).n;

test("guard: every column that points at a customer is known to delete and merge — a new table can't be left behind", async () => {
  const rows = (await raw(`select table_name, column_name from information_schema.columns where table_schema = 'public' and column_name in ('customer', 'customer_name', 'customer_id', 'legacy_customer') order by 1, 2`)) as { table_name: string; column_name: string }[];
  assert.deepEqual(rows.map((r) => `${r.table_name}.${r.column_name}`), CUSTOMER_REFS.map((r) => `${r.table}.${r.column}`).sort());
  // כל עמודה של הכרטיס: או שהמיזוג ממלא אותה כשהיא ריקה, או שהוחלט שלא
  const own = ((await raw(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'customers'`)) as { column_name: string }[]).map((r) => r.column_name).sort();
  // notes_auto_mail: נשאר של הכרטיס שנשאר — מיזוג לא מתחיל לשלוח ללקוח תעודות במייל בלי שמישהו בחר בזה
  // notes_wa_sign / notes_wa_when (חתימה בוואטסאפ, 0328): כמו notes_auto_mail — נשארים של הכרטיס שנשאר; מיזוג לא מתחיל לשלוח ללקוח בוואטסאפ
  // address_pick_required (הבעלים 30.11) ו־default_delivery_method (30.11): כמו notes_auto_mail — נשארים של הכרטיס שנשאר; מיזוג לא מחליט בשם הלקוח
  // note_hide (תעודת ייצוא, הבעלים 17.12, 0379): נשאר של הכרטיס שנשאר — מיזוג לא משנה מה מודפס בתעודות הייצוא שלו
  const decided = ["id", "plant_id", "name", "created_at", "created_by", "agent_user_id", "foreign_customer", "hash_agent_no", "notes_auto_mail", "address_pick_required", "default_delivery_method", "notes_wa_sign", "notes_wa_when", "note_hide", ...MERGE_FILL_TEXT].sort();
  assert.deepEqual(own, decided);
});

test("delete: a customer with no history goes, with its contacts and ship places; only the owner or admin may", async () => {
  const { plantId } = await setup("מפעל מחיקה");
  const id = await card(plantId, "לקוח בטעות");
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, address) values ($1, $2, $3, 1, 'רחוב 1')`, [crypto.randomUUID(), plantId, id]);
  await raw(`insert into customer_contacts (id, plant_id, customer, name) values ($1, $2, 'לקוח בטעות', 'דנה')`, [crypto.randomUUID(), plantId]);
  const usage = must(await api.customerUsage({ id } as never));
  assert.equal(usage.name, "לקוח בטעות");
  assert.deepEqual(usage.uses, [], "contacts and ship places belong to the card, they are not history");

  assert.equal(must(await api.deleteCustomer({ id } as never)), "לקוח בטעות");
  assert.equal(((await raw(`select count(*)::int as n from customers where id = $1`, [id]))[0] as { n: number }).n, 0);
  assert.equal(await count("customer_contacts", "customer", plantId, "לקוח בטעות"), 0);
  assert.equal(((await raw(`select count(*)::int as n from customer_ship_locations where customer_id = $1`, [id]))[0] as { n: number }).n, 0);
  const again = await api.deleteCustomer({ id } as never);
  assert.equal(again.ok, false);
});

test("delete: a customer with history is refused and says what holds it; nothing is removed", async () => {
  const { plantId } = await setup("מפעל היסטוריה");
  const id = await card(plantId, "לקוח ותיק");
  await order("H-1", "לקוח ותיק");
  await raw(`insert into die_legacy_uses (plant_id, dot_key, poid, customer) values ($1, 'D1', '111', 'לקוח ותיק')`, [plantId]);
  const usage = must(await api.customerUsage({ id } as never));
  // הזמנה פותחת משימה על הלקוח, ומשימות הן היסטוריה
  assert.deepEqual(usage.uses.map((u) => u.label).sort(), ["פקעות", "פריטים", "שימושי מבלט ישנים", "משימות"].sort());
  const res = await api.deleteCustomer({ id } as never);
  assert.equal(res.ok, false);
  assert.match((res as { error: string }).error, /פקעות/);
  assert.match((res as { error: string }).error, /מיזוג/);
  assert.equal(await count("orders", "customer", plantId, "לקוח ותיק"), 1);
  assert.equal(((await raw(`select count(*)::int as n from customers where id = $1`, [id]))[0] as { n: number }).n, 1);
});

test("merge Custr into Custr: all the history moves, the real card keeps its fields and only fills what's empty, and the duplicate is gone", async () => {
  const { plantId, uid } = await setup("מפעל מיזוג");
  const into = await card(plantId, "Custr International Corp", { foreign_customer: true, currency: "USD", city: "NY", hs_code: "49090000/8" });
  const from = await card(plantId, "Custr International Corp", { city: "Other", phone: "050-1", foreign_customer: false });
  await order("M-1", "Custr International Corp");
  await raw(`insert into die_legacy_uses (plant_id, dot_key, poid, customer) values ($1, 'D2', '222', 'Custr International Corp')`, [plantId]);
  await raw(`insert into pantone_legacy_uses (plant_id, poid, code, customer) values ($1, '222', '485', 'Custr International Corp')`, [plantId]);
  await raw(`insert into customer_contacts (id, plant_id, customer, name) values ($1, $2, 'Custr International Corp', 'דנה')`, [crypto.randomUUID(), plantId]);
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, address) values ($1, $2, $3, 1, 'Queens')`, [crypto.randomUUID(), plantId, from]);
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, address) values ($1, $2, $3, 1, 'Carmiel')`, [crypto.randomUUID(), plantId, into]);
  // אותו שם במפעל אחר לא נוגעים
  const { plantId: other } = await setup("מפעל אחר");
  const otherFrom = await card(other, "Custr International Corp");
  await raw(`insert into die_legacy_uses (plant_id, dot_key, poid, customer) values ($1, 'D3', '333', 'Custr International Corp')`, [other]);

  const crossPlant = await api.mergeCustomer({ fromId: otherFrom, intoId: into } as never);
  assert.equal(crossPlant.ok, false, "a card of another plant can't be merged");
  assert.equal(await count("die_legacy_uses", "customer", other, "Custr International Corp"), 1);
  const notMine = await api.mergeCustomer({ fromId: from, intoId: into } as never);
  assert.equal(notMine.ok, false, "the manager of the other plant can't reach these cards");

  asUser(uid);
  const self = await api.mergeCustomer({ fromId: from, intoId: from } as never);
  assert.equal(self.ok, false);

  const res = must(await api.mergeCustomer({ fromId: from, intoId: into } as never));
  assert.equal(res.into, "Custr International Corp");
  assert.ok(res.moved.some((m) => m.label === "פקעות" && m.count === 1));
  for (const ref of CUSTOMER_REFS.filter((r) => r.column !== "customer_id")) {
    assert.equal(await count(ref.table, ref.column, plantId, "Custr International Corp"), 0, `${ref.table} no longer holds the old name`);
  }
  assert.equal(await count("orders", "customer", plantId, "Custr International Corp"), 1);
  assert.equal(await count("die_legacy_uses", "customer", plantId, "Custr International Corp"), 1);
  assert.equal(await count("customer_contacts", "customer", plantId, "Custr International Corp"), 1);
  const places = (await raw(`select address, seq from customer_ship_locations where customer_id = $1 order by seq`, [into])) as { address: string; seq: number }[];
  assert.deepEqual(places.map((p) => [p.seq, p.address]), [[1, "Carmiel"], [2, "Queens"]]);
  const rows = (await raw(`select * from customers where plant_id = $1 and name ilike 'Custr%'`, [plantId])) as Record<string, unknown>[];
  assert.equal(rows.length, 1, "one card left");
  const kept = rows[0]!;
  assert.equal(kept.city, "NY", "the real card's field stays");
  assert.equal(kept.phone, "050-1", "an empty field is filled from the duplicate");
  assert.equal(kept.foreign_customer, true);
  assert.equal(kept.currency, "USD");
  assert.equal(((await raw(`select count(*)::int as n from customers where id = $1`, [from]))[0] as { n: number }).n, 0);
  assert.equal(await count("die_legacy_uses", "customer", other, "Custr International Corp"), 1, "the other plant is untouched");
});

test("merge: more ship places than a card may hold is refused, and nothing moves", async () => {
  const { plantId } = await setup("מפעל מקומות");
  const into = await card(plantId, "יעד");
  const from = await card(plantId, "כפול");
  for (let i = 1; i <= 9; i++) await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, address) values ($1, $2, $3, $4, 'כתובת')`, [crypto.randomUUID(), plantId, into, i]);
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, address) values ($1, $2, $3, 1, 'עוד')`, [crypto.randomUUID(), plantId, from]);
  const res = await api.mergeCustomer({ fromId: from, intoId: into } as never);
  assert.equal(res.ok, false);
  assert.match((res as { error: string }).error, /מקומות אספקה/);
  assert.equal(((await raw(`select count(*)::int as n from customers where id = $1`, [from]))[0] as { n: number }).n, 1);
});

test("role: a sales manager may not delete or merge customers", async () => {
  const { plantId, uid } = await setup("מפעל תפקידים");
  const id = await card(plantId, "לקוח א");
  const into = await card(plantId, "לקוח ב");
  await raw(`update members set roles = 'sales' where plant_id = $1 and user_id = $2`, [plantId, uid]);
  const del = await api.deleteCustomer({ id } as never);
  const merge = await api.mergeCustomer({ fromId: id, intoId: into } as never);
  assert.equal(del.ok, false);
  assert.match((del as { error: string }).error, /לא בתפקיד/);
  assert.equal(merge.ok, false);
  assert.match((merge as { error: string }).error, /לא בתפקיד/);
  assert.equal(((await raw(`select count(*)::int as n from customers where plant_id = $1`, [plantId]))[0] as { n: number }).n, 2);
});

test("the mail list's automatic row (every customer gets one) doesn't block a delete; what a manager decided stays; a merge leaves one row with the contacts", async () => {
  const { plantId } = await setup("מפעל רשימת מיילים");
  const lonely = await card(plantId, "לקוח ריק", { tax_id: "" });
  await api.listPartners(); // יוצר שורה אוטומטית לכל כרטיס, כמו פתיחת המסך
  assert.equal(await count("partners", "customer_name", plantId, "לקוח ריק"), 1);
  assert.deepEqual(must(await api.customerUsage({ id: lonely } as never)).uses, [], "not history");
  must(await api.deleteCustomer({ id: lonely } as never));
  assert.equal(await count("partners", "customer_name", plantId, "לקוח ריק"), 0, "the automatic row goes with the card");

  const decided = await card(plantId, "לקוח וגם ספק");
  await api.listPartners();
  await raw(`update partners set role = 'both', decided_by = 'manager' where plant_id = $1 and customer_name = 'לקוח וגם ספק'`, [plantId]);
  must(await api.deleteCustomer({ id: decided } as never));
  const kept = (await raw(`select name, customer_name, role from partners where plant_id = $1 and name = 'לקוח וגם ספק'`, [plantId]))[0] as { customer_name: string; role: string };
  assert.deepEqual([kept.customer_name, kept.role], ["", "both"], "the manager's row stays, unlinked");

  const into = await card(plantId, "Custr List");
  const from = await card(plantId, "Custr List");
  await api.listPartners();
  const auto = (await raw(`select id from partners where plant_id = $1 and customer_name = 'Custr List'`, [plantId]))[0] as { id: string };
  await raw(`insert into partner_contacts (id, plant_id, partner_id, email) values ($1, $2, $3, 'x@custr.test')`, [crypto.randomUUID(), plantId, auto.id]);
  must(await api.mergeCustomer({ fromId: from, intoId: into } as never));
  const rows = (await raw(`select id from partners where plant_id = $1 and customer_name = 'Custr List'`, [plantId])) as { id: string }[];
  assert.equal(rows.length, 1, "one row on the mail list");
  assert.equal(await count("partner_contacts", "partner_id", plantId, rows[0]!.id), 1, "the contact moved to it");
  assert.equal(((await raw(`select count(*)::int as n from partners where plant_id = $1 and name = 'Custr List'`, [plantId]))[0] as { n: number }).n, 0);
});

test("the tables added since (labels, signs, item pack, intake learning, stock programs and call-offs, stop confirmations, tasks): a delete is refused and offers a merge; a merge moves them, and where both cards have a row for the same item the kept card's row stays", async () => {
  const { plantId } = await setup("מפעל טבלאות חדשות");
  const keep = await card(plantId, "גביע");
  const dup = await card(plantId, "גביע בעמ");
  const label = (customer: string, item: string, data: string) =>
    raw(`insert into customer_labels (id, plant_id, customer, item_code, data) values ($1, $2, $3, $4, $5)`, [crypto.randomUUID(), plantId, customer, item, data]);
  const program = (customer: string, customerId: string, item: string) =>
    raw(`insert into stock_programs (id, plant_id, customer, customer_id, item_code) values ($1, $2, $3, $4, $5)`, [crypto.randomUUID(), plantId, customer, customerId, item]);
  await label("גביע", "CUP-1", "של הכרטיס שנשאר");
  await label("גביע בעמ", "CUP-1", "של הכפילות");
  await label("גביע בעמ", "CUP-2", "רק בכפילות");
  await program("גביע", keep, "CUP-1");
  await program("גביע בעמ", dup, "CUP-1");
  await program("גביע בעמ", dup, "CUP-3");
  await raw(`insert into customer_signs (plant_id, customer, item_code, details) values ($1, 'גביע בעמ', 'CUP-1', '')`, [plantId]);
  await raw(`insert into tasks (id, plant_id, title, customer) values ($1, $2, 'לבדוק', 'גביע בעמ')`, [crypto.randomUUID(), plantId]);

  const refused = await api.deleteCustomer({ id: dup } as never);
  assert.equal(refused.ok, false, "a card with labels, stock or tasks isn't deleted");
  assert.match((refused as { error: string }).error, /תוכניות מלאי/);
  assert.match((refused as { error: string }).error, /מיזוג/);

  must(await api.mergeCustomer({ fromId: dup, intoId: keep } as never));
  const labels = (await raw(`select item_code, data from customer_labels where plant_id = $1 order by item_code`, [plantId])) as { item_code: string; data: string }[];
  assert.deepEqual(labels.map((l) => [l.item_code, l.data]), [["CUP-1", "של הכרטיס שנשאר"], ["CUP-2", "רק בכפילות"]]);
  const left = (await raw(`select count(*)::int as n from customer_labels where plant_id = $1 and customer = 'גביע בעמ'`, [plantId]))[0] as { n: number };
  assert.equal(left.n, 0);
  const programs = (await raw(`select customer, customer_id, item_code from stock_programs where plant_id = $1 order by item_code`, [plantId])) as { customer: string; customer_id: string; item_code: string }[];
  assert.deepEqual(programs.map((r) => [r.customer, r.customer_id, r.item_code]), [["גביע", keep, "CUP-1"], ["גביע", keep, "CUP-3"]]);
  assert.equal(await count("customer_signs", "customer", plantId, "גביע"), 1);
  assert.equal(await count("tasks", "customer", plantId, "גביע"), 1);
});
