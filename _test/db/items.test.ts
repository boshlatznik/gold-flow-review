// ניהול פריטים ומק״טים (בעלים 25.10.2026): מק״ט חדש רץ GL-00001 שלא מתנגש (גם בכתיב אחר), מק״ט הלקוח בנפרד,
// נעילה אחרי הזמנה, הזמנה לא דורסת פריט קיים, ארכיון, חשדות כפילות ומיזוג שלא מוחק היסטוריה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { formatItemCode, itemKey } from "@/lib/mes/rules/items";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

async function plant() {
  const uid = `it-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל פריטים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל פריטים" }));
}

async function customer(plantId: string, name: string) {
  const id = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3)`, [id, plantId, name]);
  return id;
}

test("item key and code format", () => {
  assert.equal(formatItemCode(1), "GL-00001");
  assert.equal(formatItemCode(12345), "GL-12345");
  assert.equal(itemKey("PAC16002-D2"), itemKey("pac16002 d2"));
  assert.equal(itemKey("מגש-1"), "מגש1");
});

test("new items get running GL codes that never clash, also in another spelling; the counter skips codes that exist", async () => {
  const me = await plant();
  await customer(me.plantId, "לקוח יב");
  const a = must(await api.createItem({ description: "מארז יין FINCA", customer: "לקוח יב", customerCode: "W-12" }));
  const b = must(await api.createItem({ description: "מגש 6 כוסות", customer: "לקוח יב" }));
  assert.deepEqual([a.code, b.code], ["GL-00001", "GL-00002"]);
  assert.equal(a.customerCode, "W-12");
  // מק״ט שכבר תפוס במערכת הישנה — המונה מדלג עליו
  await raw(`insert into items (id, plant_id, item_code, description) values ($1, $2, 'gl 00003', 'ישן')`, [crypto.randomUUID(), me.plantId]);
  const c = must(await api.createItem({ description: "פריט שלישי" }));
  assert.equal(c.code, "GL-00004");
  // הקלדה ידנית: אותו מק״ט בכתיב אחר — נדחה
  must(await api.createItem({ description: "בסיס", code: "PAC16002-D2" }));
  fails(await api.createItem({ description: "אחר", code: "pac16002 d2" }), /כבר קיים/);
  fails(await api.createItem({ description: "אחר", code: "—" }), /חסר מק״ט/);
  // אותו לקוח, אותו תיאור — אותו פריט, לא פותחים שוב
  fails(await api.createItem({ description: "מארז יין  FINCA", customer: "לקוח יב" }), /כבר יש פריט/);
  // לקוח שלא קיים — קודם קליטת לקוח
  fails(await api.createItem({ description: "משהו", customer: "לא קיים" }), /קליטת לקוח/);
  // חיפוש בלי מקפים ורווחים
  assert.deepEqual(must(await api.listItemsPage({ q: "pac16002d2" })).rows.map((r) => r.code), ["PAC16002-D2"]);
  assert.deepEqual(must(await api.listItemsPage({ q: "W-12" })).rows.map((r) => r.code), ["GL-00001"]);
});

