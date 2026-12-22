// release-1210 (review of #485): the station's "release the machine?" question ran on the default hours (Sun–Thu, 13:00 / 17:00) while
// the server used the plant's own work hours. Every dueBreak call outside the rules file passes the plant's hours.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p);
  }
  return out;
};

test("every dueBreak call passes the plant's work hours", () => {
  const missing = [];
  for (const f of walk("src")) {
    if (f.endsWith(join("rules", "machine-break.ts"))) continue;
    for (const m of readFileSync(f, "utf8").matchAll(/dueBreak\(\{([^}]*)\}\)/g)) if (!/\bhours\b/.test(m[1])) missing.push(`${f}: dueBreak({${m[1].trim()}})`);
  }
  assert.deepEqual(missing, []);
});
