// לפני השליחה לחשבשבת: מה שאפשר לתקן תוקן, עם הערה; תעודה נעצרת רק כשאין דרך לשלוח אותה (CTO 24.11.2026, תוכנית A, ברירות המחדל שאושרו).
// rules/hash-fit.ts: טקסט ארוך נחתך בגבול מילה, כמות מעל 999,999 מתפצלת, שורה שנמסרה 0 לא נשלחת, אסמכתא ארוכה = 0, כרטיס חשבון חדש מתוקן.
// כאן גם המסלול המלא: ריצת files של הסוכן וההורדה הידנית, תעודה בלי מק״ט שנעצרת ומשתחררת כשמשלימים מק״ט בהזמנה, ומשימה על תעודה שנעצרה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { buildHashAccounts, type HashAccountCard } from "@/lib/mes/hash-cards";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { buildHashMove, encode1255, type HashLine } from "@/lib/mes/hashavshevet";
import { FIXED_PREFIX, prepareAccount, prepareNote } from "@/lib/mes/rules/hash-fit";
import { guardNote } from "@/lib/mes/rules/hash-guard";
import { IMOVEIN } from "@/lib/mes/rules/hash-limits";
import { splitGuardText } from "@/lib/mes/rules/hash-zero-price";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const RLM = String.fromCharCode(0x200f);

const line = (over: Partial<HashLine> = {}): HashLine => ({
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
  details: "תעודת משלוח 26/M00100",
  itemCode: "IT-1",
  altKey: "Dot167362",
  itemName: "קופסה",
  qty: 1500,
  price: 2.5,
  jobNo: "1003335",
  lineNo: 1,
  ...over,
});

/** שדה ברשומה לפי ה־PRM, בבתים כמו ש־Masofon2 קורא */
function fieldOf(file: { doc: string; prm: string }, row: number, record = 0): string {
  const rows = file.prm.split("\r\n");
  const [from, to] = rows[row - 1]!.trim().split(/\s+/).map(Number);
  const bytes = Buffer.from(encode1255(file.doc.split("\r\n")[record]!));
  return new TextDecoder("windows-1255").decode(bytes.subarray(from! - 1, to));
}

test("a text field longer than its place is cut at a word, never in a word, with a remark naming it; every later field stays in place; a second pass changes nothing", () => {
  const longOrder = "הזמנה מספר שבע מאות ועוד הערות של הלקוח לאורך השורה כולה";
  const p = prepareNote([line({ customerOrder: longOrder, lineDetails: "גרינברג מטוגנים" })]);
  const order = p.lines[0]!.customerOrder;
  assert.ok(order.length <= 50 && longOrder.startsWith(order) && longOrder[order.length] === " ");
  assert.deepEqual(p.fixed, [`${FIXED_PREFIX}הזמנת הלקוח (IT-1, פקע 1003335) קוצר ל־50 תווים (היו ${longOrder.length})`]);
  const f = buildHashMove(p.lines, "2026-11-12");
  assert.equal(fieldOf(f, IMOVEIN.customerOrder.row).trimEnd(), order);
  assert.equal(fieldOf(f, IMOVEIN.vatFree.row), "0", "an earlier field is where the PRM says");
  assert.equal(fieldOf(f, IMOVEIN.lineDetails.row).trim(), "גרינברג מטוגנים", "a later field is where the PRM says (row 71: the line's details since the owner 25.11)");
  assert.deepEqual(guardNote(p.lines, {}).hard, [], "nothing holds it");
  const again = prepareNote(p.lines);
  assert.deepEqual(again.lines, p.lines);
  assert.deepEqual(again.fixed, []);
});

test("a description over 100 is not cut here (CTO 25.11, after plan A): the file writes its first 100 characters and the guard warns, the same text the order window shows", () => {
  const long = "קופסה לבנה עם חלון ומכסה ".repeat(6).trim();
  const p = prepareNote([line({ itemName: long })]);
  assert.equal(p.lines[0]!.itemName, long, "kept whole in GOLD FLOW");
  assert.deepEqual(p.fixed, []);
  const f = buildHashMove(p.lines, "2026-11-12");
  assert.equal(fieldOf(f, IMOVEIN.itemName.row), long.slice(0, 100), "the first 100 characters, cut inside a word if it falls there");
  assert.equal(fieldOf(f, IMOVEIN.lineNo.row).trim(), "1", "a later field is in place");
  const g = guardNote(p.lines, {});
  assert.deepEqual(g.hard, []);
  assert.match(g.warn.join(), /תיאור ארוך מ־100 תווים, נחתך בחשבשבת: IT-1/);
});

