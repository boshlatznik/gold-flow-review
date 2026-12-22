/** LOGIX שלב 1: מצב משטח אחד, ומיון שיבוצי הפקעות לדוח ההגירה — כללים טהורים */
import assert from "node:assert/strict";
import { test } from "node:test";
import { palletState, podKind, type PalletFacts } from "@/lib/mes/rules/pallet-state";
import { classifyClaims, compareClaims, type Claim, type PalletFact } from "@/lib/mes/rules/pallet-claims";

const TODAY = "2026-11-22";
const base: PalletFacts = { stage: "ship", qa: "none", claim: null, note: null, loaded: false, driverHasPlan: false, departed: false, returned: false, today: TODAY };
const st = (f: Partial<PalletFacts>) => palletState({ ...base, ...f }).state;
const issued = (day = TODAY) => ({ status: "issued" as const, podMethod: "", day });

test("pallet state follows the chain from production to delivered", () => {
  assert.equal(st({ stage: "production" }), "producing");
  assert.equal(st({ qa: "pending" }), "qa");
  assert.equal(st({}), "ready", "no QA in the plant yet does not hold a pallet");
  assert.equal(st({ qa: "ok" }), "ready");
  assert.equal(st({ claim: "part" }), "reserved");
  assert.equal(st({ claim: "note", note: issued() }), "reserved");
  assert.equal(st({ claim: "note", note: issued(), loaded: true }), "loaded");
  assert.equal(st({ claim: "note", note: issued(), loaded: true, departed: true }), "on_way");
  assert.equal(st({ note: { status: "shipped", podMethod: "plan", day: TODAY } }), "delivered");
  assert.equal(st({ returned: true }), "returned");
});

test("returned comes from a record that the goods came back, and wins over delivered and unknown", () => {
  assert.equal(st({ returned: true, note: issued("2026-11-20") }), "returned", "a person logged 'the goods are here' on a note from a past day");
  assert.equal(st({ returned: true, note: { status: "shipped", podMethod: "plan", day: TODAY } }), "returned", "signed, but nothing of this pallet's order was delivered");
  assert.equal(st({ note: issued("2026-11-20") }), "unknown", "without the record it stays unknown");
});

test("a plan on the week board for a job still in production stays intent, not a reservation", () => {
  assert.equal(st({ stage: "production", claim: "part" }), "producing");
});

test("on the way needs proof for this pallet: GPS or an approved plan alone are not enough", () => {
  assert.equal(st({ note: issued(), departed: true }), "reserved", "the truck left, but nothing says this pallet was on it");
  assert.equal(st({ note: issued(), driverHasPlan: true }), "reserved", "the driver has the list but is still at the plant");
  assert.equal(st({ note: issued(), driverHasPlan: true, departed: true }), "on_way");
});

test("an unsigned note from a past day is unknown, waiting for proof of delivery", () => {
  assert.equal(st({ note: issued("2026-11-20"), loaded: true, departed: true }), "unknown");
  assert.equal(palletState({ ...base, note: issued("2026-11-20") }).label, "לא ידוע, ממתין לאישור מסירה");
});

test("delivered carries how it was confirmed; a signed-at time alone is not a signature", () => {
  assert.equal(podKind("manual"), "manager");
  assert.equal(podKind("hash"), "accounting");
  assert.equal(podKind("plan"), "signature");
  assert.equal(podKind("link"), "signature");
  assert.equal(podKind(""), "");
  assert.equal(palletState({ ...base, note: { status: "shipped", podMethod: "hash", day: TODAY } }).pod, "accounting");
});

const fact = (woId: string, orderId = "o1", over: Partial<PalletFact> = {}): PalletFact => ({ woId, orderId, waiting: true, noteId: null, inScan: false, ...over });

