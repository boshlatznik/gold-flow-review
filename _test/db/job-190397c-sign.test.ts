// פקע 190397C (בעלים 17.11: "להעביר את זה להדבקה 1600 יח', זה לא סופק ולא היה אצל ספק חיצוני").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { recordJobSign } from "@/lib/mes/pallet-api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("migration 0223 points 190397C's job sign of 12.11 (1,600 from the die) at gluing, not the outside supplier; only that sign, once", async () => {
  const uid = `s9-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 190397C" }));
  const { id: orderId } = must(await api.createOrder({ jobNo: "880397", orderNo: "73/050948", customer: "לקוח ד", itemCode: "52293C", description: "ROYAL משי", qty: 3000, gross: 3000, dueDate: "2026-09-28" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1600, gross: 1600 }));
  await raw(`update work_orders set wo_no = '190397C' where id = $1`, [woId]);
  const sql = await getSql();
  const sign = await recordJobSign(sql, p.plantId, woId, "die", "c-outsource", "דני", "");
  const other = await recordJobSign(sql, p.plantId, woId, "glue", "ship", "שרית", "");
  await raw(`update pallets set created_at = '2026-11-12 15:37:10+00' where id = $1`, [sign.id]);
  const to = async (id: string) => ((await raw(`select to_center from pallets where id = $1`, [id]))[0] as { to_center: string }).to_center;

  const file = readFileSync(fileURLToPath(new URL("../../migrations/0223_job_190397c_sign_to_glue.sql", import.meta.url)), "utf8");
  await raw(`update pallets set qty = 1599 where id = $1`, [sign.id]);
  await raw(file);
  assert.equal(await to(sign.id), "c-outsource", "another quantity: untouched");
  await raw(`update pallets set qty = 1600 where id = $1`, [sign.id]);

  await raw(file);
  assert.deepEqual([await to(sign.id), await to(other.id)], ["glue", "ship"], "only the 12.11 sign moves to gluing");
  const note = (await raw(`select summary, snapshot from movements where id = 'fix-190397c-sign'`))[0] as { summary: string; snapshot: string };
  assert.match(note.summary, /היעד הדבקה ולא ספק חיצוני/);
  assert.equal(JSON.parse(note.snapshot).toCenter, "c-outsource", "the old destination is kept for the way back");

  await raw(file);
  assert.equal(await to(sign.id), "glue", "running again changes nothing");
});
