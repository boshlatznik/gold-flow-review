// PURCHASING-V2, PR (b) — המסכים: מי פותח את "דרישות וטיוטות" ואת הספקים (גם מנהל הדפוס, בלי מחירים), שהמסכים מתורגמים כולם
// (אנגלית במסך מנהל), ומה הדף מקבל מהשרת: טיוטות וכרטיסים זמניים רק למשרד, ההצעה לחיבור מהקריאה מחשבשבת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import * as v2 from "@/modules/purchasing/api-v2";
import { requireMember } from "@/lib/mes/api/core";
import { canOpen } from "@/lib/mes/rules/roles";
import { enReady } from "@/lib/i18n/screen-lang";
import { he } from "@/lib/i18n/he";
import { en } from "@/lib/i18n/en";
import { th } from "@/lib/i18n/th";
import { hi } from "@/lib/i18n/hi";
import * as rq from "@/modules/purchasing/server/requisitions.server";
import * as sup from "@/modules/purchasing/server/suppliers.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);

test("who opens the new screens: the print manager opens requisitions and suppliers but not the purchasing overview; module off = nobody", () => {
  const on = { modules: ["purchasing"] };
  const print = { role: "manager" as const, roles: ["print" as const], machines: [], ...on };
  const admin = { role: "manager" as const, roles: ["admin" as const], machines: [], ...on };
  const worker = { role: "operator" as const, roles: [], machines: [], ...on };
  assert.equal(canOpen(print as never, "/purchasing/requisitions"), true);
  assert.equal(canOpen(print as never, "/purchasing/suppliers"), true);
  assert.equal(canOpen(print as never, "/purchasing/suppliers/60245"), true);
  assert.equal(canOpen(print as never, "/purchasing"), false, "the overview with prices stays admin / production");
  assert.equal(canOpen(admin as never, "/purchasing/suppliers/card:x"), true);
  assert.equal(canOpen(worker as never, "/purchasing/requisitions"), false);
  assert.equal(canOpen({ ...admin, modules: [] } as never, "/purchasing/suppliers"), false);
});

test("the new screens are fully translated: English on the manager screens, and every new key in he / en / th / hi", () => {
  assert.ok(enReady("/purchasing/requisitions"));
  assert.ok(enReady("/purchasing/suppliers"));
  assert.ok(enReady("/purchasing/suppliers/60245"));
  assert.ok(!enReady("/purchasing"), "the overview is still Hebrew");
  const keys = Object.keys(he).filter((k) => k.startsWith("pv2.") || k.startsWith("jb."));
  assert.ok(keys.length > 150);
  for (const book of [en, th, hi]) for (const k of keys) assert.ok((book.ui as Record<string, string>)[k]?.trim(), `${k} missing`);
  // הסוגריים {x} זהים בכל השפות
  const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
  for (const book of [en, th, hi]) for (const k of keys) assert.equal(vars((book.ui as Record<string, string>)[k]!), vars((he as Record<string, string>)[k]!), k);
});

async function setup() {
  const owner = `ps-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל מסכים" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  const pm = `pm-${crypto.randomUUID().slice(0, 6)}@t.test`;
  must(await api.createOperator({ name: "מנהל דפוס", email: pm, password: "12345678", role: "manager", roles: ["print"] } as never));
  const printMgr = ((await raw(`select id from "user" where email = $1`, [pm]))[0] as { id: string }).id;
  const orderId = crypto.randomUUID();
  const id = crypto.randomUUID();
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec, center_traits)
     values ($1, $2, '777001', 'PO1', 'לקוח', 'IT1', 'מגש', 1000, 1000, 1000, '2026-12-06', $3, '{}', $4)`,
    [orderId, p.plantId, owner, JSON.stringify({ paper: { material: "בריסטול", gsm: "300", sheetSize: "72/102" }, mount: { type: 'ח"צ חום' } })],
  );
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, qty_in_sheets, created_by) values ($1, $2, '777001', $3, 1000, 1000, 'released', true, $4)`, [id, p.plantId, orderId, owner]);
  await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, 'mount', 'pending')`, [crypto.randomUUID(), id]);
  return { p, owner, printMgr, woId: id, sql: await getSql() };
}

test("the requisitions page: the office gets the drafts (jobs per line, checks) and the temporary cards with a link suggestion; the print manager only the requisitions, no supplier", async () => {
  const { p, owner, printMgr, woId, sql } = await setup();
  const m = await requireMember(owner);
  await raw(`insert into material_items (plant_id, item_key, item_name, last_order) values ($1, '71024', 'ח"צ חום E 80×110', '{}'::jsonb)`, [p.plantId]);
  const temp = await sup.createItem(sql, m, { name: 'ח"צ חום E 80×110', unit: "גיליון", family: "board", packQty: null, minQty: null, reorderPoint: null, materialKey: "", itemKey: "", suppliers: [] });
  await rq.raiseRequisitions(sql, p.plantId);
  const r = (await raw(`select id from purchase_requisitions where wo_id = $1`, [woId]))[0] as { id: string };
  await rq.confirmReq(sql, p.plantId, r.id, { id: owner, name: "בעלים" });
  asUser(owner);
  const page = must(await v2.purchaseReqPage());
  assert.equal(page.office, true);
  assert.equal(page.owner, true);
  assert.equal(page.drafts.length, 1);
  assert.deepEqual(page.drafts[0]!.lines[0]!.jobs, ["777001"]);
  assert.ok(page.drafts[0]!.stop.length > 0, "no supplier and no item key: the draft shows what stops it");
  const t = page.temps.find((c) => c.temp === temp.itemKey)!;
  assert.equal(t.suggestion?.real, "71024", "the same name in the read is proposed");
  assert.equal(page.settings.wastePct, 3);
  asUser(printMgr);
  const pm = must(await v2.purchaseReqPage());
  assert.equal(pm.office, false);
  assert.deepEqual([pm.drafts.length, pm.temps.length], [0, 0]);
  assert.ok(pm.reqs.every((x) => x.supplierName === ""));
  assert.match(err(await v2.purchaseReqSettingsSave({ wastePct: 5, escalateHour: 9 } as never)), /לבעלים בלבד/);
  asUser(owner);
  must(await v2.purchaseReqSettingsSave({ wastePct: 5, escalateHour: 9 } as never));
  assert.deepEqual(must(await v2.purchaseReqPage()).settings, { wastePct: 5, escalateHour: 9 });
  assert.match(err(await v2.purchaseReqSettingsSave({ wastePct: 80, escalateHour: 9 } as never)), /בין 0 ל־50/);
});
