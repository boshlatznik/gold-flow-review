// הדף הטכני (בעלים 2.11.2026: "לחיצה על הדפסת מאפיינים תדפיס מיד למדפסת המשרד דף טכני"; "תוסיף לוגו - ותבנה"):
// רק מה שבמסלול, שדה ריק לא תופס מקום, חומר חסר מסומן, ומספר הגיליונות כמו בכרטיס.
import { qrRows } from "@/lib/mes/box-qr";
import { jobFromScan } from "@/lib/mes/rules/scan-code";
import { techSheetLink } from "@/lib/mes/rules/tech-sheet";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { getTechSheet } from "@/lib/mes/api/tech-sheet";
import { packHost } from "@/lib/mes/rules/pack-host";
import { buildTechSheet, mergeSides, plannedUnits, sheetsToPull, type TechJob, type TechLine, type TechPantones, type TechParts, type TechRow, type TechSide } from "@/lib/mes/rules/tech-sheet";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const side = (over: Partial<TechSide> = {}): TechSide => ({ route: [], traits: {}, sheets: 100, units: 1000, die: null, pantones: [], parts: [], specSize: "", stationNotes: [], ...over });
const job = (a: TechSide, b: TechSide | null = null): TechJob => ({
  no: "245353",
  tag: "",
  name: "עבודה",
  who: ["לקוח", "", "מק״ט X"],
  keys: [{ k: "כמות", v: "1,000" }, { k: "חיתוך", v: "" }],
  names: { paper: "נייר", print: "הדפסה", die: "שטאנץ", pack: "אריזה", glue: "הדבקה", "s-1": "דבק דו צדדי" },
  fields: { "s-1": [{ key: "kind", label: "סוג דבק" }, { key: "note", label: "הערות" }] },
  a,
  b,
  sideA: "A",
  sideB: "B",
});
const row = (rows: TechRow[], label: string) => rows.find((r) => r.label === label) as TechLine | undefined;

test("the QR on the technical sheet (owner 5.11: 'להוסיף ברקוד לדף הטכני. כניסה לתוך הפקע'): a link to the job card, short enough for big modules, and a station scan reads the job number from it", () => {
  const link = techSheetLink("https://gold-mes.vercel.app/", "193306");
  assert.equal(link, "https://gold-mes.vercel.app/lookup?q=193306");
  assert.deepEqual(jobFromScan(link), { code: "193306" });
  assert.deepEqual(jobFromScan(techSheetLink("https://gold-mes.vercel.app", "193306D")), { code: "193306D" });
  assert.ok(qrRows(link).length <= 33, "version 4 at most: 0.5 mm a module in 18 mm");
});

test("sheets to pull: a quantity already in sheets is not divided again (the old sheet showed 188 for 3,375); gross counts; before the cut multiplied it", () => {
  const base = { qty: 3375, grossQty: 3375, sheetUps: 0, perSheet: 18, qtyInSheets: true, sheetCut: 2, cutStepId: null };
  assert.equal(sheetsToPull(base), 3375);
  assert.equal(sheetsToPull({ ...base, qty: 6750, grossQty: 6750, cutStepId: "step" }), 3375, "after the cut multiplied: the sheets that left the warehouse");
  assert.equal(sheetsToPull({ ...base, qty: 1000, grossQty: 1100, qtyInSheets: false, perSheet: 4 }), 275, "units: gross ÷ units on the sheet");
  assert.equal(sheetsToPull({ ...base, qty: 500, grossQty: 500, sheetUps: 24, qtyInSheets: false }), 500, "combination: the quantity is sheets");
  assert.equal(plannedUnits({ qty: 3375, perSheet: 18, qtyInSheets: true, parts: [] }), 60750);
  assert.equal(plannedUnits({ qty: 500, perSheet: 18, qtyInSheets: false, parts: [{ qty: 30 }, { qty: 20 }] }), 50);
});

