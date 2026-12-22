// תיקון חירום 23.11, תעודות תקועות בחשבשבת (42 תעודות מאז 10.11): A אורך רשומה (תעודה בשקלים בלי שדה הנחה), B כרטיסי פריט (ITEMIN)
// באצווה משלהם ואימות לפני שליחה, C עצירה על שורה בלי מק״ט / תיאור מעל 100 תווים, D שליחה חוזרת של תעודה אחת, ויומן Masofon2 על התעודה.
import assert from "node:assert/strict";
import { splitGuardText } from "@/lib/mes/rules/hash-zero-price";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { buildHashMove, hashDocNumber, hashPrice, hashPriceText, localPriceLoss, localPriceLossText, type HashLine } from "@/lib/mes/hashavshevet";
import { buildHashAccounts, buildHashItems, type HashItemCard } from "@/lib/mes/hash-cards";
import { guardCard, guardNote } from "@/lib/mes/rules/hash-guard";
import { handleLogisticsBot } from "@/lib/mes/logistics-bot.server";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { withLineDetails } from "./hash-line-details-layout.ts";
// שלב כרטיסי הפריט האוטומטי כבוי מאז CTO 25.11 (hash-missing-item.test.ts); הבדיקות כאן בודקות אותו כשהוא דולק
process.env.HASH_ITEM_CARDS_AUTO = "1";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const base = (over: Partial<HashLine> = {}): HashLine => ({
  customerKey: "10434",
  customerName: "לקוח ג",
  address: "הרצל 1",
  city: "חיפה",
  phone: "04-1234567",
  email: "a@b.co",
  contact: "דנה",
  docNo: 2600100,
  orderRef: 0,
  customerOrder: "PO-262710",
  date: "2026-11-12",
  details: "מכסה",
  itemCode: "IT-1",
  altKey: "DOT167362",
  itemName: "קופסה",
  qty: 11028,
  price: 0.466498,
  jobNo: "1003335",
  lineNo: 1,
  ...over,
});

const recordLengths = (f: { doc?: string; dat?: string; prm: string }) => (f.doc ?? f.dat ?? "").split("\r\n").filter(Boolean).map((l) => l.length);
const prmLength = (f: { prm: string }) => Number(f.prm.split("\r\n")[0]);

test("A: every record of a shekel note is exactly the layout length (854), with or without a long price, and the PRM says so; a foreign note keeps its own layout (885: order currency, rate fields, price 0)", () => {
  const prices = [0.466498, 0.4665, 0.0872, 123.45612, 2.5, 0.25, 0, 0.1];
  for (const price of prices) {
    const f = buildHashMove([base({ price }), base({ price: 1.5, itemCode: "IT-2", lineNo: 2 })], "2026-11-12");
    assert.deepEqual(recordLengths(f), [854, 854], `price ${price}`);
    assert.equal(prmLength(f), 854);
    assert.equal(f.prm.split("\r\n")[25], "0  0", "row 26 (the discount) is never used on a shekel note");
  }
  // תעודת חו״ל (מסמך 135): בלי הנחה (שורה 26), במטבע ההזמנה עם שדות השער (21, 27, 73, 78) ובמחיר 0 (25.11, Stock.023): 885
  for (const price of [0.0872, 2.5, 7.3]) {
    const f = buildHashMove([base({ price, foreign: true, currency: "USD", rate: 3.14 })], "2026-11-12");
    assert.deepEqual(recordLengths(f), [885]);
    assert.equal(prmLength(f), 885);
    assert.equal(f.prm.split("\r\n")[25], "0  0", "row 26 (the discount) is not used on an export note either");
  }
});

test("A: golden file — a shekel note with a long price is byte for byte the 854-character layout, the price in every digit row 24 takes (the owner 25.11); since the owner 25.11 with the line's details in row 71 instead of the job number", () => {
  const f = buildHashMove([base()], "2026-11-12");
  const golden = withLineDetails(JSON.parse(readFileSync("_test/golden/hash-note-long-price.json", "utf8")) as { doc: string; prm: string });
  assert.equal(f.doc, golden.doc);
  assert.equal(f.prm, golden.prm);
  assert.equal(f.doc.split("\r\n")[0]!.length, 854);
});

