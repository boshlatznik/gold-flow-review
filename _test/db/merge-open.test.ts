// איחוד: נפתח במסך הפתיחה ויושב במסך השחרור בלבד (בעלים 4.11). שם קצר, הוצאת שורה מאיחוד, ביטול כשנשארה אחת (ה־COMB נשאר בהיסטוריה), פירוק מלא,
// שורה שכבר באיחוד לא מצטרפת בשקט, ואיחוד מעורב דו צדדי — צד א׳ מפקע וצד ב׳ מהצעה, בלי לשנות את המקורות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quote from "@/lib/mes/quote-api";
import { emptyQuote } from "@/lib/mes/quote";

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

async function plant(name: string) {
  const uid = `mo-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}
const order = async (itemCode: string, qty: number, dueDate: string, description = "GENERIC PACKAGE,COM MODULE") => {
  const jobNo = String(700000 + Math.floor(Math.random() * 99999));
  return { id: must(await api.createOrder({ jobNo, orderNo: "UDO2602050", customer: "לקוח ט", itemCode, description, qty, gross: qty, dueDate })).id, jobNo };
};
const openRow = async (id: string) => must(await api.listOpenOrders()).find((row) => row.id === id);

test("open-screen merge: three PAC11002-A1 rows with different delivery dates, take one out, then the last two", async () => {
  await plant("מפעל איחוד");
  // תאריך קרוב מ־20 ימי עבודה עולה לתאריך המינימום (notBeforeDue): תאריכים רחוקים, שיישארו שלושה גם בעוד שנה
  const a = await order("PAC11002-A1", 2000, "2036-11-03");
  const b = await order("PAC11002-A1", 2000, "2036-12-02");
  const c = await order("PAC11002-A1", 2000, "2037-01-05");
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b, c].map((row) => ({ orderId: row.id, qty: 2000, ups: 1 })) }));
  assert.equal(merged.name, `${merged.code} · 3 תאריכים`, "same item, three delivery dates: the code and the number of dates, not mixed");
  assert.match(merged.code, /^COMB\/\d{4}$/);
  assert.equal(merged.members.length, 3);
  assert.equal(merged.sides, null);

  // בעלים 4.11: "הפקע אמורה להיות בשחרור - באג השאיר אותה גם בפתיחה - זה לא תקין - זו כפילות"
  for (const row of [a, b, c]) assert.equal(await openRow(row.id), undefined, "off the open screen once merged");
  const line = must(await api.listRelease()).find((l) => l.id === merged.id)!;
  assert.deepEqual(line.parts.map((p) => p.orderId).sort(), [a.id, b.id, c.id].sort(), "on release, with what's needed to take one out");
  assert.deepEqual(line.parts.map((p) => p.cancelled), [false, false, false]);
  // שורה באיחוד לא נפתחת לבד ולא מצטרפת בשקט לאיחוד אחר
  fails(await api.advanceOrder({ orderId: a.id, qty: 2000, gross: 2000 }), /באיחוד/);
  const other = await order("PAC20001-C6", 1500, "2026-11-02", "PACKAGE,GENERAL,EXPANSION CABLE");
  fails(await api.mergeOrders({ name: "", parts: [{ orderId: a.id, qty: 2000, ups: 1 }, { orderId: other.id, qty: 1500, ups: 1 }] }), new RegExp(`כבר באיחוד ${merged.code.replace("/", "\\/")}`));
  fails(await api.deleteOpenOrders([a.id]), /באיחוד/);

  // הורדת סימון משורה אחת: רק היא יוצאת, השאר נשאר והשם מחושב מחדש
  const out1 = must(await api.leaveCombo(c.id));
  assert.equal(out1.cancelled, false);
  assert.equal(out1.left, 2);
  assert.equal(out1.name, `${merged.code} · 2 תאריכים`, "recomputed: two dates left");
  assert.ok(await openRow(c.id), "the row taken out is back on the open screen");
  assert.equal(await openRow(a.id), undefined, "the rest stay in the combination");
  const head = (await raw(`select status, sheet_ups, units_open, wo_no from work_orders where id = $1`, [merged.id]))[0] as any;
  assert.equal(head.status, "draft");
  // אותו מק״ט: יח׳ במבלט לא לפי מספר השורות — עדיין לא נקבעו (לא 2)
  assert.equal(head.units_open, true);
  assert.equal(must(await api.listRelease()).find((l) => l.id === merged.id)!.perSheet, 0);
  assert.equal(head.wo_no.split("+").length, 2);
  must(await api.advanceOrder({ orderId: c.id, qty: 2000, gross: 2000 }));

  // נשארה אחת: האיחוד מתבטל, וה־COMB לא נמחק מההיסטוריה
  const out2 = must(await api.leaveCombo(b.id));
  assert.equal(out2.cancelled, true);
  const after = (await raw(`select status, comb_code from work_orders where id = $1`, [merged.id]))[0] as any;
  assert.equal(after.status, "cancelled");
  assert.equal(after.comb_code, merged.code);
  assert.ok(await openRow(a.id), "one left: the combination is gone and both are back");
  assert.ok(await openRow(b.id));
  const history = must(await api.getInquiry(merged.id)).movements.filter((m) => m.kind === "combo").map((m) => m.summary);
  assert.ok(history.some((h) => h.includes("נפתח איחוד")) && history.some((h) => h.includes("בוטל")), history.join(" | "));
});

test("open-screen merge: mixed two-sided — side A from an existing (closed) job, side B from a quote; sources unchanged; full dissolve", async () => {
  const p = await plant("מפעל דו צדדי");
  // מקור לצד א׳: פקע רגילה שכבר נסגרה
  const reg = await order("REG-1", 3000, "2026-11-01", "קופסה");
  const { id: regWo } = must(await api.advanceOrder({ orderId: reg.id, qty: 3000, gross: 3000 }));
  must(await api.saveRoute({ woId: regWo, centers: ["print", "die", "glue"] }));
  must(await api.releaseWork([regWo]));
  await raw(`update work_orders set status = 'done' where id = $1`, [regWo]);
  // בחיפוש להעתקה: תאריך, DOT ופרטים (LOT) לכל פקע, וחיפוש גם לפי DOT
  await raw(`update orders set center_traits = $1, lot = $2 where id = $3`, [JSON.stringify({ die: { dot: "X1185" } }), "GRAPE", reg.id]);
  const hit = must(await api.searchCopyJobs("X1185")).find((h) => h.woId === regWo);
  assert.ok(hit, "found by DOT");
  assert.equal(hit!.dueDate, String(((await raw(`select due_date from orders where id = $1`, [reg.id]))[0] as any).due_date).slice(0, 10));
  assert.equal(hit!.dot, "X1185");
  assert.equal(hit!.details, "GRAPE");
  const regRoute = (await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [regWo])).map((r: any) => r.center_id);
  // מקור לצד ב׳: הצעת מחיר
  const q = must(await quote.saveQuote({ ...emptyQuote(), customer: "לקוח כח", itemCode: "Q-1", description: "הצעה" }));

  const x = await order("880137", 5000, "2026-11-01", "קופסא לספוג סבון חוחובה");
  const y = await order("880138", 5000, "2026-11-01", "חבק לקופסא לספוג סבון חוחובה");
  const z = await order("880139", 5000, "2026-11-01", "קופסא לספוג סבון ונילה");
  const merged = must(
    await api.mergeOrders({
      name: "",
      twoSided: true,
      sideA: { woId: regWo, quoteId: "" },
      sideB: { woId: "", quoteId: q.id },
      parts: [{ orderId: x.id, qty: 5000, ups: 2 }, { orderId: y.id, qty: 5000, ups: 2 }, { orderId: z.id, qty: 5000, ups: 1 }],
    }),
  );
  assert.equal(merged.name, `${merged.code} · מעורב`, "several items, no die: the code and mixed");
  assert.ok(merged.sides, "two-sided shows its sides");
  assert.equal(merged.sides!.a, merged.woNo);
  assert.equal(merged.sides!.b, `${merged.woNo}D`);
  const sideB = (await raw(`select w.id, w.status, w.linked, w.job_type, o.item_code from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.wo_no = $2`, [p.plantId, merged.sides!.b]))[0] as any;
  assert.equal(sideB.status, "draft");
  assert.equal(sideB.item_code, `${merged.code} - B צד`, "side B carries the merge code, not the first part");
  const quoteNo = ((await raw(`select quote_no, order_id from quotes where id = $1`, [q.id]))[0] as any);
  assert.equal(sideB.linked, quoteNo.quote_no, "side B is linked to its own quote");
  assert.equal(quoteNo.order_id ?? null, null, "the quote itself is not changed");
  const sideBRoute = (await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [sideB.id])).map((r: any) => r.center_id);
  assert.ok(sideBRoute.includes("print"), `side B route from the quote: ${sideBRoute.join(",")}`);
  // צד א׳: הניתוב מהפקע הסגורה, עד השטאנץ בגיליון ומה שאחריו לחלקים; המקור לא השתנה
  const head = (await raw(`select linked, job_type, after_route from work_orders where id = $1`, [merged.id]))[0] as any;
  assert.equal(head.linked, reg.jobNo);
  assert.equal(head.job_type, "דו צדדי");
  assert.deepEqual(JSON.parse(head.after_route), ["glue", "ship"]);
  assert.deepEqual((await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [regWo])).map((r: any) => r.center_id), regRoute);
  assert.equal(((await raw(`select status from work_orders where id = $1`, [regWo]))[0] as any).status, "done");

  // שורה יוצאת מאיחוד דו צדדי: השם מחושב מחדש בסדר המקורי, וצד ב׳ הולך עם האיחוד (מספר ושם)
  const out = must(await api.leaveCombo(z.id));
  // המבלט (X1185) הגיע מהמקור עם מאפייני הגיליון — בשם, כמו "COMB/… · DGLW6583"
  assert.equal(out.name, `${merged.code} · מעורב · X1185`);
  const renamed = (await raw(`select w.wo_no, o.description from work_orders w join orders o on o.id = w.order_id where w.id = $1`, [sideB.id]))[0] as any;
  assert.equal(renamed.wo_no, `${x.jobNo}+${y.jobNo}D`);
  assert.equal(renamed.description, `${merged.code} · מעורב · X1185 - B צד`);
  const routeAfter = (await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [sideB.id])).map((r: any) => r.center_id);
  assert.deepEqual(routeAfter, sideBRoute, "a take-out doesn't touch side B's own route");
  assert.equal(((await raw(`select count(*)::int as n from work_orders where wo_no like $1 and status = 'draft'`, [`%${y.jobNo}D`]))[0] as any).n, 1, "and doesn't open a second side B");
  assert.equal(must(await api.listOpenOrders()).filter((row) => row.itemCode.endsWith(" - B צד")).length, 0, "side B is not a separate row to open");

  // פירוק מלא: הכל חוזר לפתיחה, האיחוד וצד ב׳ מבוטלים ונשארים בהיסטוריה
  const gone = must(await api.dissolveCombo(merged.id));
  assert.equal(gone.freed, 2);
  assert.equal(((await raw(`select status from work_orders where id = $1`, [merged.id]))[0] as any).status, "cancelled");
  assert.equal(((await raw(`select status from work_orders where id = $1`, [sideB.id]))[0] as any).status, "cancelled");
  assert.ok(await openRow(x.id));
  assert.ok(await openRow(y.id));
  fails(await api.dissolveCombo(merged.id), /שוחרר|לא נמצא/);
});

test("a line cancelled in the order while in a combination stays with it on release, marked, until it's taken out; it doesn't come back to the open screen as a loose row", async () => {
  await plant("מפעל ביטול באיחוד");
  const a = await order("C-CANCEL-A", 1000, "2036-11-03");
  const b = await order("C-CANCEL-B", 1000, "2036-11-03");
  const c = await order("C-CANCEL-C", 1000, "2036-11-03");
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b, c].map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'הלקוח ביטל' where id = $1`, [a.id]);
  assert.equal(await openRow(a.id), undefined);
  const line = must(await api.listRelease()).find((l) => l.id === merged.id)!;
  assert.equal(line.parts.find((p) => p.orderId === a.id)?.cancelled, true);
  must(await api.leaveCombo(a.id));
  assert.equal(await openRow(a.id), undefined, "cancelled and with no job: not waiting");
  assert.equal(must(await api.listRelease()).find((l) => l.id === merged.id)!.parts.length, 2);
});

