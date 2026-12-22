// C.O.C — תעודת התאמה (docs/coc.md): הפורמט המפושט שהבעלים אישר (26.10.2026) — המוצר, חומר גלם כללי עם שורת FSC,
// אריזה ומשלוח עם המשקל הכולל; חתימה מובנית בלי קווים ריקים; סעיף בלי נתונים לא מופיע והמספור נסגר; המסך שואל / קורא
// מסמכים ושומר לפריט, לספק ולמשלוח.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { cocDraftCore, issueCocCore, saveCocFactsCore } from "@/lib/mes/api/coc";
import { cocReadAnswer, readCocFile } from "@/lib/mes/coc-read.server";
import {
  blankFromDieSvg,
  cocDeclaration,
  cocIds,
  cocSections,
  dieMaker,
  digitalApproval,
  emptyCoc,
  factsFromRead,
  fscLine,
  packRows,
  packText,
  gsmFromSheet,
  liveFsc,
  parseFscRecord,
  productRows,
  signerRole,
  type CocData,
} from "@/lib/mes/rules/coc";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const FIX = "_test/fixtures/coc";
const fixture = (name: string) => `${FIX}/${name}`;
const haveFixtures = existsSync(fixture("FSC-C008391_SGSHK-COC-006574_search-record.pdf"));

async function pdfText(path: string): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(readFileSync(path)));
  const out = await extractText(pdf, { mergePages: true });
  return Array.isArray(out.text) ? out.text.join("\n") : String(out.text);
}

/** הנתונים של הדף שאושר (DOT167203, מפושט), כפי שהמערכת בונה אותם */
function referenceCoc(): CocData {
  const d = emptyCoc();
  return {
    ...d,
    date: "2026-10-26",
    customer: "לקוח בדיקה",
    itemCode: "8N78022001",
    description: "קופסת משלוח",
    die: { no: "DOT167203", maker: "עומן לייזר", date: "2026-10-13" },
    po: "PO-1",
    job: "245400",
    qty: 4000,
    docNo: "M00012/26",
    product: { ...d.product, type: "קופסת משלוח", l: 364.84, w: 97.22, h: 37, unitWeightG: 65, unitWeightNote: "ליחידה מודבקת" },
    process: ["הדפסה", "הצמדה לגל", "חיתוך בשטאנץ לפי DOT167203", "הדבקה"],
    layers: [
      { kind: "printed", material: "StarBlanc", detail: "205 גר׳/מ״ר", maker: "IP Sun", makerNote: "סין", ref: "", refNote: "" },
      { kind: "liner", material: "קרטון גלי חום, גל E", detail: "(ח״צ)", maker: "אריזות שדרות בע״מ", makerNote: "", ref: "", refNote: "" },
    ],
    pack: { perCarton: 100, cartons: 40, pallets: 2, grossKg: 290, labels: true, glued: true, note: "קרטונים סגורים בסרט." },
    fsc: [{ org: "Shandong International Paper & Sun Coated Paperboard Co., Ltd", licence: "FSC-C008391", cert: "SGSHK-COC-006574", standard: "FSC-STD-40-004 V3-1", validUntil: "2029-08-12" }],
    signer: { name: "הבעלים", role: "בעלים", at: "2026-10-26 09:05:00+00" },
  };
}

/** כל הטקסט שהדף מדפיס מהנתונים (מזהים, המוצר, השכבות, FSC, האריזה, ההצהרה, החתימה) */
function printedTexts(d: CocData): string[] {
  const ids = cocIds(d).flatMap((r) => [r.label, r.value, r.note ?? ""]);
  const prod = productRows(d).flatMap((r) => [r.label, r.value, r.note ?? ""]);
  const layers = d.layers.flatMap((l) => [l.material, l.detail, l.maker, l.makerNote]);
  const pack = packRows(d).flatMap((r) => [r.label, r.value, r.note ?? ""]);
  return [...ids, ...prod, ...layers, fscLine(d), ...pack, packText(d), cocDeclaration(d), d.signer ? digitalApproval(d.signer) : ""].filter((t) => t !== "");
}

