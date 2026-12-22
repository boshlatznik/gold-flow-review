// 1003511/1 (the owner 13.12, decision card: "כן, לאפס ולסגור את 1003511/1"): 4,000 phantom labelled units at glue after the double labels
// (PR 516). Migration 0365 zeroes boxed_here, closes the active glue step and the job, with a 'fix' movement. It refuses a job that is not
// in the measured state and does nothing on a database without it. The live id is replaced with the test's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const LIVE = "b11c42be-8739-4d93-b783-e146925a17e0";
const sqlFor = (woId: string) => readFileSync("migrations/0365_wo_1003511_phantom_boxed.sql", "utf8").replaceAll(LIVE, woId);

test("0365: 1003511/1 at glue with 4,000 phantom labelled units → 0, glue done, job done; refuses another state; no job → nothing", async () => {
  const uid = `fx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל 0365" }));
  const { id: orderId } = must(await api.createOrder({ jobNo: "1003511", orderNo: "13/019790", customer: "לקוח לה הצפון", itemCode: "PES160649", description: "בדיקה", qty: 8000, gross: 8400, dueDate: "2026-12-20" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 8400, gross: 8400 }));
  must(await api.saveRoute({ woId, centers: ["glue", "ship"] }));
  must(await api.releaseWork([woId]));
  await raw(`update work_orders set wo_no = '1003511/1', qty = 0, boxed_here = 4000 where id = $1`, [woId]);

  // not the measured state: refused, nothing changed
  await raw(`update work_orders set boxed_here = 3999 where id = $1`, [woId]);
  await assert.rejects(() => execSql(sqlFor(woId)), /expected 0 \/ 4000 \/ released/);
  await raw(`update work_orders set boxed_here = 4000 where id = $1`, [woId]);

  await execSql(sqlFor(woId));
  const w = (await raw(`select qty, boxed_here, status from work_orders where id = $1`, [woId]))[0] as { qty: number; boxed_here: number; status: string };
  assert.deepEqual([Number(w.qty), Number(w.boxed_here), w.status], [0, 0, "done"]);
  const steps = (await raw(`select center_id, status from route_steps where work_order_id = $1 order by seq`, [woId])) as { center_id: string; status: string }[];
  assert.deepEqual(steps.map((s) => `${s.center_id}:${s.status}`), ["glue:done", "ship:pending"]);
  const mv = (await raw(`select kind, snapshot from movements where id = 'fix-0365-1003511-1'`)) as { kind: string; snapshot: string }[];
  assert.equal(mv[0]?.kind, "fix");
  assert.equal(JSON.parse(mv[0]!.snapshot).boxedHere, 4000);

  // a second run: the job is no longer in that state
  await assert.rejects(() => execSql(sqlFor(woId)), /expected 0 \/ 4000 \/ released/);
  // another database: nothing happens
  await execSql(sqlFor("no-such-wo"));
});
