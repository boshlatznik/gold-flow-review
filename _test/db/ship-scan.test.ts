// סריקת משטחים לטיוטת תעודת משלוח (משתמש, 19.10.2026): כל סריקה לטיוטה, ובאישור — תעודה אחת על כל מה שנסרק.
// 12 הבדיקות מהאפיון, ועוד: הפורמט WO|פקע|P|משטח, יעד אחר באותו לקוח, וקוד מספר פקע לבד (בחירת משטח).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, control } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { foldLines, gsmOf, palletCartons, parsePalletCode, scaledCartonKg } from "@/lib/mes/rules/ship-scan";
import { canScanPallets, canSignNotes } from "@/lib/mes/rules/roles";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 200)}`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

async function plant(name = "מחסנאי") {
  const uid = `ss-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל משלוחים" }));
  return { ...p, uid };
}

/** עוד מחסנאי באותו מפעל (מנהל משלוחים) */
async function secondWorker(plantId: string, name: string, roles = "admin") {
  const uid = `ss-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'manager', $4)`, [uid, plantId, name, roles]);
  return uid;
}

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
/** פקע עם משטחים שיצאו מהאריזה ל"ממתין למשלוח". perCarton — יח׳ בקרטון באריזה */
async function shipJob(o: { customer: string; item: string; qty: number; pallets: number[]; perCarton?: number; gsm?: number; centers?: string[]; spec?: object; orderNo?: string }) {
  const jobNo = freshJobNo(250000, 60000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: o.orderNo ?? `PO-${jobNo}`, customer: o.customer, itemCode: o.item, description: `קופסה ${o.item}`, qty: o.qty, gross: o.qty, dueDate: "2026-12-01" }));
  if (o.perCarton || o.gsm) await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ pack: { perCarton: String(o.perCarton ?? "") }, paper: { gsm: String(o.gsm ?? "") } })]);
  if (o.spec) await raw(`update orders set spec = $2 where id = $1`, [orderId, JSON.stringify(o.spec)]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: o.qty, gross: o.qty }));
  const centers = o.centers ?? ["pack"];
  must(await api.saveRoute({ woId, centers }));
  must(await api.releaseWork([woId]));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id;
  must(await api.startSetup({ woId, machineId: `${plantId}-${centers[0]}` }));
  must(await api.startRun(woId));
  const subs: string[] = [];
  for (const q of o.pallets) subs.push(must(await createPallet({ woId, qty: q, print: false } as never)).destWoNo);
  return { jobNo, orderId, woId, subs };
}

const scan = (code: string, samePlace = false) => api.scanPallet({ code, samePlace } as never) as Promise<R<api.ScanReply>>;
const draftOf = async () => must(await api.getScanDrafts())[0] ?? null;

test("the scanned code: 245356/3, the old 245356/מ3, WO|245356|P|3 — one pallet; 245356 alone — pick a pallet; cartons and folding", () => {
  assert.deepEqual(parsePalletCode("245356/3"), { woNo: "245356/3" });
  assert.deepEqual(parsePalletCode("245356/מ3"), { woNo: "245356/3" });
  assert.deepEqual(parsePalletCode("WO|245356|P|3"), { woNo: "245356/3" });
  assert.deepEqual(parsePalletCode(" wo|245356|p|3 "), { woNo: "245356/3" });
  assert.deepEqual(parsePalletCode("245356"), { jobNo: "245356" });
  assert.deepEqual(parsePalletCode("COMB/0015"), { jobNo: "COMB/0015" });
  assert.equal(parsePalletCode("שלום"), null);
  assert.equal(palletCartons(1000, 300, 0), 4, "rounded up");
  assert.equal(palletCartons(1000, 300, 7), 7, "reported cartons win");
  assert.equal(palletCartons(1000, 0, 0), 0, "unknown");
  const p = (woNo: string, orderId: string, qty: number) => ({ woId: woNo, woNo, orderId, itemCode: orderId, description: "", orderNo: "", qty, cartons: qty / 100, perCarton: 100, parts: [{ count: qty / 100, units: 100 }], split: "" });
  const lines = foldLines([p("245356/1", "A", 300), p("245356/2", "A", 300), p("245357/1", "A", 200), p("245356/3", "B", 100)]);
  assert.deepEqual(lines.map((l) => [l.jobNo, l.orderId, l.qty, l.cartons, l.pallets]), [["245356", "A", 600, 6, 2], ["245357", "A", 200, 2, 1], ["245356", "B", 100, 1, 1]], "same item in two jobs — two lines");
});

