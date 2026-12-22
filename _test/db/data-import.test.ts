// ייבוא נתוני התקנה (/setup/import, the owner 8.12): לקוחות, פריטים ומבלטים מקובץ. כל שורה עוברת דרך אותן פונקציות שהמסכים משתמשים בהן —
// לכן השורה שנוצרת בייבוא זהה לשורה שהמסך יוצר. כאן: אותם שדות, כפילויות, עדכון פעיל / כבוי, שורות שגויות שלא מפילות את החבילה,
// מפעל אחר שלא נוגעים בו, תפקידים, וקובץ של 20,000 שורות בחבילות של 500 (עם זמנים).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { BATCH, MAX_ROWS, autoMap, cleanDate, cleanRecord, csvCell, errorsCsv, fileChecks, recordOf, rowProblem, templateCsv, unmappedRequired, type ImportKind, type ImportRecord } from "@/lib/mes/rules/data-import";
import { canOpen } from "@/lib/mes/rules/roles";
import { zipEntries } from "@/lib/mes/xlsx-sheets";
import { readXlsx } from "@/lib/mes/xlsx.server";
import { makeXlsx } from "./xlsx-fixture.ts";
import { ParseError, decodeText, parseDelimited, parsePasted, parseXlsx, tableOf } from "@/lib/mes/import-parse";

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