test("only stations in the route, an empty field takes no place, 'לא' is nothing", () => {
  const sheet = buildTechSheet(
    job(side({ route: ["paper", "print", "ship"], traits: { paper: { material: "בריסטול SAPPI", gsm: "270", sheetSize: "72/102", grain: "קצר", supplier: "לא" }, print: { pantones: "שחור", varnish: "מט" }, uv: { type: "מבריק" }, die: { dot: "152821" } } })),
    "עובד",
  );
  assert.deepEqual(sheet.rows.map((r) => r.label), ["נייר", "צבעים"], "no UV, die or carton row: not in the route");
  const paper = row(sheet.rows, "נייר")!;
  assert.deepEqual(paper.v, ["בריסטול SAPPI", "270 גרם", "72/102"]);
  assert.deepEqual(paper.s.map((x) => x.k), ["כיוון", "לשלוף"], "supplier 'לא' takes no place");
  assert.equal(sheet.missing, 0);
  assert.deepEqual(sheet.who, ["לקוח", "מק״ט X"]);
  assert.deepEqual(sheet.keys.map((k) => k.k), ["כמות"], "no empty key");
});

test("no packing station (owner 4.11: 'תחנה אחרונה שלא מסתיימת באריזה - כל מאפייני תחנת אריזה יופיעו בה'): the last station holds it, also through a combination's later route; never prepress or paper", () => {
  assert.equal(packHost(["print", "die", "glue", "ship"]), "glue");
  assert.equal(packHost(["print", "die", "ship"]), "die");
  assert.equal(packHost(["print", "die", "glue"]), "glue", "no ship step yet");
  assert.equal(packHost(["print", "glue", "foil", "glue", "ship"]), "glue", "a second pass counts");
  assert.equal(packHost(["print", "pack", "ship"]), "", "the route has its own packing station");
  assert.equal(packHost(["print", "pack", "mount", "ship"]), "", "also when packing isn't last");
  assert.equal(packHost(["prepress", "ship"]), "");
  assert.equal(packHost(["prepress", "paper"]), "");
  assert.equal(packHost(["ship"]), "");
  assert.equal(packHost([]), "");
  assert.equal(packHost(["print", "die"], ["glue", "ship"]), "glue", "a combination goes on after the die");
  assert.equal(packHost(["print", "die"], ["glue", "pack", "ship"]), "", "and packing may be in that part");
  assert.equal(packHost(["glue", "die"], ["glue", "ship"]), "die", "as withAfterRoute: what's already in the route isn't added again");
  assert.equal(packHost(["print", "mount"], [], { sideB: true }), "", "side B joins side A at the mount: it doesn't pack");
  assert.equal(packHost(["print", "die"], [], { combo: true }), "", "a combination closes at the die, each part packs on its own route");
  assert.equal(packHost(["print", "die"], ["glue", "ship"], { combo: true }), "glue", "a shared tail still holds it");
});

test("no packing station: the technical sheet prints the packing and its instructions; 'חסר' stays for glue and pack only", () => {
  const pack = { carton: "F1", perCarton: "200", cartonsPerPallet: "40", note: "סימון לקוח על כל קרטון", pallet: "יורו" };
  const glue = buildTechSheet(job(side({ route: ["print", "glue", "ship"], traits: { pack }, packHost: "glue" })), "");
  assert.deepEqual(row(glue.rows, "קרטון מאסטר")!.v, ["סוג F1", "200 יח׳ בקרטון"]);
  assert.deepEqual(row(glue.rows, "משטחים")!.v, ["אריזה: יורו"]);
  assert.deepEqual(glue.notes, [{ station: "אריזה", text: "סימון לקוח על כל קרטון" }]);
  // אחרי שטאנץ, בלי הדבקה: אותו דבר, ושדה ריק לא "חסר"
  const die = buildTechSheet(job(side({ route: ["print", "die", "ship"], traits: { pack: { perCarton: "200" } }, packHost: "die" })), "");
  assert.deepEqual(row(die.rows, "קרטון מאסטר")!.v, ["200 יח׳ בקרטון"]);
  assert.deepEqual(row(die.rows, "קרטון מאסטר")!.missing, [], "no demand on a route that may not pack in cartons");
  // הדבקה אחרונה בלי הוראות: כמו שהיה, חסר
  const empty = buildTechSheet(job(side({ route: ["print", "glue", "ship"], packHost: "glue" })), "");
  assert.deepEqual(row(empty.rows, "קרטון מאסטר")!.missing, ["סוג קרטון", "יח׳ בקרטון"]);
  // תחנת אריזה בניתוב: בלי כפילות
  const own = buildTechSheet(job(side({ route: ["print", "pack", "ship"], traits: { pack } })), "");
  assert.deepEqual(own.notes, [{ station: "אריזה", text: "סימון לקוח על כל קרטון" }], "the note once");
  // לפני הייצור אין איפה לארוז
  const pre = buildTechSheet(job(side({ route: ["prepress", "paper", "ship"], traits: { pack } })), "");
  assert.equal(row(pre.rows, "קרטון מאסטר"), undefined);
  assert.deepEqual(pre.notes, []);
  // הדבקה בלי תחנה שמחזיקה (אחריה קבלה): הקרטון ו"חסר" נשארים כמו שהיו
  assert.deepEqual(row(buildTechSheet(job(side({ route: ["print", "glue", "recv", "ship"] })), "").rows, "קרטון מאסטר")!.missing, ["סוג קרטון", "יח׳ בקרטון"]);
  // צד ב׳ שנגמר בהצמדה לא אורז: ערכים ישנים שהועתקו אליו לא מודפסים ליד של צד א׳
  const twoSided = buildTechSheet(job(side({ route: ["print", "mount", "die", "glue", "pack", "ship"], traits: { pack } }), side({ route: ["print", "mount"], traits: { pack: { carton: "N", perCarton: "100", note: "ישן" } } })), "");
  assert.deepEqual(twoSided.rows.filter((r) => r.label.startsWith("קרטון מאסטר")).map((r) => r.label), ["קרטון מאסטר"]);
  assert.deepEqual(twoSided.notes.map((n) => n.text), ["סימון לקוח על כל קרטון"]);
});