test("an order never overwrites an existing item; the code locks once it is on an order; a prospect becomes active", async () => {
  const me = await plant();
  await customer(me.plantId, "לקוח א");
  const item = must(await api.createItem({ description: "מארז מקורי", customer: "לקוח א", status: "prospect" }));
  assert.equal(item.status, "prospect");
  // לפני הזמנה — אפשר לשנות מק״ט
  const renamed = must(await api.updateItem({ id: item.id, description: "מארז מקורי", code: "GL-09000" }));
  assert.equal(renamed.code, "GL-09000");
  must(
    await api.createPurchaseOrder({
      customer: "לקוח ב",
      orderNo: `PO-${crypto.randomUUID().slice(0, 6)}`,
      dueDate: "2026-12-01",
      lines: [
        { itemCode: "GL-09000", description: "תיאור אחר מההזמנה", qty: 100 },
        { itemCode: "gl 09000", description: "כתיב אחר", qty: 100 },
      ],
    }),
  );
  const items = (await raw(`select item_code, description, customer_id, status from items where plant_id = $1 and code_key = 'gl09000'`, [me.plantId])) as { item_code: string; description: string; customer_id: string | null; status: string }[];
  assert.equal(items.length, 1, "no second item for another spelling");
  assert.equal(items[0]!.description, "מארז מקורי", "the order did not overwrite the description");
  assert.ok(items[0]!.customer_id, "the customer stayed");
  assert.equal(items[0]!.status, "active", "an ordered prospect is active");
  // אחרי הזמנה — נעול
  const card = must(await api.getItemCard(item.id));
  assert.equal(card.locked, true);
  assert.ok(card.history.some((h) => h.kind === "order"));
  fails(await api.updateItem({ id: item.id, description: "מארז מקורי", code: "GL-09001" }), /נעול/);
  // שאר השדות — אפשר, ונרשם ביומן
  must(await api.updateItem({ id: item.id, description: "מארז מעודכן", customerCode: "C-7" }));
  const after = must(await api.getItemCard(item.id));
  assert.equal(after.description, "מארז מעודכן");
  assert.ok(after.changes.some((c) => /תיאור/.test(c.what) && /C-7/.test(c.what)));
});

test("duplicates: another spelling and the same description for one customer; merge keeps history; archive instead of delete", async () => {
  const me = await plant();
  const cust = await customer(me.plantId, "גלובל");
  const keepId = crypto.randomUUID();
  const dropId = crypto.randomUUID();
  await raw(`insert into items (id, plant_id, customer_id, item_code, description) values ($1, $2, $3, 'AB-1', 'מגש'), ($4, $2, null, 'ab1', 'מגש ישן')`, [keepId, me.plantId, cust, dropId]);
  await raw(`update items set barcode = '7290001' where id = $1`, [dropId]);
  must(await api.createPurchaseOrder({ customer: "גלובל", orderNo: `PO-${crypto.randomUUID().slice(0, 6)}`, dueDate: "2026-12-01", lines: [{ itemCode: "ab1", description: "מגש ישן", qty: 50 }] }));
  const groups = must(await api.itemDuplicates());
  const group = groups.find((g) => g.reason === "code");
  assert.ok(group && group.items.length === 2, JSON.stringify(groups));
  const kept = must(await api.mergeItems({ keepId, dropIds: [dropId] }));
  assert.equal(kept.barcode, "7290001", "the kept item takes what it lacked");
  const card = must(await api.getItemCard(keepId));
  assert.deepEqual(card.aliases, ["ab1"]);
  assert.ok(card.history.some((h) => h.kind === "order" && h.code === "ab1"), "the merged code's order shows on the kept item");
  assert.equal(must(await api.itemDuplicates()).filter((g) => g.reason === "code").length, 0);
  // מוזג — לא נערך
  fails(await api.updateItem({ id: dropId, description: "x" }), /מוזג/);
  // ארכיון: יוצא מהרשימה הפעילה, חוזר
  must(await api.setItemStatus({ id: keepId, status: "archived" }));
  assert.equal(must(await api.listItemsPage({ q: "AB-1" })).rows.length, 0);
  assert.equal(must(await api.listItemsPage({ q: "AB-1", status: "archived" })).rows.length, 1);
  must(await api.setItemStatus({ id: keepId, status: "active" }));
  assert.equal(must(await api.listItemsPage({ q: "AB-1" })).rows.length, 1);
});

