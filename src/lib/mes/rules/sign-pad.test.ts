import { test } from "node:test";
import assert from "node:assert/strict";
import { exportPlan, hasSignature, inkBox, MAX_OUT_H, MAX_OUT_W, movesOf, padHeight, PAD_MAX_DESKTOP, undoStroke, canvasRatio, type Stroke } from "./sign-pad.ts";

const line = (x0: number, y0: number, dx: number, dy: number, n: number): Stroke => Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + dx * i, y: y0 + dy * i }));

test("a dot or a short tick is not a signature; a real scribble is", () => {
  assert.equal(hasSignature([]), false);
  assert.equal(hasSignature([[{ x: 10, y: 10 }]]), false);
  // many moves but in a 5×5 box
  assert.equal(hasSignature([line(10, 10, 0.2, 0.2, 25)]), false);
  // wide but flat and few moves
  assert.equal(hasSignature([line(10, 10, 10, 0, 5)]), false);
  // the e2e scribble: 30 moves, 240 × 60
  const scribble: Stroke = Array.from({ length: 31 }, (_, i) => ({ x: 20 + i * 8, y: 30 + (i % 6) * 12 }));
  assert.equal(hasSignature([scribble]), true);
});

test("moves count every stroke, not the touch-down point", () => {
  assert.equal(movesOf([line(0, 0, 1, 1, 5), line(0, 0, 1, 1, 7)]), 12);
  assert.equal(movesOf([[{ x: 1, y: 1 }]]), 0);
});

test("undo removes only the last stroke", () => {
  const a = line(0, 0, 10, 0, 6);
  const b = line(0, 50, 10, 0, 6);
  assert.deepEqual(undoStroke([a, b]), [a]);
  assert.deepEqual(undoStroke([a]), []);
  assert.deepEqual(undoStroke([]), []);
});

test("ink box", () => {
  assert.equal(inkBox([]), null);
  assert.deepEqual(inkBox([line(30, 40, 10, 5, 4), [{ x: 5, y: 100 }]]), { x: 5, y: 40, w: 65, h: 60 });
});

test("export: the ink with a margin, inside the pad, never larger than 1000 × 500", () => {
  const plan = exportPlan([line(100, 100, 10, 2, 20)], 390, 633)!;
  assert.deepEqual(plan.crop, { x: 84, y: 84, w: 232, h: 72 });
  assert.equal(plan.scale, 1);
  // margin clipped at the pad's edges
  const edge = exportPlan([line(2, 2, 10, 10, 10)], 100, 100)!;
  assert.deepEqual(edge.crop, { x: 0, y: 0, w: 100, h: 100 });
  // a huge desktop pad scribbled edge to edge: scaled down to fit
  const big = exportPlan([line(0, 0, 160, 50, 12)], 2000, 600)!;
  assert.ok(big.out.w <= MAX_OUT_W && big.out.h <= MAX_OUT_H, JSON.stringify(big.out));
  assert.ok(big.scale < 1);
  assert.equal(exportPlan([], 390, 633), null);
});

test("pad height: 3/4 of the phone, capped on a desktop, never tiny", () => {
  assert.equal(padHeight(844, false), 633);
  assert.equal(padHeight(390, false), 293); // a phone in landscape
  assert.equal(padHeight(1000, true), PAD_MAX_DESKTOP);
  assert.equal(padHeight(200, false), 220);
});

test("canvas ratio: the screen's, at most 2", () => {
  assert.equal(canvasRatio(3), 2);
  assert.equal(canvasRatio(1), 1);
  assert.equal(canvasRatio(0), 1);
});
