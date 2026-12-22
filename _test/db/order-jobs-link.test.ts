// בעלים 3.11.2026, 26/00028: "הפקע אינה נמצאת במסך הפתיחה למרות שנפתחה. תקן את הבאג, תבין איך קרה".
// הפקע הועתקה מפקע קודמת ועברה לשחרור, והכפתור בחלון ההזמנה הוביל תמיד למסך הפתיחה, שאמר "אין". עכשיו הוא מוביל לאן שהפקעות נמצאות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { elsewhereRows, jobElsewhere, orderJobsLink } from "@/lib/mes/rules/job-place";
import { canOpen } from "@/lib/mes/rules/roles";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `oj-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: `מפעל ${uid}` }));
}

let seq = 0;
async function openOrder(lines: { itemCode: string; aux?: boolean }[]) {
  const orderNo = `תם ${++seq}/11`;
  const made = must(
    await api.createPurchaseOrder({
      customer: "לקוח בדיקה",
      orderNo,
      dueDate: "2026-12-01",
      orderSource: "הזמנת רכש",
      sourceRef: "",
      spec: {},
      registerCustomer: false,
      lines: lines.map((l) => ({ qty: 100, due: "", details: "", unitPrice: "", description: l.itemCode, ...l })),
    } as never),
  );
  const rows = (await raw(`select id, job_no from orders where order_no = $1 order by job_no`, [orderNo])) as { id: string; job_no: string }[];
  return { orderNo, code: made.orderCode, jobs: rows.map((r) => r.job_no), rows };
}
const link = async (code: string, canRelease = true) => orderJobsLink(must(await api.getOpenedOrder(code)), canRelease);
const waiting = async () => must(await api.listOpenOrders()).map((row) => row.jobNo);
const advance = async (orderId: string) => must(await api.advanceOrder({ orderId, qty: 100, gross: 100 })).id;

test("one job (26/00028): waiting — the open screen, marked; moved to release — the release screen, where it really is; on the floor or finished — its card", async () => {
  await plant();
  const o = await openOrder([{ itemCode: "BOX-1" }]);
  const job = o.jobs[0]!;
  assert.deepEqual(await link(o.code), { label: "לפקע במסך הפתיחה", to: "/open", search: { jobs: job, q: o.orderNo } });
  assert.ok((await waiting()).includes(job));

  // מה שקרה: העתקה מפקע קודמת מעבירה לשחרור, והפקע יורדת ממסך הפתיחה
  const woId = await advance(o.rows[0]!.id);
  assert.equal((await waiting()).includes(job), false, "the owner's rule: not on both screens at once");
  assert.deepEqual(await link(o.code), { label: "לפקע במסך השחרור", to: "/release", search: { wo: woId } });

  must(await api.saveRoute({ woId, centers: ["glue", "pack"] }));
  must(await api.releaseWork([woId]));
  assert.deepEqual(await link(o.code), { label: "לכרטיס הפקע", to: "/lookup", search: { wo: woId } });
  await raw(`update work_orders set status = 'done' where id = $1`, [woId]);
  assert.deepEqual(await link(o.code), { label: "לכרטיס הפקע", to: "/lookup", search: { wo: woId } });
});

test("several jobs: all waiting — the open screen; one moved — the list that shows each one; the open screen says where the one that moved is; all moved — the release screen", async () => {
  await plant();
  const o = await openOrder([{ itemCode: "A-1" }, { itemCode: "A-2" }, { itemCode: "A-3" }]);
  assert.deepEqual(await link(o.code), { label: "לפקעות במסך הפתיחה", to: "/open", search: { jobs: o.jobs.join(","), q: o.orderNo } });

  const first = await advance(o.rows[0]!.id);
  assert.deepEqual(await link(o.code), { label: "לפקעות של ההזמנה", to: "/lookup", search: { orderNo: o.code } });
  const list = must(await api.searchJobs({ orderNo: o.code }));
  assert.deepEqual(list.rows.map((r) => r.status).sort(), ["draft", "open", "open"], "the list really shows all three");

  // מסך הפתיחה בכתובת של כל ההזמנה (חלון ישן, חזרה אחורה)
  const stillHere = await waiting();
  const missing = o.jobs.filter((no) => !stillHere.includes(no));
  assert.deepEqual(missing, [o.jobs[0]]);
  const found = must(await api.searchJobs({ q: o.orderNo })).rows;
  const moved = elsewhereRows(found, missing);
  assert.deepEqual(moved.map((r) => r.woNo), [o.jobs[0]]);
  assert.deepEqual(jobElsewhere(moved[0]!, true), { text: `פקע ${o.jobs[0]} כבר במסך השחרור`, link: { label: "למסך השחרור", to: "/release", search: { wo: first } } });

  await advance(o.rows[1]!.id);
  await advance(o.rows[2]!.id);
  assert.deepEqual(await link(o.code), { label: "לפקעות במסך השחרור", to: "/release", search: { wo: first } });
});

test("the button agrees with the open screen: a combination, released or not, isn't there (owner 4.11: 'זו כפילות'); it leads to the combination on release, and the open screen says where it went", async () => {
  await plant();
  const o = await openOrder([{ itemCode: "C-1" }, { itemCode: "C-2" }]);
  const merged = must(await api.mergeOrders({ name: "", parts: o.rows.map((r) => ({ orderId: r.id, qty: 100, ups: 1 })) }));
  assert.deepEqual(await link(o.code), { label: "לפקעות במסך השחרור", to: "/release", search: { wo: merged.id } });
  assert.equal((await link(o.code, false))?.to, "/lookup", "who can't open release: the list");
  for (const job of o.jobs) assert.equal((await waiting()).includes(job), false, `${job} left the open screen`);
  const row = must(await api.searchJobs({ woNo: o.jobs[0] })).rows.find((r) => r.woNo === o.jobs[0])!;
  assert.deepEqual(jobElsewhere(row, true), { text: `פקע ${o.jobs[0]} באיחוד, במסך השחרור`, link: { label: "למסך השחרור", to: "/release", search: { wo: merged.id } } });
  assert.equal(jobElsewhere(row, false).link?.to, "/lookup");
  // השורה הראשונה בהזמנה היא לא החלק הראשון באיחוד: הכפתור עדיין מוביל לאיחוד, לא לחלק שלא מופיע במסך השחרור
  const back = await openOrder([{ itemCode: "C-3" }, { itemCode: "C-4" }]);
  const reversed = must(await api.mergeOrders({ name: "", parts: [...back.rows].reverse().map((r) => ({ orderId: r.id, qty: 100, ups: 1 })) }));
  assert.deepEqual(await link(back.code), { label: "לפקעות במסך השחרור", to: "/release", search: { wo: reversed.id } });

  await raw(`update work_orders set status = 'released' where id = $1`, [merged.id]);
  assert.equal((await link(o.code))?.to, "/lookup");
  for (const job of o.jobs) assert.equal((await waiting()).includes(job), false, `${job} left the open screen`);
});

test("no job to go to: only an auxiliary item, or every line cancelled — no button", async () => {
  await plant();
  const aux = await openOrder([{ itemCode: "SH02", aux: true }]);
  assert.equal(await link(aux.code), null);
  const one = await openOrder([{ itemCode: "D-1" }]);
  must(await api.deleteOpenOrders({ ids: [one.rows[0]!.id], reason: "בדיקה" }));
  assert.equal(await link(one.code), null);
  assert.deepEqual(jobElsewhere({ id: one.rows[0]!.id, woNo: one.jobs[0]!, status: "cancelled" }, true), { text: `פקע ${one.jobs[0]} בוטלה`, link: null });
});

test("whoever can't open the release screen (review 3.11: an office manager was sent to 'not your screen'): the job's card, in the window and in the open screen's note", async () => {
  await plant();
  // מנהל אדמיניסטרציה פותח את מסך השחרור מאז 16.11 (בעלים: "כן"), ומנהל קדם דפוס מאז 17.11. מנהל מכירות — לא
  const office = { role: "manager" as const, roles: ["sales"] as never };
  assert.equal(canOpen(office, "/release"), false, "the release screen is production, admin, prepress and owner only");
  assert.equal(canOpen(office, "/lookup"), true, "the card is for every manager");
  const o = await openOrder([{ itemCode: "E-1" }]);
  const woId = await advance(o.rows[0]!.id);
  assert.deepEqual(await link(o.code, false), { label: "לכרטיס הפקע", to: "/lookup", search: { wo: woId } });
  assert.deepEqual(jobElsewhere({ id: woId, woNo: o.jobs[0]!, status: "draft" }, false), { text: `פקע ${o.jobs[0]} כבר במסך השחרור`, link: { label: "לכרטיס הפקע", to: "/lookup", search: { wo: woId } } });
});

test("a cancelled line whose job lives on still has a way to it; an archived draft isn't sent to the release screen, which doesn't list it; the table says the same as the button", async () => {
  await plant();
  const floor = await openOrder([{ itemCode: "F-1" }]);
  const woId = await advance(floor.rows[0]!.id);
  must(await api.saveRoute({ woId, centers: ["glue", "pack"] }));
  must(await api.releaseWork([woId]));
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'בדיקה' where id = $1`, [floor.rows[0]!.id]);
  assert.deepEqual(await link(floor.code), { label: "לכרטיס הפקע", to: "/lookup", search: { wo: woId } });

  const combo = await openOrder([{ itemCode: "F-2" }, { itemCode: "F-3" }]);
  must(await api.mergeOrders({ name: "", parts: combo.rows.map((r) => ({ orderId: r.id, qty: 100, ups: 1 })) }));
  const inCombo = must(await api.getOpenedOrder(combo.code));
  assert.deepEqual(inCombo.items.map((i) => i.status), ["באיחוד · במסך השחרור", "באיחוד · במסך השחרור"], "as the button says");
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'בדיקה' where id = $1`, [combo.rows[0]!.id]);
  assert.equal((await link(combo.code))?.to, "/release");
  assert.equal((await waiting()).includes(combo.jobs[0]!), false, "it stays with the combination on release, marked there");

  const old = await openOrder([{ itemCode: "F-4" }]);
  const oldWo = await advance(old.rows[0]!.id);
  await raw(`update orders set archived_at = now() where id = $1`, [old.rows[0]!.id]);
  assert.deepEqual(await link(old.code), { label: "לכרטיס הפקע", to: "/lookup", search: { wo: oldWo } });
  assert.equal(must(await api.getOpenedOrder(old.code)).items[0]!.status, "טיוטת פקע · בארכיון");
  assert.equal(must(await api.listRelease()).some((r) => r.id === oldWo), false, "that's why");
});

test("the list the mixed button leads to shows every line: a line back from a dissolved combination waits, it isn't cancelled (review 3.11)", async () => {
  await plant();
  const o = await openOrder([{ itemCode: "G-1" }, { itemCode: "G-2" }]);
  const merged = must(await api.mergeOrders({ name: "", parts: o.rows.map((r) => ({ orderId: r.id, qty: 100, ups: 1 })) }));
  must(await api.dissolveCombo(merged.id));
  await advance(o.rows[1]!.id);
  assert.deepEqual(await link(o.code), { label: "לפקעות של ההזמנה", to: "/lookup", search: { orderNo: o.code } });
  const rows = must(await api.searchJobs({ orderNo: o.code })).rows;
  assert.equal(rows.find((r) => r.woNo === o.jobs[0])?.status, "open", "it waits on the open screen");
  assert.equal(rows.find((r) => r.woNo === o.jobs[1])?.status, "draft");
  assert.ok((await waiting()).includes(o.jobs[0]!));
});

test("a search with nothing waiting: what's elsewhere, without what's waiting, up to five. Jobs asked for by the address: all of them", () => {
  const rows = ["1", "2", "3", "4", "5", "6"].map((woNo) => ({ woNo, status: "released" }));
  assert.equal(elsewhereRows(rows, []).length, 5);
  assert.equal(elsewhereRows(rows, ["1", "2", "3", "4", "5", "6"]).length, 6);
  assert.deepEqual(elsewhereRows([{ woNo: "7", status: "open" }, { woNo: "8", status: "done" }], []).map((r) => r.woNo), ["8"]);
  assert.deepEqual(elsewhereRows([{ woNo: "8", status: "done" }, { woNo: "8/1", status: "released" }], ["8"]).map((r) => r.woNo), ["8"], "the job that was asked for, not its pallets");
});