async function plant(name = "מפעל ייבוא") {
  const uid = `di-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return { ...must(await api.bootstrap({ plantName: name })), owner: uid };
}

async function manager(plantId: string, name: string, roles: string) {
  const uid = `di-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'manager', $4)`, [uid, plantId, name, roles]);
  return uid;
}

const blank = (kind: ImportKind): ImportRecord => (kind === "customers" ? { name: "" } : kind === "items" ? { description: "" } : { dot: "", location: "" });
const rows = (kind: ImportKind, list: ImportRecord[], first = 2) => list.map((rec, i) => ({ n: first + i, rec: { ...blank(kind), ...rec } }));

async function run(kind: ImportKind, list: ImportRecord[], opts: { update?: boolean; dryRun?: boolean; paymentTerms?: string } = {}) {
  return must(await api.importBatch({ kind, update: Boolean(opts.update), dryRun: Boolean(opts.dryRun), paymentTerms: opts.paymentTerms ?? "שוטף + 30", rows: rows(kind, list) })).outcomes;
}
const status = (o: { status: string }[]) => o.map((x) => x.status);

const count = async (table: string, plantId: string) => Number((await raw(`select count(*)::int as n from ${table} where plant_id = $1`, [plantId]))[0]?.n);

// ---------------------------------------------------------------- אותן שורות כמו במסך

test("a customer from the file is the row the intake screen creates: same fields, contact, delivery place; the number from the file is kept", async () => {
  const me = await plant();
  must(
    await api.createCustomer({
      name: "לקוח מהמסך", taxId: "514000009", customerNo: "", address: "הרצל 1", city: "חיפה", phone: "04-1111111", email: "a@x.test",
      contacts: [{ name: "דנה", role: "", phone: "04-1111111", email: "a@x.test" }], paymentTerms: "שוטף + 30", agentUserId: "", docLang: "he",
      foreign: false, currency: "", incoterms: "", hsCode: "", ship: { address: "", hours: "", needsCoord: false, coordHours: 0 },
    }),
  );
  const out = await run("customers", [
    { name: "לקוח מהקובץ", taxId: "514 000 009", customerNo: "C-77", address: "הרצל 1", city: "חיפה", phone: "04-1111111", email: "a@x.test", contact: "דנה", paymentTerms: "שוטף + 30", docLang: "עברית" },
  ]);
  // אותו ח.פ. כמו הלקוח שנפתח במסך — נדחה כמו במסך (כפילות), לא נקלט פעמיים
  assert.equal(out[0]!.status, "skipped");
  assert.match(out[0]!.reason!, /כבר קיים/);
  const out2 = await run("customers", [
    { name: "לקוח מהקובץ", taxId: "514000017", customerNo: "C-77", address: "הרצל 1", city: "חיפה", phone: "04-1111111", email: "a@x.test", contact: "דנה", paymentTerms: "שוטף + 30", docLang: "עברית" },
  ]);
  assert.deepEqual(status(out2), ["added"], out2[0]!.reason);
  const [screen, file] = await Promise.all(
    ["לקוח מהמסך", "לקוח מהקובץ"].map(async (name) =>
      (await raw(
        `select c.address, c.city, c.phone, c.email, c.contact, c.payment_terms, c.doc_lang, c.foreign_customer, c.notes_auto_mail, c.created_by, c.customer_no,
                (select count(*)::int from customer_contacts k where k.plant_id = c.plant_id and k.customer = c.name) as contacts,
                (select string_agg(address || '|' || label, ',') from customer_ship_locations s where s.customer_id = c.id) as ship
         from customers c where c.plant_id = $1 and c.name = $2`,
        [me.plantId, name],
      ))[0] as Record<string, unknown>,
    ),
  );
  assert.equal(file!.customer_no, "C-77", "the number from the file is kept (the screen leaves it empty for Hashavshevet to fill)");
  assert.equal(screen!.customer_no, "");
  const { customer_no: _a, ...s } = screen!;
  const { customer_no: _b, ...f } = file!;
  assert.deepEqual(f, s, "every other field of the card is the same as the screen's");
  assert.equal(f.ship, "הרצל 1, חיפה|ראשי");
  // תנאי תשלום חסר בקובץ — ברירת המחדל שנבחרה; בלי אף אחד — השורה נדחית כמו במסך
  const none = await run("customers", [{ name: "בלי תנאים" }], { paymentTerms: "" });
  assert.equal(none[0]!.status, "skipped");
  assert.match(none[0]!.reason!, /תנאי תשלום/);
  const dflt = await run("customers", [{ name: "עם ברירת מחדל" }], { paymentTerms: "מזומן" });
  assert.deepEqual(status(dflt), ["added"]);
  assert.equal((await raw(`select payment_terms from customers where plant_id = $1 and name = 'עם ברירת מחדל'`, [me.plantId]))[0]!.payment_terms, "מזומן");
});

test("an item from the file is the row the item screen creates: same fields, a running GL code or the typed code, history line, customer by name", async () => {
  const me = await plant();
  await run("customers", [{ name: "יקב ייבוא", taxId: "" }]);
  const screen = must(await api.createItem({ description: "מארז מהמסך", customer: "יקב ייבוא", customerCode: "W-1", barcode: "729000", dot: "DOT163005", details: "טעם א", notes: "הערה" }));
  const out = await run("items", [
    { description: "מארז מהקובץ", customer: "יקב ייבוא", customerCode: "W-1", barcode: "729000", dot: "DOT163005", details: "טעם א", notes: "הערה" },
    { code: "PAC16002-D2", description: "עם מק״ט", customer: "" },
  ]);
  assert.deepEqual(status(out), ["added", "added"], out.map((o) => o.reason).join("|"));
  const pick = async (code: string) => (await raw(`select item_code, customer_code, barcode, dot, details, notes, status, origin, aux, created_by, customer_id is not null as has_customer from items where plant_id = $1 and item_code = $2`, [me.plantId, code]))[0] as Record<string, unknown>;
  const fromScreen = await pick(screen.code);
  const fromFile = (await raw(`select item_code from items where plant_id = $1 and description = 'מארז מהקובץ'`, [me.plantId]))[0]!.item_code as string;
  assert.deepEqual({ ...(await pick(fromFile)), item_code: "" }, { ...fromScreen, item_code: "" });
  assert.deepEqual([screen.code, fromFile], ["GL-00001", "GL-00002"], "the counter runs the same way");
  assert.equal((await pick("PAC16002-D2")).item_code, "PAC16002-D2", "a typed code is kept");
  const log = await raw(`select what from item_changes where plant_id = $1 and what like 'נפתח %'`, [me.plantId]);
  assert.equal(log.length, 3, "every item has its history line, like the screen");
  // לקוח שלא קיים — כמו במסך: קודם קליטת לקוח
  const ghost = await run("items", [{ description: "פריט של זר", customer: "לא קיים" }]);
  assert.match(ghost[0]!.reason!, /קליטת לקוח/);
  // מק״ט שגוי (ארוך מדי) — נדחה בכלל של המסך
  const long = await run("items", [{ code: "X".repeat(40), description: "ארוך" }]);
  assert.equal(long[0]!.status, "skipped");
});

test("a die from the file is the row the die store creates: stock, place, arrival date, 'checked today', history line; an ordered die arrives", async () => {
  const me = await plant();
  must(await api.addDie({ dot: "DOT163005", location: "A-1", strip: "כן", stripLocation: "B-2", arrivedOn: "2026-11-01", knife: "", note: "" }));
  const out = await run("dies", [{ dot: "DGLW6583", location: "A-1", strip: "כן", stripLocation: "B-2", arrivedOn: "2026-11-01" }]);
  assert.deepEqual(status(out), ["added"], out[0]!.reason);
  const pick = async (key: string) =>
    (await raw(`select status, location, strip, strip_location, arrived_on::text as arrived_on, location_checked::text as checked, (select count(*)::int from die_events e where e.die_id = d.id and e.kind = 'created') as made from dies d where plant_id = $1 and dot_key = $2`, [me.plantId, key]))[0] as Record<string, unknown>;
  assert.deepEqual(await pick("DGLW6583"), await pick("163005"));
  // הוזמן ומחכה — נקלט במחסן, כמו "מבלט חדש" (רק כשעדכון קיימים פעיל — אחרת קיים מדולג)
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, ordered_for) values ($1, $2, 'DOT170001', '170001', 'ordered', 'פקע 5')`, [crypto.randomUUID(), me.plantId]);
  assert.equal((await run("dies", [{ dot: "170001", location: "C-3" }]))[0]!.status, "skipped");
  assert.deepEqual(status(await run("dies", [{ dot: "170001", location: "C-3" }], { update: true })), ["updated"]);
  assert.deepEqual(await pick("170001"), { status: "stock", location: "C-3", strip: "", strip_location: "", arrived_on: (await pick("170001")).arrived_on, checked: (await pick("170001")).checked, made: 0 });
  // בלי מיקום / בלי מספר — כמו במסך
  assert.match((await run("dies", [{ dot: "DOT180001", location: "" }]))[0]!.reason!, /חסר/);
  assert.match((await run("dies", [{ dot: "ללא מספר", location: "A-9" }]))[0]!.reason!, /ערך שגוי|DOT/);
});