test("'שחור' is a colour, not a pantone to check; a real pantone shows the colour store balance, or 'אין במחסן'", () => {
  const black = buildTechSheet(job(side({ route: ["print"], traits: { print: { pantones: "שחור" } } })), "");
  assert.deepEqual(row(black.rows, "צבעים")!.v, ["שחור"]);
  assert.equal(black.rows.some((r) => r.kind === "pantones"), false);

  const sheet = buildTechSheet(
    job(side({ route: ["print"], sheets: 2000, traits: { print: { face: "4", back: "0", pantones: "186 C, 871 C, 485 C" } }, pantones: [{ label: "186 C", balanceKg: 2.5, kgPer1000: 1.2 }, { label: "871 C", balanceKg: null, kgPer1000: null }, { label: "485 C", balanceKg: 0, kgPer1000: null }] })),
    "",
  );
  assert.deepEqual(row(sheet.rows, "צבעים")!.v, ["4 צבעי פנים"], "0 back colours take no place");
  const list = sheet.rows.find((r) => r.kind === "pantones") as TechPantones;
  assert.deepEqual(list.items.map((p) => p.note), ["במחסן 2.5 ק״ג · צריך 2.5 ק״ג", "אין במחסן", "אין במחסן"]);
  assert.deepEqual(list.items.map((p) => p.none), [false, true, true]);
});

test("the paper's name (owner 3.11: \"הוסף את שם הנייר\"): a plant's field in the paper station, found by its label; right after the type; empty or 'לא' takes no place", () => {
  const route = ["paper", "print"];
  const fields = { paper: [{ key: "x-17", label: "שם הנייר" }] };
  const paper = (values: Record<string, string>, f: TechJob["fields"] = fields) => row(buildTechSheet({ ...job(side({ route, traits: { paper: { material: "דופלקס גב לבן", gsm: "295", sheetSize: "72/102", ...values } } })), fields: f }, "").rows, "נייר")!;
  assert.deepEqual(paper({ "x-17": "זניט" }).v, ["דופלקס גב לבן", "זניט", "295 גרם", "72/102"]);
  assert.deepEqual(paper({ "x-17": "לא" }).v, ["דופלקס גב לבן", "295 גרם", "72/102"]);
  assert.deepEqual(paper({}).v, ["דופלקס גב לבן", "295 גרם", "72/102"]);
  assert.deepEqual(paper({ "x-17": "זניט" }, {}).v, ["דופלקס גב לבן", "295 גרם", "72/102"], "a plant without the field");
  // אם המפעל קרא כך לשדה של הספק: פעם אחת, כשם ולא כספק
  const renamed = paper({ vendor: "זניט" }, { paper: [{ key: "vendor", label: "שם נייר" }] });
  assert.deepEqual(renamed.v, ["דופלקס גב לבן", "זניט", "295 גרם", "72/102"]);
  assert.equal(renamed.s.some((x) => x.k === "ספק"), false);
  assert.equal(paper({ "x-17": "זניט", vendor: "ספק יד" }).s.find((x) => x.k === "ספק")?.v, "ספק יד", "the supplier stays");
});