test("a new job in a quote (owner 25.10: \"אם מדובר בעבודה חדשה - צריך להיפתח מקט חדש\"): saving opens a GL item once — 'new · from quote', with the customer's code; a customer not taken in is refused; the item list filters by customer", async () => {
  const me = await plant();
  await customer(me.plantId, "יקב הגליל");
  const quotes = await import("@/lib/mes/quote-api");
  const { emptyQuote } = await import("@/lib/mes/quote");
  const input = { ...emptyQuote(), customer: "יקב הגליל", description: "מארז יין חדש", newItem: true, customerCode: "W-77" };
  const first = must(await quotes.saveQuote({ input, id: "", contactId: "" } as never));
  const saved = must(await quotes.getQuote(first.id as never));
  assert.match(saved.quote.input.itemCode, /^GL-\d{5}$/);
  assert.equal(saved.quote.itemCode, saved.quote.input.itemCode, "the quote row has the code too");
  const rows = must(await api.listItemsPage({ customer: "יקב הגליל" }));
  assert.deepEqual(rows.rows.map((r) => [r.code, r.status, r.customerCode, r.description]), [[saved.quote.input.itemCode, "prospect", "W-77", "מארז יין חדש"]]);
  // שמירה שוב — אותו פריט, לא עוד אחד
  must(await quotes.saveQuote({ input: saved.quote.input, id: first.id, contactId: "" } as never));
  assert.equal(must(await api.listItemsPage({ customer: "יקב הגליל" })).rows.length, 1);
  // לקוח שלא נקלט — קודם קליטת לקוח
  fails(await quotes.saveQuote({ input: { ...input, customer: "לקוח שלא נקלט" }, id: "", contactId: "" } as never), /קליטת לקוח/);
  // הסינון לפי לקוח: פריט של לקוח אחר לא מופיע
  await customer(me.plantId, "לקוח אחר");
  must(await api.createItem({ description: "מגש", customer: "לקוח אחר" }));
  assert.deepEqual(must(await api.listItemsPage({ customer: "יקב הגליל" })).rows.map((r) => r.description), ["מארז יין חדש"]);
  assert.equal(must(await api.listItemsPage({})).rows.length, 2);
});

test("פרטים (LOT) and the code choice in edit, like in opening (owner 1.11: \"חסר פרטים (LOT) — עריכה תכיל את כל האפשרויות שבפתיחת המק״ט\"): details saved on open and edit, logged, in the order screen's item list; edit takes a new automatic GL code while the code is free; locked after an order — refused", async () => {
  const me = await plant();
  await customer(me.plantId, "לקוח פרטים");
  const item = must(await api.createItem({ description: "קופסה לעוגה", customer: "לקוח פרטים", code: "OLD-77", details: "שוקולד" }));
  assert.equal(item.details, "שוקולד");
  const edited = must(await api.updateItem({ id: item.id, description: "קופסה לעוגה", customer: "לקוח פרטים", code: "OLD-77", details: "וניל" }));
  assert.equal(edited.details, "וניל");
  assert.ok(must(await api.getItemCard(item.id)).changes.some((c) => c.what.includes("פרטים: שוקולד → וניל")), "the change is logged");
  // מק״ט חדש אוטומטי בעריכה — כמו בפתיחה
  const auto = must(await api.updateItem({ id: item.id, description: "קופסה לעוגה", customer: "לקוח פרטים", details: "וניל", autoCode: true }));
  assert.match(auto.code, /^GL-\d{5}$/);
  assert.equal(auto.details, "וניל");
  // מסך ההזמנה מקבל את הפרטים עם הפריט
  assert.equal(must(await api.listItems()).find((x) => x.itemCode === auto.code)?.details, "וניל");
  // אחרי הזמנה — נעול, גם למק״ט אוטומטי
  must(await api.createPurchaseOrder({ customer: "לקוח פרטים", orderNo: `PO-${crypto.randomUUID().slice(0, 6)}`, dueDate: "2026-12-01", lines: [{ itemCode: auto.code, description: "קופסה לעוגה", qty: 100 }] }));
  fails(await api.updateItem({ id: item.id, description: "קופסה לעוגה", customer: "לקוח פרטים", details: "וניל", autoCode: true }), /נעול/);
  assert.equal(must(await api.getItemCard(item.id)).code, auto.code);
});

