// שינוי ניתוב לפקע ברצפה: רק קדימה. מה שעבר נעול, וממתינה למשלוח נעולה כולה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { giveDots } from "./die-helper.ts";

// השטאנץ לא מתחיל בלי מבלט במלאי: בבדיקות שלא עוסקות במבלטים לכל הזמנה יש DOT משלה
const startSetup = async (x: { woId: string; machineId: string }) => {
  if (x.machineId.endsWith("bobst")) await giveDots();
  return api.startSetup(x);
};
import { keepsFixed, routeLock } from "@/lib/mes/rules/route-lock";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

test("route lock rule: passed stations fixed, current one only once started, waiting to ship frozen", () => {
  const steps = [
    { seq: 1, centerId: "print", status: "done" },
    { seq: 2, centerId: "die", status: "active" },
    { seq: 3, centerId: "glue", status: "pending" },
    { seq: 4, centerId: "ship", status: "pending" },
  ];
  assert.deepEqual(routeLock("draft", steps).fixed, []);
  assert.deepEqual(routeLock("released", steps, true).fixed, ["print", "die"]);
  assert.deepEqual(routeLock("released", steps, false).fixed, ["print"]);
  const atShip = steps.map((s) => ({ ...s, status: s.centerId === "ship" ? "active" : "done" }));
  assert.equal(routeLock("released", atShip).frozen, true);
  assert.match(routeLock("released", atShip).why, /ממתינה למשלוח/);
  assert.equal(routeLock("done", steps).frozen, true);
  assert.equal(keepsFixed(["print", "die", "pack"], ["print", "die"]), true);
  assert.equal(keepsFixed(["print", "pack", "die"], ["print", "die"]), false);
});

test("route change on the floor: forward only, reports kept, waiting to ship blocked", async () => {
  const uid = `rl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל נעילת ניתוב" }));
  const jobNo = String(640000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die", "glue"] }));
  must(await api.releaseWork([woId]));

  // משוחררת ועוד לא עבדו: אפשר להחליף גם את התחנה הראשונה
  must(await api.saveRoute({ woId, centers: ["foil", "print", "die", "glue"] }));
  let steps = await raw(`select center_id, status from route_steps where work_order_id = $1 order by seq`, [woId]);
  assert.deepEqual(steps.map((s: any) => `${s.center_id}:${s.status}`), ["foil:active", "print:pending", "die:pending", "glue:pending", "ship:pending"]);

  const run = async (machine: string) => {
    must(await startSetup({ woId, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(woId));
    return must(await api.finishStep({ woId, good: 1000, scrap: 0 }));
  };
  await run("foil");
  // עבר פויל, עכשיו בהדפסה ועוד לא עבדו בה: פויל נעול, הדפסה אפשר להחליף
  fails(await api.saveRoute({ woId, centers: ["print", "die", "glue"] }), /כבר עברה/);
  must(await api.saveRoute({ woId, centers: ["foil", "lam", "print", "die", "glue"] }));
  steps = await raw(`select center_id, status from route_steps where work_order_id = $1 order by seq`, [woId]);
  assert.deepEqual(steps.map((s: any) => `${s.center_id}:${s.status}`), ["foil:done", "lam:active", "print:pending", "die:pending", "glue:pending", "ship:pending"]);
  const foilRuns = await raw(`select count(*)::int as n from runs r join route_steps s on s.id = r.step_id where r.work_order_id = $1 and s.center_id = 'foil'`, [woId]);
  assert.equal((foilRuns[0] as any).n, 1, "the report at the passed station is kept");

  // התחילו לעבוד בתחנה הנוכחית: גם היא נעולה; מה שאחריה עוד משתנה
  must(await startSetup({ woId, machineId: `${p.plantId}-lam` }));
  fails(await api.saveRoute({ woId, centers: ["foil", "print", "die", "glue"] }), /כבר עברה/);
  must(await api.saveRoute({ woId, centers: ["foil", "lam", "print", "die", "pack"] }));
  must(await api.startRun(woId));
  must(await api.finishStep({ woId, good: 1000, scrap: 0 }));
  for (const m of ["kba", "bobst", "pack"]) await run(m);

  // ממתינה למשלוח: הניתוב נעול כולו
  const wo = must(await api.getWo(woId));
  assert.equal(wo.steps.find((s) => s.status === "active")?.centerId, "ship");
  fails(await api.saveRoute({ woId, centers: ["foil", "lam", "print", "die", "pack", "glue"] }), /ממתינה למשלוח/);
});
