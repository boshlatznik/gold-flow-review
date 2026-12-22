// הכנות במערכת החדשה לייבוא מהישנה: שכל מה שיובא יופיע בשאילתה, ושום דבר לא ייעלם בעריכה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { saveTraits } from "@/lib/mes/traits-api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function newPlant() {
  const uid = `lp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return { ...must(await api.bootstrap({ plantName: "מפעל ייבוא" })), uid };
}

test("imported history: a 'legacy' movement shows with its worker and time, and cannot be undone", async () => {
  const p = await newPlant();
  const wo = (await raw(`select id from work_orders where plant_id = $1 and wo_no = '241101'`, [p.plantId]))[0] as any;
  // עובד מיובא: בלי אימייל אמיתי ובלי סיסמה
  const worker = `old-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'Jamal', $2, true)`, [worker, `${worker}@workers.nativ.invalid`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, username) values ($1, $2, 'Jamal', 'operator', $3)`, [worker, p.plantId, worker]);
  await raw(
    `insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at)
     values ($1, $2, $3, 'legacy', 'קידום מהדפסה אל שטאנץ · 2,000', $4, '{}', '2023-06-26T12:57:29Z')`,
    [crypto.randomUUID(), p.plantId, wo.id, worker],
  );
  const mv = must(await api.getJobCard(wo.id)).movements.find((m) => m.kind === "legacy")!;
  assert.ok(mv, "imported movement shown in the lookup");
  assert.equal(mv.label, "מהמערכת הישנה");
  assert.equal(mv.actor, "Jamal", "linked to the imported worker");
  assert.equal(mv.canUndo, false);

  // סיסמה ראשונה לעובד מיובא יוצרת לו חשבון כניסה
  must(await api.resetPassword({ userId: worker, password: "12345678" }));
  assert.equal(((await raw(`select count(*)::int as n from "account" where "userId" = $1 and "providerId" = 'credential'`, [worker]))[0] as any).n, 1);
});

test("imported station attribute without a field in the new system shows in the lookup and survives an edit", async () => {
  const p = await newPlant();
  const wo = (await raw(`select w.id, w.order_id from work_orders w where w.plant_id = $1 and w.wo_no = '241101'`, [p.plantId]))[0] as any;
  const steps = (await raw(`select center_id from route_steps where work_order_id = $1`, [wo.id])).map((r: any) => r.center_id);
  const center = steps.includes("print") ? "print" : steps[0];
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ [center]: { "legacy:בדיקת צבע מול דוגמה": "אושר ע״י הלקוח" } }), wo.order_id]);
  const card = must(await api.getJobCard(wo.id));
  const row = card.traits.find((t) => t.centerId === center)!;
  assert.ok(row.filled.some((f) => f.label === "בדיקת צבע מול דוגמה" && f.value === "אושר ע״י הלקוח"), JSON.stringify(row));

  // עריכת המאפיינים בתחנה לא מוחקת את הערך הישן
  if (center === "print") {
    must(await saveTraits({ woId: wo.id, centerId: "print", values: { note: "בדיקה" } }));
    const traits = JSON.parse(((await raw(`select center_traits from orders where id = $1`, [wo.order_id]))[0] as any).center_traits);
    assert.equal(traits.print["legacy:בדיקת צבע מול דוגמה"], "אושר ע״י הלקוח");
    assert.equal(traits.print.note, "בדיקה");
  }
});

test("legacy_map: one row per source record, so a second import does not duplicate", async () => {
  const p = await newPlant();
  await raw(`insert into legacy_map (plant_id, source_table, old_id, new_table, new_id) values ($1, 'tbl_Catalog', 'cat-1', 'items', 'item-1')`, [p.plantId]);
  await assert.rejects(raw(`insert into legacy_map (plant_id, source_table, old_id, new_table, new_id) values ($1, 'tbl_Catalog', 'cat-1', 'items', 'item-2')`, [p.plantId]));
});

test("old work order number ('פקע ישנה'): stored next to the new number, shown on the card, found by search", async () => {
  const p = await newPlant();
  const wo = (await raw(`select id, wo_no from work_orders where plant_id = $1 and wo_no = '241101'`, [p.plantId]))[0] as any;
  await raw(`update work_orders set legacy_no = '38515C' where id = $1`, [wo.id]);
  const card = must(await api.getJobCard(wo.id));
  assert.equal(card.legacyNo, "38515C");
  assert.equal(card.wo.woNo, "241101", "the new number stays as it is");
  const found = must(await api.searchJobs({ q: "38515C" })).rows;
  assert.deepEqual(found.map((r) => r.woNo), ["241101"]);
  assert.equal(found[0]!.legacyNo, "38515C");
  assert.ok(must(await api.searchWos("38515")).some((h) => h.id === wo.id));
  // פקע חדשה: בלי פקע ישנה
  const other = must(await api.searchJobs({ q: "241102" })).rows[0]!;
  assert.equal(other.legacyNo, "");
});
