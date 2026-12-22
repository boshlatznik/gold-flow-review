// קליטת לקוח חדש (בעלים 25.10.2026): דף עם פרטים מלאים, איתור אוטומטי ברשם החברות והשותפויות, ספרת ביקורת לעוסק,
// אזהרה על לקוח שכבר קיים (אותו ח.פ. / שם דומה), ושמירה של כרטיס מלא. הרשם — fetch מדומה, בלי רשת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { customerNameKey, intakeProblem, safeBack, sameCustomer, validIsraeliId, type IntakeCard } from "@/lib/mes/rules/customer-intake";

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
  const uid = `ci-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return { ...must(await api.bootstrap({ plantName: "מפעל קליטה" })), owner: uid };
}

async function manager(plantId: string, name: string, roles: string) {
  const uid = `ci-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'manager', $4)`, [uid, plantId, name, roles]);
  return uid;
}

const blank: IntakeCard = {
  name: "",
  taxId: "",
  customerNo: "",
  address: "",
  city: "",
  phone: "",
  email: "",
  contacts: [],
  paymentTerms: "",
  agentUserId: "",
  docLang: "",
  foreign: false,
  currency: "",
  incoterms: "",
  hsCode: "",
  ship: { address: "", hours: "", needsCoord: false, coordHours: 0 },
};

/** הרשם המדומה: שורות חברות ושותפויות כמו ב־data.gov.il */
function registry(seen: string[] = []) {
  const companies = [
    { "מספר חברה": 510000003, "שם חברה": "לקוח יב בע\"מ", "שם באנגלית": "1848 WINERY LTD", "סטטוס חברה": "פעילה", "שם עיר": "בנימינה", "שם רחוב": "דרך היין", "מספר בית": "4" },
    { "מספר חברה": 510000011, "שם חברה": "לקוח יב שיווק בע\"מ", "שם באנגלית": "", "סטטוס חברה": "מחוקה", "שם עיר": "חיפה", "שם רחוב": "", "מספר בית": "" },
    { "מספר חברה": 510000029, "שם חברה": "אות הזהב תעשיות בע\"מ", "שם באנגלית": "", "סטטוס חברה": "פעילה", "שם עיר": "", "שם רחוב": "", "מספר בית": "" },
  ];
  const partnerships = [{ "מספר שותפות": 550000004, "שם שותפות": "לקוח יב שותפות", "שם באנגלית": "", "סטטוס תאגיד": "פעילה", "ישוב": "זכרון יעקב", "רחוב": "המייסדים", "מספר בית": "1", "ת.ד": "" }];
  return (async (input: string | URL) => {
    const url = new URL(String(input));
    seen.push(url.toString());
    const partnership = url.searchParams.get("resource_id") === "139aa193-fabb-4f6b-a71b-0bb40fd73eb2";
    const filters = url.searchParams.get("filters");
    let records: object[] = [];
    if (filters) {
      const f = JSON.parse(filters) as Record<string, number>;
      records = partnership ? partnerships.filter((p) => p["מספר שותפות"] === f["מספר שותפות"]) : companies.filter((c) => c["מספר חברה"] === f["מספר חברה"]);
    } else {
      const q = url.searchParams.get("q") ?? "";
      records = partnership ? partnerships.filter((p) => p["שם שותפות"].includes(q)) : companies.filter((c) => c["שם חברה"].includes(q) || c["שם חברה"].includes(q.split(" ")[0]!));
    }
    return new Response(JSON.stringify({ success: true, result: { records } }), { status: 200 });
  }) as typeof fetch;
}

test("intake rules: check digit, name key, same customer, what is missing, back path", () => {
  assert.equal(validIsraeliId("123456782"), true);
  assert.equal(validIsraeliId("123456789"), false);
  assert.equal(validIsraeliId("51-000000-3"), true, "dashes are ignored");
  assert.equal(validIsraeliId("18"), true, "a short number is padded with zeros");
  assert.equal(validIsraeliId("1234567890"), false, "more than 9 digits");
  assert.equal(customerNameKey("לקוח יב בע״מ"), customerNameKey("יקב-1848"));
  assert.equal(customerNameKey("Globe Pack Ltd."), "globepack");
  assert.equal(sameCustomer({ name: "x", taxId: "51-000000-3" }, { name: "y", taxId: "510000003" }), "taxId");
  assert.equal(sameCustomer({ name: "לקוח יב בע\"מ", taxId: "" }, { name: "לקוח יב", taxId: "" }), "name");
  assert.equal(sameCustomer({ name: "גלובל", taxId: "" }, { name: "גלובל פק", taxId: "" }), "name", "one name inside the other");
  assert.equal(sameCustomer({ name: "אבג", taxId: "" }, { name: "אבגדה", taxId: "" }), "", "too short to say");
  assert.match(intakeProblem(blank), /חסר שם/);
  assert.match(intakeProblem({ ...blank, name: "א", taxId: "123456789" }), /ספרת הביקורת/);
  assert.match(intakeProblem({ ...blank, name: "א", taxId: "123456782" }), /תנאי תשלום/);
  assert.match(intakeProblem({ ...blank, name: "א", paymentTerms: "מזומן", email: "לא-מייל" }), /מייל למסמכים/);
  assert.match(intakeProblem({ ...blank, name: "א", paymentTerms: "מזומן", ship: { address: "", hours: "", needsCoord: true, coordHours: 0 } }), /כמה שעות/);
  assert.match(intakeProblem({ ...blank, name: "Acme", paymentTerms: "שוטף + 60", foreign: true, taxId: "DE123" }), /HS CODE/);
  assert.equal(intakeProblem({ ...blank, name: "Acme", paymentTerms: "שוטף + 60", foreign: true, taxId: "DE123", hsCode: "4819" }), "", "foreign: no Israeli check digit");
  assert.equal(safeBack("/quote?id=5"), "/quote?id=5");
  assert.equal(safeBack("//evil.example"), "");
  assert.equal(safeBack("https://evil.example"), "");
});

test("registry lookup: by company / partnership number, by name — active first, no duplicates, not us; no network — empty", async () => {
  await plant();
  const realFetch = globalThis.fetch;
  try {
    const seen: string[] = [];
    globalThis.fetch = registry(seen);
    const one = must(await api.registryLookup({ q: "51-000000-3" }));
    assert.equal(one.idValid, true);
    assert.deepEqual(
      one.hits.map((h) => [h.name, h.taxId, h.address, h.city, h.active]),
      [["לקוח יב בע\"מ", "510000003", "דרך היין 4", "בנימינה", true]],
    );
    const part = must(await api.registryLookup({ q: "550000004" }));
    assert.equal(part.hits[0]?.name, "לקוח יב שותפות");
    assert.ok(seen.some((u) => u.includes("139aa193")), "partnership numbers go to the partnerships registry");
    // מספר שלא ברשם: עוסק מורשה — רק ספרת הביקורת
    const person = must(await api.registryLookup({ q: "123456782" }));
    assert.deepEqual([person.hits.length, person.idValid], [0, true]);
    assert.equal(must(await api.registryLookup({ q: "123456789" })).idValid, false);
    // לפי שם: פעילה קודם, השותפות גם נמצאת, אנחנו לא
    const named = must(await api.registryLookup({ q: "לקוח יב" }));
    assert.equal(named.idValid, null);
    assert.equal(named.hits[0]?.taxId, "510000003");
    assert.ok(named.hits.some((h) => h.taxId === "550000004"));
    assert.ok(named.hits.some((h) => h.taxId === "510000011" && !h.active && h.status === "מחוקה"));
    assert.equal(new Set(named.hits.map((h) => h.taxId)).size, named.hits.length);
    assert.equal(must(await api.registryLookup({ q: "אות הזהב" })).hits.length, 0);
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    assert.deepEqual(must(await api.registryLookup({ q: "לקוח יב" })).hits, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("new customer: full card saved — contacts, payment terms, agent, first delivery place; no customer twice", async () => {
  const p = await plant();
  const agent = await manager(p.plantId, "דנה סוכנת", "sales");
  const clerk = await manager(p.plantId, "רון ייצור", "production");
  const card: IntakeCard = {
    ...blank,
    name: "לקוח יב בע\"מ",
    taxId: "51-000000-3",
    address: "דרך היין 4",
    city: "בנימינה",
    phone: "04-6000000",
    email: "office@winery.test",
    contacts: [
      { name: "מיכל", role: "רכש", phone: "050-1111111", email: "michal@winery.test" },
      { name: "", role: "", phone: "", email: "" },
      { name: "יוסי", role: "גרפיקה", phone: "", email: "" },
    ],
    paymentTerms: "שוטף + 60",
    agentUserId: agent,
    docLang: "he",
    ship: { address: "", hours: "7:00–14:00", needsCoord: true, coordHours: 24 },
  };
  fails(await api.createCustomer({ ...card, agentUserId: clerk }), /אינו מנהל מכירות/);
  fails(await api.createCustomer({ ...card, paymentTerms: "" }), /תנאי תשלום/);
  fails(await api.createCustomer({ ...card, taxId: "510000004" }), /ספרת הביקורת/);
  const made = must(await api.createCustomer(card));
  const row = (await raw(`select tax_id, contact, phone, email, payment_terms, agent_user_id, doc_lang, created_by from customers where id = $1`, [made.id]))[0] as Record<string, string>;
  assert.deepEqual(
    [row.tax_id, row.contact, row.phone, row.email, row.payment_terms, row.agent_user_id, row.doc_lang, row.created_by],
    ["510000003", "מיכל", "04-6000000", "office@winery.test", "שוטף + 60", agent, "he", p.owner],
  );
  const contacts = (await raw(`select name, role, phone, email from customer_contacts where plant_id = $1 and customer = $2 order by created_at, name`, [p.plantId, card.name])) as Record<string, string>[];
  assert.deepEqual(contacts.map((c) => [c.name, c.role, c.phone]).sort(), [["יוסי", "גרפיקה", ""], ["מיכל", "רכש", "050-1111111"]]);
  const sites = must(await api.customerSites({ id: made.id }));
  assert.deepEqual(
    sites?.locations.map((l) => [l.address, l.hours, l.needsCoord, l.coordHours, l.contactName]),
    [["דרך היין 4, בנימינה", "7:00–14:00", true, 24, "מיכל"]],
    "the first delivery place is the company address when none is given",
  );
  // כבר קיים: אותו שם, או אותו ח.פ. בשם אחר
  fails(await api.createCustomer(card), /כבר יש לקוח בשם/);
  fails(await api.createCustomer({ ...card, name: "וינרי 1848", taxId: "510000003" }), /כבר יש לקוח עם ח\.פ\. 510000003/);
  // לקוח חו״ל: מספר זר, בלי ספרת ביקורת; HS CODE חובה
  fails(await api.createCustomer({ ...card, name: "Acme GmbH", taxId: "DE811", foreign: true }), /HS CODE/);
  must(await api.createCustomer({ ...card, name: "Acme GmbH", taxId: "DE811", foreign: true, hsCode: "4819.10", currency: "EUR", incoterms: "FCA", contacts: [] }));
  const acme = (await raw(`select foreign_customer, currency, incoterms, hs_code from customers where plant_id = $1 and name = 'Acme GmbH'`, [p.plantId]))[0] as Record<string, unknown>;
  assert.deepEqual([acme.foreign_customer, acme.currency, acme.incoterms, acme.hs_code], [true, "EUR", "FCA", "4819.10"]);
});

test("edit a customer (owner 31.10: \"לחיצה על לקוח צריכה לתת אפשרות עריכה עם כל המידע שקיים בפתיחת חדש\"): the whole intake card comes back, is saved with the same rules, contacts are replaced, the first delivery place follows; the name stays; another customer's tax ID is refused", async () => {
  const p = await plant();
  const agent = await manager(p.plantId, "דנה סוכנת", "sales");
  const card: IntakeCard = {
    ...blank,
    name: "מאפיית הגליל בע\"מ",
    taxId: "51-000000-3",
    address: "רחוב הקמח 1",
    city: "כרמיאל",
    phone: "04-9000000",
    email: "office@bakery.test",
    contacts: [{ name: "אורי", role: "רכש", phone: "050-2222222", email: "uri@bakery.test" }],
    paymentTerms: "שוטף + 30",
    agentUserId: agent,
    docLang: "he",
    ship: { address: "", hours: "6:00–12:00", needsCoord: false, coordHours: 0 },
  };
  const made = must(await api.createCustomer(card));
  must(await api.createCustomer({ ...card, name: "לקוח אחר", taxId: "519000277", contacts: [] }));
  const view = must(await api.getCustomerIntake(made.id));
  assert.deepEqual(
    [view.name, view.taxId, view.address, view.city, view.phone, view.email, view.paymentTerms, view.agentUserId, view.docLang, view.contacts.map((c) => c.name), view.ship.hours],
    [card.name, "510000003", "רחוב הקמח 1", "כרמיאל", "04-9000000", "office@bakery.test", "שוטף + 30", agent, "he", ["אורי"], "6:00–12:00"],
  );
  // שמירה: אותם כללים כמו בקליטה; ח.פ. של לקוח אחר — לא
  fails(await api.updateCustomer({ ...view, id: made.id, paymentTerms: "" }), /תנאי תשלום/);
  fails(await api.updateCustomer({ ...view, id: made.id, taxId: "519000277" }), /כבר יש לקוח עם ח\.פ\. 519000277/);
  // a screen opened before the delivery-place tabs (no places): the first place follows ship
  const { places: _tabs, ...oldScreen } = view;
  must(
    await api.updateCustomer({
      ...oldScreen,
      id: made.id,
      name: "שם אחר",
      city: "עכו",
      paymentTerms: "שוטף + 60",
      contacts: [
        { name: "שירה", role: "הנה״ח", phone: "", email: "shira@bakery.test" },
        { name: "אורי", role: "רכש", phone: "050-3333333", email: "uri@bakery.test" },
      ],
      ship: { address: "מחסן צפון, כרמיאל", hours: "7:00–13:00", needsCoord: true, coordHours: 12 },
    }),
  );
  const after = must(await api.getCustomerIntake(made.id));
  assert.equal(after.name, card.name, "the name stays — orders and quotes are linked to it");
  assert.deepEqual([after.city, after.paymentTerms, after.contacts.map((c) => `${c.name}:${c.phone}`).sort()], ["עכו", "שוטף + 60", ["אורי:050-3333333", "שירה:"]]);
  const sites = must(await api.customerSites({ id: made.id }));
  assert.deepEqual(sites?.locations.map((l) => [l.address, l.hours, l.needsCoord, l.coordHours]), [["מחסן צפון, כרמיאל", "7:00–13:00", true, 12]]);
});

test("the Hashavshevet customer number is never typed (owner 1.11: \"לא ניתן יהיה לשנות את מספרו - זה שדה שנמשך אוטומטית\"): a new customer starts without one, editing does not change it, saving from the order screen does not write it; only Hashavshevet fills it, and it stays", async () => {
  const p = await plant();
  const card: IntakeCard = { ...blank, name: 'נגריית הצפון בע"מ', customerNo: "99999", address: "התעשייה 3", city: "צפת", paymentTerms: "שוטף + 30", contacts: [{ name: "רון", role: "", phone: "050-1111111", email: "" }] };
  const made = must(await api.createCustomer(card));
  const noOf = async () => ((await raw(`select customer_no from customers where id = $1`, [made.id]))[0] as { customer_no: string }).customer_no;
  assert.equal(await noOf(), "", "a typed number is not saved — it comes from Hashavshevet");
  // החשבשבת מילאה (משיכה / הסנכרון בייצוא התעודה)
  await raw(`update customers set customer_no = '10777' where id = $1`, [made.id]);
  const view = must(await api.getCustomerIntake(made.id));
  must(await api.updateCustomer({ ...view, id: made.id, customerNo: "12345" }));
  assert.equal(await noOf(), "10777", "editing the card keeps Hashavshevet's number");
  must(await api.saveCustomer({ customer: card.name, customerNo: "55555", taxId: "", contact: "", phone: "", email: "", address: "התעשייה 3", city: "צפת" }));
  assert.equal(await noOf(), "10777", "the order screen's number does not overwrite it");
  must(await api.saveCustomer({ customer: "לקוח מההזמנה", customerNo: "55555", taxId: "", contact: "", phone: "", email: "", address: "", city: "" }));
  assert.equal(((await raw(`select customer_no from customers where plant_id = $1 and name = 'לקוח מההזמנה'`, [p.plantId]))[0] as { customer_no: string }).customer_no, "", "a customer opened from an order starts without one");
});

test("matches: same tax ID or similar name, with orders; a sales manager opens customers on himself and sees others' as not his", async () => {
  const p = await plant();
  await raw(`insert into customers (id, plant_id, name, tax_id, city) values ($1, $2, 'לקוח יב', '510000003', 'בנימינה'), ($3, $2, 'קרטוני הצפון', '', 'חיפה')`, [crypto.randomUUID(), p.plantId, crypto.randomUUID()]);
  must(await api.createPurchaseOrder({ customer: "לקוח יב", orderNo: `PO-${crypto.randomUUID().slice(0, 6)}`, dueDate: "2026-12-01", lines: [{ itemCode: "W-1", description: "מארז", qty: 100 }] }));
  // הזמנה בלי ח.פ. / עיר — לא מוחקת אותם מהכרטיס (אחרת גם האזהרה על אותו ח.פ. נעלמת)
  const kept = (await raw(`select tax_id, city from customers where plant_id = $1 and name = 'לקוח יב'`, [p.plantId]))[0] as { tax_id: string; city: string };
  assert.deepEqual([kept.tax_id, kept.city], ["510000003", "בנימינה"]);
  const byId = must(await api.findCustomerMatches({ name: "שם אחר לגמרי", taxId: "51-000000-3" }));
  assert.deepEqual(byId.map((m) => [m.name, m.reason, m.orders]), [["לקוח יב", "taxId", 1]]);
  assert.ok(byId[0]!.lastOrder, "the last order date shows");
  const byName = must(await api.findCustomerMatches({ name: "לקוח יב בע\"מ", taxId: "" }));
  assert.deepEqual(byName.map((m) => [m.name, m.reason]), [["לקוח יב", "name"]]);
  assert.deepEqual(must(await api.findCustomerMatches({ name: "מאפיית השרון", taxId: "" })), []);
  // מנהל מכירות: הלקוח שפתח נרשם עליו; לקוח של אחר מוצג כ"לא שלך"
  const sales = await manager(p.plantId, "אבי מכירות", "sales");
  asUser(sales);
  const mine = must(await api.createCustomer({ ...blank, name: "מאפיית השרון", paymentTerms: "מזומן", agentUserId: p.owner }));
  const row = (await raw(`select agent_user_id from customers where id = $1`, [mine.id]))[0] as { agent_user_id: string };
  assert.equal(row.agent_user_id, sales, "a sales manager is always the agent of a customer he opens");
  const seen = must(await api.findCustomerMatches({ name: "לקוח יב", taxId: "" }));
  assert.equal(seen[0]?.mine, false);
  assert.equal(must(await api.findCustomerMatches({ name: "מאפיית השרון", taxId: "" }))[0]?.mine, true);
  // תפקיד בלי מכירות / אדמיניסטרציה — אין קליטה
  asUser(await manager(p.plantId, "רון ייצור", "production"));
  fails(await api.createCustomer({ ...blank, name: "עוד לקוח", paymentTerms: "מזומן" }), /לא בתפקיד שלך/);
});

test("auto mail on the customer edit page (owner 16.11: \"לכל הלקוחות צריכה להיות האפשרות, אם מדליקים נפתחת תיבה להוספת כתובת מייל\"): on without an email is refused, with one it passes", async () => {
  const { intakeProblem } = await import("@/lib/mes/rules/customer-intake");
  const base = { name: "לקוח", taxId: "", customerNo: "", address: "", city: "", phone: "", email: "", contacts: [], paymentTerms: "שוטף + 30", agentUserId: "", docLang: "", foreign: false, currency: "", incoterms: "", hsCode: "", ship: { label: "", address: "", contactName: "", contactPhone: "", hours: "", needsCoord: false, coordHours: 0, customerDoc: false } } as never;
  assert.match(intakeProblem({ ...(base as object), autoMail: true, noteEmails: "" } as never), /שליחה אוטומטית: חסר מייל/);
  assert.equal(intakeProblem({ ...(base as object), autoMail: true, noteEmails: "a@b.test" } as never), "");
});

test("delivery places as tabs on the customer card (the owner 15.12: \"טאבים נוספים לכתובות אספקה נוספות - הוספת כתובת נוספת למשלוחים\"): every place comes back, added / renamed / made default / deleted with one save; ids and map positions stay; a save without tabs (import) keeps the extra places", async () => {
  const p = await plant();
  const place = (o: Partial<NonNullable<IntakeCard["places"]>[number]>) => ({ id: "", label: "", address: "", contactName: "", contactPhone: "", hours: "", needsCoord: false, coordHours: 0, customerDoc: false, ...o });
  const card: IntakeCard = {
    ...blank,
    name: "מחסני הדרום בע\"מ",
    address: "דרך ימית 14",
    city: "מעלה אדומים",
    paymentTerms: "שוטף + 30",
    contacts: [{ name: "אבי", role: "", phone: "050-1000000", email: "" }],
    places: [place({ hours: "7:00–14:00" }), place({ label: "מחסן אשדוד", address: "הנמל 12, אשדוד", contactName: "יוסי", contactPhone: "050-2222222", needsCoord: true, coordHours: 24, unloadEquipment: "forklift" })],
  };
  // בדיקות הטופס: תיאום בלי שעות, מקום בלי כתובת, יותר מ־9
  assert.match(intakeProblem({ ...card, places: [place({}), place({ address: "א", needsCoord: true })] }), /נדרש תיאום/);
  assert.match(intakeProblem({ ...card, places: [place({}), place({ label: "סניף" })] }), /„סניף” חסרה כתובת/);
  assert.match(intakeProblem({ ...card, places: Array.from({ length: 10 }, (_, i) => place({ address: `רחוב ${i}` })) }), /עד 9 מקומות/);
  assert.equal(intakeProblem(card), "");

  const made = must(await api.createCustomer(card));
  const view = must(await api.getCustomerIntake(made.id));
  assert.deepEqual(
    view.places?.map((l) => [l.label, l.address, l.contactName, l.hours, l.needsCoord, l.coordHours, l.unloadEquipment]),
    [
      ["ראשי", "דרך ימית 14, מעלה אדומים", "אבי", "7:00–14:00", false, 0, "unknown"],
      ["מחסן אשדוד", "הנמל 12, אשדוד", "יוסי", "", true, 24, "forklift"],
    ],
    "an empty main tab is the company address with the first contact; the second tab is its own place",
  );
  const [main, ashdod] = view.places!;
  await raw(`update customer_ship_locations set lat = 31.8, lng = 34.6 where id = $1`, [ashdod!.id]);

  // הוספת טאב, שינוי שם בראשי, והפיכת אשדוד לברירת מחדל — בשמירה אחת
  must(await api.updateCustomer({ ...view, id: made.id, places: [ashdod!, { ...main!, label: "משרד" }, place({ label: "מפעל כרמיאל", address: "היוצרים 1, כרמיאל" })] }));
  const rows = (await raw(`select id, seq, label, address, lat from customer_ship_locations where customer_id = $1 order by seq`, [made.id])) as { id: string; seq: number; label: string; address: string; lat: number | null }[];
  assert.deepEqual(rows.map((r) => [r.seq, r.label]), [[1, "מחסן אשדוד"], [2, "משרד"], [3, "מפעל כרמיאל"]], "the default is first");
  assert.deepEqual([rows[0]!.id, rows[1]!.id, rows[0]!.lat], [ashdod!.id, main!.id, 31.8], "ids (notes point at them) and the map position stay");
  const sites = must(await api.customerSites({ id: made.id }));
  assert.equal(sites?.locations[0]?.address, "הנמל 12, אשדוד", "orders and notes pick from the same list, default first");

  // שמירה בלי טאבים (ייבוא / לשונית ישנה) — המקומות הנוספים נשארים
  const again = must(await api.getCustomerIntake(made.id));
  const { places: _skip, ...noTabs } = again;
  must(await api.updateCustomer({ ...noTabs, id: made.id }));
  assert.equal(((await raw(`select count(*)::int as n from customer_ship_locations where customer_id = $1`, [made.id]))[0] as { n: number }).n, 3);

  // מחיקת טאב
  must(await api.updateCustomer({ ...again, id: made.id, places: again.places!.filter((l) => l.label !== "משרד") }));
  const left = (await raw(`select label from customer_ship_locations where customer_id = $1 order by seq`, [made.id])) as { label: string }[];
  assert.deepEqual(left.map((r) => r.label), ["מחסן אשדוד", "מפעל כרמיאל"]);
});
