// תמחור אוטומטי להצעת מחיר: עשר הבדיקות של הבקשה, והשוואה לשלוש הצעות אקסל אמיתיות (docs/quote-pricing-model.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { calcQuote, customerBlock, customerUnit, upsFromTyping, defaultSideB, emptyQuote, letterRows, perCartonByVolume, quoteInstructions, readQuoteInput, salesFromMargin, sheetPrice, sheetsPerPalletByThickness, STEPS, type QuoteInput, type StepId } from "@/lib/mes/quote";
import { PAYMENT_TERMS, quoteNotes, quoteTerms } from "@/lib/mes/rules/payment-terms";
import { quoteDocFromQuote, safeSvg } from "@/lib/mes/rules/quote-doc";
import { defaultRules, parseRules, RULES_VERSION } from "@/lib/mes/quote-rules";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const BOOK = defaultRules();

function job(over: Partial<QuoteInput> = {}, steps: StepId[] = ["print", "varnish", "die", "glue", "strip", "pack", "plates"]): QuoteInput {
  const base = emptyQuote();
  const on = { ...base.steps };
  for (const key of Object.keys(on) as StepId[]) on[key] = steps.includes(key);
  return {
    ...base,
    customer: "לקוח בדיקה",
    tiers: [1000, 10000],
    qty: 1000,
    ups: 4,
    sheetW: 72,
    sheetL: 102,
    gsm: 300,
    paperId: "duplex-white",
    colors: 4,
    process: true,
    dot: "DOT 5555",
    newDie: false,
    sheetsPerPallet: 1800,
    perCarton: 200,
    steps: on,
    ...over,
  };
}

const line = (calc: ReturnType<typeof calcQuote>, tier: number, id: string) => calc.tiers[tier]!.lines.find((row) => row.id === id);

test("1. same job at 1,000 and 10,000: the unit cost at 10,000 is lower — plates and setup are spread", () => {
  const calc = calcQuote(job(), BOOK, true);
  const [small, big] = calc.tiers;
  assert.ok(small && big);
  assert.ok(big.unitCost < small.unitCost, `${big.unitCost} < ${small.unitCost}`);
  assert.equal(line(calc, 0, "plates")!.amount, line(calc, 1, "plates")!.amount, "plates do not depend on quantity");
});

test("2. one unit per sheet against four: paper and printing about ×4 before the fixed waste", () => {
  const four = calcQuote(job({ tiers: [20000], ups: 4, waste: 0 }), BOOK, true);
  const one = calcQuote(job({ tiers: [20000], ups: 1, waste: 0 }), BOOK, true);
  assert.equal(one.tiers[0]!.sheets, 4 * four.tiers[0]!.sheets);
  assert.equal(line(one, 0, "paper")!.amount, Math.round(4 * line(four, 0, "paper")!.amount * 100) / 100);
  // הדפסה = (גיליונות − 1000) × ריצה + הכנה: כל גיליון נוסף עולה אותה ריצה, וההכנה קבועה —
  // לכן הסך עולה פחות מפי 4 (ההכנה ו־1000 הגיליונות הראשונים לא מוכפלים)
  const run = BOOK.stations.find((s) => s.stepId === "print")!.run[one.levels.find((l) => l.stepId === "print")!.used];
  const extra = one.tiers[0]!.sheets - four.tiers[0]!.sheets;
  assert.equal(Math.round((line(one, 0, "print")!.amount - line(four, 0, "print")!.amount) * 100) / 100, Math.round(extra * run * 100) / 100);
  const printRatio = line(one, 0, "print")!.amount / line(four, 0, "print")!.amount;
  assert.ok(printRatio > 2.5 && printRatio < 4, `print ×${printRatio.toFixed(2)}`);
  // עם הפחת הקבוע (250) היחס יורד מתחת ל־4
  const withWaste = calcQuote(job({ tiers: [20000], ups: 1 }), BOOK, true).tiers[0]!.sheets / calcQuote(job({ tiers: [20000], ups: 4 }), BOOK, true).tiers[0]!.sheets;
  assert.ok(withWaste > 3.5 && withWaste < 4);
});

test("3. sheet 72×102 against 51×72, same gsm and ton: sheet price in the ratio of the areas", () => {
  const big = sheetPrice(72, 102, 300, 4300);
  const small = sheetPrice(51, 72, 300, 4300);
  assert.equal(Math.round((big / small) * 1e9) / 1e9, Math.round(((72 * 102) / (51 * 72)) * 1e9) / 1e9);
  const a = calcQuote(job({ sheetW: 72, sheetL: 102 }), BOOK, true);
  const b = calcQuote(job({ sheetW: 51, sheetL: 72 }), BOOK, true);
  assert.ok(Math.abs(a.sheetCost / b.sheetCost - 2) < 1e-9);
});

test("4. foil ticked: a foil line, printing goes up a level, and so does the rest of the job", () => {
  const plain = calcQuote(job(), BOOK, true);
  const foil = calcQuote(job({}, ["print", "varnish", "die", "glue", "strip", "pack", "plates", "foil"]), BOOK, true);
  assert.equal(line(plain, 0, "foil"), undefined);
  assert.ok(line(foil, 0, "foil")!.amount > 0);
  const lv = (calc: typeof plain, id: string) => calc.levels.find((row) => row.stepId === id)!.used;
  // העבודה הרגילה היא עבודה חוזרת (מבלט במחסן) — קלה; פויל מבטל את זה ומעלה רמה
  assert.equal(lv(plain, "print"), "easy");
  assert.equal(lv(foil, "print"), "hard");
  assert.equal(lv(foil, "varnish"), "hard", "foil raises the whole job");
  // בלי עבודה חוזרת: רגיל → קשה
  const fresh = calcQuote(job({ newDie: true }, ["print", "die", "foil"]), BOOK, true);
  assert.equal(lv(calcQuote(job({ newDie: true }, ["print", "die"]), BOOK, true), "print"), "normal");
  assert.equal(lv(fresh, "print"), "hard");
  assert.equal(lv(foil, "die"), "hard");
  assert.ok(line(foil, 0, "print")!.amount > line(plain, 0, "print")!.amount);
});

test("5. die in the store: die line 0 (no line); new die: the fixed amount; plates in both", () => {
  const inStore = calcQuote(job({ newDie: null }), BOOK, true);
  const fresh = calcQuote(job({ newDie: null }), BOOK, false);
  assert.equal(inStore.newDie, false);
  assert.equal(line(inStore, 0, "dieTool"), undefined);
  assert.equal(line(fresh, 0, "dieTool")!.amount, BOOK.stations.find((s) => s.stepId === "dieTool")!.setup.normal);
  assert.ok(line(inStore, 0, "plates")!.amount > 0 && line(fresh, 0, "plates")!.amount > 0);
  // ידני מנצח את המחסן
  assert.ok(line(calcQuote(job({ newDie: true }), BOOK, true), 0, "dieTool")!.amount > 0);
  // אותו כלל מכסה את הקושי: עבודה חוזרת (מבלט במחסן) בלי פויל וחלון — קלה
  assert.equal(inStore.levels.find((row) => row.stepId === "print")!.auto, "easy");
  assert.equal(fresh.levels.find((row) => row.stepId === "print")!.auto, "normal");
});

test("6. double the sheets per pallet: stripping about halves; missing pallet or carton is marked, not a silent zero", () => {
  const one = calcQuote(job({ sheetsPerPallet: 1000 }), BOOK, true);
  const two = calcQuote(job({ sheetsPerPallet: 2000 }), BOOK, true);
  assert.equal(line(two, 1, "strip")!.amount * 2, line(one, 1, "strip")!.amount);
  // גיליונות במשטח שלא נרשמו — לפי עובי; בלי משקל נייר אין עובי, והשורה מסומנת כחסרה
  const guessed = calcQuote(job({ sheetsPerPallet: 0 }), BOOK, true);
  assert.equal(guessed.palletGuess, true);
  assert.ok(line(guessed, 0, "strip")!.amount > 0 && !line(guessed, 0, "strip")!.missing);
  const bare = calcQuote(job({ sheetsPerPallet: 0, perCarton: 0, gsm: 0 }), BOOK, true);
  assert.match(line(bare, 0, "strip")!.missing!, /חסרה כמות במשטח/);
  assert.equal(line(bare, 0, "pack")!.missing, "חסרות יח׳ בקרטון");
  assert.match(customerBlock(bare), /חסר נתון/);
});

test("sheets per pallet by thickness: heavier paper fewer sheets; mounting takes far more room even on lighter paper (Excel: ≈2000 / 1800 / 1600, mounted ≈600)", () => {
  const at = (gsm: number, mount = false) => sheetsPerPalletByThickness({ gsm, steps: { ...emptyQuote().steps, mount } }, BOOK);
  assert.ok(at(270) >= 1900 && at(270) <= 2200, `270 g: ${at(270)}`);
  assert.ok(at(320) >= 1700 && at(320) <= 1900, `320 g: ${at(320)}`);
  assert.ok(at(370) >= 1450 && at(370) <= 1650, `370 g: ${at(370)}`);
  assert.ok(at(220, true) >= 500 && at(220, true) <= 700, `220 g mounted: ${at(220, true)}`);
  assert.ok(at(220, true) < at(400), "mounted 220 g is thicker than plain 400 g");
  // מה שנרשם (אריזה שמורה / ידני) מנצח את ההערכה
  assert.equal(calcQuote(job({ sheetsPerPallet: 900 }), BOOK, true).sheetsPerPallet, 900);
});

test("varnish depends mainly on the sheet size; setup by level for print and die", () => {
  const big = calcQuote(job({ sheetW: 72, sheetL: 102, tiers: [20000] }), BOOK, true);
  const small = calcQuote(job({ sheetW: 51, sheetL: 72, tiers: [20000] }), BOOK, true);
  assert.ok(line(big, 0, "varnish")!.amount > line(small, 0, "varnish")!.amount * 1.2);
  const print = BOOK.stations.find((s) => s.stepId === "print")!.setup;
  const die = BOOK.stations.find((s) => s.stepId === "die")!.setup;
  assert.ok(print.easy < print.normal && print.normal < print.hard);
  assert.ok(die.easy < die.normal && die.normal < die.hard && die.hard > 800);
});