test("a quantity over 999,999 becomes several lines of the same item, price and job (the 6.3 field would have written 123,456 for 1,234,567); line numbers follow", () => {
  const p = prepareNote([line({ qty: 1_500_000 }), line({ itemCode: "IT-2", qty: 10, lineNo: 2 })]);
  assert.deepEqual(p.lines.map((l) => [l.itemCode, l.qty, l.lineNo]), [["IT-1", 999_999, 1], ["IT-1", 500_001, 2], ["IT-2", 10, 3]]);
  assert.match(p.fixed.join(), /שורה IT-1, פקע 1003335: כמות 1,500,000 פוצלה ל־2 שורות \(עד 999,999 בשורה בחשבשבת\)/);
  const f = buildHashMove(p.lines, "2026-11-12");
  assert.equal(fieldOf(f, IMOVEIN.qty.row, 0).trim(), "999999.000");
  assert.equal(fieldOf(f, IMOVEIN.qty.row, 1).trim(), "500001.000");
  assert.deepEqual(guardNote(p.lines, {}).hard, []);
  // unprepared, the guard still holds it: the field would write another number
  assert.match(guardNote([line({ qty: 1_500_000 })], {}).hard!.join(), /כמות גדולה/);
});

test("a partial-delivery line delivered 0 is left out (an import refuses quantity 0), with a remark; the rest of the note goes", () => {
  const p = prepareNote([line({ itemCode: "IT-1", deliveredZero: true, qty: 0 }), line({ itemCode: "IT-2", lineNo: 2 })]);
  assert.deepEqual(p.lines.map((l) => [l.itemCode, l.lineNo]), [["IT-2", 1]]);
  assert.match(p.fixed.join(), /שורה IT-1, פקע 1003335 לא נשלחה: נמסרה כמות 0/);
  // a note where everything was delivered 0 has nothing to send: it holds, with the reason
  const none = prepareNote([line({ deliveredZero: true, qty: 0 })]);
  assert.match(guardNote(none.lines, {}).hard!.join(), /תעודה בלי שורות לשליחה/);
});

test("the customer's order number of more than 9 digits: אסמכתא 2 is 0 with a remark, the full number stays in 'הזמנת לקוח:'", () => {
  const p = prepareNote([line({ customerOrder: "4500048562", orderRef: 0 })]);
  assert.equal(p.lines[0]!.orderRef, 0);
  assert.match(p.fixed.join(), /אסמכתא 2 נשלחה ריקה: מספר ההזמנה 4500048562 ארוך מ־9 ספרות/);
  assert.equal(fieldOf(buildHashMove(p.lines, "2026-11-12"), IMOVEIN.customerOrder.row).trim(), "4500048562");
  assert.deepEqual(prepareNote([line({ customerOrder: "PO-12345", orderRef: 12345 })]).fixed, [], "a short number is not touched");
});

test("document-level text is fixed once per note; invisible marks leave the item code (with a remark) and characters the file can't hold are named", () => {
  const name = "לקוח עם שם ארוך מאוד שלא נכנס בשדה של חמישים תווים בחשבשבת";
  const p = prepareNote([line({ customerName: name }), line({ customerName: name, itemCode: `IT-2${RLM}`, itemName: "קופסה 😀", lineNo: 2 })]);
  assert.ok(p.lines.every((l) => l.customerName.length <= 50 && name.startsWith(l.customerName)));
  assert.equal(p.fixed.filter((t) => t.includes("שם הלקוח")).length, 1, "one remark for the note, not one per line");
  assert.equal(p.lines[1]!.itemCode, "IT-2");
  assert.match(p.fixed.join(), /מק״ט IT-2: הוסרו סימנים נסתרים/);
  assert.match(p.fixed.join(), /תיאור הפריט \(IT-2, פקע 1003335\): 😀 לא עובר לחשבשבת, נכתב רווח/);
  // remarks never contain the separator of the saved text
  assert.ok(p.fixed.every((t) => !t.includes(" · ")));
  assert.deepEqual(splitGuardText(p.fixed.join(" · ")).fixed.length, p.fixed.length);
});