test("1, 4, 12: three pallets of one item → one line (qty, cartons and pallets = the three); the same code twice — once; a removed pallet leaves the line; the pallets leave the waiting list", async () => {
  await plant();
  const j = await shipJob({ customer: "לקוח ד", item: "SC-1", qty: 1000, pallets: [300, 300, 250, 150], perCarton: 100 });
  for (const s of j.subs) assert.equal((await scan(s)).ok, true, `scan ${s}`);
  // 4: אותו ברקוד פעמיים
  fails(await scan(j.subs[0]!), /כבר נסרק/);
  let d = (await draftOf())!;
  assert.equal(d.pallets.length, 4);
  assert.equal(d.totals.qty, 1000, "not doubled");
  // 12: הסרת משטח לפני אישור
  d = must(await api.removeScanPallet({ woId: d.pallets[3]!.woId } as never))[0]!;
  assert.deepEqual([d.totals.pallets, d.totals.qty, d.totals.cartons, d.totals.lines], [3, 850, 9, 1]);
  // משקל קרטון שלא נשמר אף פעם — שאלה אחת
  const ask = must(await api.confirmScanDraft({ weights: {} } as never)) as api.ConfirmReply;
  assert.equal(ask.kind, "need");
  assert.deepEqual((ask as { weights: { itemCode: string }[] }).weights.map((w) => w.itemCode), ["SC-1"]);
  const done = must(await api.confirmScanDraft({ weights: { "SC-1": 5.5 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  assert.equal(done.kind, "done");
  const doc = must(await api.getDelivery(done.deliveryId));
  assert.equal(doc.status, "issued", "confirm = issued");
  assert.equal(doc.lines.length, 1);
  assert.equal(doc.lines[0]!.qty, 850);
  assert.deepEqual([doc.pallets, doc.cartons, doc.weightKg], [3, 9, 46.8], "8 full cartons and half a carton × 5.5 kg");
  const line = (await raw(`select pallets, cartons, weight_kg::float as kg from delivery_lines where delivery_id = $1`, [done.deliveryId]))[0] as any;
  assert.deepEqual([line.pallets, line.cartons, line.kg], [3, 9, 46.8]);
  // המשטחים יצאו — סריקה חוזרת נדחית; המשטח שהוסר — עדיין בממתין
  fails(await scan(j.subs[0]!), /יצא בתעודה/);
  assert.equal((await scan(j.subs[3]!)).ok, true, "the removed pallet is still waiting");
  assert.equal(must(await api.listShipCandidates()).find((c) => c.id === j.orderId)?.qty, 150, "only the unscanned pallet is left waiting");
  // המשקל נשמר לפעם הבאה
  const again = must(await api.confirmScanDraft({ weights: {} } as never)) as api.ConfirmReply;
  assert.equal(again.kind, "done", "the carton weight was kept — no question");
});

test("2, 3: two items of one order → two lines, each with its own pallets and cartons; a pallet of another customer opens its own draft and this one does not change", async () => {
  await plant();
  const a = await shipJob({ customer: "לקוח ב", item: "A-1", qty: 600, pallets: [300, 300], perCarton: 100, orderNo: "PO-TWO" });
  const b = await shipJob({ customer: "לקוח ב", item: "B-1", qty: 400, pallets: [400], perCarton: 200, orderNo: "PO-TWO" });
  const other = await shipJob({ customer: "לקוח אחר", item: "Z-1", qty: 100, pallets: [100] });
  for (const s of [...a.subs, ...b.subs]) must(await scan(s));
  const before = (await draftOf())!;
  must(await scan(other.subs[0]!));
  assert.equal((await draftOf())!.customer, "לקוח אחר", "its own draft, the last scanned first");
  assert.deepEqual(must(await api.getScanDrafts())[1]!.totals, before.totals, "the draft did not change");
  const done = must(await api.confirmScanDraft({ weights: { "A-1": 4, "B-1": 6 }, scanId: before.id } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  const doc = must(await api.getDelivery(done.deliveryId));
  assert.equal(doc.lines.length, 2);
  assert.deepEqual([doc.pallets, doc.cartons, doc.weightKg], [0, 0, 36], "no sum of pallets or cartons between lines; 6×4 + 2×6 kg");
  assert.deepEqual(doc.lines.map((l) => [l.itemCode, l.pallets, l.cartons]).sort(), [["A-1", 2, 6], ["B-1", 1, 2]], "each line its own");
});

test("5, 11: a pallet still in packing is refused (it stays there); a pallet in another warehouse worker's draft is refused with his name", async () => {
  const p = await plant("דני");
  const inPack = await shipJob({ customer: "לקוח ד", item: "P-1", qty: 500, pallets: [500], centers: ["glue", "pack"] });
  fails(await scan(inPack.subs[0]!), /עדיין באריזה/);
  const step = (await raw(`select s.center_id from route_steps s join work_orders w on w.id = s.work_order_id where w.wo_no = $1 and s.status = 'active'`, [inPack.subs[0]]))[0] as any;
  assert.equal(step.center_id, "pack", "still in packing");
  const j = await shipJob({ customer: "לקוח ד", item: "P-2", qty: 200, pallets: [200] });
  must(await scan(j.subs[0]!));
  const yossi = await secondWorker(p.plantId, "יוסי");
  asUser(yossi);
  fails(await scan(j.subs[0]!), /בטיוטה פתוחה של דני/);
  assert.equal(await draftOf(), null, "nothing in his draft");
  asUser(p.uid);
  assert.equal((await draftOf())!.pallets.length, 1, "Dani's draft is intact");
});

test("6, 7: the draft survives (another session sees it); cancel — the pallets go back to waiting, no delivery", async () => {
  const p = await plant();
  const j = await shipJob({ customer: "לקוח ד", item: "C-1", qty: 400, pallets: [200, 200] });
  for (const s of j.subs) must(await scan(s));
  asUser(p.uid); // "סגירת הדפדפן וחזרה"
  assert.equal((await draftOf())!.pallets.length, 2);
  const docs = Number(((await raw(`select count(*)::int as n from deliveries where plant_id = $1`, [p.plantId])) as any[])[0].n);
  must(await api.cancelScanDraft({} as never));
  assert.equal(await draftOf(), null);
  assert.equal(Number(((await raw(`select count(*)::int as n from deliveries where plant_id = $1 and status <> 'cancelled'`, [p.plantId])) as any[])[0].n), docs - 1, "the draft note was cancelled — no delivery left");
  assert.equal((await scan(j.subs[0]!)).ok, true, "back in waiting — can be scanned again");
});

test("8: no address on the job — taken from the customer card, no question; same order, another destination — asked once", async () => {
  const p = await plant();
  await raw(`insert into customers (id, plant_id, name, address, city, contact, phone) values ($1, $2, 'לקוח לד', 'הרצל 5', 'חיפה', 'רון', '04-1234567')`, [crypto.randomUUID(), p.plantId]);
  const j = await shipJob({ customer: "לקוח לד", item: "AD-1", qty: 100, pallets: [100], orderNo: "PO-PLACE" });
  const far = await shipJob({ customer: "לקוח לד", item: "AD-2", qty: 100, pallets: [100], orderNo: "PO-PLACE", spec: { shipToName: "מרלו״ג צפון", shipAddress: "האלון 3", shipToCity: "קריית שמונה" } });
  must(await scan(j.subs[0]!));
  const asked = must(await scan(far.subs[0]!));
  assert.equal(asked.kind, "place", "another destination — asked");
  assert.equal((await draftOf())!.pallets.length, 1, "not added until answered");
  const done = must(await api.confirmScanDraft({} as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  const doc = must(await api.getDelivery(done.deliveryId));
  assert.match(doc.shipAddress, /הרצל 5/);
  const d = (await raw(`select ship_contact, ship_phone from deliveries where id = $1`, [done.deliveryId]))[0] as any;
  assert.deepEqual([d.ship_contact, d.ship_phone], ["רון", "04-1234567"]);
  // "להוסיף לאותה תעודה" — נכנס
  const added = must(await scan(far.subs[0]!, true));
  assert.equal(added.kind, "added");
});

test("9: partial shipment — 2 of 4 pallets: the line has 2 pallets and their cartons only, the job still waits with the other 2", async () => {
  await plant();
  const j = await shipJob({ customer: "לקוח ד", item: "PT-1", qty: 1000, pallets: [250, 250, 250, 250], perCarton: 50 });
  must(await scan(j.subs[0]!));
  must(await scan(`WO|${j.jobNo}|P|2`));
  const done = must(await api.confirmScanDraft({ weights: { "PT-1": 3 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  const doc = must(await api.getDelivery(done.deliveryId));
  assert.deepEqual([doc.lines[0]!.qty, doc.pallets, doc.cartons], [500, 2, 10], "2 pallets, not 4");
  const left = must(await api.listShipCandidates()).find((c) => c.id === j.orderId);
  assert.equal(left?.qty, 500, "the job still waits with 2 pallets");
  // בעלים 18.11: "צריך להציג כמות משטחים נותרת בנוסף" — 4 משטחים הגיעו, 2 יצאו בתעודה, נותרו 2 (500 יח׳)
  assert.deepEqual([left?.pallets, left?.palletQty, left?.palletsLeft, left?.palletsLeftQty], [4, 1000, 2, 500], "pallets left beside the pallets that arrived");
  const pick = must(await scan(j.jobNo));
  assert.equal(pick.kind, "pick");
  assert.deepEqual((pick as Extract<api.ScanReply, { kind: "pick" }>).pallets.filter((x) => !x.state).map((x) => x.woNo), [j.subs[2], j.subs[3]], "job number alone — the two still waiting");
});

test("10: a foreign customer → English Packing List (P), and its totals of pallets / cartons / weight are from the scan; no HS CODE — asked once and kept on the card", async () => {
  const p = await plant();
  await raw(`insert into customers (id, plant_id, name, address, city, foreign_customer, hs_code, incoterms) values ($1, $2, 'Delta Egypt', 'Industrial Zone', 'Cairo', true, '', 'EXW')`, [crypto.randomUUID(), p.plantId]);
  const j = await shipJob({ customer: "Delta Egypt", item: "EX-1", qty: 2000, pallets: [1000, 1000], perCarton: 500 });
  for (const s of j.subs) must(await scan(s));
  assert.equal((await draftOf())!.lang, "en");
  const ask = must(await api.confirmScanDraft({ weights: { "EX-1": 12 } } as never)) as api.ConfirmReply;
  assert.deepEqual([ask.kind, (ask as { hsCode: boolean }).hsCode], ["need", true]);
  const done = must(await api.confirmScanDraft({ weights: { "EX-1": 12 }, hsCode: "48191000" } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  const doc = must(await api.getDelivery(done.deliveryId));
  assert.equal(doc.lang, "en");
  assert.match(doc.docNo, /\/P\d+$/);
  assert.deepEqual([doc.pallets, doc.cartons, doc.weightKg], [2, 4, 48]);
  const card = (await raw(`select hs_code from customers where plant_id = $1 and name = 'Delta Egypt'`, [p.plantId]))[0] as any;
  assert.equal(card.hs_code, "48191000");
});

test("a cancelled delivery brings its pallets back to waiting", async () => {
  await plant();
  const j = await shipJob({ customer: "לקוח ד", item: "RB-1", qty: 300, pallets: [300] });
  must(await scan(j.subs[0]!));
  const done = must(await api.confirmScanDraft({} as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  fails(await scan(j.subs[0]!), /יצא בתעודה/);
  must(await api.cancelDelivery({ id: done.deliveryId, reason: "טעות בסריקה" } as never));
  assert.equal((await scan(j.subs[0]!)).ok, true, "back in waiting after the cancel");
});

test("carton weight (user, 19.10): weighed once — when the units per carton or the paper weight at the paper station change, the weight changes in the same ratio", async () => {
  assert.equal(scaledCartonKg({ kg: 6, perCarton: 100, gsm: 300 }, { perCarton: 200, gsm: 330 }), 13.2);
  assert.equal(scaledCartonKg({ kg: 6, perCarton: 100, gsm: 300 }, { perCarton: 100, gsm: 300 }), 6, "nothing changed");
  assert.equal(scaledCartonKg({ kg: 6, perCarton: 0, gsm: 0 }, { perCarton: 200, gsm: 330 }), 6, "unknown then — unchanged");
  assert.equal(gsmOf(JSON.stringify({ paper: { gsm: "350 גר׳" } }), ""), 350);
  assert.equal(gsmOf("{}", "300"), 300, "from the order spec");
  await plant();
  const first = await shipJob({ customer: "לקוח ד", item: "W-1", qty: 500, pallets: [500], perCarton: 100, gsm: 300 });
  must(await scan(first.subs[0]!));
  const one = must(await api.confirmScanDraft({ weights: { "W-1": 6 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  assert.equal(must(await api.getDelivery(one.deliveryId)).weightKg, 30, "5 cartons × 6 kg");
  // אותו מק״ט: 200 בקרטון ונייר 330 — 6 × 2 × 1.1 = 13.2 ק״ג לקרטון, בלי לשאול
  const second = await shipJob({ customer: "לקוח ד", item: "W-1", qty: 1000, pallets: [1000], perCarton: 200, gsm: 330 });
  must(await scan(second.subs[0]!));
  const two = must(await api.confirmScanDraft({ weights: {} } as never)) as api.ConfirmReply;
  assert.equal(two.kind, "done", "no question");
  const doc = must(await api.getDelivery((two as Extract<api.ConfirmReply, { kind: "done" }>).deliveryId));
  assert.deepEqual([doc.cartons, doc.weightKg], [5, 66]);
});

test("who scans (user, 19.10: the shipping manager is the warehouse manager — administration and production): admin and production managers scan, a sales manager and a worker without a ship machine are refused", async () => {
  const p = await plant();
  const j = await shipJob({ customer: "לקוח ד", item: "R-1", qty: 200, pallets: [100, 100] });
  asUser(await secondWorker(p.plantId, "מנהל ייצור", "production"));
  assert.equal(must(await scan(j.subs[0]!)).kind, "added", "production manager");
  asUser(await secondWorker(p.plantId, "מנהלת אדמיניסטרציה", "admin"));
  assert.equal(must(await scan(j.subs[1]!)).kind, "added", "admin manager");
  asUser(await secondWorker(p.plantId, "סוכן", "sales"));
  fails(await scan(j.subs[1]!), /למנהל המחסן/);
  assert.equal(canScanPallets({ role: "operator" }, [{ centerId: "glue" }]), false);
  assert.equal(canScanPallets({ role: "operator" }, [{ centerId: "ship" }]), true);
  assert.equal(canScanPallets({ role: "manager", roles: ["owner"] }, []), true);
  // חתימה על כמה תעודות (בעלים 17.11, מוטי): מי שסורק — גם עובד בממתין למשלוח; ספק ומכירות לא
  assert.equal(canSignNotes({ role: "operator" }, [{ centerId: "ship" }]), true);
  assert.equal(canSignNotes({ role: "operator" }, [{ centerId: "glue" }]), false);
  assert.equal(canSignNotes({ role: "operator", partnerId: "sup-1" }, [{ centerId: "ship" }]), false);
  assert.equal(canSignNotes({ role: "manager", roles: ["sales"] }, []), false);
  assert.equal(canSignNotes({ role: "manager", roles: ["production"] }, []), true);
});

test("the draft note (user, 19.10: 'a draft note should open while scanning — the office sees it'): the first pallet opens a draft note with a number, each scan updates its lines; the office sees 'בסריקה אצל …' and cannot issue it; confirm issues that same note; emptied — the note is cancelled; the office cancels it — the scan closes and the pallets go back", async () => {
  const p = await plant("דני");
  const j = await shipJob({ customer: "לקוח ד", item: "DD-1", qty: 900, pallets: [300, 300, 300], perCarton: 100 });
  must(await scan(j.subs[0]!));
  let d = (await draftOf())!;
  assert.ok(d.docId && /M\d+$/.test(d.docNo), `a draft note with a number: ${d.docNo}`);
  const row = async () => must(await api.searchDeliveries({ q: "", status: [], page: 1 } as never)).rows.find((r) => r.id === d.docId);
  let r = (await row())!;
  assert.deepEqual([r.status, r.qty, r.lines, r.scanning], ["draft", 300, 1, "דני"], "the office sees the draft, being scanned");
  must(await scan(j.subs[1]!));
  r = (await row())!;
  assert.equal(r.qty, 600, "updated with the scan");
  const doc = must(await api.getDelivery(d.docId));
  assert.deepEqual([doc.status, doc.pallets, doc.cartons, doc.scanning], ["draft", 2, 6, "דני"]);
  const done = must(await api.confirmScanDraft({ weights: { "DD-1": 4 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  assert.equal(done.deliveryId, d.docId, "the same note, now issued");
  assert.equal(done.docNo, d.docNo);
  assert.equal(must(await api.getDelivery(d.docId)).status, "issued");
  assert.equal((await row())!.scanning, "", "no longer being scanned");
  // התרוקנה — התעודה מבוטלת
  must(await scan(j.subs[2]!));
  d = (await draftOf())!;
  const emptied = d.docId;
  must(await api.removeScanPallet({ woId: d.pallets[0]!.woId } as never));
  assert.equal(must(await api.getDelivery(emptied)).status, "cancelled", "emptied draft — cancelled");
  // המשרד מבטל את טיוטת הסריקה — הסריקה נסגרת, המשטח חוזר
  must(await scan(j.subs[2]!));
  d = (await draftOf())!;
  assert.notEqual(d.docId, emptied, "a new draft note");
  must(await api.cancelDeliveries({ ids: [d.docId], reason: "" } as never));
  assert.equal(await draftOf(), null, "the scan closed with the office cancel");
  assert.equal((await scan(j.subs[2]!)).ok, true, "the pallet is back in waiting");
  // ביטול מהסריקה — גם התעודה
  const last = (await draftOf())!.docId;
  must(await api.cancelScanDraft({} as never));
  assert.equal(must(await api.getDelivery(last)).status, "cancelled");
  void p;
});

test("owner 4.11 ('צריך לאפשר למנהל אדמיניסטרציה - ולבעלים - להפיק כל תעודה מתוך טיוטות'): a draft someone else is scanning is issued from the office, with the same pallets, cartons and weights as from the scan, and the scan closes; who may and who may not", async () => {
  const p = await plant("בעלים");
  const worker = await secondWorker(p.plantId, "דני", "production");
  const admin = await secondWorker(p.plantId, "סוכנת ד", "admin");
  const otherScanner = await secondWorker(p.plantId, "יוסי", "production");
  const sales = await secondWorker(p.plantId, "סוכן", "sales");

  const j = await shipJob({ customer: "לקוח ב", item: "OF-1", qty: 600, pallets: [300, 300], perCarton: 100 });
  asUser(worker);
  must(await scan(j.subs[0]!));
  must(await scan(j.subs[1]!));
  const docId = (await draftOf())!.docId;

  // מי שלא אדמיניסטרציה ולא בעלים: לא
  asUser(otherScanner);
  fails(await api.issueDelivery(docId as never), /לא בתפקיד שלך/);
  asUser(sales);
  fails(await api.issueDelivery(docId as never), /לא בתפקיד שלך/);

  // חסר משקל קרטון: אותה שאלה כמו בסריקה, והכל נשאר כמו שהיה
  asUser(admin);
  const need = must(await api.issueDelivery(docId as never)) as Extract<api.ConfirmReply, { kind: "need" }>;
  assert.deepEqual([need.kind, need.weights.map((w) => w.itemCode), need.hsCode], ["need", ["OF-1"], false]);
  assert.equal(must(await api.getDelivery(docId)).status, "draft");
  assert.equal(must(await api.getDelivery(docId)).scanning, "דני", "the scan is still open");

  assert.equal(must(await api.issueDelivery({ id: docId, weights: { "OF-1": 4 } } as never)), true);
  const doc = must(await api.getDelivery(docId));
  assert.deepEqual([doc.status, doc.scanning], ["issued", ""], "issued, and no longer being scanned");
  assert.deepEqual(doc.lines.map((l) => [l.itemCode, l.qty, l.pallets, l.cartons]), [["OF-1", 600, 2, 6]]);
  assert.equal(doc.weightKg, 24, "6 cartons of 4 kg, as from the scan");
  const row = (await raw(`select issued_by_name, created_by_name from deliveries where id = $1`, [docId]))[0] as any;
  assert.deepEqual([row.issued_by_name, row.created_by_name], ["סוכנת ד", "דני"], "who issued it, and who scanned it");
  assert.equal(((await raw(`select count(*)::int as n from delivery_pallets where delivery_id = $1`, [docId]))[0] as any).n, 2, "which pallets left");
  assert.equal(((await raw(`select coalesce(sum(qty), 0)::int as q from delivery_stock_moves where delivery_id = $1 and kind = 'issue'`, [docId]))[0] as any).q, 600, "the quantity left the warehouse");
  assert.match(((await raw(`select detail from delivery_events where delivery_id = $1 and action = 'scan_closed'`, [docId]))[0] as any).detail, /דני/, "the log says whose scan was closed");

  // מי שסרק: הטיוטה נסגרה, והמשטחים כבר יצאו. פעולה ישנה שלו לא נוגעת בתעודה שיצאה
  asUser(worker);
  assert.equal(await draftOf(), null);
  fails(await scan(j.subs[0]!), /יצא בתעודה/);
  must(await api.removeScanPallet({ woId: j.woId } as never));
  asUser(admin);
  assert.deepEqual(must(await api.getDelivery(docId)).lines.map((l) => [l.qty, l.pallets]), [[600, 2]], "the issued note didn't change");

  // הבעלים: גם. המשקל נשמר, אז בלי שאלה
  asUser(p.uid);
  const k = await shipJob({ customer: "לקוח ב", item: "OF-1", qty: 200, pallets: [200], perCarton: 100 });
  asUser(worker);
  must(await scan(k.subs[0]!));
  const second = (await draftOf())!.docId;
  assert.notEqual(second, docId, "a new draft");
  asUser(p.uid);
  assert.equal(must(await api.issueDelivery(second as never)), true);
  assert.equal(must(await api.getDelivery(second)).status, "issued");

  // מי שסרק עדיין מפיק בעצמו, וטיוטה רגילה מהמשרד כמו קודם
  asUser(p.uid);
  const m = await shipJob({ customer: "לקוח ב", item: "OF-1", qty: 100, pallets: [100], perCarton: 100 });
  asUser(worker);
  must(await scan(m.subs[0]!));
  assert.equal((must(await api.confirmScanDraft({ weights: {} } as never)) as api.ConfirmReply).kind, "done");
  asUser(p.uid);
  const n = await shipJob({ customer: "לקוח ב", item: "OF-2", qty: 100, pallets: [100] });
  const plain = must(await api.createDelivery({ lines: [{ orderId: n.orderId, qty: 100 }] } as never));
  asUser(admin);
  assert.equal(must(await api.issueDelivery(plain.id as never)), true);
  assert.equal(must(await api.getDelivery(plain.id)).status, "issued");
});

// בעלים 5.11, M00022/26: "צריך לאפשר לאדמיניסטרציה (וכמובן לבעלים) להפיק תעודה שנסרקה ע"י המחסן" · "עריכה (לדוגמא הסרה של פריט מהתעודה)".
// משטח שיצא מהממתין עצר את ההפקה ב"הסירו אותו מהטיוטה", ומהמשרד לא הייתה דרך להסיר
test("owner 5.11 (M00022/26): a pallet that left waiting stops the issue, the office sees which one and removes it, and the rest is issued; only admin and the owner", async () => {
  const p = await plant("בעלים");
  const worker = await secondWorker(p.plantId, "מוטי", "production");
  const admin = await secondWorker(p.plantId, "סוכנת ד", "admin");
  const otherScanner = await secondWorker(p.plantId, "יוסי", "production");
  const sales = await secondWorker(p.plantId, "סוכן", "sales");
  const j = await shipJob({ customer: "לקוח ב", item: "RM-1", qty: 900, pallets: [300, 300, 300], perCarton: 100 });
  asUser(worker);
  for (const sub of j.subs) must(await scan(sub));
  const docId = (await draftOf())!.docId;
  await raw(`update route_steps set status = 'done' where status = 'active' and work_order_id = (select id from work_orders where wo_no = $1)`, [j.subs[2]]);

  asUser(admin);
  fails(await api.issueDelivery({ id: docId, weights: { "RM-1": 4 } } as never), /כבר לא בממתין למשלוח — הסירו/);
  let doc = must(await api.getDelivery(docId));
  assert.equal(doc.status, "draft", "still a draft");
  assert.deepEqual(doc.scanPallets.map((x) => [x.woNo, x.qty, x.problem]), [[j.subs[0], 300, ""], [j.subs[1], 300, ""], [j.subs[2], 300, "כבר לא בממתין למשלוח"]], "the office sees which pallet stops it");
  const stale = doc.scanPallets[2]!.woId;
  const kept = doc.scanPallets[0]!.woId;

  for (const who of [otherScanner, sales, worker]) {
    asUser(who);
    fails(await api.removeDraftItem({ id: docId, woId: stale } as never), /לא בתפקיד שלך/);
  }
  asUser(admin);
  assert.equal(must(await api.getDelivery(docId)).lines[0]!.qty, 900, "a refused removal changed nothing");

  must(await api.removeDraftItem({ id: docId, woId: stale } as never));
  doc = must(await api.getDelivery(docId));
  assert.deepEqual(doc.lines.map((l) => [l.itemCode, l.qty, l.pallets, l.cartons]), [["RM-1", 600, 2, 6]], "the line follows");
  assert.deepEqual([doc.status, doc.scanning, doc.pallets, doc.scanPallets.length], ["draft", "מוטי", 2, 2], "the scan stays open");
  assert.match(((await raw(`select detail from delivery_events where delivery_id = $1 and action = 'draft_edit'`, [docId]))[0] as any).detail, new RegExp(j.subs[2]!), "the log says what was removed");
  fails(await api.removeDraftItem({ id: docId, woId: stale } as never), /כבר לא בטיוטה/);
  asUser(worker);
  const mine = (await draftOf())!;
  assert.deepEqual([mine.docId, mine.pallets.length], [docId, 2], "the worker keeps the same draft, with what's left");
  assert.equal(((await raw(`select count(*)::int as n from ship_scan_pallets where wo_id = $1`, [stale]))[0] as any).n, 0, "the pallet is free");

  asUser(admin);
  assert.equal(must(await api.issueDelivery({ id: docId, weights: { "RM-1": 4 } } as never)), true);
  doc = must(await api.getDelivery(docId));
  assert.deepEqual([doc.status, doc.scanning, doc.lines[0]!.qty, doc.weightKg, doc.scanPallets.length], ["issued", "", 600, 24, 0]);
  assert.equal(((await raw(`select count(*)::int as n from delivery_pallets where delivery_id = $1`, [docId]))[0] as any).n, 2, "only what was left went out");
  fails(await api.removeDraftItem({ id: docId, woId: kept } as never), /כבר הונפקה/);
  fails(await api.removeDraftItem({ id: docId, orderId: j.orderId } as never), /כבר הונפקה/);
  assert.equal(must(await api.getDelivery(docId)).lines[0]!.qty, 600, "an issued note doesn't change");
});

test("owner 5.11: the owner removes a whole item from a draft being scanned: its pallets go back and can be scanned again, what was typed on the other item stays, the last item isn't removed, another plant can't", async () => {
  const p = await plant("בעלים");
  const worker = await secondWorker(p.plantId, "מוטי", "production");
  const a = await shipJob({ customer: "לקוח ב", item: "RI-A", qty: 200, pallets: [100, 100], perCarton: 50, orderNo: "PO-RI" });
  const b = await shipJob({ customer: "לקוח ב", item: "RI-B", qty: 200, pallets: [200], perCarton: 50, orderNo: "PO-RI" });
  asUser(worker);
  for (const sub of [...a.subs, ...b.subs]) must(await scan(sub));
  const docId = (await draftOf())!.docId;

  asUser(p.uid);
  const before = must(await api.getDelivery(docId));
  must(await api.updateDeliveryDraft({ id: docId, shipAddress: before.shipAddress, shipNote: "", shipContact: "", shipPhone: "", shipInfo: "", lines: [{ orderId: b.orderId, pallets: 1, palletNo: "7", perCarton: 50, cartonKg: 2 }] } as never));
  must(await api.removeDraftItem({ id: docId, orderId: a.orderId } as never));
  let doc = must(await api.getDelivery(docId));
  assert.deepEqual(doc.lines.map((l) => [l.itemCode, l.qty, l.palletNo, l.cartonKg]), [["RI-B", 200, "7", 2]], "the item left, the other kept what was typed");
  assert.equal(doc.weightKg, 8, "totals follow");

  asUser(worker);
  must(await scan(a.subs[0]!));
  asUser(p.uid);
  doc = must(await api.getDelivery(docId));
  assert.deepEqual(doc.lines.map((l) => [l.itemCode, l.qty]).sort(), [["RI-A", 100], ["RI-B", 200]], "the worker scans it back onto the same note");

  must(await api.removeDraftItem({ id: docId, orderId: a.orderId } as never));
  fails(await api.removeDraftItem({ id: docId, orderId: b.orderId } as never), /ביטול תעודה/);
  fails(await api.removeDraftItem({ id: docId, woId: must(await api.getDelivery(docId)).scanPallets[0]!.woId } as never), /ביטול תעודה/);
  assert.deepEqual(must(await api.getDelivery(docId)).lines.map((l) => [l.itemCode, l.qty]), [["RI-B", 200]], "the last one stays: cancelling is its own button, with a reason");

  await plant("מפעל אחר");
  fails(await api.removeDraftItem({ id: docId, orderId: b.orderId } as never), /לא נמצאה/);
});

test("owner 5.11: the office and the worker at the same moment: a removal between a scan's read and its write isn't undone, and an issue at the moment of a scan or a removal stops with the note as it was", async () => {
  const p = await plant("בעלים");
  const worker = await secondWorker(p.plantId, "מוטי", "production");
  const j = await shipJob({ customer: "לקוח ב", item: "RC-1", qty: 500, pallets: [100, 100, 100, 100, 100], perCarton: 50 });
  const inDraft = async (docId: string) => ((await raw(`select coalesce(sum(w.qty), 0)::int as q from ship_scan_pallets s join work_orders w on w.id = s.wo_id join ship_scans c on c.id = s.scan_id where c.delivery_id = $1`, [docId]))[0] as any).q as number;
  /** רץ ברגע שהטרנזקציה הבאה מתחילה: בין הקריאות שלפניה לנעילה שלה */
  const atNextLock = (who: string, act: () => Promise<unknown>) => {
    control.beforeTransaction = async () => {
      const was = control.userId;
      asUser(who);
      await act();
      asUser(was);
    };
  };
  asUser(worker);
  must(await scan(j.subs[0]!));
  must(await scan(j.subs[1]!));
  const docId = (await draftOf())!.docId;
  asUser(p.uid);
  const first = must(await api.getDelivery(docId)).scanPallets[0]!.woId;

  // המשרד מסיר ברגע שהסריקה של העובד כבר קראה
  atNextLock(p.uid, async () => must(await api.removeDraftItem({ id: docId, woId: first } as never)));
  asUser(worker);
  must(await scan(j.subs[2]!));
  asUser(p.uid);
  let doc = must(await api.getDelivery(docId));
  assert.deepEqual([doc.lines[0]!.qty, doc.pallets, await inDraft(docId)], [200, 2, 200], "the removed pallet doesn't come back to the lines, the scanned one is in");

  // עובד סורק ברגע ההנפקה מהמשרד: ההנפקה נעצרת, והתעודה כמו שהיא
  atNextLock(worker, async () => must(await scan(j.subs[3]!)));
  fails(await api.issueDelivery({ id: docId, weights: { "RC-1": 4 } } as never), /בדקו את הטיוטה/);
  doc = must(await api.getDelivery(docId));
  assert.deepEqual([doc.status, doc.scanning, doc.lines[0]!.qty], ["draft", "מוטי", 300]);

  // הסרה ברגע ההנפקה: כנ"ל
  const second = doc.scanPallets[0]!.woId;
  atNextLock(p.uid, async () => must(await api.removeDraftItem({ id: docId, woId: second } as never)));
  fails(await api.issueDelivery({ id: docId, weights: { "RC-1": 4 } } as never), /בדקו את הטיוטה/);
  doc = must(await api.getDelivery(docId));
  assert.deepEqual([doc.status, doc.lines[0]!.qty, await inDraft(docId)], ["draft", 200, 200]);

  // הנפקה ברגע שהעובד סורק: המשטח כבר נרשם בטיוטה ולכן יוצא, והתעודה ורשימת המשטחים שלה מסכימות. סריקה חוזרת אומרת באיזו תעודה הוא יצא
  atNextLock(p.uid, async () => must(await api.issueDelivery({ id: docId, weights: { "RC-1": 4 } } as never)));
  asUser(worker);
  fails(await scan(j.subs[4]!), /סרקו אותו שוב/);
  fails(await scan(j.subs[4]!), /יצא בתעודה/);
  asUser(p.uid);
  doc = must(await api.getDelivery(docId));
  assert.deepEqual([doc.status, doc.lines[0]!.qty], ["issued", 300]);
  assert.equal(((await raw(`select coalesce(sum(qty), 0)::int as q from delivery_pallets where delivery_id = $1`, [docId]))[0] as any).q, 300);
});

test("owner 9.11: a draft per order. Pallets of three orders of one customer, scanned in a row, open three drafts; the items of one order share one; each is issued or cancelled by itself", async () => {
  await plant();
  const customer = `לקוח רצף ${crypto.randomUUID().slice(0, 6)}`;
  const other = `לקוח שני ${crypto.randomUUID().slice(0, 6)}`;
  const first = await shipJob({ customer, item: "O1-A", qty: 600, pallets: [300, 300], orderNo: "PO-RUN-1" });
  const firstB = await shipJob({ customer, item: "O1-B", qty: 200, pallets: [200], orderNo: "PO-RUN-1" });
  const second = await shipJob({ customer, item: "O2-A", qty: 200, pallets: [200], orderNo: "PO-RUN-2" });
  const third = await shipJob({ customer, item: "O3-A", qty: 200, pallets: [200], orderNo: "PO-RUN-3" });
  const sameNo = await shipJob({ customer: other, item: "X-A", qty: 100, pallets: [100], orderNo: "PO-RUN-1" });
  // ברצף, מעורבב, כמו שהמשטחים עומדים במחסן
  for (const code of [first.subs[0]!, second.subs[0]!, first.subs[1]!, third.subs[0]!, firstB.subs[0]!, sameNo.subs[0]!]) must(await scan(code));
  const notes = async () =>
    (await raw(`select d.doc_no, d.status, d.customer, (select string_agg(l.item_code, ',' order by l.item_code) from delivery_lines l where l.delivery_id = d.id) as items from deliveries d where d.customer in ($1, $2) and d.status = 'draft' order by items`, [customer, other])) as { doc_no: string; customer: string; items: string }[];
  assert.deepEqual((await notes()).map((n) => n.items), ["O1-A,O1-B", "O2-A", "O3-A", "X-A"], "one draft for each order: the same number at another customer is another order");
  assert.equal(new Set((await notes()).map((n) => n.doc_no)).size, 4, "each with its own number");

  const drafts = must(await api.getScanDrafts());
  assert.equal(drafts.length, 4);
  assert.equal(drafts[0]!.customer, other, "the one scanned last comes first");
  const of = (item: string) => drafts.find((d) => d.lines.some((l) => l.itemCode === item))!;
  assert.equal(of("O1-A").pallets.length, 3);
  assert.equal(of("O1-A").orderNo, "PO-RUN-1");

  // הפקה של אחת: השאר נשארות טיוטות
  const done = must(await api.confirmScanDraft({ weights: {}, scanId: of("O2-A").id } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  assert.equal(must(await api.getDelivery(done.deliveryId)).lines[0]!.itemCode, "O2-A");
  assert.deepEqual((await notes()).map((n) => n.items), ["O1-A,O1-B", "O3-A", "X-A"]);

  // ביטול של אחת: רק המשטחים שלה חוזרים
  must(await api.cancelScanDraft({ scanId: of("O3-A").id } as never));
  assert.deepEqual((await notes()).map((n) => n.items), ["O1-A,O1-B", "X-A"]);
  must(await scan(third.subs[0]!));
  assert.deepEqual((await notes()).map((n) => n.items), ["O1-A,O1-B", "O3-A", "X-A"], "free to scan again");

  // הסרה מאחת, וסריקה חוזרת נכנסת לאותה טיוטה ולאותו מספר
  const left = must(await api.removeScanPallet({ woId: of("O1-B").pallets.find((p) => p.itemCode === "O1-B")!.woId } as never));
  assert.equal(left.length, 3);
  assert.equal(left.find((d) => d.id === of("O1-A").id)!.pallets.length, 2);
  const again = must(await scan(firstB.subs[0]!)) as Extract<api.ScanReply, { kind: "added" }>;
  assert.equal(again.draft.docNo, of("O1-A").docNo);
  assert.equal(again.drafts.length, 3);
});


test("an office note without a scan takes the order's waiting pallets (owner 16.11: M00127/26 on 192482 left 192482/1/1 and /1/2 'waiting' as if still in the warehouse): whole pallets up to the note's quantity; a scan then says which note; a cancel brings them back", async () => {
  const p = await plant();
  const linked = async (docId: string) => ((await raw(`select wo_no from delivery_pallets where delivery_id = $1 order by wo_no`, [docId])) as { wo_no: string }[]).map((r) => r.wo_no);
  // 2,000 + 1,000 on a note of 3,000: both go out in it
  const j = await shipJob({ customer: "לקוח לה", item: "DG-1", qty: 3000, pallets: [2000, 1000] });
  const note = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 3000 }] } as never));
  assert.equal(must(await api.issueDelivery(note.id as never)), true);
  assert.deepEqual(await linked(note.id), [...j.subs].sort());
  fails(await scan(j.subs[0]!), /יצא בתעודה/);
  // a cancel brings them back, as with a scanned note
  must(await api.cancelDelivery({ id: note.id, reason: "בדיקה" } as never));
  assert.equal((await scan(j.subs[0]!)).ok, true, "back in waiting after the cancel");
  must(await api.cancelScanDraft({ scanId: (await draftOf())!.id } as never));

  // a note of 2,500: the 2,000 pallet goes, the 1,000 one doesn't fit whole and stays
  const k = await shipJob({ customer: "לקוח לה", item: "DG-2", qty: 3000, pallets: [2000, 1000] });
  const part = must(await api.createDelivery({ lines: [{ orderId: k.orderId, qty: 2500 }] } as never));
  assert.equal(must(await api.issueDelivery(part.id as never)), true);
  assert.deepEqual(await linked(part.id), [k.subs[0]]);
  void p;
});

test("the note's panel says which pallets went out on each line: sub-job and the ship sign number (owner 17.11, M00152/26: \"איך אני יודע עבור איזה מספר משטח התעודה הזאת?\"); a note with none says so", async () => {
  await plant();
  const j = await shipJob({ customer: "לקוח ד", item: "52293C", qty: 3000, pallets: [564, 564, 564] });
  const note = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 564 }] } as never));
  assert.equal(must(await api.issueDelivery(note.id as never)), true);
  const line = must(await api.getDeliveryDesk(note.id as never)).lines[0]!;
  const sign = ((await raw(`select ship_no from pallets where dest_wo_id = (select id from work_orders where wo_no = $1 order by created_at desc limit 1)`, [j.subs[0]]))[0] as { ship_no: number | null }).ship_no;
  assert.deepEqual(line.pallets, [{ woNo: j.subs[0], shipNo: sign == null ? null : Number(sign), qty: 564 }], "the oldest waiting pallet, with its sign number");
  assert.ok(sign != null, "a pallet at the last station gets a ship sign number");

  // more than a pallet's worth left over: the next note of 100 ties none
  const none = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 100 }] } as never));
  assert.equal(must(await api.issueDelivery(none.id as never)), true);
  assert.deepEqual(must(await api.getDeliveryDesk(none.id as never)).lines[0]!.pallets, []);
});

test("migration 0202 ties the pallets that went out on M00127/26 and M00128/26 from the office (owner 16.11, 192482/1/1, /1/2, 191625/1/1/1); once; only on an exact match", async () => {
  await plant();
  const j = await shipJob({ customer: "לקוח לה", item: "DG-3", qty: 3000, pallets: [2000, 1000] });
  const note = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 3000 }] } as never));
  assert.equal(must(await api.issueDelivery(note.id as never)), true);
  // the state on live: issued before the fix, with nothing tied to it
  await raw(`delete from delivery_pallets where delivery_id = $1`, [note.id]);
  const linked = async () => ((await raw(`select wo_no from delivery_pallets where delivery_id = $1 order by wo_no`, [note.id])) as { wo_no: string }[]).map((r) => r.wo_no);
  const { readFileSync } = await import("node:fs");
  const file = readFileSync(new URL("../../migrations/0202_link_office_note_pallets.sql", import.meta.url), "utf8");
  await raw(file);
  assert.deepEqual(await linked(), [], "other numbers: untouched");
  await raw(`update deliveries set doc_no = '26/M00127' where id = $1`, [note.id]);
  await raw(`update work_orders set wo_no = '192482/1/1' where wo_no = $1`, [j.subs[0]]);
  await raw(`update work_orders set wo_no = '192482/1/2', qty = 999 where wo_no = $1`, [j.subs[1]]);
  await raw(file);
  assert.deepEqual(await linked(), ["192482/1/1"], "a pallet not as on live (999) stays");
  await raw(`update work_orders set qty = 1000 where wo_no = '192482/1/2'`);
  await raw(file);
  await raw(file);
  assert.deepEqual(await linked(), ["192482/1/1", "192482/1/2"], "both, once");
  fails(await scan("192482/1/2"), /יצא בתעודה/);
});

test("migration 0203 (0202 tied nothing on live): the same checks; a pallet that passes is tied, one that doesn't leaves the reason in the note's history; once", async () => {
  await plant();
  const j = await shipJob({ customer: "לקוח לה", item: "DG-4", qty: 3000, pallets: [2000, 1000] });
  const note = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 3000 }] } as never));
  assert.equal(must(await api.issueDelivery(note.id as never)), true);
  await raw(`delete from delivery_pallets where delivery_id = $1`, [note.id]);
  // live has one plant: the test of 0202 left its own M00127 in another one
  await raw(`update deliveries set doc_no = doc_no || '-old' where doc_no = '26/M00127'`);
  await raw(`update work_orders set wo_no = wo_no || '-old' where wo_no in ('192482/1/1', '192482/1/2')`);
  await raw(`update deliveries set doc_no = '26/M00127' where id = $1`, [note.id]);
  await raw(`update work_orders set wo_no = '192482/1/1' where wo_no = $1`, [j.subs[0]]);
  await raw(`update work_orders set wo_no = '192482/1/2', qty = 999 where wo_no = $1`, [j.subs[1]]);
  const { readFileSync } = await import("node:fs");
  const file = readFileSync(new URL("../../migrations/0203_link_office_note_pallets_why.sql", import.meta.url), "utf8");
  await raw(file);
  await raw(file);
  const linked = ((await raw(`select wo_no from delivery_pallets where delivery_id = $1`, [note.id])) as { wo_no: string }[]).map((r) => r.wo_no);
  assert.deepEqual(linked, ["192482/1/1"]);
  const notes = ((await raw(`select detail from delivery_events where delivery_id = $1 and id like 'fix-link%' order by detail`, [note.id])) as { detail: string }[]).map((r) => r.detail);
  assert.equal(notes.length, 2, notes.join(" | "));
  assert.ok(notes.some((t) => /192482\/1\/2 לא נקשר לתעודה: בפקע 999 ולא 1000/.test(t)), notes.join(" | "));
  assert.ok(notes.some((t) => /192482\/1\/1 \(2,000 יח׳\) נקשר/.test(t)), notes.join(" | "));
});

test("migration 0204 (live has more than one plant, each with its own M00127; 0202 and 0203 took the other plant's note): the note and the pallet in the same plant; the line 0203 wrote in the other plant goes", async () => {
  await raw(`update deliveries set doc_no = doc_no || '-old' where doc_no in ('26/M00127', '26/M00128')`);
  await raw(`update work_orders set wo_no = wo_no || '-old' where wo_no in ('192482/1/1', '192482/1/2', '191625/1/1/1')`);
  // the other plant: an M00127 of its own, no such pallet, and the line 0203 left there
  await plant();
  const other = await shipJob({ customer: "מפעל אחר", item: "DG-5", qty: 100, pallets: [100] });
  const decoy = must(await api.createDelivery({ lines: [{ orderId: other.orderId, qty: 100 }] } as never));
  assert.equal(must(await api.issueDelivery(decoy.id as never)), true);
  await raw(`update deliveries set doc_no = '26/M00127' where id = $1`, [decoy.id]);
  const plantOf = ((await raw(`select plant_id from deliveries where id = $1`, [decoy.id]))[0] as { plant_id: string }).plant_id;
  await raw(`insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name) values ('fix-link-why-192482/1/1', $1, $2, 'note', 'משטח 192482/1/1 לא נקשר לתעודה: המשטח לא נמצא', 'system')`, [plantOf, decoy.id]);
  // the plant with the pallets
  await plant();
  const j = await shipJob({ customer: "לקוח לה", item: "DG-6", qty: 3000, pallets: [2000, 1000] });
  const note = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 3000 }] } as never));
  assert.equal(must(await api.issueDelivery(note.id as never)), true);
  await raw(`delete from delivery_pallets where delivery_id = $1`, [note.id]);
  await raw(`update deliveries set doc_no = '26/M00127' where id = $1`, [note.id]);
  await raw(`update work_orders set wo_no = '192482/1/1' where wo_no = $1`, [j.subs[0]]);
  await raw(`update work_orders set wo_no = '192482/1/2' where wo_no = $1`, [j.subs[1]]);
  const { readFileSync } = await import("node:fs");
  const file = readFileSync(new URL("../../migrations/0204_link_office_note_pallets_same_plant.sql", import.meta.url), "utf8");
  await raw(file);
  await raw(file);
  const linked = ((await raw(`select wo_no from delivery_pallets where delivery_id = $1 order by wo_no`, [note.id])) as { wo_no: string }[]).map((r) => r.wo_no);
  assert.deepEqual(linked, ["192482/1/1", "192482/1/2"]);
  const onDecoy = ((await raw(`select detail from delivery_events where delivery_id = $1 and id like 'fix-link%'`, [decoy.id])) as { detail: string }[]).length;
  assert.equal(onDecoy, 0, "nothing on the other plant's note, and 0203's line there is gone");
  const lines = ((await raw(`select detail from delivery_events where delivery_id = $1 and id like 'fix-link%'`, [note.id])) as { detail: string }[]).map((r) => r.detail);
  assert.equal(lines.length, 2, lines.join(" | "));
});

