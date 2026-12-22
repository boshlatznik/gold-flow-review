// מטמון פרטי המשתמש (ביצועים, בעלים 7.11): קריאה אחת בתוך 30 שניות, שוב אחריהן; לא נמצא — לא נשמר; קריאות במקביל — אחת
import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheByKey } from "@/lib/mes/rules/cache-by-key";

test("a short cache by key: one read within the time, again after it; nothing found is not kept; parallel calls share one read; the oldest key leaves", async () => {
  let now = 0;
  const reads: string[] = [];
  const found = new Set(["a", "b", "c"]);
  const get = cacheByKey(async (k) => (reads.push(k), found.has(k) ? { k, n: reads.length } : null), 30_000, { clock: () => now, max: 2 });

  const first = await get("a");
  assert.equal((await get("a"))?.n, first?.n, "within 30 s: no second read");
  now = 30_000;
  assert.notEqual((await get("a"))?.n, first?.n, "after 30 s: read again");

  assert.equal(await get("x"), null);
  await get("x");
  assert.equal(reads.filter((k) => k === "x").length, 2, "nobody found is read again every time");

  const [p, q] = await Promise.all([get("b"), get("b")]);
  assert.equal(p, q);
  assert.equal(reads.filter((k) => k === "b").length, 1, "two at once share one read");

  await get("c"); // 3 keys with max 2: "a" (the oldest) leaves
  const before = reads.length;
  await get("a");
  assert.equal(reads.length, before + 1, "the oldest key was dropped");
});
