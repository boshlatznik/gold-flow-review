// "קשרים" בכרטיס הפקע (the owner 8.12.2026, 1003577 בקדם דפוס: "אין קשר למה שרשום למטה וזה מבלבל"):
// פקע חדשה שנפתחה בהעתקה מקומבינציה ישנה (open.tsx כותב linked = מספר המקור) הוצגה כ"חלק בפקע המאוחדת" של המקור,
// ועם כל החלקים שלו כ"חלקים נוספים באותו גיליון". העתקה היא "הועתקה מ", לא אב. אב / אחים רק מקשר אמיתי:
// wo_parts, משטח, צד ב׳, או תת־פקע שהגיעה מהישנה. ערך ריק לא מתאים לכלום.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const tag = String(Math.floor(Math.random() * 99999));
const woNoOf = async (id: string) => ((await raw(`select wo_no from work_orders where id = $1`, [id]))[0] as any).wo_no as string;
const nos = (rows: { woNo: string }[]) => rows.map((r) => r.woNo).sort();

async function plant() {
  const uid = `jcl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל קשרים 1003577" }));
}
let seq = 0;
async function order(item: string, qty: number, die = "") {
  const jobNo = String(640000 + Math.floor(Math.random() * 9000) * 10 + (seq++ % 10));
  const id = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: item, description: `מוצר ${item}`, qty, gross: qty, dueDate: "2036-12-01" })).id;
  if (die) await raw(`update orders set center_traits = $2 where id = $1`, [id, JSON.stringify({ die: { tool: die } })]);
  return { id, jobNo };
}
async function open(item: string, qty: number, extra: { sourceWoId?: string; linked?: string; die?: string } = {}) {
  const o = await order(item, qty, extra.die);
  const wo = must(await api.advanceOrder({ orderId: o.id, qty, gross: qty, sourceWoId: extra.sourceWoId ?? "", linked: extra.linked ?? "" })).id;
  return { ...o, wo };
}

test("a job opened by copying from an old combination: its card names the source as 'copied from', with no parent and no sheet mates", async () => {
  await plant();
  const a = await order(`A-${tag}`, 2000, "W5732");
  const b = await order(`B-${tag}`, 4000, "W5732");
  const comb = must(await api.mergeOrders({ name: "ישנה", parts: [{ orderId: a.id, qty: 2000, ups: 1 }, { orderId: b.id, qty: 4000, ups: 1 }] }));
  const combNo = await woNoOf(comb.id);
  // הקומבינציה ישנה וגמורה, וחלקיה
  await raw(`update work_orders set status = 'done' where id = $1 or id in (select child_wo_id from wo_parts where parent_wo_id = $1)`, [comb.id]);
  const partWo = async (item: string) => ((await raw(`select child_wo_id as id from wo_parts where parent_wo_id = $1 and item_code = $2`, [comb.id, item]))[0] as any).id as string;
  const partA = await partWo(`A-${tag}`);
  const partB = await partWo(`B-${tag}`);

  // הפקע של המסך: אותו מבלט, העתקה מהקומבינציה כמו ב"העתקה מקומבינציה" במסך הפתיחה (linked = מספר המקור)
  const mine = await open(`X-${tag}`, 3000, { sourceWoId: comb.id, linked: combNo, die: "W5732" });
  assert.equal(((await raw(`select linked from work_orders where id = $1`, [mine.wo]))[0] as any).linked, combNo, "the open screen writes the source number into linked");
  const card = must(await api.getJobCard(mine.wo));
  assert.equal(card.parent, null, "a copy is not a part of the combination");
  assert.deepEqual([card.children, card.siblings, card.ownParts, card.parentPallets], [[], [], [], []]);
  assert.equal(card.copiedFrom?.woNo, combNo, "the source is still shown, as the job it was copied from");
  assert.ok(!card.movements.some((m) => m.fromParent), "none of the combination's movements are on this card");

  // המקור לא רואה את ההעתקה כ"פקע בת" שלו
  const src = must(await api.getJobCard(comb.id));
  assert.deepEqual(nos(src.children), nos([{ woNo: await woNoOf(partA) }, { woNo: await woNoOf(partB) }]), "only its real parts");
  assert.ok(!src.children.some((r) => r.id === mine.wo));

  // חלק אמיתי של הקומבינציה: האיחוד והחלק השני (שלא נפגעו)
  const real = must(await api.getJobCard(partA));
  assert.equal(real.kind, "combo-child");
  assert.equal(real.parent?.woNo, combNo);
  assert.equal(real.parent?.kind, "combo");
  assert.deepEqual(nos(real.siblings), [await woNoOf(partB)], "the other part of the sheet, and not the copy");
  assert.ok(!real.siblings.some((r) => r.id === mine.wo));
});

test("a copy from a regular job, and jobs that only share an item code / die: no parent, no mates", async () => {
  await plant();
  const first = await open(`SAME-${tag}`, 1000, { die: "DP-320-W" });
  await raw(`update work_orders set status = 'done' where id = $1`, [first.wo]);
  // אותו מק״ט ואותו מבלט, בלי קשר
  const twin = await open(`SAME-${tag}`, 500, { die: "DP-320-W" });
  const t = must(await api.getJobCard(twin.wo));
  assert.deepEqual([t.parent, t.copiedFrom, t.children, t.siblings, t.ownParts, t.parentPallets], [null, null, [], [], [], []]);
  // העתקה מפקע רגילה
  const firstNo = await woNoOf(first.wo);
  const copy = await open(`SAME2-${tag}`, 500, { sourceWoId: first.wo, linked: firstNo });
  const c = must(await api.getJobCard(copy.wo));
  assert.equal(c.parent, null, "copied from a regular job is not a sub-job of it either");
  assert.equal(c.copiedFrom?.woNo, firstNo);
  const f = must(await api.getJobCard(first.wo));
  assert.deepEqual(f.children, [], "the source does not list the copy as its sub-job");
  // לפקע בלי קשרים בכלל: שום דבר
  const lone = await open(`LONE-${tag}`, 100);
  const l = must(await api.getJobCard(lone.wo));
  assert.deepEqual([l.parent, l.copiedFrom, l.children, l.siblings], [null, null, [], []]);
});

test("empty keys match nothing: a job with an empty linked is nobody's child, and an empty linked never finds a parent", async () => {
  await plant();
  const x = await open(`E1-${tag}`, 100);
  const y = await open(`E2-${tag}`, 100);
  assert.equal(((await raw(`select linked from work_orders where id = $1`, [x.wo]))[0] as any).linked, "");
  for (const id of [x.wo, y.wo]) {
    const c = must(await api.getJobCard(id));
    assert.deepEqual([c.parent, c.copiedFrom, c.children, c.siblings], [null, null, [], []]);
  }
  // גם בקומבינציה: חלק שהיה לו linked ריק לא נמשך לאף אחד
  const a = await order(`EA-${tag}`, 100);
  const b = await order(`EB-${tag}`, 100);
  const comb = must(await api.mergeOrders({ name: "ריק", parts: [{ orderId: a.id, qty: 100, ups: 1 }, { orderId: b.id, qty: 100, ups: 1 }] }));
  await raw(`update work_orders set linked = '' where id in (select child_wo_id from wo_parts where parent_wo_id = $1)`, [comb.id]);
  const cc = must(await api.getJobCard(comb.id));
  assert.equal(cc.children.length, 2, "its parts come from wo_parts, not from linked");
  const loneKids = must(await api.getJobCard(x.wo)).children;
  assert.deepEqual(loneKids, []);
});

test("real relations stay: a sub-job that came from the old system (linked, with a legacy number)", async () => {
  await plant();
  const parent = await open(`P-${tag}`, 1000);
  const kid = await open(`K-${tag}`, 400);
  const parentNo = await woNoOf(parent.wo);
  // תת־פקע מהישנה: linked + מספר מהישנה
  await raw(`update work_orders set linked = $2, legacy_no = $3 where id = $1`, [kid.wo, parentNo, `L${tag}`]);
  const k = must(await api.getJobCard(kid.wo));
  assert.equal(k.parent?.woNo, parentNo);
  assert.deepEqual(nos(must(await api.getJobCard(parent.wo)).children), [await woNoOf(kid.wo)]);
});