// ---------------------------------------------------------------- כפילויות, עדכון, שורות שגויות

test("already there is skipped unless 'update existing' is on; then only what the file fills changes, and an empty cell never blanks the card", async () => {
  const me = await plant();
  await run("customers", [{ name: "לקוח קיים", taxId: "514000017", customerNo: "C-1", city: "חיפה", phone: "04-1", contact: "דנה" }]);
  await run("items", [{ code: "ITM-1", description: "תיאור ישן", customerCode: "K-1", notes: "הערה ישנה" }]);
  await run("dies", [{ dot: "DOT111111", location: "A-1", knife: "30x40", note: "ישן" }]);

  // כבוי: שלושתם קיימים — מדולגים, בלי שינוי
  for (const [kind, rec] of [
    ["customers", { name: "שם אחר", customerNo: "C-1", city: "אילת" }],
    ["items", { code: "itm 1", description: "תיאור חדש" }],
    ["dies", { dot: "111111", location: "Z-9" }],
  ] as [ImportKind, ImportRecord][]) {
    const out = await run(kind, [rec]);
    assert.equal(out[0]!.status, "skipped", kind);
    assert.equal(out[0]!.exists, true);
    assert.match(out[0]!.reason!, /כבר קיים/);
  }
  assert.equal((await raw(`select city from customers where plant_id = $1 and name = 'לקוח קיים'`, [me.plantId]))[0]!.city, "חיפה");
  assert.equal((await raw(`select description from items where plant_id = $1 and item_code = 'ITM-1'`, [me.plantId]))[0]!.description, "תיאור ישן");
  assert.equal((await raw(`select location from dies where plant_id = $1 and dot_key = '111111'`, [me.plantId]))[0]!.location, "A-1");

  // פעיל: לקוח לפי מספר לקוח, פריט לפי מק״ט (בכתיב אחר), מבלט לפי מספר — רק מה שבקובץ
  assert.deepEqual(status(await run("customers", [{ name: "שם אחר", customerNo: "C-1", city: "אילת", paymentTerms: "" }], { update: true })), ["updated"]);
  const c = (await raw(`select name, city, phone, contact, tax_id, customer_no from customers where plant_id = $1 and customer_no = 'C-1'`, [me.plantId]))[0]!;
  assert.deepEqual(c, { name: "לקוח קיים", city: "אילת", phone: "04-1", contact: "דנה", tax_id: "514000017", customer_no: "C-1" }, "the name never changes; empty cells keep the card's values");
  assert.deepEqual(status(await run("items", [{ code: "itm 1", description: "תיאור חדש" }], { update: true })), ["updated"]);
  const i = (await raw(`select item_code, description, customer_code, notes from items where plant_id = $1 and code_key = 'itm1'`, [me.plantId]))[0]!;
  assert.deepEqual(i, { item_code: "ITM-1", description: "תיאור חדש", customer_code: "K-1", notes: "הערה ישנה" });
  assert.match(String((await raw(`select what from item_changes where plant_id = $1 and what like 'תיאור:%'`, [me.plantId]))[0]?.what), /תיאור ישן → תיאור חדש/);
  assert.deepEqual(status(await run("dies", [{ dot: "DOT 111111", location: "Z-9" }], { update: true })), ["updated"]);
  const d = (await raw(`select location, knife, note from dies where plant_id = $1 and dot_key = '111111'`, [me.plantId]))[0]!;
  assert.deepEqual(d, { location: "Z-9", knife: "30x40", note: "ישן" });
  // לקוח לפי ח.פ. כשאין מספר לקוח; ומספר לקוח שכבר בכרטיס לא נדרס מהקובץ
  assert.deepEqual(status(await run("customers", [{ name: "x", taxId: "514000017", customerNo: "C-2", phone: "04-2" }], { update: true })), ["updated"]);
  const c2 = (await raw(`select phone, customer_no from customers where plant_id = $1 and name = 'לקוח קיים'`, [me.plantId]))[0]!;
  assert.deepEqual(c2, { phone: "04-2", customer_no: "C-1" });
  // מבלט שנזרק — לא מחזירים מקובץ
  await raw(`update dies set status = 'scrapped' where plant_id = $1 and dot_key = '111111'`, [me.plantId]);
  const scrapped = await run("dies", [{ dot: "111111", location: "A-1" }], { update: true });
  assert.equal(scrapped[0]!.status, "skipped");
  assert.match(scrapped[0]!.reason!, /נזרק/);
});