test("a new customer account: long fields are cut at a word with a remark; a 9-digit number that is not an Israeli ID is not sent as the VAT dealer number", () => {
  const card: HashAccountCard = {
    key: "10500",
    name: "לקוח עם שם ארוך מאוד שלא נכנס בשדה של חמישים תווים בחשבשבת",
    sortCode: 100,
    phone: "04-1234567",
    address: "רחוב",
    city: "קריית שמונה עלית מערב",
    agent: 0,
    taxId: "123456789",
    email: "a@b.co",
  };
  const p = prepareAccount(card);
  assert.ok(p.card.name.length <= 50);
  assert.ok(p.card.city.length <= 20 && card.city.startsWith(p.card.city));
  assert.match(p.fixed.join(), /שם החשבון קוצר ל־50/);
  assert.match(p.fixed.join(), /עיר בכרטיס החשבון קוצר ל־20/);
  assert.match(p.fixed.join(), /עוסק מורשה לא נשלח לכרטיס החשבון: 123456789 אינו מספר זהות ישראלי/);
  assert.equal(buildHashAccounts([p.card]).dat.split("\r\n")[0]!.length, buildHashAccounts([card]).dat.split("\r\n")[0]!.length, "the record keeps its length");
  assert.deepEqual(prepareAccount({ ...card, name: "קצר", city: "חיפה", taxId: "123456782" }).fixed, [], "a valid ID and short fields: nothing to say");
});

// ───────── המסלול המלא: הסוכן (files) וההורדה הידנית ─────────

let seq = 0;
async function plant() {
  const uid = `hf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תיקונים" }));
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  return { plantId: p.plantId, call };
}

async function job(plantId: string, customer: string, o: { code: string; description: string; qty?: number; orderNo?: string; price?: string }) {
  const jobNo = String(650000 + Math.floor(Math.random() * 20000) + ++seq);
  const qty = o.qty ?? 100;
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: o.orderNo ?? `PO-${jobNo}`, customer, itemCode: o.code, description: o.description, qty, dueDate: israelYmd(), spec: { unitPrice: o.price ?? "2.5" } } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10434') on conflict (plant_id, name) do update set customer_no = '10434'`, [crypto.randomUUID(), plantId, customer]);
  return { orderId, jobNo, qty };
}

async function note(orders: { orderId: string; qty: number }[]) {
  const id = must(await api.createDelivery({ lines: orders.map((o) => ({ orderId: o.orderId, qty: o.qty })) } as never)).id as string;
  must(await api.issueDelivery({ id } as never));
  return id;
}

const row = async (id: string) => (await raw(`select hash_sent_at, hash_status, hash_guard from deliveries where id = $1`, [id]))[0] as { hash_sent_at: string | null; hash_status: string; hash_guard: string };
const events = async (id: string) => ((await raw(`select detail from delivery_events where delivery_id = $1 order by created_at`, [id])) as { detail: string }[]).map((e) => e.detail).join("\n");
const docOf = (files: Record<string, any>) => ({ doc: Buffer.from(files.imovein.doc, "base64").toString("latin1"), prm: files.imovein.prm as string });