test("packing by carton size: regular by default, a big carton is picked by hand (hard); an optional threshold can make it automatic", () => {
  const rates = BOOK.stations.find((s) => s.stepId === "pack")!.run;
  const cartons0 = Math.ceil(10000 / 200);
  assert.equal(line(calcQuote(job({ cartonsPerPallet: 20 }), BOOK, true), 1, "pack")!.amount, cartons0 * rates.normal, "off by default");
  assert.equal(line(calcQuote(job({ cartonsPerPallet: 20, levels: { pack: "hard" } }), BOOK, true), 1, "pack")!.amount, cartons0 * rates.hard, "big carton by hand");
  const withRule = { ...BOOK, bigCartonPallet: 30 };
  const small = calcQuote(job({ cartonsPerPallet: 60 }), withRule, true);
  const large = calcQuote(job({ cartonsPerPallet: 20 }), withRule, true);
  const cartons = Math.ceil(10000 / 200);
  assert.equal(line(small, 1, "pack")!.amount, cartons * rates.normal);
  assert.equal(line(large, 1, "pack")!.amount, cartons * rates.hard);
  assert.equal(line(calcQuote(job({ cartonsPerPallet: 20, levels: { pack: "normal" } }), withRule, true), 1, "pack")!.amount, cartons * rates.normal);
});

test("8. sale price typed by hand: the cost does not move, the margin follows", () => {
  const input = job();
  const before = calcQuote(input, BOOK, true);
  const sale = salesFromMargin(before, 20);
  const filled = calcQuote({ ...input, sale }, BOOK, true);
  assert.equal(filled.tiers[0]!.cost, before.tiers[0]!.cost);
  // המחיר מעוגל ל־0.05 הקרוב (בעלים 23.11): המרווח קרוב ל־20, לא בהכרח מעליו
  assert.ok(Math.abs(filled.tiers[0]!.margin! - 20) <= 1, `${filled.tiers[0]!.margin}`);
  const edited = calcQuote({ ...input, sale: [sale[0]! * 1.5, sale[1]!] }, BOOK, true);
  assert.equal(edited.tiers[0]!.cost, before.tiers[0]!.cost, "cost unchanged");
  assert.equal(edited.tiers[1]!.margin, filled.tiers[1]!.margin, "the other tier keeps its price");
  assert.ok(edited.tiers[0]!.margin! > 70, `${edited.tiers[0]!.margin}`);
  assert.equal(customerBlock(edited), "");
});

test("9. the customer letter: quantities and sale prices only — no cost, setup or plates", () => {
  const input = { ...job(), sale: [2.5, 0.9] };
  assert.deepEqual(letterRows(input), [
    { qty: 1000, unit: 2.5, total: 2500 },
    { qty: 10000, unit: 0.9, total: 9000 },
  ]);
  // המכתב — אחד לכל ההצעות (בעלים 25.10): הרכיב, הבונה ומסך ההצעות לא מזכירים מחיר פנימי
  for (const file of ["src/components/quote-letter.tsx", "src/components/quote-doc.tsx", "src/lib/mes/rules/quote-doc.ts"]) {
    const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    for (const word of ["עלות", "הכנה", "פלטות", "מרווח", "calcQuote", "unitCost", ".lines"]) assert.ok(!source.includes(word), `${file} mentions ${word}`);
  }
  assert.match(readFileSync("src/lib/mes/rules/quote-doc.ts", "utf8"), /card\?\.foreign/, "VAT from the customer card");
});

/* ───── 10: שלוש הצעות מהאקסל ───── */

type ExcelQuote = { file: string; input: QuoteInput; excel: { qty: number; sum: number; lines: Record<string, number> }[] };

const EXCEL: ExcelQuote[] = [
  {
    file: "חמישייה טורבר.xlsx",
    input: job({ dot: "", tiers: [1000, 5000], ups: 6, sheetW: 60, sheetL: 45, gsm: 295, ton: 4000, tonManual: true, sheetsPerPallet: 2000, perCarton: 250, shipZone: "sharon", glueType: "straight" }, ["print", "varnish", "die", "glue", "strip", "pack", "plates", "ship"]),
    excel: [
      { qty: 1000, sum: 2553.2, lines: { paper: 132.75, print: 412.5, varnish: 153.33, die: 712.5, glue: 350, strip: 52.08, pack: 40, plates: 400, ship: 300 } },
      { qty: 5000, sum: 3462.2, lines: { paper: 345.15, print: 512.5, varnish: 206.67, die: 812.5, glue: 550, strip: 135.42, pack: 200, plates: 400, ship: 300 } },
    ],
  },
  {
    file: "לקוח ד לאנץ סופגניות.xlsx",
    input: job({ dot: "", tiers: [10000, 7000], ups: 3, sheetW: 72, sheetL: 102, gsm: 350, ton: 4600, tonManual: true, sheetsPerPallet: 1600, perCarton: 300, shipZone: "sharon", glueType: "auto" }, ["print", "varnish", "die", "glue", "strip", "pack", "plates", "ship"]),
    excel: [
      { qty: 10000, sum: 10251.5, lines: { paper: 4236.88, print: 1037.5, varnish: 508.33, glue: 2000, die: 1087.5, strip: 447.92, pack: 333.33, plates: 300, ship: 300 } },
      { qty: 7000, sum: 7944.1, lines: { paper: 3054.49, print: 887.5, varnish: 408.33, glue: 1550, die: 937.5, strip: 322.92, pack: 233.33, plates: 300, ship: 250 } },
    ],
  },
  {
    file: "סרמוני עוגיות.xlsx",
    input: job({ dot: "", tiers: [5000, 10000, 20000], ups: 4, sheetW: 72, sheetL: 51, gsm: 300, ton: 5500, tonManual: true, sheetsPerPallet: 1800, perCarton: 400, shipZone: "sharon", glueType: "straight" }, ["print", "varnish", "lam", "uv", "die", "glue", "strip", "pack", "plates", "ship"]),
    excel: [
      { qty: 5000, sum: 5611.3, lines: { paper: 908.82, print: 550, varnish: 290, lam: 600, uv: 1450, die: 550, glue: 550, strip: 125, pack: 87.5, plates: 250, ship: 250 } },
      { qty: 10000, sum: 8560.3, lines: { paper: 1666.17, print: 675, varnish: 365, lam: 1100, uv: 2325, die: 675, glue: 850, strip: 229.17, pack: 175, plates: 250, ship: 250 } },
      { qty: 20000, sum: 14458.4, lines: { paper: 3180.87, print: 925, varnish: 515, lam: 2100, uv: 4075, die: 925, glue: 1450, strip: 437.5, pack: 350, plates: 250, ship: 250 } },
    ],
  },
];

test("10. three real Excel quotes: unit cost close to the Excel cost row (SUM), gaps explained line by line", () => {
  const report: string[] = [];
  for (const q of EXCEL) {
    const calc = calcQuote(q.input, BOOK, true);
    report.push(`\n${q.file}`);
    q.excel.forEach((ex, i) => {
      const tier = calc.tiers[i]!;
      assert.equal(tier.qty, ex.qty);
      const excelUnit = ex.sum / ex.qty;
      const gap = tier.unitCost / excelUnit - 1;
      report.push(`  ${ex.qty}: מערכת ${tier.unitCost.toFixed(4)} · אקסל ${excelUnit.toFixed(4)} · פער ${(gap * 100).toFixed(1)}%`);
      const rows = Object.entries(ex.lines)
        .map(([id, value]) => ({ id, ours: tier.lines.find((row) => row.id === id)?.amount ?? 0, value }))
        .filter((row) => Math.abs(row.ours - row.value) >= 50)
        .sort((a, b) => Math.abs(b.ours - b.value) - Math.abs(a.ours - a.value));
      for (const row of rows) report.push(`     ${row.id}: ${row.ours.toFixed(0)} מול ${row.value.toFixed(0)} (${row.ours - row.value > 0 ? "+" : ""}${(row.ours - row.value).toFixed(0)})`);
      // נייר — אותה נוסחה בדיוק (בלי עיגול הגיליונות של המערכת)
      const paper = tier.lines.find((row) => row.id === "paper")!.amount;
      assert.ok(Math.abs(paper - ex.lines.paper!) / ex.lines.paper! < 0.01, `paper ${paper} vs ${ex.lines.paper}`);
      assert.ok(Math.abs(gap) < 0.15, `${q.file} ${ex.qty}: ${(gap * 100).toFixed(1)}%`);
    });
  }
  // סרמוני תומחרה באקסל ברמה קלה בכל התחנות (שטאנץ 0.10+500, הדבקה 0.06+250, פלטות 250): אותו דבר במערכת — שינוי רמה לתחנה
  const ceremony = EXCEL[2]!;
  const easy = calcQuote({ ...ceremony.input, levels: { print: "easy", varnish: "easy", die: "easy", glue: "easy", plates: "easy" } }, BOOK, true);
  ceremony.excel.forEach((ex, i) => {
    const gap = easy.tiers[i]!.unitCost / (ex.sum / ex.qty) - 1;
    report.push(`  סרמוני ברמה קלה, ${ex.qty}: פער ${(gap * 100).toFixed(1)}%`);
    assert.ok(Math.abs(gap) < 0.08, `${(gap * 100).toFixed(1)}% — the rest is the shipping line`);
  });
  console.log(report.join("\n"));
});

/* ───── 7: מחירון השתנה — טיוטה מחושבת מחדש, הצעה שנשלחה לא ───── */

