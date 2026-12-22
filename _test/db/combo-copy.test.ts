// העתקה לפקע קומבינציה (C): מפקע רגילה או מקומבינציה, לעולם לא מפקע בן (E).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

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

test("combination copy: from a combination (route, split pass, each child by its role) and from a regular job; never from a child", async () => {
  const uid = `cc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל העתקת קומבינציה" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, qty: number) => {
    const jobNo = String(620000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const itemA = `LID-${tag}`;
  const itemB = `BASE-${tag}`;

  // מקור: קומבינציה A+B, שטאנץ פעמיים והפיצול במעבר השני; ל-A ניתוב משלו אחרי השטאנץ, B בכללי
  const srcA = await order(itemA, 1000);
  const srcB = await order(itemB, 500);
  const src = must(await api.mergeOrders({ name: "מקור", parts: [{ orderId: srcA, qty: 1000, ups: 2 }, { orderId: srcB, qty: 500, ups: 1 }] }));
  const srcParts = must(await api.getWo(src.id)).parts;
  const partA = srcParts.find((p) => p.itemCode === itemA)!;
  must(await api.saveRoute({ woId: src.id, centers: ["print", "die", "foil", "die", "pack"], parts: [{ id: partA.id, after: ["glue"] }], splitPass: 2 }));
  must(await api.releaseWork([src.id]));
  await raw(`update orders set center_traits = $1, units_per_hour = 777 where id = $2`, [JSON.stringify({ die: { tool: "T-9" } }), srcA]);
  const srcNo = ((await raw(`select wo_no from work_orders where id = $1`, [src.id]))[0] as any).wo_no as string;
  const child = (await raw(`select child_wo_id from wo_parts where parent_wo_id = $1 and item_code = $2`, [src.id, itemA]))[0] as any;

  // בחיפוש להעתקה: הקומבינציה מופיעה ומסומנת, הבנים שלה (E) לא
  const hits = must(await api.searchCopyJobs(tag));
  assert.ok(hits.some((h) => h.woId === src.id && h.combo), "the combination is offered");
  assert.ok(!hits.some((h) => h.woId === child.child_wo_id), "a combination child (E) is not offered");

  // פקע בן לא יכולה להיות מקור: לא לקומבינציה ולא לפקע רגילה
  const x1 = await order(itemA, 100);
  const x2 = await order(`OTHER-${tag}`, 100);
  fails(await api.mergeOrders({ name: "מבן", sourceWoId: child.child_wo_id, parts: [{ orderId: x1, qty: 100, ups: 1 }, { orderId: x2, qty: 100, ups: 1 }] }), /פקע בן/);
  const lone = await order(`LONE-${tag}`, 100);
  fails(await api.advanceOrder({ orderId: lone, qty: 100, gross: 100, sourceWoId: child.child_wo_id }), /פקע בן/);

  // קומבינציה חדשה מהקומבינציה: A מקבל את המאפיינים והניתוב של A במקור, C (בלי מקביל) את הכללי
  const newA = await order(itemA, 2000);
  const newC = await order(`CUP-${tag}`, 1000);
  const copy = must(await api.mergeOrders({ name: "העתק", sourceWoId: src.id, parts: [{ orderId: newA, qty: 2000, ups: 2 }, { orderId: newC, qty: 1000, ups: 1 }] }));
  const steps = await raw(`select center_id, rework, split, status from route_steps where work_order_id = $1 order by seq`, [copy.id]);
  assert.deepEqual(steps.map((s: any) => `${s.center_id}:${s.rework}:${s.split}`), ["print:false:false", "die:false:false", "foil:false:false", "die:true:true"]);
  assert.equal((steps[0] as any).status, "active");
  const head = (await raw(`select linked, after_route from work_orders where id = $1`, [copy.id]))[0] as any;
  assert.equal(head.linked, srcNo);
  assert.deepEqual(JSON.parse(head.after_route), ["pack"]);
  // מסך המאפיינים ממספר כמו מסך התהליך: אחרי השטאנץ ממשיכים בשלבי הבנים, ממתין למשלוח אחרון
  const { loadTraits } = await import("@/lib/mes/traits-api");
  const traits = must(await (loadTraits as unknown as (id: string) => Promise<R<{ steps: { centerId: string; seq: number }[] }>>)(copy.id));
  assert.deepEqual(traits.steps.map((x) => `${x.seq}:${x.centerId}`), ["1:print", "2:die", "3:foil", "4:die", "5:pack", "6:ship"]);
  const after = await raw(`select item_code, after_route from wo_parts where parent_wo_id = $1 order by item_code`, [copy.id]);
  assert.deepEqual(Object.fromEntries(after.map((r: any) => [r.item_code, JSON.parse(r.after_route)])), { [`CUP-${tag}`]: ["pack"], [itemA]: ["glue", "ship"] }); // ניתוב משלה נגמר בממתין למשלוח (בעלים 11.11)
  const attrs = (await raw(`select center_traits, units_per_hour, qty_ordered from orders where id = $1`, [newA]))[0] as any;
  assert.deepEqual(JSON.parse(attrs.center_traits), { die: { tool: "T-9" } });
  assert.equal(Number(attrs.units_per_hour), 777);
  assert.equal(Number(attrs.qty_ordered), 2000, "quantity stays");
  const mv = must(await api.getInquiry(copy.id)).movements.find((m) => m.kind === "route");
  assert.match(mv?.summary ?? "", /הועתקה מהקומבינציה/);
  assert.match(mv?.summary ?? "", new RegExp(`CUP-${tag}`), "a child with no matching role is named (it follows the parent)");

  // מקור רגיל: כל הניתוב — עד השטאנץ בקומבינציה, ומה שאחריו לכל החלקים
  const reg = await order(`REG-${tag}`, 3000);
  const { id: regWo } = must(await api.advanceOrder({ orderId: reg, qty: 3000, gross: 3000 }));
  must(await api.saveRoute({ woId: regWo, centers: ["print", "die", "glue"] }));
  must(await api.releaseWork([regWo]));
  const r1 = await order(`R1-${tag}`, 500);
  const r2 = await order(`R2-${tag}`, 500);
  const fromReg = must(await api.mergeOrders({ name: "מרגילה", sourceWoId: regWo, parts: [{ orderId: r1, qty: 500, ups: 1 }, { orderId: r2, qty: 500, ups: 1 }] }));
  const regSteps = await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [fromReg.id]);
  assert.deepEqual(regSteps.map((s: any) => s.center_id), ["print", "die"]);
  const regParts = await raw(`select after_route from wo_parts where parent_wo_id = $1`, [fromReg.id]);
  for (const part of regParts) assert.deepEqual(JSON.parse((part as any).after_route), ["glue", "ship"]);

  // מקור רגיל בלי שטאנץ: אין איפה להתפצל — נחסם, ושום דבר לא נמחק
  const flat = await order(`FLAT-${tag}`, 100);
  const { id: flatWo } = must(await api.advanceOrder({ orderId: flat, qty: 100, gross: 100 }));
  must(await api.saveRoute({ woId: flatWo, centers: ["print", "glue"] }));
  must(await api.releaseWork([flatWo]));
  const f1 = await order(`F1-${tag}`, 100);
  const f2 = await order(`F2-${tag}`, 100);
  must(await api.advanceOrder({ orderId: f1, qty: 100, gross: 100 }));
  fails(await api.mergeOrders({ name: "בלי שטאנץ", sourceWoId: flatWo, parts: [{ orderId: f1, qty: 100, ups: 1 }, { orderId: f2, qty: 100, ups: 1 }] }), /אין שטאנץ/);
  const kept = await raw(`select status from work_orders where order_id = $1`, [f1]);
  assert.deepEqual(kept.map((r: any) => r.status), ["draft"], "the failed merge rolled back");
});

test("open combo row: copy into an already-opened combination from a job, then it waits in release; released combo refuses", async () => {
  const uid = `ct-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל העתקה לאיחוד פתוח" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, qty: number) => {
    const jobNo = String(640000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const reg = await order(`SRC-${tag}`, 3000);
  const { id: regWo } = must(await api.advanceOrder({ orderId: reg, qty: 3000, gross: 3000 }));
  must(await api.saveRoute({ woId: regWo, centers: ["print", "die", "glue"] }));
  must(await api.releaseWork([regWo]));
  const a = await order(`A-${tag}`, 500);
  const b = await order(`B-${tag}`, 500);
  // נפתח בלי העתקה — במסך השחרור בלבד, בלי ניתוב. משם מעתיקים אליו
  const combo = must(await api.mergeOrders({ name: "פתוח", parts: [{ orderId: a, qty: 500, ups: 1 }, { orderId: b, qty: 500, ups: 1 }] }));
  const open = must(await api.listOpenOrders()).filter((row) => row.id === a || row.id === b);
  assert.equal(open.length, 0, "not on the open screen");
  must(await api.applySharedProcess({ woIds: [combo.id], mode: "job", sourceWoId: regWo } as never));
  const steps = await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [combo.id]);
  assert.deepEqual(steps.map((s: any) => s.center_id), ["print", "die"]);
  const parts = await raw(`select after_route from wo_parts where parent_wo_id = $1`, [combo.id]);
  for (const part of parts) assert.deepEqual(JSON.parse((part as any).after_route), ["glue", "ship"]);
  const head = (await raw(`select linked, status from work_orders where id = $1`, [combo.id]))[0] as any;
  const srcNo = ((await raw(`select wo_no from work_orders where id = $1`, [regWo]))[0] as any).wo_no;
  assert.equal(head.linked, srcNo, "linked to the source job");
  assert.equal(head.status, "draft");
  assert.ok(must(await api.listRelease()).some((row) => row.id === combo.id), "waits in release");
  assert.ok(must(await api.getInquiry(combo.id)).movements.some((m) => m.kind === "route" && /הועתקה מפקע/.test(m.summary)));
  // אחרי שחרור — לא מעתיקים לאיחוד
  must(await api.releaseWork([combo.id]));
  fails(await api.applySharedProcess({ woIds: [combo.id], mode: "job", sourceWoId: regWo } as never), /עדיין לא שוחררו/);
});