test("the same row twice in one batch is added once; a bad row in the middle skips only itself; nothing half-written is left", async () => {
  const me = await plant();
  const out = await run("customers", [
    { name: "ראשון", taxId: "514000017" },
    { name: "ראשון", taxId: "514000017" },
    { name: "שני", taxId: "12345" },
    { name: "שלישי", taxId: "514000025" },
    { name: "", taxId: "" },
  ]);
  assert.deepEqual(status(out), ["added", "skipped", "skipped", "added", "skipped"]);
  assert.match(out[1]!.reason!, /כבר קיים/);
  assert.match(out[2]!.reason!, /ח\.פ|ספרת/);
  assert.match(out[4]!.reason!, /חסר/);
  assert.deepEqual(out.map((o) => o.n), [2, 3, 4, 5, 6], "every result carries its row number in the file");
  assert.equal(await count("customers", me.plantId), 2);
  assert.equal(await count("customer_ship_locations", me.plantId), 0, "no address, no delivery place (like the screen)");
  // פריט: אותו תיאור לאותו לקוח — פריט אחד, ושני פריטים בלי לקוח עם אותו תיאור לא נחסמים
  await run("customers", [{ name: "לקוח פריטים" }]);
  const items = await run("items", [
    { description: "מגש", customer: "לקוח פריטים" },
    { description: "מגש", customer: "לקוח פריטים" },
    { description: "מגש", customer: "" },
  ]);
  assert.deepEqual(status(items), ["added", "skipped", "added"]);
  assert.match(items[1]!.reason!, /כבר יש פריט/);
});