async function plant() {
  const uid = `qp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מכירות", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל תמחור" }));
}

test("7. price list changes: a draft is recalculated, a quote that was sent does not move", async () => {
  const me = await plant();
  const { fakeGmailOut, resetGmailOut } = await import("./gmail-out.ts");
  const { jpegsToPdf, toBase64 } = await import("@/lib/mes/jpeg-pdf");
  const sent: unknown[] = [];
  await fakeGmailOut(me.plantId, sent as never);
  try {
    const input = { ...job({ dot: "", newDie: true }), customer: `לקוח ${crypto.randomUUID().slice(0, 4)}`, sale: [3, 1.2], paymentTerms: "שוטף + 60" };
    const draft = must(await quotes.saveQuote({ input, id: "" }));
    const toSend = must(await quotes.saveQuote({ input: { ...input, description: "נשלחת" }, id: "" }));
    // אי אפשר לשלוח בלי מחיר מכירה לכל כמות
    const bare = must(await quotes.saveQuote({ input: { ...input, sale: [3] }, id: "" }));
    const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x20, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
    const pdf = toBase64(jpegsToPdf([JPEG]));
    const refused = await quotes.sendQuote({ id: bare.id, to: ["a@cust.test"], contactId: "", pdf });
    assert.equal(refused.ok, false);
    assert.match((refused as { error: string }).error, /חסר מחיר מכירה/);
    must(await quotes.sendQuote({ id: toSend.id, to: ["a@cust.test"], contactId: "", pdf }));

    const book0 = must(await quotes.getQuoteRules());
    const costOf = async (id: string) => {
      const card = must(await quotes.getQuote(id)).quote;
      return calcQuote(card.input, card.book ?? must(await quotes.getQuoteRules())).tiers[0]!.cost;
    };
    const draftBefore = await costOf(draft.id);
    const sentBefore = await costOf(toSend.id);
    // מחיר הנייר עולה
    must(await quotes.saveQuoteRules({ ...book0, papers: book0.papers.map((p) => (p.id === "duplex-white" ? { ...p, ton: p.ton * 2 } : p)) }));
    const draftAfter = await costOf(draft.id);
    const sentAfter = await costOf(toSend.id);
    assert.ok(draftAfter > draftBefore, `draft recalculated: ${draftBefore} → ${draftAfter}`);
    assert.equal(sentAfter, sentBefore, "the sent quote keeps the price list it was sent with");
    // המחיר ללקוח לא תלוי במחירון בכלל
    const sentCard = must(await quotes.getQuote(toSend.id)).quote;
    assert.deepEqual(letterRows(sentCard.input).map((row) => row.unit), [3, 1.2]);
    // הזמנה מהמדרגה השנייה: הכמות והמחיר שלה
    must(await quotes.convertQuote({ id: toSend.id, tier: 1 }));
    const order = (await raw(`select qty_ordered, spec from orders where quote_id = $1`, [toSend.id]))[0] as { qty_ordered: number; spec: string };
    assert.equal(Number(order.qty_ordered), 10000);
    assert.equal(JSON.parse(order.spec).unitPrice, "1.2");
  } finally {
    await resetGmailOut(me.plantId);
  }
});

test("old saved price list: untouched stations take the Excel opening rates, an edited one keeps its price", () => {
  const old = {
    stations: [
      { stepId: "print", hasSetup: true, runUnit: "sheet", setup: { easy: 200, normal: 250, hard: 350 }, run: { easy: 0.1275, normal: 0.15, hard: 0.225 }, options: [] },
      { stepId: "die", hasSetup: true, runUnit: "sheet", setup: { easy: 200, normal: 900, hard: 350 }, run: { easy: 0.1275, normal: 0.15, hard: 0.225 }, options: [] },
      { stepId: "plates", hasSetup: false, runUnit: "sheet", setup: { easy: 200, normal: 250, hard: 350 }, run: { easy: 0, normal: 0, hard: 0 }, each: 150, options: [] },
    ],
  };
  const book = parseRules(old);
  assert.equal(book.version, RULES_VERSION);
  const print = book.stations.find((s) => s.stepId === "print")!;
  assert.deepEqual([print.setup.normal, print.run.normal, print.included], [600, 0.15, 1000], "never edited → opening rates");
  const die = book.stations.find((s) => s.stepId === "die")!;
  assert.deepEqual([die.setup.normal, die.included], [900, 0], "edited → kept, same meaning as before");
  assert.equal(book.stations.find((s) => s.stepId === "plates")!.each, 0, "default per-plate price → fixed amount");
});

/* ───── משוב 19.10: חלון אחד, סוג דיו, UV משי, קישור לתחנות בייצור ───── */

test("window and window-glue were the same work: one window station; an old quote with window-glue reads as window", () => {
  assert.equal(STEPS.some((step) => (step.id as string) === "windowGlue"), false);
  const old = readQuoteInput({ ...job(), steps: { print: true, windowGlue: true } });
  assert.equal(old.steps.window, true);
  assert.equal(STEPS.find((step) => step.id === "uv")!.label, "UV משי");
});

test("ink: metallic < UV printing, each on top of the print price; an old 'metallic' quote reads as metallic. The fifth colour is a colour, not an ink (user, 19.10): an old 'fifth' quote reads as 5 colours", () => {
  const print = (ink: QuoteInput["ink"]) => line(calcQuote(job({ ink, tiers: [10000] }), BOOK, true), 0, "print")!.amount;
  assert.ok(print("") < print("metallic") && print("metallic") < print("uv"), `${print("")} ${print("metallic")} ${print("uv")}`);
  assert.ok(!BOOK.inks.some((ink) => ink.id === "fifth"), "no 'fifth colour' in the ink list");
  const fifthOld = readQuoteInput({ ...job({ colors: 4 }), ink: "fifth" });
  assert.deepEqual([fifthOld.colors, fifthOld.ink], [5, ""], "an old fifth-colour quote is 5 colours");
  assert.equal(calcQuote(fifthOld, BOOK, true).levels.find((l) => l.stepId === "print")?.auto, "hard", "5 colours — hard print, as before");
  // הצעה ישנה: אין שדה ink, רק metallic
  const { ink: _ink, ...old } = job();
  assert.equal(readQuoteInput({ ...old, metallic: true }).ink, "metallic");
});

test("every quote station goes to a production station: by the link in the price list, only active stages, same in convert and copy", async () => {
  const me = await plant();
  const book0 = must(await quotes.getQuoteRules());
  // ידית → הדבקה (במקום אריזה); UV משי — התחנה מושבתת במפעל
  must(await quotes.saveQuoteRules({ ...book0, stations: book0.stations.map((s) => (s.stepId === "handle" ? { ...s, stage: "glue" } : s)) }));
  await raw(`update plant_stages set active = false where plant_id = $1 and id = 'uv'`, [me.plantId]);
  const input = { ...job({ dot: "", newDie: true }, ["print", "uv", "die", "handle"]), customer: `לקוח ${crypto.randomUUID().slice(0, 4)}`, sale: [3, 1.2] };
  const saved = must(await quotes.saveQuote({ input, id: "" }));
  // העתקת תהליך מהצעה (פתיחת פקע)
  const { loadQuote } = await import("@/lib/mes/api/copy");
  const { getSql } = await import("@/lib/db");
  const copied = await loadQuote(await getSql(), me.plantId, saved.id);
  assert.ok(copied.route.includes("glue"), `handle → glue: ${copied.route.join(",")}`);
  assert.ok(!copied.route.includes("uv"), "inactive stage left out");
  // packing is there anyway — required in every job (owner 28.10); the handle itself went to gluing
  assert.equal(copied.route.filter((c) => c === "pack").length, 1, `packing once: ${copied.route.join(",")}`);
  // הפיכה להזמנה — אותו מסלול
  must(await quotes.convertQuote(saved.id));
  const steps = (await raw(
    `select s.center_id from route_steps s join work_orders w on w.id = s.work_order_id join orders o on o.id = w.order_id where o.quote_id = $1 order by s.seq`,
    [saved.id],
  )) as { center_id: string }[];
  assert.deepEqual(steps.map((s) => s.center_id), copied.route);
});

test("mounting (user, 19.10): three types — on single-face (one sheet), duplex with single-face and back-to-back (a sheet for side B: paper, printing and plates of its own); 'two-sided' with mounting means side B, not printing both faces of one sheet", () => {
  const steps: StepId[] = ["print", "mount", "die", "plates"];
  const at = (over: Partial<QuoteInput>) => calcQuote(job({ tiers: [5000], sheetsPerPallet: 0, ...over }, steps), BOOK, true);
  const area = (72 * 102) / 10_000;
  const sheets = Math.ceil(5000 / 4) + 250;
  const cost = (run: number, perM2: number) => Math.round(sheets * (run + perM2 * area) * 100) / 100;
  // לח״צ (גל E) — גיליון אחד, 0.78 + 1.15 למ״ר כמו באקסל
  const regular = at({});
  assert.ok(!regular.lines.some((l) => l.id.startsWith("b:")), "no side B");
  assert.equal(line(regular, 0, "mount")!.amount, cost(0.78, 1.15), "single-face, E flute: 0.78 + 1.15 per m²");
  assert.match(line(regular, 0, "mount")!.grade, /הצמדה לח״צ · גל E/);
  // דו־צדדי + הצמדה → דו״צ עם ח״צ: נייר, הדפסה ופלטות לצד B; צד A מודפס פעם אחת
  const duplex = at({ twoSided: true });
  const ids = duplex.lines.map((l) => l.id);
  for (const id of ["b:paper", "b:print", "b:plates"]) assert.ok(ids.includes(id), `${id} in ${ids.join(",")}`);
  assert.equal(line(duplex, 0, "print")!.amount, line(regular, 0, "print")!.amount, "side A printed once (not ×2 on the same sheet)");
  assert.equal(line(duplex, 0, "b:paper")!.amount, line(duplex, 0, "paper")!.amount, "side B paper like side A by default");
  assert.match(line(duplex, 0, "mount")!.grade, /דו״צ עם ח״צ · גל E/);
  assert.equal(line(duplex, 0, "mount")!.amount, cost(1.11, 1.93), "duplex = single-face + gluing the other side");
  // בלי הצמדה — דו־צדדי הוא אותו גיליון משני הצדדים (כמו קודם)
  const noMount = calcQuote(job({ tiers: [5000], twoSided: true }, ["print", "die", "plates"]), BOOK, true);
  assert.ok(!noMount.lines.some((l) => l.id.startsWith("b:")));
  assert.match(line(noMount, 0, "print")!.grade, /דו־צדדי/);
  // גב אל גב: בלי גל — זול יותר, ובמשטח נכנסים יותר גיליונות
  const b2b = at({ twoSided: true, picks: { mount: "b2b" } });
  assert.ok(line(b2b, 0, "mount")!.amount < line(duplex, 0, "mount")!.amount, "back-to-back has no flute");
  assert.doesNotMatch(line(b2b, 0, "mount")!.grade, /גל/);
  assert.ok(b2b.sheetsPerPallet > duplex.sheetsPerPallet, `back-to-back thinner: ${b2b.sheetsPerPallet} vs ${duplex.sheetsPerPallet}`);
  assert.ok(duplex.sheetsPerPallet < regular.sheetsPerPallet, "a second paper makes the mounted sheet thicker");
});

test("flute and back-to-back prices (user, 19.10): B flute costs 0.20 more per m² than E, and is thicker on the pallet; back-to-back is 0.6–0.9 per sheet by the sheet size", () => {
  const steps: StepId[] = ["print", "mount", "die", "plates"];
  const at = (over: Partial<QuoteInput>) => calcQuote(job({ tiers: [5000], sheetsPerPallet: 0, ...over }, steps), BOOK, true);
  const sheets = Math.ceil(5000 / 4) + 250;
  const area = (72 * 102) / 10_000;
  const e = at({});
  const b = at({ picks: { flute: "B" } });
  assert.equal(Math.round((line(b, 0, "mount")!.amount - line(e, 0, "mount")!.amount) * 100) / 100, Math.round(sheets * 0.2 * area * 100) / 100, "B = E + 0.20 per m² of the sheet");
  assert.match(line(b, 0, "mount")!.grade, /גל B \+0\.2 למ״ר/);
  assert.ok(b.sheetsPerPallet < e.sheetsPerPallet, `B flute is thicker: ${b.sheetsPerPallet} vs ${e.sheetsPerPallet}`);
  // דו״צ עם ח״צ גל B — אותה תוספת
  const duplexB = at({ twoSided: true, picks: { mount: "duplex", flute: "B" } });
  assert.ok(line(duplexB, 0, "mount")!.amount > line(at({ twoSided: true }), 0, "mount")!.amount);
  // גב אל גב לפי גודל הגיליון: 50×70 ≈ 0.60, 72×102 ≈ 0.90 לגיליון
  const perSheet = (w: number, l: number) => {
    const q = calcQuote(job({ tiers: [5000], sheetW: w, sheetL: l, twoSided: true, picks: { mount: "b2b" } }, steps), BOOK, true);
    return line(q, 0, "mount")!.amount / q.tiers[0]!.sheets;
  };
  assert.ok(Math.abs(perSheet(50, 70) - 0.6) < 0.02, `50×70: ${perSheet(50, 70)}`);
  assert.ok(Math.abs(perSheet(72, 102) - 0.9) < 0.02, `72×102: ${perSheet(72, 102)}`);
  // המחירון: התוספת לגל B נערכת
  const book = parseRules({ ...BOOK, fluteBArea: 0.35 });
  const priced = calcQuote(job({ tiers: [5000], sheetsPerPallet: 0, picks: { flute: "B" } }, steps), book, true);
  assert.equal(Math.round((line(priced, 0, "mount")!.amount - line(e, 0, "mount")!.amount) * 100) / 100, Math.round(sheets * 0.35 * area * 100) / 100);
});

test("side B is managed by itself (user, 19.10): its own paper, colours, process, ink and finishes, each with its level and price; missing data says 'צד B'", () => {
  const steps: StepId[] = ["print", "varnish", "mount", "die", "plates"];
  const base = job({ tiers: [5000], twoSided: true, colors: 4 }, steps);
  const sideB = { ...defaultSideB(base), colors: 1, process: false, paperId: "duplex-grey", gsm: 250, steps: { ...defaultSideB(base).steps, varnish: false, lam: true } };
  const priced = calcQuote({ ...base, sideB }, BOOK, true);
  const ids = priced.lines.map((l) => l.id);
  assert.ok(ids.includes("b:lam") && !ids.includes("b:varnish"), `side B finishes of its own: ${ids.join(",")}`);
  assert.ok(ids.includes("varnish"), "side A keeps its varnish");
  assert.equal(priced.levelsB.find((l) => l.stepId === "print")?.auto, "easy", "1 colour without process — easy print on side B");
  assert.ok(line(priced, 0, "b:paper")!.amount < line(priced, 0, "paper")!.amount, "lighter, cheaper paper on side B");
  assert.ok(line(priced, 0, "b:plates")!.amount <= line(priced, 0, "plates")!.amount);
  // מחיר ידני לצד B
  const manual = calcQuote({ ...base, sideB: { ...sideB, prices: { lam: 999 } } }, BOOK, true);
  assert.equal(line(manual, 0, "b:lam")!.amount, 999);
  // נשמר ונקרא חזרה
  const back = readQuoteInput(JSON.parse(JSON.stringify({ ...base, sideB })));
  assert.deepEqual([back.sideB?.colors, back.sideB?.paperId, back.sideB?.steps.lam], [1, "duplex-grey", true]);
});

test("a mounted two-sided quote becomes an order with side B as job D (user, 19.10): D's route is side B's own printing and finishes up to the mounting, its spec has side B's paper and colours", async () => {
  await plant();
  const base = job({ tiers: [5000], twoSided: true, dot: "", newDie: true }, ["print", "varnish", "mount", "die", "glue", "plates"]);
  const sideB = { ...defaultSideB(base), colors: 2, gsm: 250, steps: { ...defaultSideB(base).steps, lam: true } };
  const input = { ...base, sideB, customer: `לקוח ${crypto.randomUUID().slice(0, 4)}`, sale: [3] };
  const saved = must(await quotes.saveQuote({ input, id: "" }));
  const done = must(await quotes.convertQuote(saved.id));
  // הפקע מההצעה כבר נפתחה: במסך השחרור, לא במסך הפתיחה
  assert.ok(must(await api.listRelease()).some((r) => r.id === done.woId), "a converted quote is on the release screen");
  assert.ok(!must(await api.listOpenOrders()).some((r) => r.jobNo === done.jobNo), "and not on the open screen");
  // מספרי פקע חוזרים בין המפעלים של הבדיקות — תמיד עם המפעל של ההצעה
  const [{ plant_id: plantId }] = (await raw(`select plant_id from quotes where id = $1`, [saved.id])) as { plant_id: string }[];
  const route = async (woNo: string) =>
    ((await raw(`select s.center_id from route_steps s join work_orders w on w.id = s.work_order_id where w.wo_no = $1 and w.plant_id = $2 order by s.seq`, [woNo, plantId])) as { center_id: string }[]).map((r) => r.center_id);
  const a = await route(done.jobNo);
  const b = await route(`${done.jobNo}D`);
  assert.ok(a.includes("mount") && a.includes("die") && a.includes("glue"), `side A: ${a.join(",")}`);
  assert.ok(b.length > 0, "side B job D exists");
  assert.equal(b.at(-1), "mount", `side B ends at mounting: ${b.join(",")}`);
  assert.ok(b.includes("lam") && !b.includes("varnish") && !b.includes("die"), `side B has its own finishes: ${b.join(",")}`);
  const [order] = (await raw(`select o.spec, o.job_type from orders o where o.job_no = $1 and o.plant_id = $2`, [`${done.jobNo}D`, plantId])) as { spec: string; job_type: string }[];
  const spec = JSON.parse(order!.spec);
  assert.deepEqual([order!.job_type, spec.colorsFace, spec.gsm, spec.lamination], ["דו צדדי", "2", "250", "כן"]);
  const [main] = (await raw(`select job_type, spec from orders where job_no = $1 and plant_id = $2`, [done.jobNo, plantId])) as { job_type: string; spec: string }[];
  assert.equal(main!.job_type, "דו צדדי");
  assert.match(JSON.parse(main!.spec).mount, /דו״צ עם ח״צ · גל E/);
});

/* ───── פנטון (22.10): צבעי ספוט — הכנה וריצה לכל צבע מהמחירון, ונספרים בקושי ובפלטות ───── */

test("pantone: each spot colour adds the book's setup and run to printing; colours + pantones set the difficulty and plates; 0 in the book = no charge", () => {
  const book = { ...BOOK, pantone: { setup: 150, run: 0.02 } };
  const base = calcQuote(job({ tiers: [10000], colors: 4 }), book, true);
  const two = calcQuote(job({ tiers: [10000], colors: 4, pantones: 2 }), book, true);
  const sheets = two.tiers[0]!.sheets;
  const counted = Math.max(0, sheets - 1000);
  // אותה רמה בשני המקרים? 4+2 = 6 → קשה; לכן משווים את תוספת הפנטון בנפרד: 2 × (150 + 0.02 × גיליונות מעל 1000)
  const lvl = (c: typeof base) => c.levels.find((row) => row.stepId === "print")!.used;
  assert.equal(lvl(base) === "hard", false);
  assert.equal(lvl(two), "hard", "4 colours + 2 pantones = 6 → hard");
  const hardPlain = calcQuote(job({ tiers: [10000], colors: 4, levels: { print: "hard" } }), book, true);
  assert.equal(Math.round((line(two, 0, "print")!.amount - line(hardPlain, 0, "print")!.amount) * 100) / 100, Math.round(2 * (150 + 0.02 * counted) * 100) / 100);
  assert.equal(two.levels.find((row) => row.stepId === "plates")!.used, "hard");
  // פתיחת המחירון: 0 — פנטון לא מוסיף כסף עד שהמפעל קובע מחיר (רק הקושי)
  assert.deepEqual(BOOK.pantone, { setup: 0, run: 0 });
  const free = calcQuote(job({ tiers: [10000], colors: 2, process: false, pantones: 1 }), BOOK, true);
  const freeBase = calcQuote(job({ tiers: [10000], colors: 2, process: false, levels: { print: free.levels.find((r) => r.stepId === "print")!.used } }), BOOK, true);
  assert.equal(line(free, 0, "print")!.amount, line(freeBase, 0, "print")!.amount);
  // נשמר ונקרא; הצעה ישנה — 0
  assert.equal(readQuoteInput({ ...job(), pantones: 3 }).pantones, 3);
  const { pantones: _p, ...old } = job();
  assert.equal(readQuoteInput(old).pantones, 0);
  assert.deepEqual(parseRules({ version: RULES_VERSION, pantone: { setup: 120, run: 0.01 } }).pantone, { setup: 120, run: 0.01 });
});

/* ───── הוראות לפקע מההצעה (22.10): הבחירה בתחנה נכנסת להוראה ───── */

test("the quote's station choices become the job's instructions: lamination, UV (raised), foil size, emboss, window — on convert and on copy", async () => {
  const me = await plant();
  const book0 = must(await quotes.getQuoteRules());
  const withOptions = {
    ...book0,
    stations: book0.stations.map((s) =>
      s.stepId === "lam"
        ? { ...s, options: [{ id: "soft", name: "סופט טאץ׳", setup: 0, run: 0.9 }] }
        : s.stepId === "uv"
          ? { ...s, options: [{ id: "raised", name: "ספוט מוגבה", setup: 500, run: 0.8 }] }
          : s.stepId === "foil"
            ? { ...s, options: [{ id: "f5", name: "לוגו עד 5×5", setup: 400, run: 0.4 }] }
            : s,
    ),
  };
  must(await quotes.saveQuoteRules(withOptions));
  const input = {
    ...job({ dot: "", newDie: true }, ["print", "lam", "uv", "foil", "emboss", "die", "window"]),
    picks: { lam: "soft", uv: "raised", foil: "f5" },
    customer: `לקוח ${crypto.randomUUID().slice(0, 4)}`,
    sale: [3, 1.2],
  };
  const pure = quoteInstructions(input, withOptions);
  assert.equal(pure.spec.lamination, "סופט טאץ׳");
  assert.deepEqual(pure.traits.uv, { type: "ספוט", raised: "מתנפח" });
  assert.deepEqual(pure.traits.foil, { block: "לוגו עד 5×5", press: "הבלטה" });
  // בלי בחירה — "כן" כמו קודם
  assert.equal(quoteInstructions({ ...input, picks: {} }, withOptions).spec.lamination, "כן");

  const saved = must(await quotes.saveQuote({ input, id: "" }));
  must(await quotes.convertQuote(saved.id));
  const order = (await raw(`select spec, center_traits from orders where quote_id = $1`, [saved.id]))[0] as { spec: string; center_traits: string };
  const spec = JSON.parse(order.spec);
  const traits = JSON.parse(order.center_traits);
  assert.equal(spec.lamination, "סופט טאץ׳");
  assert.equal(spec.foil, "לוגו עד 5×5");
  assert.equal(spec.window, "כן");
  assert.equal(traits.uv.raised, "מתנפח");
  assert.equal(traits.lam.type, "סופט טאץ׳");

  // העתקת תהליך מהצעה לפקע: ממלא רק מה שריק
  const second = must(await quotes.saveQuote({ input: { ...input, description: "שנייה" }, id: "" }));
  const { loadQuote, applyQuoteSpec } = await import("@/lib/mes/api/copy");
  const { getSql } = await import("@/lib/db");
  const { parseSpec } = await import("@/lib/mes/catalog");
  const loaded = await loadQuote(await getSql(), me.plantId, second.id);
  const filled = applyQuoteSpec({ ...parseSpec(""), lamination: "מט" }, loaded);
  assert.equal(filled.lamination, "מט", "what the order already says stays");
  assert.equal(filled.foil, "לוגו עד 5×5");
});

test("a station choice with setup 0 or run 0 follows the job's level; a priced choice keeps its own price", () => {
  const uvOpts = (setup: number, run: number) => ({
    ...BOOK,
    stations: BOOK.stations.map((s) => (s.stepId === "uv" ? { ...s, options: [{ id: "x", name: "רגיל", setup, run }] } : s)),
  });
  const uv = BOOK.stations.find((s) => s.stepId === "uv")!;
  const sheets = calcQuote(job({ tiers: [10000] }, ["print", "uv"]), BOOK, true).tiers[0]!.sheets;
  // עבודה חוזרת (מבלט במחסן) — רמה קלה אוטומטית
  const easyFree = calcQuote(job({ tiers: [10000], picks: { uv: "x" } }, ["print", "uv"]), uvOpts(0, 0), true);
  assert.equal(easyFree.levels.find((r) => r.stepId === "uv")!.used, "easy");
  assert.equal(line(easyFree, 0, "uv")!.amount, Math.round((uv.setup.easy + sheets * uv.run.easy) * 100) / 100, "0 / 0 = by level");
  const priced = calcQuote(job({ tiers: [10000], picks: { uv: "x" } }, ["print", "uv"]), uvOpts(900, 0.9), true);
  assert.equal(line(priced, 0, "uv")!.amount, Math.round((900 + sheets * 0.9) * 100) / 100, "a priced choice keeps its own price");
});

test("a choice priced per level (owner 31.10: \"לכל אחד מהסעיפים יש דרגות קושי — תוסיף הכל בשורה אחד\"): the job's level picks the column, a manual level too; 0 in a column = the station at that level; a choice saved with one price keeps the old way; the book keeps the columns", () => {
  const uv = BOOK.stations.find((s) => s.stepId === "uv")!;
  const withChoice = (option: Record<string, unknown>) => ({ ...BOOK, stations: BOOK.stations.map((s) => (s.stepId === "uv" ? { ...s, options: [option] } : s)) }) as typeof BOOK;
  const perLevel = withChoice({ id: "x", name: "רגיל", setup: 600, run: 0.6, setupBy: { easy: 500, normal: 600, hard: 0 }, runBy: { easy: 0.5, normal: 0.6, hard: 0.9 } });
  const sheets = calcQuote(job({ tiers: [10000] }, ["print", "uv"]), BOOK, true).tiers[0]!.sheets;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  // עבודה חוזרת — רמה קלה אוטומטית: העמודה הקלה של הבחירה
  const easy = calcQuote(job({ tiers: [10000], picks: { uv: "x" } }, ["print", "uv"]), perLevel, true);
  assert.equal(easy.levels.find((r) => r.stepId === "uv")!.used, "easy");
  assert.equal(line(easy, 0, "uv")!.amount, r2(500 + sheets * 0.5));
  // רמה ידנית קשה: הריצה של העמודה הקשה, וההכנה שלה 0 — ההכנה הקשה של התחנה
  const hard = calcQuote(job({ tiers: [10000], picks: { uv: "x" }, levels: { uv: "hard" } as QuoteInput["levels"] }, ["print", "uv"]), perLevel, true);
  assert.equal(line(hard, 0, "uv")!.amount, r2(uv.setup.hard + sheets * 0.9));
  // בחירה שנשמרה עם מחיר אחד: כמו קודם — רמה ידנית חוזרת למחיר הרמה של התחנה
  const single = withChoice({ id: "x", name: "רגיל", setup: 900, run: 0.9 });
  const manual = calcQuote(job({ tiers: [10000], picks: { uv: "x" }, levels: { uv: "hard" } as QuoteInput["levels"] }, ["print", "uv"]), single, true);
  assert.equal(line(manual, 0, "uv")!.amount, r2(uv.setup.hard + sheets * uv.run.hard));
  // המחירון שומר את העמודות; בחירה בלי עמודות נשארת בלי
  const book = parseRules({ ...defaultRules(), stations: defaultRules().stations.map((s) => (s.stepId === "uv" ? { ...s, options: [{ id: "x", name: "רגיל", setupBy: { easy: 500, normal: 600, hard: 0 }, runBy: { easy: 0.5, normal: 0.6, hard: 0.9 } }, { id: "y", name: "מוגבה", setup: 700, run: 0.7 }] } : s)) });
  const [x, y] = book.stations.find((s) => s.stepId === "uv")!.options;
  assert.deepEqual([x!.setup, x!.run, x!.setupBy, x!.runBy], [600, 0.6, { easy: 500, normal: 600, hard: 0 }, { easy: 0.5, normal: 0.6, hard: 0.9 }]);
  assert.deepEqual([y!.setup, y!.run, y!.setupBy, y!.runBy], [700, 0.7, undefined, undefined]);
});

test("paper types (owner 31.10: \"חסר הוספה או הסרה של סוגים\"): the saved list is the list — an added type is offered, priced by its ton and named in the order and the letter, a removed one is gone; a quote keeps the added type; a book saved before keeps the opening types", async () => {
  const { papersOf, paperName, tonFor, quoteTon } = await import("@/lib/mes/quote");
  const { specText } = await import("@/lib/mes/rules/quote-doc");
  const base = defaultRules();
  const kraft = { id: "paper-kraft1", name: "קרטון קראפט", ton: 5200, byGsm: [{ gsm: 400, ton: 5400 }] };
  const book = parseRules({ ...base, papersList: true, papers: [...base.papers.filter((p) => p.id !== "duplex-grey"), kraft] });
  assert.deepEqual(papersOf(book).map((p) => p.name), ["בריסטול אמריקאי", "בריסטול אמריקאי דו״צ", "דופלקס גב לבן / מנילה", "דופלקס גב קראפט", "קרטון קראפט"]);
  assert.equal(paperName("paper-kraft1", book), "קרטון קראפט");
  assert.equal(tonFor(book, "paper-kraft1", 400), 5400, "its own price for a gsm");
  assert.equal(tonFor(book, "paper-kraft1", 350), 5200);
  // ההצעה שומרת את הסוג שנוסף, ומתמחרת לפיו; במכתב ובהזמנה — השם שלו
  const input = readQuoteInput({ ...job({ tiers: [1000], gsm: 350 }), paperId: "paper-kraft1", tonManual: false });
  assert.equal(input.paperId, "paper-kraft1");
  assert.equal(quoteTon(input, book), 5200);
  assert.match(specText(input, book), /^קרטון קראפט 350 גר׳/);
  // מחירון שנשמר לפני: סוגי הפתיחה, עם המחיר שנשמר; שורה לא מוכרת לא נכנסת
  const old = parseRules({ ...base, papersList: undefined, papers: [{ id: "bristol", ton: 7000 }, { id: "x", name: "חדש", ton: 1 }] });
  assert.deepEqual(old.papers.map((p) => [p.id, p.ton]), [["bristol", 7000], ["bristol-2", 7500], ["duplex-white", 4300], ["duplex-grey", 3200], ["duplex-kraft", 4800]]);
  // סוג בלי שם לא נכנס; בלי מחירון — סוגי הפתיחה
  assert.ok(!parseRules({ ...base, papersList: true, papers: [{ id: "a", name: " ", ton: 100 }, ...base.papers] }).papers.some((p) => p.id === "a"));
  assert.equal(papersOf(null).length, 5);
});

/* ───── בעלים 25.10: פירוק, אריזה ומשלוח בלי נתוני אריזה שמורים; תנאי תשלום ───── */

test("units per carton by volume when nothing is saved: calibrated ≈ 250 (72×102, 2 ups, 300 g, straight glue); 4 corners fewer; a saved value wins", () => {
  const steps: StepId[] = ["print", "die", "glue", "pack"];
  const straight = perCartonByVolume(job({ ups: 2, sheetW: 72, sheetL: 102, gsm: 300, glueType: "straight", perCarton: 0 }, steps), BOOK);
  assert.ok(straight >= 220 && straight <= 320, `straight ${straight}`);
  const corners = perCartonByVolume(job({ ups: 2, sheetW: 72, sheetL: 102, gsm: 300, glueType: "c4", perCarton: 0 }, steps), BOOK);
  assert.ok(corners < straight, `4 corners ${corners} < straight ${straight}`);
  const guessed = calcQuote(job({ perCarton: 0, tiers: [10000] }, steps), BOOK, true);
  assert.equal(guessed.cartonGuess, true);
  assert.ok(line(guessed, 0, "pack")!.amount > 0 && !line(guessed, 0, "pack")!.missing);
  assert.match(line(guessed, 0, "pack")!.grade, /לפי הערכה/);
  const saved = calcQuote(job({ perCarton: 120, tiers: [10000] }, steps), BOOK, true);
  assert.deepEqual([saved.cartonGuess, saved.perCarton], [false, 120]);
});

test("a quote with no saved packing data (as from the agent page) still prices stripping, packing and shipping", () => {
  const calc = calcQuote(job({ dot: "", newDie: true, sheetsPerPallet: 0, perCarton: 0, cartonsPerPallet: 0, shipCity: "", tiers: [1000, 3000] }, ["print", "die", "glue", "strip", "pack", "ship", "plates"]), BOOK, null);
  for (const id of ["strip", "pack", "ship"]) {
    for (const tier of [0, 1]) {
      const row = line(calc, tier, id);
      assert.ok(row && row.amount > 0 && !row.missing, `${id} tier ${tier}: ${row?.amount} ${row?.missing ?? ""}`);
    }
  }
  assert.deepEqual(calc.missing, []);
});

test("payment terms: the customer card's unless the quote picks others; a new customer must pick; the letter notes; the order gets them", async () => {
  assert.equal(quoteTerms("", "שוטף + 90"), "שוטף + 90");
  assert.equal(quoteTerms("מזומן", "שוטף + 90"), "מזומן", "picked in the quote wins");
  assert.equal(quoteTerms("", ""), "");
  assert.deepEqual(quoteNotes("שוטף + 60"), ["תנאי תשלום: שוטף + 60", "יתכן סטייה בכמויות של כ־10%. הלקוח מתחייב לשלם את הסטייה."]);
  assert.ok(PAYMENT_TERMS.includes("30% מקדמה, 70% דחוי"));

  const me = await plant();
  const known = `לקוח קיים ${crypto.randomUUID().slice(0, 4)}`;
  const fresh = `לקוח חדש ${crypto.randomUUID().slice(0, 4)}`;
  const knownId = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3)`, [knownId, me.plantId, known]);
  must(await api.saveCustomerSites({ customerId: knownId, docsAddress: "", locations: [], foreign: false, hsCode: "", currency: "", incoterms: "", paymentTerms: "שוטף + 90" }));
  assert.equal(must(await api.customerSites({ id: knownId }))!.paymentTerms, "שוטף + 90");
  assert.equal(must(await api.listCustomers()).find((c) => c.id === knownId)!.paymentTerms, "שוטף + 90");

  const base = { ...job({ dot: "", newDie: true }, ["print", "die"]), sale: [3, 1.2] };
  const { jpegsToPdf, toBase64 } = await import("@/lib/mes/jpeg-pdf");
  const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x20, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
  const pdf = toBase64(jpegsToPdf([JPEG]));
  // לקוח חדש בלי בחירה — לא נשלח
  const bare = must(await quotes.saveQuote({ input: { ...base, customer: fresh }, id: "" }));
  const refused = await quotes.sendQuote({ id: bare.id, to: ["a@cust.test"], contactId: "", pdf });
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /תנאי תשלום/);
  // לקוח חדש שבחר — ההזמנה מקבלת את מה שנבחר
  const picked = must(await quotes.saveQuote({ input: { ...base, customer: fresh, paymentTerms: "30% מקדמה, 70% דחוי" }, id: "" }));
  must(await quotes.convertQuote(picked.id));
  // לקוח קיים בלי בחירה — מהכרטיס
  const fromCard = must(await quotes.saveQuote({ input: { ...base, customer: known }, id: "" }));
  must(await quotes.convertQuote(fromCard.id));
  const termsOf = async (id: string) => JSON.parse(((await raw(`select spec from orders where quote_id = $1`, [id]))[0] as { spec: string }).spec).paymentTerms;
  assert.equal(await termsOf(picked.id), "30% מקדמה, 70% דחוי");
  assert.equal(await termsOf(fromCard.id), "שוטף + 90");
});

