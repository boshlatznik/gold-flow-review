// הצעת מחיר → הזמנה / פקע: כל מה שבהצעה עובר לפקע, במיפוי אחד (rules/quote-job) להפיכה ולהעתקה.
// the owner 8.12.2026 (1003710): "הועתק מהצעה. בתהליך למרות שיש אריזה - התחנה האחרונה היא הדבקה. לא נכנסה מידת הגיליון.
// לא נכנס פרוצס וכו. צריך לוודא שיכנס כל מה שאפשר נכון".
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { loadTraits } from "@/lib/mes/traits-api";
import { emptyQuote, type QuoteInput, type StepId } from "@/lib/mes/quote";
import { quoteJobTraits, quoteSheetSize } from "@/lib/mes/rules/quote-job";
import { defaultRules } from "@/lib/mes/quote-rules";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

function job(over: Partial<QuoteInput> = {}, steps: StepId[]): QuoteInput {
  const base = emptyQuote();
  const on = { ...base.steps };
  for (const key of Object.keys(on) as StepId[]) on[key] = steps.includes(key);
  return {
    ...base,
    customer: `לקוח ${crypto.randomUUID().slice(0, 4)}`,
    description: "קופסה בדיקה",
    tiers: [5000, 10000],
    qty: 5000,
    sale: [1.5, 1.2],
    ups: 3,
    sheetW: 72,
    sheetL: 90,
    gsm: 325,
    paperId: "duplex-white",
    colors: 4,
    pantones: 2,
    process: true,
    dot: "DOT 7710",
    newDie: false,
    sheetsPerPallet: 1500,
    perCarton: 250,
    cartonsPerPallet: 40,
    glueType: "straight",
    picks: { glue: "c4", lam: "soft" },
    steps: on,
    ...over,
  };
}

const FULL: StepId[] = ["print", "lam", "die", "glue", "strip", "pack", "plates"];