test("the check run reports the same results as the import and writes nothing: no rows, no counters moved", async () => {
  const me = await plant();
  await run("customers", [{ name: "אחד" }]);
  const list = [{ name: "אחד" }, { name: "חדש" }, { name: "חדש 2", taxId: "12" }];
  const before = { customers: await count("customers", me.plantId), counter: (await raw(`select next_item from plant_counters where plant_id = $1`, [me.plantId]))[0]?.next_item };
  const dry = await run("customers", list, { dryRun: true });
  assert.deepEqual(status(dry), ["skipped", "added", "skipped"]);
  assert.equal(await count("customers", me.plantId), before.customers);
  const dryItems = await run("items", [{ description: "פריט א" }, { description: "פריט ב" }], { dryRun: true });
  assert.deepEqual(status(dryItems), ["added", "added"]);
  assert.equal(await count("items", me.plantId), 0);
  assert.deepEqual((await raw(`select next_item from plant_counters where plant_id = $1`, [me.plantId]))[0]?.next_item, before.counter, "the GL counter did not move");
  const real = await run("customers", list);
  assert.deepEqual(status(real), status(dry));
  assert.deepEqual(real.map((o) => o.reason ?? ""), dry.map((o) => o.reason ?? ""));
});

// ---------------------------------------------------------------- מפעל אחר, תפקידים

test("another plant is never read or written: the same name, tax id, item code and die number there are untouched, and do not count as 'already there'", async () => {
  const a = await plant("מפעל א");
  await run("customers", [{ name: "לקוח משותף", taxId: "514000017", customerNo: "C-1", city: "חיפה" }]);
  await run("items", [{ code: "SHARED-1", description: "תיאור א" }]);
  await run("dies", [{ dot: "DOT222222", location: "A-1" }]);
  const b = await plant("מפעל ב"); // asUser של מפעל ב
  assert.notEqual(a.plantId, b.plantId);
  assert.deepEqual(status(await run("customers", [{ name: "לקוח משותף", taxId: "514000017", customerNo: "C-1", city: "אילת" }])), ["added"], "not 'already there': that one belongs to plant A");
  assert.deepEqual(status(await run("items", [{ code: "SHARED-1", description: "תיאור ב" }])), ["added"]);
  assert.deepEqual(status(await run("dies", [{ dot: "DOT222222", location: "B-1" }])), ["added"]);
  // עדכון במפעל ב לא נוגע במפעל א
  await run("customers", [{ name: "x", customerNo: "C-1", city: "חדרה" }], { update: true });
  await run("items", [{ code: "SHARED-1", description: "תיאור ב2" }], { update: true });
  await run("dies", [{ dot: "222222", location: "B-2" }], { update: true });
  const city = async (plantId: string) => (await raw(`select city from customers where plant_id = $1`, [plantId]))[0]!.city;
  assert.deepEqual([await city(a.plantId), await city(b.plantId)], ["חיפה", "חדרה"]);
  assert.equal((await raw(`select description from items where plant_id = $1`, [a.plantId]))[0]!.description, "תיאור א");
  assert.equal((await raw(`select location from dies where plant_id = $1`, [a.plantId]))[0]!.location, "A-1");
  assert.equal(await count("customers", a.plantId), 1);
  // פריט של לקוח ממפעל אחר לא נקשר
  asUser(a.owner);
  assert.match((await run("items", [{ description: "פריט", customer: "לקוח משותף" }]))[0]!.status, /added/);
  const cust = (await raw(`select c.plant_id from items i join customers c on c.id = i.customer_id where i.description = 'פריט'`))[0]!;
  assert.equal(cust.plant_id, a.plantId);
});