/* ───── מכתב אחד (בעלים 25.10: "הפורמט צריך להיות זהה כמו בהצעה החדשה עם השרטוט עם המפרט") ───── */

test("one quote letter: the agent page's format with everything the site letter had — customer card, spec, finishes, sizes, VAT, terms and notes", () => {
  const book = {
    ...BOOK,
    stations: BOOK.stations.map((s) => (s.stepId === "lam" ? { ...s, options: [{ id: "soft", name: "סופט טאץ׳", setup: 0, run: 0 }] } : s)),
  };
  const input = job(
    { customer: "לקוח יב", description: "מארז יין FINCA", itemCode: "W-12", tiers: [12000, 20000], sale: [1.69, 1.5], picks: { lam: "soft" }, glueType: "c4", pantones: 1, gsm: 350, paymentTerms: "" },
    ["print", "lam", "die", "glue", "ship"],
  );
  const card = { address: "דרך היין 4", city: "בנימינה", phone: "04-6000000", contact: "רונן", foreign: false, paymentTerms: "שוטף + 60" };
  const doc = quoteDocFromQuote({ quoteNo: "26/Q00006", date: "2026-10-25", version: 2, description: "", input, book, card, contact: { name: "מיכל", role: "רכש" }, seller: "תם", newDie: true, validDays: 14 });
  assert.equal(doc.to.contact, "מיכל · רכש");
  assert.deepEqual([doc.to.address, doc.to.city, doc.to.phone], ["דרך היין 4", "בנימינה", "04-6000000"]);
  assert.equal(doc.product.title, "מארז יין FINCA · W-12");
  assert.equal(doc.product.spec, "דופלקס גב לבן / מנילה 350 גר׳ · 4 צבעים + 1 פנטון");
  assert.equal(doc.product.finishes, "למינציה סופט טאץ׳ · 4 פינות");
  assert.deepEqual(doc.rows, [
    { qty: 12000, unit: 1.7, total: 20400 }, // 1.69 מעוגל ל־1.7 (בעלים 18.11)
    { qty: 20000, unit: 1.5, total: 30000 },
  ]);
  assert.equal(doc.vatRate, 0.18);
  assert.deepEqual(doc.notes, [
    "המחירים בשקלים, לפני מע״מ. כוללים מבלט (סכין) חדש.",
    "תנאי תשלום: שוטף + 60",
    "יתכן סטייה בכמויות של כ־10%. הלקוח מתחייב לשלם את הסטייה.",
    "אספקה: 21–30 יום עבודה מאישור גרפיקה של הלקוח.",
    "המחיר כולל משלוח.",
    "משטח: 40 ₪. ניתן להחזיר משטח ולקבל זיכוי מלא.",
    "ההצעה בתוקף 14 יום.",
  ]);
  // לקוח חו״ל: בלי מע״מ; מבלט במחסן: בלי "מבלט חדש"; מצילום: שרטוט לאישור
  const photo = { ...input, layout: { from: "photo", settings: { genParams: { L: 250, W: 350, D: 60 } }, files: { die: '<svg viewBox="0 0 10 10"><path class="r-cut" d="M0 0L10 10"/></svg>' } } } as unknown as QuoteInput;
  const abroad = quoteDocFromQuote({ quoteNo: "26/Q00007", date: "2026-10-25", version: 1, description: "", input: photo, book, card: { ...card, foreign: true }, seller: "תם", newDie: false, validDays: 30 });
  assert.equal(abroad.vatRate, 0);
  assert.equal(abroad.notes[0], "המחירים בשקלים, ללא מע״מ.");
  assert.ok(abroad.notes.includes("ההצעה מבוססת על הצילום והמידות שנמסרו; לפני ייצור יישלח שרטוט / דוגמה לאישור."));
  assert.equal(abroad.notes.at(-1), "ההצעה בתוקף 30 יום.");
  assert.equal(abroad.product.dims, "250 × 350 × 60");
  assert.match(abroad.product.svg, /^<svg/);
  // שרטוט שנשמר מהדפדפן — רק ציור
  assert.equal(safeSvg("<svg><script>alert(1)</script></svg>"), "");
  assert.equal(safeSvg('<svg onload="x()"><path/></svg>'), "");
  assert.equal(safeSvg('<svg><a href="https://x.test"><path/></a></svg>'), "");
  assert.equal(safeSvg("<div>x</div>"), "");
  // תוקף ההצעה — במחירון
  assert.equal(BOOK.quoteValidDays, 14);
  assert.equal(parseRules({ version: RULES_VERSION, quoteValidDays: 30 }).quoteValidDays, 30);
});