test("copy from a job, before typing: the closest first — same die (any spelling), same item, then the same customer — then the rest", async () => {
  const uid = `cs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל הצעות העתקה" }));
  // אותיות בלבד: מספר בתיאור הוא סיבה בפני עצמה (בדיקה נפרדת למטה)
  const tag = crypto.randomUUID().replace(/[^a-f]/g, "").slice(0, 6).toUpperCase();
  const dtag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, customer: string, dot = "") => {
    const jobNo = String(660000 + Math.floor(Math.random() * 99999));
    const id = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode, description: itemCode, qty: 100, gross: 100, dueDate: "2026-12-01" })).id;
    if (dot) await raw(`update orders set center_traits = $2 where id = $1`, [id, JSON.stringify({ die: { dot } })]);
    return { id, jobNo };
  };
  const released = async (o: { id: string }) => {
    const { id } = must(await api.advanceOrder({ orderId: o.id, qty: 100, gross: 100 }));
    must(await api.saveRoute({ woId: id, centers: ["print", "die"] }));
    must(await api.releaseWork([id]));
  };
  const cust = `לקוח-${tag}`;
  const a1 = await order(`BOX-${tag}`, cust, `Dot9${dtag}1`);
  const a2 = await order(`BOX-${tag}`, cust);
  const other = await order(`OTHER-${tag}`, cust, `DOT 9${dtag}1`);
  const far = await order(`FAR-${tag}`, `אחר-${tag}`);
  for (const o of [a1, a2, other, far]) await released(o);
  const top = (r: { hits: { jobNo: string; basis?: string }[] }, n: number) => new Set(r.hits.slice(0, n).map((h) => h.jobNo));
  // אותו מק״ט: שתי הפקעות הקודמות (לא השורה עצמה) למעלה, ואחריהן השאר
  const again = await order(`BOX-${tag}`, cust);
  const byItem = must(await api.suggestCopyJobs(again.id));
  assert.equal(byItem.by, "item");
  assert.deepEqual(top(byItem, 2), new Set([a1.jobNo, a2.jobNo]));
  assert.equal(byItem.hits[2]!.jobNo, other.jobNo, "then the same customer");
  assert.equal(byItem.hits[2]!.basis, "customer");
  assert.ok(byItem.hits.slice(3).every((h) => h.basis === "other"), "then the rest");
  assert.ok(!byItem.hits.some((h) => h.jobNo === again.jobNo), "not the row itself");
  // מק״ט חדש עם אותו מבלט (כתיב אחר): הפקעות עם המבלט קודם
  const sameDie = await order(`NEW-${tag}`, `חדש-${tag}`, `9${dtag}1`);
  const byDot = must(await api.suggestCopyJobs(sameDie.id));
  assert.equal(byDot.by, "dot");
  assert.deepEqual(top(byDot, 2), new Set([a1.jobNo, other.jobNo]));
  // אותו מבלט וגם אותו מק״ט: קודם אותו מק״ט, מהפקע האחרונה לישנה (משתמש, 15.10.2026: ההרצה האחרונה), ורק אחריו אותו מבלט (בעלים 2.11)
  const both = await order(`BOX-${tag}`, `חדש2-${tag}`, `DOT9${dtag}1`);
  const byBoth = must(await api.suggestCopyJobs(both.id));
  assert.deepEqual(byBoth.hits.slice(0, 2).map((h) => h.jobNo), [a1, a2].map((o) => o.jobNo).sort((x, y) => Number(y) - Number(x)), "same item first, newest first");
  assert.equal(byBoth.hits[2]!.jobNo, other.jobNo, "then the same die");
  assert.equal(byBoth.hits[2]!.basis, "dot");
  assert.ok(byBoth.hits.slice(0, 2).every((h) => h.basis === "item"));
  // אותו לקוח, תיאור אחר — מוצע, אחרי התאמות חזקות יותר; בלי שום קשר — ריק
  const sameCustomer = await order(`NEW2-${tag}`, cust);
  const byCustomer = must(await api.suggestCopyJobs(sameCustomer.id));
  assert.equal(byCustomer.by, "customer");
  assert.deepEqual(top(byCustomer, 3), new Set([a1.jobNo, a2.jobNo, other.jobNo]));
  assert.match(byCustomer.hits[0]!.why ?? "", /אותו לקוח/);
  // שום דבר משותף: רשימה ריקה; הקלדה עדיין מוצאת כל פקע
  const lonely = await order(`LONE-${tag}`, `בודד-${tag}`);
  assert.deepEqual(must(await api.suggestCopyJobs(lonely.id)), { by: "", label: "", hits: [] });
  assert.ok(must(await api.searchCopyJobs(`FAR-${tag}`)).some((h) => h.jobNo === far.jobNo));
});

test("copy from a job (owner 2.11, 193251: searched the item, got the same die first): what was asked for comes first — the same item in every spelling before the same die, typed or not", async () => {
  const uid = `ci-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל דירוג העתקה" }));
  const im = String(700000 + Math.floor(Math.random() * 99999));
  const dot = `Dot9${im}`;
  let seq = 660000 + Math.floor(Math.random() * 9999);
  const order = async (itemCode: string, description: string, traits = dot) => {
    const jobNo = String(++seq);
    const id = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח דירוג", itemCode, description, qty: 100, gross: 100, dueDate: "2026-12-01" })).id;
    await raw(`update orders set center_traits = $2 where id = $1`, [id, JSON.stringify({ die: { dot: traits } })]);
    return { id, jobNo };
  };
  const released = async (o: { id: string }) => {
    const { id } = must(await api.advanceOrder({ orderId: o.id, qty: 100, gross: 100 }));
    must(await api.saveRoute({ woId: id, centers: ["print", "die"] }));
    must(await api.releaseWork([id]));
  };
  // ישנות: אותו פריט, רק מספר ה־IM. חדשה יותר: פריט אחר עם אותו מבלט, והמספר שחיפשו מופיע אצלה בתיאור
  const sameOld = await order(`IM#${im}`, "תג");
  const sameSheet = await order(`IM#${im}C`, "גיליון");
  await released(sameOld);
  await released(sameSheet);
  const otherItem = await order(`IM#${Number(im) + 1}/524191`, `תג דומה · כמו ${im}`);
  await released(otherItem);
  const row = await order(`IM#${im}/524206`, "תג");

  const offered = must(await api.suggestCopyJobs(row.id));
  assert.equal(offered.by, "item");
  assert.deepEqual(offered.hits.slice(0, 2).map((h) => h.jobNo).sort(), [sameOld.jobNo, sameSheet.jobNo].sort(), "the same item first, though the other item is newer and has the same die");
  assert.equal(offered.hits[2]!.jobNo, otherItem.jobNo);
  assert.equal(offered.hits[2]!.basis, "dot");
  assert.ok(offered.label.indexOf("אותו מק״ט") < offered.label.indexOf("אותו מבלט"));

  const typed = must(await api.searchCopyJobs(im));
  assert.deepEqual(typed.slice(0, 2).map((h) => h.jobNo).sort(), [sameOld.jobNo, sameSheet.jobNo].sort(), "typing the number: that item first, and its sheet");
  assert.equal(typed.at(-1)!.jobNo, otherItem.jobNo, "the job that only mentions it in the text last, though it is the newest");
  assert.equal(must(await api.searchCopyJobs(sameSheet.jobNo))[0]!.jobNo, sameSheet.jobNo, "a job number finds that job first");
});

