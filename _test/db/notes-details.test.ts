// (1) הערה לתחנה נכנסת ל"הערות מיוחדות" של אותה תחנה (משתמש, 18.10.2026: "כל ההערות בכל הפקעות היו אמורים להיכנס להערות").
// (2) "פרטים" לא נדרסים בהעתקה מפקע (245493 קיבלה "זניט 215 גרם · ממסך פתיחת הפקע בישנה…" — ובישנה לא רשום כלום).
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { jobInstructions } from "@/lib/mes/traits-api";
import { absorbStationNotes } from "@/lib/mes/rules/station-notes";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function plant() {
  const uid = `nd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל הערות" }));
}
async function job(o: { traits?: object; notes?: object[]; details?: string; spec?: object; centers?: string[]; status?: string; item?: string }) {
  const no = String(246000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח ד", itemCode: o.item ?? "50038", description: "מחיצה ל- 12 סופגניות", qty: 2000, gross: 2000, dueDate: "2026-11-01" }));
  await raw(`update orders set center_traits = $2, station_notes = $3, details = $4, spec = $5 where id = $1`, [orderId, JSON.stringify(o.traits ?? {}), JSON.stringify(o.notes ?? []), o.details ?? "", JSON.stringify(o.spec ?? {})]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 2000, gross: 2000 }));
  must(await api.saveRoute({ woId, centers: o.centers ?? ["print", "pack"] }));
  if (o.status) await raw(`update work_orders set status = $2 where id = $1`, [woId, o.status]);
  return { no, woId, orderId };
}

test("station notes go into that station's 'הערות מיוחדות' (once, appended to what is there), and the strip above the fields empties", async () => {
  assert.deepEqual(absorbStationNotes({ pack: { note: "קרטון חום" } }, [{ centerId: "pack", text: "לארוז את כל החלקים באותה הכמות בחבילה" }, { centerId: "print", text: "לכה מט" }]).traits, {
    pack: { note: "קרטון חום\nלארוז את כל החלקים באותה הכמות בחבילה" },
    print: { note: "לכה מט" },
  });
  assert.equal(absorbStationNotes({ pack: { note: "לארוז הכל" } }, [{ centerId: "pack", text: "לארוז הכל" }]).changed, false, "not twice");
  await plant();
  const j = await job({ notes: [{ centerId: "pack", text: "לארוז את כל החלקים באותה הכמות בחבילה - את החוצצים לבצע במכונת החוצצים" }] });
  const v = must(await jobInstructions(j.woId));
  assert.equal(v.values.pack!.note, "לארוז את כל החלקים באותה הכמות בחבילה - את החוצצים לבצע במכונת החוצצים");
  assert.equal(v.notes.pack ?? "", "", "no strip above the fields");
  // פתיחה נוספת — לא נכפל
  const again = must(await jobInstructions(j.woId));
  assert.equal(again.values.pack!.note, v.values.pack!.note);
});

test("migration 0099: every job's station notes move into 'הערות מיוחדות'; details written by a copy into an order from the old system's open screen are cleared", async () => {
  const p = await plant();
  const a = await job({ traits: { pack: { note: "קרטון חום" } }, notes: [{ centerId: "pack", text: "לארוז בחבילות של 100" }, { centerId: "glue", text: "דבק חם" }] });
  const b = await job({ traits: { pack: { note: "לארוז בחבילות של 100" } }, notes: [{ centerId: "pack", text: "לארוז בחבילות של 100" }] });
  const lgoId = `lgo-${p.plantId}-192016`;
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
     values ($1, $2, $3, '26-616054', 'אם.אי.אס', 'A-PM-01516-00', 'Dot138888 - SQA Capillary', 'זניט 215 גרם · ממסך פתיחת הפקע בישנה: פקע 192016', 5000, 1, 5000, 5000, '2026-02-01', 'רגיל', 0, 'x', '{}', '[]')`,
    [lgoId, p.plantId, String(247000 + Math.floor(Math.random() * 9999))],
  );
  const own = await job({ details: "כולל חלון" }); // הזמנה רגילה — הפרטים שלה נשארים
  await execSql(fs.readFileSync("migrations/0099_notes_into_field.sql", "utf8"));
  const read = async (id: string) => (await raw(`select center_traits, station_notes, details from orders where id = $1`, [id]))[0] as any;
  const ra = await read(a.orderId);
  assert.deepEqual(JSON.parse(ra.center_traits), { pack: { note: "קרטון חום\nלארוז בחבילות של 100" }, glue: { note: "דבק חם" } });
  assert.equal(ra.station_notes, "[]");
  assert.deepEqual(JSON.parse((await read(b.orderId)).center_traits), { pack: { note: "לארוז בחבילות של 100" } }, "not twice");
  assert.equal((await read(lgoId)).details, "");
  assert.equal((await read(own.orderId)).details, "כולל חלון");
});

test("copying from a previous job keeps the order's own details (פרטים) — the copied spec is not summarised into them", async () => {
  await plant();
  const prev = await job({ spec: { material: "זניט", gsm: "215", internalNote: "ממסך פתיחת הפקע בישנה: פקע 191000" }, status: "released", item: "A-PM-01516-00" });
  const no = String(248000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: "26-616054", customer: "אם.אי.אס", itemCode: "A-PM-01516-00", description: "Capillary box", qty: 5000, gross: 5000, dueDate: "2026-11-01" }));
  await raw(`update orders set details = '' where id = $1`, [orderId]);
  must(await api.advanceOrder({ orderId, qty: 5000, gross: 5000, sourceWoId: prev.woId }));
  const row = (await raw(`select details, spec from orders where id = $1`, [orderId]))[0] as any;
  assert.equal(row.details, "", "the old system had nothing — still nothing");
  assert.equal(JSON.parse(row.spec).material, "זניט", "the spec itself is copied");
});
