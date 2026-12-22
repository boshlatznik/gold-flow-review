// העתקה מפקע קיימת: יח׳ במבלט וחיתוך עוברים כמו במקור — לפקע רגילה ולקומבינציה. הקומבינציה לא דורסת מה שהמשתמש קבע.
// שורת השחרור ומתכנן הגיליון מתחילים מאותו מספר (המקור), לא מ־20 וחיתוך 2. מאזן: גיליונות × מקומות = מה שייצא.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { planBySlots } from "@/lib/mes/rules/slot-plan";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `sc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל יח׳ במבלט" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, qty: number) => {
    const jobNo = String(640000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `UDO-${jobNo}`, customer: "לקוח ט", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  /** פקע מקור משוחררת: יח׳ במבלט וחיתוך כמו שנקבעו בשורת השחרור */
  const source = async (itemCode: string, perSheet: number, cut: number) => {
    const orderId = await order(itemCode, 3000);
    const { id } = must(await api.advanceOrder({ orderId, qty: 3000, gross: 3000 }));
    // חיתוך — רק עם חיתוך גיליוטינה בתהליך (אחרת השחרור נחסם)
    must(await api.saveRoute({ woId: id, centers: cut > 1 ? ["paper", "print", "cut", "mount", "die", "glue"] : ["paper", "print", "mount", "die", "glue"] }));
    must(await api.saveReleaseLine({ woId: id, qty: Math.ceil(3000 / perSheet), perSheet, cut }));
    must(await api.releaseWork([id]));
    return id;
  };
  const line = async (woId: string) => must(await api.listRelease()).find((l) => l.id === woId)!;
  return { tag, order, source, line };
}

test("copy from a regular job with 6 per sheet and no cut: the new job stays 6 and no cut (and a cut of 2 is copied as 2)", async () => {
  const p = await plant();
  const src = await p.source(`PAC-${p.tag}`, 6, 1);
  const orderId = await p.order(`PAC-${p.tag}`, 3000);
  const { id } = must(await api.advanceOrder({ orderId, qty: 3000, gross: 3000, sourceWoId: src }));
  const l = await p.line(id);
  assert.deepEqual([l.perSheet, l.cut], [6, 1], "6 per sheet, no cut — as in the source");
  assert.equal(l.qty, 500, "3,000 ÷ 6 = 500 sheets");
  // מקור עם חיתוך 2 — עובר כמו שהוא
  const cutSrc = await p.source(`CUT-${p.tag}`, 6, 2);
  const o2 = await p.order(`CUT-${p.tag}`, 3000);
  const { id: id2 } = must(await api.advanceOrder({ orderId: o2, qty: 3000, gross: 3000, sourceWoId: cutSrc }));
  assert.deepEqual([(await p.line(id2)).perSheet, (await p.line(id2)).cut], [6, 2]);
});