const lineOf = async (id: string) => must(await api.listRelease()).find((l) => l.id === id)!;

test("the big job leaves after the line was saved: sheets come from the orders that are left, not from what the sheet used to make; the jobs' quantities follow", async () => {
  await plant("מפעל הוצאה גדולה");
  const big = await order("BIG-A", 10000, "2036-11-03");
  const b = await order("BIG-B", 1000, "2036-11-03");
  const c = await order("BIG-C", 1000, "2036-11-03");
  const merged = must(await api.mergeOrders({ name: "", parts: [big, b, c].map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  must(await api.saveReleaseLine({ woId: merged.id, qty: 1, perSheet: 3, cut: 1 }));
  assert.equal((await lineOf(merged.id)).qty, 10000);
  must(await api.leaveCombo(big.id));
  const line = await lineOf(merged.id);
  assert.deepEqual([line.qty, line.perSheet], [1000, 2], "1,000 sheets of 2, not 10,000");
  const kids = (await raw(`select cw.qty from wo_parts p join work_orders cw on cw.id = p.child_wo_id where p.parent_wo_id = $1`, [merged.id])) as { qty: number }[];
  assert.deepEqual(kids.map((k) => Number(k.qty)), [1000, 1000]);
});

test("jobs waiting for sets (a die's places, no places per job yet): one leaves, the die's places stay and the slot plan still takes it", async () => {
  await plant("מפעל סטים");
  const rows = [await order("SET-A", 1000, "2036-11-03"), await order("SET-B", 1000, "2036-11-03"), await order("SET-C", 1000, "2036-11-03")];
  const merged = must(await api.mergeOrders({ name: "", parts: rows.map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  await raw(`update wo_parts set ups = 0 where parent_wo_id = $1`, [merged.id]);
  await raw(`update work_orders set sheet_ups = 4, sheet_plan = '' where id = $1`, [merged.id]);
  must(await api.leaveCombo(rows[2]!.id));
  assert.equal(((await raw(`select sheet_ups from work_orders where id = $1`, [merged.id]))[0] as any).sheet_ups, 4);
  must(await api.applySlotPlan({ woId: merged.id, slots: 4, oneLayout: true }));
  assert.equal((await lineOf(merged.id)).perSheet, 4);
});

test("a job leaves a slot-planned combination: the plan drops so the planner opens again, the die's places stay, nothing fractional", async () => {
  await plant("מפעל שיבוץ");
  const rows = [await order("PLAN-A", 1000, "2036-11-03"), await order("PLAN-B", 1000, "2036-11-03"), await order("PLAN-C", 1000, "2036-11-03")];
  const merged = must(await api.mergeOrders({ name: "", parts: rows.map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  must(await api.applySlotPlan({ woId: merged.id, slots: 6, oneLayout: true }));
  assert.equal((await lineOf(merged.id)).slotPlanned, true);
  must(await api.leaveCombo(rows[2]!.id));
  const line = await lineOf(merged.id);
  assert.equal(line.slotPlanned, false, "the planner opens again");
  assert.equal(line.perSheet + line.emptySlots, 6, "the die still has 6 places");
  assert.equal(line.perSheet, 4);
  assert.equal(line.qty, 500);
  must(await api.saveReleaseLine({ woId: merged.id, qty: 500, perSheet: 4, cut: 1 }));
  const saved = await lineOf(merged.id);
  assert.equal(saved.perSheet + saved.emptySlots, 6, "a save afterwards doesn't lose the die's places");
  assert.equal(saved.slotPlanned, false);
});

test("a job leaves and one item is left: the die's places stay, the rows lose their own places, and the row agrees with itself", async () => {
  await plant("מפעל פריט אחד");
  const a = await order("SAME-1", 1000, "2036-11-03");
  const b = await order("SAME-1", 500, "2036-12-03");
  const other = await order("OTHER-1", 300, "2036-11-03");
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b, other].map((row) => ({ orderId: row.id, qty: 500, ups: 1 })) }));
  must(await api.leaveCombo(other.id));
  const line = await lineOf(merged.id);
  assert.deepEqual([line.perSheet, line.emptySlots, line.qty], [3, 0, 500], "1,500 on 3 places");
  assert.deepEqual(line.parts.map((p) => p.ups), [0, 0]);
});

test("what the take-out says is what happened: a cancelled line doesn't come back, the other one does", async () => {
  await plant("מפעל הודעות");
  const a = await order("SAY-A", 1000, "2036-11-03");
  const b = await order("SAY-B", 1000, "2036-11-03");
  const c = await order("SAY-C", 1000, "2036-11-03");
  must(await api.mergeOrders({ name: "", parts: [a, b, c].map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'בדיקה' where id = $1`, [a.id]);
  assert.deepEqual(must(await api.leaveCombo(a.id)).back, [], "cancelled: not back");
  const last = must(await api.leaveCombo(b.id));
  assert.equal(last.cancelled, true);
  assert.deepEqual(last.back, [b.jobNo, c.jobNo].sort(), "both of the last two are back");
});

test("a sheet from the old system: no taking out here, on the server and on the screen", async () => {
  await plant("מפעל ישן");
  const a = await order("OLD-A", 1000, "2036-11-03");
  const b = await order("OLD-B", 1000, "2036-11-03");
  const c = await order("OLD-C", 1000, "2036-11-03");
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b, c].map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  await raw(`update work_orders set legacy_no = '410' where id = $1`, [merged.id]);
  assert.equal((await lineOf(merged.id)).legacy, true);
  fails(await api.leaveCombo(a.id), /מהמערכת הישנה/);
  const kid = ((await raw(`select child_wo_id from wo_parts where parent_wo_id = $1 limit 1`, [merged.id]))[0] as any).child_wo_id;
  fails(await api.deleteWo(kid), /מהמערכת הישנה. מורידים את כל הגיליון/);
  assert.equal((await lineOf(merged.id)).parts.length, 3);
});

test("a job waiting in a combination isn't deleted from its card: the card says where to take it out, and nothing is left half done", async () => {
  await plant("מפעל מחיקה מהכרטיס");
  const a = await order("DEL-A", 1000, "2036-11-03");
  const b = await order("DEL-B", 1000, "2036-11-03");
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b].map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  const child = ((await raw(`select child_wo_id from wo_parts where parent_wo_id = $1 and order_id = $2`, [merged.id, b.id]))[0] as any).child_wo_id;
  fails(await api.deleteWo(child), /מוציאים אותה מהאיחוד במסך השחרור/);
  assert.equal((await lineOf(merged.id)).parts.length, 2);
  // מצב שכבר נוצר בעבר (הבן נמחק): כל המסכים מסכימים שהשורה לא ממתינה לפתיחה, והיא עדיין יוצאת מהשחרור
  await raw(`delete from work_orders where id = $1`, [child]);
  assert.equal(await openRow(b.id), undefined);
  assert.equal(must(await api.searchJobs({ woNo: b.jobNo })).rows.some((r) => r.woNo === b.jobNo && r.status === "open"), false);
  must(await api.leaveCombo(b.id));
  assert.ok(await openRow(b.id));
});

test("the first job of a two-sided combination leaves: side B moves with it to the next job's customer and order, and its sheets follow", async () => {
  await plant("מפעל צד ב");
  const q = must(await quote.saveQuote({ ...emptyQuote(), customer: "לקוח כח", itemCode: "Q-2", description: "הצעה" }));
  const x = await order("SIDE-X", 9000, "2036-11-03");
  const y = await order("SIDE-Y", 1000, "2036-11-03");
  const z = await order("SIDE-Z", 1000, "2036-11-03");
  await raw(`update orders set customer = 'לקוח ראשון', order_no = 'PO-1', order_code = '26/90001' where id = $1`, [x.id]);
  await raw(`update orders set customer = 'לקוח שני', order_no = 'PO-2', order_code = '26/90002', lot = 'פרט של הבא' where id in ($1, $2)`, [y.id, z.id]);
  const merged = must(await api.mergeOrders({ name: "", twoSided: true, sideA: { woId: "", quoteId: "" }, sideB: { woId: "", quoteId: q.id }, parts: [x, y, z].map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  must(await api.saveReleaseLine({ woId: merged.id, qty: 1, perSheet: 3, cut: 1 }));
  must(await api.leaveCombo(x.id));
  const head = (await raw(`select wo_no, qty from work_orders where id = $1`, [merged.id]))[0] as any;
  const side = (await raw(`select w.qty, o.customer, o.order_no, o.order_code from work_orders w join orders o on o.id = w.order_id where w.wo_no = $1 and w.status = 'draft'`, [`${head.wo_no}D`]))[0] as any;
  assert.deepEqual([side.customer, side.order_no, side.order_code], ["לקוח שני", "PO-2", "26/90002"]);
  const sideLot = (await raw(`select o.lot, o.details from work_orders w join orders o on o.id = w.order_id where w.wo_no = $1 and w.status = 'draft'`, [`${head.wo_no}D`]))[0] as any;
  assert.equal(sideLot.lot, "פרט של הבא", "the next job's details too");
  assert.equal(Number(head.qty), 1000);
  assert.equal(Number(side.qty), 1000, "the same sheets as side A");
});

test("two jobs with the same description tell themselves apart (owner 4.11: 'שתיהן ניראות זהות מהתיאור'): the job's details on the job and on release; where the order came from isn't a detail", async () => {
  await plant("מפעל פרטים");
  const a = await order("TWIN-1", 5000, "2036-11-03", "מארז עוגיות");
  const b = await order("TWIN-1", 5000, "2036-12-03", "מארז עוגיות");
  await raw(`update orders set lot = 'תחתית' where id = $1`, [a.id]);
  await raw(`update orders set details = 'הזמנת רכש' where id = $1`, [b.id]);
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b].map((row) => ({ orderId: row.id, qty: 5000, ups: 1 })) }));
  const parts = must(await api.getWo(merged.id)).parts;
  assert.deepEqual(parts.map((p) => [p.childNo, p.details]).sort(), [[a.jobNo, "תחתית"], [b.jobNo, ""]].sort());
  const line = await lineOf(merged.id);
  assert.equal(line.parts.find((p) => p.orderId === a.id)?.details, "תחתית");
});

test("an archived job taken out doesn't claim it came back", async () => {
  await plant("מפעל ארכיון והוצאה");
  const a = await order("AR2-A", 1000, "2036-11-03");
  const b = await order("AR2-B", 1000, "2036-11-03");
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b].map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  await raw(`update orders set archived_at = now() where id = $1`, [a.id]);
  assert.equal((await lineOf(merged.id)).parts.find((p) => p.orderId === a.id)?.archived, true);
  assert.deepEqual(must(await api.leaveCombo(a.id)).back, [b.jobNo]);
});

test("a combination whose first order went to the archive while another is live stays on release: it has nowhere else to be", async () => {
  await plant("מפעל ארכיון");
  const a = await order("ARC-A", 1000, "2036-11-03");
  const b = await order("ARC-B", 1000, "2036-11-03");
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b].map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  await raw(`update orders set archived_at = now() where id = $1`, [a.id]);
  assert.ok(must(await api.listRelease()).some((l) => l.id === merged.id));
  await raw(`update orders set archived_at = now() where id = $1`, [b.id]);
  assert.equal(must(await api.listRelease()).some((l) => l.id === merged.id), false, "all of it in the archive: gone from the list");
});

test("open-screen merge: a part of a combination already on the floor cannot be merged again (its waiting child would be deleted)", async () => {
  await plant("מפעל איחוד ברצפה");
  const a = await order("LID-9", 1000, "2026-11-02");
  const b = await order("BASE-9", 1000, "2026-11-02");
  const c = await order("CUP-9", 1000, "2026-11-02");
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b].map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  await raw(`update work_orders set status = 'released' where id = $1`, [merged.id]);
  const child = ((await raw(`select child_wo_id from wo_parts where parent_wo_id = $1 and order_id = $2`, [merged.id, b.id]))[0] as any).child_wo_id;
  fails(await api.mergeOrders({ name: "", parts: [b, c].map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }), /חלק מהאיחוד/);
  assert.equal(((await raw(`select status from work_orders where id = $1`, [child]))[0] as any)?.status, "held", "the waiting child is untouched");
});

test("slot plan on a merge (COMB/0006): slots by quantity ratio, fewest sheets; each job gets exactly its quantity; layouts become separate merges", async () => {
  await plant("מפעל שיבוץ");
  const qtys = [10000, 10000, 3000, 2000, 500, 3000, 500, 1000];
  const rows = [];
  // כמה סוגים (טעמים) על אותו מבלט — מק״ט לכל שורה; אותו מק״ט בכל השורות הוא פריט אחד, בלי שיבוץ מקומות
  for (const [i, q] of qtys.entries()) rows.push({ ...(await order(`Dot156195-${i + 1}`, q, "2026-09-30", "מארז לטבק QWEET")), q });
  const merged = must(await api.mergeOrders({ name: "", parts: rows.map((r) => ({ orderId: r.id, qty: r.q, ups: 1 })) }));
  const res = must(await api.applySlotPlan({ woId: merged.id, slots: 40 }));
  assert.equal(res.plan.totalSheets, 750);
  assert.equal(res.plan.layouts.length, 2);
  // מה שיוצא מכל פקע — מכל האיחודים יחד — שווה לכמות שלה, ולא מספר אחיד
  const parts = (await raw(
    `select o.job_no, o.qty_ordered, p.ups, p.qty as produced, w.qty as sheets, w.comb_code
     from wo_parts p join orders o on o.id = p.order_id join work_orders w on w.id = p.parent_wo_id
     where o.id = any($1) and w.status = 'draft'`, [rows.map((r) => r.id)])) as any[];
  const layoutSize = (layout: number) => res.plan.rows.filter((x) => x.layout === layout).length;
  assert.equal(parts.length, res.plan.rows.filter((r) => layoutSize(r.layout) > 1).length, "the jobs that share a layout are in merges; a single-job layout is a job of its own on release");
  for (const p of parts) {
    assert.equal(Number(p.ups) * Number(p.sheets), Number(p.produced), `${p.job_no}: slots × sheets`);
    assert.equal(Number(p.produced), Number(p.qty_ordered), `${p.job_no}: produced = ordered`);
  }
  assert.ok(new Set(parts.map((p) => Number(p.ups))).size > 1, "slots are not equal for all");
  assert.equal(new Set(parts.map((p) => p.comb_code)).size, res.plan.layouts.filter((l) => l.slots.filter((s) => s > 0).length > 1).length);
  const list = must(await api.listRelease());
  for (const r of res.plan.rows.filter((x) => layoutSize(x.layout) === 1)) {
    const line = list.find((l) => l.woNo === r.label);
    assert.deepEqual([line?.qty, line?.perSheet], [r.sheets, r.slots], `${r.label} is on release`);
  }
  const alone = res.plan.rows.find((r) => layoutSize(r.layout) === 1);
  if (alone) {
    // רק ההזמנות של הבדיקה הזו (מספרי פקע אקראיים — אחרת אפשר לפגוש הזמנה של בדיקה אחרת)
    const o = (await raw(`select per_sheet from orders where job_no = $1 and id = any($2)`, [alone.label, rows.map((r) => r.id)]))[0] as any;
    assert.equal(Number(o.per_sheet), alone.slots, "a job alone on its layout keeps its slots per sheet");
    assert.equal(alone.slots * alone.sheets, alone.qty);
  }
  // כמות ההזמנה לא השתנתה
  const ordered = (await raw(`select qty_ordered from orders where id = any($1)`, [rows.map((r) => r.id)])) as any[];
  assert.deepEqual(ordered.map((o) => Number(o.qty_ordered)).sort((a, b) => a - b), [...qtys].sort((a, b) => a - b));
});

test("slot plan keeps where the cut multiplies (owner 2.11): each new merge starts on the cut the head had marked", async () => {
  await plant("מפעל שיבוץ והכפלה");
  const qtys = [10000, 10000, 10000, 10000, 500, 500, 500, 500];
  const rows = [];
  for (const [i, q] of qtys.entries()) rows.push({ ...(await order(`Dot156196-${i + 1}`, q, "2026-09-30", "מארז לטבק QWEET")), q });
  const merged = must(await api.mergeOrders({ name: "", parts: rows.map((r) => ({ orderId: r.id, qty: r.q, ups: 1 })) }));
  must(await api.saveRoute({ woId: merged.id, centers: ["print", "cut", "cut", "die", "pack"], cutPass: 2 }));
  const res = must(await api.applySlotPlan({ woId: merged.id, slots: 40 }));
  assert.equal(res.plan.layouts.length, 2);
  const combos = (await raw(
    `select distinct p.parent_wo_id as id from wo_parts p join work_orders w on w.id = p.parent_wo_id where p.order_id = any($1) and w.status = 'draft'`,
    [rows.map((r) => r.id)],
  )) as any[];
  assert.ok(combos.length >= 2, `new merges from the head: ${combos.length}`);
  for (const combo of combos) {
    const marks = (await raw(`select cut_mult from route_steps where work_order_id = $1 and center_id = 'cut' order by seq`, [combo.id])) as any[];
    assert.deepEqual(marks.map((m) => Boolean(m.cut_mult)), [false, true]);
  }
});

test("slot plan, single layout (COMB/0006, 20 units × half = 40 slots): the release screen shows 40 slots with 1 empty, not 39", async () => {
  await plant("מפעל פריסה אחת");
  const qtys = [10000, 10000, 3000, 2000, 500, 3000, 500, 1000];
  const rows = [];
  // כמה סוגים (טעמים) על אותו מבלט — מק״ט לכל שורה; אותו מק״ט בכל השורות הוא פריט אחד, בלי שיבוץ מקומות
  for (const [i, q] of qtys.entries()) rows.push({ ...(await order(`Dot156195-${i + 1}`, q, "2026-09-30", "מארז לטבק QWEET")), q });
  const merged = must(await api.mergeOrders({ name: "", parts: rows.map((r) => ({ orderId: r.id, qty: r.q, ups: 1 })) }));
  const res = must(await api.applySlotPlan({ woId: merged.id, slots: 40, oneLayout: true }));
  assert.equal(res.plan.layouts.length, 1);
  assert.equal(res.plan.totalSheets, 834);
  const line = must(await api.listRelease()).find((l) => l.id === merged.id)!;
  assert.equal(line.perSheet, 39, "units of the jobs");
  assert.equal(line.emptySlots, 1);
  assert.equal(line.perSheet + line.emptySlots, 40, "the screen shows the sheet's 40 slots");
  assert.equal(line.qty, 834);
  // שמירה בלי שינוי לא מאבדת את המקום הריק
  must(await api.saveReleaseLine({ woId: merged.id, qty: 834, perSheet: 39 }));
  const after = must(await api.listRelease()).find((l) => l.id === merged.id)!;
  assert.equal(after.perSheet + after.emptySlots, 40);
});

test("slot plan: the empty slot goes to a chosen job (39 → 40 of 40), and the cut is saved and shown", async () => {
  await plant("מפעל מקום ריק");
  const qtys = [10000, 10000, 3000, 2000, 500, 3000, 500, 1000];
  const rows = [];
  // כמה סוגים (טעמים) על אותו מבלט — מק״ט לכל שורה; אותו מק״ט בכל השורות הוא פריט אחד, בלי שיבוץ מקומות
  for (const [i, q] of qtys.entries()) rows.push({ ...(await order(`Dot156196-${i + 1}`, q, "2026-09-30", "מארז לטבק QWEET")), q });
  const merged = must(await api.mergeOrders({ name: "", parts: rows.map((r) => ({ orderId: r.id, qty: r.q, ups: 1 })) }));
  assert.equal(must(await api.listRelease()).find((l) => l.id === merged.id)!.slotPlanned, false);
  const target = (await raw(`select job_no from orders where id = $1`, [rows[4]!.id]))[0] as any;
  // יותר מהמקומות הריקים — נחסם
  const tooMany = await api.applySlotPlan({ woId: merged.id, slots: 40, oneLayout: true, cut: 2, extra: { [target.job_no]: 2 } });
  assert.equal(tooMany.ok, false);
  const res = must(await api.applySlotPlan({ woId: merged.id, slots: 40, oneLayout: true, cut: 2, extra: { [target.job_no]: 1 } }));
  assert.equal(res.plan.layouts[0]!.used, 40);
  assert.equal(res.plan.layouts[0]!.empty, 0);
  const row = res.plan.rows.find((r) => r.label === target.job_no)!;
  assert.equal(row.produced, row.slots * row.sheets);
  assert.ok(row.excess >= row.sheets, "the extra slot shows as excess for that job");
  const line = must(await api.listRelease()).find((l) => l.id === merged.id)!;
  assert.equal(line.perSheet, 40, "40 of 40 slots used");
  assert.equal(line.emptySlots, 0);
  assert.equal(line.cut, 2, "20 units, cut in two");
  assert.equal(line.slotPlanned, true, "after applying, the slot panel folds away");
  must(await api.saveReleaseLine({ woId: merged.id, qty: line.qty, perSheet: 40, cut: 2 }));
  assert.equal(must(await api.listRelease()).find((l) => l.id === merged.id)!.slotPlanned, true, "saving the line keeps it planned");
  // שמירה בלי חיתוך לא מאפסת אותו; שמירה עם חיתוך 4 — נשמר
  must(await api.saveReleaseLine({ woId: merged.id, qty: line.qty, perSheet: 40 }));
  assert.equal(must(await api.listRelease()).find((l) => l.id === merged.id)!.cut, 2);
  must(await api.saveReleaseLine({ woId: merged.id, qty: line.qty, perSheet: 40, cut: 4 }));
  assert.equal(must(await api.listRelease()).find((l) => l.id === merged.id)!.cut, 4);
});

test("5335 (COMB/0012 → COMB/0013, COMB/0014): a merge with a route and sheet attributes, slotted into three sets of several jobs — every merge opened from a set gets the same route, each part its own route after the split, and the sheet attributes (die) — not 'בלי תהליך'", async () => {
  await plant("מפעל פריסות עם תהליך");
  const qtys = [4000, 8000, 2000, 8000, 2000, 8000, 4000, 2000, 2000];
  const rows = [];
  for (const [i, q] of qtys.entries()) rows.push({ ...(await order(`2150011${i}`, q, "2026-11-02", "Geneo")), q });
  const merged = must(await api.mergeOrders({ name: "", parts: rows.map((r) => ({ orderId: r.id, qty: r.q, ups: 1 })) }));
  must(await api.saveRoute({ woId: merged.id, centers: ["print", "die", "glue"] }));
  const headOrder = ((await raw(`select order_id from work_orders where id = $1`, [merged.id]))[0] as any).order_id;
  await raw(`update orders set center_traits = $2 where id = $1`, [headOrder, JSON.stringify({ die: { dot: "159039" } })]);
  await raw(`update wo_parts set after_route = $2 where parent_wo_id = $1`, [merged.id, JSON.stringify(["glue", "pack"])]);
  const headRoute = (await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [merged.id])).map((s: any) => s.center_id);
  // שלושה סטים, בכל אחד כמה פקעות (כמו שסומן ביד ב־5335)
  const no = (i: number) => rows[i]!.jobNo;
  const res = must(await api.applySlotPlan({ woId: merged.id, slots: 4, groups: [[no(0), no(1), no(6)], [no(3), no(5)], [no(2), no(4), no(7), no(8)]] }));
  assert.equal(res.combos.length, 3, `three merges: ${res.combos.join(", ")}`);
  const split = (await raw(
    `select distinct w.id, w.order_id from work_orders w join wo_parts p on p.parent_wo_id = w.id
     where p.order_id = any($1) and w.status = 'draft' and w.id <> $2`, [rows.map((r) => r.id), merged.id])) as any[];
  assert.equal(split.length, 2, "two new merges besides the original");
  for (const c of split) {
    const route = (await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [c.id])).map((s: any) => s.center_id);
    assert.deepEqual(route, headRoute, "the same route as the original merge");
    const traits = JSON.parse(((await raw(`select center_traits from orders where id = $1`, [c.order_id]))[0] as any).center_traits || "{}");
    assert.equal(traits.die?.dot, "159039", "the sheet attributes (die)");
    const after = (await raw(`select after_route from wo_parts where parent_wo_id = $1`, [c.id])).map((p: any) => p.after_route);
    assert.ok(after.every((a: string) => a === JSON.stringify(["glue", "pack"])), "each part keeps its route after the split");
  }
});
