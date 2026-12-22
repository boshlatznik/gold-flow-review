// אריזת מאסטר לפי DOT ונייר: אותה אריזה בהדבקה ובאריזה, בקשת לקוח לא משנה את ברירת המחדל, סטייה נעצרת.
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

test("master packing: same DOT and paper get the same packing at glue and at pack; a customer request stays on its job; a deviation stops and asks", async () => {
  const uid = `mp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל אריזת מאסטר" }));
  const paper = { material: "דופלקס גב לבן", gsm: "350" };
  const job = async (pack: object, customer = "לקוח א") => {
    const no = String(730000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
    await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ die: { dot: "MP-9" }, paper, pack })]);
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId, centers: ["glue", "pack"] }));
    must(await api.releaseWork([woId]));
    return { no, woId };
  };
  const run = async (woId: string, machine: string) => {
    must(await api.startSetup({ woId, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(woId));
    must(await api.finishStep({ woId }));
  };
  const first = await job({ perCarton: "500", cartonsPerPallet: "40", marking: "חץ למעלה" });
  // שתי פקעות מאותו DOT ואותו נייר — השנייה בלי אריזה: מקבלת את אותה אריזה, גם בהדבקה וגם באריזה
  const second = await job({}, "לקוח ב");
  let view = must(await api.getStation(second.woId));
  assert.deepEqual([view.pack?.state, view.pack?.proposed, view.pack?.current, view.pack?.fromWoNo], ["match", true, { perCarton: "500", cartonsPerPallet: "40", marking: "חץ למעלה" }, first.no]);
  await run(second.woId, "glue");
  view = must(await api.getStation(second.woId));
  assert.equal(view.wo.steps.find((s) => s.status === "active")?.centerId, "pack");
  assert.deepEqual([view.pack?.state, view.pack?.current.perCarton], ["match", "500"], "the same packing at the pack station");
  await run(second.woId, "pack");

  // בקשת לקוח שונה (קרטונים במשטח — לפי DOT ונייר): נעצרת בהדבקה, נרשמת על הפקע, וברירת המחדל לא משתנה.
  // יח׳ בקרטון וסוג הקרטון — לפי DOT בלבד (dot-defaults.test.ts)
  const asked = await job({ perCarton: "500", cartonsPerPallet: "60", marking: "חץ למעלה" });
  view = must(await api.getStation(asked.woId));
  assert.equal(view.pack?.state, "deviation");
  fails(await api.startSetup({ woId: asked.woId, machineId: `${p.plantId}-glue` }), /טעות.*בקשת לקוח/);
  const req = must(await api.resolvePack({ woId: asked.woId, choice: "request", note: "לקוח ביקש קרטון קטן" }));
  assert.deepEqual([req.state, req.request, req.current.cartonsPerPallet], ["request", "לקוח ביקש קרטון קטן", "60"]);
  await run(asked.woId, "glue");
  view = must(await api.getStation(asked.woId));
  assert.equal(view.pack?.state, "request", "the request holds at the pack station too");
  await run(asked.woId, "pack");
  // פקע חדשה אחרי הבקשה: עדיין אריזת ה־DOT (500/40), לא של הבקשה
  const after = await job({});
  view = must(await api.getStation(after.woId));
  assert.deepEqual([view.pack?.current.perCarton, view.pack?.current.cartonsPerPallet], ["500", "40"]);

  // סטייה שהייתה טעות: חוזרת לאריזת ה־DOT, נרשמת בתנועות
  const wrong = await job({ perCarton: "500", cartonsPerPallet: "30", marking: "חץ למעלה" });
  fails(await api.startSetup({ woId: wrong.woId, machineId: `${p.plantId}-glue` }), /אריזת המאסטר שונה/);
  const fixed = must(await api.resolvePack({ woId: wrong.woId, choice: "mistake", note: "" }));
  assert.deepEqual([fixed.state, fixed.current.cartonsPerPallet], ["match", "40"]);
  must(await api.startSetup({ woId: wrong.woId, machineId: `${p.plantId}-glue` }));
  assert.ok(must(await api.getInquiry(wrong.woId)).movements.some((m) => /הסטייה הייתה טעות/.test(m.summary)));

  // נייר אחר — לא אותה צורה: אין אריזה להציע
  const no = String(740000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ die: { dot: "MP-9" }, paper: { material: "בריסטול", gsm: "300" }, pack: {} })]);
  const { id: other } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId: other, centers: ["glue", "pack"] }));
  must(await api.releaseWork([other]));
  assert.equal(must(await api.getStation(other)).pack?.state, "first");
});