test("clichés (owner 26.10: \"גלופות נדרשות כשמדובר בעבודה עם תחנת פויל אם יש הטבעה או הבלטה\"): one per foil / embossing, from the price book, not raised by the foil; a typed cost wins; the letter says they are included", () => {
  const plain = calcQuote(job(), BOOK, true);
  assert.equal(plain.tiers[0]!.lines.some((l) => l.id === "cliche"), false, "no clichés without foil or embossing");
  const foil = calcQuote(job({}, ["print", "die", "foil", "plates"]), BOOK, true).tiers[0]!.lines.find((l) => l.id === "cliche")!;
  assert.deepEqual([foil.amount, foil.level], [450, "normal"], "one cliché at the normal rate — the foil raises the job, not its cliché");
  const both = calcQuote(job({}, ["print", "die", "foil", "emboss", "plates"]), BOOK, true).tiers[0]!.lines.find((l) => l.id === "cliche")!;
  assert.equal(both.amount, 900);
  assert.match(both.grade, /2 גלופות × 450/);
  const typed = calcQuote(job({ prices: { cliche: 1234 } }, ["print", "emboss", "plates"]), BOOK, true).tiers[0]!.lines.find((l) => l.id === "cliche")!;
  assert.equal(typed.amount, 1234);
  // a saved price book from before clichés gets the opening rate; the rate is edited like any station
  const old = parseRules({ ...BOOK, stations: BOOK.stations.filter((s) => s.stepId !== "cliche") });
  assert.deepEqual(old.stations.find((s) => s.stepId === "cliche")!.setup, { easy: 300, normal: 450, hard: 700 });
  const doc = (input: QuoteInput, newDie: boolean) =>
    quoteDocFromQuote({ quoteNo: "26/Q1", date: "2026-10-26", version: 1, description: "", input, book: BOOK, seller: "x", newDie, validDays: 14 }).notes[0];
  assert.match(doc(job({}, ["print", "die", "foil"]), true)!, /כוללים מבלט \(סכין\) חדש וגלופות\./);
  assert.match(doc(job({}, ["print", "emboss"]), false)!, /כוללים גלופות\./);
  assert.doesNotMatch(doc(job(), false)!, /גלופות/);
});

