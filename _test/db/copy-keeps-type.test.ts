// סוג הפקע בהעתקה (בעלים 16.11, 1003490: "קישור של פקע חדשה לפקע קיימת אפילו אם דו צדדי (אבל לא נבחר סוג דו צדדי) תיהיה סוג רגיל").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { typeAfterCopy } from "@/lib/mes/api/copy";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("the job type after a copy: a two-sided source doesn't make a regular job two-sided; a two-sided job stays two-sided; otherwise the source's", () => {
  assert.equal(typeAfterCopy("רגיל", "דו צדדי"), "רגיל");
  assert.equal(typeAfterCopy("", "דו צדדי"), "רגיל");
  assert.equal(typeAfterCopy("דו צדדי", "רגיל"), "דו צדדי");
  assert.equal(typeAfterCopy("רגיל", "רגיל"), "רגיל");
  assert.equal(typeAfterCopy("רגיל", ""), "רגיל");
});

test("1003490: a new job copied from a two-sided job stays regular; migration 0208 fixes the one on live, only as it was", async () => {
  const uid = `ct-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל סוג פקע" }));
  // the source: two-sided, released
  const { id: srcOrder } = must(await api.createOrder({ jobNo: "884100", orderNo: "PO-SRC", customer: "לקוח ו", itemCode: "90030927", description: "אריזות", qty: 400, gross: 400, dueDate: "2026-12-14" }));
  const { id: srcWo } = must(await api.advanceOrder({ orderId: srcOrder, qty: 400, gross: 400 }));
  must(await api.saveRoute({ woId: srcWo, centers: ["print", "die"] }));
  must(await api.releaseWork([srcWo]));
  await raw(`update orders set job_type = 'דו צדדי' where id = $1`, [srcOrder]);
  await raw(`update work_orders set job_type = 'דו צדדי' where id = $1`, [srcWo]);
  // a new regular job copied from it
  const { id: newOrder } = must(await api.createOrder({ jobNo: "884101", orderNo: "PO-NEW", customer: "לקוח ו", itemCode: "90030927", description: "אריזות", qty: 400, gross: 400, dueDate: "2026-12-14" }));
  const { id: newWo } = must(await api.advanceOrder({ orderId: newOrder, qty: 400, gross: 400, sourceWoId: srcWo } as never));
  const typeOf = async (orderId: string, woId: string) => [
    ((await raw(`select job_type from orders where id = $1`, [orderId]))[0] as { job_type: string }).job_type,
    ((await raw(`select job_type from work_orders where id = $1`, [woId]))[0] as { job_type: string }).job_type,
  ];
  assert.deepEqual(await typeOf(newOrder, newWo), ["רגיל", "רגיל"], "not two-sided because the source was");

  // the job on live: made two-sided by the copy before the fix
  await raw(`update orders set job_type = 'דו צדדי' where id = $1`, [newOrder]);
  await raw(`update work_orders set job_type = 'דו צדדי', status = 'draft' where id = $1`, [newWo]);
  const file = readFileSync(fileURLToPath(new URL("../../migrations/0208_job_1003490_regular.sql", import.meta.url)), "utf8");
  for (const part of file.split(/;\s*\n/).map((x) => x.replace(/^--.*$/gm, "").trim()).filter(Boolean)) await raw(part);
  assert.deepEqual(await typeOf(newOrder, newWo), ["דו צדדי", "דו צדדי"], "another job number: untouched");
  await raw(`update work_orders set wo_no = '1003490' where id = $1`, [newWo]);
  for (const part of file.split(/;\s*\n/).map((x) => x.replace(/^--.*$/gm, "").trim()).filter(Boolean)) await raw(part);
  assert.deepEqual(await typeOf(newOrder, newWo), ["רגיל", "רגיל"]);
  assert.deepEqual(await typeOf(srcOrder, srcWo), ["דו צדדי", "דו צדדי"], "the source stays two-sided");
});