test("C.O.C rules (simplified, owner 26.10): product · raw material · packing; a section without data is not shown and the numbers close up; the declaration names the material section and the die", () => {
  const full = referenceCoc();
  assert.deepEqual(cocSections(full).map((s) => [s.key, s.n]), [["product", 1], ["material", 2], ["pack", 3]]);
  assert.equal(cocDeclaration(full), "אנו מאשרים כי המוצר המתואר בתעודה זו יוצר מחומר הגלם המפורט בסעיף 2, לפי שרטוט קו הסכין DOT167203 ובהתאם למפרט הלקוח, נבדק ונארז לפני המשלוח.");
  assert.deepEqual(productRows(full).map((r) => r.label), ["סוג", "מידות", "משקל יחידה", "ייצור"]);
  assert.equal(productRows(full)[3]!.value, "הדפסה, הצמדה לגל, חיתוך בשטאנץ לפי DOT167203, הדבקה");
  // בלי חומר: האריזה היא 2
  const noLayers = { ...full, layers: [] };
  assert.deepEqual(cocSections(noLayers).map((s) => [s.key, s.n]), [["product", 1], ["pack", 2]]);
  assert.equal(cocDeclaration(noLayers), "אנו מאשרים כי המוצר המתואר בתעודה זו יוצר לפי שרטוט קו הסכין DOT167203 ובהתאם למפרט הלקוח, נבדק ונארז לפני המשלוח.");
  // C.O.C מינימלי: המוצר והכמות — בלי חומר, בלי משקל, בלי מבלט
  const minimal: CocData = { ...emptyCoc(), date: "2026-10-26", customer: "אריזות כרמל", itemCode: "BOX-440", description: "קופסת מכסה טלסקופית", job: "241101", qty: 100, docNo: "M00003/26", product: { ...emptyCoc().product, l: 220, w: 160, h: 80 }, signer: { name: "הבעלים", role: "בעלים", at: "" } };
  assert.deepEqual(cocSections(minimal).map((s) => [s.key, s.n]), [["product", 1], ["pack", 2]]);
  assert.deepEqual(packRows(minimal).map((r) => r.label), ["כמות שסופקה"], "only the quantity is known");
  assert.equal(packText(minimal), "");
  assert.equal(cocDeclaration(minimal), "אנו מאשרים כי המוצר המתואר בתעודה זו יוצר בהתאם למפרט הלקוח, נבדק ונארז לפני המשלוח.");
  assert.deepEqual(cocIds(minimal).map((r) => r.label), ["לקוח", "מק״ט", "פקע", "תעודת משלוח"], "no die, no PO — not shown; the quantity is in packing");
  assert.equal(cocDeclaration({ ...minimal, qty: 0 }), "אנו מאשרים כי המוצר המתואר בתעודה זו יוצר בהתאם למפרט הלקוח, ונבדק לפני המשלוח.");
});