test("only the owner and the administrative manager may import: sales, production, print, prepress, a worker, and a screen-less call are refused; the screen is open to admin and owner only", async () => {
  const me = await plant();
  const admin = await manager(me.plantId, "אדמיניסטרציה", "admin");
  const sales = await manager(me.plantId, "מכירות", "sales");
  const production = await manager(me.plantId, "ייצור", "production");
  const print = await manager(me.plantId, "הדפסה", "print");
  const prepress = await manager(me.plantId, "קדם", "prepress");
  const worker = `di-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'עובד', $2, true)`, [worker, `${worker}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role) values ($1, $2, 'עובד', 'operator')`, [worker, me.plantId]);
  for (const kind of ["customers", "items", "dies"] as ImportKind[]) {
    for (const who of [sales, production, print, prepress, worker]) {
      asUser(who);
      fails(await api.importBatch({ kind, update: false, dryRun: false, paymentTerms: "מזומן", rows: rows(kind, [kind === "customers" ? { name: "לא יכנס" } : kind === "items" ? { description: "לא יכנס" } : { dot: "DOT1", location: "A" }]) }), /לא בתפקיד|שמורה למנהל/);
      fails(await api.importBatch({ kind, update: false, dryRun: true, paymentTerms: "", rows: [] }), /לא בתפקיד|שמורה למנהל/);
    }
    asUser(admin);
    must(await api.importBatch({ kind, update: false, dryRun: true, paymentTerms: "", rows: [] }));
    asUser(me.owner);
    must(await api.importBatch({ kind, update: false, dryRun: true, paymentTerms: "", rows: [] }));
  }
  assert.equal(await count("customers", me.plantId), 0);
  const who = (roles: string[]) => ({ role: "manager" as const, roles: roles as never });
  assert.equal(canOpen(who(["owner"]), "/setup/import"), true);
  assert.equal(canOpen(who(["admin"]), "/setup/import"), true);
  for (const r of ["sales", "production", "print", "prepress"]) assert.equal(canOpen(who([r]), "/setup/import"), false, r);
  assert.equal(canOpen({ role: "operator" }, "/setup/import"), false);
  // חבילה גדולה מדי נדחית
  asUser(me.owner);
  await assert.rejects(api.importBatch({ kind: "dies", update: false, dryRun: true, paymentTerms: "", rows: rows("dies", Array.from({ length: BATCH + 1 }, (_, i) => ({ dot: `DOT${i + 1}`, location: "A" }))) }), /עד 500/);
  // ח.פ. קצר מדי — שורה שגויה שהשרת לא נוגע בה (גם אם הדפדפן לא עצר אותה)
  assert.equal((await run("customers", [{ name: "קצר", taxId: "123" }]))[0]!.reason, "ערך שגוי בשורה");
});

// ---------------------------------------------------------------- כללי הקובץ (דפדפן)

test("columns are found by their heading in Hebrew or English, the plant's remembered choice wins, one column serves one field", () => {
  const he = ["שם לקוח", "ח.פ.", "מס׳ לקוח", "עיר", "טלפון", "תנאי תשלום", "עמודה אחרת"];
  const m = autoMap("customers", he);
  assert.deepEqual([m.name, m.taxId, m.customerNo, m.city, m.phone, m.paymentTerms, m.email], [0, 1, 2, 3, 4, 5, -1]);
  const en = autoMap("items", ["Item Code", "Item Description", "Customer", "Customer SKU", "Barcode"]);
  assert.deepEqual([en.code, en.description, en.customer, en.customerCode, en.barcode], [0, 1, 2, 3, 4]);
  // מה שנבחר ושמור במפעל גובר על הניחוש
  const remembered = autoMap("dies", ["מספר", "איפה", "מיקום"], { dot: "מספר", location: "איפה" });
  assert.deepEqual([remembered.dot, remembered.location], [0, 1]);
  assert.deepEqual(unmappedRequired("dies", { dot: 0, location: -1 }).map((f) => f.key), ["location"]);
  assert.deepEqual(unmappedRequired("customers", autoMap("customers", ["name"])), []);
});