test("through the agent's run: a line with no item code holds the note (task for administration); completing the item code on the order line sends it and closes the task", async () => {
  const { plantId, call } = await plant();
  // מ־25.11 הזמנה בלי מק״ט לא נשמרת (order-hash-checks): כאן — שורה מהזמנה שנפתחה לפני הכלל, עם "—"
  const j = await job(plantId, "לקוח מק״ט", { code: "DASH-TMP", description: "שורה בלי מק״ט" });
  const id = await note([j]);
  await raw(`update orders set item_code = '—' where id = $1`, [j.orderId]);
  await raw(`update delivery_lines set item_code = '—' where delivery_id = $1`, [id]);
  const held = await call("files", { ids: [id], items: [] });
  assert.equal(held.notes.length, 0);
  assert.equal(held.guard[0].stopped, true);
  assert.match(held.guard[0].hard.join(), /שורה בלי מק״ט \(שורה בלי מק״ט\) — השלימו מק״ט בשורת ההזמנה/);
  const tasks = (await raw(`select status, assignee_role, priority, title, delivery_id from tasks where plant_id = $1 and rule_id = $2`, [plantId, `hash-held:${id}`])) as { status: string; assignee_role: string; priority: string; title: string; delivery_id: string }[];
  assert.equal(tasks.length, 1);
  assert.deepEqual([tasks[0]!.status, tasks[0]!.assignee_role, tasks[0]!.priority, tasks[0]!.delivery_id], ["todo", "admin", "high", id]);
  assert.match(tasks[0]!.title, /לא נשלחה לחשבשבת/);
  // the next run does not open a second task
  await call("files", { ids: [id], items: [] });
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and rule_id = $2`, [plantId, `hash-held:${id}`])) as { n: number }[])[0]!.n, 1);
  // the order line gets its item code (order window): the note goes with it, says where the code came from, and the task closes
  await raw(`update orders set item_code = 'FIX-1' where id = $1`, [j.orderId]);
  const pending = (await call("pending", {})).notes as { id: string; items: { code: string }[] }[];
  assert.deepEqual(pending.find((n) => n.id === id)!.items.map((i) => i.code), ["FIX-1"], "the agent looks up the code that will be in the file");
  const sent = await call("files", { ids: [id], items: ["FIX-1"] });
  assert.equal(sent.notes.length, 1);
  assert.equal(fieldOf(docOf(sent.files), IMOVEIN.itemCode.row).trim(), "FIX-1");
  assert.match((await row(id)).hash_guard, /תוקן לחשבשבת: מק״ט FIX-1 מההזמנה \(פקע \d+\): בשורת התעודה לא היה מק״ט/);
  assert.equal(((await raw(`select status from tasks where plant_id = $1 and rule_id = $2`, [plantId, `hash-held:${id}`])) as { status: string }[])[0]!.status, "done");
});

test("a note held only because its item has no card in Hashavshevet opens no task (the owner 25.11: alerts_log only); one held for something to fix by hand does", async () => {
  delete process.env.HASH_ITEM_CARDS_AUTO;
  const { plantId, call } = await plant();
  const j = await job(plantId, "לקוח כרטיס חסר", { code: "NOCARD-9", description: "קופסה" });
  const id = await note([j]);
  const held = await call("files", { ids: [id], items: [], cardsFirst: true });
  assert.equal(held.notes.length, 0);
  assert.match(held.guard[0].hard.join(), /פריט חסר בחשבשבת: NOCARD-9/);
  const tasks = async (noteId: string) => (await raw(`select status from tasks where plant_id = $1 and rule_id = $2`, [plantId, `hash-held:${noteId}`])) as { status: string }[];
  assert.deepEqual(await tasks(id), [], "no task for a missing card");
  assert.equal(((await raw(`select count(*)::int as n from alerts_log where project = $1 and kind = 'missing-item'`, [plantId])) as { n: number }[])[0]!.n, 1, "the alert instead");
  // the same note, also with a duplicate in Hashavshevet (a person has to look): a task, without the missing-card reason in it
  await call("files", { ids: [id], items: [], cardsFirst: true, existing: { [id]: "ת.מ. סוכן, מזהה 5" } });
  const open = (await raw(`select status, description from tasks where plant_id = $1 and rule_id = $2`, [plantId, `hash-held:${id}`])) as { status: string; description: string }[];
  assert.equal(open.length, 1);
  assert.match(open[0]!.description, /כבר קיימת בחשבשבת/);
  assert.doesNotMatch(open[0]!.description, /פריט חסר בחשבשבת/);
  // back to only the missing card: the task closes
  await call("files", { ids: [id], items: [], cardsFirst: true });
  assert.deepEqual((await tasks(id)).map((t) => t.status), ["done"]);
});

test("through the agent's run: a quantity over 999,999 goes as two records and the import compares as one; a line delivered 0 is left out; a 10-digit PO goes with אסמכתא 2 = 0; every fix is on the note", async () => {
  const { plantId, call } = await plant();
  const big = await job(plantId, "לקוח גדול", { code: "BIG-1", description: "מדבקה", qty: 1_500_000, orderNo: "4500048562" });
  const small = await job(plantId, "לקוח גדול", { code: "SML-1", description: "קופסה", qty: 100 });
  const id = await note([big, small]);
  // the customer signed for 0 of the small line (partial delivery): it is not invoiced
  await raw(`update delivery_lines set delivered_at = now(), delivered_qty = 0 where delivery_id = $1 and item_code = 'SML-1'`, [id]);
  const sent = await call("files", { ids: [id], items: ["BIG-1", "SML-1"] });
  assert.equal(sent.notes.length, 1);
  assert.equal(sent.guard[0].stopped, false);
  const f = docOf(sent.files);
  const records = f.doc.split("\r\n").filter(Boolean);
  assert.equal(records.length, 2, "two records for the big line, none for the line delivered 0");
  assert.deepEqual([0, 1].map((r) => fieldOf(f, IMOVEIN.qty.row, r).trim()), ["999999.000", "500001.000"]);
  assert.deepEqual([0, 1].map((r) => fieldOf(f, IMOVEIN.itemCode.row, r).trim()), ["BIG-1", "BIG-1"]);
  assert.equal(fieldOf(f, IMOVEIN.orderRef.row).trim(), "0");
  assert.equal(fieldOf(f, IMOVEIN.customerOrder.row).trim(), "4500048562");
  const fixed = splitGuardText((await row(id)).hash_guard).fixed.join("\n");
  assert.match(fixed, /כמות 1,500,000 פוצלה ל־2 שורות/);
  assert.match(fixed, /SML-1.* לא נשלחה: נמסרה כמות 0/);
  assert.match(fixed, /אסמכתא 2 נשלחה ריקה/);
  assert.match(await events(id), /תוקן לחשבשבת: .*פוצלה/, "in the note's history");
  // the report: Hashavshevet has the big item once (1,500,000) — compared with what was sent, it is equal
  await call("report", { batch: sent.batch, results: [{ id, stockId: 99001, documentId: 10, doc: { count: 1, status: 1, documentId: 10, lines: [{ item: "BIG-1", qty: 999_999, price: 2.5 }, { item: "BIG-1", qty: 500_001, price: 2.5 }] } }] });
  assert.equal(must(await api.listHashExport()).sent.find((r) => r.id === id)!.check, "ok");
});

test("the manual download applies the same fixes and says so: a 10-digit PO goes with אסמכתא 2 = 0, the history has the remark; a description over 100 goes as its first 100 with the warning", async () => {
  const { plantId } = await plant();
  const j = await job(plantId, "לקוח ידני", { code: "MAN-1", description: "מגש", orderNo: "4500048562" });
  const id = await note([j]);
  // מ־25.11 הזמנה עם תיאור מעל 100 לא נשמרת (order-hash-checks): כאן — שורה מהזמנה שנפתחה לפני הכלל
  const long = "מגש פלסטיק שקוף עם מכסה ".repeat(6).trim();
  await raw(`update orders set description = $2 where id = $1`, [j.orderId, long]);
  await raw(`update delivery_lines set description = $2 where delivery_id = $1`, [id, long]);
  const out = must(await api.exportHash({ ids: [id] }));
  assert.equal(out.count, 1);
  assert.match(out.warnings.join(), /תוקן לחשבשבת: אסמכתא 2 נשלחה ריקה: מספר ההזמנה 4500048562/);
  assert.match(out.warnings.join(), /תיאור ארוך מ־100 תווים, נחתך בחשבשבת: MAN-1/);
  const file = { doc: out.doc, prm: out.prm };
  assert.equal(fieldOf(file, IMOVEIN.orderRef.row).trim(), "0");
  assert.equal(fieldOf(file, IMOVEIN.customerOrder.row).trim(), "4500048562");
  assert.equal(fieldOf(file, IMOVEIN.itemName.row), long.slice(0, 100));
  assert.match(await events(id), /תוקן לחשבשבת: אסמכתא 2/);
});
