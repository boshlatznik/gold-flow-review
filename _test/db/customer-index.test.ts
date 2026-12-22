// פרטי לקוחות מאינדקס חשבשבת (בעלים, 20.10.2026): האלפון (RTF) נקרא לפי עמודות, ולכל לקוח שנמצא בו (מ־1.11 — לא רק
// הפעילים ב־3 השנים האחרונות) משלימים רק שדות ריקים. האלפון כאן נבנה בבדיקה באותו מבנה של הייצוא מחשבשבת — לא הקובץ של המפעל.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as idx from "@/lib/mes/api/customer-index";
import { isCustomerAccount, parseHashIndexRtf } from "@/lib/mes/rules/hash-index";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** טקסט בקידוד של חשבשבת: כל תו \uN ואחריו תו החלופה (\'xx) */
const enc = (s: string) =>
  [...s]
    .map((ch) => {
      const n = ch.charCodeAt(0);
      const fb = n >= 0x05d0 && n <= 0x05ea ? (n - 0x05d0 + 0xe0).toString(16) : n < 128 ? n.toString(16).padStart(2, "0") : "3f";
      return `\\uc1\\u${n}\\'${fb}`;
    })
    .join("");
const STOP = { city: 1122, address: 3106, tax: 4466, phone: 6110, sort: 6903, key: 8660, name: 10360 } as const;
/** שורה: רק העמודות שיש בהן ערך מקבלות עצירת טאב — כמו בייצוא */
const row = (cells: Partial<Record<keyof typeof STOP, string>>) => {
  const cols = (Object.keys(STOP) as (keyof typeof STOP)[]).filter((k) => cells[k]);
  return `\\pard${cols.map((k) => `\\tqr\\tx${STOP[k]}`).join("")}\\f4\\fs20\t${cols.map((k) => enc(cells[k]!)).join("\t")}\\par\n`;
};
const RTF =
  `{\\rtf1\\ansi\\ansicpg1255{\\fonttbl {\\f0\\fnil\\charset177 Arial;}}` +
  row({ name: "אלפון לקוחות" }) +
  `\\pard\\tqr\\tx1122\\tqr\\tx3106\\tqr\\tx4466\\tqr\\tx6110\\tqr\\tx6903\\tqr\\tx8660\\tqr\\tx10360\\f4\\fs20\t${["עיר", "כתובת", "מס' ע.מורשה", "טלפון", "קוד", "מפתח חשבון", "שם החשבון"].map(enc).join("\t")}\\par\n` +
  row({ city: "חדרה", address: "רחוב משמר הים 26", tax: "40012783", sort: "100", key: "11913", name: 'קטן וטוב" - קרן ששון"' }) +
  row({ city: "כפר ידידיה", tax: "519000194", phone: "09-5550018", sort: "100", key: "12021", name: 'רם" ציוד לבעלי חיים"' }) +
  row({ city: "תל אביב", address: "ענתות 19", tax: "519000202", phone: ":חן עזרא-נייד", sort: "100", key: "11518", name: 'לקוח כא בע"מ' }) +
  row({ city: "חיפה", address: "הנמל 1", sort: "100", key: "11999", name: "לקוח ותיק" }) +
  row({ sort: "200", key: "20100", name: "* * ספקים  א * *" }) +
  row({ city: "נתניה", address: "הספק 5", tax: "512345678", phone: "09-1111111", sort: "200", key: "22219", name: "ספק נייר" }) +
  "}";

async function plant() {
  const uid = `ci-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל אלפון" }));
}
async function customer(plantId: string, name: string, o: Record<string, string> = {}) {
  const id = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, customer_no, tax_id, phone, address, city) values ($1, $2, $3, $4, $5, $6, $7, $8)`, [id, plantId, name, o.customerNo ?? "", o.taxId ?? "", o.phone ?? "", o.address ?? "", o.city ?? ""]);
  return id;
}
async function order(plantId: string, customer: string, due: string) {
  const n = crypto.randomUUID().slice(0, 8);
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, created_at) values ($1, $2, $3, $3, $4, 'X1', 'פריט', 1, 1, 1, $5, 't', $5::date)`,
    [n, plantId, `J${n}`, customer, due],
  );
}
const b64 = Buffer.from(RTF, "latin1").toString("base64");

test("the Hashavshevet customer index (RTF): columns by tab stop — an empty column has no tab; group titles and suppliers are not customer cards; Hebrew from \\uN", () => {
  const all = parseHashIndexRtf(RTF);
  assert.deepEqual(all.map((a) => a.key), ["11913", "12021", "11518", "11999", "22219"]);
  const cust = all.filter(isCustomerAccount);
  assert.equal(cust.length, 4);
  assert.deepEqual(cust[1], { key: "12021", name: 'רם" ציוד לבעלי חיים"', sort: "100", city: "כפר ידידיה", address: "", taxId: "519000194", phone: "09-5550018" });
  assert.deepEqual([cust[0]!.address, cust[0]!.phone, cust[0]!.taxId], ["רחוב משמר הים 26", "", "40012783"]);
});

test("every customer found in the index gets only its empty fields (by customer no., VAT no. or the same name) — also one without activity in the last 3 years (owner 1.11, א. לקוח כב: on 20.10 only one year of the old system was here); the active come first; what is already there stays, a different value is shown; a phone that is a note is left alone", async () => {
  const me = await plant();
  const p = me.plantId;
  const recent = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const old = new Date(Date.now() - 4 * 365 * 864e5).toISOString().slice(0, 10);
  const byKey = await customer(p, "קטן וטוב", { customerNo: "11913" });
  const byTax = await customer(p, "רם ציוד", { taxId: "519000194", phone: "04-0000000" });
  const byName = await customer(p, 'לקוח כא בע"מ');
  const oldOne = await customer(p, "לקוח ותיק");
  const idle = await customer(p, "לקוח חדש בלי פעילות", { customerNo: "12021" });
  await customer(p, "לא באלפון");
  for (const c of ["קטן וטוב", "רם ציוד", 'לקוח כא בע"מ', "לא באלפון"]) await order(p, c, recent);
  await order(p, "לקוח ותיק", old);

  const pv = must(await idx.previewCustomerIndex({ data: b64 } as never));
  assert.equal(pv.customerAccounts, 4);
  const by = Object.fromEntries(pv.rows.map((r) => [r.name, r]));
  assert.deepEqual(Object.keys(by).sort(), ["לקוח חדש בלי פעילות", "לקוח ותיק", "לקוח כא בע\"מ", "קטן וטוב", "רם ציוד"].sort(), "everyone found — the old customer and the one without activity too");
  assert.deepEqual(pv.rows.map((r) => r.active), [true, true, true, false, false], "the active first");
  assert.deepEqual([by["לקוח ותיק"]!.how, by["לקוח ותיק"]!.fills], ["name", { customerNo: "11999", address: "הנמל 1", city: "חיפה" }]);
  assert.deepEqual([by["לקוח חדש בלי פעילות"]!.how, by["לקוח חדש בלי פעילות"]!.fills], ["key", { taxId: "519000194", phone: "09-5550018", city: "כפר ידידיה" }]);
  assert.deepEqual([by["קטן וטוב"]!.how, by["קטן וטוב"]!.fills], ["key", { taxId: "40012783", address: "רחוב משמר הים 26", city: "חדרה" }]);
  assert.deepEqual([by["רם ציוד"]!.how, by["רם ציוד"]!.fills, by["רם ציוד"]!.differs], ["tax", { customerNo: "12021", city: "כפר ידידיה" }, { phone: ["04-0000000", "09-5550018"] }]);
  assert.deepEqual([by['לקוח כא בע"מ']!.how, by['לקוח כא בע"מ']!.fills], ["name", { customerNo: "11518", taxId: "519000202", address: "ענתות 19", city: "תל אביב" }], "the phone column held a name, not a number");
  assert.deepEqual(pv.unmatchedActive.map((u) => u.name), ["לא באלפון"]);

  // meanwhile someone typed a city by hand: the update does not overwrite it
  await raw(`update customers set city = 'עפולה' where id = $1`, [byKey]);
  const done = must(await idx.applyCustomerIndex({ changes: pv.rows.map((r) => ({ id: r.id, fills: r.fills })) } as never));
  assert.deepEqual(done, { customers: 5, fields: 14 });
  const get = async (id: string) => (await raw(`select customer_no, tax_id, phone, address, city from customers where id = $1`, [id]))[0];
  assert.deepEqual(await get(byKey), { customer_no: "11913", tax_id: "40012783", phone: "", address: "רחוב משמר הים 26", city: "עפולה" });
  assert.deepEqual(await get(byTax), { customer_no: "12021", tax_id: "519000194", phone: "04-0000000", address: "", city: "כפר ידידיה" });
  assert.deepEqual(await get(byName), { customer_no: "11518", tax_id: "519000202", phone: "", address: "ענתות 19", city: "תל אביב" });
  assert.deepEqual(await get(oldOne), { customer_no: "11999", tax_id: "", phone: "", address: "הנמל 1", city: "חיפה" });
  assert.deepEqual(await get(idle), { customer_no: "12021", tax_id: "519000194", phone: "09-5550018", address: "", city: "כפר ידידיה" });
  // a second time: nothing left to fill
  assert.equal(must(await idx.previewCustomerIndex({ data: b64 } as never)).rows.filter((r) => Object.keys(r.fills).length).length, 0);
});

test("only the owner or the administrative manager; not an RTF — refused", async () => {
  await plant();
  const bad = await idx.previewCustomerIndex({ data: Buffer.from("hello").toString("base64") } as never);
  assert.ok(!bad.ok && /RTF/.test(bad.error));
  const email = `prod-${crypto.randomUUID().slice(0, 6)}@t.test`;
  must(await api.createOperator({ name: "מנהל ייצור", email, password: "12345678", role: "manager", roles: ["production"] } as never));
  const other = ((await raw(`select id from "user" where email = $1`, [email]))[0] as { id: string }).id;
  asUser(other);
  assert.equal((await idx.previewCustomerIndex({ data: b64 } as never)).ok, false);
  assert.equal((await idx.applyCustomerIndex({ changes: [] } as never)).ok, false);
});

// ── the file pulled from Hashavshevet's SQL (owner 1.11: "אתה תמשוך את כל מה שצריך מהחשבשבת בעצמך" · "כל פרטי הלקוח כולל הסוכן / ח.פ.")
const HASH_HEAD = ["AccountKey", "FullName", "SortGroup", "TaxFileNum", "Phone", "SPhone", "Fax", "EMail", "Address", "City", "Zip", "Country", "CreditTermsCode", "CreditTerms", "TermsMonth", "TermsDays", "Agent", "AgentName", "AgentActive", "LastDoc"];
/** כמו Export-Csv של PowerShell: BOM, מרכאות סביב כל שדה, CRLF */
const hashCsv = (rows: Record<string, string>[]) =>
  "﻿" + [HASH_HEAD, ...rows.map((r) => HASH_HEAD.map((h) => r[h] ?? ""))].map((cells) => cells.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\r\n") + "\r\n";

test("the Hashavshevet customers file: our own addresses are not the customer's email; 'שוטף + 60 יום' is 'שוטף + 60' and 'מזומן !' is 'מזומן'; the second phone (a note) is not read", async () => {
  const { customerEmails, hashTerms, parseHashCustomersCsv } = await import("@/lib/mes/rules/hash-customers");
  assert.equal(customerEmails("user57@example.com;user46@example.com;user26@example.com"), "", "only our addresses — no customer email");
  assert.equal(customerEmails("user58@example.com;user59@example.com;user46@example.com;user58@example.com"), "user58@example.com; user59@example.com");
  assert.equal(hashTerms("שוטף + 60 יום"), "שוטף + 60");
  assert.equal(hashTerms("מזומן !"), "מזומן");
  assert.equal(hashTerms("שוטף + 30 יום - צ'ק באספקה !"), "שוטף + 30 יום - צ'ק באספקה");
  assert.equal(hashTerms("Net 60 days"), "Net 60 days");
  const [mot] = parseHashCustomersCsv(
    hashCsv([{ AccountKey: "10186", FullName: 'א. לקוח כב בע"מ', SortGroup: "100", TaxFileNum: "519000210", Phone: "04-5550019", SPhone: "אורן-נייד: 058-0000008", EMail: "user57@example.com;user3@example.com", Address: "שד ההסתדרות 202", City: "חיפה", CreditTerms: "מזומן !", Agent: "10", AgentName: "סוכן ג", AgentActive: "1" }]),
  );
  assert.deepEqual(mot, { key: "10186", name: 'א. לקוח כב בע"מ', sort: "100", city: "חיפה", address: "שד ההסתדרות 202", taxId: "519000210", phone: "04-5550019", email: "", paymentTerms: "מזומן", agentNo: 10, agentName: "סוכן ג", agentActive: true });
  assert.throws(() => parseHashCustomersCsv('"AccountKey","Agent"\r\n"1","2"\r\n'), /CreditTerms/);
});

test("loading the file pulled from Hashavshevet (א. לקוח כב, owner 1.11): an empty card gets the company number, phone, address, city, email, payment terms and the Hashavshevet agent; the GOLD FLOW agent when the name fits one sales manager; what is filled stays; a second load has nothing left", async () => {
  const me = await plant();
  const p = me.plantId;
  const agentb = `ci-l-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכנת ב', $2, true)`, [agentb, `${agentb}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'סוכנת ב', 'manager', 'sales')`, [agentb, p]);
  const mot = await customer(p, 'א. לקוח כב בע"מ');
  const kept = await customer(p, "לקוח עם תנאים", { customerNo: "10500" });
  // סוכן שעזב (לא פעיל בחשבשבת) — לא נרשם, כמו בשיוך 30.10 (1.11: 202 מ־218 בתצוגה באתר)
  const gone = await customer(p, "לקוח של סוכנת שעזבה", { customerNo: "10600" });
  await raw(`update customers set payment_terms = 'שוטף + 30', email = 'user60@example.com' where id = $1`, [kept]);
  const csv = hashCsv([
    { AccountKey: "10186", FullName: 'א. לקוח כב בע"מ', SortGroup: "100", TaxFileNum: "519000210", Phone: "04-5550019", EMail: "user57@example.com", Address: "שד ההסתדרות 202", City: "חיפה", CreditTerms: "מזומן !", Agent: "10", AgentName: "סוכן ג", AgentActive: "1" },
    { AccountKey: "10500", FullName: "לקוח עם תנאים בע\"מ", SortGroup: "100", TaxFileNum: "512345674", Phone: "03-5555555", EMail: "user61@example.com;user46@example.com", City: "תל אביב", CreditTerms: "שוטף + 90 יום", Agent: "8", AgentName: "סוכנת ב", AgentActive: "1" },
    { AccountKey: "10600", FullName: "לקוח של סוכנת שעזבה", SortGroup: "100", City: "חדרה", CreditTerms: "שוטף + 30 יום", Agent: "2", AgentName: "סוכנת ד", AgentActive: "0" },
  ]);
  const data = Buffer.from(csv, "utf8").toString("base64");
  const pv = must(await idx.previewCustomerIndex({ data } as never));
  const by = Object.fromEntries(pv.rows.map((r) => [r.name, r]));
  assert.deepEqual(by['א. לקוח כב בע"מ']!.fills, { customerNo: "10186", taxId: "519000210", phone: "04-5550019", address: "שד ההסתדרות 202", city: "חיפה", paymentTerms: "מזומן" }, "no email: only our own address was on the card");
  assert.deepEqual(by['א. לקוח כב בע"מ']!.agent, { no: 10, name: "סוכן ג", userId: "", userName: "" }, "Hashavshevet agent; no GOLD FLOW user named אורן");
  assert.deepEqual(by["לקוח עם תנאים"]!.fills, { taxId: "512345674", phone: "03-5555555", city: "תל אביב" });
  assert.deepEqual(by["לקוח עם תנאים"]!.differs, { email: ["user60@example.com", "user61@example.com"], paymentTerms: ["שוטף + 30", "שוטף + 90"] }, "different values are shown, not written");
  assert.deepEqual(by["לקוח עם תנאים"]!.agent, { no: 8, name: "סוכנת ב", userId: agentb, userName: "סוכנת ב" });
  assert.deepEqual([by["לקוח של סוכנת שעזבה"]!.fills, by["לקוח של סוכנת שעזבה"]!.agent], [{ city: "חדרה", paymentTerms: "שוטף + 30" }, null], "an inactive agent is not written");

  const done = must(await idx.applyCustomerIndex({ changes: pv.rows.map((r) => ({ id: r.id, fills: r.fills, agent: r.agent ?? undefined })) } as never));
  // מוטי: 6 שדות + סוכן חשבשבת; השני: 3 שדות + סוכן חשבשבת + סוכן GOLD FLOW; השלישי: 2 שדות, בלי סוכן
  assert.deepEqual(done, { customers: 3, fields: 14 });
  assert.equal(((await raw(`select hash_agent_no from customers where id = $1`, [gone]))[0] as { hash_agent_no: number | null }).hash_agent_no, null);
  const get = async (id: string) => (await raw(`select customer_no, tax_id, phone, address, city, email, payment_terms, hash_agent_no, hash_agent_name, agent_user_id from customers where id = $1`, [id]))[0];
  assert.deepEqual(await get(mot), { customer_no: "10186", tax_id: "519000210", phone: "04-5550019", address: "שד ההסתדרות 202", city: "חיפה", email: "", payment_terms: "מזומן", hash_agent_no: 10, hash_agent_name: "סוכן ג", agent_user_id: null });
  assert.deepEqual(await get(kept), { customer_no: "10500", tax_id: "512345674", phone: "03-5555555", address: "", city: "תל אביב", email: "user60@example.com", payment_terms: "שוטף + 30", hash_agent_no: 8, hash_agent_name: "סוכנת ב", agent_user_id: agentb });
  const again = must(await idx.previewCustomerIndex({ data } as never));
  assert.equal(again.rows.filter((r) => Object.keys(r.fills).length || r.agent).length, 0, "nothing left to fill");
});

test("the server script that pulls the customer cards only reads: one SELECT, no writing statement, the CSV is the only file; BOM for PowerShell 5.1; no bank, card or password columns; its columns are the ones the panel reads", async () => {
  const { readFileSync } = await import("node:fs");
  const script = readFileSync("public/hashavshevet/hash-customers.ps1", "utf8");
  assert.equal(script.charCodeAt(0), 0xfeff, "BOM");
  assert.doesNotMatch(script, /\b(insert|update|delete|drop|alter|truncate|merge|exec(ute)?)\s/i, "no writing SQL");
  assert.equal((script.match(/Export-Csv|Out-File|Set-Content|Add-Content/g) ?? []).join(","), "Export-Csv", "writes only the CSV");
  assert.doesNotMatch(script, /\b(Sb\w+|BankAccount|BankCode|BranchCode|AccPass|SbCvv)\b/, "no card, bank or password fields");
  for (const col of HASH_HEAD) assert.match(script, new RegExp(`\\b${col}\\b`), col);
});
