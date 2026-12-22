// שרשרת ביטולים (בעלים 15.11, 192891 משטח 5: "צריך לתת אפשרויות ביטול של מה שצריך לפקע המדוברת").
// משטח שאוחד לתוך משטח אחר, ואחריו יצא משטח: חלון הביטול של המשטח הראשון מראה מה מבטלים קודם, לפי הסדר, גם בפקעות אחרות,
// ואיחוד משטחים עצמו מתבטל מהפקע שאליה אוחד — גם איחוד שנרשם לפני 15.11 (בלי הכמות שלפני בצילום).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import { mergeParts } from "@/lib/mes/api/inquiry";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const state = async (woNo: string) => {
  const w = (await raw(`select id, qty, status from work_orders where wo_no = $1`, [woNo]))[0] as { id: string; qty: number; status: string } | undefined;
  if (!w) return "—";
  const at = (await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [w.id]))[0] as { center_id: string } | undefined;
  return `${w.status}:${Number(w.qty)}:${at?.center_id ?? ""}`;
};
const moveOf = async (woNo: string, kind: string) =>
  (await raw(`select m.id, m.summary from movements m join work_orders w on w.id = m.work_order_id where w.wo_no = $1 and m.kind = $2 and m.undone_at is null order by m.created_at desc limit 1`, [woNo, kind]))[0] as { id: string; summary: string };

