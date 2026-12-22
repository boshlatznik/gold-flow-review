// "איפה הכל עכשיו" בראש השאילתא (הבעלים 7.12, 1003353: האב "הסתיימה", ‎/1 "פוצלה · 1 פתוחות", ‎/1/1 בשטאנץ עם 511 גל׳ — נראה רק ב"קשרים").
// משפחה כזו: מכל חבר שפותחים — האב, ‎/1, ‎/1/1 — אותה רשימה של החלקים החיים; מה שהתאפס מתקפל ל"הסתיימו"; איחוד שלם מופיע במקום הבנים שבתוכו.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { memberPlace, whereNow, type WhereMember } from "@/lib/mes/rules/where-now";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `wn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל איפה עכשיו" }));
}

async function start(woId: string, center: string) {
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = $2 limit 1`, [plantId, center]))[0] as { id: string };
  await raw(`delete from runs where machine_id = $1 and phase in ('setup', 'run')`, [machine.id]);
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
}

const idOf = async (woNo: string) => ((await raw(`select id from work_orders where wo_no = $1`, [woNo]))[0] as { id: string }).id;

const member = (woNo: string, over: Partial<WhereMember> = {}): WhereMember => ({
  id: woNo,
  woNo,
  qty: 100,
  status: "released",
  station: "die",
  unit: "units",
  note: null,
  ext: null,
  since: "",
  by: "",
  ...over,
});

test("rules: a zeroed or finished piece folds; a signed note is delivered; at supplier, in a note, waiting to ship and at a station are live; totals keep sheets and units apart", () => {
  assert.deepEqual(memberPlace(member("1/1", { qty: 0, station: "lam" })), { done: { id: "1/1", woNo: "1/1", how: "zero", docNo: "" } }, "a station with nothing left in it is not live");
  assert.ok(memberPlace(member("1", { status: "done", station: "", qty: 0 }))!.hasOwnProperty("done"));
  assert.equal(memberPlace(member("x", { status: "cancelled" })), null);
  const signed = { id: "n", docNo: "26/M00012", status: "shipped", issuedAt: "", issuedBy: "", signedAt: "2026-12-01", signer: "", method: "" };
  assert.deepEqual(memberPlace(member("2", { note: signed, station: "ship" })), { done: { id: "2", woNo: "2", how: "signed", docNo: "26/M00012" } });
  const live = (m: WhereMember) => {
    const p = memberPlace(m);
    assert.ok(p && "live" in p, JSON.stringify(p));
    return p.live;
  };
  assert.equal(live(member("3", { note: { ...signed, status: "issued", signedAt: "" } })).place, "note");
  assert.deepEqual([live(member("4", { ext: { partner: "ספק", qty: 40 } })).place, live(member("4", { ext: { partner: "ספק", qty: 40 } })).qty], ["supplier", 40]);
  assert.equal(live(member("5", { station: "ship" })).place, "ship");
  assert.equal(live(member("6", { status: "draft", station: "print" })).place, "release");

  const w = whereNow(
    [member("100/2", { station: "ship", qty: 300 }), member("100/1/1", { qty: 511, unit: "sheets" }), member("100/3", { station: "glue", qty: 200 }), member("100", { status: "done", station: "", qty: 0 }), member("100/1/1", { qty: 511 })],
    { ordered: 1000, produced: 800, shipped: 0 },
  );
  assert.deepEqual(
    w.live.map((p) => [p.woNo, p.place]),
    [
      ["100/1/1", "station"],
      ["100/3", "station"],
      ["100/2", "ship"],
    ],
    "stations first, then waiting to ship; a member listed twice counts once",
  );
  assert.deepEqual(w.done.map((d) => d.woNo), ["100"]);
  assert.deepEqual(w.totals, { ordered: 1000, produced: 800, atStations: { sheets: 511, units: 200 }, waiting: 300, atSupplier: 0, inNotes: 0, shipped: 0 });
});

test("db: a family like 1003353 — the parent finished, /1 split to nothing, /1/1 at the next station: every member returns the live /1/1, with its unit, since and last operator", async () => {
  await plant();
  const jobNo = String(860000 + Math.floor(Math.random() * 90000));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "תקוה - כפר להכשרה", itemCode: "MTA56092", description: "קופסה", qty: 1000, gross: 1000, dueDate: "2026-12-20" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["print", "lam", "glue"] }));
  must(await api.releaseWork([woId]));
  await start(woId, "print");
  const sub = must(await createPallet({ woId, qty: 1000, print: false } as never)).destWoNo;
  assert.equal(sub, `${jobNo}/1`);
  const subId = await idOf(sub);
  await start(subId, "lam");
  const grand = must(await createPallet({ woId: subId, qty: 1000, print: false } as never)).destWoNo;
  assert.equal(grand, `${jobNo}/1/1`);
  const grandId = await idOf(grand);
  await start(grandId, "glue");

  const views = [];
  for (const id of [woId, subId, grandId]) views.push(must(await api.jobWhereNow(id)));
  for (const v of views) {
    assert.deepEqual(
      v.live.map((p) => [p.woNo, p.place, p.center, p.qty, p.unit]),
      [[grand, "station", "glue", 1000, "units"]],
      "the same one live piece from the parent, /1 and /1/1",
    );
    assert.ok(v.live[0]!.since, "since when");
    assert.equal(v.live[0]!.by, "בעלים", "the last operator");
    assert.deepEqual(
      v.done.map((d) => d.woNo),
      [jobNo, sub],
      "the finished parent and the emptied /1 fold into one line",
    );
    assert.equal(v.totals.ordered, 1000);
    assert.deepEqual(v.totals.atStations, { sheets: 0, units: 1000 });
  }
  assert.deepEqual(views[0], views[2], "the parent and the grandchild show exactly the same block");
});

test("db: a combination still whole — its child shows the combination at its station in sheets; the combination itself shows the same", async () => {
  await plant();
  const tag = String(Math.floor(Math.random() * 90000) + 10000);
  const order = async (itemCode: string, qty: number) => {
    const jobNo = String(640000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח איחוד", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-20" })).id;
  };
  const a = await order(`A-${tag}`, 1000);
  const b = await order(`B-${tag}`, 500);
  const combo = must(
    await api.mergeOrders({
      name: "איחוד עכשיו",
      parts: [
        { orderId: a, qty: 1000, ups: 2 },
        { orderId: b, qty: 500, ups: 1 },
      ],
    }),
  );
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die", "glue"] }));
  must(await api.releaseWork([combo.id]));
  const childA = ((await raw(`select child_wo_id from wo_parts where parent_wo_id = $1 and item_code = $2`, [combo.id, `A-${tag}`]))[0] as { child_wo_id: string }).child_wo_id;

  const fromChild = must(await api.jobWhereNow(childA));
  assert.equal(fromChild.live.length, 1, JSON.stringify(fromChild.live));
  assert.deepEqual([fromChild.live[0]!.id, fromChild.live[0]!.place, fromChild.live[0]!.center, fromChild.live[0]!.unit], [combo.id, "station", "print", "sheets"]);
  const fromCombo = must(await api.jobWhereNow(combo.id));
  assert.deepEqual(
    fromCombo.live.map((p) => [p.id, p.center]),
    [[combo.id, "print"]],
    "opened on the combination: the same piece, the children are inside it",
  );
});
