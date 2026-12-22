// ברירות מחדל לפי DOT: סוג קרטון ויח׳ בקרטון (שינוי שואל: לכל ה־DOT / רק לפקע; אריזות שונות — פקע חדשה שואלת ממי להעתיק, בלי לשנות היסטוריה), מידה סכין ומיקום המבלט (שאלות בתחנת השטאנץ).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as mes from "@/lib/mes/api";
import { loadTraits, saveTraits } from "@/lib/mes/traits-api";
const api = { ...mes, saveTraits, loadTraits };

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(name: string) {
  const uid = `dd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}
const tag = String(Math.floor(Math.random() * 99999));
async function job(itemCode: string, traits: object, centers = ["pack"], who: { customer?: string; details?: string } = {}) {
  const no = String(770000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: who.customer ?? "לקוח", itemCode, description: itemCode, details: who.details ?? "", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify(traits)]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers }));
  must(await api.releaseWork([woId]));
  return { woId, orderId, no };
}
const traitsOf = async (orderId: string) => JSON.parse(((await raw(`select center_traits from orders where id = $1`, [orderId]))[0] as any).center_traits);

test("carton and units per carton by DOT: the first value is the DOT's; a change asks — whole DOT (default + open jobs) or this job only (the item code keeps its own)", async () => {
  await plant("מפעל אריזה לפי DOT");
  const dot = `Dot5${tag}`;
  const a = await job(`IA-${tag}`, { die: { dot } });
  // הראשון: נקבע כאריזת ה־DOT, בלי לשאול
  const first = must(await api.savePackData({ woId: a.woId, values: { carton: "NX", perCarton: "200" } }));
  assert.equal(first.ask, null);
  const die = async () => (await raw(`select pack_carton, pack_per_carton from dies where dot_key = $1 order by created_at desc limit 1`, [`5${tag}`]))[0] as any;
  assert.deepEqual([(await die()).pack_carton, (await die()).pack_per_carton], ["NX", "200"]);
  // פקע אחרת עם אותו DOT (כתיב אחר): נכנסת לתחנה ומקבלת את אריזת ה־DOT
  const b = await job(`IB-${tag}`, { die: { dot: `DOT 5${tag}` } });
  must(await api.getStation(b.woId));
  assert.deepEqual([(await traitsOf(b.orderId)).pack.carton, (await traitsOf(b.orderId)).pack.perCarton], ["NX", "200"]);
  // שינוי: שואל
  const asked = must(await api.savePackData({ woId: b.woId, values: { perCarton: "150" } }));
  assert.deepEqual([asked.ask?.from.perCarton, asked.ask?.to.perCarton, asked.ask?.source], ["200", "150", "dot"]);
  assert.equal((await traitsOf(b.orderId)).pack.perCarton, "200", "nothing saved before the answer");
  // רק לפקע הזו: המק״ט מקבל אריזה משלו; ה־DOT נשאר
  must(await api.savePackData({ woId: b.woId, values: { perCarton: "150" }, scope: "job" }));
  assert.equal((await traitsOf(b.orderId)).pack.perCarton, "150");
  assert.equal((await die()).pack_per_carton, "200");
  const c = await job(`IB-${tag}`, { die: { dot } });
  must(await api.getStation(c.woId));
  assert.equal((await traitsOf(c.orderId)).pack.perCarton, "150", "the same item next time: its own packing, no question");
  // מק״ט אחר, שינוי לכל ה־DOT: ברירת המחדל והפקעות הפתוחות (לא המק״ט עם אריזה משלו)
  const d = await job(`IC-${tag}`, { die: { dot } });
  must(await api.getStation(d.woId));
  assert.equal((await traitsOf(d.orderId)).pack.perCarton, "200");
  must(await api.savePackData({ woId: d.woId, values: { perCarton: "250" }, scope: "dot" }));
  assert.equal((await die()).pack_per_carton, "250");
  assert.equal((await traitsOf(a.orderId)).pack.perCarton, "250", "open job with the DOT updated");
  assert.equal((await traitsOf(c.orderId)).pack.perCarton, "150", "the item code with its own packing stays");
  const moves = must(await api.getInquiry(d.woId)).movements.filter((m) => m.kind === "trait");
  assert.ok(moves.some((m) => /יח׳ בקרטון: 200 → 250 · לכל DOT/.test(m.summary)), JSON.stringify(moves.map((m) => m.summary)));
  // גם במאפייני הפקע (ניהול): אותה שאלה
  const e = await job(`ID-${tag}`, { die: { dot } });
  const fromTraits = must(await api.saveTraits({ woId: e.woId, centerId: "pack", values: { carton: "F1", perCarton: "250" } }));
  assert.deepEqual([fromTraits.ask?.from.carton, fromTraits.ask?.to.carton], ["NX", "F1"]);
  must(await api.saveTraits({ woId: e.woId, centerId: "pack", values: { carton: "F1", perCarton: "250" }, packScope: "job" }));
  assert.equal((await die()).pack_carton, "NX");
});

test("pallet and packing data are the die's (owner 16.11: 'נתוני אירוז וסידור על משטח הם חלק מנתוני המבלט - אלא אם נשמרו למקט ספציפי'): typed for one item, another item with the DOT gets them; a change asks — whole DOT or this item only", async () => {
  await plant("מפעל נתוני משטח");
  const dot = `Dot7${tag}`;
  const a = await job(`PA-${tag}`, { die: { dot } });
  must(await api.getStation(a.woId));
  const first = must(await api.savePackData({ woId: a.woId, values: { perCarton: "200", perLayer: "8", layers: "5", cartonsPerPallet: "40", pallet: "יורו" } }));
  assert.equal(first.ask, null, "first values: no question");
  // מק״ט אחר, אותו מבלט בכתיב אחר: נכנס לתחנה ומקבל את נתוני המשטח
  const b = await job(`PB-${tag}`, { die: { dot: `DOT 7${tag}` } });
  must(await api.getStation(b.woId));
  const pb = (await traitsOf(b.orderId)).pack;
  assert.deepEqual([pb.perCarton, pb.perLayer, pb.layers, pb.pallet], ["200", "8", "5", "יורו"]);
  // שינוי מול המבלט: שואל, ולא נשמר לפני התשובה
  const asked = must(await api.savePackData({ woId: b.woId, values: { perLayer: "10" } }));
  assert.ok(asked.ask, "a change asks");
  assert.match(asked.ask!.diff, /קרטונים בקומה: 8 → 10/);
  assert.equal((await traitsOf(b.orderId)).pack.perLayer, "8");
  // רק למק״ט הזה: הפקע ובפעם הבאה אותו מק״ט; מק״ט אחר — לפי המבלט
  must(await api.savePackData({ woId: b.woId, values: { perLayer: "10" }, scope: "job" }));
  assert.equal((await traitsOf(b.orderId)).pack.perLayer, "10");
  const c = await job(`PB-${tag}`, { die: { dot } });
  must(await api.getStation(c.woId));
  assert.equal((await traitsOf(c.orderId)).pack.perLayer, "10", "the same item: its own");
  assert.equal((await traitsOf(c.orderId)).pack.layers, "5", "what wasn't saved for the item still follows the die");
  const d = await job(`PD-${tag}`, { die: { dot } });
  must(await api.getStation(d.woId));
  assert.equal((await traitsOf(d.orderId)).pack.perLayer, "8", "another item: the die's");
  // לכל ה־DOT: המבלט והפקעות הפתוחות (בלי המק״ט עם אריזה משלו)
  must(await api.savePackData({ woId: d.woId, values: { layers: "6" }, scope: "dot" }));
  assert.equal((await traitsOf(a.orderId)).pack.layers, "6", "open job with the DOT updated");
  const e = await job(`PE-${tag}`, { die: { dot } });
  must(await api.getStation(e.woId));
  assert.equal((await traitsOf(e.orderId)).pack.layers, "6");
  // גם במאפייני האריזה (ניהול): אותה שאלה
  const fromTraits = must(await api.saveTraits({ woId: e.woId, centerId: "pack", values: { ...(await traitsOf(e.orderId)).pack, pallet: "100/120" } }));
  assert.match(fromTraits.ask?.diff ?? "", /סוג משטח: יורו → 100\/120/);
  // נתונים שהוקלדו לפני התיקון: מבלט שעוד לא נבדק מקבל אותם מההיסטוריה, פעם אחת
  const x = `Dot8${tag}`;
  await job(`PX-${tag}`, { die: { dot: x }, pack: { perLayer: "6", layers: "4" } });
  const y = await job(`PY-${tag}`, { die: { dot: x } });
  must(await api.getStation(y.woId));
  assert.deepEqual([(await traitsOf(y.orderId)).pack.perLayer, (await traitsOf(y.orderId)).pack.layers], ["6", "4"]);
});

test("packing saved 'only for this job' is kept for customer + item + details (owner 16.11: 'לפעמים מקט מסוים משתמש עם מספר לקוחות שונים, וההבדל הוא בפרטים עצמם'): the same item for another customer or with other details follows the DOT; copying from it doesn't carry it", async () => {
  await plant("מפעל מפתח מיוחד");
  const dot = `Dot9${tag}`;
  const item = `SK-${tag}`;
  const a = await job(item, { die: { dot } }, ["pack"], { customer: "לקוח א", details: "מכסה" });
  must(await api.savePackData({ woId: a.woId, values: { perCarton: "200", perLayer: "8" } }));
  must(await api.savePackData({ woId: a.woId, values: { perCarton: "150", perLayer: "6" }, scope: "job" }));
  const own = (await raw(`select customer, item_code, details from item_pack where item_code = $1`, [item])) as { customer: string; item_code: string; details: string }[];
  assert.deepEqual(own.map((r) => [r.customer, r.details]), [["לקוח א", "מכסה"]]);
  const same = await job(item, { die: { dot } }, ["pack"], { customer: " לקוח  א ", details: "מכסה" });
  must(await api.getStation(same.woId));
  assert.deepEqual([(await traitsOf(same.orderId)).pack.perCarton, (await traitsOf(same.orderId)).pack.perLayer], ["150", "6"], "same customer, item and details (spaces don't count): its own");
  const otherCustomer = await job(item, { die: { dot } }, ["pack"], { customer: "לקוח ב", details: "מכסה" });
  must(await api.getStation(otherCustomer.woId));
  assert.deepEqual([(await traitsOf(otherCustomer.orderId)).pack.perCarton, (await traitsOf(otherCustomer.orderId)).pack.perLayer], ["200", "8"], "another customer: the DOT's");
  const otherDetails = await job(item, { die: { dot } }, ["pack"], { customer: "לקוח א", details: "תחתית" });
  must(await api.getStation(otherDetails.woId));
  assert.deepEqual([(await traitsOf(otherDetails.orderId)).pack.perCarton, (await traitsOf(otherDetails.orderId)).pack.perLayer], ["200", "8"], "other details: the DOT's");
  // שינוי בפקע עם מפתח אחר שואל מול אריזת ה־DOT, לא מול המיוחדת
  const asked = must(await api.savePackData({ woId: otherDetails.woId, values: { perLayer: "9" } }));
  assert.equal(asked.ask?.source, "dot");
  assert.match(asked.ask?.itemLabel ?? "", /לקוח א · פרטים: תחתית/);
  // העתקה מהפקע עם האריזה המיוחדת לפקע של לקוח אחר: האריזה לא עוברת, הפקע מקבלת את של ה־DOT
  const no = String(880000 + Math.floor(Math.random() * 99999));
  const { id: copyOrder } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח ג", itemCode: item, description: item, qty: 500, gross: 500, dueDate: "2026-12-01" }));
  const { id: copyWo } = must(await api.advanceOrder({ orderId: copyOrder, qty: 500, gross: 500, sourceWoId: a.woId } as never));
  assert.equal((await traitsOf(copyOrder)).pack?.perLayer, undefined, "the special packing didn't come with the copy");
  must(await api.saveRoute({ woId: copyWo, centers: ["pack"] }));
  must(await api.releaseWork([copyWo]));
  must(await api.getStation(copyWo));
  assert.deepEqual([(await traitsOf(copyOrder)).pack.perCarton, (await traitsOf(copyOrder)).pack.perLayer], ["200", "8"], "it gets the DOT's when opened");
});

test("knife size: one per DOT — completed from history; different values wait as a question in the die store; a value entered applies to every job with the DOT", async () => {
  await plant("מפעל מידה סכין");
  const y = `Dot6${tag}`;
  const e = await job(`KE-${tag}`, { die: { dot: y, knife: "40x50" } }, ["die"]);
  const f = await job(`KF-${tag}`, { die: { dot: y, knife: "42x50" } }, ["die"]);
  const g = await job(`KG-${tag}`, { die: { dot: y } }, ["die"]);
  let row = must(await api.listDies({ q: `6${tag}` })).rows[0]!;
  assert.equal(row.knife, "");
  assert.deepEqual(new Set(row.knifeQuestion?.map((q) => q.value)), new Set(["40x50", "42x50"]));
  assert.equal((await traitsOf(g.orderId)).die.knife ?? "", "", "not filled while the question is open");
  // עונים במחסן: חל על כל הפקעות
  must(await api.saveDie({ id: row.id, status: row.status, location: "", stripLocation: "", strip: "", arrivedOn: "", note: "", knife: "42x50", packCarton: "", packPerCarton: "" }));
  for (const j of [e, f, g]) assert.equal((await traitsOf(j.orderId)).die.knife, "42x50");
  row = must(await api.listDies({ q: `6${tag}` })).rows[0]!;
  assert.deepEqual([row.knife, row.knifeQuestion], ["42x50", null]);
  // ערך אחד בהיסטוריה: משלים לפקע שחסר לה
  const z = `Dot7${tag}`;
  const h = await job(`KH-${tag}`, { die: { dot: z, knife: "30" } }, ["die"]);
  const i = await job(`KI-${tag}`, { die: { dot: z } }, ["die"]);
  must(await api.listDies({ q: `7${tag}` }));
  assert.equal((await traitsOf(i.orderId)).die.knife, "30");
  // פקע חדשה עם ה־DOT: נכנסת לתחנה ומקבלת
  const k = await job(`KK-${tag}`, { die: { dot: `DOT 7${tag}` } }, ["die"]);
  must(await api.getStation(k.woId));
  assert.equal((await traitsOf(k.orderId)).die.knife, "30");
  // נרשם במאפייני הפקע: לכל ה־DOT
  const saved = must(await api.saveTraits({ woId: i.woId, centerId: "die", values: { dot: z, knife: "31" } }));
  assert.match(saved.note, /מידה סכין עודכנה/);
  for (const j of [h, i, k]) assert.equal((await traitsOf(j.orderId)).die.knife, "31");
});

test("knife size at the paper station (owner 5.11, job 1003327: 'מידה סכין לא עבר בפקעות מהמערכת הישנה ... זה גם מגיע ממחסן המבלטים'): empty there, it takes the die station's, also when that came from the die store; a change follows it; what was typed there differently stays", async () => {
  await plant("מפעל מידה סכין בנייר");
  const tag = String(Math.floor(Math.random() * 90000) + 10000);
  const dot = `DOT 8${tag}`;
  // כמו מהמערכת הישנה: ST_KNF ממלא רק את השטאנץ
  const old = await job(`PK-${tag}`, { die: { dot, knife: "686/407" }, paper: { material: "דופלקס" } }, ["paper", "die"]);
  assert.equal((await loadTraits(old.woId as never)).ok, true);
  let t = await traitsOf(old.orderId);
  assert.equal(t.paper.knife, "686/407");
  assert.equal(t.paper.material, "דופלקס", "nothing else moves");
  // בלי ערך בפקע: מהמחסן
  must(await api.listDies({ q: `8${tag}` }));
  const fromStore = await job(`PL-${tag}`, { die: { dot } }, ["paper", "die"]);
  must(await loadTraits(fromStore.woId as never));
  assert.deepEqual([(await traitsOf(fromStore.orderId)).die.knife, (await traitsOf(fromStore.orderId)).paper.knife], ["686/407", "686/407"]);
  // נכתב בנייר אחרת: לא נדרס, גם לא בשינוי
  const typed = await job(`PM-${tag}`, { die: { dot, knife: "686/407" }, paper: { knife: "700/400" } }, ["paper", "die"]);
  must(await loadTraits(typed.woId as never));
  assert.equal((await traitsOf(typed.orderId)).paper.knife, "700/400");
  must(await api.saveTraits({ woId: old.woId, centerId: "die", values: { dot, knife: "690/410" } }));
  t = await traitsOf(old.orderId);
  assert.deepEqual([t.die.knife, t.paper.knife], ["690/410", "690/410"]);
  assert.equal((await traitsOf(fromStore.orderId)).paper.knife, "690/410", "other jobs with the die too");
  // בעלים 16.11 ("מידה סכין הוא פרמטר זהה מתחנת הנייר"): ערך אחד בשתי התחנות — מה שנכתב בנייר אחרת כבר לא נשאר
  assert.deepEqual([(await traitsOf(typed.orderId)).die.knife, (await traitsOf(typed.orderId)).paper.knife], ["690/410", "690/410"]);
});

test("a job that arrives with a different carton / units per carton stops at glue or pack and asks: mistake (back to the DOT), whole DOT, or this job only", async () => {
  const p = await plant("מפעל עצירת אריזה");
  const dot = `Dot8${tag}`;
  const first = await job(`PA-${tag}`, { die: { dot }, pack: { carton: "NX", perCarton: "200" } }, ["glue", "pack"]);
  must(await api.savePackData({ woId: first.woId, values: { carton: "NX", perCarton: "200" }, scope: "dot" }));
  // נפתחה עם 300 בקרטון (למשל בהזמנה): נעצרת בהדבקה
  const odd = await job(`PB-${tag}`, { die: { dot }, pack: { carton: "NX", perCarton: "300" } }, ["glue", "pack"]);
  const view = must(await api.getStation(odd.woId));
  assert.deepEqual([view.pack?.dotAsk?.from.perCarton, view.pack?.dotAsk?.to.perCarton], ["200", "300"]);
  const stop = await api.startSetup({ woId: odd.woId, machineId: `${p.plantId}-glue` });
  assert.equal(stop.ok, false);
  assert.match((stop as { error: string }).error, /שונים מאריזת DOT/);
  // טעות: חוזרת לאריזת ה־DOT, והתחנה ממשיכה
  must(await api.savePackData({ woId: odd.woId, values: { carton: "NX", perCarton: "200" } }));
  assert.equal((await traitsOf(odd.orderId)).pack.perCarton, "200");
  must(await api.startSetup({ woId: odd.woId, machineId: `${p.plantId}-glue` }));
  // אחרת: רק לפקע הזו — בלי לשנות שדה
  const own = await job(`PC-${tag}`, { die: { dot }, pack: { carton: "F1", perCarton: "200" } }, ["glue", "pack"]);
  must(await api.savePackData({ woId: own.woId, values: {}, scope: "job" }));
  assert.equal(must(await api.getStation(own.woId)).pack?.dotAsk, null, "its own packing — no more question");
});

test("packing history for a DOT never changes back: one packing becomes the DOT default but a closed job without instructions stays as it was; different packings — no default and no die-store question; a new job asks which to copy from (latest / majority), and copying fills only that job", async () => {
  await plant("מפעל היסטוריית אריזה");
  const close = (j: { woId: string }) => raw(`update work_orders set status = 'done' where id = $1`, [j.woId]);
  // אריזה אחת בהיסטוריה + פקע סגורה בלי הוראות: ברירת המחדל של ה־DOT, והסגורה לא מתמלאת אחורה
  const r = `Dot9${tag}`;
  await job(`R1-${tag}`, { die: { dot: r }, pack: { carton: "NX", perCarton: "100" } }, ["die"]);
  const r2 = await job(`R2-${tag}`, { die: { dot: r } }, ["die"]);
  await close(r2);
  let row = must(await api.listDies({ q: `9${tag}` })).rows[0]!;
  assert.deepEqual([row.packCarton, row.packPerCarton], ["NX", "100"]);
  assert.equal((await traitsOf(r2.orderId)).pack?.perCarton ?? "", "", "a closed job is not filled backwards");
  // אריזות שונות: שלוש NX/200 (גם "200 יח׳"), והאחרונה F1/150; פקע סגורה בלי הוראות
  const q = `Dot4${tag}`;
  const a1 = await job(`QA-${tag}`, { die: { dot: q }, pack: { carton: "NX", perCarton: "200" } }, ["die"]);
  const a2 = await job(`QB-${tag}`, { die: { dot: q }, pack: { carton: "NX", perCarton: "200 יח׳" } }, ["die"]);
  const a3 = await job(`QC-${tag}`, { die: { dot: q }, pack: { carton: "NX", perCarton: "200" } }, ["die"]);
  const b1 = await job(`QD-${tag}`, { die: { dot: q }, pack: { carton: "F1", perCarton: "150" } }, ["die"]);
  const old = await job(`QE-${tag}`, { die: { dot: q } }, ["die"]);
  await close(old);
  const history = () => raw(`select id, center_traits from orders where id = any($1) order by id`, [[a1, a2, a3, b1, old].map((j) => j.orderId)]);
  const before = await history();
  row = must(await api.listDies({ q: `4${tag}` })).rows[0]!;
  assert.deepEqual([row.packCarton, row.packPerCarton], ["", ""], "no default chosen alone");
  assert.equal("packQuestion" in row, false, "no packing question in the die store");
  // פקע חדשה בלי הוראות: באריזה שואלת ממי להעתיק — לא ממלאת לבד
  const fresh = await job(`QF-${tag}`, { die: { dot: q } }, ["pack"]);
  const ask = must(await api.getStation(fresh.woId)).pack?.copyAsk;
  assert.ok(ask, "asks which to copy from");
  assert.deepEqual([ask.latest.carton, ask.latest.perCarton, ask.latest.lastWoNo], ["F1", "150", b1.no], "the latest");
  assert.deepEqual([ask.majority.carton, ask.majority.count], ["NX", 3], "the majority");
  assert.equal((await traitsOf(fresh.orderId)).pack?.carton ?? "", "", "nothing filled before the answer");
  // מעתיקים מהרוב: רק הפקע הזו; ההיסטוריה וה־DOT לא משתנים
  must(await api.savePackData({ woId: fresh.woId, values: { carton: "NX", perCarton: "200" }, copyFrom: "מהרוב" }));
  assert.deepEqual([(await traitsOf(fresh.orderId)).pack.carton, (await traitsOf(fresh.orderId)).pack.perCarton], ["NX", "200"]);
  assert.equal(must(await api.getStation(fresh.woId)).pack?.copyAsk, null, "answered");
  const moves = must(await api.getInquiry(fresh.woId)).movements.filter((m) => m.kind === "trait");
  assert.ok(moves.some((m) => /הועתק מהרוב/.test(m.summary)), JSON.stringify(moves.map((m) => m.summary)));
  assert.deepEqual(await history(), before, "history untouched");
  row = must(await api.listDies({ q: `4${tag}` })).rows[0]!;
  assert.deepEqual([row.packCarton, row.packPerCarton], ["", ""], "the DOT stays without a default — the next new job asks again");
  // הפקע הבאה שואלת שוב; המק״ט שכבר נארז F1/150 מסומן
  const again = await job(`QD-${tag}`, { die: { dot: q } }, ["pack"]);
  const ask2 = must(await api.getStation(again.woId)).pack?.copyAsk;
  assert.equal(ask2?.majority.count, 4);
  assert.equal(ask2?.options.find((o) => o.carton === "F1")?.sameItem, true, "its item code was packed F1/150");
  // ברירת מחדל שנקבעה במחסן: פקעות פתוחות בלי הוראות מקבלות, סגורות לא; פקע חדשה כבר לא שואלת
  must(await api.saveDie({ id: row.id, status: row.status, location: "", stripLocation: "", strip: "", arrivedOn: "", note: "", knife: "", packCarton: "NX", packPerCarton: "200" }));
  assert.equal((await traitsOf(again.orderId)).pack.carton, "NX", "open job without instructions");
  assert.equal((await traitsOf(old.orderId)).pack?.carton ?? "", "", "the closed job stays");
  const next = await job(`QG-${tag}`, { die: { dot: q } }, ["pack"]);
  assert.equal(must(await api.getStation(next.woId)).pack?.copyAsk, null);
});

test("old-system placeholder text ('להכניס נתונים', carton 'לא') is not a packing instruction: the DOT keeps one packing, and the open job gets it when it reaches a station", async () => {
  await plant("מפעל ממלא מקום");
  const d = `Dot3${tag}`;
  await job(`PH1-${tag}`, { die: { dot: d }, pack: { carton: "N", perCarton: "200" } }, ["die"]);
  const ph = await job(`PH2-${tag}`, { die: { dot: d }, pack: { carton: "לא", perCarton: "להכניס נתונים" } }, ["die"]);
  const row = must(await api.listDies({ q: `3${tag}` })).rows[0]!;
  assert.deepEqual([row.packCarton, row.packPerCarton], ["N", "200"]);
  must(await api.getStation(ph.woId));
  assert.deepEqual([(await traitsOf(ph.orderId)).pack.carton, (await traitsOf(ph.orderId)).pack.perCarton], ["N", "200"]);
});

test("knife size conflict asks at the die station and in the die traits too; the answer applies to every job with the DOT and closes the question", async () => {
  await plant("מפעל סכין בתחנה");
  const y = `Dot2${tag}`;
  const e = await job(`SE-${tag}`, { die: { dot: y, knife: "40x50" } }, ["die"]);
  const f = await job(`SF-${tag}`, { die: { dot: y, knife: "42x50" } }, ["die"]);
  const g = await job(`SG-${tag}`, { die: { dot: y } }, ["die"]);
  const asks = must(await api.getDieAsks(g.woId));
  assert.deepEqual(new Set(asks.knife?.options.map((o) => o.value)), new Set(["40x50", "42x50"]));
  assert.equal(must(await api.loadTraits(g.woId)).asks.knife?.length, 2, "also in the die traits");
  must(await api.answerDieKnife({ woId: g.woId, value: "42x50" }));
  for (const j of [e, f, g]) assert.equal((await traitsOf(j.orderId)).die.knife, "42x50");
  assert.equal(must(await api.getDieAsks(g.woId)).knife, null);
  assert.equal(must(await api.loadTraits(g.woId)).asks.knife, null);
  const moves = must(await api.getInquiry(g.woId)).movements.filter((m) => m.kind === "trait");
  assert.ok(moves.some((m) => /מידה סכין ל־DOT .+ נקבעה בתחנה: 42x50/.test(m.summary)), JSON.stringify(moves.map((m) => m.summary)));
  const row = must(await api.listDies({ q: `2${tag}` })).rows[0]!;
  assert.deepEqual([row.knife, row.knifeQuestion], ["42x50", null], "the die store too");
});

test("end of the die station: a die with no location — or listed in more than one place — asks where it is, until the DOT has one place; a scrapped die is not asked about", async () => {
  const p = await plant("מפעל מיקום בסיום");
  const d = `Dot1${tag}`;
  const a = await job(`LA-${tag}`, { die: { dot: d } }, ["die"]);
  let ask = must(await api.getDieAsks(a.woId)).location;
  assert.equal(ask?.missing, true, "no location");
  must(await api.answerDieLocationAtStation({ woId: a.woId, place: "מדף 12" }));
  assert.equal(must(await api.getDieAsks(a.woId)).location, null, "resolved");
  assert.equal((await traitsOf(a.orderId)).die.diePlace, "מדף 12", "written on the jobs with the DOT");
  const die = (await raw(`select id, location from dies where plant_id = $1 and dot_key = $2`, [p.plantId, `1${tag}`]))[0] as { id: string; location: string };
  assert.equal(die.location, "מדף 12");
  // רשום בשני מקומות (מקובץ הבדיקה): שואל עד שנקבע מקום אחד
  const place = (where: string) => ({ place: where, locator: "", checked: "2026-09-01", source: "בדיקה" });
  await raw(`update dies set location_question = $2 where id = $1`, [die.id, JSON.stringify({ die: [place("מדף 12"), place("ארון 3")], strip: [] })]);
  ask = must(await api.getDieAsks(a.woId)).location;
  assert.deepEqual([ask?.missing, ask?.die.map((x) => x.place)], [false, ["מדף 12", "ארון 3"]]);
  must(await api.answerDieLocationAtStation({ woId: a.woId, place: "ארון 3" }));
  assert.equal(must(await api.getDieAsks(a.woId)).location, null);
  const events = (await raw(`select note from die_events where die_id = $1 and kind = 'location'`, [die.id])) as { note: string }[];
  assert.ok(events.some((ev) => /מיקום המבלט: ארון 3 \(בסיום שטאנץ/.test(ev.note)), JSON.stringify(events));
  // מבלט שנזרק — לא שואלים
  await raw(`update dies set status = 'scrapped', location = '' where id = $1`, [die.id]);
  assert.equal(must(await api.getDieAsks(a.woId)).location, null);
});