async function plant() {
  const uid = `qm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מכירות", `${uid}@t.test`]);
  asUser(uid);
  const me = must(await api.bootstrap({ plantName: "מפעל הפיכה" }));
  // סוג למינציה במחירון (הבחירה בתחנה היא ההוראה)
  const book = must(await quotes.getQuoteRules());
  must(await quotes.saveQuoteRules({ ...book, stations: book.stations.map((s) => (s.stepId === "lam" ? { ...s, options: [{ id: "soft", name: "סופט טאץ׳", setup: 0, run: 0.9 }] } : s)) }));
  return me;
}

async function routeOf(woId: string): Promise<string[]> {
  const rows = (await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [woId])) as { center_id: string }[];
  return rows.map((row) => row.center_id);
}

async function orderOf(woId: string) {
  const [row] = (await raw(`select o.spec, o.center_traits, o.per_sheet, o.qty_ordered from orders o join work_orders w on w.order_id = o.id where w.id = $1`, [woId])) as {
    spec: string;
    center_traits: string;
    per_sheet: number;
    qty_ordered: number;
  }[];
  return { spec: JSON.parse(row!.spec) as Record<string, string>, traits: JSON.parse(row!.center_traits) as Record<string, Record<string, string>>, perSheet: Number(row!.per_sheet), qty: Number(row!.qty_ordered) };
}

test("1003710: print (process + Pantone) + lamination + glue + pack converted → route ends pack → ship, sheet size, process, colours, glue type and packing on the job's instructions", async () => {
  await plant();
  const saved = must(await quotes.saveQuote({ input: job({}, FULL), id: "" }));
  const done = must(await quotes.convertQuote({ id: saved.id, tier: 0 }));
  // המסלול: נייר, קדם דפוס, התחנות לפי סדר הייצור, אריזה וממתין למשלוח בסוף
  assert.deepEqual(await routeOf(done.woId), ["paper", "prepress", "print", "lam", "die", "glue", "pack", "ship"]);
  const order = await orderOf(done.woId);
  assert.equal(order.perSheet, 3, "units per sheet from the quote");
  assert.equal(order.spec.sheetW, "72");
  assert.equal(order.spec.sheetL, "90");
  assert.equal(order.spec.dieTool, "DOT 7710", "the die number goes to the job");
  assert.equal(order.spec.glue, "4 פינות", "the glue picked on the station, not the default glueType");
  // מה שמסך ההוראות («הצג מאפיינים») מציג לכל תחנה
  const view = must(await loadTraits(done.woId));
  const v = view.values;
  assert.equal(v.paper?.sheetSize, "72/90", "sheet size in the paper station");
  assert.equal(v.paper?.gsm, "325");
  assert.equal(v.print?.process, "כן", "process printing");
  assert.equal(v.print?.face, "4");
  assert.equal(v.print?.pantones, "2 פנטון");
  assert.equal(v.lam?.type, "סופט טאץ׳");
  assert.equal(v.die?.dot, "DOT 7710");
  assert.equal(v.die?.strip, "כן", "stripping is on");
  assert.equal(v.glue?.glue, "כן");
  assert.equal(v.glue?.type, "4 פינות");
  assert.equal(v.pack?.type, "קרטון", "the quote prices packing in cartons");
  assert.equal(v.pack?.perCarton, "250");
  assert.equal(v.pack?.cartonsPerPallet, "40");
  assert.deepEqual(view.steps.map((s) => s.centerId), ["paper", "prepress", "print", "lam", "die", "glue", "pack", "ship"], "the instructions screen lists the whole route");
});

test("estimates are not instructions: no units per carton typed in the quote → the packer's field stays empty; no print → no process", async () => {
  await plant();
  const saved = must(await quotes.saveQuote({ input: job({ perCarton: 0, cartonsPerPallet: 0, process: false }, FULL), id: "" }));
  const done = must(await quotes.convertQuote(saved.id));
  const v = must(await loadTraits(done.woId)).values;
  assert.equal(v.pack?.perCarton, "");
  assert.equal(v.pack?.cartonsPerPallet, "");
  assert.equal(v.print?.process, "לא", "process off in the quote");
  // הצעה בלי הדפסה: אין פרוצס ואין צבעים
  const plain = quoteJobTraits(job({}, ["die", "pack"]), defaultRules());
  assert.equal(plain.print, undefined);
  assert.equal(quoteSheetSize({ sheetW: 0, sheetL: 90 }), "");
});

test("packing set to 'cost only' in the price book → the route ends at the last real station, then shipping; a plant stage the book links to keeps its place in the order, not before the paper", async () => {
  const me = await plant();
  const book = must(await quotes.getQuoteRules());
  must(await quotes.saveQuoteRules({ ...book, stations: book.stations.map((s) => (s.stepId === "pack" || s.stepId === "strip" ? { ...s, stage: "" } : s)) }));
  const noPack = must(await quotes.convertQuote(must(await quotes.saveQuote({ input: job({}, FULL), id: "" })).id));
  assert.deepEqual(await routeOf(noPack.woId), ["paper", "prepress", "print", "lam", "die", "glue", "ship"]);
  // שלב שהמפעל הוסיף (s-…), מקושר לאריזה במחירון: אחרי ההדבקה, לפני המשלוח
  const stage = must(await api.createStage({ name: `אריזה ידנית ${crypto.randomUUID().slice(0, 4)}`, column: 0 }));
  const book2 = must(await quotes.getQuoteRules());
  must(await quotes.saveQuoteRules({ ...book2, stations: book2.stations.map((s) => (s.stepId === "pack" ? { ...s, stage: stage.id } : s)) }));
  const custom = must(await quotes.convertQuote(must(await quotes.saveQuote({ input: job({}, FULL), id: "" })).id));
  assert.deepEqual(await routeOf(custom.woId), ["paper", "prepress", "print", "lam", "die", "glue", stage.id, "ship"]);
  // העתקת תהליך מהצעה — אותו מסלול
  const { loadQuote } = await import("@/lib/mes/api/copy");
  const quoteRow = (await raw(`select quote_id from orders o join work_orders w on w.order_id = o.id where w.id = $1`, [custom.woId])) as { quote_id: string }[];
  assert.deepEqual((await loadQuote(await getSql(), me.plantId, quoteRow[0]!.quote_id)).route, await routeOf(custom.woId));
});

test("custom steps ('+ שלב') have no production station: their names go to the finishing note; tier choice sets the quantity and the unit price", async () => {
  await plant();
  const input = job({ customSteps: [{ name: "הדבקת מגנט", per: "fixed", price: 250 }, { name: "ספירה ידנית", per: "k", price: 40 }] }, FULL);
  const saved = must(await quotes.saveQuote({ input, id: "" }));
  const done = must(await quotes.convertQuote({ id: saved.id, tier: 1 }));
  const order = await orderOf(done.woId);
  assert.match(order.spec.finishNote, /שלבים נוספים מההצעה: הדבקת מגנט, ספירה ידנית/);
  assert.equal(order.qty, 10000, "the second tier");
  assert.equal(order.spec.unitPrice, "1.2");
  // שלב חופשי אינו תחנה: המסלול לא משתנה
  assert.deepEqual(await routeOf(done.woId), ["paper", "prepress", "print", "lam", "die", "glue", "pack", "ship"]);
});

test("a multi-item quote: item 2 converts with its own sheet, colours, glue and packing; converting again is refused", async () => {
  await plant();
  const first = job({}, FULL);
  const second = { ...job({ sheetW: 50, sheetL: 70, colors: 2, pantones: 0, process: false, glueType: "auto", picks: {}, perCarton: 500, dot: "DOT 2" }, ["print", "die", "glue", "strip", "pack", "plates"]), more: [] };
  const saved = must(await quotes.saveQuote({ input: { ...first, more: [second] }, id: "" }));
  const done = must(await quotes.convertQuote({ id: saved.id, item: 1 }));
  assert.deepEqual(await routeOf(done.woId), ["paper", "prepress", "print", "die", "glue", "pack", "ship"]);
  const v = must(await loadTraits(done.woId)).values;
  assert.equal(v.paper?.sheetSize, "50/70");
  assert.equal(v.print?.face, "2");
  assert.equal(v.print?.process, "לא");
  assert.equal(v.glue?.type, "תחתית", "automatic bottom");
  assert.equal(v.pack?.perCarton, "500");
  const again = await quotes.convertQuote({ id: saved.id, item: 0 });
  assert.equal(again.ok, false);
  assert.match((again as { error: string }).error, /כבר הפכה להזמנה/);
});

test("copy process from a quote into an existing job uses the same mapping: sheet size, process, glue and packing fill only empty instructions", async () => {
  const me = await plant();
  const target = must(await quotes.convertQuote(must(await quotes.saveQuote({ input: job({ description: "יעד" }, ["die", "pack"]), id: "" })).id));
  const [{ order_id: orderId }] = (await raw(`select order_id from work_orders where id = $1`, [target.woId])) as { order_id: string }[];
  // פקע שההוראות שלה נמחקו, ומה שכבר נרשם בה (יח׳ בקרטון) — נשאר
  await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ pack: { perCarton: "120" } })]);
  const source = must(await quotes.saveQuote({ input: job({}, FULL), id: "" }));
  const { copyFromQuote } = await import("@/lib/mes/api/copy");
  await copyFromQuote(await getSql(), me.plantId, orderId, target.woId, source.id, false);
  const v = must(await loadTraits(target.woId)).values;
  assert.equal(v.paper?.sheetSize, "72/90");
  assert.equal(v.print?.process, "כן");
  assert.equal(v.glue?.type, "4 פינות");
  assert.equal(v.pack?.perCarton, "120", "what the job already had stays");
  assert.equal(v.pack?.cartonsPerPallet, "40");
});

test("QA F10: the line a quote turned into is deleted in 'change order' — the quote is no longer 'turned into an order' and converts again", async () => {
  await plant();
  const saved = must(await quotes.saveQuote({ input: job({}, FULL), id: "" }));
  const done = must(await quotes.convertQuote({ id: saved.id, tier: 0 }));
  const orderOfQuote = async () => ((await raw(`select order_id from quotes where id = $1`, [saved.id]))[0] as { order_id: string | null }).order_id;
  assert.ok(await orderOfQuote(), "converted");
  const edit = (view: Awaited<ReturnType<typeof api.getOpenedOrder>> extends infer T ? (T extends { ok: true; data: infer D } ? D : never) : never, drop: string, added: unknown[]) =>
    api.updateOpenedOrder({
      orderCode: done.orderCode, orderNo: view.orderNo, contact: "", phone: "", email: "", address: "", city: "", reason: "הלקוח החליף פריט",
      lines: view.items.map((i) => ({ orderId: i.orderId, itemCode: i.itemCode, description: i.description, qty: i.qty, unitPrice: i.unitPrice, action: i.orderId === drop ? "delete" : "keep", cancelReason: "" })),
      added,
    } as never);
  // שורה נוספת בהזמנה (את כל השורות אי אפשר למחוק), ואז מוחקים את השורה מההצעה
  must(await edit(must(await api.getOpenedOrder(done.orderCode)), "", [{ itemCode: `OTHER-${crypto.randomUUID().slice(0, 4)}`, description: "פריט אחר", details: "", qty: 100, due: "2026-12-30", unitPrice: "1", aux: false }]));
  const view = must(await api.getOpenedOrder(done.orderCode));
  const line = view.items.find((i) => i.jobNo === done.jobNo)!;
  must(await edit(view, line.orderId, []));
  assert.equal(await orderOfQuote(), null, "the quote is back to before the conversion");
  const again = must(await quotes.getQuote(saved.id));
  assert.notEqual(again.quote.status, "order", "the list no longer shows it as turned into an order");
  must(await quotes.convertQuote({ id: saved.id, tier: 0 }));
  assert.ok(await orderOfQuote(), "and it converts again");
});