test("repeat by DOT: a new item code (BOX902) whose description names the DOT of an old job (item code DOT68997) is a repeat, and copy suggests that job", async () => {
  const uid = `rd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל חוזר לפי DOT" }));
  const n = String(Math.floor(Math.random() * 9000) + 1000);
  const order = async (itemCode: string, description: string, customer = "איש קשר") => {
    const jobNo = String(680000 + Math.floor(Math.random() * 99999));
    return { id: must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode, description, qty: 100, gross: 100, dueDate: "2026-12-01" })).id, jobNo };
  };
  // ישנה: המוצר נרשם עם המק״ט = ה־DOT
  const old = await order(`DOT6${n}7`, `קלפי משחק - Dot6${n}7`);
  const { id: oldWo } = must(await api.advanceOrder({ orderId: old.id, qty: 100, gross: 100 }));
  must(await api.saveRoute({ woId: oldWo, centers: ["print", "die"] }));
  must(await api.releaseWork([oldWo]));
  // חדשה: מק״ט חדש, ה־DOT רק בתיאור
  const fresh = await order(`BOX9${n}`, `קלפים למשחק - "Imagine" - Dot6${n}7`);
  const other = await order(`BOX8${n}`, "קופסה בלי DOT");
  const rows = must(await api.listOpenOrders());
  assert.equal(rows.find((r) => r.id === fresh.id)?.repeat, true, "repeat by the DOT in the description");
  assert.equal(rows.find((r) => r.id === other.id)?.repeat, false);
  const suggest = must(await api.suggestCopyJobs(fresh.id));
  assert.equal(suggest.by, "dot");
  assert.deepEqual(suggest.hits.filter((h) => h.basis !== "other").map((h) => h.jobNo), [old.jobNo], "the job with the DOT first, then the rest");
  assert.equal(suggest.hits[0]!.jobNo, old.jobNo);
  const repeats = must(await api.findRepeats(fresh.id));
  assert.deepEqual(repeats.map((h) => h.jobNo), [old.jobNo], "the repeat list too");
});

test("copy from a job with 2 per sheet: the new job's quantity is in sheets at once (19,800 → 9,900), gross keeps the waste ratio", async () => {
  const uid = `ps-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל יח׳ במבלט" }));
  const order = async (qty: number) => {
    const jobNo = String(690000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: "BOX-PS", description: "קופסה", qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const src = await order(1000);
  const { id: srcWo } = must(await api.advanceOrder({ orderId: src, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId: srcWo, centers: ["print", "die"] }));
  await raw(`update orders set per_sheet = 2 where id = $1`, [src]);
  must(await api.releaseWork([srcWo]));
  const fresh = await order(19800);
  const { id } = must(await api.advanceOrder({ orderId: fresh, qty: 19800, gross: 20800, sourceWoId: srcWo }));
  const row = must(await api.listRelease()).find((r) => r.id === id);
  assert.equal(row?.perSheet, 2);
  assert.equal(row?.qty, 9900, "sheets, not units");
  const [wo] = await raw<{ gross_qty: number; qty_in_sheets: boolean }>(`select gross_qty, qty_in_sheets from work_orders where id = $1`, [id]);
  assert.equal(Number(wo!.gross_qty), Math.round(9900 * (20800 / 19800)));
  assert.equal(wo!.qty_in_sheets, true);
  // נשמר שוב (חזרה לפתיחה ושוב "העבר לשחרור"): עדיין 9,900 ולא חצי מזה
  must(await api.advanceOrder({ orderId: fresh, qty: 19800, gross: 20800, sourceWoId: srcWo }));
  assert.equal(must(await api.listRelease()).find((r) => r.id === id)?.qty, 9900);
  // טיוטה שנפתחה לפני התיקון (כמות ביחידות): מסך השחרור מתקן אותה כשהוא נטען
  await raw(`update work_orders set qty = 19800, gross_qty = 20800, qty_in_sheets = false where id = $1`, [id]);
  assert.equal(must(await api.listRelease()).find((r) => r.id === id)?.qty, 9900, "an old draft is fixed on load");
});

test("245448-like: copy suggestions before typing — die DGLW6583 only in the description ('מבלט: DGLW6583') finds 243314 and 241810 first", async () => {
  const uid = `cd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל הצעה לפי מבלט" }));
  const order = async (itemCode: string, description: string, traits?: object) => {
    const jobNo = String(240000 + Math.floor(Math.random() * 99999));
    const id = must(await api.createOrder({ jobNo, orderNo: "UDO2601285", customer: "לקוח ט", itemCode, description, qty: 1000, gross: 1000, dueDate: "2026-12-01" })).id;
    if (traits) await raw(`update orders set center_traits = $2 where id = $1`, [id, JSON.stringify(traits)]);
    const { id: woId } = must(await api.advanceOrder({ orderId: id, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId, centers: ["print", "die", "glue"] }));
    must(await api.releaseWork([woId]));
    return { id, jobNo };
  };
  for (let i = 0; i < 4; i++) await order(`UNRELATED-${i}`, "משהו אחר");
  const s243314 = await order("PAC16002-D2C", "PAC STAGE, V1210\V1040\US10,WHITE", { die: { dot: "DGLW6583" } });
  const s241810 = await order("PAC16002-D2-OLD", "PAC STAGE, V1210\V1040\US10,WHITE - מבלט: DGLW6583");
  const jobNo = String(245448);
  const cur = must(await api.createOrder({ jobNo: `${jobNo}${Math.floor(Math.random() * 999)}`, orderNo: "UDO2602265", customer: "לקוח ט", itemCode: "PAC16002-D2", description: "PAC STAGE, V1210\V1040\US10,WHITE - מבלט: DGLW6583", qty: 1000, gross: 1000, dueDate: "2026-11-02" })).id;
  const r = must(await api.suggestCopyJobs(cur));
  // PAC16002-D2C הוא הגיליון של המק״ט עצמו: אותו מק״ט קודם, ואחריו המבלט (בעלים 2.11)
  assert.equal(r.by, "item");
  assert.deepEqual(r.hits.slice(0, 2).map((h) => h.jobNo), [s243314.jobNo, s241810.jobNo], "the two jobs first, without typing: the same item, then the die");
  assert.match(r.label, /אותו מק״ט · PAC16002-D2 \(1\) · אותו מבלט · DGLW6583 \(1\)/);
  assert.ok(r.hits.length > 2, "then the rest");
});

test("245448 as it is live: the description starts with 'מבלט:' and the die is at the end after a dash ('מבלט: PAC STAGE, V1210…,WHITE - DGLW6583') — the die is found, suggested first, and in the combination name", async () => {
  const { dieInText } = await import("@/lib/mes/rules/dies");
  const { combName } = await import("@/lib/mes/rules/comb-name");
  const live = "מבלט: PAC STAGE, V1210\V1040\US10,WHITE - DGLW6583";
  assert.equal(dieInText(live), "DGLW6583", "the code at the end, not V1210 in the middle");
  // מספרי מבלט: DGLW/DGLX/DGLZ, MY, DOT — בכל מקום; אחרי "מבלט"; מק״טים (V1210, US10, PAC16002) — לא
  for (const [text, die] of [
    ["PAC STAGE - DGLW6583", "DGLW6583"],
    ["GENERIC PACK DGLX1234 WHITE", "DGLX1234"],
    ["מגש dglz9876", "DGLZ9876"],
    ["תחתיות לפרנה - MY171593", "MY171593"],
    ["DOT159039", "159039"],
    ["NIKE RIDER US Dot 164433", "164433"],
    ["מבלט: 161567", "161567"],
    ["מבלט DGLW6583", "DGLW6583"],
    ["GENERIC PACK,V1210\V1040\USP104\US10", ""],
    ["PAC16002-D2 - V1210", ""],
  ] as const) assert.equal(dieInText(text), die, text);
  assert.equal(dieInText("מבלט: DGLW6583"), "DGLW6583");
  const dates = ["2026-11-02", "2027-01-02", "2027-04-02", "2027-06-02", "2027-09-02"];
  assert.equal(combName(dates.map((d) => ({ itemCode: "PAC16002-D2", description: live, dueDate: d })), "COMB/0011"), "COMB/0011 · DGLW6583 · 5 תאריכים");

  const uid = `cl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מבלט בסוף" }));
  const order = async (itemCode: string, description: string, traits?: object) => {
    const jobNo = String(240000 + Math.floor(Math.random() * 99999));
    const id = must(await api.createOrder({ jobNo, orderNo: "UDO2601285", customer: "לקוח ט", itemCode, description, qty: 1000, gross: 1000, dueDate: "2026-12-01" })).id;
    if (traits) await raw(`update orders set center_traits = $2 where id = $1`, [id, JSON.stringify(traits)]);
    const { id: woId } = must(await api.advanceOrder({ orderId: id, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId, centers: ["print", "die", "glue"] }));
    must(await api.releaseWork([woId]));
    return { id, jobNo };
  };
  for (let i = 0; i < 3; i++) await order(`UNRELATED-${i}`, "משהו אחר");
  const s243314 = await order("PAC16002-D2C", "PAC STAGE, V1210\V1040\US10,WHITE", { die: { dot: "DGLW6583" } });
  const s180924 = await order("PAC16002-D2-180924C", live);
  const cur = must(await api.createOrder({ jobNo: `245448${Math.floor(Math.random() * 999)}`, orderNo: "UDO2602265", customer: "לקוח ט", itemCode: "PAC16002-D2", description: live, qty: 1000, gross: 1000, dueDate: "2026-11-02" })).id;
  const r = must(await api.suggestCopyJobs(cur));
  // PAC16002-D2C הוא הגיליון של המק״ט עצמו: אותו מק״ט קודם, ואחריו המבלט
  assert.equal(r.by, "item");
  assert.deepEqual(r.hits.slice(0, 2).map((h) => h.jobNo), [s243314.jobNo, s180924.jobNo], "the same item, then the die's jobs");
  assert.match(r.label, /אותו מבלט · DGLW6583/);
});

test("9 rows merged and copied from a combination (5335 live: 'לא הצלחתי להשלים את הפעולה'): the merged number keeps whole job numbers ('…+N'), and when an earlier merge of the same rows (cancelled, kept in history) holds it, a free number with '-2' is taken instead of failing", async () => {
  const { mergedNoBase } = await import("@/lib/mes/api/numbering");
  const uid = `m9-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל תשעה חלקים" }));
  let n = 245439 + Math.floor(Math.random() * 300) * 20;
  const order = async (itemCode: string, qty: number) => {
    const jobNo = String(n++);
    return { id: must(await api.createOrder({ jobNo, orderNo: "5335", customer: "לקוח ב", itemCode, description: `Dot159039 - ${itemCode}`, qty, gross: qty, dueDate: "2026-11-02" })).id, jobNo };
  };
  const s1 = await order("21500166C", 8000);
  const s2 = await order("21500183C", 8000);
  const src = must(await api.mergeOrders({ name: "", parts: [{ orderId: s1.id, qty: 8000, ups: 3 }, { orderId: s2.id, qty: 8000, ups: 3 }] }));
  must(await api.saveRoute({ woId: src.id, centers: ["paper", "prepress", "print", "foil", "lam", "uv", "die", "glue", "ship"] }));
  must(await api.releaseWork([src.id]));
  const rows = [];
  for (const [item, qty] of [["21500119", 4000], ["21500191", 8000], ["21500191CA", 2000], ["21500185", 8000], ["21500185CA", 2000], ["21500183", 8000], ["21500179", 4000], ["21500179CA", 2000], ["21500177CA", 2000]] as const) rows.push(await order(item, qty));
  const base = mergedNoBase(rows.map((r) => r.jobNo));
  assert.ok(base.length <= 34 && /^(\d{6}\+)+\d{6}…\+\d$/.test(base), base);
  // איחוד קודם של אותן שורות שבוטל — המספר שמור בהיסטוריה
  const anyOrder = rows[0]!.id;
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by) select $1, plant_id, $2, id, 1, 1, 'רגיל', '', 'cancelled', $3 from orders where id = $4`, [crypto.randomUUID(), base, uid, anyOrder]);
  const res = must(await api.mergeOrders({ name: "", twoSided: false, sideA: { woId: src.id, quoteId: "" }, sideB: { woId: "", quoteId: "" }, parts: rows.map((r, i) => ({ orderId: r.id, qty: [4000, 8000, 2000, 8000, 2000, 8000, 4000, 2000, 2000][i]!, ups: 1 })) }));
  assert.equal(res.woNo, `${base}-2`);
  assert.equal(res.members.length, 9);
  assert.ok(res.copied.length, "copied from the combination");
});

test("245454-like: copy suggestions find job 242599 first — the number 861498 in the description ('דגניה 861498') appears in its description ('דגניה 8614981'), same customer; the reason is shown", async () => {
  const uid = `dg-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל דגניה" }));
  const customer = "לקוח לה הצפון בע\"מ";
  const make = async (itemCode: string, description: string, who = customer) => {
    const jobNo = String(242000 + Math.floor(Math.random() * 99999));
    return { id: must(await api.createOrder({ jobNo, orderNo: "13/019203", customer: who, itemCode, description, qty: 1000, gross: 1000, dueDate: "2026-11-10" })).id, jobNo };
  };
  const release = async (o: { id: string }) => {
    const { id } = must(await api.advanceOrder({ orderId: o.id, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId: id, centers: ["print", "die"] }));
    must(await api.releaseWork([id]));
  };
  const old = await make("8Z03011002", "דגניה 8614981 8Z03011002 · 8614981");
  const sameCustomerOther = await make("8Z09999999", "מדבקה אחרת");
  const stranger = await make("ZZ1", "אחר", "לקוח אחר");
  for (const o of [old, sameCustomerOther, stranger]) await release(o);
  const fresh = await make("8Z01937001", "דגניה 861498");
  const s = must(await api.suggestCopyJobs(fresh.id));
  assert.equal(s.hits[0]!.jobNo, old.jobNo, JSON.stringify(s.hits.map((h) => [h.jobNo, h.basis, h.why])));
  assert.equal(s.hits[0]!.basis, "text");
  assert.match(s.hits[0]!.why ?? "", /861498 מהתיאור/);
  assert.match(s.hits[0]!.why ?? "", /אותו לקוח/);
  assert.equal(s.hits[1]!.jobNo, sameCustomerOther.jobNo, "then the same customer");
  assert.match(s.label, /מספר \/ קוד מהתיאור \(1\)/);
});

test("child matching by role: words that set the source's children apart (מכסה / תחתית, a name in the details) find the new child of the same role — not the item code, not the place; one source child, or no telling word — as written", async () => {
  const { matchChildren } = await import("@/lib/mes/rules/child-match");
  const src = [
    { id: "lid", itemCode: "A1", description: "מארז שוקולד - מכסה", details: "" },
    { id: "base", itemCode: "A2", description: "מארז שוקולד - תחתית", details: "" },
    { id: "tray", itemCode: "A3", description: "מארז שוקולד - במה עליונה", details: "" },
  ];
  const to = [
    { id: "n1", itemCode: "B9", description: "מארז פרלינים תחתית", details: "" },
    { id: "n2", itemCode: "B8", description: "מארז פרלינים - במה עליונה", details: "" },
    { id: "n3", itemCode: "B7", description: "מארז פרלינים מכסה", details: "" },
    { id: "n4", itemCode: "B6", description: "מארז פרלינים", details: "" },
  ];
  const m = matchChildren(src, to);
  assert.deepEqual([m.get("n1"), m.get("n2"), m.get("n3"), m.get("n4")], ["base", "tray", "lid", null]);
  // תיאור זהה — השם בפרטים מבדיל
  const byDetails = matchChildren(
    [{ id: "in", itemCode: "X", description: "חוצץ קופ", details: "פנימי" }, { id: "out", itemCode: "Y", description: "חוצץ קופ", details: "חיצוני" }],
    [{ id: "t1", itemCode: "Z", description: "חוצץ קופ", details: "חיצוני" }, { id: "t2", itemCode: "W", description: "חוצץ קופ", details: "פנימי" }],
  );
  assert.deepEqual([byDetails.get("t1"), byDetails.get("t2")], ["out", "in"]);
  // בן אחד במקור — לכולם
  assert.deepEqual([...matchChildren([src[0]!], to).values()], ["lid", "lid", "lid", "lid"]);
});

test("new-system copy into a combination: the parent gets its sheet attributes; children differ — each new child from the source child of the same role (base ← base); children all the same — every new child gets theirs", async () => {
  const uid = `cs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל העתקה לפי תפקיד" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, description: string, qty: number) => {
    const jobNo = String(630000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח ב", itemCode, description, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const traitsOf = async (id: string) => JSON.parse(((await raw(`select center_traits from orders where id = $1`, [id]))[0] as any).center_traits || "{}");
  // מקור: מכסה (הבן הראשון — עליו גם האב) ותחתית, הדבקה שונה לכל אחד
  const lid = await order(`L-${tag}`, "מארז שוקולד - מכסה", 4000);
  const base = await order(`B-${tag}`, "מארז שוקולד - תחתית", 4000);
  const src = must(await api.mergeOrders({ name: "", parts: [{ orderId: lid, qty: 4000, ups: 2 }, { orderId: base, qty: 4000, ups: 2 }] }));
  must(await api.saveRoute({ woId: src.id, centers: ["paper", "print", "die", "glue", "pack"] }));
  must(await api.releaseWork([src.id]));
  const sheet = { paper: { type: "בילרוד", weight: "290" }, die: { dot: "159039" } };
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ ...sheet, glue: { type: "ישרה" } }), lid]);
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ glue: { type: "4 פינות" } }), base]);
  // חדשה: התחתית ראשונה, מק״טים אחרים
  const nBase = await order(`NB-${tag}`, "מארז פרלינים תחתית", 8000);
  const nLid = await order(`NL-${tag}`, "מארז פרלינים מכסה", 4000);
  must(await api.mergeOrders({ name: "", sourceWoId: src.id, parts: [{ orderId: nBase, qty: 8000, ups: 2 }, { orderId: nLid, qty: 4000, ups: 2 }] }));
  const b = await traitsOf(nBase);
  assert.deepEqual([b.paper, b.die], [sheet.paper, sheet.die], "the parent (on the first child's order): the sheet attributes");
  assert.deepEqual(b.glue, { type: "4 פינות" }, "the base gets the base's gluing — not the parent's, not by place");
  assert.deepEqual((await traitsOf(nLid)).glue, { type: "ישרה" }, "the lid gets the lid's");

  // מקור עם בנים זהים — כל בן חדש מקבל את שלהם
  const s1 = await order(`S1-${tag}`, "חוצץ", 1000);
  const s2 = await order(`S2-${tag}`, "חוצץ גדול", 1000);
  const same = must(await api.mergeOrders({ name: "", parts: [{ orderId: s1, qty: 1000, ups: 1 }, { orderId: s2, qty: 1000, ups: 1 }] }));
  must(await api.saveRoute({ woId: same.id, centers: ["print", "die", "pack"] }));
  must(await api.releaseWork([same.id]));
  for (const id of [s1, s2]) await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ pack: { carton: "K-12" } }), id]);
  const t1 = await order(`T1-${tag}`, "משהו אחר לגמרי", 1000);
  const t2 = await order(`T2-${tag}`, "ועוד אחד", 1000);
  must(await api.mergeOrders({ name: "", sourceWoId: same.id, parts: [{ orderId: t1, qty: 1000, ups: 1 }, { orderId: t2, qty: 1000, ups: 1 }] }));
  assert.deepEqual([(await traitsOf(t1)).pack, (await traitsOf(t2)).pack], [{ carton: "K-12" }, { carton: "K-12" }]);
});