test("margins per tier and for the tools (owner 26.10): a tier margin sets its price from the cost; the die / clichés with their own margin; without one — the tier's; back from a price to its margin", async () => {
  const { tierSaleFromMargin, tierMarginOf } = await import("@/lib/mes/quote");
  const calc = calcQuote(job({ newDie: true }, ["print", "die", "foil", "plates"]), BOOK, false);
  const tier = calc.tiers[1]!;
  const tools = tier.lines.filter((l) => l.id === "dieTool" || l.id === "cliche").reduce((s, l) => s + l.amount, 0);
  assert.ok(tools > 0, "a new die and a cliché in the cost");
  // no tool margins: the same as one margin on the whole cost (salesFromMargin)
  assert.equal(tierSaleFromMargin(tier, 15), salesFromMargin(calc, 15)[1]);
  // the die at 40%, the clichés with the tier (15%): the price grows by the die's extra 25% over the units
  const die = tier.lines.find((l) => l.id === "dieTool")!.amount;
  const withDie = tierSaleFromMargin(tier, 15, { dieTool: 40 });
  // מעוגל כלפי מעלה (בעלים 18.11): לכל היותר צעד עיגול אחד מעל המדויק
  const exact = tierSaleFromMargin(tier, 15) + (die * 0.25) / tier.qty;
  assert.ok(withDie >= exact - 0.1 && withDie <= exact + 0.1, `${withDie} vs ${exact}`);
  // the margin back from the price is the tier's own (the die's margin taken out)
  assert.ok(tierMarginOf(tier, withDie, { dieTool: 40 })! >= 15, "the rounded-up price keeps at least the tier's margin");
  assert.equal(tierMarginOf(tier, 0), null);
  // read back from a saved quote; junk dropped
  const read = readQuoteInput({ ...job(), tierMargins: [12, null, "x", 2000], toolMargins: { dieTool: "30", cliche: null, paper: 5 } });
  assert.deepEqual(read.tierMargins, [12, null, null, 1000]);
  assert.deepEqual(read.toolMargins, { dieTool: 30 });
  assert.deepEqual([emptyQuote().tierMargins, emptyQuote().toolMargins], [[], {}]);
});

