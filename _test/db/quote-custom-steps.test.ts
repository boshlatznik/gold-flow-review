// הקמה ידנית ושלבים חופשיים בהצעת מחיר (בעלים 2.12: "חסר הקמה ידנית", "כן תוסיף גם אפשרות הוספת שלב").
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { calcQuote, emptyQuote, readQuoteInput, STEPS, UNPRICED, customerBlock, type QuoteInput, type StepId } from "@/lib/mes/quote";
import { defaultRules, parseRules } from "@/lib/mes/quote-rules";
import { finishesText } from "@/lib/mes/rules/quote-doc";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

function job(over: Partial<QuoteInput> = {}, steps: StepId[] = ["print", "die", "glue", "strip", "pack", "plates"]): QuoteInput {
  const base = emptyQuote();
  const on = { ...base.steps };
  for (const key of Object.keys(on) as StepId[]) on[key] = steps.includes(key);
  return { ...base, customer: "לקוח בדיקה", tiers: [1000, 10000], qty: 1000, ups: 4, sheetW: 72, sheetL: 102, gsm: 300, dot: "DOT 1", newDie: false, sheetsPerPallet: 1800, perCarton: 200, steps: on, ...over };
}

/** מחירון עם תעריף להקמה ידנית: הכנה ותעריף ליחידה לכל רמה */
function bookWithAssemble(setup: number, run: number) {
  const book = defaultRules();
  return {
    ...book,
    stations: book.stations.map((row) => (row.stepId === "assemble" ? { ...row, hasSetup: true, runUnit: "unit" as const, setup: { easy: setup, normal: setup, hard: setup }, run: { easy: run, normal: run, hard: run } } : row)),
  };
}

const tierCost = (input: QuoteInput, book: ReturnType<typeof defaultRules>) => calcQuote(input, book).tiers.map((tier) => tier.cost);

test("manual assembly is a station: in STEPS and the price book (editable in ניהול → מחירון), opening rate 0", () => {
  assert.ok(STEPS.some((s) => s.id === "assemble" && s.label === "הקמה ידנית"));
  const rule = defaultRules().stations.find((row) => row.stepId === "assemble");
  assert.ok(rule, "assemble is in the price book");
  assert.equal(rule.runUnit, "unit");
  assert.equal(rule.run.normal, 0);
  assert.equal(rule.setup.normal, 0);
  // a price book saved before this change gets the station with the opening rate; a saved rate survives a round trip
  const old = parseRules({ ...defaultRules(), stations: defaultRules().stations.filter((row) => row.stepId !== "assemble") });
  assert.ok(old.stations.some((row) => row.stepId === "assemble"));
  const saved = parseRules(bookWithAssemble(150, 0.25));
  assert.equal(saved.stations.find((row) => row.stepId === "assemble")!.run.normal, 0.25);
});

test("manual assembly adds rate × quantity + setup to every tier; with no rate the line says 'לא הוגדר מחיר' and the quote is held", () => {
  const book = bookWithAssemble(150, 0.25);
  const without = job();
  const withIt = job({}, ["print", "die", "glue", "strip", "pack", "plates", "assemble"]);
  const before = tierCost(without, book);
  const after = tierCost(withIt, book);
  assert.deepEqual(
    after.map((n, i) => Math.round((n - before[i]!) * 100) / 100),
    [1000 * 0.25 + 150, 10000 * 0.25 + 150],
  );
  const line = calcQuote(withIt, book).lines.find((row) => row.id === "assemble");
  assert.equal(line?.amount, 400);
  assert.equal(line?.missing, undefined);
  // no rate in the price book: 0, flagged, and the letter is refused until a rate or a typed amount is there
  const bare = calcQuote({ ...withIt, sale: [3, 1] }, defaultRules());
  assert.equal(bare.lines.find((row) => row.id === "assemble")?.missing, UNPRICED);
  assert.match(customerBlock(bare), /הקמה ידנית: לא הוגדר מחיר/);
  const typed = calcQuote({ ...withIt, sale: [3, 1], prices: { assemble: 500 } }, defaultRules());
  assert.equal(typed.lines.find((row) => row.id === "assemble")?.missing, undefined);
  assert.equal(customerBlock(typed), "");
  // on the letter as a finish
  assert.match(finishesText(withIt, book), /הקמה ידנית/);
});