test("copy from a combination with no children left (COMB/0095 → COMB/0104, 16.12.2026: 'לא הצלחתי להשלים את הפעולה'): the new combination opens, the whole route and all attributes go to the parent, the children follow it", async () => {
  const { matchChildren } = await import("@/lib/mes/rules/child-match");
  assert.deepEqual([...matchChildren([], [{ id: "n1", itemCode: "A", description: "מכסה", details: "" }]).values()], [null], "no source child: no match, no crash");
  const uid = `ce-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל קומבינציה ריקה" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, description: string, qty: number) => {
    const jobNo = String(640000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח ב", itemCode, description, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const a = await order(`EA-${tag}`, "מארז - מכסה", 2500);
  const b = await order(`EB-${tag}`, "מארז - תחתית", 2500);
  const src = must(await api.mergeOrders({ name: "", parts: [{ orderId: a, qty: 2500, ups: 1 }, { orderId: b, qty: 2500, ups: 1 }] }));
  must(await api.saveRoute({ woId: src.id, centers: ["paper", "print", "die", "glue", "pack"] }));
  must(await api.releaseWork([src.id]));
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ paper: { type: "בריסטול" }, glue: { type: "ישרה" } }), a]);
  // הבנים הוצאו מהקומבינציה במקור — נשאר רק האב
  await raw(`delete from wo_parts where parent_wo_id = $1`, [src.id]);
  const n1 = await order(`N1-${tag}`, "52411", 2500);
  const n2 = await order(`N2-${tag}`, "53669", 2500);
  const opened = must(await api.mergeOrders({ name: "", sourceWoId: src.id, parts: [{ orderId: n1, qty: 2500, ups: 1 }, { orderId: n2, qty: 2500, ups: 1 }] }));
  const traits = JSON.parse(((await raw(`select o.center_traits from work_orders w join orders o on o.id = w.order_id where w.id = $1`, [opened.id]))[0] as any).center_traits || "{}");
  assert.deepEqual([traits.paper, traits.glue], [{ type: "בריסטול" }, { type: "ישרה" }], "the parent gets all the source's attributes");
  const after = (await raw(`select after_route from wo_parts where parent_wo_id = $1`, [opened.id])) as { after_route: string }[];
  assert.equal(after.length, 2);
  for (const p of after) assert.deepEqual(JSON.parse(p.after_route), ["glue", "pack"], "each child goes on after the die like the parent");
});

test("old-system copy into a combination (243606 / 185857C → COMB/0012): everything goes to the parent — the whole route and all attributes; the children get no copies of their own and follow the parent (shown at their stations from the parent)", async () => {
  const uid = `cl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל העתקה מהישנה" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, qty: number) => {
    const jobNo = String(640000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח ב", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const srcA = await order(`21500166C-${tag}`, 4000);
  const srcB = await order(`21500119-${tag}`, 4000);
  const src = must(await api.mergeOrders({ name: "", parts: [{ orderId: srcA, qty: 4000, ups: 2 }, { orderId: srcB, qty: 4000, ups: 2 }] }));
  must(await api.saveRoute({ woId: src.id, centers: ["paper", "print", "die", "glue", "pack"] }));
  must(await api.releaseWork([src.id]));
  await raw(`update work_orders set legacy_no = '185857C' where id = $1`, [src.id]);
  const all = { paper: { type: "בילרוד", weight: "290", size: "72/102" }, die: { dot: "159039", knife: "923/612" }, glue: { type: "ישרה", GL_FOL: "כן" } };
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify(all), srcA]);
  // בבן E של הישנה — לא משנה (אין מאפיינים נפרדים): לא אמור לעבור
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ glue: { type: "לא אמור לעבור" } }), srcB]);
  const n1 = await order(`21500191-${tag}`, 8000);
  const n2 = await order(`21500185-${tag}`, 4000);
  const copy = must(await api.mergeOrders({ name: "", sourceWoId: src.id, parts: [{ orderId: n1, qty: 8000, ups: 2 }, { orderId: n2, qty: 4000, ups: 2 }] }));
  const traitsOf = async (id: string) => JSON.parse(((await raw(`select center_traits from orders where id = $1`, [id]))[0] as any).center_traits || "{}");
  assert.deepEqual(await traitsOf(n1), all, "the parent: all attributes of the C job");
  assert.deepEqual(await traitsOf(n2), {}, "the child: no copy of its own");
  const tail = (await raw(`select after_route from wo_parts where parent_wo_id = $1`, [copy.id])).map((p: any) => p.after_route);
  assert.ok(tail.every((a: string) => a === tail[0]), "the children's route after the die is the parent's");
  const mv = must(await api.getInquiry(copy.id)).movements.find((m) => m.kind === "route");
  assert.match(mv?.summary ?? "", /מהמערכת הישנה/);
  // הבן הולך אחרי האב: בהוראות ובמסך התחנה רואים את ההדבקה של האב
  const childWo = ((await raw(`select child_wo_id from wo_parts where parent_wo_id = $1 and order_id = $2`, [copy.id, n2]))[0] as any).child_wo_id;
  const { loadTraits } = await import("@/lib/mes/traits-api");
  const view = must(await (loadTraits as unknown as (id: string) => Promise<R<{ values: Record<string, Record<string, string>> }>>)(childWo));
  assert.equal(view.values.glue?.type, "ישרה", "the child's instructions show the parent's gluing");
  assert.equal(must(await api.getWo(childWo)).centerTraits.glue?.type, "ישרה", "and the station screen");
});

