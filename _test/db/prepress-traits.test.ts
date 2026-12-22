// קדם־הדפוס רואה ועורך את כל הוראות העבודה של הפקע (כל התחנות): DOT, פנטונים, נייר וגודל גיליון, מידה סכין וכל השאר —
// באותה שמירה לפי תחנה. עובד בלי קדם־דפוס — לא; מנהל — כמו תמיד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { loadTraits, saveTraits } from "@/lib/mes/traits-api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("prepress edits every station's instructions of the job (DOT, Pantones, paper, knife, the rest) with the same per-station save; a worker without prepress cannot; a manager still can", async () => {
  const uid = `pp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קדם דפוס" }));
  const worker = async (name: string, machine: string) => {
    const username = `${name}${crypto.randomUUID().slice(0, 4)}`;
    asUser(uid);
    must(await api.createOperator({ name, username, password: "12345678", role: "operator", machineIds: [`${p.plantId}-${machine}`] }));
    return ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2 order by m.created_at desc limit 1`, [name, p.plantId]))[0] as any).user_id as string;
  };
  const pre = await worker("קדם", "pre");
  const printer = await worker("דפס", "kba");
  asUser(uid);
  const jobNo = String(610000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "קופסה", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["prepress", "print", "die", "glue"] }));

  asUser(pre);
  must(await saveTraits({ woId, centerId: "die", values: { dot: "DOT 4455", knife: "40x50" } }));
  must(await saveTraits({ woId, centerId: "print", values: { pantones: "P186 + P485C", face: "4" } }));
  must(await saveTraits({ woId, centerId: "paper", values: { material: "בריסטול", sheetSize: "70/100", gsm: "300" } }));
  must(await saveTraits({ woId, centerId: "foil", values: { type: "זהב" } }));
  const view = must(await loadTraits(woId));
  assert.equal(view.values.die?.dot, "DOT 4455");
  assert.equal(view.values.die?.knife, "40x50");
  assert.equal(view.values.print?.pantones, "P186 + P485C");
  assert.deepEqual([view.values.paper?.material, view.values.paper?.sheetSize, view.values.paper?.gsm], ["בריסטול", "70/100", "300"]);
  assert.equal(view.values.foil?.type, "זהב", "a station not in the route too");
  // הדפס — לא מקדם־דפוס: לא עורך את כל ההוראות
  asUser(printer);
  const refused = await saveTraits({ woId, centerId: "die", values: { dot: "DOT 1" } });
  assert.equal(refused.ok, false);
  // המנהל — כמו תמיד, ורואה את מה שקדם־הדפוס שמר
  asUser(uid);
  must(await saveTraits({ woId, centerId: "glue", values: { note: "הדבקה רגילה" } }));
  assert.equal(must(await loadTraits(woId)).values.print?.pantones, "P186 + P485C");
});