test("missing material is marked, only for a station in the route: paper, die + place, carton + units per carton; 'להכניס נתונים' is missing", () => {
  const sheet = buildTechSheet(job(side({ route: ["paper", "print", "die", "pack"], traits: { pack: { perCarton: "להכניס נתונים" } } })), "");
  assert.deepEqual(row(sheet.rows, "נייר")!.missing, ["סוג נייר", "משקל נייר", "גודל גיליון"]);
  assert.deepEqual(row(sheet.rows, "צבעים")!.missing, ["צבעים או פנטונים"]);
  assert.deepEqual(row(sheet.rows, "מבלט")!.missing, ["מבלט"]);
  const carton = row(sheet.rows, "קרטון מאסטר")!;
  assert.deepEqual(carton.missing, ["סוג קרטון", "יח׳ בקרטון"]);
  assert.deepEqual(carton.v, [], "the placeholder text is not shown as a value");
  assert.equal(sheet.missing, 7);

  // המיקום — גם ממחסן המבלטים; מבלט על המכונה לא "חסר מיקום"
  const inStore = buildTechSheet(job(side({ route: ["die"], traits: { die: { dot: "152821" } }, die: { location: "C-14", stripLocation: "C-15", status: "stock", statusLabel: "במלאי" } })), "");
  assert.deepEqual(row(inStore.rows, "מבלט")!.v, ["DOT 152821", "מיקום C-14"]);
  assert.deepEqual(row(inStore.rows, "מבלט")!.missing, []);
  assert.deepEqual(row(inStore.rows, "מבלט")!.s[0], { k: "פירוק", v: "מיקום C-15" });
  const noPlace = buildTechSheet(job(side({ route: ["die"], traits: { die: { dot: "152821" } } })), "");
  assert.deepEqual(row(noPlace.rows, "מבלט")!.missing, ["מיקום מבלט"]);
  const away = buildTechSheet(job(side({ route: ["die"], traits: { die: { dot: "152821" } }, die: { location: "", stripLocation: "", status: "machine", statusLabel: "במכונה" } })), "");
  assert.deepEqual(row(away.rows, "מבלט")!.missing, []);
  assert.ok(row(away.rows, "מבלט")!.v.includes("במכונה"));
});

test("master cartons: how many to pull from the units and units per carton; a shrink job needs no carton; a combination lists each child's packing", () => {
  const sheet = buildTechSheet(job(side({ route: ["pack"], units: 51711, traits: { pack: { carton: "N", perCarton: "2000", cartonsPerPallet: "40" } } })), "");
  const carton = row(sheet.rows, "קרטון מאסטר")!;
  assert.deepEqual(carton.v, ["סוג N", "2,000 יח׳ בקרטון"]);
  assert.deepEqual(carton.s.slice(0, 2), [{ k: "לשלוף", v: "26 קרטונים" }, { k: "חלוקה", v: "25×2,000 - 1×1,711", ltr: true }]);

  const shrink = buildTechSheet(job(side({ route: ["pack"], traits: { pack: { type: "שרינק" } } })), "");
  assert.deepEqual(row(shrink.rows, "אריזה")!.missing, []);

  const combo = buildTechSheet(
    job(side({ route: ["die", "pack"], parts: [{ no: "1", item: "A", qty: 3000, ups: 6, carton: "N", perCarton: "1000" }, { no: "2", item: "B", qty: 100, ups: 2, carton: "", perCarton: "" }, ...Array.from({ length: 15 }, (_, i) => ({ no: `x${i}`, item: `I${i}`, qty: 10, ups: 1, carton: "N", perCarton: "10" }))] })),
    "",
  );
  const parts = combo.rows.find((r) => r.kind === "parts") as TechParts;
  assert.equal(parts.parts[0]!.split, "3×1,000");
  assert.equal(parts.parts[1]!.missing, true);
  assert.equal(parts.parts.length, 12, "the page stays one page");
  assert.equal(parts.more, 5);
});