type RealNotes = { fill: Omit<HashLine, "docNo" | "qty" | "price">; notes: { note: string; qty: number; price: number }[] };
const REAL: RealNotes = JSON.parse(readFileSync("_test/golden/hash-real-notes.json", "utf8"));
const realLine = (n: RealNotes["notes"][number]): HashLine => ({ ...REAL.fill, docNo: hashDocNumber(`26/${n.note}`), qty: n.qty, price: n.price });

test("A: golden files for real notes M00222 and M00101 — the real number, quantity and exact price; every record is 854 characters and the file is byte for byte the golden one, with row 71 as since the owner 25.11", () => {
  for (const name of ["M00222", "M00101"]) {
    const n = REAL.notes.find((x) => x.note === name)!;
    const f = buildHashMove([realLine(n)], "2026-11-12");
    const path = `_test/golden/hash-note-${name}.json`;
    // the layout these notes were imported with: kept as it is, never rewritten from the code (the change of the owner 25.11 is withLineDetails below)
    assert.ok(existsSync(path), path);
    // the golden files hold the notes as they were imported; withLineDetails changes only row 71 (the owner 25.11)
    const golden = withLineDetails(JSON.parse(readFileSync(path, "utf8")) as { doc: string; prm: string });
    assert.equal(f.doc, golden.doc, name);
    assert.equal(f.prm, golden.prm, name);
    assert.deepEqual(recordLengths(f), [854], name);
    assert.equal(prmLength(f), 854);
  }
  // M00222: 27,800 × 0.34782609 goes in whole (until 25.11: 0.348, the file ₪4.83 higher); M00101: 3,600 × 0.10539063 whole (was 0.105)
  const m222 = buildHashMove([realLine(REAL.notes.find((x) => x.note === "M00222")!)], "2026-11-12");
  assert.match(m222.doc.split("\r\n")[0]!, /\s27800\.0000\.34782609/);
  const m101 = buildHashMove([realLine(REAL.notes.find((x) => x.note === "M00101")!)], "2026-11-12");
  assert.match(m101.doc.split("\r\n")[0]!, /\s3600\.0000\.10539063/);
});

test("A: the 12 stuck notes (production data, CTO review 6018243084): with every digit row 24 takes (the owner 25.11) each line total moves by at most 1 agora — at 3 decimals it was up to 4.83 ₪ (M00222) and 19.73 ₪ in all", () => {
  const diffs = REAL.notes.map((n) => ({ note: n.note, diff: localPriceLoss({ ...REAL.fill, docNo: 1, qty: n.qty, price: n.price }) }));
  assert.ok(Math.max(...diffs.map((d) => Math.abs(d.diff))) <= 0.01, JSON.stringify(diffs));
  // the same notes at 3 decimals, as until 25.11: the review's figures
  const at3 = REAL.notes.map((n) => ({ note: n.note, diff: Number((n.qty * (n.price - Number(n.price.toFixed(3)))).toFixed(2)) }));
  assert.equal(Object.fromEntries(at3.map((d) => [d.note, d.diff])).M00222, -4.83);
  assert.equal(Number(REAL.notes.reduce((sum, n) => sum + n.qty * (n.price - Number(n.price.toFixed(3))), 0).toFixed(2)), 19.73);
  // every one of the 12 is still a record of 854 characters
  for (const n of REAL.notes) assert.deepEqual(recordLengths(buildHashMove([realLine(n)], "2026-11-12")), [854], n.note);
});

test("A: row 24 gets every digit it takes (the owner 25.11): up to 3 decimals as before, a longer price whole in its 10 characters, rounded at the last; the rest of the line total is reported", () => {
  assert.equal(hashPriceText(0.467), "     0.467", "3 decimals: byte for byte as before");
  assert.equal(hashPriceText(0), "     0.000");
  assert.equal(hashPriceText(0.466498), "  0.466498");
  assert.equal(hashPriceText(0.4665), "    0.4665", "no longer 0.467");
  assert.equal(hashPriceText(0.46649838123), "0.46649838", "rounded at the last digit the field takes");
  assert.equal(hashPriceText(1234.567891), "1234.56789");
  assert.equal(hashPriceText(999999.99996).length, 10, "never longer than the field");
  assert.equal(hashPrice(2.5), 2.5);
  assert.equal(localPriceLoss(base()), 0, "0.466498 fits whole: nothing moves");
  assert.equal(localPriceLoss(base({ foreign: true, currency: "USD" })), 0, "a foreign note keeps price + discount");
  assert.equal(localPriceLossText([base(), base({ itemCode: "IT-2", price: 2.5 })]), "", "nothing to report");
  const text = localPriceLossText([base({ price: 0.46649838123 })]);
  assert.match(text, /IT-1: 0\.46649838123 → 0\.46649838 \(הפרש 0\.00 ₪\)/);
  assert.match(text, /מחיר עוגל לשדה של 10 תווים/);
});

