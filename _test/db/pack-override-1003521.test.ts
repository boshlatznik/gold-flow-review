// בעלים 7.12, 1003521 בהדבקה (DOT 145115): תוויות מיכל הודפסו לפי 400 בקרטון, אחר כך באותה דקה (08:02) נתוני האריזה
// לכל ה־DOT (קרטונים במשטח 12 → 36) ובקשת לקוח לפק״ע הזו בלבד: 450 בקרטון. משטח 4 (5,350, כולו במיכלים) יצא עם
// "יח׳ בקרטון 400 · 13×400 · 1×150". הכלל: בקשת לקוח לפק״ע הזו גוברת בכל מקום — שלט, שחזור שלט, תעודה, סריקה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as box from "@/lib/mes/box-api";
import * as pallet from "@/lib/mes/pallet-api";
import { jobPerCarton } from "@/lib/mes/rules/carton-count";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("a job-only customer packing (450) wins over container labels printed before it (400): the pallet sign, the restored sign, the note and the scan", async () => {
  const uid = `po-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 1003521" }));
  const paper = { material: "דופלקס", gsm: "350" };
  const dotPack = { perCarton: "400", cartonsPerPallet: "12", perLayer: "2" };
  const job = async (qty: number) => {
    const no = String(1003000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: "PO26000104", customer: "חברת לקוח ה (1991)", itemCode: "7290000529424", description: "ירוק IMA20", qty, gross: qty, dueDate: "2026-12-20" }));
    await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ die: { dot: "145115" }, paper, pack: dotPack })]);
    const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
    must(await api.saveRoute({ woId, centers: ["glue", "ship"] }));
    must(await api.releaseWork([woId]));
    return { no, woId, orderId };
  };
  await job(1000); // פקע קודמת של אותו DOT ונייר: אריזת ה־DOT
  const { no, woId } = await job(5400);
  must(await api.startSetup({ woId, machineId: `${p.plantId}-glue` }));
  must(await api.startRun(woId));

  // תוויות המיכל הודפסו לפי 400 (14 תוויות), לפני השינוי
  must(await box.createBoxLabels({ woId, totalQty: 5350, unitsPerBox: 400, spool: false }));
  // 08:02: נתוני אריזה לכל ה־DOT, ואז 450 בקרטון — בקשת לקוח לפק״ע הזו בלבד
  const dotSave = must(await api.savePackData({ woId, values: { cartonsPerPallet: "36", perLayer: "6" }, scope: "dot" }));
  assert.equal(dotSave.ask, null);
  must(await api.savePackData({ woId, values: { perCarton: "450" }, scope: "job" }));
  const req = must(await api.resolvePack({ woId, choice: "request", note: "בקשת לקוח" }));
  assert.deepEqual([req.state, req.current.perCarton, req.current.cartonsPerPallet], ["request", "450", "36"]);

  // 08:03: משטח 4 — 5,350, כולו במיכלים
  const sign = must(await pallet.createPallet({ woId, qty: 5350, print: false }));
  assert.equal(sign.perCarton, 450, "the printed sign: 450 per carton (12 cartons: 11×450 · 1×400), not the 400 of the earlier labels");
  const restored = must(await pallet.listPallets(woId)).find((l) => l.id === sign.id)!;
  assert.equal(restored.perCarton, 450, "שחזור שלט prints 450 too");
  const ship = must(await api.listShipCandidates()).find((c) => c.jobNo === no)!;
  assert.equal(ship.perCarton, 450, "the delivery note's units per carton");
  must(await api.scanPallet({ code: sign.destWoNo } as never));
  const draft = must(await api.getScanDrafts())[0] as { pallets: { woNo: string; perCarton: number }[] };
  assert.equal(draft.pallets.find((x) => x.woNo === sign.destWoNo)?.perCarton, 450, "the scan's units per carton");
  must(await api.cancelScanDraft({} as never));
});

test("jobPerCarton: the last labels decide unless the job has a customer request of its own", () => {
  assert.equal(jobPerCarton(400, JSON.stringify({ pack: { perCarton: "450", customerRequest: "בקשת לקוח" } })), 450);
  assert.equal(jobPerCarton(400, JSON.stringify({ pack: { perCarton: "450" } })), 400, "no request: the labels on the cartons decide, as before");
  assert.equal(jobPerCarton(null, JSON.stringify({ glue: { perCarton: "300 יח׳" } })), 300);
  assert.equal(jobPerCarton(400, JSON.stringify({ pack: { customerRequest: "x" } })), 400, "a request with no units per carton keeps the labels");
  assert.equal(jobPerCarton(0, "not json"), 0);
});
