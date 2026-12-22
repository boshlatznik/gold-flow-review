// קודם ציור, אחר כך חלון ההדפסה (מהירות, 2.11): לחיצה שפותחת אותו ישירות נספרת כתקועה כל עוד הוא פתוח
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("speed: printing goes through printAfterPaint: the print window stops the page, and a click that opens it directly counts as stuck for as long as it stays open (6–25 s live)", () => {
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const direct = walk("src").filter((f) => /\.tsx?$/.test(f) && !f.endsWith("next-paint.ts") && /window\.print\(/.test(fs.readFileSync(f, "utf8")));
  assert.deepEqual(direct, []);
});