test("C: a line with no item code always blocks, with a clear Hebrew error; a description over 100 characters goes cut to 100 with a warning (CTO 25.11, M00171/172/188); a zero price is a stop but never a hard one", () => {
  const noItem = guardNote([base({ itemCode: "" })], {});
  assert.match(noItem.hard![0]!, /שורה בלי מק״ט/);
  const long = guardNote([base({ itemName: "ש".repeat(101) })], {});
  assert.deepEqual([long.hard, long.stop], [[], []], "no longer held");
  assert.match(long.warn.join(), /תיאור ארוך מ־100 תווים, נחתך בחשבשבת: IT-1 \(101 תווים\)/);
  const f = buildHashMove([base({ itemName: "ש".repeat(99) + "XYZ" })], "2026-11-12");
  const [from, to] = f.prm.split("\r\n")[27]!.split(/\s+/).map(Number) as [number, number];
  assert.equal(f.doc.split("\r\n")[0]!.slice(from - 1, to), "ש".repeat(99) + "X", "row 28: the first 100 characters");
  assert.equal(f.doc.split("\r\n")[0]!.length, 854, "nothing after it moves");
  const zero = guardNote([base({ price: 0 })], {});
  assert.deepEqual([zero.hard, zero.stop], [[], []]);
  assert.match(zero.warn.join(), /נשלחת במחיר 0/);
});

test("B: the ITEMIN records are exactly the layout length, and a card the file would cut or the import would refuse is named before the note goes out", () => {
  const cards: HashItemCard[] = [
    { key: "ITM00190020M", name: "מגש", sortCode: 100, unit: "יח" },
    { key: "A".repeat(20), name: "ש".repeat(100), sortCode: 999_999_999, unit: "יח" },
    { key: "52293C", name: "x", sortCode: 0, unit: "יח" },
  ];
  const f = buildHashItems(cards);
  assert.deepEqual(recordLengths(f), [134, 134, 134]);
  assert.equal(prmLength(f), 134);
  assert.deepEqual(buildHashItems([]).dat, "");
  assert.deepEqual(buildHashAccounts([]).dat, "");
  for (const c of cards) assert.deepEqual(guardCard(c), [], c.key);
  assert.match(guardCard({ ...cards[0]!, key: "" })[0]!, /מפתח הפריט ריק/);
  assert.match(guardCard({ ...cards[0]!, key: "A".repeat(21) })[0]!, /ארוך מ־20/);
  assert.match(guardCard({ ...cards[0]!, key: " ITM1" })[0]!, /רווח בקצה/);
  assert.match(guardCard({ ...cards[0]!, key: "IT\nM" })[0]!, /תו בקרה/);
  assert.match(guardCard({ ...cards[0]!, key: "IT中M" })[0]!, /תווים שאין בקובץ/);
  assert.match(guardCard({ ...cards[0]!, name: "  " })[0]!, /שם הפריט ריק/);
  assert.deepEqual(guardCard({ ...cards[0]!, name: "x".repeat(101) }), [], "a long card name is cut to 100 in ITEMIN, not refused");
  assert.match(guardCard({ ...cards[0]!, sortCode: -1 })[0]!, /קוד המיון/);
});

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
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: "TMP-1", description: "זמני", qty: 100, price: 2.5, dueDate: israelYmd() } as never));
  // what an order from before the entry checks can hold (an item code the file can't take, a description over 100): straight to the database.
  // Since C (24.11) and the order checks of 25.11 (order-hash-checks) the order refuses it at entry
  await raw(`update orders set item_code = $2, description = $3 where id = $1`, [orderId, item.code, item.description]);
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
const row = async (id: string) => (await raw(`select hash_sent_at, hash_status, hash_error, hash_guard, hash_doc_id from deliveries where id = $1`, [id]))[0] as { hash_sent_at: string | null; hash_status: string; hash_error: string; hash_guard: string; hash_doc_id: number | null };

