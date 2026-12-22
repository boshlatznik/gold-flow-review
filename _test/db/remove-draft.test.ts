// מחיקת פקע ממסך השחרור: החזרה למסך הפתיחה (ברירת המחדל) — קומבינציה מתפרקת לשורות והאיחוד נשאר בהיסטוריה;
// מחיקה מלאה — גם ההזמנות עצמן. רק טיוטה שלא דווחה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "expected failure, got ok");
  assert.match((r as { error: string }).error, re);
}

async function plant() {
  const uid = `rd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל מחיקה" }));
  const order = async (item: string) => {
    const jobNo = String(245000 + Math.floor(Math.random() * 99999));
    const id = must(await api.createOrder({ jobNo, orderNo: "UDO2602050", customer: "לקוח ט", itemCode: item, description: item, qty: 2000, gross: 2000, dueDate: "2026-11-02" })).id;
    return { id, jobNo };
  };
  const combo = async () => {
    const parts = [await order("PAC-A"), await order("PAC-B"), await order("PAC-C")];
    const c = must(await api.mergeOrders({ name: "PAC11002-A1", parts: parts.map((p) => ({ orderId: p.id, qty: 2000, ups: 1 })) }));
    must(await api.saveRoute({ woId: c.id, centers: ["paper", "print", "die", "glue"] }));
    return { ...c, parts };
  };
  const open = async () => must(await api.listOpenOrders()).map((o) => o.id);
  return { order, combo, open, plantId };
}

test("a job moved to release leaves the open screen (owner 2.11: the same job on both screens at once): one row on one screen, back to opening returns it; a combination goes too (owner 4.11), a line cancelled with a draft stays", async () => {
  const p = await plant();
  const one = await p.order("ONE");
  assert.ok((await p.open()).includes(one.id), "waiting to be opened");
  const { id } = must(await api.advanceOrder({ orderId: one.id, qty: 2000, gross: 2000 }));
  assert.ok(!(await p.open()).includes(one.id), "no longer on the open screen");
  assert.ok(must(await api.listRelease()).some((r) => r.id === id), "on the release screen");
  // אותה פקע: מספר פקע ושורת הזמנה אחת בלבד
  assert.equal(((await raw(`select count(*)::int as n from work_orders where order_id = $1`, [one.id]))[0] as any).n, 1);
  must(await api.removeDraft({ woId: id, mode: "reopen" }));
  assert.ok((await p.open()).includes(one.id), "back to opening returns it");

  // איחוד במסך השחרור בלבד (בעלים 4.11: "זו כפילות"): שם מוציאים ממנו או מפרקים אותו
  const c = await p.combo();
  for (const part of c.parts) assert.ok(!(await p.open()).includes(part.id), "a combination isn't on the open screen");
  assert.ok(must(await api.listRelease()).some((r) => r.id === c.id), "it's on the release screen");

  // שורה שבוטלה בשינוי הזמנה כשיש לה טיוטה: נשארת, כדי שיחליטו עליה
  const gone = await p.order("GONE");
  must(await api.advanceOrder({ orderId: gone.id, qty: 2000, gross: 2000 }));
  await raw(`update orders set cancelled_at = now() where id = $1`, [gone.id]);
  assert.ok((await p.open()).includes(gone.id), "cancelled with a draft stays for a decision");
});

test("back to opening (default): a combination comes apart — its three rows return to opening as separate rows, without a process; the COMB stays in history", async () => {
  const p = await plant();
  const c = await p.combo();
  for (const part of c.parts) assert.ok(!(await p.open()).includes(part.id), "in the combination, on release");
  const res = must(await api.removeDraft({ woId: c.id, mode: "reopen" }));
  assert.deepEqual(res.rows, c.parts.map((x) => x.jobNo).sort());
  assert.equal(res.code, c.code);
  const open = await p.open();
  for (const part of c.parts) assert.ok(open.includes(part.id), `${part.jobNo} back in opening as its own row`);
  assert.equal(((await raw(`select count(*)::int as n from wo_parts where parent_wo_id = $1`, [c.id]))[0] as any).n, 0, "no combination");
  const head = (await raw(`select status, comb_code from work_orders where id = $1`, [c.id]))[0] as any;
  assert.deepEqual([head.status, head.comb_code], ["cancelled", c.code], "the COMB stays in history");
  const move = (await raw(`select summary from movements where work_order_id = $1 and kind = 'combo'`, [c.id])) as { summary: string }[];
  assert.ok(move.some((m) => m.summary.startsWith(`האיחוד ${c.code} הוחזר למסך הפתיחה`)));
  const left = (await raw(`select count(*)::int as n from work_orders w join orders o on o.id = w.order_id where o.id = any($1) and w.status <> 'cancelled'`, [c.parts.map((x) => x.id)]))[0] as any;
  assert.equal(left.n, 0, "no draft, no process");
  // שורה אחת רגילה — גם היא חוזרת
  const one = await p.order("ONE");
  const { id } = must(await api.advanceOrder({ orderId: one.id, qty: 2000, gross: 2000 }));
  must(await api.removeDraft({ woId: id, mode: "reopen" }));
  assert.ok((await p.open()).includes(one.id));
});

test("full delete: the orders themselves are deleted (all three in a combination) and cannot be opened again; a released job is refused", async () => {
  const p = await plant();
  const c = await p.combo();
  const res = must(await api.removeDraft({ woId: c.id, mode: "delete" }));
  assert.equal(res.rows.length, 3);
  const left = (await raw(`select count(*)::int as n from orders where id = any($1)`, [c.parts.map((x) => x.id)]))[0] as any;
  assert.equal(left.n, 0, "three orders deleted");
  const open = await p.open();
  for (const part of c.parts) assert.ok(!open.includes(part.id));
  // פקע ששוחררה — לא ממסך השחרור
  const one = await p.order("REL");
  const { id } = must(await api.advanceOrder({ orderId: one.id, qty: 2000, gross: 2000 }));
  must(await api.saveRoute({ woId: id, centers: ["print"] }));
  must(await api.releaseWork([id]));
  fails(await api.removeDraft({ woId: id, mode: "delete" }), /שוחררה/);
});

test("side B goes with side A (QA F4): back to opening, full delete and merging into a combination take side A's draft side B (and its order row) with it; a side B already on the floor is not touched; reopened as two-sided again, side B comes back", async () => {
  const p = await plant();
  const sideB = async (jobNo: string) => (await raw(`select id, status from work_orders where wo_no = $1 and plant_id = $2`, [`${jobNo}D`, p.plantId])) as { id: string; status: string }[];
  const sideBRows = async (jobNo: string) => ((await raw(`select count(*)::int as n from orders where job_no = $1 and plant_id = $2`, [`${jobNo}D`, p.plantId]))[0] as any).n as number;
  const twoSided = async (item: string) => {
    const o = await p.order(item);
    const { id } = must(await api.advanceOrder({ orderId: o.id, qty: 2000, gross: 2000, jobType: "דו צדדי" }));
    must(await api.saveRoute({ woId: id, centers: ["paper", "print", "die", "glue"] }));
    assert.equal((await sideB(o.jobNo))[0]?.status, "draft", "side B opened with it");
    return { ...o, woId: id };
  };
  const onRelease = async () => must(await api.listRelease()).map((r) => r.woNo);

  // החזרה לפתיחה: צד B יורד מהשחרור, וגם השורה שלו בהזמנה. פתיחה חוזרת כדו צדדי — צד B חוזר
  const a = await twoSided("TS-A");
  assert.ok((await onRelease()).includes(`${a.jobNo}D`));
  must(await api.removeDraft({ woId: a.woId, mode: "reopen" }));
  assert.deepEqual(await sideB(a.jobNo), [], "no side B left on release");
  assert.ok(!(await onRelease()).includes(`${a.jobNo}D`));
  assert.equal(await sideBRows(a.jobNo), 0, "its order row goes too");
  const again = must(await api.advanceOrder({ orderId: a.id, qty: 2000, gross: 2000, jobType: "דו צדדי" }));
  assert.ok(again.id);
  assert.equal((await sideB(a.jobNo))[0]?.status, "draft", "opened again as two-sided: side B is back");

  // מחיקה מלאה: צד B ושורת ההזמנה שלו נמחקים
  const b = await twoSided("TS-B");
  must(await api.removeDraft({ woId: b.woId, mode: "delete" }));
  assert.deepEqual(await sideB(b.jobNo), []);
  assert.equal(await sideBRows(b.jobNo), 0);

  // צד B שכבר ברצפה: לא נוגעים בו
  const c = await twoSided("TS-C");
  await raw(`update work_orders set status = 'released' where wo_no = $1 and plant_id = $2`, [`${c.jobNo}D`, p.plantId]);
  must(await api.removeDraft({ woId: c.woId, mode: "reopen" }));
  assert.equal((await sideB(c.jobNo))[0]?.status, "released", "a released side B stays");

  // איחוד: צד B של החלק יורד; האיחוד הדו צדדי פותח צד B משלו
  const d = await twoSided("TS-D");
  const other = await p.order("TS-E");
  must(await api.mergeOrders({ name: "", twoSided: true, parts: [d, other].map((x) => ({ orderId: x.id, qty: 2000, ups: 1 })) }));
  assert.deepEqual(await sideB(d.jobNo), [], "the part's own side B is not left on release");
  assert.equal(await sideBRows(d.jobNo), 0);
});

test("side B goes with side A in a change of order (QA F4): deleting the two-sided line deletes its draft side B and side B's order row", async () => {
  const p = await plant();
  const made = must(
    await api.createPurchaseOrder({ dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, registerCustomer: true, customer: "לקוח דו צדדי", orderNo: "PO-TS", lines: ["TS-1", "TS-2"].map((itemCode) => ({ itemCode, description: "מארז", details: "", qty: 5000, unitPrice: "1.4", due: "" })) }),
  );
  const [one] = made.jobNos as [string, string];
  const orderId = must(await api.listOpenOrders()).find((r) => r.jobNo === one)!.id;
  must(await api.advanceOrder({ orderId, qty: 5000, gross: 5000, jobType: "דו צדדי" }));
  const before = must(await api.getOpenedOrder(made.orderCode));
  assert.ok(before.items.some((i) => i.jobNo === `${one}D`), "side B is a line of the order");
  const lines = before.items.map((it) => ({ orderId: it.orderId, itemCode: it.itemCode, description: it.description, qty: it.qty, unitPrice: it.unitPrice, action: it.jobNo === one ? "delete" : "keep", cancelReason: "" }));
  must(await api.updateOpenedOrder({ orderCode: made.orderCode, orderNo: "PO-TS", contact: "", phone: "", email: "", address: "", city: "", reason: "", lines, added: [] }));
  const left = (await raw(`select job_no from orders where order_code = $1 and plant_id = $2 order by job_no`, [made.orderCode, p.plantId])) as { job_no: string }[];
  assert.deepEqual(left.map((r) => r.job_no), [made.jobNos[1]], "side A and side B are gone, the other line stays");
  assert.equal(((await raw(`select count(*)::int as n from work_orders where wo_no = $1 and plant_id = $2`, [`${one}D`, p.plantId]))[0] as any).n, 0, "no draft side B left on release");
});
