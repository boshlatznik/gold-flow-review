// תעודת יצוא (מסמך 135) בקובץ של הקליטה האוטומטית (25.11): במטבע ההזמנה ובשער בנק ישראל ליום התעודה — בכותרת (20, 21), בשורה (25, 27) ומטבע
// ושער השערוך (73, 78) — ובמחיר 0 (the owner 24.11 23:31: "ממילא תמיד במחיר 0"). Masofon2 דוחה מסמך יצוא במטבע המוביל ("Stock.023", 26/P00005,
// 25.11 19:55:40); ה־Stock.100 שקדם לו בא מ־PRM ישן בתיקיית הממשקים (#208). בלי שער, או בשקלים — נעצרת בכל מצב. תעודה בשקלים: בדיוק כמו ב־main.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { buildHashMove, localPriceLossText, tryBuildHashMove, type HashLine } from "@/lib/mes/hashavshevet";
import { compareImported, guardNote, PRICE_DOES_NOT_FIT } from "@/lib/mes/rules/hash-guard";
import { israelYmd } from "@/lib/mes/rules/dates";
import { EXPORT_RATE_ROWS } from "./hash-export-shekel.ts";
import { withLineDetails } from "./hash-line-details-layout.ts";
// שלב כרטיסי הפריט האוטומטי כבוי מאז CTO 25.11 (hash-missing-item.test.ts); הבדיקות כאן בודקות אותו כשהוא דולק
process.env.HASH_ITEM_CARDS_AUTO = "1";
// תעודת יצוא מוחזקת מאז CTO 25.11 (hash-missing-item.test.ts); הבדיקות כאן בודקות את הקובץ שלה כשהיא משוחררת
process.env.HASH_EXPORT_SEND = "1";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const line = (over: Partial<HashLine> = {}): HashLine => ({
  customerKey: "12009",
  customerName: "לקוח מחו״ל",
  address: "x",
  city: "y",
  phone: "",
  email: "",
  contact: "",
  docNo: 2600200,
  orderRef: 0,
  customerOrder: "PO-1",
  date: "2026-10-20",
  details: "",
  itemCode: "IT-1",
  altKey: "",
  itemName: "קופסה",
  qty: 100,
  price: 7.3,
  jobNo: "1003335",
  lineNo: 1,
  foreign: true,
  currency: "USD",
  rate: 3.106,
  ...over,
});

const cp1255 = new TextDecoder("windows-1255");
/** שורה / שדה מהקובץ לפי ה־PRM: הטקסט המלא בלי חיתוך, כדי לראות גם יישור */
function fieldOf(f: { doc: string; prm: string }, row: number, recordIndex = 0): string | null {
  const [from, to] = f.prm.split("\r\n")[row - 1]!.split(/\s+/).map(Number) as [number, number];
  return from ? f.doc.split("\r\n")[recordIndex]!.slice(from - 1, to) : null;
}

test("export line, whatever the price on the order: price 0 in row 24, the order's currency ($) in rows 20 and 25, the Bank of Israel rate in rows 21 / 27 / 78 and ש\"ח as revaluation currency (73), no discount (26); document 135, VAT 0, record 885", () => {
  for (const price of [7.3, 0.01, 1.23456, 0.0872, 2, 0, 1234.56789, 0.466498, 0.1507500000059, 1234.567891, 0.000000015]) {
    const f = buildHashMove([line({ price })], "2026-10-20");
    assert.equal(fieldOf(f, 24), "     0.000", `price ${price}`);
    assert.deepEqual([fieldOf(f, 20), fieldOf(f, 25)], ["$   ", "$   "], "the order's currency on the document and on the line (Stock.023: never the leading currency)");
    assert.deepEqual([fieldOf(f, 21), fieldOf(f, 27), fieldOf(f, 73), fieldOf(f, 78)], ["    3.1060", "    3.1060", 'ש"ח  ', "3.106"], "the rate of the day, never 1");
    assert.equal(fieldOf(f, 26), null, "no discount");
    assert.equal(fieldOf(f, 4), "135");
    assert.equal(fieldOf(f, 18)!.trim(), "0.00", "no VAT");
    assert.equal(fieldOf(f, 22)!.trim(), "IT-1");
    assert.equal(f.doc.split("\r\n")[0]!.length, 885);
    assert.equal(Number(f.prm.split("\r\n")[0]), 885);
  }
  // a euro order: its own currency code in the company's table
  const eur = buildHashMove([line({ currency: "EUR", rate: 3.6 })], "2026-10-20");
  assert.deepEqual([fieldOf(eur, 20), fieldOf(eur, 25), fieldOf(eur, 21)], ["אירו", "אירו", "    3.6000"]);
});

