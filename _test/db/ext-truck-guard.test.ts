// ספק חיצוני P4: לפני שמיגרציה 0303 הועלתה (ext_shipments, partners.ship_*) הסידור, הטלפון, השבוע ו־/ship עובדים כרגיל — אף מסך לא מחזיר 500.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { resetShipSchemaCache, shipmentNotes, setPartnerShipCore } from "@/lib/mes/api/ext-shipments";
import { loadMember } from "@/lib/mes/api/core";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("without ext_shipments and partners.ship_*: the day plan, the driver's plan, the week plan and the shipments list answer as before; planning a supplier shipment says it is not available", async () => {
  const owner = `tg-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל לפני 0303" })).plantId;
  const added = must(await api.addDriverDevice({ name: "משאית" } as never)) as { pairCode: string };
  const token = ((await (await handleDriverApp(new Request("http://x/api/driver/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: added.pairCode }) }), "pair")).json()) as { token: string }).token;
  const deviceId = ((await raw(`select id from driver_devices where plant_id = $1 limit 1`, [plantId]))[0] as { id: string }).id;
  // the schema before 0303
  await raw(`alter table ext_allocations drop constraint if exists ext_allocations_shipment_fk`);
  await raw(`drop table ext_shipments`);
  await raw(`alter table partners drop column ship_address, drop column ship_city, drop column lat, drop column lng`);
  resetShipSchemaCache();

  const day = israelYmd();
  assert.deepEqual(await shipmentNotes(await getSql(), plantId, day, deviceId), []);
  must(await api.dayPlanView({ day } as never));
  must(await api.weekPlanView({ from: day } as never));
  assert.deepEqual(must(await api.listExtShipments({ day } as never)).shipments, []);
  const res = await handleDriverApp(new Request("http://x/api/driver/plan", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: "{}" }), "plan");
  assert.equal(res.status, 200);
  const prod = (await loadMember(owner))!;
  const planned = await api.planExtShipment({ partnerId: "x", day, deviceId, allocationIds: ["y"] } as never);
  assert.equal(planned.ok, false);
  await assert.rejects(setPartnerShipCore(prod, { partnerId: "x", address: "א", city: "ב" }), /לא זמינה/);
});