test("a stage the plant added shows what was filled; notes come once, cut to size, with how many are left on the card", () => {
  const long = "א".repeat(400);
  const sheet = buildTechSheet(
    job(side({ route: ["s-1", "paper", "print", "pack", "glue"], traits: { "s-1": { kind: "דבק חם", note: long }, paper: { note: "הערה 2" }, print: { note: "הערה 3" }, pack: { note: "הערה 4" }, glue: { note: "הערה 5" } }, stationNotes: [{ centerId: "print", text: "הערה 3" }, { centerId: "pack", text: "הערה 6" }] })),
    "",
  );
  assert.deepEqual(row(sheet.rows, "דבק דו צדדי")!.s, [{ k: "סוג דבק", v: "דבק חם" }]);
  assert.equal(sheet.notes.length, 5);
  assert.equal(sheet.notes[0]!.text.length, 160);
  assert.deepEqual(sheet.notes[4], { station: "עוד", text: "2 הערות בכרטיס הפקע" });
});

test("two-sided: the same row once, a different row per side, pantones in one list marked by side; both routes", () => {
  const paper = { material: "דופלקס", gsm: "350", sheetSize: "72/102" };
  const a = side({ route: ["paper", "print", "die", "pack"], traits: { paper, print: { face: "4" }, die: { dot: "152821", diePlace: "C-1" }, pack: { carton: "N", perCarton: "100" } }, pantones: [{ label: "186 C", balanceKg: 1, kgPer1000: null }] });
  const b = side({ route: ["paper", "print"], traits: { paper, print: { face: "2" } }, pantones: [{ label: "871 C", balanceKg: null, kgPer1000: null }] });
  const sheet = buildTechSheet(job(a, b), "");
  assert.deepEqual(sheet.rows.map((r) => r.label), ["נייר", "צבעים צד A", "צבעים צד B", "פנטונים", "מבלט", "קרטון מאסטר"]);
  assert.deepEqual((sheet.rows[3] as TechPantones).items.map((p) => p.code), ["A · 186 C", "B · 871 C"]);
  assert.equal(sheet.route.length, 2);
  assert.match(sheet.route[1]!, /^צד B: 1 נייר · 2 הדפסה$/);

  // שורה שיש רק לצד B — לפני הקרטונים
  const out = mergeSides([{ kind: "line", label: "קרטון מאסטר", v: [], s: [], missing: [] }], [{ kind: "line", label: "UV", v: ["ספוט"], s: [], missing: [] }]);
  assert.deepEqual(out.map((r) => r.label), ["UV צד B", "קרטון מאסטר"]);
});