test("26/P00005 (IM#310650/648794 at 0.1507500000059): the file builds in dollars at price 0 with the rate, the guard holds nothing and says nothing about the price; with no rate, or in shekels, it is held in every mode (never sent to fail, never at rate 1)", () => {
  const p00005 = line({ price: 0.1507500000059, itemCode: "IM#310650/648794", docNo: 26100005 });
  const f = buildHashMove([p00005, { ...p00005, itemCode: "IM#310660/648814", lineNo: 2 }], "2026-11-24");
  assert.deepEqual([fieldOf(f, 24, 0), fieldOf(f, 24, 1)], ["     0.000", "     0.000"]);
  assert.deepEqual([fieldOf(f, 20, 1), fieldOf(f, 25, 1)], ["$   ", "$   "]);
  assert.ok(tryBuildHashMove([p00005], "2026-11-24"), "no price is refused");
  const g = guardNote([p00005], {});
  assert.deepEqual(g.hard, []);
  assert.deepEqual(g.stop, []);
  assert.ok(!g.warn.some((w) => /מחיר|price/.test(w)), "no price warning: the price is not written");
  assert.equal(localPriceLossText([p00005]), "", "no 'rounded' line either: that is for shekel notes, and this one is written at 0");
  const noRate = guardNote([{ ...p00005, rate: undefined }], {});
  assert.deepEqual(noRate.hard, ["אין שער ל־USD"], "no rate: held in every mode");
  assert.match(guardNote([{ ...p00005, currency: "ILS", rate: undefined }], {}).hard!.join(" "), /Stock\.023/, "an export note in shekels: held");
  assert.match(guardNote([{ ...p00005, rate: 12.5 }], {}).hard!.join(" "), /שער גדול/, "a rate wider than row 78: held");
  // a shekel note with a price longer than row 24 still gets it: 0.1507500000059 goes in as 0.15075 (until 25.11: 0.151)
  assert.match(localPriceLossText([line({ foreign: false, currency: "ILS", rate: undefined, price: 0.1507500000059 })]), /0\.1507500000059 → 0\.15075 /, "a shekel note still gets it");
});

test("the check after the import: an export note was sent at price 0, so the price in Hashavshevet is not compared (like a line with no price); quantities still are", () => {
  const sent = [line({ price: 0.1507500000059, itemCode: "IM#310650/648794", qty: 1000 })];
  const doc = (price: number, qty = 1000) => ({ count: 1, status: 1, documentId: 135, lines: [{ item: "IM#310650/648794", qty, price }] });
  assert.deepEqual(compareImported(sent, doc(0) as never).filter((t) => t.startsWith("מחיר")), []);
  assert.deepEqual(compareImported(sent, doc(0.15075) as never).filter((t) => t.startsWith("מחיר")), []);
  assert.ok(compareImported(sent, doc(0, 900) as never).some((t) => t.startsWith("כמות")), "a different quantity is still reported");
});