test("stripping with every die-cut, packing in every job (owner 28.10: \"בכל התמחורים לא מופיע פירוק ואריזה. חייב להיות פירוק בכל עבודה שעוסקת שטאנץ, ובכל עבודה גם אריזה\"): a new, a saved and an agent quote have both and price them; a job without die-cutting is packed but not stripped; a trial plant gets them where it has the station", async () => {
  const { agentQuoteInput } = await import("@/lib/mes/rules/agent");
  const { defaultMachines, defaultStations, floorQuote, openingQuote } = await import("@/modules/trial_demo/rules/trial");
  const on = (input: QuoteInput) => [input.steps.strip, input.steps.pack];
  assert.deepEqual(on(emptyQuote()), [true, true], "a new quote");
  // a quote saved before (or sent) without them
  const saved = readQuoteInput({ ...job({}, ["print", "die", "glue", "plates"]) });
  assert.deepEqual(on(saved), [true, true], "a saved die-cut job");
  const lines = calcQuote(saved, BOOK).lines.map((l) => l.id);
  assert.ok(lines.includes("strip") && lines.includes("pack"), `priced: ${lines.join(", ")}`);
  assert.deepEqual(on(readQuoteInput({ ...job({}, ["print", "cut", "plates"]) })), [false, true], "no die-cutting: packed, not stripped");
  const agent = agentQuoteInput({ style: "ste", styleName: "", params: { L: 80, W: 40, D: 120 }, material: "duplex", gsm: 350, colors: 4, pantones: 0, finishes: {}, glue: "", tiers: [1000] } as never, 4, { w: 70, l: 100 }, BOOK);
  assert.deepEqual(on(agent), [true, true], "the agent page");
  // a trial plant: on its floor (packing is a core station) — priced; without the packing station — out, as any step
  const opening = openingQuote(defaultMachines()[0]!, null, { customer: "", description: "" });
  assert.deepEqual(on(opening), [true, true]);
  assert.deepEqual(on(floorQuote(opening, defaultStations()).input), [true, true]);
  const noPack = floorQuote(opening, { ...defaultStations(), pack: false });
  assert.deepEqual(on(noPack.input), [false, false]);
  assert.ok(noPack.off.includes("pack") && noPack.off.includes("strip"));
});

/* ───── מבלט בשורה נפרדת ותוספות מחוץ למחיר היחידה (בעלים 12.11: "מבלט חדש יהיה בשורה נפרדת אלא אם בחרתי להכניס") ───── */

test("new die on its own line: out of the cost and the unit price, priced by its own margin or typed; old quotes keep it inside", async () => {
  const { newQuoteInput, quoteCharges, tierSaleFromMargin } = await import("@/lib/mes/quote");
  const inside = calcQuote(job({ newDie: true, tiers: [5000] }), BOOK, false);
  const die = line(inside, 0, "dieTool")!.amount;
  assert.ok(die > 0);
  assert.deepEqual(inside.charges, [], "die inside the unit price: no separate charge");

  const apart = calcQuote(job({ newDie: true, tiers: [5000], dieApart: true }), BOOK, false);
  assert.equal(line(apart, 0, "dieTool"), undefined, "the die is not a cost line of the unit price");
  assert.equal(apart.tiers[0]!.apart[0]!.id, "dieTool");
  assert.equal(apart.dieCost, die);
  assert.equal(Math.round((inside.tiers[0]!.cost - apart.tiers[0]!.cost) * 100) / 100, die);
  assert.ok(tierSaleFromMargin(apart.tiers[0]!, 20) < tierSaleFromMargin(inside.tiers[0]!, 20), "the unit price no longer spreads the die");
  assert.deepEqual(apart.charges, [{ kind: "die", name: "מבלט (סכין) חדש", price: die, per: "once" }]);
  // מרווח משלו למבלט, או מחיר שהוקלד
  assert.equal(calcQuote(job({ newDie: true, tiers: [5000], dieApart: true, toolMargins: { dieTool: 50 } }), BOOK, false).charges[0]!.price, Math.round(die * 1.5));
  assert.equal(calcQuote(job({ newDie: true, tiers: [5000], dieApart: true, diePrice: 1500 }), BOOK, false).charges[0]!.price, 1500);
  // מבלט קיים — אין חיוב
  assert.deepEqual(calcQuote(job({ newDie: false, dieApart: true }), BOOK, true).charges, []);

  // הצעה חדשה במסך: בשורה נפרדת; הצעה שנשמרה לפני כן (אין שדה) — בתוך המחיר, כמו שנשלחה
  assert.equal(newQuoteInput().dieApart, true);
  assert.equal(emptyQuote().dieApart, false, "agent page and trial plant stay as they were");
  assert.equal(readQuoteInput({ tiers: [1000] }).dieApart, false);
  assert.equal(readQuoteInput({ tiers: [1000], dieApart: true, diePrice: "1500" }).diePrice, 1500);
  assert.equal(readQuoteInput({ tiers: [1000], diePrice: "" }).diePrice, null);

  // תוספות: בלי שם או בלי מחיר לא נכנסות; לכל היותר 4
  const extras = [
    { name: " תוספת הטבעה ", price: 0.05, per: "unit" },
    { name: "", price: 100, per: "once" },
    { name: "ריק", price: 0, per: "once" },
    { name: "דוגמה", price: 200, per: "once" },
    { name: "חמישית", price: 1, per: "once" },
  ];
  const read = readQuoteInput({ tiers: [1000], extras });
  assert.equal(read.extras.length, 4);
  assert.deepEqual(quoteCharges(read, 0), [
    { kind: "extra", name: "תוספת הטבעה", price: 0.05, per: "unit" },
    { kind: "extra", name: "דוגמה", price: 200, per: "once" },
  ]);
});

test("letter with a separate die and add-ons: total = quantity × unit price (owner 18.11: \"סיכום הסכומים לא נכון!\"), the charges stay on their own lines and out of every row (owner 18.11: \"חיובים נוספים לא נכנסים למחיר היחידה. נשארים בשורה נפרדת!!\"), no 'כוללים מבלט'", () => {
  const input = job(
    { customer: "יקב כמיסה", newDie: true, dieApart: true, diePrice: 1500, tiers: [2000, 5000], sale: [3.923, 2.389], paymentTerms: "שוטף + 60", extras: [{ name: "תוספת הטבעה", price: 0.1, per: "unit" as const }] },
    ["print", "die", "glue"],
  );
  const calc = calcQuote(input, BOOK, false);
  assert.equal(calc.charges.length, 2);
  const doc = quoteDocFromQuote({ quoteNo: "26/Q00018", date: "2026-11-12", version: 1, description: "", input, book: BOOK, card: null, seller: "תם", newDie: calc.newDie, charges: calc.charges, validDays: 14 });
  // 3.923 → 3.9, 2.389 → 2.4 (עיגול ל־0.05 הקרוב, בעלים 23.11): 2,000 × 3.9 = 7,800; המבלט וההטבעה רק בטבלת החיובים
  assert.deepEqual(doc.rows, [
    { qty: 2000, unit: 3.9, total: 7800 },
    { qty: 5000, unit: 2.4, total: 12000 },
  ]);
  assert.deepEqual(
    doc.charges!.map((c) => [c.name, c.price, c.per]),
    [
      ["מבלט (סכין) חדש", 1500, "once"],
      ["תוספת הטבעה", 0.1, "unit"],
    ],
  );
  assert.ok(!doc.notes.join(" ").includes("כוללים מבלט"), doc.notes[0]);
  assert.match(doc.notes[0]!, /החיובים הנוספים בנפרד, מחוץ למחיר ליחידה ולסה״כ/);
  // 90,000 × 0.30 = 27,000 (0.32 → 0.30 since 23.11) — לא 32,300 (מכתב 26/Q00023)
  const owner = letterRows({ ...input, tiers: [90000], sale: [0.3] });
  assert.deepEqual(owner, [{ qty: 90000, unit: 0.3, total: 27000 }]);
  // המבלט בתוך המחיר — כמו קודם
  const old = quoteDocFromQuote({ quoteNo: "26/Q00001", date: "2026-11-12", version: 1, description: "", input: { ...input, dieApart: false, extras: [] }, book: BOOK, card: null, seller: "תם", newDie: true, charges: [], validDays: 14 });
  assert.match(old.notes[0]!, /כוללים מבלט \(סכין\) חדש/);
  assert.equal(old.rows[0]!.total, 7800);
});

