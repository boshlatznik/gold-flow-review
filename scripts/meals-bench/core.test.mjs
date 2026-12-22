import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIGS, PRICES, callCost, indexText, monthly, prompt, requestBody, summarize } from "./core.mjs";

test("every config has a price, cheapest first, the yardstick last", () => {
  for (const c of CONFIGS) assert.ok(PRICES[c.model], c.model);
  assert.equal(CONFIGS.at(-1).id, "opus-high");
  assert.equal(CONFIGS[0].id, "grok-nr");
});

test("cost of one call and the month", () => {
  assert.equal(callCost("anthropic/claude-sonnet-5.5", { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 }), 12);
  assert.equal(callCost("unknown/model", { prompt_tokens: 5 }), 0);
  // plan 16.12: Sonnet high ~5k in / ~8k out for the read = $0.09 -> about $5.7 a month with the other two calls and retries
  const read = callCost("anthropic/claude-sonnet-5.5", { prompt_tokens: 5000, completion_tokens: 8000 });
  assert.ok(Math.abs(monthly(read) - 5.66) < 0.05, String(monthly(read)));
});

test("the index lists known dishes and their spellings, never the dish itself as a variant", () => {
  const t = indexText([{ dish: "שניצל", category: "עיקריות", variants: ["שניצל", "שניצ'ל"] }, { dish: "" }]);
  assert.equal(t, "- שניצל [עיקריות] (written before as: שניצ'ל)");
  assert.equal(indexText([]), "(empty)");
  assert.match(prompt([]), /Rule one: every line on the page is the name of a food/);
});

test("effort goes in the reasoning extension; no effort = temperature 0", () => {
  const img = { mime: "image/jpeg", base64: "AAAA" };
  const hi = requestBody(CONFIGS.find((c) => c.id === "sonnet-high"), "s", img);
  assert.deepEqual(hi.reasoning, { effort: "high", exclude: true });
  assert.equal(hi.temperature, undefined);
  const nr = requestBody(CONFIGS[0], "s", img);
  assert.equal(nr.reasoning, undefined);
  assert.equal(nr.temperature, 0);
});

test("summary per config counts errors and leaves them out of the means", () => {
  const rows = summarize([
    { config: "grok-nr", ms: 1000, cost: 0.01, usage: { prompt_tokens: 100, completion_tokens: 50 } },
    { config: "grok-nr", ms: 3000, error: "500" },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].errors, 1);
  assert.equal(rows[0].meanIn, 100);
  assert.equal(rows[0].meanSec, 1);
});