test("an unclear child is asked about: the questions list it with the source's children; the choice made on screen decides (base ← the source base), and 'follows the parent' leaves it without its own", async () => {
  const uid = `cq-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל שאלת בנים" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, description: string) => {
    const jobNo = String(650000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח ב", itemCode, description, qty: 1000, gross: 1000, dueDate: "2026-12-01" })).id;
  };
  const traitsOf = async (id: string) => JSON.parse(((await raw(`select center_traits from orders where id = $1`, [id]))[0] as any).center_traits || "{}");
  const lid = await order(`L-${tag}`, "מארז - מכסה");
  const base = await order(`B-${tag}`, "מארז - תחתית");
  const src = must(await api.mergeOrders({ name: "", parts: [{ orderId: lid, qty: 1000, ups: 1 }, { orderId: base, qty: 1000, ups: 1 }] }));
  must(await api.saveRoute({ woId: src.id, centers: ["print", "die", "glue"] }));
  must(await api.releaseWork([src.id]));
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ glue: { type: "ישרה" } }), lid]);
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ glue: { type: "4 פינות" } }), base]);
  const n1 = await order(`N1-${tag}`, "מארז חדש - מכסה");
  const n2 = await order(`N2-${tag}`, "חלק שני"); // לא ברור
  const n3 = await order(`N3-${tag}`, "חלק שלישי"); // לא ברור — יישאר אחרי האב
  const q = must(await api.comboCopyQuestions({ sourceWoId: src.id, parentId: "", orderIds: [n1, n2, n3] }));
  assert.deepEqual(q.unclear.map((u) => u.orderId).sort(), [n2, n3].sort());
  assert.equal(q.sources.length, 2);
  const baseKid = ((await raw(`select id from wo_parts where parent_wo_id = $1 and order_id = $2`, [src.id, base]))[0] as any).id;
  must(await api.mergeOrders({ name: "", sourceWoId: src.id, childChoice: { [n2]: baseKid, [n3]: "" }, parts: [n1, n2, n3].map((orderId) => ({ orderId, qty: 1000, ups: 1 })) }));
  assert.deepEqual((await traitsOf(n2)).glue, { type: "4 פינות" }, "the choice decides");
  assert.deepEqual((await traitsOf(n1)).glue, { type: "ישרה" }, "the lid was recognised by itself");
  assert.equal((await traitsOf(n3)).glue, undefined, "follows the parent — nothing of its own");
  // מקור מהישנה — אין מה לשאול
  await raw(`update work_orders set legacy_no = '185857C' where id = $1`, [src.id]);
  assert.deepEqual(must(await api.comboCopyQuestions({ sourceWoId: src.id, parentId: "", orderIds: [n2] })).unclear, []);
});

test("new two-sided combination copied from a source: two-sided source — side B from its side B; one-sided job — everything to side A and side B too; a regular two-sided job from a one-sided job — side B gets it all", async () => {
  const uid = `c2-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל דו צדדי מהמקור" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string) => {
    const jobNo = String(660000 + Math.floor(Math.random() * 99999));
    return { id: must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode, description: itemCode, qty: 1000, gross: 1000, dueDate: "2026-12-01" })).id, jobNo };
  };
  const traitsOf = async (id: string) => JSON.parse(((await raw(`select center_traits from orders where id = $1`, [id]))[0] as any).center_traits || "{}");
  const sideOf = async (parentId: string) => (await raw(`select s.id, s.order_id from work_orders s join work_orders p on s.wo_no = p.wo_no || 'D' where p.id = $1`, [parentId]))[0] as any;
  // מקור חד צדדי: פקע רגילה עם מאפיינים
  const one = await order(`ONE-${tag}`);
  const { id: oneWo } = must(await api.advanceOrder({ orderId: one.id, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId: oneWo, centers: ["print", "mount", "die", "glue"] }));
  must(await api.releaseWork([oneWo]));
  const oneTraits = { paper: { type: "בילרוד" }, print: { front: "4 צבעים" } };
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify(oneTraits), one.id]);
  // קומבינציה דו צדדית חדשה ממנה — הכל גם לצד ב׳
  const a = await order(`A-${tag}`);
  const b = await order(`B-${tag}`);
  const combo = must(await api.mergeOrders({ name: "", twoSided: true, sideA: { woId: oneWo, quoteId: "" }, parts: [a, b].map((r) => ({ orderId: r.id, qty: 1000, ups: 1 })) }));
  const comboSide = await sideOf(combo.id);
  assert.ok(comboSide, "side B opened");
  assert.deepEqual(await traitsOf(comboSide.order_id), oneTraits, "one-sided source: side B gets everything too");
  // מקור דו צדדי: הקומבינציה הזו, עם הדפסת גב משלה בצד ב׳
  must(await api.releaseWork([combo.id]));
  await raw(`update work_orders set status = 'released' where id = $1`, [comboSide.id]);
  const backTraits = { paper: { type: "בילרוד" }, print: { back: "שחור" } };
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify(backTraits), comboSide.order_id]);
  const c = await order(`C-${tag}`);
  const d = await order(`D-${tag}`);
  const copy = must(await api.mergeOrders({ name: "", twoSided: true, sideA: { woId: combo.id, quoteId: "" }, parts: [c, d].map((r) => ({ orderId: r.id, qty: 1000, ups: 1 })) }));
  const copySide = await sideOf(copy.id);
  assert.deepEqual(await traitsOf(copySide.order_id), backTraits, "two-sided source: side B from its side B");
  // פקע רגילה דו צדדית ממקור חד צדדי — צד ב׳ מקבל הכל
  const reg = await order(`REG-${tag}`);
  const { id: regWo } = must(await api.advanceOrder({ orderId: reg.id, qty: 1000, gross: 1000, jobType: "דו צדדי", sourceWoId: oneWo }));
  assert.deepEqual(await traitsOf((await sideOf(regWo)).order_id), oneTraits);
});