async function setup(oldRecord: boolean) {
  const uid = `uc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל שרשרת" }));
  const no = String(640000 + Math.floor(Math.random() * 29999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["print", "glue", "pack"] }));
  must(await api.releaseWork([woId]));
  // שני משטחים מההדפסה להדבקה: /1 300, /2 100
  for (const qty of [300, 100]) must(await pallet.createPallet({ woId, qty, print: false }));
  const m1 = (await raw(`select id from work_orders where wo_no = $1`, [`${no}/1`]))[0] as { id: string };
  const m2 = (await raw(`select id from work_orders where wo_no = $1`, [`${no}/2`]))[0] as { id: string };
  // בהדבקה /2 אוחד לתוך /1, ומ־/1 יצא משטח לאריזה
  must(await pallet.mergePallets({ woId: m1.id, from: [m2.id] }));
  assert.equal(await state(`${no}/1`), "released:400:glue");
  assert.equal(await state(`${no}/2`), "done:0:");
  if (oldRecord) {
    // כמו שנרשם לפני 15.11: בצילומים אין כמות, ובאיחוד אין רשימת משטחים
    await raw(`update movements set snapshot = ((snapshot::jsonb) - 'merged' - 'qty' - 'grossQty')::text where kind = 'merge' and work_order_id in ($1, $2)`, [m1.id, m2.id]);
  }
  must(await pallet.createPallet({ woId: m1.id, qty: 400, print: false }));
  assert.equal(await state(`${no}/1/1`), "released:400:pack");
  return { no, woId };
}

for (const oldRecord of [false, true]) {
  test(`undo chain${oldRecord ? " (merge recorded before 15.11)" : ""}: the second print pallet merged at glue into /1, then /1 made a pallet — undoing the print pallet lists, in order, the pallet of /1 and the merge in /1; each undoes in turn, the merge gives /2 back its 100 at glue, and then the print pallet undoes`, async () => {
    const { no, woId } = await setup(oldRecord);
    const second = (await raw(`select id from movements where work_order_id = $1 and kind = 'pallet' order by created_at desc limit 1`, [woId]))[0] as { id: string };

    const blocked = must(await api.previewUndo(second.id as never));
    assert.match(blocked.block, /התחילה לעבוד/);
    assert.deepEqual(
      blocked.chain?.map((c) => [c.woNo, c.label, Boolean(c.block)]),
      [
        [`${no}/1`, "משטח", false],
        [`${no}/1`, "איחוד משטח", false],
      ],
      "what to undo first, in order, in the job where it is",
    );

    // התנועה של /2 עצמה ("אוחד לתוך") מפנה לאיחוד ב־/1
    const away = must(await api.previewUndo((await moveOf(`${no}/2`, "merge")).id as never));
    assert.match(away.block, new RegExp(`אוחד לתוך ${no}/1`));
    assert.equal(away.chain?.at(-1)?.label, "איחוד משטח");

    // 1: המשטח של /1
    must(await api.undoMovement({ id: blocked.chain![0]!.moveId, reason: "בדיקה" } as never));
    assert.equal(await state(`${no}/1/1`), "—");
    const next = must(await api.previewUndo(second.id as never));
    assert.deepEqual(next.chain?.map((c) => c.label), ["איחוד משטח"]);

    // 2: האיחוד ב־/1 — הוא עצמו מתבטל עכשיו, ומראה מה חוזר
    const merge = must(await api.previewUndo(next.chain![0]!.moveId as never));
    assert.equal(merge.block, "");
    assert.ok(merge.effects.some((e) => e.includes(`${no}/2 חוזר לתחנה עם 100`)), merge.effects.join(" | "));
    must(await api.undoMovement({ id: next.chain![0]!.moveId, reason: "בדיקה" } as never));
    assert.equal(await state(`${no}/1`), "released:300:glue");
    assert.equal(await state(`${no}/2`), "released:100:glue");
    const back = (await raw(`select summary from movements m join work_orders w on w.id = m.work_order_id where w.wo_no = $1 and m.kind = 'undo'`, [`${no}/2`]))[0] as { summary: string };
    assert.match(back.summary, new RegExp(`100 חזרו מ־${no}/1`));

    // 3: המשטח מההדפסה עצמו
    const free = must(await api.previewUndo(second.id as never));
    assert.equal(free.block, "");
    must(await api.undoMovement({ id: second.id, reason: "בדיקה" } as never));
    assert.equal(await state(`${no}/2`), "—");
    assert.equal(await state(no), "released:700:print");
  });
}

test("a stuck step ends the chain with its reason and no undo button: the pallet of /1 went out on a delivery scan", async () => {
  const { no, woId } = await setup(false);
  const kid = (await raw(`select id, plant_id from work_orders where wo_no = $1`, [`${no}/1/1`]))[0] as { id: string; plant_id: string };
  await raw(`insert into ship_scans (id, plant_id, user_id) values ($1, $2, $3)`, [`sc-${kid.id}`, kid.plant_id, "u"]);
  await raw(`insert into ship_scan_pallets (wo_id, scan_id, plant_id) values ($1, $2, $3)`, [kid.id, `sc-${kid.id}`, kid.plant_id]);
  const second = (await raw(`select id from movements where work_order_id = $1 and kind = 'pallet' order by created_at desc limit 1`, [woId]))[0] as { id: string };
  const blocked = must(await api.previewUndo(second.id as never));
  assert.match(blocked.chain![0]!.block ?? "", /נסרקה/);
});

// בעלים 15.11, 192891: "לא עובד כמו שצריך. ביטול יבטל את כל הפיצול" — /5 אוחד עם /3 ו־/4 לתוך /1, ומבטלים רק אותו
for (const oldRecord of [false, true]) {
  test(`taking one pallet out of a merge${oldRecord ? " (merge recorded before 15.11)" : ""}: /2 and /3 merged into /1; undoing the print pallet of /3 offers 'הוצאה מאיחוד' of /3 only — /1 drops its 2,700 (real sizes: the comma in 2,700 cut it to 700 on 192891), /3 is back at glue, /2 stays merged; then the pallet undoes, and the whole merge can still be undone later`, async () => {
    const uid = `um-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
    asUser(uid);
    must(await api.bootstrap({ plantName: "מפעל הוצאה מאיחוד" }));
    const no = String(610000 + Math.floor(Math.random() * 29999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 10000, gross: 10000, dueDate: "2026-12-01" }));
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 10000, gross: 10000 }));
    must(await api.saveRoute({ woId, centers: ["print", "glue", "pack"] }));
    must(await api.releaseWork([woId]));
    for (const qty of [3000, 1000, 2700]) must(await pallet.createPallet({ woId, qty, print: false }));
    const id = async (n: number) => ((await raw(`select id from work_orders where wo_no = $1`, [`${no}/${n}`]))[0] as { id: string }).id;
    const [m1, m2, m3] = [await id(1), await id(2), await id(3)];
    must(await pallet.mergePallets({ woId: m1, from: [m2, m3] }));
    assert.equal(await state(`${no}/1`), "released:6700:glue");
    if (oldRecord) {
      await raw(`update movements set snapshot = ((snapshot::jsonb) - 'merged' - 'qty' - 'grossQty')::text where kind = 'merge' and work_order_id in ($1, $2, $3)`, [m1, m2, m3]);
    }
    const third = (await raw(`select id from movements where work_order_id = $1 and kind = 'pallet' order by created_at desc limit 1`, [woId]))[0] as { id: string };

    const blocked = must(await api.previewUndo(third.id as never));
    assert.equal(blocked.chain?.length, 1, JSON.stringify(blocked.chain));
    const step = blocked.chain![0]!;
    assert.equal(step.label, "הוצאה מאיחוד");
    assert.deepEqual([step.woNo, step.unmerge?.woNo, step.unmerge?.take], [`${no}/1`, `${no}/3`, 2700]);

    const preview = must(await api.previewUnmerge({ moveId: step.moveId, woId: step.unmerge!.woId } as never));
    assert.equal(preview.block, "");
    assert.ok(preview.effects.some((e) => e.includes("6,700 → 4,000")), preview.effects.join(" | "));
    assert.ok(preview.effects.some((e) => e.includes(`נשארים מאוחדים ב־${no}/1: ${no}/2`)), preview.effects.join(" | "));
    assert.equal((await api.unmergePallet({ moveId: step.moveId, woId: step.unmerge!.woId, reason: "" } as never)).ok, false, "a reason is required");
    must(await api.unmergePallet({ moveId: step.moveId, woId: step.unmerge!.woId, reason: "בדיקה" } as never));
    assert.equal(await state(`${no}/1`), "released:4000:glue");
    assert.equal(await state(`${no}/3`), "released:2700:glue");
    assert.equal(await state(`${no}/2`), "done:0:", "the other pallet stays merged");
    assert.equal((await api.unmergePallet({ moveId: step.moveId, woId: step.unmerge!.woId, reason: "בדיקה" } as never)).ok, false, "not twice");

    // המשטח מההדפסה עצמו מתבטל עכשיו
    assert.equal(must(await api.previewUndo(third.id as never)).block, "");
    must(await api.undoMovement({ id: third.id, reason: "בדיקה" } as never));
    assert.equal(await state(`${no}/3`), "—");
    assert.equal(await state(no), "released:6000:print");

    // והאיחוד כולו עדיין מתבטל: /1 חוזר ל־300 ו־/2 ל־100
    const merge = await moveOf(`${no}/1`, "merge");
    assert.equal(must(await api.previewUndo(merge.id as never)).block, "");
    must(await api.undoMovement({ id: merge.id, reason: "בדיקה" } as never));
    assert.equal(await state(`${no}/1`), "released:3000:glue");
    assert.equal(await state(`${no}/2`), "released:1000:glue");
  });
}

