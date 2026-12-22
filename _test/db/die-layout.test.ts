// קליטה מקובץ סכין בהצעת מחיר (GOLD-NEST שלב 1, 19.10.2026): המנוע האמיתי דרך פעולות השרת — בלי קבצי לקוחות:
// יחידה ממידות → סידור; ה־PDF של הסידור נקלט חזרה כקובץ סכין; ההצעה מתעדכנת; שמירה ופתיחה; תמונות דרך AI מדומה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import * as die from "@/lib/mes/die-layout-api";
import { applyLayout, calcQuote, emptyQuote, layoutSheetChanged, quoteBoard, readQuoteInput, type QuoteInput, type StepId } from "@/lib/mes/quote";
import { boardFromQuote, DEFAULT_DIE_LAYOUT, dieLevelFromLayout, glueFromLayout, materialForCaliper, newDieCost, paramsOnStyleChange, photoStyle, readGenParams, readLayout, styleShort, variantChoices, type DieMetrics, type GenStyleInfo, type QuoteLayout } from "@/lib/mes/rules/die-layout";
import { defaultRules, parseRules } from "@/lib/mes/quote-rules";
import { dieFileTruth, loadJob, nestJob, photoSuggest } from "@/lib/nest/nest.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

async function plant() {
  const uid = `dl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "קדם דפוס", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל סידור סכינים" }));
}

const SETTINGS = { sheetW: 700, sheetH: 1000, gripper: "bottom", gripperMm: 12, antiGripperMm: 10, sideMm: 10, gapX: 4, gapY: 4, rotations: [0, 180], style: "max", timeLimit: 6 };
const STE = { genStyle: "ste", genParams: { L: 80, W: 40, D: 120, caliper: 0.4 } };

function quote(over: Partial<QuoteInput> = {}, steps: StepId[] = ["print", "die", "glue", "plates"]): QuoteInput {
  const base = emptyQuote();
  const on = { ...base.steps };
  for (const key of Object.keys(on) as StepId[]) on[key] = steps.includes(key);
  return { ...base, customer: "לקוח סידור", tiers: [10000], qty: 10000, ups: 2, sheetW: 70, sheetL: 100, gsm: 350, steps: on, newDie: true, sheetsPerPallet: 1800, ...over };
}

const metrics = (over: Partial<DieMetrics> = {}): DieMetrics => ({
  ups: 6, sheetW: 700, sheetH: 1000, k2kW: 650, k2kH: 950, utilization: 0.6, cutM: 10, creaseM: 8, perfM: 0, partialM: 0, interior: 0, smallRadii: 0, commonCut: false, gapX: 4, gapY: 4, ...over,
});

test("die-cut level from a layout: easy / normal / hard by knife metres, ups, interior cuts, small radii and perforation; thresholds from the price book", () => {
  assert.equal(dieLevelFromLayout(metrics({ ups: 2, cutM: 5, creaseM: 4 })).level, "easy");
  assert.equal(dieLevelFromLayout(metrics()).level, "normal");
  assert.equal(dieLevelFromLayout(metrics({ cutM: 30, creaseM: 15 })).level, "hard", "45 m of knife");
  assert.equal(dieLevelFromLayout(metrics({ ups: 16 })).level, "hard");
  assert.equal(dieLevelFromLayout(metrics({ interior: 3 })).level, "hard");
  assert.equal(dieLevelFromLayout(metrics({ smallRadii: 8 })).level, "hard");
  assert.match(dieLevelFromLayout(metrics({ perfM: 1.2 })).why, /קשה: פרפורציה/);
  assert.equal(dieLevelFromLayout(metrics(), { ...DEFAULT_DIE_LAYOUT, hardKnifeM: 12 }).level, "hard", "a lower threshold in the price book");
  const cost = newDieCost(metrics({ cutM: 6.07, creaseM: 9.14 }));
  assert.equal(cost.amount, Math.round((400 + 6.07 * 60 + 9.14 * 45) * 100) / 100);
  assert.match(cost.note, /חיתוך 6\.1 מ׳ × 60/);
});

test("a unit from dimensions (straight tuck end 80×40×120) laid out on 700×1000: ups, knife metres, PDF and CF2; the quote takes the ups (source 'file'), the die level from the layout and the new-die cost from the knife length", async () => {
  await plant();
  const styles = JSON.parse(must(await die.dieStyles()).stylesJson) as { id: string }[];
  assert.ok(styles.some((s) => s.id === "ste") && styles.some((s) => s.id === "tray"), "the generator styles");
  const preview = JSON.parse(must(await die.dieGenerate({ style: "ste", params: STE.genParams } as never)).infoJson) as { types: { svg: string }[]; generated: { dims: unknown } };
  assert.match(preview.types[0]!.svg, /^<svg/);
  const res = must(await die.dieNest({ from: "generator", name: "", settings: { ...SETTINGS, ...STE } } as never));
  const layout = res.layout!;
  assert.ok(layout.ups >= 4, `ups: ${layout.ups}`);
  assert.equal(layout.from, "generator");
  assert.equal(layout.version, "estimate");
  assert.ok(layout.metrics.cutM > 1 && layout.metrics.creaseM > 1, `metres: ${layout.metrics.cutM} / ${layout.metrics.creaseM}`);
  assert.ok(layout.metrics.k2kW > 0 && layout.metrics.k2kW <= 700 && layout.metrics.k2kH <= 1000);
  assert.match(layout.files.pdf, /^data:application\/pdf;base64,JVBERi0/, "PDF kept (data URL in tests, Blob on the site)");
  assert.match(Buffer.from(layout.files.cf2.split(",")[1]!, "base64").toString("latin1"), /^\$BOF/, "CF2");
  assert.match(res.svg, /^<svg/);
  // ההצעה
  const before = quote();
  const input = applyLayout(before, layout);
  assert.deepEqual([input.ups, input.sources.ups], [layout.ups, "file"]);
  const priced = calcQuote(input, defaultRules(), false);
  const dieLevel = priced.levels.find((l) => l.stepId === "die")!;
  assert.match(dieLevel.why, /^סידור: \d+ אאוטים · [\d.]+ מ׳ סכין/);
  assert.equal(dieLevel.auto, dieLevelFromLayout(layout.metrics).level);
  const tool = priced.tiers[0]!.lines.find((l) => l.id === "dieTool")!;
  assert.equal(tool.amount, newDieCost(layout.metrics).amount, "new die from the knife length");
  assert.match(tool.grade, /לפי הסידור/);
  // ידני מנצח
  const manual = calcQuote({ ...input, levels: { die: "easy" } }, defaultRules(), false);
  assert.deepEqual([manual.levels.find((l) => l.stepId === "die")!.used, manual.levels.find((l) => l.stepId === "die")!.manual], ["easy", true]);
  // מבלט במחסן — אין שורת מבלט
  assert.ok(!calcQuote({ ...input, newDie: false }, defaultRules(), true).tiers[0]!.lines.some((l) => l.id === "dieTool"));
  // ספים מהמחירון
  const strict = parseRules({ ...defaultRules(), dieLayout: { ...DEFAULT_DIE_LAYOUT, hardKnifeM: 1 } });
  assert.equal(calcQuote(input, strict, false).levels.find((l) => l.stepId === "die")!.auto, "hard");
});

test("the layout's own PDF read back as a customer die file: units detected, laid out from the stored file, saved with the quote and reopened; a changed sheet is flagged; pushing into a draft quote works, into a sent one is refused", async () => {
  await plant();
  const first = must(await die.dieNest({ from: "generator", name: "", settings: { ...SETTINGS, ...STE } } as never)).layout!;
  const pdf = first.files.pdf.split(",")[1]!;
  const read = must(await die.dieAnalyze({ name: "DIE-TEST.pdf", data: pdf } as never));
  const info = JSON.parse(read.infoJson) as { types: unknown[]; colors: { color: string; role: string }[] };
  assert.ok(info.types.length >= 1, "something found in the PDF");
  // הזיהוי האוטומטי לקח את מסגרת הגיליון (שחור) כחיתוך — כמו בקבצים אמיתיים, מתקנים תפקיד לצבע: מגנטה חיתוך, ציאן ביג, שחור התעלם
  const cut = info.colors.find((c) => c.color === "#fb3199")!;
  const crease = info.colors.find((c) => c.color === "#00b9f2")!;
  assert.ok(cut && crease, `colours: ${info.colors.map((c) => c.color).join(", ")}`);
  const roles = Object.fromEntries(info.colors.map((c) => [c.color, c.color === cut.color ? "cut" : c.color === crease.color ? "crease" : "ignore"]));
  const fixed = JSON.parse(must(await die.dieRoles({ ref: read.ref, name: read.name, roles } as never)).infoJson) as { types: { w: number; h: number; count: number }[] };
  assert.ok(fixed.types.length >= 1 && fixed.types[0]!.w < 400, `the real unit after the role fix: ${JSON.stringify(fixed.types.map((t) => [t.w, t.h, t.count]))}`);
  fails(await die.dieAnalyze({ name: "x.pdf", data: Buffer.from("hello").toString("base64") } as never), /אינו PDF או CF2/);
  const fromFile = must(await die.dieNest({ ref: read.ref, name: read.name, from: "file", settings: { ...SETTINGS, rotations: [0, 90, 180, 270], roles } } as never)).layout!;
  assert.equal(fromFile.from, "pdf");
  assert.ok(fromFile.ups >= 1);
  assert.equal(fromFile.files.sourceName, "DIE-TEST.pdf");
  // שמירה ופתיחה
  const input = { ...applyLayout(quote(), fromFile), sale: [2] };
  const saved = must(await quotes.saveQuote({ input, id: "" }));
  const back = must(await quotes.getQuote(saved.id));
  const reopened = readQuoteInput(back.quote.input);
  assert.deepEqual([reopened.layout?.ups, reopened.layout?.from, reopened.sources.ups], [fromFile.ups, "pdf", "file"]);
  assert.equal(layoutSheetChanged(reopened), false);
  assert.equal(layoutSheetChanged({ ...reopened, sheetW: 72, sheetL: 102 }), true, "another sheet — flagged");
  // מכלי קדם הדפוס להצעה קיימת
  const draft = must(await quotes.saveQuote({ input: { ...quote({ customer: "טיוטה לסידור" }), sale: [1] }, id: "" }));
  const pushed = must(await die.applyLayoutToQuote({ quoteId: draft.id, layout: first } as never));
  assert.equal(pushed.ups, first.ups);
  const row = (await raw(`select payload from quotes where id = $1`, [draft.id]))[0] as { payload: string };
  assert.equal(readQuoteInput(JSON.parse(row.payload)).layout?.ups, first.ups);
  await raw(`update quotes set status = 'sent' where id = $1`, [draft.id]);
  fails(await die.applyLayoutToQuote({ quoteId: draft.id, layout: first } as never), /כבר נשלחה/);
});

test("photos through the site AI (fake): one request with every photo as image_url; photos that disagree stop with the reason, photos that agree give style and sizes", async () => {
  const jpeg = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), mediaType: "image/jpeg" };
  const replyWith = (answer: unknown) => {
    const seen: { body: { messages: { content: { type: string }[] }[] } | null } = { body: null };
    const fetcher = (async (_url: string, init?: { body?: string }) => {
      seen.body = JSON.parse(String(init?.body ?? "{}"));
      return new Response(JSON.stringify({ model: "fake", choices: [{ message: { content: `here:\n${JSON.stringify(answer)}` } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    return { fetcher, seen };
  };
  process.env.XAI_API_KEY = process.env.XAI_API_KEY || "test-key";
  // GOLD-NEST 1.4: the model lists the parts and says how the style fits; only an exact fit is a known style
  const base = { features: ["בסיס", "דפנות כפולות", "אוזניים"], style: "tray", fit: "exact", unexplained: [], L: 129, W: 129, D: 35, caliper: 0.5, rulerFound: true, confidence: "medium", notes: "מגש" };
  const bad = replyWith({ ...base, sameBox: true, mismatch: "", photos: [
    { photo: 1, style: "tray", L: 129, W: 129, D: 35, rulerFound: true, note: "" },
    { photo: 2, style: "tray", L: 141, W: 129, D: 35, rulerFound: true, note: "" },
  ] });
  const r1 = await photoSuggest([jpeg, jpeg], bad.fetcher);
  assert.equal(r1.kind, "mismatch");
  assert.match((r1 as { mismatch: string }).mismatch, /L: תמונה 1 129, תמונה 2 141/);
  const parts = bad.seen.body!.messages[0]!.content;
  assert.equal(parts.filter((p) => p.type === "image_url").length, 2, "both photos in one request");
  const good = replyWith({ ...base, sameBox: true, mismatch: "", photos: [
    { photo: 1, style: "tray", L: 129, W: 129, D: 35, rulerFound: true, note: "" },
    { photo: 2, style: "tray", L: 130, W: 0, D: 35, rulerFound: true, note: "" },
  ] });
  const r2 = await photoSuggest([jpeg, jpeg], good.fetcher);
  assert.deepEqual(r2.kind === "ok" ? [r2.style, r2.L, r2.W, r2.D, r2.count] : r2, ["tray", 129, 129, 35, 2]);
});

test("4 corners and the lid tray are one style (owner 25.10: \"שני אלה הם אותו דבר, שניהם 4 פינות\"; GOLD-NEST 1.9.2): the list has no lid tray; 4 corners offers its two dies by name; die 2 builds exactly the lid tray; a photo answer of the lid tray opens 4 corners on die 2; BIO's dies by name too, with 'automatic'", async () => {
  await plant();
  const list = JSON.parse(must(await die.dieStyles()).stylesJson) as { id: string; params: { key: string; label: string; def?: number | null; auto?: unknown }[] }[];
  assert.ok(!list.some((s) => s.id === "lidTray"), "no lid tray tile");
  const c4 = list.find((s) => s.id === "corners4")!;
  const v = variantChoices(c4.params.find((p) => p.key === "variant")!);
  assert.deepEqual(v, { title: "סכין", options: [{ value: "1", label: "פינות מודבקות (המפעל)" }, { value: "2", label: "משולשי גוסט עם לשוניות (AKK156106)" }] });
  const bio = variantChoices(list.find((s) => s.id === "bio")!.params.find((p) => p.key === "variant")!);
  assert.deepEqual(bio?.options.map((o) => o.value), ["1", "2", "3", "4"]);
  assert.equal(variantChoices({ key: "L", label: "אורך: 1 a · 2 b" }), null, "only the die choice");
  // סכין 2 = מגש המכסה המחובר, אותן מידות
  const size = async (style: string, params: Record<string, unknown>) => {
    const info = JSON.parse(must(await die.dieGenerate({ style, params } as never)).infoJson) as { types: { w: number; h: number }[] };
    return [info.types[0]!.w, info.types[0]!.h];
  };
  const P = { L: 279.3, W: 180, D: 55, caliper: 0.5 };
  assert.deepEqual(await size("corners4", { ...P, variant: 2 }), await size("lidTray", P), "die 2 is the lid tray");
  assert.notDeepEqual(await size("corners4", { ...P, variant: 1 }), await size("corners4", { ...P, variant: 2 }), "die 1 is the glued corners");
  // תשובה מהתמונה: lidTray → האריח 4 פינות, סכין 2; שאר הסגנונות כמו שהם
  assert.deepEqual(photoStyle("lidTray"), { style: "corners4", params: { variant: "2" } });
  assert.deepEqual(photoStyle("ste"), { style: "ste", params: {} });
  assert.equal(styleShort({ id: "lidTray" }), "4 פינות · משולשי גוסט", "a saved lid-tray quote reads as 4 corners");
});

test("ear box far from its reference die (quote 26/Q00004, owner 25.10: \"הפריסה יצאה מעוותת לחלוטין\"; GOLD-NEST 1.9.3): 250×350×60 on E-flute — the lid flap ends follow the depth, the blank is 506 × 880.8 (was 891.4)", async () => {
  await plant();
  const info = JSON.parse(must(await die.dieGenerate({ style: "earBox", params: { L: 250, W: 350, D: 60, material: "E" } } as never)).infoJson) as { types: { w: number; h: number }[] };
  assert.deepEqual([info.types[0]!.w, info.types[0]!.h], [506, 880.8]);
});

test("4 / 6 corners (the plant's own dies, GOLD-NEST 1.3) through the site generator: the 0.5 kg tray comes out 369 × 632.3; laid out, the quote takes gluing '4 פינות' and turns gluing on (6 corners '6 פינות', BIO '4 פינות עם הקמה'); a glue type picked by hand still wins; a die file or a style without known gluing leaves it alone", async () => {
  await plant();
  const C4 = { genStyle: "corners4", genParams: { L: 159, W: 215, D: 82, caliper: 0.5 } };
  const preview = JSON.parse(must(await die.dieGenerate({ style: C4.genStyle, params: C4.genParams } as never)).infoJson) as { types: { w: number; h: number }[]; generated: { warnings: string[] } };
  assert.deepEqual([preview.types[0]!.w, preview.types[0]!.h], [369, 632.3], "the 0.5 kg die's blank");
  assert.deepEqual(preview.generated.warnings, []);
  const layout = must(await die.dieNest({ from: "generator", name: "", settings: { ...SETTINGS, ...C4 } } as never)).layout!;
  assert.ok(layout.ups >= 2, `ups: ${layout.ups}`);
  const input = applyLayout(quote({ glueType: "straight" }, ["print", "die", "plates"]), layout);
  assert.deepEqual([input.glueType, input.steps.glue], ["c4", true]);
  const glueWhy = (q: QuoteInput) => calcQuote(q, defaultRules(), false).levels.find((l) => l.stepId === "glue")!.why;
  assert.equal(glueWhy(input), "4 פינות");
  // a type picked from the list still wins
  assert.equal(glueWhy(applyLayout(quote({ picks: { glue: "straight" } }), layout)), "הדבקה ישרה");
  const as = (genStyle: string, from: QuoteLayout["from"] = "generator") => applyLayout(quote(), { ...layout, from, settings: { ...layout.settings, genStyle } });
  assert.equal(glueWhy(as("corners6")), "6 פינות");
  assert.equal(glueWhy(as("bio3")), "4 פינות עם הקמה");
  // GOLD-NEST 1.6: one BIO row in the list (the sizes pick the die) — the same gluing
  assert.equal(glueWhy(as("bio")), "4 פינות עם הקמה");
  // owner 23.10: "תחתית אוטומטית זה לא הקמה" — the auto-bottom box is glued "אוטומטית"
  assert.equal(glueWhy(as("crash", "photo")), "אוטומטית");
  assert.equal(as("corners4", "pdf").glueType, quote().glueType, "a die file: gluing as it was");
  assert.equal(as("mailer").glueType, quote().glueType, "a style without known gluing");
});

test("switching the generator style: a style made from a die maker's die (BIO) starts from its own defaults; any other keeps only its main sizes (L, W, D, caliper), never another style's fields; BIO is one row (GOLD-NEST 1.6: the sizes pick the die)", async () => {
  await plant();
  const styles = JSON.parse(must(await die.dieStyles()).stylesJson) as GenStyleInfo[];
  const by = (id: string) => styles.find((s) => s.id === id)!;
  assert.equal(by("bio").template, true);
  assert.deepEqual(styles.filter((s) => /^bio/.test(s.id)).map((s) => s.id), ["bio"], "one BIO row; the three dies are hidden (old quotes still rebuild on them)");
  assert.ok(by("corners4") && by("corners6") && !by("corners4").template && !by("ste").template);
  const typed = { L: "80", W: "40", D: "120", caliper: "0.4", ear: "30", tuck: "20" };
  assert.deepEqual(paramsOnStyleChange(by("bio"), typed), {});
  // corners4 has an 'ear' too, with another meaning: dropped
  assert.deepEqual(paramsOnStyleChange(by("corners4"), typed), { L: "80", W: "40", D: "120", caliper: "0.4" });
  assert.deepEqual(paramsOnStyleChange(undefined, typed), {});
});

// a blank that is none of the styles, as the model describes it (GOLD-NEST 1.5): a tray, base 160 × 120 with four walls of
// 40, an oval handle hole in the base and a slanted vent slot in the front wall — made up for the test, not a customer's box
const SQUARE = { type: "none", dx: 0, dy: 0 };
const blankCell = (id: string, kind: string, col: number, row: number) => ({ id, kind, col, row, colSpan: 1, rowSpan: 1, inset: { left: 0, right: 0, top: 0, bottom: 0 }, corners: { tl: SQUARE, tr: SQUARE, br: SQUARE, bl: SQUARE } });
const TRAY_BLANK = {
  cols: [40, 160, 40],
  rows: [40, 120, 40],
  cells: [blankCell("back", "wall", 1, 0), blankCell("left", "wall", 0, 1), blankCell("base", "base", 1, 1), blankCell("right", "wall", 2, 1), blankCell("front", "wall", 1, 2)],
  cutBetween: [],
  holes: [
    { cell: "base", shape: "oval", cx: 80, cy: 60, w: 50, h: 20, angle: 0, r: 0 },
    { cell: "front", shape: "slot", cx: 80, cy: 20, w: 40, h: 8, angle: 30, r: 0 },
  ],
  lines: [],
  notches: [],
};

test("a photo of a box that is none of the styles gets its own die (owner 20.10, GOLD-NEST 1.5): the model's description comes back, the die is drawn from it with every hole, laid out from the photo, saved with the quote and rebuilt the same; a known style or an empty description gives no die (with the reason)", async () => {
  await plant();
  const jpeg = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), mediaType: "image/jpeg" };
  const sent: { max_tokens?: number }[] = [];
  const fake = (answer: unknown) =>
    (async (_url: string, init?: { body?: string }) => {
      sent.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ model: "fake", choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 });
    }) as unknown as typeof fetch;
  process.env.XAI_API_KEY = process.env.XAI_API_KEY || "test-key";
  const base = { features: ["בסיס", "ארבע דפנות", "חור ידית אובלי", "חריץ אוורור"], style: "tray", fit: "partial", unexplained: ["חור ידית אובלי", "חריץ אוורור"], L: 160, W: 120, D: 40, caliper: 0.5, rulerFound: true, confidence: "medium", notes: "מגש עם חור ידית" };
  const r = await photoSuggest([jpeg], fake({ ...base, blank: TRAY_BLANK }));
  assert.ok(r.kind === "ok" && !r.known && r.style === null && r.blank, JSON.stringify(r).slice(0, 400));
  if (r.kind !== "ok" || !r.blank) return;
  assert.deepEqual([r.blankSize, (r.blank.holes as unknown[]).length, r.blankError, r.nearName], ["240 × 200", 2, "", "מגש דפנות כפולות עם אוזניים (Tray)"]);
  assert.equal(sent[0]!.max_tokens, 8000, "room for the description of a busy blank");

  // the die drawn from the description (the hidden style photoBlank — not in the style list)
  const info = JSON.parse(must(await die.dieGenerate({ style: "photoBlank", params: { description: r.blank } } as never)).infoJson) as { types: { w: number; h: number }[]; generated: { name: string } };
  assert.deepEqual([info.types[0]!.w, info.types[0]!.h, info.generated.name], [240, 200, "קו סכין מתמונה"]);
  assert.ok(!(JSON.parse(must(await die.dieStyles()).stylesJson) as { id: string }[]).some((s) => s.id === "photoBlank"));
  fails(await die.dieGenerate({ style: "photoBlank", params: { description: "x" } } as never), /תיאור הפריסה/);
  // too big to keep with the quote
  fails(await die.dieGenerate({ style: "photoBlank", params: { description: { ...TRAY_BLANK, junk: "x".repeat(100_001) } } } as never), /תיאור הפריסה/);

  // laid out from the photo; saved with the quote and read back, the description rebuilds the same layout
  const layout = must(await die.dieNest({ from: "photo", name: "", settings: { ...SETTINGS, genStyle: "photoBlank", genParams: { description: r.blank } } } as never)).layout!;
  assert.deepEqual([layout.from, layout.files.sourceName], ["photo", "PHOTO_240x200"], "the PDF / CF2 are named by the blank's size");
  assert.ok(layout.ups >= 6, `ups ${layout.ups}`);
  const saved = must(await quotes.saveQuote({ input: { ...applyLayout(quote(), layout), sale: [2] }, id: "" }));
  const reopened = readQuoteInput(must(await quotes.getQuote(saved.id)).quote.input).layout!;
  assert.deepEqual(reopened.settings.genParams.description, r.blank);
  const again = must(await die.dieNest({ from: "photo", name: "", settings: { ...reopened.settings, timeLimit: 6 } } as never)).layout!;
  assert.deepEqual([again.metrics.cutM, again.metrics.creaseM], [layout.metrics.cutM, layout.metrics.creaseM], "the same die");

  // a known style: no die from a description; an empty description: no die, and why
  const known = await photoSuggest([jpeg], fake({ ...base, features: ["בסיס", "דפנות כפולות", "אוזניים"], fit: "exact", unexplained: [], blank: TRAY_BLANK }));
  assert.ok(known.kind === "ok" && known.known && known.blank === null && known.blankError === "", JSON.stringify(known).slice(0, 300));
  const empty = await photoSuggest([jpeg], fake({ ...base, blank: { cols: [], rows: [], cells: [], cutBetween: [], holes: [], lines: [], notches: [] } }));
  assert.ok(empty.kind === "ok" && empty.blank === null && /עמודות/.test(empty.blankError), JSON.stringify(empty).slice(0, 300));
});

test("a photo of a box that is none of the styles: known false, no style, nothing to fill (the estimate stays for display); a known die-maker style comes back with template true", async () => {
  const jpeg = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), mediaType: "image/jpeg" };
  const fake = (answer: unknown) => (async () => new Response(JSON.stringify({ model: "fake", choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 })) as unknown as typeof fetch;
  process.env.XAI_API_KEY = process.env.XAI_API_KEY || "test-key";
  const base = { L: 100, W: 80, D: 30, caliper: 0.5, rulerFound: true, confidence: "low", notes: "צורה לא מוכרת" };
  const none = await photoSuggest([jpeg], fake({ ...base, style: "none" }));
  assert.deepEqual(none.kind === "ok" ? [none.known, none.style, none.styleName, none.template, none.L] : none, [false, null, "", false, 100]);
  const bio = await photoSuggest([jpeg], fake({ ...base, features: ["בסיס", "פינות מקופלות", "כנפי מכסה"], style: "bio", fit: "exact", unexplained: [], notes: "מגש BIO" }));
  assert.ok(bio.kind === "ok" && bio.known && bio.style === "bio" && bio.template && /^BIO/.test(bio.styleName), JSON.stringify(bio));
});

test("board material (owner 22.10: \"שינוי בחומר הגלם ישנה את הפריסה\"): every style lists the boards it is built for and a material choice; E-flute makes a bigger blank than duplex with the same inside sizes (caliper 1.6, its glue flap); the material survives the form, the saved settings and the quote", async () => {
  await plant();
  const styles = JSON.parse(must(await die.dieStyles()).stylesJson) as (GenStyleInfo & { materials: string[]; lid: boolean; params: { key: string; type?: string; options?: { value: string }[] }[] })[];
  const by = (id: string) => styles.find((s) => s.id === id)!;
  for (const s of styles) assert.deepEqual(s.params.find((p) => p.key === "material")?.options?.map((o) => o.value), ["duplex", "E", "B"], s.id);
  assert.deepEqual(by("ste").materials, ["duplex", "E"]);
  assert.deepEqual(by("tort").materials, ["duplex"]);
  const gen = async (params: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    JSON.parse(must(await die.dieGenerate({ style: "ste", params, ...extra } as never)).infoJson) as { types: { w: number; h: number }[]; generated: { params: { material: string; caliper: number }; warnings: string[] } };
  const duplex = await gen({ L: 80, W: 40, D: 120 });
  const e = await gen({ L: 80, W: 40, D: 120, material: "E" });
  assert.deepEqual([duplex.generated.params.material, duplex.generated.params.caliper], ["duplex", 0.45]);
  assert.deepEqual([e.generated.params.material, e.generated.params.caliper], ["E", 1.6]);
  assert.ok(e.types[0]!.w > duplex.types[0]!.w + 4, `E blank wider: ${e.types[0]!.w} vs ${duplex.types[0]!.w}`);
  // a board the style is not built for: built, with a warning
  assert.ok((await gen({ L: 80, W: 40, D: 120, material: "B" })).generated.warnings.some((w) => /צריך קודם סכין של סכינאי/.test(w)));
  // the form: numbers, the material as a short id, junk dropped
  assert.deepEqual(readGenParams({ L: "80", material: "E", caliper: "", x: "<b>", y: { a: 1 }, z: null }), { L: 80, material: "E" });
  // the quote's board: no mount = duplex at the paper's thickness; mount on E / B = that flute (its own caliper; the quote's number for display)
  const q = { mount: false, flute: "" as const, gsm: 300, sideBGsm: 0, micronsPerGsm: 1.3, mountMm: 1 };
  assert.deepEqual(boardFromQuote(q), { material: "duplex", caliper: 0.39, quoteCaliper: 0.39 });
  assert.deepEqual(boardFromQuote({ ...q, mount: true, flute: "E", gsm: 220 }), { material: "E", caliper: null, quoteCaliper: 1.29 });
  assert.deepEqual(boardFromQuote({ ...q, mount: true, flute: "B", gsm: 220 }), { material: "B", caliper: null, quoteCaliper: 2.29 });
  assert.deepEqual(boardFromQuote({ ...q, mount: true, flute: "", gsm: 300, sideBGsm: 300 }).material, "duplex", "back to back: two sheets, no flute");
  assert.deepEqual(quoteBoard(quote({ picks: { ...emptyQuote().picks, flute: "B" } }, ["print", "die", "mount"])).material, "B");
  assert.deepEqual(quoteBoard(quote()).material, "duplex");
  assert.deepEqual([materialForCaliper(0.45), materialForCaliper(1.5), materialForCaliper(3)], ["duplex", "E", "B"]);
  // laid out in E: the saved settings keep it, and the quote rebuilds the same die
  const res = must(await die.dieNest({ from: "generator", name: "", settings: { ...SETTINGS, genStyle: "ste", genParams: { L: 80, W: 40, D: 120, material: "E" } } } as never));
  assert.equal(res.layout!.settings.genParams.material, "E");
  assert.equal(readLayout(JSON.parse(JSON.stringify(res.layout)))!.settings.genParams.material, "E");
});

test("lid from base (owner 22.10: \"הכנסת מידות בסיס יתן אוטומטית מכסה לפי העובי\"): a tray with 'מכסה תואם' gives two units, base and lid; the lid is bigger by the board's thickness and its material's clearance (duplex 0.75, E 1.25 a side), deeper by 2 or as typed; laid out as one set and saved with the layout", async () => {
  await plant();
  const styles = JSON.parse(must(await die.dieStyles()).stylesJson) as { id: string; lid: boolean }[];
  assert.ok(styles.find((s) => s.id === "tray")!.lid && !styles.find((s) => s.id === "ste")!.lid, "trays have a lid, tuck boxes don't");
  const gen = async (params: Record<string, unknown>, lid: boolean, lidDepth = 0) =>
    JSON.parse(must(await die.dieGenerate({ style: "tray", params, lid, lidDepth } as never)).infoJson) as {
      types: { w: number; h: number }[];
      generated: { lid?: { clearance: number; lidDepth: number; params: { L: number; W: number; D: number } } };
    };
  const base = { L: 200, W: 150, D: 50 };
  const alone = await gen(base, false);
  assert.equal(alone.types.length, 1);
  assert.equal(alone.generated.lid, undefined);
  const duplex = await gen(base, true);
  assert.equal(duplex.types.length, 2, "base and lid");
  assert.equal(duplex.generated.lid!.clearance, 0.75);
  assert.equal(duplex.generated.lid!.lidDepth, 52, "base D + 2");
  assert.ok(duplex.generated.lid!.params.L > base.L && duplex.generated.lid!.params.W > base.W, JSON.stringify(duplex.generated.lid!.params));
  const e = await gen({ ...base, material: "E" }, true, 30);
  assert.equal(e.generated.lid!.clearance, 1.25);
  assert.equal(e.generated.lid!.lidDepth, 30, "a shallow lid as typed");
  assert.ok(e.generated.lid!.params.L - base.L > duplex.generated.lid!.params.L - base.L + 2, "thicker board, bigger lid over the same base");
  const res = must(await die.dieNest({ from: "generator", name: "", settings: { ...SETTINGS, genStyle: "tray", genParams: base, genLid: true } } as never));
  assert.equal(res.layout!.settings.genLid, true);
  assert.ok(res.layout!.ups >= 1 && res.layout!.metrics.ups >= 2 * res.layout!.ups, `sets ${res.layout!.ups}, parts ${res.layout!.metrics.ups}`);
  assert.equal(readLayout(JSON.parse(JSON.stringify(res.layout)))!.settings.genLid, true);
});

test("style picker (owner 22.10: \"בחירה צריכה שמות מקוצרים, ותמונות של הפריסה\"): every style has a short name — no English in brackets, no ' — ' explanation, at most 18 letters — and a picture of its layout (the die at its default sizes, SVG with cut and crease lines); a style the list does not know shortens its own name", async () => {
  await plant();
  const styles = JSON.parse(must(await die.dieStyles()).stylesJson) as { id: string; name: string }[];
  const previews = must(await die.dieStylePreviews()).previews;
  for (const s of styles) {
    const short = styleShort(s);
    assert.ok(short.length > 0 && short.length <= 18 && !/[()—]/.test(short), `${s.id}: "${short}" from "${s.name}"`);
    assert.match(previews[s.id] ?? "", /^<svg[\s\S]*class="r-cut"[\s\S]*class="r-crease"/, `${s.id} has a layout picture`);
  }
  assert.equal(styleShort(styles.find((s) => s.id === "ste")!), "טאק ישר");
  assert.equal(styleShort(styles.find((s) => s.id === "bio")!), "BIO");
  assert.equal(styleShort(styles.find((s) => s.id === "mailer")!), "קופסת משלוח", "owner 23.10: the mailer is not an ear box (\"זה לא מארז אוזניים\")");
  assert.equal(styleShort({ id: "newOne", name: "קופסת חלון — עם פתח שקוף" }), "קופסת חלון");
  assert.equal(styleShort({ id: "newTwo", name: "מגש משושה (Hexagon Tray)" }), "מגש משושה");
  assert.equal(styleShort({ id: "newThree", name: "x", short: "קצר" }), "קצר");
});

test("the JobData families as styles (owner 22–23.10, built in GOLD-NEST by 'GOLD FLOW קו סכין'): the gusset tray, the rolled tray, the lock-tab tray (LOCK by its rim) and the 1-2-3 bottom are in the list with short names; at their default sizes each gives its source die's blank (AKK156174 543×441, AKK160468 674×364, DOT146219 529×442, DOT152460 ≈ 883×556); only the gusset tray has a lid; a 1-2-3 bottom laid out is glued on the side seam only", async () => {
  await plant();
  const styles = JSON.parse(must(await die.dieStyles()).stylesJson) as { id: string; name: string; lid: boolean; params: { key: string; def?: unknown }[] }[];
  const want: [string, string, number, number, number][] = [
    ["gussetTray", "מגש פינות מקופלות", 543, 441, 1],
    ["rolledTray", "מגש דופן מגולגלת", 674, 364, 1],
    ["hollowTray", "מגש לשוניות נעילה", 529, 442, 1],
    // the scanned unit of DOT152460 reads 883 wide with a stray mark; the die itself is 877.5 (קו סכין: mean 0.008 מ״מ)
    ["snapLock", "תחתית 1-2-3", 883, 556, 6],
    // owner 23.10 on AKK160468 whole: "זה מארז אוזניים" — the rolled tray with its lid hinged on the back wall
    ["earBox", "מארז אוזניים", 674, 628.5, 1],
  ];
  for (const [id, short, w, h, tol] of want) {
    const s = styles.find((x) => x.id === id);
    assert.ok(s, `${id} is in the list`);
    assert.equal(styleShort(s!), short);
    const info = JSON.parse(must(await die.dieGenerate({ style: id, params: {} } as never)).infoJson) as { types: { w: number; h: number }[] };
    const [a, b] = [Math.max(info.types[0].w, info.types[0].h), Math.min(info.types[0].w, info.types[0].h)];
    assert.ok(Math.abs(a - w) <= tol && Math.abs(b - h) <= tol, `${id}: ${a.toFixed(1)} × ${b.toFixed(1)} vs ${w} × ${h}`);
  }
  assert.deepEqual(want.map(([id]) => styles.find((x) => x.id === id)!.lid), [true, false, false, false, false], "the ear box carries its lid in the die");
  // the lid tray with a tuck (AKK156106, family #22): since GOLD-NEST 1.9.2 it is 4 corners die 2 — out of the list, still built for saved jobs
  assert.ok(!styles.some((x) => x.id === "lidTray"));
  const lt = JSON.parse(must(await die.dieGenerate({ style: "lidTray", params: {} } as never)).infoJson) as { types: { w: number; h: number }[] };
  const [la, lb] = [Math.max(lt.types[0]!.w, lt.types[0]!.h), Math.min(lt.types[0]!.w, lt.types[0]!.h)];
  assert.ok(Math.abs(la - 500) <= 1 && Math.abs(lb - 426) <= 1, `lidTray: ${la} × ${lb}`);
  assert.notEqual(styleShort(styles.find((x) => x.id === "mailer")!), styleShort(styles.find((x) => x.id === "earBox")!), "\"תפריד את שני הסוגים\"");
  assert.equal(styles.find((x) => x.id === "hollowTray")!.params.find((p) => p.key === "rim")?.def, 12, "the rim (LOCK ≈ 19, the big tray 25)");
  assert.equal(glueFromLayout({ from: "generator", settings: { genStyle: "snapLock" } } as never), "straight");
  assert.equal(glueFromLayout({ from: "generator", settings: { genStyle: "hollowTray" } } as never), "", "a locked tray is not glued");
});

test("tuck boxes with a lock tongue (JobData X0856, family #14) and the burger as BIO's 4th die (owner 22–23.10, GOLD-NEST): lockTab 1 adds the tongue and its slit to the straight and the reverse tuck without changing the blank; off by default; BIO's 'סכין בסיס' goes up to 4 (המבורגר)", async () => {
  await plant();
  const styles = JSON.parse(must(await die.dieStyles()).stylesJson) as { id: string; params: { key: string; def?: unknown; max?: number; label: string }[] }[];
  const gen = async (style: string, params: Record<string, unknown>) =>
    (JSON.parse(must(await die.dieGenerate({ style, params } as never)).infoJson) as { types: { w: number; h: number; svg: string }[] }).types[0];
  for (const style of ["ste", "rte"]) {
    assert.equal(styles.find((s) => s.id === style)!.params.find((p) => p.key === "lockTab")?.def, 0, `${style}: off by default`);
    const plain = await gen(style, {}), locked = await gen(style, { lockTab: 1 });
    const cuts = (t: { svg: string }) => (t.svg.match(/class="r-cut"/g) ?? []).length;
    assert.ok(cuts(locked) > cuts(plain), `${style}: tongue and slit drawn (${cuts(plain)} → ${cuts(locked)} cut paths)`);
    assert.deepEqual([locked.w, locked.h].map(Math.round), [plain.w, plain.h].map(Math.round), `${style}: same blank`);
  }
  const variant = styles.find((s) => s.id === "bio")!.params.find((p) => p.key === "variant")!;
  assert.equal(variant.max, 4);
  assert.match(variant.label, /4 המבורגר/);
});

test("GOLD-NEST 1.8 (owner 23.10, \"תוסיף התאמה ומה שצריך\", \"תבנה מה שלא בנית\"): the seal-end carton is in the list ('סגירה בהדבקה', glued on the side seam); the ear tray ('מגש אוזניים') can lock its ears with a window instead of glue (off by default, the blank unchanged); a die file read through GOLD FLOW gets the three-way answer — a die of our own straight tuck is an exact match", async () => {
  await plant();
  const styles = JSON.parse(must(await die.dieStyles()).stylesJson) as { id: string; name: string; params: { key: string; def?: unknown }[] }[];
  const seal = styles.find((s) => s.id === "sealEnd")!;
  assert.equal(styleShort(seal), "סגירה בהדבקה");
  assert.equal(glueFromLayout({ from: "generator", settings: { genStyle: "sealEnd" } } as never), "straight");
  const ears = styles.find((s) => s.id === "trayEars")!;
  assert.equal(styleShort(ears), "מגש אוזניים");
  assert.equal(ears.params.find((p) => p.key === "earWindow")?.def, 0);
  const gen = async (params: Record<string, unknown>) => (JSON.parse(must(await die.dieGenerate({ style: "trayEars", params } as never)).infoJson) as { types: { w: number; h: number; svg: string }[] }).types[0]!;
  const glued = await gen({}), locked = await gen({ earWindow: 1 });
  const cuts = (t: { svg: string }) => (t.svg.match(/class="r-cut"/g) ?? []).length;
  assert.ok(cuts(locked) >= cuts(glued) + 4, `a window in each ear (${cuts(glued)} → ${cuts(locked)})`);
  assert.deepEqual([locked.w, locked.h].map(Math.round), [glued.w, glued.h].map(Math.round));
  // our own straight tuck, as a die file (CF2 of one up), checked against the style marked on it: exact
  const job = await loadJob({ kind: "gen", style: "ste", params: { L: 80, W: 40, D: 120 } });
  const r = await nestJob(job, null, { sheetW: 400, sheetH: 400, gripper: "bottom", gripperMm: 10, antiGripperMm: 10, sideMm: 10, gapX: 4, gapY: 4, rotations: [0], style: "grid", timeLimit: 2 } as never);
  const { truth } = await dieFileTruth(Buffer.from(r.cf2, "latin1"), "ste");
  assert.deepEqual([truth.match, truth.style], ["exact", "ste"]);
});

test("GOLD-NEST 1.9 (owner: \"Crashlock yes\"): the auto-bottom is rebuilt to the standard — lock depth beyond W/2 (auto), the tuck lid beside the glue flap by choice, no 'overlap' / 'side' any more; a layout saved with the old parameters still rebuilds (they are ignored)", async () => {
  await plant();
  const styles = JSON.parse(must(await die.dieStyles()).stylesJson) as { id: string; params: { key: string; def?: unknown }[] }[];
  const crash = styles.find((s) => s.id === "crash")!;
  const keys = crash.params.map((p) => p.key);
  assert.ok(keys.includes("lock") && keys.includes("lidFront"), keys.join(","));
  assert.ok(!keys.includes("overlap") && !keys.includes("side"), keys.join(","));
  assert.equal(crash.params.find((p) => p.key === "lidFront")?.def, 0);
  const gen = async (params: Record<string, unknown>) => (JSON.parse(must(await die.dieGenerate({ style: "crash", params } as never)).infoJson) as { types: { w: number; h: number }[] }).types[0]!;
  const now = await gen({ L: 80, W: 40, D: 120 });
  const old = await gen({ L: 80, W: 40, D: 120, overlap: 6, side: 10 });
  assert.deepEqual([old.w, old.h], [now.w, now.h], "the old parameters are ignored");
  const front = await gen({ L: 80, W: 40, D: 120, lidFront: 1 });
  assert.ok(front.w > 0 && front.h > 0);
});

test("the optimal sheet for a layout (owner 25.10: \"מידת הנייר אם בוחרים קובץ או אטלס היא אופטימלית\"): the unit is counted on every known sheet; the pick is the cheapest per unit with at least 1000 runs (the agent page's rule); the stored sheet picture carries its own colours", async () => {
  await plant();
  const { AGENT_SHEETS, MIN_RUN_SHEETS, pickSheet, runSheets } = await import("@/lib/mes/rules/agent");
  const { standaloneSheetSvg } = await import("@/lib/mes/rules/die-layout");
  const res = must(await die.dieNest({ from: "generator", name: "", settings: { ...SETTINGS, ...STE } } as never));
  const layout = res.layout!;
  // התצוגה שנשמרה עומדת בפני עצמה (כתמונה במכתב — לא מלבן שחור)
  const preview = Buffer.from(layout.files.preview.split(",")[1]!, "base64").toString("utf8");
  assert.match(preview, /^<svg[^>]*><style data-sheet-style="1">[^<]*\.r-cut\{stroke:#d6006e\}/);
  assert.equal(standaloneSheetSvg(preview), preview, "only once");
  assert.equal(standaloneSheetSvg("<div/>"), "<div/>");

  const input = applyLayout(quote({ tiers: [8000], qty: 8000 }), layout);
  const plan = must(await die.quoteSheetPlan({ input } as never));
  assert.ok(plan.length >= 5, `sheets counted: ${plan.length}`);
  for (const o of plan) assert.ok(AGENT_SHEETS.some((s) => s.w === o.w && s.l === o.l) && o.ups > 0 && o.unitCost > 0 && o.runs === runSheets(8000, o.ups), JSON.stringify(o));
  const best = plan.filter((o) => o.best);
  assert.equal(best.length, 1);
  assert.equal(plan[0], best[0], "the optimal sheet comes first");
  assert.deepEqual(best[0], { ...pickSheet(plan, 8000)!, best: true });
  if (plan.some((o) => o.runs >= MIN_RUN_SHEETS)) {
    assert.ok(best[0]!.runs >= MIN_RUN_SHEETS);
    assert.ok(plan.filter((o) => o.runs >= MIN_RUN_SHEETS).every((o) => o.unitCost >= best[0]!.unitCost));
  }
  fails(await die.quoteSheetPlan({ input: quote() } as never), /אין סידור/);
});