test("from the database: traits + the order spec, the die store, the colour store, the card's sheet count; a combination child reads the parent's; reading changes nothing", async () => {
  const uid = `ts-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל בדיקה", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל דף טכני" }));
  const wo = (await raw(`select id, order_id, wo_no from work_orders where plant_id = $1 and wo_no = '241102'`, [p.plantId]))[0] as { id: string; order_id: string; wo_no: string };
  await raw(`delete from route_steps where work_order_id = $1`, [wo.id]);
  for (const [i, center] of ["paper", "print", "die", "pack", "ship"].entries()) {
    await raw(`insert into route_steps (id, work_order_id, center_id, seq, status) values ($1, $2, $3, $4, 'pending')`, [crypto.randomUUID(), wo.id, center, i + 1]);
  }
  const traits = { paper: { material: "בריסטול", gsm: "270", sheetSize: "72/102" }, print: { pantones: "186 C", pantoneKg: "186 C: 2" }, die: { dot: "DOT 152821" }, pack: { carton: "N", perCarton: "1000" } };
  await raw(`update orders set center_traits = $2, per_sheet = 18, qty_ordered = 60000 where id = $1`, [wo.order_id, JSON.stringify(traits)]);
  await raw(`update work_orders set qty = 3375, gross_qty = 3375, qty_in_sheets = true where id = $1`, [wo.id]);
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, '152821', '152821', 'stock', 'C-14')`, [crypto.randomUUID(), p.plantId]);
  await raw(`insert into pantones (id, plant_id, code, coated, balance_kg) values ($1, $2, '186', 'C', 3)`, [crypto.randomUUID(), p.plantId]);
  const before = (await raw(`select center_traits from orders where id = $1`, [wo.order_id]))[0];

  const sheet = must(await getTechSheet(wo.id));
  assert.equal(sheet.no, "241102");
  assert.equal(sheet.keys.find((k) => k.k === "גיליונות")?.v, "3,375", "as on the card, not 188");
  assert.equal(sheet.keys.find((k) => k.k === "כמות")?.v, "60,000");
  assert.equal(sheet.keys.find((k) => k.k === "יח׳ במבלט")?.v, "18");
  const rows = sheet.rows;
  assert.ok(row(rows, "מבלט")!.v.includes("מיקום C-14"), "the place from the die store");
  assert.deepEqual((rows.find((r) => r.kind === "pantones") as TechPantones).items, [{ code: "186 C", note: "במחסן 3 ק״ג · צריך 7 ק״ג", none: false }]);
  assert.equal(row(rows, "קרטון מאסטר")!.s[0]!.v, "61 קרטונים", "3,375 × 18 = 60,750 units at 1,000");
  assert.deepEqual((await raw(`select center_traits from orders where id = $1`, [wo.order_id]))[0], before, "a print changes nothing on the job");

  // בן של קומבינציה: הגיליונות, הנייר והפנטונים של האב; האריזה — שלו
  const kid = (await raw(`select id, order_id from work_orders where plant_id = $1 and id <> $2 and wo_no <> '241102' order by wo_no limit 1`, [p.plantId, wo.id]))[0] as { id: string; order_id: string };
  await raw(`delete from route_steps where work_order_id = $1`, [kid.id]);
  await raw(`insert into route_steps (id, work_order_id, center_id, seq, status) values ($1, $2, 'pack', 1, 'pending')`, [crypto.randomUUID(), kid.id]);
  await raw(`insert into wo_parts (id, plant_id, parent_wo_id, order_id, child_wo_id, item_code, description, qty, ups) values ($1, $2, $3, $4, $5, 'KID', 'בן', 500, 2)`, [crypto.randomUUID(), p.plantId, wo.id, kid.order_id, kid.id]);
  await raw(`update orders set center_traits = $2 where id = $1`, [kid.order_id, JSON.stringify({ pack: { carton: "3X", perCarton: "100" } })]);
  await raw(`update work_orders set qty = 500, gross_qty = 500, qty_in_sheets = false where id = $1`, [kid.id]);
  const child = must(await getTechSheet(kid.id));
  assert.equal(child.tag, "חלק מקומבינציה 241102");
  assert.equal(child.keys.find((k) => k.k === "גיליונות בקומבינציה")?.v, "3,375");
  assert.equal(child.keys.find((k) => k.k === "כמות")?.v, "500");
  assert.deepEqual(row(child.rows, "נייר")!.v, ["בריסטול", "270 גרם", "72/102"], "the parent's paper");
  assert.deepEqual(row(child.rows, "קרטון מאסטר")!.v.slice(0, 2), ["סוג 3X", "100 יח׳ בקרטון"], "its own packing");

  // קומבינציה: רשימת הבנים עם הקרטונים
  await raw(`update work_orders set sheet_ups = 24 where id = $1`, [wo.id]);
  const combo = must(await getTechSheet(wo.id));
  assert.equal(combo.tag, "קומבינציה");
  assert.equal((combo.rows.find((r) => r.kind === "parts") as TechParts).parts[0]!.split, "5×100");
});

test("two-sided from the database: printed from either side, the same page data with the other side's number", async () => {
  const uid = `ts-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל בדיקה", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל דו צדדי" }));
  const rows = (await raw(`select id, order_id, wo_no from work_orders where plant_id = $1 order by wo_no limit 2`, [p.plantId])) as { id: string; order_id: string; wo_no: string }[];
  const [a, b] = [rows[0]!, rows[1]!];
  const noB = `${a.wo_no}D`;
  await raw(`update work_orders set wo_no = $2, linked = $3 where id = $1`, [b.id, noB, a.wo_no]);
  for (const [w, face] of [[a, "4"], [b, "2"]] as const) {
    await raw(`delete from route_steps where work_order_id = $1`, [w.id]);
    await raw(`insert into route_steps (id, work_order_id, center_id, seq, status) values ($1, $2, 'print', 1, 'pending')`, [crypto.randomUUID(), w.id]);
    await raw(`update orders set center_traits = $2 where id = $1`, [w.order_id, JSON.stringify({ print: { face } })]);
  }
  const fromA = must(await getTechSheet(a.id));
  const fromB = must(await getTechSheet(b.id));
  assert.equal(fromA.tag, `דו צדדי · צד B: ${noB}`);
  assert.equal(fromB.tag, `דו צדדי · צד A: ${a.wo_no}`);
  const labels = fromA.rows.map((r) => r.label);
  assert.ok(labels.includes("צבעים צד A") && labels.includes("צבעים צד B"), labels.join());
  assert.deepEqual(fromB.rows, fromA.rows, "the same rows from either side");
  assert.equal(fromB.no, noB);
});