test("B (app side): a new item card goes out alone and the note waits with a clear status, then goes once the card is there; an old agent (no cardsFirst) gets the one file it always did", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח כרטיסים", { code: "ITM00190020M", description: "מגש חדש" });
  // an agent that knows the two-step run: the card first, the note waits (not failed, not marked sent)
  const first = await call("files", { ids: [a.id], items: [], cardsFirst: true });
  assert.equal(first.phase, "cards");
  assert.deepEqual(first.notes, []);
  assert.deepEqual(first.newItems, ["ITM00190020M"]);
  assert.ok(Buffer.from(first.files.itemin.dat, "base64").length > 0);
  assert.equal(Buffer.from(first.files.imovein.doc, "base64").length, 0, "no note in the card batch");
  assert.equal(first.files.imovein.prm.split("\r\n").length > 80, true, "a real PRM, like HESHIN / ITEMIN on a day with nothing new");
  const waiting = await row(a.id);
  assert.equal(waiting.hash_sent_at, null);
  assert.equal(waiting.hash_status, "");
  assert.match(waiting.hash_guard, /ממתינה לכרטיס פריט בחשבשבת: ITM00190020M/);
  const doc = must(await api.getDelivery(a.id as never));
  assert.match(doc.hashGuard, /ממתינה לכרטיס פריט/);
  // the card is confirmed (the agent read it back): now the note itself
  const second = await call("files", { ids: [a.id], items: ["ITM00190020M"], cardsFirst: true });
  assert.equal(second.phase, "notes");
  assert.equal(second.notes.length, 1);
  assert.deepEqual(second.newItems, []);
  assert.equal(Buffer.from(second.files.itemin.dat, "base64").length, 0);
  assert.ok((await row(a.id)).hash_sent_at, "marked sent only now");
  // an agent from before: one file with the card and the note, as it always was
  const b = await issuedNote(plantId, "לקוח כרטיסים", { code: "ITM00190021M", description: "מגש נוסף" });
  const old = await call("files", { ids: [b.id], items: [] });
  assert.equal(old.phase, "notes");
  assert.equal(old.notes.length, 1);
  assert.deepEqual(old.newItems, ["ITM00190021M"]);
});