test("reading a merge summary: numbers with a thousands comma stay whole (192891, 15.11: '2,700' was read as 700)", () => {
  assert.deepEqual(mergeParts("איחוד משטחים בהדבקה: 15,000 מ־192891/3, 15,000 מ־192891/4, 2,700 מ־192891/5 · 15,000 → 47,700"), [
    { take: 15000, woNo: "192891/3" },
    { take: 15000, woNo: "192891/4" },
    { take: 2700, woNo: "192891/5" },
  ]);
  assert.deepEqual(mergeParts("איחוד משטחים בהדבקה: 1,234,567 מ־1/2"), [{ take: 1234567, woNo: "1/2" }]);
});

test("migration 0196: 192891/5 back to 2,700 and 192891/1 down to 45,000 after the unmerge read 700; only the exact state, once", async () => {
  const uid = `m96-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל 192891" }));
  const no = "192891";
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: "IT-192891", description: "מוצר", qty: 62500, gross: 62500, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 62500, gross: 62500 }));
  must(await api.saveRoute({ woId, centers: ["print", "glue", "pack"] }));
  must(await api.releaseWork([woId]));
  for (const qty of [15000, 15000, 15000, 15000, 2700]) must(await pallet.createPallet({ woId, qty, print: false }));
  const id = async (n: number) => ((await raw(`select id from work_orders where wo_no = $1`, [`${no}/${n}`]))[0] as { id: string }).id;
  const [one, five] = [await id(1), await id(5)];
  must(await pallet.mergePallets({ woId: one, from: [await id(3), await id(4), five] }));
  const merge = await moveOf(`${no}/1`, "merge");
  must(await api.unmergePallet({ moveId: merge.id, woId: five, reason: "ביטול עובד" } as never));
  // המצב שנוצר באתר: 700 ב־/5, 47,000 ב־/1, ובתנועות 700
  await raw(`update work_orders set qty = 700, gross_qty = 700 where id = $1`, [five]);
  await raw(`update work_orders set qty = 47000 where id = $1`, [one]);
  await raw(`update movements set summary = replace(summary, '2,700 חזרו', '700 חזרו') where work_order_id = $1 and kind = 'undo'`, [five]);
  await raw(`update movements set summary = replace(replace(summary, '2,700 של', '700 של'), '47,700 → 45,000', '47,700 → 47,000') where work_order_id = $1 and kind = 'unmerge'`, [one]);

  const file = fileURLToPath(new URL("../../migrations/0196_job_192891_unmerge_2700.sql", import.meta.url));
  await raw(`update work_orders set qty = 701 where id = $1`, [five]);
  await raw(readFileSync(file, "utf8"));
  assert.equal(await state(`${no}/1`), "released:47000:glue", "not as checked: left alone");
  await raw(`update work_orders set qty = 700 where id = $1`, [five]);

  await raw(readFileSync(file, "utf8"));
  assert.equal(await state(`${no}/5`), "released:2700:glue");
  assert.equal(await state(`${no}/1`), "released:45000:glue");
  assert.match((await raw(`select summary from movements where work_order_id = $1 and kind = 'unmerge'`, [one]))[0]!.summary as string, /2,700 של 192891\/5 חזרו אליה · 47,700 → 45,000 · .*תוקן 15\.11/);
  assert.match((await raw(`select summary from movements where work_order_id = $1 and kind = 'undo'`, [five]))[0]!.summary as string, /^ביטול איחוד: 2,700 חזרו/);
  // עכשיו משטח 5 מתבטל: המאזן נסגר
  const fifth = (await raw(`select id from movements where work_order_id = $1 and kind = 'pallet' order by created_at desc limit 1`, [woId]))[0] as { id: string };
  assert.equal(must(await api.previewUndo(fifth.id as never)).block, "");
  // running again changes nothing
  await raw(readFileSync(file, "utf8"));
  assert.equal(await state(`${no}/5`), "released:2700:glue");
  assert.equal(await state(`${no}/1`), "released:45000:glue");
});

// 192891, 15.11 13:58: כל המשטחים הוצאו מהאיחוד אחד אחד, ואז משטח 1 — האיחוד שנשאר ב־/1 חוזר למצב שלפניו
for (const oldRecord of [false, true]) {
  test(`every pallet taken out of a merge, one by one${oldRecord ? " (merge recorded before 15.11)" : ""}: then undoing the first pallet lists the merge in /1, which undoes back to /1 before it, and the first pallet undoes too`, async () => {
    const uid = `ua-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
    asUser(uid);
    must(await api.bootstrap({ plantName: "מפעל כל האיחוד" }));
    const no = String(580000 + Math.floor(Math.random() * 29999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 10000, gross: 10000, dueDate: "2026-12-01" }));
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 10000, gross: 10000 }));
    must(await api.saveRoute({ woId, centers: ["print", "glue", "pack"] }));
    must(await api.releaseWork([woId]));
    for (const qty of [3000, 1500, 2700]) must(await pallet.createPallet({ woId, qty, print: false }));
    const id = async (n: number) => ((await raw(`select id from work_orders where wo_no = $1`, [`${no}/${n}`]))[0] as { id: string }).id;
    const [m1, m2, m3] = [await id(1), await id(2), await id(3)];
    must(await pallet.mergePallets({ woId: m1, from: [m2, m3] }));
    if (oldRecord) {
      await raw(`update movements set snapshot = ((snapshot::jsonb) - 'merged' - 'qty' - 'grossQty')::text where kind = 'merge' and work_order_id in ($1, $2, $3)`, [m1, m2, m3]);
    }
    const lastPallet = async () => (await raw(`select id from movements where work_order_id = $1 and kind = 'pallet' and undone_at is null order by created_at desc limit 1`, [woId]))[0] as { id: string };
    // /3 ואז /2: הוצאה מאיחוד, ואז המשטח עצמו
    for (const n of [3, 2]) {
      const p = await lastPallet();
      const step = must(await api.previewUndo(p.id as never)).chain![0]!;
      assert.equal(step.unmerge?.woNo, `${no}/${n}`);
      must(await api.unmergePallet({ moveId: step.moveId, woId: step.unmerge!.woId, reason: "בדיקה" } as never));
      must(await api.undoMovement({ id: p.id, reason: "בדיקה" } as never));
    }
    assert.equal(await state(`${no}/1`), "released:3000:glue");
    // משטח 1: האיחוד שנשאר ב־/1 מתבטל (כל משטחיו כבר יצאו), ואחריו המשטח
    const first = await lastPallet();
    const blocked = must(await api.previewUndo(first.id as never));
    assert.deepEqual(blocked.chain?.map((c) => [c.label, c.block ?? ""]), [["איחוד משטח", ""]], JSON.stringify(blocked.chain));
    must(await api.undoMovement({ id: blocked.chain![0]!.moveId, reason: "בדיקה" } as never));
    assert.equal(await state(`${no}/1`), "released:3000:glue");
    assert.equal(must(await api.previewUndo(first.id as never)).block, "");
    must(await api.undoMovement({ id: first.id, reason: "בדיקה" } as never));
    assert.equal(await state(`${no}/1`), "—");
    assert.equal(await state(no), "released:10000:print");
  });
}
