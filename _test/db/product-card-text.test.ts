// Product card (owner 3.12): "הצמדה לגל E" instead of "על גל E"; a handle is an add-on (תוספות), not a finish (גימורים)
import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyQuote, STEPS, type QuoteInput, type StepId } from "@/lib/mes/quote";
import { defaultRules } from "@/lib/mes/quote-rules";
import { addonsText, finishesText, isAddonStep, quoteDocFromQuote, specText } from "@/lib/mes/rules/quote-doc";
import { describeAddons, describeFinishes, type AgentFinish } from "@/lib/mes/rules/agent";
import { he } from "@/lib/i18n/he";
import { en } from "@/lib/i18n/en";
import { th } from "@/lib/i18n/th";
import { hi } from "@/lib/i18n/hi";
import { makeT } from "@/lib/i18n/t";

const book = defaultRules();
function job(on: StepId[], over: Partial<QuoteInput> = {}): QuoteInput {
  const steps = Object.fromEntries(STEPS.map((s) => [s.id, on.includes(s.id)])) as Record<StepId, boolean>;
  return { ...emptyQuote(), gsm: 205, colors: 4, steps, ...over };
}

test("flute lamination reads 'הצמדה לגל <flute>', never 'על גל'", () => {
  const e = specText(job(["print", "mount"], { picks: { mount: "flute", flute: "E" } }), book);
  assert.match(e, /הצמדה לגל E/);
  assert.doesNotMatch(e, /על גל/);
  assert.match(specText(job(["print", "mount"], { picks: { mount: "flute", flute: "B" } }), book), /הצמדה לגל B/);
  assert.match(specText(job(["print", "mount"], { picks: { mount: "b2b" } }), book), /גב אל גב/);
  assert.doesNotMatch(specText(job(["print"]), book), /גל/);
});

test("the mount text goes through t(): every language has it with the flute filled in", () => {
  for (const book of [he, en, th, hi] as const) {
    const m = (book as unknown as Record<string, string>)["quoteDoc.mountFlute"] ?? (book as { ui: Record<string, string> }).ui?.["quoteDoc.mountFlute"];
    assert.ok(m && m.includes("{flute}"), "mountFlute");
  }
  for (const k of ["quoteDoc.mountB2b", "quoteDoc.finishes", "quoteDoc.addons"] as const) for (const ui of [en.ui, th.ui, hi.ui]) assert.ok(ui[k]?.trim(), k);
  assert.equal(makeT("he").t("quoteDoc.mountFlute", { flute: "E" }), "הצמדה לגל E");
  assert.match(specText(job(["mount"], { picks: { flute: "B" } }), book, (k, v) => `${k}:${v?.flute ?? ""}`), /quoteDoc\.mountFlute:B/);
});

test("the flute letter is never followed by a number (RTL would show 'הצמדה לגל 4 · E צבעים', owner 3.12)", () => {
  const e = specText(job(["print", "mount"], { picks: { mount: "flute", flute: "E" } }), book);
  assert.doesNotMatch(e, /[A-Za-z]\s*·\s*\d/, e);
  assert.match(e, /4 צבעים · הצמדה לגל E$/, e);
});

test("a handle is an add-on: in 'תוספות', out of 'גימורים'; the other finishes stay", () => {
  assert.equal(isAddonStep("handle"), true);
  assert.equal(isAddonStep("lam"), false);
  const input = job(["print", "lam", "handle"]);
  assert.equal(addonsText(input, book), "ידית");
  assert.doesNotMatch(finishesText(input, book), /ידית/);
  assert.match(finishesText(input, book), /למינציה/);
  assert.equal(addonsText(job(["print", "lam"]), book), "");
  const doc = quoteDocFromQuote({ quoteNo: "1", date: "2026-12-03", version: 1, description: "מזוודה", input, book, seller: "x", newDie: false, validDays: 14 });
  assert.equal(doc.product.addons, "ידית");
  assert.doesNotMatch(doc.product.finishes, /ידית/);
});

test("the agent page summary splits the same way", () => {
  const finishes: AgentFinish[] = [
    { id: "lam", label: "למינציה", choices: [{ id: "matte", name: "מט" }] },
    { id: "handle", label: "ידית", choices: [] },
  ];
  const spec = { finishes: { lam: "matte", handle: "" } };
  assert.equal(describeFinishes(spec, finishes, ""), "למינציה מט");
  assert.equal(describeAddons(spec, finishes), "ידית");
});