test("B + C (app side): an invalid new card holds the note in every guard mode and says why on the note screen; a description over 100 characters goes cut to 100 with the warning on the note (CTO 25.11); a line with no price holds it in block mode only, until a price comes from the Hashavshevet order", async () => {
  const { call, plantId } = await plant();
  // מ־25.11 הזמנה עם תיאור מעל 100 לא נשמרת (CTO, order-hash-checks.test.ts): כאן — שורה מהזמנה שנפתחה לפני הכלל
  const long = await issuedNote(plantId, "לקוח ארוך", { code: "LONG-1", description: "ת" });
  await raw(`update orders set description = $2 where id = $1`, [long.orderId, "ת".repeat(101)]);
  await raw(`update delivery_lines set description = $2 where delivery_id = $1`, [long.id, "ת".repeat(101)]);
  const sentLong = await call("files", { ids: [long.id], items: ["LONG-1"] });
  assert.deepEqual(sentLong.notes.map((n: { id: string }) => n.id), [long.id], "the note goes");
  assert.match((await row(long.id)).hash_guard, /תיאור ארוך מ־100 תווים, נחתך בחשבשבת: LONG-1 \(101 תווים\)/);
  assert.match(must(await api.getDelivery(long.id as never)).hashGuard, /ב־GOLD FLOW נשאר המלא/);
  // an item code with a character that is not in the file's encoding: the card would be refused
  const bad = await issuedNote(plantId, "לקוח כרטיס", { code: "BAD中", description: "קופסה" });
  const heldCard = await call("files", { ids: [bad.id], items: [] });
  assert.equal(heldCard.notes.length, 0);
  assert.match((await row(bad.id)).hash_guard, /כרטיס פריט חדש לא תקין.*BAD/);
  // a line with no price (the real case is M00252: item 52293C, customer order 73/050948, blank price). Owner 24.11: every line with no price is
  // sent to Hashavshevet at price 0, so the note imports. It no longer waits, also in block mode (from the evening of 23.11 until then it did).
  // A price in the Hashavshevet order with the same customer order still fills the line first
  must(await api.setHashGuardMode({ mode: "block" }));
  const filled = await issuedNote(plantId, "לקוח ד", { code: "52293C", description: "מיכל" });
  await raw(`update orders set order_no = '73/050948', spec = jsonb_set(spec::jsonb, '{unitPrice}', '""')::text where id = $1`, [filled.orderId]);
  await raw(`update delivery_lines set order_no = '73/050948' where order_id = $1`, [filled.orderId]);
  const priced = await call("files", { ids: [filled.id], items: ["52293C"], prices: [{ order: "73/050948", code: "52293C", price: 2.45 }] });
  assert.equal(priced.notes.length, 1, "the price from the Hashavshevet order fills the line before the check");
  assert.match(Buffer.from(priced.files.imovein.doc, "base64").toString("latin1"), / 2\.450/);
  assert.doesNotMatch((await row(filled.id)).hash_guard, /במחיר 0/, "a filled line is not a line at price 0");

  const free = await issuedNote(plantId, "לקוח ד", { code: "52293C", description: "מיכל" });
  await raw(`update orders set order_no = '73/050949', spec = jsonb_set(spec::jsonb, '{unitPrice}', '""')::text where id = $1`, [free.orderId]);
  await raw(`update delivery_lines set order_no = '73/050949' where order_id = $1`, [free.orderId]);
  // a price of another customer order does not fill it: it goes out at 0
  const sentFree = await call("files", { ids: [free.id], items: ["52293C"], prices: [{ order: "73/050999", code: "52293C", price: 2.45 }] });
  assert.equal(sentFree.notes.length, 1, "block mode: a note with an unpriced line is sent");
  assert.equal(sentFree.guard[0].stopped, false);
  assert.deepEqual(sentFree.guard[0].stop, []);
  const file = Buffer.from(sentFree.files.imovein.doc, "base64").toString("latin1");
  assert.match(file, /52293C/);
  assert.match(file, / 0\.000/, "the price field of the line is 0, not blank");
  assert.doesNotMatch(file, / 2\.450/);
  const after = await row(free.id);
  assert.notEqual(after.hash_sent_at, null);
  assert.equal(after.hash_status, "sent");
  assert.deepEqual(splitGuardText(after.hash_guard), { zero: ["52293C"], fixed: [], rest: "" }, "the note says which line went at price 0, and nothing else");
  // the note screen gets the same text, and the Hashavshevet tab shows it on the sent row
  const shown = must(await api.getDelivery(free.id));
  assert.deepEqual(splitGuardText(shown.hashGuard).zero, ["52293C"]);
  assert.equal(shown.lines.some((l) => l.itemCode === "52293C"), true, "the line the label is shown on");
  assert.deepEqual(splitGuardText(must(await api.listHashExport()).sent.find((r) => r.id === free.id)!.guard).zero, ["52293C"]);

  // warn mode: the same (no price = an empty price; a typed 0 is a price and says nothing, CTO 24.11)
  const other = await issuedNote(plantId, "לקוח ד", { code: "FREE-2", description: "מתנה" });
  await raw(`update orders set spec = jsonb_set(spec::jsonb, '{unitPrice}', '""')::text where id = $1`, [other.orderId]);
  must(await api.setHashGuardMode({ mode: "warn" }));
  const sent = await call("files", { ids: [other.id], items: ["52293C", "FREE-2"] });
  assert.equal(sent.notes.length, 1);
  assert.match(sent.guard[0].warn.join(" "), /נשלחת במחיר 0: FREE-2/);
});