test("claims are explicit, implicit (empty first part = all that is left), unassigned, stale, conflicting or intent", () => {
  const pallets = [fact("a"), fact("b"), fact("c"), fact("d", "o1", { waiting: false, noteId: "n1" }), fact("e", "o3")];
  const { rows, duplicates } = classifyClaims(
    [
      { orderId: "o1", part: 1, woIds: [], deviceId: "t1", day: TODAY },
      { orderId: "o1", part: 2, woIds: ["b"], deviceId: "t2", day: TODAY },
      { orderId: "o1", part: 3, woIds: ["c"], deviceId: null, day: TODAY },
      { orderId: "o1", part: 4, woIds: ["d"], deviceId: "t1", day: TODAY },
      { orderId: "o2", part: 1, woIds: [], deviceId: "t1", day: TODAY },
      { orderId: "o3", part: 1, woIds: [], deviceId: "t1", day: "2026-11-21" },
    ],
    pallets,
    TODAY,
  );
  const cls = (o: string, p: number) => rows.find((r) => r.orderId === o && r.part === p)!;
  assert.equal(cls("o1", 1).cls, "implicit");
  assert.deepEqual(cls("o1", 1).pallets, ["a"], "what is waiting and in no other part");
  assert.equal(cls("o1", 2).cls, "explicit");
  assert.equal(cls("o1", 3).cls, "unassigned");
  assert.equal(cls("o1", 4).cls, "stale", "its pallet is already in a note");
  assert.match(cls("o1", 4).reasons.join(), /כבר בתעודה/);
  assert.equal(cls("o2", 1).cls, "intent", "no pallet waiting yet");
  assert.deepEqual(cls("o2", 1).pallets, []);
  assert.equal(cls("o3", 1).cls, "stale", "planned for a day that passed");
  assert.deepEqual(duplicates, []);
});

test("the same pallet in two parts is conflicting for both, goes to duplicates, and neither part keeps it", () => {
  const { rows, duplicates } = classifyClaims(
    [
      { orderId: "o1", part: 1, woIds: [], deviceId: "t1", day: TODAY },
      { orderId: "o1", part: 2, woIds: ["a", "b"], deviceId: "t1", day: TODAY },
      { orderId: "o1", part: 3, woIds: ["b"], deviceId: "t2", day: TODAY },
      { orderId: "o1", part: 4, woIds: [], deviceId: "t2", day: TODAY },
    ],
    [fact("a"), fact("b"), fact("c")],
    TODAY,
  );
  assert.deepEqual(duplicates, [{ woId: "b", claims: [{ orderId: "o1", part: 2 }, { orderId: "o1", part: 3 }] }]);
  assert.equal(rows[1]!.cls, "conflicting");
  assert.deepEqual(rows[1]!.pallets, ["a"], "no automatic pick, not even the first");
  assert.equal(rows[2]!.cls, "conflicting");
  assert.deepEqual(rows[2]!.pallets, []);
  assert.equal(rows[3]!.cls, "conflicting", "an empty extra part counts what is left twice");
  assert.deepEqual(rows[0]!.pallets, ["c"]);
});

test("the daily comparison counts what matches and names every difference", () => {
  const c = (woId: string, over: Partial<Claim> = {}): Claim => ({ woId, orderId: "o1", kind: "part", part: 1, deliveryId: null, day: TODAY, deviceId: "t1", ...over });
  const r = compareClaims(
    [c("a"), c("b"), c("c"), c("d", { kind: "note", part: null, deliveryId: "n1" }), c("e")],
    [c("a"), c("b", { part: 2 }), c("c", { deviceId: "t2" }), c("d", { kind: "note", part: null, deliveryId: "n1", day: TODAY }), c("f")],
  );
  assert.equal(r.same, 2);
  assert.deepEqual(r.diffs.map((d) => [d.woId, d.why]), [
    ["b", "חלק אחר"],
    ["c", "יום או משאית אחרים"],
    ["e", "רק בישן"],
    ["f", "רק בטבלה החדשה"],
  ]);
});