test("release screen 'תהליך זהה' from a job into a combination (bug 10): same rules as copying on the open screen — old-system source: route up to the die on the combination, the rest goes on with every child, all attributes to the parent", async () => {
  const uid = `cr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל תהליך זהה לקומבינציה" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, qty: number) => {
    const jobNo = String(650000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח ב", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const srcA = await order(`21500166C-${tag}`, 4000);
  const srcB = await order(`21500119-${tag}`, 4000);
  const src = must(await api.mergeOrders({ name: "", parts: [{ orderId: srcA, qty: 4000, ups: 2 }, { orderId: srcB, qty: 4000, ups: 2 }] }));
  must(await api.saveRoute({ woId: src.id, centers: ["paper", "print", "die", "glue", "pack"] }));
  must(await api.releaseWork([src.id]));
  await raw(`update work_orders set legacy_no = '185857C' where id = $1`, [src.id]);
  const all = { paper: { type: "בילרוד", weight: "290" }, glue: { type: "ישרה" } };
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify(all), srcA]);
  // הקומבינציה נפתחה בלי העתקה, והתהליך ניתן במסך השחרור
  const n1 = await order(`21500191-${tag}`, 8000);
  const n2 = await order(`21500185-${tag}`, 4000);
  const combo = must(await api.mergeOrders({ name: "", parts: [{ orderId: n1, qty: 8000, ups: 2 }, { orderId: n2, qty: 4000, ups: 2 }] }));
  must(await api.applySharedProcess({ woIds: [combo.id], mode: "job", sourceWoId: src.id } as never));
  const head = (await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [combo.id])).map((r: any) => r.center_id);
  assert.ok(head.includes("die") && !head.includes("glue"), `the combination's route ends at the die, got ${head.join(",")}`);
  const tails = (await raw(`select after_route from wo_parts where parent_wo_id = $1`, [combo.id])).map((p: any) => String(p.after_route));
  assert.ok(tails.length === 2 && tails.every((a) => a.includes("glue")), `every child goes on to gluing, got ${JSON.stringify(tails)}`);
  const traitsOf = async (id: string) => JSON.parse(((await raw(`select center_traits from orders where id = $1`, [id]))[0] as any).center_traits || "{}");
  assert.deepEqual(await traitsOf(n1), all, "the parent: all attributes");
  assert.deepEqual(await traitsOf(n2), {}, "the child: no copy of its own");
  const linked = ((await raw(`select linked from work_orders where id = $1`, [combo.id]))[0] as any).linked;
  assert.ok(String(linked).length > 0, "the combination remembers where it was copied from");
});