test("migration 0205: one line per pallet in the note's history with its state — already tied, tied now, or why not; once", async () => {
  await raw(`update deliveries set doc_no = doc_no || '-old' where doc_no in ('26/M00127', '26/M00128')`);
  await raw(`update work_orders set wo_no = wo_no || '-old' where wo_no in ('192482/1/1', '192482/1/2', '191625/1/1/1')`);
  await plant();
  const j = await shipJob({ customer: "לקוח לה", item: "DG-7", qty: 3000, pallets: [2000, 1000] });
  const note = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 3000 }] } as never));
  assert.equal(must(await api.issueDelivery(note.id as never)), true);
  // the first one already tied (as 0202 may have done on live), the second not
  await raw(`delete from delivery_pallets where delivery_id = $1 and wo_id = (select id from work_orders where wo_no = $2)`, [note.id, j.subs[1]]);
  await raw(`update deliveries set doc_no = '26/M00127' where id = $1`, [note.id]);
  await raw(`update work_orders set wo_no = '192482/1/1' where wo_no = $1`, [j.subs[0]]);
  await raw(`update work_orders set wo_no = '192482/1/2' where wo_no = $1`, [j.subs[1]]);
  const { readFileSync } = await import("node:fs");
  const file = readFileSync(new URL("../../migrations/0205_office_note_pallets_report.sql", import.meta.url), "utf8");
  await raw(file);
  await raw(file);
  const lines = ((await raw(`select detail from delivery_events where delivery_id = $1 and id like 'fix-link-state-%' order by detail`, [note.id])) as { detail: string }[]).map((r) => r.detail);
  assert.equal(lines.length, 2, lines.join(" | "));
  assert.match(lines[0]!, /192482\/1\/1 \(2,000 יח׳\): קשור לתעודה \(כבר היה\)/);
  assert.match(lines[1]!, /192482\/1\/2 \(1,000 יח׳\): נקשר לתעודה עכשיו/);
  const tied = ((await raw(`select count(*)::int as n from delivery_pallets where delivery_id = $1`, [note.id]))[0] as { n: number }).n;
  assert.equal(tied, 2);
});