test("row checks: required, bad number / date, duplicates in the file (the first row stays, the rest point at it)", () => {
  assert.deepEqual(rowProblem("customers", cleanRecord("customers", { name: "" })), { code: "missing", field: "name" });
  assert.deepEqual(rowProblem("customers", cleanRecord("customers", { name: "א", taxId: "12ab" })), { code: "number", field: "taxId" });
  assert.equal(rowProblem("customers", cleanRecord("customers", { name: "א", taxId: "514-000-018" })), null, "a tax id with separators is read as digits");
  assert.equal(rowProblem("customers", cleanRecord("customers", { name: "Foreign", taxId: "GB123", foreign: "yes" })), null, "a foreign customer's id is not checked");
  assert.deepEqual(rowProblem("dies", cleanRecord("dies", { dot: "אבג", location: "A" })), { code: "number", field: "dot" });
  assert.deepEqual(rowProblem("dies", cleanRecord("dies", { dot: "DOT1", location: "A", arrivedOn: "אתמול" })), { code: "date", field: "arrivedOn" });
  assert.deepEqual(rowProblem("dies", cleanRecord("dies", { dot: "DOT1", location: "A", strip: "אולי" })), { code: "yesno", field: "strip" });
  assert.equal(cleanDate("08/12/2026"), "2026-12-08");
  assert.equal(cleanDate("8.12.26"), "2026-12-08");
  assert.equal(cleanDate("46364"), "2026-12-08", "an Excel serial date");
  assert.equal(cleanDate("31/02/2026"), "");
  const dup = fileChecks("customers", [
    { name: "א", taxId: "514000017" },
    { name: "ב", taxId: "514000017" },
    { name: "א" },
    { name: "ג" },
  ].map((r) => cleanRecord("customers", r)));
  assert.deepEqual(dup, [null, { code: "dup", of: 2, by: "tax" }, { code: "dup", of: 2, by: "name" }, null]);
  const dies = fileChecks("dies", [{ dot: "DOT163005", location: "A" }, { dot: "Dot 163005", location: "B" }, { dot: "MY163005", location: "C" }].map((r) => cleanRecord("dies", r)));
  assert.equal(dies[1]!.code, "dup", "the same die in another spelling");
  const items = fileChecks("items", [{ code: "PAC-1", description: "א" }, { code: "pac 1", description: "ב" }, { description: "ג", customer: "ל" }, { description: "ג ", customer: "ל" }].map((r) => cleanRecord("items", r)));
  assert.deepEqual(items.map((p) => p?.code ?? null), [null, "dup", null, "dup"]);
  assert.equal(MAX_ROWS, 20_000);
  assert.equal(BATCH, 500);
});