test("copy suggestion (user, 15.10 — YO-PM-02191-00): the last run of the item comes first even when it ran inside a combination — the old system's sheet 'YO-PM-02191-00C', or a combination with the item as a (second) part; an old job alone with the item comes after", async () => {
  const uid = `cs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מירה" }));
  const customer = 'לקוח לג בע"מ';
  const base = 200000 + Math.floor(Math.random() * 50000);
  const order = async (n: number, itemCode: string, description: string) =>
    must(await api.createOrder({ jobNo: String(base + n), orderNo: `26-6${n}`, customer, itemCode, description, qty: 5000, gross: 5000, dueDate: "2026-12-01" })).id;
  const released = async (id: string) => {
    const { id: woId } = must(await api.advanceOrder({ orderId: id, qty: 5000, gross: 5000 }));
    must(await api.saveRoute({ woId, centers: ["print", "die", "glue"] }));
    must(await api.releaseWork([woId]));
    return woId;
  };
  // ישנה: פקע לבד עם המק״ט (מזמן)
  await released(await order(100, "YO-PM-02191-00", "YO: Product box Set for Universal 2.0 - Mira - 2 tests - Dot160286"));
  // אחר כך: גיליון מהישנה של אותו מק״ט ("…C"), התיאור והמבלט של החלק האחר
  const sheet = await released(await order(3416, "YO-PM-02191-00C", "YO: Product box Set for Universal 3. - Mira - 3 tests - Dot159684"));
  const cur = await order(5499, "YO-PM-02191-00", "YO: Product box Set for Universal 2.0 - Mira - 2 tests - Dot160286");
  let r = must(await api.suggestCopyJobs(cur));
  assert.equal(r.hits[0]!.woId, sheet, `the old system's sheet of the item (last run) first — got ${r.hits.map((h) => h.jobNo).join(", ")}`);
  assert.match(r.hits[0]!.why ?? "", /אותו מק״ט/);

  // חדשה: קומבינציה שהמק״ט הוא החלק השני בה — והיא האחרונה
  const p1 = await order(4000, "YO-PM-02179-00", "MM: Sponge for 50 vials");
  const p2 = await order(4001, "YO-PM-02191-00", "YO: Product box Set for Universal 2.0 - Mira - 2 tests - Dot160286");
  const combo = must(await api.mergeOrders({ name: "מירה", parts: [{ orderId: p1, qty: 5000, ups: 2 }, { orderId: p2, qty: 5000, ups: 1 }] }));
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die", "glue"] }));
  must(await api.releaseWork([combo.id]));
  r = must(await api.suggestCopyJobs(cur));
  assert.equal(r.hits[0]!.woId, combo.id, `the combination with the item as a part (last run) first — got ${r.hits.map((h) => h.jobNo).join(", ")}`);
  assert.ok(r.hits[0]!.partItems?.includes("YO-PM-02191-00"));
  assert.equal(r.hits[1]!.woId, sheet, "then the earlier sheet");
});