test("C.O.C packing and total weight (owner 26.10: \"משקל האריזה הכללי גם חשוב\"): quantity, per carton, cartons, pallets, gross weight with the product's own weight beside it; the packing line from what is known", () => {
  const full = referenceCoc();
  assert.deepEqual(packRows(full).map((r) => [r.label, r.value]), [["כמות שסופקה", "4,000"], ["יח׳ בקרטון", "100"], ["קרטונים", "40"], ["משטחים", "2"], ["משקל כולל (ברוטו)", "290"]]);
  assert.equal(packRows(full)[4]!.note, "משקל המוצר: 260 ק״ג (4,000 × 65 גר׳)");
  assert.equal(packText(full), "היחידות מודבקות, ארוזות ב־40 קרטונים של 100 יח׳, על 2 משטחים. על כל קרטון: מק״ט, כמות ומספר פקע. קרטונים סגורים בסרט.");
  assert.equal(packText({ ...full, pack: { ...full.pack, pallets: 1, glued: false, labels: false, note: "" } }), "היחידות ארוזות ב־40 קרטונים של 100 יח׳, על 1 משטח.");
  // FSC: שורה אחת, שייכת ליצרן; פג תוקף — אין שורה
  assert.equal(fscLine(full), "יצרן הקרטון המודפס מחזיק אישור FSC לשרשרת המשמורת (FSC-C008391, בתוקף עד 12/08/2029). האישור שייך ליצרן הקרטון. תעודות ומפרטי הספקים זמינים לפי בקשה.");
  assert.equal(fscLine({ ...full, fsc: [{ ...full.fsc[0]!, validUntil: "2026-01-01" }] }), "");
  assert.equal(liveFsc({ ...full, fsc: [{ ...full.fsc[0]!, validUntil: "2026-01-01" }] }).length, 0);
});

test("C.O.C: no placeholder or empty line in an issued COC — no '—', no blanks, no fill-in fields; registered name 'תעשיות', email office@ only", () => {
  for (const d of [referenceCoc(), { ...emptyCoc(), customer: "אריזות כרמל", itemCode: "BOX-440", description: "קופסה", signer: { name: "הבעלים", role: "", at: "2026-10-25 12:05:00+00" } }]) {
    for (const text of printedTexts(d)) {
      // "—" כמפריד בתוך טקסט מותר; "—" במקום ערך — לא
      assert.doesNotMatch(text, /^\s*[—–-]+\s*$|[:·]\s*[—–]\s*(?:·|$)|_{2,}|undefined|NaN|null|\[object/, `placeholder in: ${text}`);
      assert.ok(text.trim(), "no empty value");
    }
    for (const row of [...cocIds(d), ...productRows(d), ...packRows(d)]) assert.ok(row.value.trim(), `${row.label} printed without a value`);
  }
  const sheet = readFileSync("src/components/coc-sheet.tsx", "utf8");
  assert.doesNotMatch(sheet, /contentEditable|contenteditable|data-hint|className="fill"/, "no fill-in fields on the page");
  assert.doesNotMatch(sheet, /zahav@/);
  // the plant's identity comes from its own profile (plant_profile, migration 0351; byte-for-byte check in plant-profile.test.ts)
  assert.match(sheet, /webLine\(plant\)/);
  assert.match(sheet, /docLine\(plant, "delivery\.name"\)/);
  assert.match(readFileSync("migrations/0351_plant_profile.sql", "utf8"), /'delivery\.name', 'אות הזהב תעשיות אריזות ודפוס בע״מ'/);
  assert.doesNotMatch(readFileSync("src/components/delivery-docs.tsx", "utf8"), /CocEditor|coc-field/, "the old editable COC is gone");
  // הפורמט המפושט: בלי טבלת תכונות, בלי טבלת FSC מלאה, בלי שרטוט הסכין הפרוס
  assert.doesNotMatch(sheet, /className="props"|className="fsc"|DieDrawing/);
});

test("C.O.C helpers: die maker by number, calculated gsm from the sheet, blank size from the GOLD-NEST unit drawing", () => {
  assert.equal(dieMaker("DOT167203"), "עומן לייזר");
  assert.equal(dieMaker("167203"), "עומן לייזר");
  assert.equal(dieMaker("W9206"), "מבלט");
  assert.equal(dieMaker("DGLX2542"), "מבלט");
  assert.equal(dieMaker(""), "");
  assert.equal(gsmFromSheet(0.1963, 715, 1015), 270, "0.1963 kg on 715×1015 ≈ 270 g/m²");
  assert.equal(gsmFromSheet(0, 715, 1015), 0);
  // pipeline.mjs typeSvg: bbox + 4% of the long side on each side
  const pad = 531 * 0.04;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-pad} ${-pad} ${531 + 2 * pad} ${306 + 2 * pad}"><path d="M0 0"/></svg>`;
  assert.deepEqual(blankFromDieSvg(svg), { w: 531, h: 306 });
  assert.deepEqual(blankFromDieSvg("<svg></svg>"), { w: 0, h: 0 });
});