test("files out: the template is the column names with a BOM, cells that Excel would run as a formula are quoted, the error file keeps the row's own cells with the reason", () => {
  const csv = templateCsv("dies", (k) => k);
  assert.ok(csv.startsWith("﻿imp.f.dDot,imp.f.dLocation"));
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  assert.equal(csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(csvCell("+972-4-1234567"), "+972-4-1234567", "a phone number is left as it is");
  const err = errorsCsv(["שם", "עיר"], [{ n: 7, cells: ["א", "חיפה"], reason: "כבר קיים" }], { row: "שורה", reason: "סיבה" });
  assert.equal(err, "﻿שורה,סיבה,שם,עיר\r\n7,כבר קיים,א,חיפה\r\n");
  assert.deepEqual(recordOf("items", ["GL-1", "תיאור", "x"], { code: 0, description: 1, customer: -1 }).code, "GL-1");
});

test("the shared xlsx reader still reads a workbook on the server, and lists the entries the browser inflates", () => {
  const xlsx = makeXlsx("לקוחות", [["שם לקוח", "ח.פ."], ["יקב א", "514000017"], ["", "7"]]);
  assert.deepEqual(zipEntries(xlsx).map((e) => e.name), ["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/worksheets/sheet1.xml"]);
  const book = readXlsx(xlsx);
  assert.deepEqual(book["לקוחות"]!.map((r) => r.c), [["שם לקוח", "ח.פ."], ["יקב א", "514000017"], ["", "7"]]);
});


test("the browser reader: quoted CSV with a line break inside a cell, semicolons, a pasted Excel table, a Windows-1255 file, an xlsx; empty and too-long files are refused by name", async () => {
  assert.deepEqual(await parseDelimited('שם,עיר\r\n"בית, א",חיפה\r\n"שורה\nכפולה",""\r\n\r\n'), [["שם", "עיר"], ["בית, א", "חיפה"], ["שורה\nכפולה", ""]]);
  assert.deepEqual(await parseDelimited("a;b\n1;2"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(await parseDelimited("\uFEFFשם\tעיר\nיקב\tחיפה"), [["שם", "עיר"], ["יקב", "חיפה"]], "tabs from a paste, and the BOM goes");
  const win1255 = Uint8Array.from([0xf9, 0xe3, 0xe3]); // שדד? the bytes are not UTF-8, so the file is read as Windows-1255
  assert.equal(decodeText(win1255.buffer), new TextDecoder("windows-1255").decode(win1255));
  assert.equal(decodeText(new TextEncoder().encode("שלום").buffer as ArrayBuffer), "שלום");
  const xlsx = makeXlsx("גיליון1", [["שם לקוח", "ח.פ."], ["יקב א", "514000017"], ["יקב ב", "7"]]);
  const book = await parseXlsx(xlsx.buffer.slice(xlsx.byteOffset, xlsx.byteOffset + xlsx.byteLength) as ArrayBuffer);
  assert.deepEqual([book.sheet, book.sheets], ["גיליון1", ["גיליון1"]]);
  const table = tableOf(book.sheet, book.sheets, book.rows);
  assert.deepEqual(table.headers, ["שם לקוח", "ח.פ."]);
  assert.deepEqual(table.rows, [["יקב א", "514000017"], ["יקב ב", "7"]]);
  const pasted = await parsePasted("שם\tעיר\nא\tחיפה");
  assert.deepEqual(pasted.rows, [["א", "חיפה"]]);
  await assert.rejects(parsePasted("   "), (e: unknown) => e instanceof ParseError && e.code === "empty");
  await assert.rejects(parsePasted("שם\n"), (e: unknown) => e instanceof ParseError && e.code === "empty", "headings and no rows");
  const long = ["שם", ...Array.from({ length: MAX_ROWS + 1 }, (_, i) => `n${i}`)].join("\n");
  await assert.rejects(parsePasted(long), (e: unknown) => e instanceof ParseError && e.code === "tooMany");
  const exact = await parsePasted(["שם", ...Array.from({ length: MAX_ROWS }, (_, i) => `n${i}`)].join("\n"));
  assert.equal(exact.rows.length, MAX_ROWS, "exactly 20,000 rows is allowed");
  await assert.rejects(parseXlsx(new TextEncoder().encode("not a zip at all, just text padding padding").buffer as ArrayBuffer), (e: unknown) => e instanceof ParseError && e.code === "notXlsx");
});

test("importRows (the server entry for rows that did not come from a file, CTO 9.12): shaped by a mapping, 600 rows in two batches, the source comes back, same checks, admin / owner only", async () => {
  const me = await plant();
  const hash = Array.from({ length: 600 }, (_, i) => ({ "שם חשבון": `לקוח חשבשבת ${i}`, "מס חשבון": `H${i}`, "ח.פ": i === 5 ? "12345" : "", עיר: "חיפה" }));
  const res = must(await api.importRows({ kind: "customers", source: "hashavshevet", rows: hash, mapping: { name: "שם חשבון", customerNo: "מס חשבון", taxId: "ח.פ", city: "עיר" }, paymentTerms: "מזומן" }));
  assert.equal(res.source, "hashavshevet");
  assert.deepEqual([res.added, res.updated, res.skipped], [599, 0, 1]);
  assert.match(res.outcomes[5]!.reason!, /ח\.פ|ספרת/);
  assert.equal(await count("customers", me.plantId), 599);
  assert.equal((await raw(`select customer_no from customers where plant_id = $1 and name = 'לקוח חשבשבת 7'`, [me.plantId]))[0]!.customer_no, "H7");
  // rows already in the target shape need no mapping; a check run writes nothing; a second run is "already there"
  const again = must(await api.importRows({ kind: "items", source: "file", rows: [{ code: "H-1", description: "פריט" }, { description: "בלי מק״ט" }], dryRun: true }));
  assert.deepEqual([again.source, again.added, await count("items", me.plantId)], ["file", 2, 0]);
  const dup = must(await api.importRows({ kind: "customers", source: "hashavshevet", rows: hash.slice(0, 3), mapping: { name: "שם חשבון" } }));
  assert.deepEqual([dup.added, dup.skipped], [0, 3]);
  const sales = await manager(me.plantId, "מכירות", "sales");
  asUser(sales);
  fails(await api.importRows({ kind: "items", source: "file", rows: [] }), /לא בתפקיד/);
  asUser(me.owner);
  await assert.rejects(api.importRows({ kind: "items", source: "other" as never, rows: [] }), /מקור/);
});

test("the fixed Hashavshevet mapping is used when the caller passes none", async () => {
  const me = await plant();
  const res = must(await api.importRows({ kind: "items", source: "hashavshevet", rows: [{ key: "HS-1", name: "פריט חשבשבת", alterNum: "DOT163005", price: "5" }] }));
  assert.deepEqual([res.added, res.skipped], [1, 0]);
  assert.deepEqual((await raw(`select item_code, description, dot from items where plant_id = $1`, [me.plantId]))[0], { item_code: "HS-1", description: "פריט חשבשבת", dot: "DOT163005" });
});