test("D + log: the Masofon2 log comes back on the failed note (screen, history and bot API); one note can be resent, never bulk, never twice at once, never one already in Hashavshevet", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח שליחה", { code: "RS-1", description: "קופסה" });
  const files = await call("files", { ids: [a.id], items: ["RS-1"] });
  // after the batch the agent sends the Masofon2 log with the failure
  await call("report", { batch: files.batch, errLog: "Stock021: מחיר לא תקין\nשורה 1", results: [{ id: a.id, error: "לא נמצאה בחשבשבת אחרי הקליטה" }] });
  const failed = await row(a.id);
  assert.equal(failed.hash_status, "failed");
  assert.match(failed.hash_error, /יומן Masofon2: Stock021: מחיר לא תקין \| שורה 1/);
  assert.match(must(await api.getDelivery(a.id as never)).hashError, /Stock021/);

  const { key } = must(await api.createLogisticsBotKey());
  const bot = async (action: string, query = "", body?: object) => {
    const res = await handleLogisticsBot(new Request(`http://x/api/bot/${action}${query ? `?${query}` : ""}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }), action);
    return { status: res.status, body: (await res.json()) as any };
  };
  const listed = await bot("hash/status", "state=failed");
  assert.equal(listed.status, 200);
  const mine = listed.body.notes.find((n: { id: string }) => n.id === a.id);
  assert.equal(mine.state, "failed");
  assert.match(mine.error, /Stock021/);
  assert.equal((await bot("hash/status", `no=${encodeURIComponent(mine.docNo)}`)).body.notes.length, 1);
  assert.equal((await bot("hash/status", "state=nope")).status, 400);

  // the bot may not resend until the owner gives the scope
  assert.equal((await bot("hash/resend", "", { id: a.id })).status, 403);
  must(await api.setLogisticsBotHashScope({ on: true } as never));
  assert.equal((await bot("whoami")).body.scopes.includes("hash:write"), true);
  // never a list
  assert.equal((await bot("hash/resend", "", { ids: [a.id] })).status, 400);
  assert.equal((await bot("hash/resend", "", {})).status, 400);
  assert.equal((await bot("hash/resend", "", { id: "nope" })).status, 400);
  // one note: back in the queue
  const first = await bot("hash/resend", "", { id: a.id });
  assert.equal(first.status, 200);
  assert.equal(first.body.state, "queued");
  const queued = await row(a.id);
  assert.deepEqual([queued.hash_sent_at, queued.hash_status, queued.hash_error], [null, "", ""]);
  // idempotent: again is a no-op
  const again = await bot("hash/resend", "", { docNo: first.body.docNo });
  assert.equal(again.status, 200);
  assert.equal(again.body.state, "already-queued");
  // sent a minute ago and the report did not come: not again
  await call("files", { ids: [a.id], items: ["RS-1"] });
  const inFlight = await bot("hash/resend", "", { id: a.id });
  assert.equal(inFlight.status, 400);
  assert.match(inFlight.body.error, /לפני פחות מ־20 דקות/);
  // imported: never
  await call("report", { batch: "x", results: [{ id: a.id, stockId: 98123, documentId: 10 }] });
  const imported = await bot("hash/resend", "", { id: a.id });
  assert.equal(imported.status, 400);
  assert.match(imported.body.error, /כבר נקלטה בחשבשבת.*98123/);
  // the audit: the log of the note and the shared action log (as the bot)
  const events = (await raw(`select detail from delivery_events where delivery_id = $1 and detail like 'שליחה חוזרת לחשבשבת%'`, [a.id])) as { detail: string }[];
  assert.equal(events.length, 1);
  const actions = (await raw(`select actor_kind, ok from delivery_actions where plant_id = $1 and action = 'hash/resend'`, [plantId])) as { actor_kind: string; ok: boolean }[];
  assert.ok(actions.length >= 4 && actions.every((r) => r.actor_kind === "bot"));
  // the screen route (owner / admin): same rules, and the owner alone gives the scope
  const b = await issuedNote(plantId, "לקוח שליחה", { code: "RS-2", description: "קופסה" });
  await call("files", { ids: [b.id], items: ["RS-2"] });
  await raw(`update deliveries set hash_status = 'failed', hash_error = 'x', hash_sent_at = now() - interval '2 hours' where id = $1`, [b.id]);
  const byUser = must(await api.resendHashNote({ id: b.id } as never));
  assert.equal(byUser.state, "queued");
  assert.equal(((await raw(`select count(*)::int as n from delivery_actions where plant_id = $1 and action = 'hashResend' and actor_kind = 'user'`, [plantId]))[0] as { n: number }).n, 1);
  await assert.rejects(async () => api.resendHashNote({ ids: [b.id] } as never), /לתעודה אחת בכל בקשה/);
});

test("D: at most 3 resends of a note a day and 10 an hour in a plant", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח מגבלה", { code: "LIM-1", description: "קופסה" });
  const { resendNoteCore } = await import("@/lib/mes/hash-resend.server");
  const actor = { plantId, userId: "u", displayName: "בדיקה" };
  for (let i = 0; i < 3; i++) {
    await call("files", { ids: [a.id], items: ["LIM-1"] });
    await raw(`update deliveries set hash_status = 'failed', hash_sent_at = now() - interval '1 hour' where id = $1`, [a.id]);
    assert.equal((await resendNoteCore(actor, { id: a.id, docNo: "" })).state, "queued");
  }
  await call("files", { ids: [a.id], items: ["LIM-1"] });
  await raw(`update deliveries set hash_status = 'failed', hash_sent_at = now() - interval '1 hour' where id = $1`, [a.id]);
  await assert.rejects(resendNoteCore(actor, { id: a.id, docNo: "" }), /3 פעמים ביממה/);
});