test("custom steps: fixed and per-1000 add exactly to every tier, per sheet × sheets; removing them restores the total; not doubled on side B", () => {
  const book = defaultRules();
  const base = job({ sale: [3, 1] });
  const plain = calcQuote(base, book);
  const withSteps = calcQuote({ ...base, customSteps: [{ name: "הדבקת מגנט", per: "fixed", price: 250 }, { name: "ספירה ידנית", per: "k", price: 40 }, { name: "ליטוש", per: "sheet", price: 0.1 }] }, book);
  withSteps.tiers.forEach((tier, i) => {
    const was = plain.tiers[i]!;
    const added = 250 + (tier.qty / 1000) * 40 + tier.sheets * 0.1;
    assert.equal(Math.round((tier.cost - was.cost) * 100) / 100, Math.round(added * 100) / 100, `tier ${tier.qty}`);
    assert.ok(tier.lines.some((row) => row.id === "custom:0" && row.label === "הדבקת מגנט" && row.amount === 250));
    assert.ok(tier.unitCost > was.unitCost);
  });
  assert.equal(withSteps.tiers[1]!.lines.find((row) => row.id === "custom:1")?.amount, 400);
  // a row with no name or no price does not count
  const half = calcQuote({ ...base, customSteps: [{ name: "", per: "fixed", price: 999 }, { name: "בלי מחיר", per: "fixed", price: 0 }] }, book);
  assert.deepEqual(half.tiers.map((tier) => tier.cost), plain.tiers.map((tier) => tier.cost));
  // removed → back to the same total
  const removed = calcQuote({ ...base, customSteps: [] }, book);
  assert.deepEqual(removed.tiers.map((tier) => tier.cost), plain.tiers.map((tier) => tier.cost));
  // two-sided mount: the custom step is priced once, not again on side B
  const mounted = job({ twoSided: true, picks: { mount: "b2b" } }, ["print", "die", "mount", "strip", "pack", "plates"]);
  const mountedPlain = calcQuote(mounted, book).tiers[0]!.cost;
  const mountedStep = calcQuote({ ...mounted, customSteps: [{ name: "שלב", per: "fixed", price: 100 }] }, book).tiers[0]!;
  assert.equal(Math.round((mountedStep.cost - mountedPlain) * 100) / 100, 100);
  assert.equal(mountedStep.lines.filter((row) => row.label.startsWith("שלב")).length, 1);
  // on the letter by name
  assert.match(finishesText({ ...base, customSteps: [{ name: "הדבקת מגנט", per: "fixed", price: 250 }] }, book), /הדבקת מגנט/);
});

test("custom steps are read back from the saved JSON (bad rows cleaned)", () => {
  const back = readQuoteInput({ ...job(), customSteps: [{ name: " שלב א ", per: "k", price: "12.5" }, { name: "שלב ב", per: "weird", price: -3 }, "x"] });
  assert.deepEqual(back.customSteps, [
    { name: "שלב א", per: "k", price: 12.5 },
    { name: "שלב ב", per: "fixed", price: 0 },
  ]);
  assert.deepEqual(readQuoteInput({ ...job(), customSteps: undefined }).customSteps, []);
});

test("a saved quote reloads with its custom steps and manual assembly, and the same price", async () => {
  const uid = `qc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בודק הצעות", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל שלבים" }));
  const input: QuoteInput = {
    ...job({ customer: `לקוח שלבים ${crypto.randomUUID().slice(0, 4)}`, description: "קופסה עם מגנט", tiers: [5000], qty: 5000, sale: [2.5], paymentTerms: "שוטף + 60" }, ["print", "die", "glue", "strip", "pack", "plates", "assemble"]),
    prices: { assemble: 320 },
    customSteps: [
      { name: "הדבקת מגנט", per: "fixed", price: 250 },
      { name: "ספירה ידנית", per: "k", price: 40 },
    ],
  };
  const saved = must(await quotes.saveQuote({ input, id: "" }));
  const back = must(await quotes.getQuote(saved.id)).quote;
  assert.deepEqual(back.input.customSteps, input.customSteps);
  assert.equal(back.input.steps.assemble, true);
  const book = must(await quotes.getQuoteRules());
  const calc = calcQuote(back.input, book);
  assert.deepEqual(calc.lines.filter((row) => row.id.startsWith("custom:")).map((row) => [row.label, row.amount]), [["הדבקת מגנט", 250], ["ספירה ידנית", 200]]);
  assert.equal(calc.lines.find((row) => row.id === "assemble")?.amount, 320);
  assert.equal(calc.cost, calcQuote(input, book).cost);
});
