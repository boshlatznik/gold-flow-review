// code review 13.12 (D3): HTML is escaped by one function, src/lib/html-escape.ts. A new local copy (the old ones came in three versions,
// some without ' ) fails here. The few left are not HTML escapes for a page or a mail body: XML for xlsx (drops bad chars too), the
// attendance report's plain-text mail (<br> for new lines), and rules/mail-contact-form, which the plain node tests load without the @/ alias.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const ALLOWED = new Set([
  "src/lib/html-escape.ts",
  "src/modules/attendance/rules/xlsx.ts",
  "src/modules/attendance/server/report.server.ts",
  "src/lib/mes/rules/mail-contact-form.ts",
  "src/lib/mes/xlsx-sheets.ts",
]);

function* files(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) yield p;
  }
}

test("one HTML escape: no file outside the list writes its own &amp; replacement", () => {
  const own = [];
  for (const f of files("src")) {
    if (ALLOWED.has(f)) continue;
    if (/["']&amp;["']/.test(fs.readFileSync(f, "utf8"))) own.push(f);
  }
  assert.deepEqual(own, [], "use escapeHtml from @/lib/html-escape");
});
