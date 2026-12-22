// ניקוי תמונת חתימה (בעלים 3.11: "ה AI צריך לנקות את החתימה שתיהיה שקופה"): הרקע שקוף, גם בצילום עם צל, והדיו נשאר כמו שנכתב.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanSignature, type Pixels } from "@/lib/mes/rules/signature-clean";

type Paint = (x: number, y: number) => [number, number, number, number?];
function image(width: number, height: number, paint: Paint): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = paint(x, y);
      data.set([r, g, b, a], (y * width + x) * 4);
    }
  return { data, width, height };
}
const at = (p: Pixels, x: number, y: number) => [...p.data.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)] as [number, number, number, number];
/** קו אלכסוני בעובי 5 בין (40,40) ל־(160,100) */
const onStroke = (x: number, y: number) => x >= 40 && x <= 160 && Math.abs(y - (40 + (x - 40) / 2)) <= 2;
const clearOutside = (p: Pixels) => {
  // הפינות: הקו יורד מימין לשמאל, ולכן שתי פינות נגדיות תמיד נייר
  assert.equal(at(p, p.width - 1, 0)[3], 0);
  assert.equal(at(p, 0, p.height - 1)[3], 0);
};

test("white paper, black pen: the paper is transparent, the ink is solid and dark, and the image is cropped to the signature", () => {
  const clean = cleanSignature(image(200, 140, (x, y) => (onStroke(x, y) ? [20, 20, 20] : [255, 255, 255])))!;
  assert.ok(clean.width <= 130 && clean.width >= 121, `cropped width ${clean.width}`);
  assert.ok(clean.height <= 76 && clean.height >= 60, `cropped height ${clean.height}`);
  clearOutside(clean);
  const ink = at(clean, 64, Math.round(4 + 2 + 60 / 2));
  assert.equal(ink[3], 255);
  assert.ok(ink[0] <= 40);
});

test("a phone photo: grey paper with a shadow across it leaves nothing behind, and blue ink stays blue", () => {
  const paper = (x: number) => 225 - (x / 200) * 70;
  const clean = cleanSignature(
    image(200, 140, (x, y) => {
      if (onStroke(x, y)) return [30, 40, 150];
      const g = paper(x) + ((x * 7 + y * 13) % 5) - 2;
      return [g, g, g];
    }),
  )!;
  clearOutside(clean);
  let solid = 0;
  let stray = 0;
  for (let y = 0; y < clean.height; y++)
    for (let x = 0; x < clean.width; x++) {
      const [r, , b, a] = at(clean, x, y);
      if (a === 0) continue;
      if (a < 255) continue;
      solid++;
      if (b <= r) stray++;
    }
  assert.ok(solid > 300, `ink kept: ${solid}`);
  assert.equal(stray, 0, "solid ink is the pen's blue, not the paper's grey");
  const total = clean.width * clean.height;
  assert.ok(solid < total / 2, "the paper didn't turn into ink");
});

test("light ink still counts: a pale ballpoint isn't erased with the paper", () => {
  const clean = cleanSignature(image(200, 140, (x, y) => (onStroke(x, y) ? [90, 120, 190] : [250, 250, 250])))!;
  assert.ok(clean, "found");
  assert.ok(clean.width > 100);
});

test("a thick stroke keeps its middle: a cell that is all ink isn't taken for paper", () => {
  const clean = cleanSignature(image(200, 140, (x, y) => (x >= 60 && x < 130 && y >= 40 && y < 100 ? [10, 10, 10] : [255, 255, 255])))!;
  const middle = at(clean, Math.floor(clean.width / 2), Math.floor(clean.height / 2));
  assert.equal(middle[3], 255);
});

test("an image already transparent stays clean: empty pixels aren't read as black", () => {
  const clean = cleanSignature(image(200, 140, (x, y) => (onStroke(x, y) ? [20, 20, 20, 255] : [0, 0, 0, 0])))!;
  clearOutside(clean);
  assert.ok(clean.width <= 130, `cropped width ${clean.width}`);
});

test("dust is dropped, and an image with no signature says so", () => {
  const dusty = cleanSignature(image(200, 140, (x, y) => (onStroke(x, y) || (x === 5 && y === 130) || (x === 190 && y === 8) ? [20, 20, 20] : [255, 255, 255])))!;
  assert.ok(dusty.width <= 130, "the crop isn't stretched by dust");

  assert.equal(cleanSignature(image(200, 140, () => [255, 255, 255])), null, "blank");
  assert.equal(cleanSignature(image(200, 140, (x, y) => [240 + ((x + y) % 8), 240, 240])), null, "only paper grain");
  assert.equal(cleanSignature(image(200, 140, (x, y) => (x === 100 && y === 70 ? [0, 0, 0] : [255, 255, 255]))), null, "one dot");
});
