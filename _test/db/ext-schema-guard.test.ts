// ספק חיצוני: לפני שמיגרציה 0300 הועלתה (או אם היא חסרה) שום מסך לא נשבר — התור, /ship, דף הבית והשלבים עובדים בלי עמודת outsource ובלי ext_*.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { ensureExtRoutes, extAwaiting, extReturnScan, extStats, listExtSectionCore, outsourceCenters, resetExtSchemaCache } from "@/lib/mes/api/ext-route";
import { stockByOrder } from "@/lib/mes/api/stock";
import { loadMember } from "@/lib/mes/api/core";
import { plantStages } from "@/lib/mes/plant-stages";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("without the outsource column and the ext_* tables: stages load, queues and /ship work, the ext branch is skipped", async () => {
  const owner = `eg-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל ישן" })).plantId;
  const stage = must(await api.createStage({ name: "ספק חיצוני", column: 1 })).id;
  // the schema as it is before 0300
  await raw(`drop table ext_events`);
  await raw(`drop table ext_allocations`);
  await raw(`drop table ext_routes`);
  await raw(`alter table plant_stages drop column outsource`);
  resetExtSchemaCache();

  const stages = await plantStages(plantId);
  assert.ok(stages.some((s) => s.id === stage), "stages still load");
  assert.equal(stages.every((s) => s.outsource === false), true);
  const sql = await getSql();
  assert.deepEqual(await outsourceCenters(sql, plantId), []);
  await ensureExtRoutes(sql, plantId);
  assert.deepEqual(await listExtSectionCore(sql, plantId), { rows: [], pending: 0, routed: 0 });
  assert.equal((await extStats(sql, plantId)).enabled, false);
  assert.ok(must(await api.listQueue(stage)).length === 0, "the queue loads");
  assert.deepEqual(must(await api.extSummary()), { enabled: false, pending: 0, routed: 0 });
  assert.ok(must(await api.roleHome()).length > 0, "the home loads");
  // the supplier side and the warehouse scan: no SQL error from the missing tables
  await raw(`insert into partners (id, plant_id, name, role) values ('gp-1', $1, 'ספק', 'supplier')`, [plantId]);
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ('gm-1', $1, 'pack', 'מכונת ספק', 'gp-1')`, [plantId]);
  const sup = `eg-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'ספק', $2, true)`, [sup, `${sup}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, 'ספק', 'operator', '', 'gp-1')`, [sup, plantId]);
  await raw(`insert into machine_grants (user_id, machine_id) values ($1, 'gm-1')`, [sup]);
  asUser(sup);
  assert.deepEqual(must(await api.listQueue("pack")), []);
  const { assertPartnerWo, loadMember, PARTNER_JOB } = await import("@/lib/mes/api/core");
  await assert.rejects(assertPartnerWo((await loadMember(sup))!, "nope"), new RegExp(PARTNER_JOB));
  asUser(owner);
  const jobNo = "671001";
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: "PO-G", customer: "לקוח", itemCode: "IT-G", description: "קופסה", qty: 100, gross: 100, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const scanned = (await api.scanPallet({ code: jobNo, samePlace: false } as never)) as R<unknown>;
  assert.doesNotMatch(scanned.ok ? "" : scanned.error, /ext_|outsource|relation|column/, "the scan answers like before, never a schema error");
  // stock, the return scan and the awaiting list skip the supplier branch
  const stock = await stockByOrder(plantId, [orderId], sql);
  assert.equal(stock.get(orderId)?.atSupplier, 0);
  assert.deepEqual(await extAwaiting(sql, plantId), []);
  assert.equal(await extReturnScan((await loadMember(owner))!, { id: woId, wo_no: jobNo, qty: 100 }), null);
});