test("a combination copied from the same source: places start from 6 (not 20), no cut — same number on the release row and for the planner; sheets × places = quantity", async () => {
  const p = await plant();
  const src = await p.source(`PAC-${p.tag}`, 6, 1);
  const parts = await Promise.all([1, 2, 3].map((i) => p.order(`PAC11002-A${i}-${p.tag}`, 2000)));
  const combo = must(await api.mergeOrders({ name: "COMB", sourceWoId: src, parts: parts.map((orderId) => ({ orderId, qty: 2000, ups: 1 })) }));
  const l = await p.line(combo.id);
  // שורת השחרור = מה שהמתכנן מקבל (slots = perSheet + emptySlots, cut)
  assert.deepEqual([l.perSheet + l.emptySlots, l.cut], [6, 1], "6 places, no cut — as in the source");
  const ups = (await raw(`select ups, qty from wo_parts where parent_wo_id = $1 order by item_code`, [combo.id])) as { ups: number; qty: number }[];
  assert.deepEqual(ups.map((u) => Number(u.ups)), [2, 2, 2]);
  assert.equal(l.qty, 1000, "2,000 ÷ 2 places = 1,000 sheets");
  for (const u of ups) assert.equal(1000 * Number(u.ups), Number(u.qty), "sheets × places = what comes out");
  assert.deepEqual(ups.map((u) => Number(u.qty)), [2000, 2000, 2000], "exactly the order — no +2");
  const note = (await raw(`select summary from movements where work_order_id = $1 and kind = 'route'`, [combo.id])) as { summary: string }[];
  assert.ok(note.some((n) => n.summary.includes("6 יח׳ במבלט, בלי חיתוך — כמו במקור")), JSON.stringify(note));

  // המשתמש כבר קבע מקומות לחלקים (2/1/1) — ההעתקה לא דורסת
  const other = await Promise.all([1, 2, 3].map((i) => p.order(`KEEP${i}-${p.tag}`, 2000)));
  const kept = must(await api.mergeOrders({ name: "KEEP", sourceWoId: src, parts: other.map((orderId, i) => ({ orderId, qty: 2000, ups: i === 0 ? 2 : 1 })) }));
  const k = await p.line(kept.id);
  assert.equal(k.perSheet, 4, "2+1+1 as the user set");
  const keptNote = (await raw(`select summary from movements where work_order_id = $1 and kind = 'route'`, [kept.id])) as { summary: string }[];
  assert.ok(keptNote.some((n) => n.summary.includes("יח׳ במבלט נשארו כפי שנקבעו (4); במקור 6 יח׳ במבלט")));
});

test("the +2: 40 places in one layout for three jobs of 2,000 → 13/13/13 and one empty place, ⌈2000 ÷ 13⌉ = 154 sheets, 154 × 13 = 2,002 (whole sheets); 6 places → 2/2/2, 1,000 sheets, exactly 2,000", () => {
  const jobs = [1, 2, 3].map((i) => ({ label: `24513${4 + i}`, qty: 2000 }));
  const forty = planBySlots(jobs, 40, 1)!;
  assert.equal(forty.totalSheets, 154);
  assert.deepEqual([forty.rows.map((r) => r.slots), forty.layouts[0]!.empty], [[13, 13, 13], 1]);
  for (const r of forty.rows) assert.deepEqual([r.produced, r.excess], [2002, 2], "⌈2000 ÷ 13⌉ = 154 sheets → 2,002");
  const six = planBySlots(jobs, 6)!;
  assert.equal(six.totalSheets, 1000);
  assert.deepEqual(six.rows.map((r) => [r.slots, r.produced, r.excess]), [[2, 2000, 0], [2, 2000, 0], [2, 2000, 0]]);
});

test("release is blocked without the station: units per sheet without die-cutting, a cut without guillotine — and goes once the station is in the process", async () => {
  const p = await plant();
  const make = async (centers: string[], perSheet: number, cut: number) => {
    const orderId = await p.order(`BLK-${p.tag}-${perSheet}-${cut}`, 3000);
    const { id } = must(await api.advanceOrder({ orderId, qty: 3000, gross: 3000 }));
    must(await api.saveRoute({ woId: id, centers }));
    must(await api.saveReleaseLine({ woId: id, qty: Math.ceil(3000 / perSheet), perSheet, cut }));
    return id;
  };
  const noDie = await make(["print", "glue"], 6, 1);
  const r1 = await api.releaseWork([noDie]);
  assert.equal(r1.ok, false);
  assert.match((r1 as { error: string }).error, /6 יח׳ במבלט בלי שטאנץ בתהליך/);
  const noCut = await make(["print", "die", "glue"], 6, 2);
  const r2 = await api.releaseWork([noCut]);
  assert.equal(r2.ok, false);
  assert.match((r2 as { error: string }).error, /חיתוך ×2 בלי חיתוך גיליוטינה בתהליך/);
  must(await api.saveRoute({ woId: noCut, centers: ["print", "cut", "die", "glue"] }));
  assert.equal(must(await api.releaseWork([noCut])), 1, "with guillotine in the process — released");
});