test("the order screen's items (owner 1.11: \"תציג את 400 הפריטים האחרונים שהיו בשימוש · בחיפוש יוצג כל פריט\"): the list is the 400 last used — an item ordered now comes first; the search finds every item by code (also without dashes), description or barcode", async () => {
  const me = await plant();
  await raw(
    `insert into items (id, plant_id, item_code, description, updated_at)
     select gen_random_uuid()::text, $1, 'A' || lpad(n::text, 4, '0'), 'מארז ' || n, now() - (n || ' minutes')::interval from generate_series(1, 450) n`,
    [me.plantId],
  );
  await raw(`insert into items (id, plant_id, item_code, description, barcode, updated_at) values (gen_random_uuid()::text, $1, 'BOX1680', 'אריזת פופקורן גדולה', '7290001112223', now() - interval '30 days')`, [me.plantId]);
  await raw(`insert into items (id, plant_id, item_code, description, updated_at) values (gen_random_uuid()::text, $1, 'ZZZ-RECENT', 'פריט שהוזמן עכשיו', now() - interval '60 days')`, [me.plantId]);
  must(await api.createPurchaseOrder({ customer: "לקוח רשימה", orderNo: `PO-${crypto.randomUUID().slice(0, 6)}`, dueDate: "2026-12-01", lines: [{ itemCode: "ZZZ-RECENT", description: "פריט שהוזמן עכשיו", qty: 100 }] }));
  const list = must(await api.listItems());
  assert.equal(list.length, 400);
  assert.equal(list[0]!.itemCode, "ZZZ-RECENT", "the last ordered item first");
  assert.ok(!list.some((x) => x.itemCode === "BOX1680"), "an old item is not loaded with the screen");
  for (const q of ["BOX1680", "box 1680", "פופקורן", "7290001112223"]) assert.equal(must(await api.searchItems(q))[0]?.itemCode, "BOX1680", q);
  assert.deepEqual(must(await api.searchItems("B")), [], "one letter — no search");
});

