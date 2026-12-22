// חיפוש אוטומטי במחסן המבלטים להוראות השטאנץ (245454: "דגניה 861498" — המבלט MTA134577 חתך את "דגניה 8614981").
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("245454 (P.S. — דגניה 861498): the die store is searched by itself — MTA134577 that cut 'דגניה 8614981' (8Z03011002) comes first with why, its details, and 'no location' when none is recorded; a die of the same item in the old list is found too; a chosen DOT shows its store details", async () => {
  const uid = `ds-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חיפוש מבלט" }));
  const order = async (itemCode: string, description: string, dot = "") => {
    const jobNo = String(710000 + Math.floor(Math.random() * 99999));
    const { id } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח לה הצפון בע\"מ", itemCode, description, qty: 2500, gross: 2500, dueDate: "2026-11-10" }));
    if (dot) await raw(`update orders set center_traits = $2 where id = $1`, [id, JSON.stringify({ die: { dot, knife: "920/705" } })]);
    const { id: woId } = must(await api.advanceOrder({ orderId: id, qty: 2500, gross: 2500 }));
    return woId;
  };
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location, strip, knife) values ($1, $2, 'MTA134577', 'MTA134577', 'stock', '', 'לא', '920/705')`, [crypto.randomUUID(), p.plantId]);
  await order("8Z03011002", "דגניה 8614981", "MTA134577");
  // מהישנה: מבלט אחר שחתך את אותו מק״ט, עם מיקום
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, 'DOT120001', '120001', 'stock', 'B · אולם הדבקה')`, [crypto.randomUUID(), p.plantId]);
  await raw(`insert into die_legacy_uses (plant_id, dot_key, poid, customer, item_code, used_on, qty) values ($1, '120001', '150001', 'פ.ש.', '8Z01937001', '2025-04-01', 1000)`, [p.plantId]);
  // מבלט שנזרק — לא מוצע
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, 'DOT120002', '120002', 'scrapped', 'X')`, [crypto.randomUUID(), p.plantId]);
  await raw(`insert into die_legacy_uses (plant_id, dot_key, poid, customer, item_code, used_on, qty) values ($1, '120002', '150002', 'פ.ש.', '8Z01937001', '2025-05-01', 1000)`, [p.plantId]);

  const woId = await order("8Z01937001", "דגניה 861498");
  const { current, matches } = must(await api.suggestJobDies({ woId, dot: "" }));
  assert.equal(current, null);
  assert.deepEqual(matches.map((m) => m.dot).sort(), ["120001", "MTA134577"], "both found, the scrapped one is not offered");
  const mta = matches.find((m) => m.dot === "MTA134577")!;
  assert.match(mta.why, /861498 מהתיאור/);
  assert.equal(mta.location, "", "no location recorded — the screen says so");
  assert.equal(mta.statusLabel, "במלאי");
  assert.equal(mta.knife, "920/705");
  assert.equal(mta.lastJob, "8Z03011002 דגניה 8614981");
  assert.equal(mta.jobs, 1);
  const old = matches.find((m) => m.dot === "120001")!;
  assert.match(old.why, /אותו מק״ט בישנה/);
  assert.equal(old.location, "B · אולם הדבקה");
  assert.equal(old.lastUsed, "2025-04-01");
  assert.equal(matches[0]!.dot, "120001", "the same item ranks above a number from the description");

  const chosen = must(await api.suggestJobDies({ woId, dot: "134577" }));
  assert.equal(chosen.current?.dot, "MTA134577", "a DOT typed without the letters is the same die — its store details");
  assert.equal(must(await api.suggestJobDies({ woId, dot: "999999" })).current, null, "not in the store");
});
