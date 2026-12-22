// הבדיקות ב־GitHub (בעלים 3.11: "תבצע"): בלי סודות, בלי קבצים מצורפים, ובלי דוגמאות לקוחות
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";

const flow = readFileSync(".github/workflows/nightly-tests.yml", "utf8");
const lines = flow.split(/\r?\n/).filter((l) => !l.trim().startsWith("#"));
const body = lines.join("\n");

test("the night's tests on GitHub use no secret, read only, and leave nothing behind", () => {
  assert.doesNotMatch(body, /secrets\.|DATABASE_URL|upload-artifact/);
  assert.match(body, /permissions:\n {2}contents: read\n\n/);
  assert.doesNotMatch(body, /\t/, "YAML takes no tabs");
});

// תוכנית ה־CI, PR3 (בעלים דרך CTO, 24.11.2026, החלטה B): המסד כולו בכל לילה ש־main השתנה, ברסיסים; הדפדפן נשאר בליל שישי ובהפעלה ידנית
test("every night main changed: unit tests, the whole database suite in shards and the build; on Friday's night or by hand also the browser", () => {
  assert.match(body, /cron: "30 21 \* \* 0-4,6"/);
  assert.match(body, /cron: "30 21 \* \* 5"/);
  assert.match(body, /workflow_dispatch:/);
  assert.match(body, /github\.event_name.*workflow_dispatch.*github\.event\.schedule.*30 21 \* \* 5.*weekly=true/);
  assert.match(body, /if: needs\.gate\.outputs\.changed == 'true' && needs\.gate\.outputs\.weekly == 'true'/);
  assert.match(body, /fail-fast: false/, "one failing shard doesn't hide the others");
  assert.match(body, /E2E_BROWSER: chrome/);
});

test("the database list comes from package.json, and every file in it exists", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const files = pkg.scripts["test:db"].split(" ").filter((w) => w.endsWith(".test.ts"));
  assert.ok(files.length > 50);
  assert.ok(files.some((f) => f.includes("foreign-order")), "still run on our machine");
  // הרשימה של הלילה: scripts/ci-nightly-shards.mjs, כולל foreign-order (הקובץ שלו בגיט)
  assert.match(body, /node scripts\/ci-nightly-shards\.mjs/);
  assert.doesNotMatch(readFileSync("scripts/ci-nightly-shards.mjs", "utf8"), /!t\.includes\("foreign-order"\)/);
  // תיקייה שלמה ברשימה (_test/db/intake/*.test.ts): כל קובץ בה, ולפחות אחד — אחרת node --test נופל על תבנית ריקה
  for (const word of files) {
    const found = word.includes("*") ? globSync(word) : [word];
    assert.ok(found.length > 0, word);
    for (const f of found) assert.equal(readFileSync(f, "utf8").length > 0, true, f);
  }
});

test("the night clock guard runs weekly (the owner 13.12) and a red one reaches the alert job", () => {
  const wf = readFileSync(new URL("../.github/workflows/nightly-tests.yml", import.meta.url), "utf8");
  assert.match(wf, /\n  clock:\n[\s\S]*?if: needs\.gate\.outputs\.changed == 'true' && needs\.gate\.outputs\.weekly == 'true'\n[\s\S]*?run: npm run test:db:clock/);
  assert.match(wf, /needs: \[gate, nightly, db, clock, build, browser\]/);
});