test("shekel notes are byte-identical to main: every price of the golden file (generated from main before this change) gives the same IMOVEIN record and PRM — since the owner 25.11 with the line's details in row 71 instead of the job number", () => {
  const golden = JSON.parse(readFileSync("_test/golden/hash-shekel-prices.json", "utf8")) as Record<string, { doc: string; prm: string }>;
  const base = { customerKey: "10434", customerName: "לקוח ג", address: "הרצל 1", city: "חיפה", phone: "04-1234567", email: "a@b.co", contact: "דנה", docNo: 2600100, orderRef: 0, customerOrder: "PO-262710", date: "2026-11-12", details: "מכסה", itemCode: "IT-1", altKey: "DOT167362", itemName: "קופסה", qty: 11028, jobNo: "1003335", lineNo: 1 };
  const prices = Object.keys(golden);
  assert.ok(prices.length >= 12);
  for (const key of prices) {
    const price = Number(key === "0.30000000000000004" ? 0.1 + 0.2 : key);
    const now = buildHashMove([{ ...base, price }, { ...base, price: 1.5, itemCode: "IT-2", lineNo: 2 }], "2026-11-12");
    const then = withLineDetails(golden[key]!);
    assert.equal(now.doc, then.doc, `doc for ${key}`);
    assert.equal(now.prm, then.prm, `prm for ${key}`);
  }
});

const BOI_CSV = `SERIES_CODE,FREQ,BASE_CURRENCY,COUNTER_CURRENCY,UNIT_MEASURE,DATA_TYPE,DATA_SOURCE,TIME_COLLECT,CONF_STATUS,PUB_WEBSITE,UNIT_MULT,COMMENTS,TIME_PERIOD,OBS_VALUE,RELEASE_STATUS
RER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,2026-10-19,3.11,YP
RER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,2026-10-20,3.106,YP
`;

let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function plant() {
  const uid = `hh-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חשבשבת" }));
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  return { uid, plantId: p.plantId, call };
}
async function issuedNote(plantId: string, customer: string, item: { code: string; description: string }) {
  const jobNo = freshJobNo(640000, 20000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: item.code, description: item.description, qty: 100, price: 2.5, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10434') on conflict (plant_id, name) do update set customer_no = '10434'`, [crypto.randomUUID(), plantId, customer]);
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return { id, orderId, woId };
}