test("job card relations (user, 15.10 — 245499+245500-2 copied from 243416): the source is 'copied from', not the parent; its children are not 'siblings'; its movements are not in this job's movements; the new combination's own parts are its children", async () => {
  const uid = `jc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל שרשרת" }));
  const base = 300000 + Math.floor(Math.random() * 50000);
  const order = async (n: number, itemCode: string) =>
    must(await api.createOrder({ jobNo: String(base + n), orderNo: `PO-${n}`, customer: "לקוח", itemCode, description: `${itemCode} תיאור`, qty: 1000, gross: 1000, dueDate: "2026-12-01" })).id;
  // מקור: קומבינציה ישנה (ככה 243416), שוחררה
  const s1 = await order(1, "MIRA-3T");
  const s2 = await order(2, "MIRA-2T");
  const src = must(await api.mergeOrders({ name: "מקור", parts: [{ orderId: s1, qty: 1000, ups: 2 }, { orderId: s2, qty: 1000, ups: 2 }] }));
  must(await api.saveRoute({ woId: src.id, centers: ["print", "die", "glue"] }));
  must(await api.releaseWork([src.id]));
  const srcNo = ((await raw(`select wo_no from work_orders where id = $1`, [src.id]))[0] as any).wo_no as string;
  // חדשה: קומבינציה של שתי שורות, הועתקה מהמקור
  const n1 = await order(10, "MIRA-2T");
  const n2 = await order(11, "MIRA-2T");
  const copy = must(await api.mergeOrders({ name: "חדשה", sourceWoId: src.id, parts: [{ orderId: n1, qty: 1000, ups: 2 }, { orderId: n2, qty: 1000, ups: 2 }] }));
  const card = must(await api.getJobCard(copy.id));
  assert.equal(card.parent, null, "the copy source is not the parent");
  assert.equal(card.copiedFrom?.woNo, srcNo);
  assert.deepEqual(card.siblings, [], "the source's parts are not siblings");
  assert.deepEqual(card.children.map((c) => c.woNo).sort(), [String(base + 10), String(base + 11)], "its own parts");
  // המק״ט של כל חלק (18.10: "בשאילתא לא מוצגים המק״טים של הבנים")
  assert.deepEqual(card.children.map((c) => c.itemCode), ["MIRA-2T", "MIRA-2T"]);
  assert.equal(card.copiedFrom?.itemCode, "MIRA-3T", "the source shows its item code too");
  assert.ok(!card.movements.some((m) => m.fromParent), "no movements of the source job");
  // בן של הקומבינציה החדשה: האב הוא הקומבינציה, האחים — החלק השני בה
  const kid = card.children[0]!;
  const kidCard = must(await api.getJobCard(kid.id));
  assert.equal(kidCard.parent?.id, copy.id);
  assert.deepEqual(kidCard.siblings.map((c) => c.woNo), card.children.filter((c) => c.id !== kid.id).map((c) => c.woNo));
  assert.equal(kidCard.copiedFrom, null);
});

test("traits for children with their own route (owner 11.11: \"להוסיף מאפיינים לבנים - אם נבחר עבורם תהליך מיוחד\"): the combination lists them with their stations, and each child's instructions are saved for that child", async () => {
  const uid = `kt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מאפייני בנים" }));
  const order = async (itemCode: string, qty: number) => {
    const jobNo = String(630000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const a = await order("SLEEVE-WIN", 1000);
  const b = await order("DRAWER", 1000);
  const merged = must(await api.mergeOrders({ name: "שרוול ומגירה", parts: [{ orderId: a, qty: 1000, ups: 1 }, { orderId: b, qty: 1000, ups: 1 }] }));
  const parts = must(await api.getWo(merged.id)).parts;
  const pa = parts.find((p) => p.itemCode === "SLEEVE-WIN")!;
  // השרוול: תהליך משלו (חלונות, הדבקה). המגירה: התהליך המשותף
  must(await api.saveRoute({ woId: merged.id, centers: ["print", "die", "glue", "ship"], parts: [{ id: pa.id, after: ["windows", "glue"] }] }));
  const { loadTraits, saveTraits } = await import("@/lib/mes/traits-api");
  type Kid = { woId: string; woNo: string; route: string[] };
  const view = must(await (loadTraits as unknown as (id: string) => Promise<R<{ kids: Kid[] }>>)(merged.id));
  assert.equal(view.kids.length, 1, "only the child with its own route");
  assert.deepEqual(view.kids[0]!.route, ["windows", "glue"]);
  const kidId = view.kids[0]!.woId;
  const kid = must(await (loadTraits as unknown as (id: string) => Promise<R<{ steps: { centerId: string }[]; values: Record<string, Record<string, string>> }>>)(kidId));
  assert.deepEqual(kid.steps.map((st) => st.centerId), ["windows", "glue", "ship"], "the child, still waiting for the split, opens with its own stations");
  must(await (saveTraits as unknown as (d: unknown) => Promise<R<unknown>>)({ woId: kidId, centerId: "glue", values: { note: "הדבקה עם חלון" } }));
  const after = must(await (loadTraits as unknown as (id: string) => Promise<R<{ values: Record<string, Record<string, string>> }>>)(kidId));
  assert.equal(after.values.glue?.note, "הדבקה עם חלון");
  const own = (await raw(`select o.center_traits from work_orders w join orders o on o.id = w.order_id where w.id = $1`, [kidId]))[0] as { center_traits: string };
  assert.match(own.center_traits, /הדבקה עם חלון/, "saved on the child's own order");
});

test("copy from a combination into a regular job (QA F1): the part that is the job's item gives its spec, attributes and places, and the route goes on after the die with that part's stations; no such part → refused, never part 1", async () => {
  const uid = `cf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל קומבינציה לפקע רגילה" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, qty: number) => {
    const jobNo = String(660000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const itemY = `SLEEVE-${tag}`;
  const itemX = `TRAY-${tag}`;
  // מקור: קומבינציה Y (חלק 1) + X (חלק 2). ל-X ניתוב משלו אחרי השטאנץ: הדבקה ואריזה; Y — הכללי (משלוח בלבד)
  const srcY = await order(itemY, 1000);
  const srcX = await order(itemX, 1000);
  await raw(`update orders set spec = $1, per_sheet = 9 where id = $2`, [JSON.stringify({ lengthMm: "300", widthMm: "200", glue: "", material: "בריסטול", gsm: "350" }), srcY]);
  await raw(`update orders set spec = $1 where id = $2`, [JSON.stringify({ lengthMm: "120", widthMm: "80", glue: "ישרה" }), srcX]);
  const src = must(await api.mergeOrders({ name: "מקור", parts: [{ orderId: srcY, qty: 1000, ups: 1 }, { orderId: srcX, qty: 1000, ups: 3 }] }));
  const partX = must(await api.getWo(src.id)).parts.find((p) => p.itemCode === itemX)!;
  must(await api.saveRoute({ woId: src.id, centers: ["print", "die", "ship"], parts: [{ id: partX.id, after: ["glue", "pack"] }] }));
  must(await api.releaseWork([src.id]));
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ print: { colors: "4" }, glue: { type: "של Y" } }), srcY]);
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ glue: { type: "של X" } }), srcX]);

  // פקע רגילה חדשה של X מהקומבינציה
  const newX = await order(itemX, 3000);
  const { id: wo } = must(await api.advanceOrder({ orderId: newX, qty: 3000, gross: 3000, sourceWoId: src.id }));
  const steps = (await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [wo])).map((s: any) => s.center_id);
  assert.deepEqual(steps, ["print", "die", "glue", "pack", "ship"], "the sheet's stations, then X's own stations after the die");
  const got = (await raw(`select spec, center_traits, per_sheet from orders where id = $1`, [newX]))[0] as any;
  const spec = JSON.parse(got.spec);
  assert.equal(spec.lengthMm, "120", "X's dimensions, not part 1's");
  assert.equal(spec.glue, "ישרה");
  assert.equal(spec.material, "בריסטול", "the sheet's material comes from the combination when the part has none");
  const traits = JSON.parse(got.center_traits);
  assert.deepEqual(traits.glue, { type: "של X" }, "X's own gluing");
  assert.deepEqual(traits.print, { colors: "4" }, "the sheet's printing from the combination");
  assert.equal(Number(got.per_sheet), 3, "X's places on the sheet");

  // Y החלק הראשון: גם הוא מקבל את שלו, וממשיך בניתוב הכללי אחרי השטאנץ
  const newY = await order(itemY, 1000);
  const { id: woY } = must(await api.advanceOrder({ orderId: newY, qty: 1000, gross: 1000, sourceWoId: src.id }));
  const stepsY = (await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [woY])).map((s: any) => s.center_id);
  assert.deepEqual(stepsY, ["print", "die", "ship"]);
  assert.equal(JSON.parse(((await raw(`select spec from orders where id = $1`, [newY]))[0] as any).spec).lengthMm, "300");

  // מק״ט שאין בקומבינציה: נחסם, ולא מקבל את חלק 1
  const other = await order(`OTHER-${tag}`, 500);
  fails(await api.advanceOrder({ orderId: other, qty: 500, gross: 500, sourceWoId: src.id }), /אין חלק במק״ט/);
  assert.notEqual(JSON.parse(((await raw(`select spec from orders where id = $1`, [other]))[0] as any).spec || "{}").lengthMm, "300", "part 1's spec was not copied");
});

test("copy carries the product, not the run (QA F5): proof approval and foil plates / erecting head ordered or in stock (and their dates) are not copied — to a regular job, a combination's sheet or its parts; 'repeat' stays as chosen", async () => {
  const uid = `cr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מצב הרצה" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, qty: number) => {
    const jobNo = String(670000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const run = {
    prepress: { approval: "אושר", edition: "3" },
    foil: { block: "גלופה 12", blockState: "הוזמנו", blockStateAt: "2026-10-01", repeat: "לא" },
    glue: { type: "הקמה", headState: "במלאי", headStateAt: "2026-10-02" },
  };
  const product = { prepress: { edition: "3" }, foil: { block: "גלופה 12", repeat: "לא" }, glue: { type: "הקמה" } };
  const traitsOf = async (id: string) => JSON.parse(((await raw(`select center_traits from orders where id = $1`, [id]))[0] as any).center_traits || "{}");

  // פקע רגילה → פקע רגילה
  const srcOrder = await order(`FOIL-${tag}`, 1000);
  const { id: srcWo } = must(await api.advanceOrder({ orderId: srcOrder, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId: srcWo, centers: ["prepress", "print", "foil", "die", "glue"] }));
  must(await api.releaseWork([srcWo]));
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify(run), srcOrder]);
  const next = await order(`FOIL-${tag}`, 2000);
  must(await api.advanceOrder({ orderId: next, qty: 2000, gross: 2000, sourceWoId: srcWo }));
  assert.deepEqual(await traitsOf(next), product, "the product's attributes only");
  assert.deepEqual(await traitsOf(srcOrder), run, "the source is not touched");

  // קומבינציה (חדשה) → קומבינציה: הגיליון (האב) והחלקים
  const a = await order(`TOP-${tag}`, 1000);
  const b = await order(`BOTTOM-${tag}`, 1000);
  const src = must(await api.mergeOrders({ name: "מקור", parts: [{ orderId: a, qty: 1000, ups: 1 }, { orderId: b, qty: 1000, ups: 1 }] }));
  must(await api.saveRoute({ woId: src.id, centers: ["prepress", "print", "foil", "die", "glue"] }));
  must(await api.releaseWork([src.id]));
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify(run), a]);
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ glue: { type: "הקמה", headState: "הוזמנו", headStateAt: "2026-10-03" } }), b]);
  const na = await order(`TOP-${tag}`, 1000);
  const nb = await order(`BOTTOM-${tag}`, 1000);
  must(await api.mergeOrders({ name: "העתק", sourceWoId: src.id, parts: [{ orderId: na, qty: 1000, ups: 1 }, { orderId: nb, qty: 1000, ups: 1 }] }));
  for (const id of [na, nb]) {
    const t = JSON.stringify(await traitsOf(id));
    assert.doesNotMatch(t, /approval|blockState|headState/, `no run state on the copy: ${t}`);
  }
  assert.equal((await traitsOf(na)).foil?.repeat, "לא", "'repeat' stays as chosen");
});