test("C.O.C FSC: the search.fsc.org record is read without AI — licence, certificate, valid until, organisation, standard, checked on; the section says the certificates belong to the material maker", { skip: !haveFixtures && "fixtures missing (_test/fixtures/coc — copied from Downloads, not in git)" }, async () => {
  const a = parseFscRecord(await pdfText(fixture("FSC-C008391_SGSHK-COC-006574_search-record.pdf")))!;
  assert.deepEqual([a.licence, a.cert, a.validUntil, a.status, a.standard, a.checkedOn], ["FSC-C008391", "SGSHK-COC-006574", "2029-08-12", "valid", "FSC-STD-40-004 V3-1", "2026-10-25"]);
  assert.equal(a.org, "Shandong International Paper & Sun Coated Paperboard Co., Ltd");
  assert.match(a.address, /Xiguan Street.*Yanzhou.*CHINA/);
  const b = parseFscRecord(await pdfText(fixture("FSC-C007031_SGSHK-COC-004640_search-record.pdf")))!;
  assert.deepEqual([b.licence, b.cert, b.validUntil], ["FSC-C007031", "SGSHK-COC-004640", "2028-05-13"]);
  assert.equal(parseFscRecord("Basis weight 205 g/m2"), null, "not an FSC record");
  // הקריאה מהקובץ — בלי AI (אין מפתח בבדיקות)
  const read = await readCocFile({ bytes: readFileSync(fixture("FSC-C007031_SGSHK-COC-004640_search-record.pdf")), mime: "application/pdf", name: "fsc.pdf" });
  assert.equal(read.kind, "fsc");
  assert.equal(read.fsc[0]?.licence, "FSC-C007031");
  // הדף: שורת "שייכות ליצרן הקרטון" רק בתוך סעיף ה־FSC, ולא טענה שהמוצר עצמו מוסמך
  const sheet = readFileSync("src/components/coc-sheet.tsx", "utf8");
  // שורת ה־FSC בתוך חומר הגלם, ושייכת ליצרן הקרטון
  const material = sheet.slice(sheet.indexOf("{materialSec ? ("), sheet.indexOf("{packSec ? ("));
  assert.match(material, /\{fsc \? <p className="fscline">/);
  assert.match(fscLine({ fsc: [{ org: a.org, licence: a.licence, cert: a.cert, standard: a.standard, validUntil: a.validUntil }], date: "2026-10-26" }), /האישור שייך ליצרן הקרטון/);
  assert.doesNotMatch(sheet, /המוצר (?:מוסמך|מאושר) FSC|FSC certified product/i);
});

test("C.O.C reading a spec sheet: the model's JSON becomes rows for the job's gsm; a supplier COC fills the liner with the calculated gsm; an expired FSC is not saved", async () => {
  const answer = "```json\n" + JSON.stringify({ kind: "spec", maker: "IP Sun", makerNote: "Shandong, סין", grade: "StarBlanc Ivory Board · High Bulk", revision: "07.2025", props: [{ label: "משקל בסיס", value: "205±6", unit: "g/m²", method: "ISO 536" }, { label: "עובי", value: "310±10", unit: "µm", method: "ISO 534" }, { label: "", value: "x" }] }) + "\n```";
  const read = cocReadAnswer(answer);
  assert.equal(read.kind, "spec");
  assert.equal(read.props.length, 2, "a row without a label is dropped");
  assert.deepEqual(factsFromRead(read, { boardMaker: "", linerMaker: "", linerMakerNote: "", linerMaterial: "" }).item, { boardMaker: "IP Sun", boardMakerNote: "Shandong, סין" });
  assert.equal(cocReadAnswer("not json").kind, "other");
  // דרך aiFetch עם תשובה מזויפת (כמו קובץ הזמנה): PDF עם שכבת טקסט נשלח כטקסט
  if (haveFixtures) {
    const before = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "test-key";
    try {
      let asked = "";
      const fetcher = (async (_url: string, init: RequestInit) => {
        asked = String(init.body);
        return new Response(JSON.stringify({ choices: [{ message: { content: answer } }] }), { status: 200 });
      }) as unknown as typeof fetch;
      const spec = await readCocFile({ bytes: readFileSync(fixture("StarBlanc-bymagai.pdf")), mime: "application/pdf", name: "StarBlanc.pdf" }, { gsm: "205", fetcher });
      assert.equal(spec.kind, "spec");
      assert.match(asked, /ONLY the column of 205 g\/m²/);
      assert.match(asked, /StarBlanc Ivory Board/, "the sheet's text went to the model");
    } finally {
      if (before === undefined) delete process.env.XAI_API_KEY;
      else process.env.XAI_API_KEY = before;
    }
  }
  const coc = cocReadAnswer(JSON.stringify({ kind: "supplierCoc", maker: "אריזות שדרות בע״מ", makerNote: "ייצור קרטון גלי", material: "ח״צ חום, גל E", code: "9ZSDH00017", sheetW: 715, sheetL: 1015, sheetKg: 0.1963, glue: "לבן 99431", revision: "07.10.2026", docNo: "SH267004047", orderNo: "14327" }));
  const liner = factsFromRead(coc, { boardMaker: "IP Sun", linerMaker: "", linerMakerNote: "", linerMaterial: "" }).item!;
  assert.deepEqual([liner.linerMaker, liner.linerRef, liner.linerRefNote, liner.linerSheetKg], ["אריזות שדרות בע״מ", "תעודת התאמה 07.10.2026", "ת.מ. SH267004047 · הזמנה 14327", 0.1963]);
  assert.deepEqual(factsFromRead({ ...cocReadAnswer("{}"), kind: "fsc", fsc: [{ org: "X", licence: "FSC-C000001", cert: "", standard: "", validUntil: "", status: "other" }] }, { boardMaker: "X", linerMaker: "", linerMakerNote: "", linerMaterial: "" }), {}, "an FSC record that is not valid is not saved");
});

test("C.O.C signatures: the signer's name, role and time always; the signature image and the plant stamp only when they exist", () => {
  assert.equal(signerRole(["owner"]), "בעלים");
  assert.equal(signerRole(["sales", "production"]), "מנהל ייצור");
  assert.equal(signerRole(["admin"]), "מנהל אדמיניסטרטיבי");
  assert.equal(digitalApproval({ name: "הבעלים", role: "בעלים", at: "2026-10-25 12:05:00+00" }), "אושר דיגיטלית ע״י הבעלים · בעלים · 25/10/2026 14:05", "Israel time (UTC+2 on 25.10)");
  assert.equal(digitalApproval({ name: "הבעלים", role: "", at: "2026-10-25" }), "אושר דיגיטלית ע״י הבעלים · 25/10/2026", "a draft has no time yet");
  const sheet = readFileSync("src/components/coc-sheet.tsx", "utf8");
  const sign = sheet.slice(sheet.indexOf("{signer ? ("), sheet.indexOf('<footer className="foot">'));
  // שם, תפקיד ותאריך תמיד על הקו; התמונות רק כשהן קיימות; בלי תמונה — שורת "אושר דיגיטלית" במקום קו ריק
  assert.match(sign, /<div className="line">\{signer\.name\}<\/div>/);
  assert.match(sign, /<div className="line">\{signer\.role \|\| "אישור איכות"\}<\/div>/);
  assert.match(sign, /\{when\}/);
  assert.match(sign, /const images = |images\.length \? \(/);
  assert.match(sheet, /const images = \[data\.signature, data\.stamp\]\.filter\(Boolean\)/);
  assert.match(sign, /<span className="digital">\{digitalApproval/, "no image — the digital approval line instead of a blank line");
});

async function newPlant() {
  const uid = `coc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "הבעלים בדיקה", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל C.O.C" }));
  return { ...p, uid };
}

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("C.O.C from a delivery-note line: what is missing is asked, answers are saved per item / supplier so the next COC asks nothing; issuing stores who, when, edition and the data, a reissue raises the edition and keeps the old one", async () => {
  const p = await newPlant();
  const member = (await import("@/lib/mes/api/core")).loadMember;
  const me = (await member(p.uid))!;
  const ord = (await raw(`select id, item_code from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as { id: string; item_code: string };
  const spec = { material: "StarBlanc", gsm: "205", supplier: "", lengthMm: "364.84", widthMm: "97.22", heightMm: "37", productKind: "קופסת משלוח", sheetW: "1015", sheetL: "715", mount: "" };
  await raw(`update orders set spec = $1, center_traits = $2 where id = $3`, [JSON.stringify(spec), JSON.stringify({ die: { dot: "DOT167203" }, mount: { type: 'ח"צ חום' }, glue: { glue: "כן" } }), ord.id]);
  const doc = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 100 }] }));
  must(await api.issueDelivery(doc.id));
  const line = (await raw(`select job_no from delivery_lines where delivery_id = $1`, [doc.id]))[0] as { job_no: string };

  const first = await cocDraftCore(me, doc.id, line.job_no);
  assert.deepEqual(first.asks.map((a) => a.key), ["boardMaker", "linerMaker", "fsc", "unitWeight", "pack"]);
  // בלי תשובות: המוצר, חומר הגלם מהמפרט של ההזמנה (בלי יצרן) והכמות
  assert.deepEqual(cocSections(first.data).map((s) => [s.key, s.n]), [["product", 1], ["material", 2], ["pack", 3]]);
  assert.deepEqual([first.data.die.no, first.data.die.maker, first.data.edition], ["DOT167203", "עומן לייזר", 1]);
  assert.deepEqual(first.data.layers.map((l) => [l.material, l.detail]), [["StarBlanc", "205 גר׳/מ״ר"], ["קרטון גלי חום", "(ח״צ)"]], "the raw material in general words");
  assert.deepEqual(first.data.process, ["הדפסה", "חיתוך בשטאנץ לפי DOT167203"], "from the job's route (print, die, pack, ship)");

  // תשובות: יצרן, ספק גלי, משקל יחידה והערת אריזה (לפריט), FSC (ליצרן), אריזה ומשקל כולל (למשלוח)
  await saveCocFactsCore(me, { deliveryId: doc.id, jobNo: line.job_no, item: { boardMaker: "IP Sun", boardMakerNote: "סין", linerMaker: "אריזות שדרות בע״מ", unitWeightG: 65, packNote: "קרטונים סגורים בסרט." } });
  await saveCocFactsCore(me, { deliveryId: doc.id, jobNo: line.job_no, fsc: { rows: [{ org: "Shandong International Paper & Sun Coated Paperboard Co., Ltd", licence: "FSC-C008391", cert: "SGSHK-COC-006574", standard: "FSC-STD-40-004 V3-1", validUntil: "2029-08-12" }], checkedOn: "2026-10-25", address: "Yanzhou, China" } });
  const done = await saveCocFactsCore(me, { deliveryId: doc.id, jobNo: line.job_no, pack: { perCarton: 25, cartons: 4, pallets: 1, grossKg: 8.5 } });
  assert.deepEqual(done.asks, [], "nothing left to ask");
  assert.deepEqual(packRows(done.data).map((r) => r.value), ["100", "25", "4", "1", "8.5"]);
  assert.equal(packRows(done.data)[4]!.note, "משקל המוצר: 6.5 ק״ג (100 × 65 גר׳)");
  assert.equal(packText(done.data), "היחידות מודבקות, ארוזות ב־4 קרטונים של 25 יח׳, על 1 משטח. קרטונים סגורים בסרט.");
  assert.match(fscLine(done.data), /FSC-C008391, בתוקף עד 12\/08\/2029/);
  assert.equal(done.data.product.unitWeightNote, "ליחידה מודבקת");

  // משלוח נוסף של אותו פריט: היצרנים, ה־FSC והמשקל לא נשאלים שוב; האריזה נלקחת מהתעודה (משטחים, קרטונים, משקל)
  const doc2 = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 50 }], pallets: 1, cartons: 2, perCarton: 25, cartonKg: 2 }));
  const again = await cocDraftCore(me, doc2.id, line.job_no);
  assert.deepEqual(again.asks, [], "saved per item and supplier; the packing comes from the note");
  assert.deepEqual([again.data.pack.cartons, again.data.pack.perCarton, again.data.pack.pallets, again.data.pack.grossKg], [2, 25, 1, 4]);
  assert.equal(again.data.edition, 1, "a new note starts at edition 1");
  // משלוח בלי אריזה בתעודה: רק האריזה נשאלת
  const doc3 = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }] }));
  assert.deepEqual((await cocDraftCore(me, doc3.id, line.job_no)).asks.map((a) => a.key), ["pack"]);

  // הנפקה: החותם — מי שמנפיק; חתימה וחותמת כשיש
  const one = await issueCocCore(me, doc.id, line.job_no);
  assert.deepEqual([one.data.edition, one.data.signer?.name, one.data.signer?.role, one.data.signature, one.data.stamp], [1, "הבעלים בדיקה", "בעלים", "", ""]);
  assert.ok(one.data.signer?.at, "issued with the time");
  must(await api.setMemberSignature({ userId: p.uid, image: PNG }));
  must(await api.setPlantStamp(PNG));
  const two = await issueCocCore(me, doc.id, line.job_no);
  assert.deepEqual([two.data.edition, two.data.signature, two.data.stamp], [2, PNG, PNG]);
  const rows = (await raw(`select edition, issued_by_name from coc_issued where delivery_id = $1 order by edition`, [doc.id])) as { edition: number; issued_by_name: string }[];
  assert.deepEqual(rows.map((r) => [Number(r.edition), r.issued_by_name]), [[1, "הבעלים בדיקה"], [2, "הבעלים בדיקה"]], "the old edition is kept");
  const old = must(await api.issuedCoc(one.id));
  assert.deepEqual([old.edition, old.signature], [1, ""], "edition 1 reprints as it was issued");
  const view = await cocDraftCore(me, doc.id, line.job_no);
  assert.deepEqual(view.issued.map((i) => i.edition), [2, 1]);
  assert.equal(view.data.edition, 3);
  // תמונה שאינה תמונה — נדחית
  assert.equal((await api.setMemberSignature({ userId: p.uid, image: "data:text/html;base64,PGI+" })).ok, false);
});

test("C.O.C rights: issuing is for admin / production / owner; a sales-only manager can't issue and can't set the plant stamp", async () => {
  const p = await newPlant();
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as { id: string };
  const doc = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }] }));
  const job = ((await raw(`select job_no from delivery_lines where delivery_id = $1`, [doc.id]))[0] as { job_no: string }).job_no;
  const sales = `coc-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מוכר', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מוכר', 'manager', 'sales')`, [sales, p.plantId]);
  asUser(sales);
  assert.equal((await api.issueCoc({ deliveryId: doc.id, jobNo: job })).ok, false);
  assert.equal((await api.setPlantStamp(PNG)).ok, false);
  asUser(p.uid);
  assert.equal((await api.issueCoc({ deliveryId: doc.id, jobNo: job })).ok, true);
});