test("end to end: export notes go to the automatic import in the order's currency with the Bank of Israel rate, at price 0 (the owner 24.11 23:31), whatever the price on the order — 7.3, an 11-character 0.000000015 and P00005's 0.1507500000059 — none is held for its price, nothing about the price is logged, last_report holds no price", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(BOI_CSV)) as typeof fetch;
  try {
    const uid = `xp-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
    asUser(uid);
    const p = must(await api.bootstrap({ plantName: "מפעל מחיר יצוא" }));
    const { token } = must(await api.createHashToken());
    must(await api.setHashSyncMode({ mode: "live" }));
    const call = async (action: string, body: unknown) => {
      const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
      return (await res.json()) as Record<string, any>;
    };
    const abroad = "לקוח מחו״ל מחיר";
    await raw(`insert into customers (id, plant_id, name, customer_no, foreign_customer, currency, hs_code) values ($1, $2, $3, '12009', true, 'USD', '4819')`, [crypto.randomUUID(), p.plantId, abroad]);
    const note = async (code: string, unitPrice: string) => {
      const jobNo = freshJobNo(650000, 20000);
      const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: abroad, itemCode: code, description: "מוצר", qty: 100, price: 2.5, dueDate: israelYmd() } as never));
      await raw(`update orders set spec = jsonb_set(spec::jsonb, '{unitPrice}', to_jsonb($2::text))::text where id = $1`, [orderId, unitPrice]);
      const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
      must(await api.saveRoute({ woId, centers: ["pack"] } as never));
      must(await api.releaseWork([woId] as never));
      must(await api.startSetup({ woId, machineId: `${p.plantId}-pack` } as never));
      must(await api.startRun(woId as never));
      must(await createPallet({ woId, qty: 100, print: false } as never));
      const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never)).id;
      must(await api.issueDelivery({ id } as never));
      await raw(`update deliveries set doc_date = '2026-10-20' where id = $1`, [id]);
      return id;
    };
    const plain = await note("EXP-1", "7.3");
    const tiny = await note("EXP-2", "0.000000015");
    const long = await note("EXP-3", "0.1507500000059");
    const sent = await call("files", { ids: [plain, tiny, long], items: ["EXP-1", "EXP-2", "EXP-3"] });
    assert.deepEqual(sent.notes.map((n: { id: string }) => n.id).sort(), [plain, tiny, long].sort(), "all three go");
    const doc = cp1255.decode(Buffer.from(sent.files.imovein.doc, "base64"));
    const file = { doc, prm: sent.files.imovein.prm as string };
    const records = doc.split("\r\n").filter(Boolean);
    assert.equal(records.length, 3);
    records.forEach((_, i) => {
      assert.equal(fieldOf(file, 24, i), "     0.000", `record ${i + 1}: price 0`);
      assert.deepEqual([fieldOf(file, 20, i), fieldOf(file, 25, i)], ["$   ", "$   "], `record ${i + 1}: dollars`);
      assert.deepEqual([fieldOf(file, 21, i), fieldOf(file, 27, i), fieldOf(file, 78, i)], ["    3.1060", "    3.1060", "3.106"], `record ${i + 1}: the Bank of Israel rate of 20.10`);
      assert.equal(fieldOf(file, 4, i), "135");
    });
    for (const row of EXPORT_RATE_ROWS) assert.notEqual(file.prm.split("\r\n")[row - 1], "0  0", `row ${row} is in the file`);
    assert.equal(file.prm.split("\r\n")[25], "0  0", "no discount (row 26)");
    for (const id of [plain, tiny, long]) {
      const r = (await raw(`select hash_sent_at, hash_guard from deliveries where id = $1`, [id]))[0] as { hash_sent_at: string | null; hash_guard: string };
      assert.ok(r.hash_sent_at, "marked sent");
      assert.doesNotMatch(r.hash_guard, /price does not fit|עוגל/, "nothing about the price on the note");
    }
    const rounded = (await raw(`select count(*)::int as n from delivery_events where delivery_id in ($1, $2, $3) and detail like '%עוגל%'`, [plain, tiny, long]))[0] as { n: number };
    assert.equal(rounded.n, 0, "no rounding line in the notes' logs");
    assert.deepEqual(sent.guard.filter((g: { stopped: boolean }) => g.stopped), [], "nothing held");
    assert.equal(must(await api.hashSyncStatus()).lastReport?.priceHeld?.length ?? 0, 0, "last_report holds no price");
    assert.ok(!PRICE_DOES_NOT_FIT.includes("עוגל"));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("an export note that can go is not held behind older local notes that only wait for item cards (26/P00005, 24.11): it goes in this run, and the cards go in the next run", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(BOI_CSV)) as typeof fetch;
  try {
    const { call, plantId } = await plant();
    // the older local note needs a new item card Hashavshevet does not have (the card step that Masofon2 keeps rejecting)
    const local = await issuedNote(plantId, "לקוח מקומי עם כרטיס חדש", { code: "NEWCARD-L", description: "מגש חדש" });
    await raw(`update deliveries set doc_date = '2026-10-19' where id = $1`, [local.id]);
    // the newer export note: its item is in Hashavshevet, its price is longer than row 24
    const abroad = "לקוח מחו״ל בתור";
    await raw(`insert into customers (id, plant_id, name, customer_no, foreign_customer, currency, hs_code) values ($1, $2, $3, '12009', true, 'USD', '4819')`, [crypto.randomUUID(), plantId, abroad]);
    const exp = await issuedNote(plantId, abroad, { code: "EXP-Q", description: "מוצר" });
    await raw(`update orders set spec = jsonb_set(spec::jsonb, '{unitPrice}', to_jsonb('0.1507500000059'::text))::text where id = $1`, [exp.orderId]);
    await raw(`update deliveries set doc_date = '2026-10-20' where id = $1`, [exp.id]);
    const first = await call("files", { ids: [local.id, exp.id], items: ["EXP-Q"], cardsFirst: true });
    assert.equal(first.phase, "notes", "not a cards batch: the export note can go");
    assert.deepEqual(first.notes.map((n: { id: string }) => n.id), [exp.id]);
    assert.deepEqual(first.newItems, []);
    const doc = cp1255.decode(Buffer.from(first.files.imovein.doc, "base64"));
    assert.equal(fieldOf({ doc, prm: first.files.imovein.prm }, 24), "     0.000", "in shekels at price 0 (the owner 24.11)");
    const sentAt = async (id: string) => ((await raw(`select hash_sent_at from deliveries where id = $1`, [id])) as { hash_sent_at: string | null }[])[0]!.hash_sent_at;
    assert.ok(await sentAt(exp.id), "the export note is marked sent");
    assert.equal(await sentAt(local.id), null, "the local note still waits for its card");
    // the next run: only the local note is left, and its card goes out alone, as before
    const second = await call("files", { ids: [local.id], items: ["EXP-Q"], cardsFirst: true });
    assert.equal(second.phase, "cards");
    assert.deepEqual(second.newItems, ["NEWCARD-L"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the owner 13.12 (Custr P00015, M00441): ready notes go first whatever their kind, by when they were issued; a note that waits for a card no longer picks the kind; item cards go before a customer card", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(BOI_CSV)) as typeof fetch;
  try {
    const { call, plantId } = await plant();
    const at = (id: string, day: string, issued: string) => raw(`update deliveries set doc_date = $2, issued_at = $3 where id = $1`, [id, day, issued]);
    // M00313: an old local note waiting for a new item card
    const cardNote = await issuedNote(plantId, "לקוח מקומי ותיק", { code: "NEWCARD-13", description: "מגש חדש" });
    await at(cardNote.id, "2026-10-01", "2026-10-01T08:00:00Z");
    // M00441: a local note whose customer has no account in Hashavshevet (no number on the card, not found there)
    const acctNote = await issuedNote(plantId, "לקוח בלי חשבון", { code: "LOC-A", description: "מגש" });
    await raw(`update customers set customer_no = '' where plant_id = $1 and name = 'לקוח בלי חשבון'`, [plantId]);
    await at(acctNote.id, "2026-10-20", "2026-10-20T07:00:00Z");
    // P00015: an export note that can go, issued before the next local one
    const abroad = "Custr בדיקה";
    await raw(`insert into customers (id, plant_id, name, customer_no, foreign_customer, currency, hs_code) values ($1, $2, $3, '12009', true, 'USD', '4819')`, [crypto.randomUUID(), plantId, abroad]);
    const exp = await issuedNote(plantId, abroad, { code: "EXP-R", description: "label" });
    await at(exp.id, "2026-10-20", "2026-10-20T08:00:00Z");
    // M00449: a local note that can go, issued after the export note
    const localReady = await issuedNote(plantId, "לקוח מקומי מוכן", { code: "LOC-R", description: "קרטון" });
    await at(localReady.id, "2026-10-20", "2026-10-20T09:00:00Z");
    const all = [cardNote.id, acctNote.id, exp.id, localReady.id];
    const ask = (items: string[]) => call("files", { ids: all, items, cardsFirst: true, accountsFirst: true });
    const items = ["LOC-A", "EXP-R", "LOC-R"];

    const first = await ask(items);
    assert.equal(first.phase, "notes");
    assert.deepEqual(first.notes.map((n: { id: string }) => n.id), [exp.id], "the export note issued first goes first (it used to wait behind every ready local note)");
    const second = await ask(items);
    assert.deepEqual(second.notes.map((n: { id: string }) => n.id), [localReady.id], "then the ready local note");
    const third = await ask(items);
    assert.equal(third.phase, "cards", "no ready note left: the item card goes before the customer card");
    assert.deepEqual(third.newItems, ["NEWCARD-13"]);
    const guard = ((await raw(`select hash_guard from deliveries where id = $1`, [acctNote.id])) as { hash_guard: string }[])[0]!.hash_guard;
    assert.match(guard, /קודם יוצאות התעודות המוכנות וכרטיסי הפריט/, "the screen says why the customer-card note waits");
    const fourth = await ask([...items, "NEWCARD-13"]);
    assert.deepEqual(fourth.notes.map((n: { id: string }) => n.id), [cardNote.id], "the card is in Hashavshevet: its note goes");
    const fifth = await ask([...items, "NEWCARD-13"]);
    assert.equal(fifth.phase, "accounts", "last: the customer card");
  } finally {
    globalThis.fetch = realFetch;
  }
});