test("auto mail on issue (owner 16.11: \"בכרטיס הלקוח יהיה אפשרות בחירת המייל והאם שליחה אוטומטית - בשליחה אוטומטית הוא יקבל קישור לחתימה\"): on in the card — the issued note goes to its emails with a signing link, once; off — nothing; a failed send doesn't stop the issue", async () => {
  const p = await plant();
  const { sealSecret } = await import("@/lib/mes/mail/secret.server");
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
  const sink: { to: string[]; subject: string; text: string }[] = [];
  (globalThis as { __nativMailSink__?: unknown }).__nativMailSink__ = sink;
  try {
    const customer = "לקוח שליחה אוטומטית";
    const j = await shipJob({ customer, item: "AM-1", qty: 300, pallets: [100, 100, 100] });
    const card = `cust-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3)`, [card, p.plantId, customer]);
    // off: an issued note sends nothing
    let note = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 100 }] } as never));
    assert.equal(must(await api.issueDelivery(note.id as never)), true);
    assert.equal(sink.length, 0);
    // on without emails: refused in the card
    fails(await api.saveCustomerSites({ customerId: card, docsEmails: "", autoMail: true, locations: [] } as never), /חסר מייל/);
    must(await api.saveCustomerSites({ customerId: card, docsEmails: "store@cust.test, acc@cust.test", autoMail: true, locations: [] } as never));
    assert.equal(must(await api.customerSites({ id: card } as never))!.autoMail, true);
    // on: from the office
    note = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 100 }] } as never));
    assert.equal(must(await api.issueDelivery(note.id as never)), true);
    assert.equal(sink.length, 1);
    assert.deepEqual(sink[0]!.to, ["store@cust.test", "acc@cust.test"]);
    assert.match(sink[0]!.text, /\/s\/[0-9a-f]{48}/, "the signing link");
    const log = ((await raw(`select detail from delivery_events where delivery_id = $1 and action = 'mail'`, [note.id])) as { detail: string }[]).map((r) => r.detail);
    assert.deepEqual(log, ["נשלחה אוטומטית במייל אל store@cust.test, acc@cust.test עם קישור לחתימה"]);
    const { autoMailIssued } = await import("@/lib/mes/api/note-auto-mail.server");
    assert.equal(await autoMailIssued(p.plantId, note.id, "בדיקה"), "off", "once");
    // on: from a scan
    must(await scan(j.subs[2]!));
    const done = must(await api.confirmScanDraft({ weights: { "AM-1": 4 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
    assert.equal(done.kind, "done");
    assert.equal(sink.length, 2);
    // the mailbox gone: the note is issued anyway, the history says why
    await raw(`update mailboxes set status = 'disconnected' where plant_id = $1`, [p.plantId]);
    const k = await shipJob({ customer, item: "AM-2", qty: 100, pallets: [100] });
    note = must(await api.createDelivery({ lines: [{ orderId: k.orderId, qty: 100 }] } as never));
    // the issuer is told (audit 10.12 #11), not only the history
    assert.deepEqual(must(await api.issueDelivery(note.id as never)), { kind: "issued", autoMail: "failed" });
    const why = ((await raw(`select detail from delivery_events where delivery_id = $1 and id like 'auto-mail-%'`, [note.id]))[0] as { detail: string }).detail;
    assert.match(why, /השליחה האוטומטית במייל נכשלה/);
  } finally {
    delete (globalThis as { __nativMailSink__?: unknown }).__nativMailSink__;
  }
});

test("auto mail is fail-safe (audit 10.12 #11): timeouts on the Gmail connection, 'being sent' until the server took it and failed after 10 minutes, and the issuer is warned on a failed send or a card with no address, from the office and from a scan", async () => {
  const p = await plant();
  const { sealSecret } = await import("@/lib/mes/mail/secret.server");
  const { setMailSender } = await import("@/lib/mes/mail/send.server");
  const nodemailer = (await import("nodemailer")).default as unknown as { createTransport: (o: Record<string, unknown>) => unknown };
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
  const customer = "לקוח מייל בטוח";
  const j = await shipJob({ customer, item: "AF-1", qty: 600, pallets: [100, 100, 100, 100, 100, 100] });
  const card = `cust-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into customers (id, plant_id, name, docs_emails, notes_auto_mail) values ($1, $2, $3, 'store@cust.test', true)`, [card, p.plantId, customer]);
  const newNote = async () => must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 100 }] } as never)).id;
  const event = async (id: string) => (await raw(`select action, detail from delivery_events where id = $1`, [`auto-mail-${id}`]))[0] as { action: string; detail: string } | undefined;
  // every IMAP connection to Gmail (the pull and the "already sent?" check) has the same timeouts as SMTP
  const { readFileSync } = await import("node:fs");
  for (const f of ["src/lib/mes/mail/gmail.server.ts", "src/lib/mes/mail/send.server.ts"]) {
    const opens = readFileSync(f, "utf8").match(/new ImapFlow\(\{[^\n]*\}\)/g) ?? [];
    assert.ok(opens.length >= 1, f);
    for (const o of opens) assert.match(o, /\.\.\.MAIL_TIMEOUTS/, `${f}: ${o}`);
  }
  const createTransport = nodemailer.createTransport;
  try {
    // 1. the real Gmail sender: the SMTP connection has its timeouts (nodemailer's own default waits 10 minutes on a silent socket)
    const opened: Record<string, unknown>[] = [];
    let during: { action: string; detail: string } | undefined;
    let id = await newNote();
    const first = id;
    setMailSender(null);
    nodemailer.createTransport = (o) => {
      opened.push(o);
      return { sendMail: async () => ((during = await event(first)), { rejected: [] }) };
    };
    assert.equal(must(await api.issueDelivery(id as never)), true, "sent: no warning");
    assert.equal(opened.length, 1);
    assert.deepEqual([opened[0]!.connectionTimeout, opened[0]!.greetingTimeout, opened[0]!.socketTimeout], [15_000, 15_000, 30_000]);
    // 2. while it goes out the note is not "mailed" yet; after the server took it, it is
    assert.equal(during?.action, "mail-sending", "being sent, not sent");
    assert.match(during!.detail, /נשלחת אוטומטית/);
    assert.equal((await event(id))!.action, "mail");
    // 3. the send fails: the issue stands, the issuer gets "failed", the history says why
    nodemailer.createTransport = () => ({ sendMail: async () => Promise.reject(new Error("Greeting never received")) });
    id = await newNote();
    assert.deepEqual(must(await api.issueDelivery(id as never)), { kind: "issued", autoMail: "failed" });
    assert.equal((await raw(`select status from deliveries where id = $1`, [id]))[0]!.status as unknown as string, "issued");
    assert.deepEqual(await event(id), { action: "note", detail: "השליחה האוטומטית במייל נכשלה: Greeting never received" });
    // 4. from a scan: the same warning on "אשר והפק"
    must(await scan(j.subs[4]!));
    const done = must(await api.confirmScanDraft({ weights: { "AF-1": 4 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
    assert.equal(done.kind, "done");
    assert.equal(done.autoMail, "failed");
    // 5. the card asks for auto mail and holds no valid address: the issuer is told, and the history has it once
    await raw(`update customers set docs_emails = 'not an address' where id = $1`, [card]);
    id = await newNote();
    assert.deepEqual(must(await api.issueDelivery(id as never)), { kind: "issued", autoMail: "no-address" });
    assert.match((await event(id))!.detail, /אין בו כתובת מייל תקינה/);
    // 6. a send left "being sent" (the request died in the middle): after 10 minutes it is a failure when the note is read, before that it waits
    const stale = await newNote();
    const fresh = await newNote();
    await raw(`update customers set docs_emails = '' , notes_auto_mail = false where id = $1`, [card]);
    must(await api.issueDelivery(stale as never));
    must(await api.issueDelivery(fresh as never));
    await raw(`insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name, created_at) values ($1, $2, $3, 'mail-sending', 'נשלחת אוטומטית במייל אל x@y.test', 'בדיקה', now() - interval '11 minutes')`, [`auto-mail-${stale}`, p.plantId, stale]);
    await raw(`insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name, created_at) values ($1, $2, $3, 'mail-sending', 'נשלחת אוטומטית במייל אל x@y.test', 'בדיקה', now() - interval '1 minute')`, [`auto-mail-${fresh}`, p.plantId, fresh]);
    must(await api.deliveryMailInfo(stale as never));
    must(await api.deliveryMailInfo(fresh as never));
    assert.equal((await event(stale))!.action, "note");
    assert.match((await event(stale))!.detail, /לא הסתיימה תוך 10 דקות/);
    assert.equal((await event(fresh))!.action, "mail-sending", "under 10 minutes it is still going out");
  } finally {
    nodemailer.createTransport = createTransport;
    setMailSender(null);
  }
});

test("note list by what happened (owner 16.11: \"המבוטלת צריכה להיראות בטיוטות בלבד לא כהונפקה או נשלחה\", \"כל חיתוכי התפריט לא נכון\"): a draft cancelled before issue is a draft (\"טיוטה מבוטלת\", printed \"טיוטה\"); issued and mailed is \"נשלחה\"; לא חתומות counts no cancelled note", async () => {
  const p = await plant();
  const customer = "לקוח מצבי תעודה";
  const j = await shipJob({ customer, item: "VW-1", qty: 400, pallets: [100, 100, 100, 100] });
  const make = async () => must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 100 }] } as never)).id;
  const issuedOnly = await make();
  assert.equal(must(await api.issueDelivery(issuedOnly as never)), true);
  const mailed = await make();
  assert.equal(must(await api.issueDelivery(mailed as never)), true);
  await raw(`insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name) values ($1, $2, $3, 'mail', 'נשלחה במייל אל x@y.test', 'בדיקה')`, [`m-${mailed}`, p.plantId, mailed]);
  const draftCancelled = await make();
  must(await api.cancelDelivery({ id: draftCancelled, reason: "טיוטה בטעות" } as never));
  const cancelledAfter = await make();
  assert.equal(must(await api.issueDelivery(cancelledAfter as never)), true);
  must(await api.cancelDelivery({ id: cancelledAfter, reason: "בוטלה" } as never));
  const openDraft = await make();

  const all = must(await api.searchDeliveries({ customer } as never));
  const viewOf = (id: string) => all.rows.find((r) => r.id === id)!;
  assert.deepEqual([viewOf(issuedOnly).view, viewOf(mailed).view, viewOf(draftCancelled).view, viewOf(cancelledAfter).view, viewOf(openDraft).view], ["issued", "mailed", "draft", "cancelled", "draft"]);
  assert.equal(viewOf(draftCancelled).cancelledDraft, true);
  assert.deepEqual(all.counts, { draft: 2, issued: 1, mailed: 1, shipped: 0, cancelled: 1 });
  const drafts = must(await api.searchDeliveries({ customer, status: "draft" } as never)).rows.map((r) => r.id).sort();
  assert.deepEqual(drafts, [draftCancelled, openDraft].sort(), "the cancelled draft is under drafts only");
  const unsigned = must(await api.searchDeliveries({ customer, signed: "no" } as never));
  assert.deepEqual(unsigned.rows.map((r) => r.id).sort(), [issuedOnly, mailed, openDraft].sort(), "no cancelled note waits for a signature");
  assert.equal(unsigned.signedCounts.no, 3);
  // "הכל" = כל מה שברשימה תחת "הכל", גם המבוטלות (באתר החי 16.11: "הכל 2" מעל 3 תעודות)
  assert.equal(unsigned.signedCounts.all, 5);
  assert.equal(must(await api.searchDeliveries({ customer, signed: "all" } as never)).total, 5);
  // print: a cancelled draft is "טיוטה", an issued note "מקור"
  const { noteMarks } = await import("@/lib/mes/rules/delivery-status");
  const markOf = async (id: string) => { const d = must(await api.getDelivery(id)); return noteMarks(d.status, d.wasIssued, d.printed); };
  assert.deepEqual(await markOf(draftCancelled), ["טיוטה"]);
  assert.deepEqual(await markOf(cancelledAfter), ["מקור", "העתק"]);
});