test("letter spec (owner 22.11): back-to-back weight is both sheets \"350+200\", \"הדפסה דו־צדדית\" only when side B is printed (the mount alone is not), a choice that starts with the station name is not doubled (\"לכה מים לכה מים רותחים\")", async () => {
  const { specText, finishesText } = await import("@/lib/mes/rules/quote-doc");
  const { defaultSideB } = await import("@/lib/mes/quote");
  const a = job({ gsm: 350, twoSided: true, picks: { mount: "b2b" } }, ["print", "mount", "die"]);
  const b = { ...defaultSideB(a), gsm: 200 };
  b.steps = { ...b.steps, print: false };
  const spec = specText({ ...a, sideB: b }, BOOK);
  assert.ok(spec.includes("350+200 גר׳"), spec);
  assert.ok(!spec.includes("דו־צדדי"), spec);
  const printedB = specText({ ...a, sideB: { ...b, steps: { ...b.steps, print: true } } }, BOOK);
  assert.match(printedB, /הדפסה דו־צדדית/, printedB);
  const other = specText({ ...a, sideB: { ...b, paperId: a.paperId === "duplex-kraft" ? "bristol" : "duplex-kraft" } }, BOOK);
  assert.match(other, /350 גר׳ \+ .+ 200 גר׳/, other);
  assert.match(specText(job({ gsm: 300 }), BOOK), /300 גר׳/);
  // צד A עוד בלי משקל (בתצוגה החיה): לא "0+200" (CTO 23.11)
  const noA = specText({ ...a, gsm: 0, sideB: b }, BOOK);
  assert.ok(noA.includes(" 200 גר׳") && !noA.includes("0+200"), noA);
  const book = { ...BOOK, stations: [...BOOK.stations.filter((x) => x.stepId !== "varnish"), { ...(BOOK.stations.find((x) => x.stepId === "varnish") ?? { stepId: "varnish" }), stepId: "varnish", options: [{ id: "hot", name: "לכה מים רותחים" }, { id: "gloss", name: "מבריק" }] }] } as typeof BOOK;
  assert.equal(finishesText(job({ picks: { varnish: "hot" } }, ["print", "varnish"]), book), "לכה מים רותחים");
  assert.equal(finishesText(job({ picks: { varnish: "gloss" } }, ["print", "varnish"]), book), "לכה מים מבריק");
});

test("letter shows the die number when the die exists (owner 18.11: \"חסר את מספר המבלט כשקיים\"): DOT on an existing die, nothing for a new die or no die step; each item its own", () => {
  const base = job({ dot: "DGLW-2231", newDie: false, tiers: [5000], sale: [1.6] }, ["print", "die", "glue"]);
  const doc = (input: QuoteInput, newDie: boolean) =>
    quoteDocFromQuote({ quoteNo: "26/Q00026", date: "2026-11-18", version: 1, description: "", input, book: BOOK, card: null, seller: "תם", newDie, charges: [], validDays: 14 });
  assert.equal(doc(base, false).product.die, "DGLW-2231");
  assert.equal(doc({ ...base, dot: "  MY-77  " }, false).product.die, "MY-77");
  assert.equal(doc(base, true).product.die, "", "new die — no number");
  assert.equal(doc({ ...base, dot: "" }, false).product.die, "");
  assert.equal(doc({ ...base, steps: { ...base.steps, die: false } }, false).product.die, "", "no die step");
  const two = { ...base, more: [{ ...base, dot: "DOT 9001", more: [] }] };
  const d2 = quoteDocFromQuote({ quoteNo: "26/Q00027", date: "2026-11-18", version: 1, description: "", input: two, book: BOOK, card: null, seller: "תם", newDie: false, charges: [], validDays: 14, more: [{ newDie: false, charges: [] }] });
  assert.equal(d2.product.die, "DGLW-2231");
  assert.equal(d2.more![0]!.product.die, "DOT 9001");
});

test("quote → order: a separate die and each add-on become auxiliary lines (SH02) in the same order, billed with the first note; the job keeps the unit price only", async () => {
  const me = await plant();
  const input = {
    ...job({ dot: "", newDie: true, dieApart: true, diePrice: 1500, qty: 5000, tiers: [5000], sale: [1.2] }, ["print", "die", "glue"]),
    customer: `לקוח ${crypto.randomUUID().slice(0, 4)}`,
    paymentTerms: "שוטף + 60",
    extras: [
      { name: "תוספת הטבעה", price: 0.05, per: "unit" as const },
      { name: "דוגמה מודפסת", price: 250, per: "once" as const },
    ],
  };
  const saved = must(await quotes.saveQuote({ input, id: "" }));
  const done = must(await quotes.convertQuote(saved.id));
  const rows = (await raw(
    `select job_no, item_code, description, qty_ordered, aux, spec, quote_id from orders where plant_id = $1 and order_code = $2 order by aux, job_no`,
    [me.plantId, done.orderCode],
  )) as { job_no: string; item_code: string; description: string; qty_ordered: number; aux: boolean; spec: string; quote_id: string | null }[];
  assert.equal(rows.length, 4);
  const [job0, ...aux] = rows;
  assert.equal(job0!.aux, false);
  assert.equal(job0!.job_no, done.jobNo);
  assert.equal(JSON.parse(job0!.spec).unitPrice, "1.2");
  assert.deepEqual(
    aux.map((r) => [r.item_code, r.description, Number(r.qty_ordered), JSON.parse(r.spec).unitPrice, r.aux, /^A\d+-\d$/.test(r.job_no)]),
    [
      ["SH02", "מבלט (סכין) חדש", 1, "1500", true, true],
      ["SH02", "תוספת הטבעה", 5000, "0.05", true, true],
      ["SH02", "דוגמה מודפסת", 1, "250", true, true],
    ],
  );
  assert.equal(new Set(aux.map((r) => r.job_no)).size, 3, "each aux line has its own number");
  // רק פקע אחת נפתחה — לחומר עזר אין פקע
  const wos = (await raw(`select w.wo_no from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and o.order_code = $2`, [me.plantId, done.orderCode])) as { wo_no: string }[];
  assert.deepEqual(wos.map((w) => w.wo_no), [done.jobNo]);
  // כרטיס SH02 נפתח כחומר עזר, כך שהשורות מחכות לתעודה הראשונה
  const card = (await raw(`select aux from items where plant_id = $1 and item_code = 'SH02'`, [me.plantId]))[0] as { aux: boolean };
  assert.equal(card.aux, true);
  const waiting = must(await api.listAuxWaiting());
  assert.equal(waiting.filter((w) => w.orderCode === done.orderCode).length, 3);
});

test("unit price rounds to the nearest 0.05 (owner 23.11: \"יעוגל או לחצי או לשלם\", replaces the 18.11 one-decimal round-up): totals, letter and margin prices use the rounded price", () => {
  // the spec's own examples
  assert.deepEqual([3.95, 3.75, 3.92, 3.93].map(customerUnit), [3.95, 3.75, 3.9, 3.95]);
  // edges: ties go up, just under/over a tie, whole and half shekels, zero / negative / NaN
  assert.deepEqual([3.925, 3.9249, 3.9251, 3.9, 4, 4.5, 3.975, 3.974, 3.976, 0, -1, Number.NaN].map(customerUnit), [3.95, 3.9, 3.95, 3.9, 4, 4.5, 4, 3.95, 4, 0, 0, 0]);
  // a small positive price never becomes 0
  assert.deepEqual([0.001, 0.02, 0.024, 0.025, 0.07, 0.32].map(customerUnit), [0.05, 0.05, 0.05, 0.05, 0.05, 0.3]);
  // floating-point safety: values that sit just under a cent / a tie in binary, and the result is a clean 2-decimal number
  assert.deepEqual([1.005, 1.015, 2.675, 1.1 + 2.2, 0.1 + 0.2, 4.35, 8.2 - 0.05].map(customerUnit), [1, 1, 2.7, 3.3, 0.3, 4.35, 8.15]);
  for (let c = 3; c <= 20000; c += 1) {
    const out = customerUnit(c / 100);
    assert.equal(Math.round(out * 100) % 5, 0, `${c / 100} → ${out} is a multiple of 0.05`);
    assert.equal(out, Number(out.toFixed(2)), `${out} has no float noise`);
    assert.ok(Math.abs(out - c / 100) <= 0.0251, `${c / 100} → ${out} is the nearest`);
  }
  // 26/Q00024: 5,000 × 3.085 and 10,000 × 2.719; totals use the rounded unit price
  const input = job({ tiers: [5000, 10000], sale: [3.085, 2.719] }, ["print", "die", "glue"]);
  const calc = calcQuote(input, BOOK, false);
  assert.deepEqual(calc.tiers.map((t) => [t.sale, t.saleTotal]), [[3.1, 15500], [2.7, 27000]]);
  assert.equal(calc.unit, 3.1);
  assert.equal(calc.total, 15500);
  assert.deepEqual(letterRows(input), [{ qty: 5000, unit: 3.1, total: 15500 }, { qty: 10000, unit: 2.7, total: 27000 }]);
  // a price already on the 0.05 grid is kept as typed: 3.95 × 1,000 = 3,950 (not 4,000)
  const kept = calcQuote(job({ tiers: [1000], sale: [3.95] }, ["print", "die", "glue"]), BOOK, false);
  assert.deepEqual(kept.tiers.map((t) => [t.sale, t.saleTotal]), [[3.95, 3950]]);
  for (const sale of salesFromMargin(calc, 23)) assert.equal(customerUnit(sale), sale, `margin price ${sale} is already rounded`);
});

test("units-per-die typing (owner 24.11: the field was stuck on 1): the box can be emptied and retyped, only digits are kept, a value under 1 is not saved", () => {
  assert.deepEqual(upsFromTyping(""), { text: "", ups: null });
  assert.deepEqual(upsFromTyping("0"), { text: "0", ups: null });
  assert.deepEqual(upsFromTyping("4"), { text: "4", ups: 4 });
  assert.deepEqual(upsFromTyping("14"), { text: "14", ups: 14 });
  assert.deepEqual(upsFromTyping("1a2D-"), { text: "12", ups: 12 }, "letters (including D) are not stripped as digits");
  assert.deepEqual(upsFromTyping("D5"), { text: "5", ups: 5 });
});
