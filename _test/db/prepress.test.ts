// קדם־דפוס: כפתור אחד שמקדם את כל הפקע, והתראות על מבלט חדש, גלופות חדשות לפויל וראש הקמה חדש.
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

test("prepress: one button moves the whole job on; new die, new foil plates and a new erecting head show; a repeat of the same shape does not", async () => {
  const uid = `pp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קדם דפוס" }));
  const item = `IT-${crypto.randomUUID().slice(0, 6)}`;
  const job = async (traits: object) => {
    const no = String(720000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: item, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
    await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify(traits)]);
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId, centers: ["prepress", "print", "foil", "die", "glue"] }));
    must(await api.releaseWork([woId]));
    return woId;
  };
  const first = await job({ die: { dot: "PP-77" }, foil: { type: "זהב", repeat: "לא" }, glue: { type: "הקמה" } });
  let view = must(await api.getStation(first));
  assert.deepEqual(
    [view.prepress?.die?.isNew, view.prepress?.foil?.isNew, view.prepress?.head?.isNew],
    [true, true, true],
    JSON.stringify(view.prepress),
  );
  // אין משטח בקדם־דפוס; כפתור אחד מקדם הכל, בלי מכונה
  fails(await (await import("@/lib/mes/pallet-api")).createPallet({ woId: first, qty: 100, print: false }), /לא יוצרת משטח/);
  const passed = must(await api.passPrepress(first));
  assert.equal(passed.centerId, "print");
  // שלט פקע אוטומטי (15.10): נרשם תמיד — כל הפקע, בלי מספר משטח; בלי מדפסת שילוט — אומרים למה לא הודפס
  assert.equal(passed.sign, null);
  assert.match(passed.signNote, /אין מדפסת שילוט/);
  const jobSigns = (await raw(`select kind, pallet_no, from_center, to_center, dest_wo_id from pallets where source_wo_id = $1`, [first])) as any[];
  assert.deepEqual(jobSigns.map((p) => [p.kind, p.pallet_no, p.from_center, p.to_center, p.dest_wo_id]), [["job", "", "prepress", "print", null]]);
  view = must(await api.getStation(first));
  assert.equal(view.prepress, null, "not at prepress any more");
  fails(await api.passPrepress(first), /לא בקדם/);
  const moves = must(await api.getInquiry(first)).movements;
  assert.ok(moves.some((m) => m.kind === "finish" && /קדם־דפוס הסתיים · קידום אל הדפסה/.test(m.summary)));
  // העבודה הראשונה עוברת הכל: הדפסה, פויל, שטאנץ במבלט PP-77, הדבקה בהקמה. בסיום השטאנץ המבלט חייב מיקום (בעלים 10.11, diePlaceGate)
  const { dotKey } = await import("@/lib/mes/rules/dies");
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, 'PP-77', $3, 'stock', 'מדף 4') on conflict (plant_id, dot_key) do update set location = excluded.location`, [crypto.randomUUID(), p.plantId, dotKey("PP-77")]);
  for (const machine of ["kba", "foil", "bobst", "glue"]) {
    must(await api.startSetup({ woId: first, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(first));
    must(await api.finishStep({ woId: first }));
  }
  // אותה צורה שוב: המבלט, הגלופות (עבודה חוזרת) וראש ההקמה כבר קיימים
  const second = await job({ die: { dot: "pp-77" }, foil: { type: "זהב", repeat: "כן" }, glue: { type: "הקמה" } });
  view = must(await api.getStation(second));
  assert.deepEqual([view.prepress?.die?.isNew, view.prepress?.foil?.isNew, view.prepress?.head?.isNew], [false, false, false], JSON.stringify(view.prepress));
  // בלי DOT: מבלט חדש; בלי פויל / הקמה — אין שורות
  const third = await job({ glue: { type: "ישרה" } });
  view = must(await api.getStation(third));
  assert.deepEqual([view.prepress?.die?.isNew, view.prepress?.die?.reason, view.prepress?.head], [true, "אין DOT לפקע — מבלט חדש", null]);
});

test("prepress tooling: enter a DOT for a new die and put it in stock; foil plates ordered then arrived; erecting head arrived — all logged", async () => {
  const uid = `pt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל כלים בקדם דפוס" }));
  const no = String(780000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ foil: { type: "זהב", repeat: "לא" }, glue: { type: "הקמה" } })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["prepress", "print", "foil", "die", "glue"] }));
  must(await api.releaseWork([woId]));
  let v = must(await api.getStation(woId)).prepress!;
  assert.deepEqual([v.die?.dot, v.foil?.isNew, v.foil?.state, v.head?.isNew], ["", true, "", true]);
  // DOT חדש — נכנס למלאי עם מיקום, ומקושר לפקע
  v = must(await api.prepressTool({ woId, item: "die", action: "stock", dot: "PT-501", location: "Z · אולם הדבקה" }));
  assert.deepEqual([v.die?.dot, v.die?.status], ["PT-501", "stock"]);
  const die = must(await api.listDies({ q: "PT-501" })).rows[0]!;
  assert.deepEqual([die.status, die.location], ["stock", "Z · אולם הדבקה"]);
  // גלופות: הוזמנו ואז הגיעו; ראש הקמה הגיע
  v = must(await api.prepressTool({ woId, item: "foil", action: "ordered", dot: "", location: "" }));
  assert.equal(v.foil?.state, "הוזמנו");
  v = must(await api.prepressTool({ woId, item: "foil", action: "stock", dot: "", location: "" }));
  v = must(await api.prepressTool({ woId, item: "head", action: "stock", dot: "", location: "" }));
  assert.deepEqual([v.foil?.state, v.head?.state], ["במלאי", "במלאי"]);
  const traits = JSON.parse(((await raw(`select center_traits from orders where id = $1`, [orderId]))[0] as any).center_traits);
  assert.deepEqual([traits.foil.blockState, traits.glue.headState, traits.die.dot, traits.die.diePlace], ["במלאי", "במלאי", "PT-501", "Z · אולם הדבקה"]);
  const moves = must(await api.getInquiry(woId)).movements.filter((m) => m.kind === "trait" && /קדם־דפוס/.test(m.summary));
  assert.equal(moves.length, 4);
});

test("prepress has no SETUP: starting one is refused, and an old open SETUP on a prepress step does not show in the queue (the migration closes it)", async () => {
  const uid = `pn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קדם בלי סטאפ" }));
  const no = String(730000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `NS-${no}`, description: "מוצר", qty: 1100, gross: 1100, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1100, gross: 1100 }));
  must(await api.saveRoute({ woId, centers: ["prepress", "print"] }));
  must(await api.releaseWork([woId]));
  fails(await api.startSetup({ woId, machineId: `${p.plantId}-pre` }), /בקדם־דפוס אין SETUP/);
  // SETUP ישן שנשאר פתוח (מלפני השינוי)
  const step = ((await raw(`select id from route_steps where work_order_id = $1 and center_id = 'prepress'`, [woId]))[0] as any).id;
  const runId = crypto.randomUUID();
  await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase) values ($1, $2, $3, $4, $5, $6, 'setup')`, [runId, p.plantId, woId, step, `${p.plantId}-pre`, uid]);
  const row = must(await api.listQueue("prepress")).find((r) => r.id === woId)!;
  assert.equal(row.phase, "", "not shown as SETUP");
  // מה שהמיגרציה עושה
  const fs = await import("node:fs");
  await raw(fs.readFileSync("migrations/0078_prepress_no_setup.sql", "utf8"));
  assert.equal(((await raw(`select phase from runs where id = $1`, [runId]))[0] as any).phase, "cleared");
  // והמעבר בבת אחת עובד
  must(await api.passPrepress(woId));
  assert.equal(((await raw(`select status from route_steps where id = $1`, [step]))[0] as any).status, "done");
});
