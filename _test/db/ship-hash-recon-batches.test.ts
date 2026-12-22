// ממתין למשלוח מול חשבשבת, הבדיקה בקבוצות (the owner 2.12: "Failed to fetch"): קבוצה לכל לקוח, קבוצה שנכשלה לא מפילה את האחרות,
// ושגיאת רשת / גרסה ישנה מציגה "האתר עודכן, רענן את הדף". פונקציות טהורות, בלי מסד ובלי רשת.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SKEW_ERROR_MESSAGE } from "@/lib/skew-fetch";
import { needsReload } from "@/lib/skew";
import { classifyShipJobs, driveShipBatches, MAX_PAIRS_PER_BATCH, pairKey, shipBatches, type ShipJob } from "@/lib/mes/rules/ship-hash-recon";
import type { BalanceReport } from "@/lib/mes/rules/hash-balance";

const job = (n: number, customerKey: string, itemCode: string): ShipJob => ({ woId: `w${n}`, woNo: `${n}/1`, legacyNo: `${n}/1`, orderId: `o${n}`, qty: 10, itemCode, customer: `לקוח ${customerKey}`, customerKey, orderNo: "PO" });

test("batches: one per customer in order, a big customer is split, every job lands in exactly one batch", () => {
  const jobs = [job(1, "B", "AA"), job(2, "A", "AA"), job(3, "A", "BB"), job(4, "A", "BB"), ...Array.from({ length: 14 }, (_, i) => job(10 + i, "C", `X${String(i).padStart(2, "0")}`))];
  const batches = shipBatches(jobs);
  assert.deepEqual(batches.map((b) => [b.customerNo, b.customers, b.pairs.length]), [[1, 3, 2], [2, 3, 1], [3, 3, MAX_PAIRS_PER_BATCH], [3, 3, MAX_PAIRS_PER_BATCH], [3, 3, 2]]);
  assert.deepEqual(batches[0]!.jobs.map((j) => j.woId).sort(), ["w2", "w3", "w4"], "two jobs of the same pair stay together");
  assert.equal(new Set(batches.map((b) => b.id)).size, batches.length);
  assert.deepEqual(batches.flatMap((b) => b.jobs.map((j) => j.woId)).sort(), jobs.map((j) => j.woId).sort());
  assert.deepEqual(shipBatches([]), []);
});

test("a failed batch does not lose the others, and retrying only that batch fills it in", async () => {
  const jobs = [job(1, "A", "AA"), job(2, "B", "BB"), job(3, "C", "CC")];
  const batches = shipBatches(jobs);
  let bBroken = true;
  const ask = async (p: ShipJob): Promise<BalanceReport | null> => {
    if (p.customerKey === "B" && bBroken) throw new Error("agent timeout");
    return null;
  };
  const first = await driveShipBatches({ batches, ask });
  assert.deepEqual(first.done.map((b) => b.customerNo), [1, 3]);
  assert.equal(first.failed.length, 1);
  assert.equal(first.failed[0]!.batch.customerNo, 2);
  assert.equal(first.failed[0]!.error, "agent timeout");
  assert.equal(first.fatal, false);
  assert.deepEqual([...first.reports.keys()].sort(), [pairKey(jobs[0]!), pairKey(jobs[2]!)].sort());
  bBroken = false;
  const again = await driveShipBatches({ batches: [first.failed[0]!.batch], ask });
  assert.equal(again.failed.length, 0);
  assert.deepEqual([...again.reports.keys()], [pairKey(jobs[1]!)]);
  // the table is built from done batches only: the failed customer is not shown as "no answer"
  const doneJobs = first.done.flatMap((b) => b.jobs);
  assert.deepEqual(classifyShipJobs(doneJobs, first.reports, []).map((v) => v.woId), ["w1", "w3"]);
});

test("a skew / network error stops the run (fatal) but keeps what was already checked", async () => {
  const batches = shipBatches([job(1, "A", "AA"), job(2, "B", "BB"), job(3, "C", "CC")]);
  let calls = 0;
  const out = await driveShipBatches({
    batches,
    isFatal: needsReload,
    ask: async () => {
      if (++calls === 2) throw new TypeError("Failed to fetch");
      return null;
    },
  });
  assert.equal(out.fatal, true);
  assert.equal(calls, 2, "no call after the fatal one");
  assert.deepEqual(out.done.map((b) => b.customerNo), [1]);
  assert.equal(out.failed.length, 1);
});

test("the skew message: network errors of every browser and a missing server function ask for a refresh; ordinary errors do not", () => {
  assert.ok(needsReload(new TypeError("Failed to fetch")), "Chrome");
  assert.ok(needsReload(new TypeError("Load failed")), "Safari");
  assert.ok(needsReload(new TypeError("NetworkError when attempting to fetch resource.")), "Firefox");
  assert.ok(needsReload(new Error(SKEW_ERROR_MESSAGE)), "server function not found (409 turned into an error by skew-fetch)");
  assert.equal(needsReload(new Error("agent timeout")), false);
  assert.equal(needsReload("forbidden"), false);
  const panel = readFileSync("src/components/ship-hash-recon-panel.tsx", "utf8");
  assert.match(panel, /needsReload/);
  assert.match(panel, /window\.location\.reload\(\)/);
  for (const l of ["he", "en", "th", "hi"]) {
    const src = readFileSync(`src/lib/i18n/${l}.ts`, "utf8");
    for (const k of ["shr.skew", "shr.reload", "shr.retry", "shr.batch", "shr.batchFailed", "shr.partial"]) assert.ok(src.includes(`"${k}"`), `${l} ${k}`);
  }
  assert.match(readFileSync("src/lib/i18n/he.ts", "utf8"), /"shr\.skew": "האתר עודכן, רענן את הדף"/);
});

test("the guards stay: the excluded job is never sure, the apply path is untouched", () => {
  const panel = readFileSync("src/components/ship-hash-recon-panel.tsx", "utf8");
  assert.match(panel, /kind: "balance"/);
  assert.doesNotMatch(panel, /kind: "(?!balance)/, "only the read-only balance question is asked");
  assert.match(panel, /window\.confirm\(t\("shr\.confirm"/);
  const v = classifyShipJobs([{ ...job(1, "A", "85681"), customer: "א. לקוח יא" }], new Map(), []);
  assert.notEqual(v[0]!.cls, "sure");
});
