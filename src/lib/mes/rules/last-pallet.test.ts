// משטח חלקי מעל מה שבתחנה: אותו כלל דיווח־יתר של משטח מלא
import assert from "node:assert/strict";
import { test } from "node:test";
import { lastQtyOk, overrunCheck, partialTake, previewTake } from "./first-station.ts";

test("partial pallet of 4,220 when the station holds 4,200 is accepted without a question", () => {
  assert.equal(lastQtyOk(4220), true);
  const c = overrunCheck(4200, 0, 4220);
  assert.equal(c.ask, false);
  assert.equal(c.over, 20);
});

test("partial pallet above 10% over the opened quantity asks for confirmation", () => {
  assert.equal(lastQtyOk(4700), true);
  const c = overrunCheck(4200, 0, 4700);
  assert.equal(c.ask, true);
  assert.equal(c.capped, 4200);
  assert.equal(lastQtyOk(0), false);
});

test("1003459/19: 38,860 typed on a station holding 32,168 (all labelled): 'yes' keeps 38,860, 'no' caps to the opened quantity", () => {
  const over = overrunCheck(32168, 0, 38860);
  assert.equal(over.ask, true);
  const yes = partialTake(38860, 32168, 32168, over, true);
  assert.deepEqual(yes, { take: 38860, labelQty: 6692, reject: false });
  const no = partialTake(38860, 32168, 32168, over, false);
  assert.deepEqual(no, { take: 32168, labelQty: 0, reject: true });
  // labels follow the confirmed quantity, including the part above the station: 7,000 typed on 5,000 unlabelled
  assert.equal(partialTake(7000, 5000, 0, overrunCheck(5000, 0, 7000), true).labelQty, 7000);
  // within 10%: no question, quantity kept
  assert.equal(partialTake(4220, 4200, 0, overrunCheck(4200, 0, 4220), true).take, 4220);
  // below the station: unchanged
  assert.equal(partialTake(1000, 4200, 0, null, true).take, 1000);
});

test("the print confirmation shows the typed partial quantity, not what the station holds (37,690 on 32,168, 6.12)", () => {
  assert.equal(previewTake(37690, 4800, 32168), 37690);
  assert.equal(previewTake(1000, 4800, 32168), 1000);
  assert.equal(previewTake(undefined, 4800, 32168), 4800);
  assert.equal(previewTake(undefined, 4800, 3000), 3000);
});