test("the order screen's items of a customer (owner 3.11: \"התצוגה תראה רק מקטים של הלקוח. חיפוש יפתח מקטים נוספים\"): registered to them or ordered by them, last ordered first; not another customer's, not archived, not an unknown name; a merged code counts for what it went into; the search still finds them all", async () => {
  const me = await plant();
  const a = "לקוח פריטים א";
  const b = "לקוח פריטים ב";
  const aId = await customer(me.plantId, a);
  const bId = await customer(me.plantId, b);
  const item = (code: string, customerId: string | null, status = "active") =>
    raw(`insert into items (id, plant_id, customer_id, item_code, description, status) values (gen_random_uuid()::text, $1, $2, $3, $3, $4)`, [me.plantId, customerId, code, status]);
  const ordered = async (name: string, code: string, daysAgo: number) => {
    must(await api.createPurchaseOrder({ customer: name, orderNo: `PO-${crypto.randomUUID().slice(0, 6)}`, dueDate: "2026-12-01", lines: [{ itemCode: code, description: code, qty: 100 }] }));
    await raw(`update orders set created_at = now() - ($3 || ' days')::interval where plant_id = $1 and item_code = $2`, [me.plantId, code, daysAgo]);
  };
  const codes = async (name: string) => must(await api.listCustomerItems(name)).map((x) => x.itemCode);

  await item("REGISTERED", aId);
  await item("OTHERS", bId);
  await item("OLD-ARCHIVED", aId, "archived");
  await item("NOBODY", null);
  // הזמנות: פריט ישן בלי לקוח בכרטיס (מהמערכת הקודמת), אצל הלקוח שהזמין אותו
  await ordered(a, "ORDERED-LATE", 1);
  await ordered(a, "ORDERED-EARLY", 30);
  await raw(`update items set customer_id = null where plant_id = $1 and item_code in ('ORDERED-LATE', 'ORDERED-EARLY')`, [me.plantId]);
  // פריט של א׳ שגם ב׳ הזמין: ברשימה של שניהם
  await ordered(b, "REGISTERED", 5);
  // קוד שמוזג: ההזמנה הישנה נחשבת למה שהוא מוזג אליו
  await item("KEEP", null);
  await ordered(a, "MERGED-OLD", 10);
  await raw(`update items set customer_id = null, status = 'merged', merged_into = (select id from items where plant_id = $1 and item_code = 'KEEP') where plant_id = $1 and item_code = 'MERGED-OLD'`, [me.plantId]);

  const mine = await codes(a);
  assert.deepEqual(mine.slice(0, 3), ["ORDERED-LATE", "KEEP", "ORDERED-EARLY"], "last ordered first");
  assert.ok(mine.includes("REGISTERED"), "registered to the customer, even if never ordered by them");
  for (const out of ["OTHERS", "NOBODY", "OLD-ARCHIVED", "MERGED-OLD"]) assert.ok(!mine.includes(out), out);
  assert.ok((await codes(b)).includes("REGISTERED"), "ordered by another customer too");
  assert.deepEqual(await codes("לקוח שלא קיים"), []);
  assert.deepEqual(await codes("  "), []);
  assert.deepEqual(await codes(`  ${a}  `), mine, "spaces around the name change nothing");
  for (const q of ["OTHERS", "NOBODY", "OLD-ARCHIVED"]) assert.equal(must(await api.searchItems(q))[0]?.itemCode, q, "a search still finds it");

  // צד ב׳: הזמנה עליו לא מגיעה למסך הפתיחה, ולכן הוא לא נפתח מכאן, גם לא בחיפוש
  await item("TWO-SIDED - B צד", aId);
  await ordered(a, "TWO-SIDED", 3);
  await raw(`insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
    values (gen_random_uuid()::text, $1, 'SB1', 'PO-SB', 90001, '26/SB1', $2, 'TWO-SIDED - B צד', 'צד ב', '', 100, 1, 100, 100, '2026-12-01', 'רגיל', 0, 'x', '{}', '[]')`, [me.plantId, a]);
  assert.ok((await codes(a)).includes("TWO-SIDED"));
  assert.ok(!(await codes(a)).includes("TWO-SIDED - B צד"));
  assert.ok(!must(await api.searchItems("TWO-SIDED")).some((x) => x.itemCode.endsWith("B צד")));
  assert.ok(!must(await api.listItems()).some((x) => x.itemCode.endsWith("B צד")));

  // מהצעה: חדש על שם הלקוח, גם לפני שהוזמן
  await item("FROM-QUOTE", aId, "prospect");
  assert.ok((await codes(a)).includes("FROM-QUOTE"));

  // שורה שבוטלה: נפתחה בטעות ללקוח הלא נכון, והפריט לא נשאר ברשימה שלו
  await ordered(b, "MISTAKE", 2);
  await raw(`update items set customer_id = null where plant_id = $1 and item_code = 'MISTAKE'`, [me.plantId]);
  assert.ok((await codes(b)).includes("MISTAKE"));
  await raw(`update orders set cancelled_at = now() where plant_id = $1 and item_code = 'MISTAKE'`, [me.plantId]);
  assert.ok(!(await codes(b)).includes("MISTAKE"));

  // אותו פריט בכתיב אחר: בכרטיס PAC16002-D2 ובהזמנה pac16002 d2. custr: בכרטיס IM#, בהזמנה הזוג
  await item("PAC16002-D2", null);
  await item("IM#255016/524509", null);
  await ordered(b, "pac16002 d2", 4);
  await ordered(b, "255016-524509", 4);
  const spelled = await codes(b);
  assert.ok(spelled.includes("PAC16002-D2"), spelled.join(", "));
  assert.ok(spelled.includes("IM#255016/524509"), spelled.join(", "));

  // לקוח עם הרבה פריטים: עד 400, האחרונים קודם
  const many = "לקוח פריטים רבים";
  const manyId = await customer(me.plantId, many);
  await raw(
    `insert into items (id, plant_id, customer_id, item_code, description, updated_at)
     select gen_random_uuid()::text, $1, $2, 'M' || lpad(n::text, 4, '0'), 'מארז', now() - (n || ' minutes')::interval from generate_series(1, 410) n`,
    [me.plantId, manyId],
  );
  const list = await codes(many);
  assert.equal(list.length, 400);
  assert.equal(list[0], "M0001");
});
