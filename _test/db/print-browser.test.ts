// הדפסה בלי תוכנה מותקנת (the owner 9.12): סוגי מדפסת שמדפיסים מחלון ההדפסה של הדפדפן — A4 רגיל, גיליון מדבקות A4, גליל — ליד הסוכן של היום.
// החשבון (תאים במ״מ, דפים, "להתחיל מתווית n", גודל מודול QR) והצד של השרת: שמירה, תחנות, הרשאות, תחום מפעל, ותחנה בלי מדפסת שלא עוצרת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import * as box from "@/lib/mes/box-api";
import { getStation } from "@/lib/mes/api/station";
import { listA4Printers, listFloorPrinters, listPrinterSetup, listServerPrinters, printDocumentPages, printerForCenter, printersFor, printLabelPages, savePrinter, setSheetNext, setStationPrinter } from "@/lib/mes/printer-api";
import { boxQrText, qrRows, QR_QUIET } from "@/lib/mes/box-qr";
import {
  A4,
  DEFAULT_SHEET,
  MIN_MODULE_MM,
  NATIVE,
  NO_CALIB,
  SHEET_PRESETS,
  calibFromMeasure,
  calibratedSheet,
  labelSize,
  placeCell,
  readCalib,
  fitScale,
  nextStart,
  pageCss,
  paginate,
  perSheet,
  qrModuleMm,
  readLayout,
  readSheet,
  scannableAt,
  sheetCells,
  sheetProblem,
} from "@/lib/mes/rules/browser-print";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails(r: R<unknown>, re: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
}

const preset = (id: string) => SHEET_PRESETS.find((p) => p.preset === id)!;

test("every A4 preset: cells in exact mm positions, all inside the sheet, row by row from the top left", () => {
  const expected: Record<string, { per: number; first: [number, number]; second: [number, number]; last: [number, number]; size: [number, number] }> = {
    "8": { per: 8, first: [0, 8.5], second: [105, 8.5], last: [105, 218.5], size: [105, 70] },
    "4": { per: 4, first: [0, 0.5], second: [105, 0.5], last: [105, 148.5], size: [105, 148] },
    "12": { per: 12, first: [0, 4.5], second: [105, 4.5], last: [105, 244.5], size: [105, 48] },
    "16": { per: 16, first: [0, 0.5], second: [105, 0.5], last: [105, 259.5], size: [105, 37] },
    "24": { per: 24, first: [0, 0.5], second: [70, 0.5], last: [140, 259.5], size: [70, 37] },
  };
  for (const [id, want] of Object.entries(expected)) {
    const s = preset(id);
    const cells = sheetCells(s);
    assert.equal(cells.length, want.per, `${id}: count`);
    assert.equal(perSheet(s), want.per);
    assert.deepEqual([cells[0]!.x, cells[0]!.y], want.first, `${id}: cell 1`);
    assert.deepEqual([cells[1]!.x, cells[1]!.y], want.second, `${id}: cell 2 is to its right`);
    assert.deepEqual([cells.at(-1)!.x, cells.at(-1)!.y], want.last, `${id}: last cell`);
    for (const c of cells) {
      assert.deepEqual([c.w, c.h], want.size);
      assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= A4.w + 1e-9 && c.y + c.h <= A4.h + 1e-9, `${id}: cell ${c.n} inside A4`);
    }
    // no two cells overlap
    for (const a of cells) for (const b of cells) if (a.n < b.n) assert.ok(a.x + a.w <= b.x + 1e-9 || b.x + b.w <= a.x + 1e-9 || a.y + a.h <= b.y + 1e-9 || b.y + b.h <= a.y + 1e-9, `${id}: ${a.n}/${b.n} overlap`);
    assert.equal(sheetProblem(s), "", `${id}: fits`);
  }
});

test("pages: 21 labels on 8-up = 3 pages (8, 8, 5); start at label 5 = first page 4, and the next start is remembered", () => {
  const s = DEFAULT_SHEET;
  const items = Array.from({ length: 21 }, (_, i) => i + 1);
  const pages = paginate(s, items);
  assert.deepEqual(pages.map((p) => p.cells.length), [8, 8, 5]);
  assert.deepEqual(pages[0]!.cells.map((c) => c.cell.n), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(nextStart(s, 21), 6, "21 = 2 sheets + 5: the next print starts at label 6");

  const half = paginate(s, items, 5);
  assert.equal(half[0]!.cells.length, 4, "start 5: labels 5–8 on the first sheet");
  assert.deepEqual(half[0]!.cells.map((c) => c.cell.n), [5, 6, 7, 8]);
  assert.deepEqual([half[0]!.cells[0]!.cell.x, half[0]!.cells[0]!.cell.y], [0, 148.5], "label 5 = row 3, left");
  assert.deepEqual(half.map((p) => p.cells.length), [4, 8, 8, 1]);
  assert.deepEqual(half.flatMap((p) => p.cells.map((c) => c.item)), items, "every label once, in order");
  assert.equal(nextStart(s, 21, 5), 2);
  assert.equal(nextStart(s, 4, 5), 1, "a sheet filled to the end: a new sheet");
  assert.deepEqual(paginate(s, items, 99)[0]!.cells[0]!.cell.n, 1, "a start outside the sheet = 1");
  assert.deepEqual(paginate(s, []), []);
});

test("custom sheet: typed sizes, refused when the labels leave the A4 page; roll page rule is the label size with no margin", () => {
  const custom = readSheet({ preset: "custom", cols: 3, rows: 7, labelW: 63.5, labelH: 38.1, top: 15.15, left: 7.2, gapX: 2.5, gapY: 0 });
  const cells = sheetCells(custom);
  assert.deepEqual([cells[1]!.x, cells[1]!.y], [73.2, 15.15], "left + width + gap");
  assert.deepEqual([cells[3]!.x, cells[3]!.y], [7.2, 53.25], "second row");
  assert.equal(sheetProblem(custom), "");
  assert.match(sheetProblem(readSheet({ preset: "custom", cols: 3, rows: 2, labelW: 80, labelH: 50 })), /רחבות/);
  assert.match(sheetProblem(readSheet({ preset: "custom", cols: 1, rows: 9, labelW: 80, labelH: 50 })), /גבוהות/);
  // a known preset ignores what came with it
  assert.deepEqual(readSheet({ preset: "8", cols: 9 }), preset("8"));
  assert.equal(pageCss("browser-roll", readLayout("browser-roll", { roll: { preset: "100x70" } })), "@page { size: 100mm 70mm; margin: 0; }");
  assert.equal(pageCss("browser-roll", readLayout("browser-roll", { roll: { preset: "custom", w: 76, h: 51 } })), "@page { size: 76mm 51mm; margin: 0; }");
  assert.equal(pageCss("a4-label-sheet", readLayout("a4-label-sheet", {})), "@page { size: A4; margin: 0; }");
});

test("the label is scaled into the cell without distortion, centered, never above its size; the QR stays scannable at 70×37", () => {
  const fit = fitScale(NATIVE.boxLabel, { w: 105, h: 70 });
  assert.ok(fit.scale > 0.84 && fit.scale < 0.86, `105×70: ${fit.scale}`);
  assert.ok(fit.x >= 0 && fit.y >= 0 && fit.x + NATIVE.boxLabel.w * fit.scale <= 105 + 1e-6 && fit.y + NATIVE.boxLabel.h * fit.scale <= 70 + 1e-6, "inside the cell");
  assert.equal(fitScale(NATIVE.boxLabel, { w: 300, h: 300 }).scale, 1, "not enlarged");

  // the real container QR (box-qr.ts) at its longest: version ≤ 8
  const rows = qrRows(
    boxQrText({ code: "BX9F3K2M7Q1A", woNo: "1003577/1/2", itemCode: "PAC16002-D2-LONG-ITEM-CODE-X", description: "", customer: "", orderNo: "", qty: 25000, unitsPerBox: 200, boxNo: 125, boxCount: 250, center: "pack", details: "", printedAt: "09.12.2026 13:54" }),
  );
  const modules = rows.length + QR_QUIET * 2;
  assert.ok(modules <= 57, `version ≤ 8: ${modules}`);
  const small = { w: 70, h: 37 };
  const mm = qrModuleMm(NATIVE.boxLabel.qrMm, fitScale(NATIVE.boxLabel, small).scale, modules);
  assert.ok(mm >= MIN_MODULE_MM, `70×37: ${mm} mm a module`);
  assert.ok(scannableAt(NATIVE.boxLabel, small, modules));
  // what is too small is said, not printed blind: 40×25
  assert.equal(scannableAt(NATIVE.boxLabel, { w: 40, h: 25 }), false);
});

async function plant(name: string) {
  const uid = `bp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  return { uid, plantId: p.plantId };
}

async function manager(roles: string[]) {
  const email = `m-${crypto.randomUUID().slice(0, 8)}@t.test`;
  must(await api.createOperator({ name: `מנהל ${email}`, email, password: "12345678", role: "manager", roles } as never));
  return ((await raw(`select id from "user" where email = $1`, [email]))[0] as { id: string }).id;
}

test("printer kinds are saved on the existing printers model: paper follows the kind, the layout is kept, and the agent path refuses them", async () => {
  const { plantId } = await plant("מפעל דפדפן");
  const sheet = must(await savePrinter({ id: "", name: "גיליון 8", location: "משרד", queueName: "", kind: "a4-label-sheet", layout: { sheet: { preset: "8" } } } as never));
  const roll = must(await savePrinter({ id: "", name: "גליל", location: "", queueName: "", kind: "browser-roll", layout: { roll: { preset: "custom", w: 76, h: 51 } } } as never));
  const a4 = must(await savePrinter({ id: "", name: "A4 דפדפן", location: "", queueName: "", kind: "browser-a4" } as never));
  // the old screen (no kind sent) still saves an agent printer as before
  const agent = must(await savePrinter({ id: "", name: "דרך הסוכן", queueName: "win:HP", location: "", paper: "a4" } as never));

  const setup = must(await listPrinterSetup());
  const by = (id: string) => setup.printers.find((p) => p.id === id)!;
  assert.deepEqual([by(sheet.id).kind, by(sheet.id).paper, /^browser:/.test(by(sheet.id).queueName), by(sheet.id).next], ["a4-label-sheet", "label", true, 1]);
  assert.deepEqual(by(sheet.id).layout?.sheet, preset("8"));
  assert.deepEqual([by(roll.id).kind, by(roll.id).paper, by(roll.id).layout?.roll], ["browser-roll", "label", { preset: "custom", w: 76, h: 51 }]);
  assert.deepEqual([by(a4.id).kind, by(a4.id).paper], ["browser-a4", "a4"]);
  assert.equal(by(agent.id).kind, undefined, "an agent printer is exactly as before");

  // a sheet that leaves the page is refused, not fixed silently
  fails(await savePrinter({ id: "", name: "שבור", queueName: "", kind: "a4-label-sheet", layout: { sheet: { preset: "custom", cols: 3, rows: 2, labelW: 90, labelH: 50 } } } as never), /רחבות/);

  // lists: the sign list has the browser A4, the label list the sheet and the roll
  const floor = must(await listFloorPrinters());
  assert.ok(printersFor(floor, "sign").some((p) => p.id === a4.id));
  assert.deepEqual(printersFor(floor, "label").filter((p) => p.kind).map((p) => p.id).sort(), [roll.id, sheet.id].sort());

  // nothing reaches the print agent for a browser printer
  const page = Buffer.from("x".repeat(200)).toString("base64");
  fails(await printDocumentPages({ printerId: a4.id, refId: "s", title: "שלט", copies: 1, pages: [page] } as never), /דפדפן/);
  fails(await printLabelPages({ printerId: sheet.id, centerId: "pack", refId: "b", pages: [{ lines: page, rows: 1 }] } as never), /דפדפן/);
  const listed = must(await listA4Printers()).find((p) => p.id === a4.id)!;
  assert.deepEqual([listed.ready, /דפדפן/.test(listed.why)], [false, true]);
  // a kept document (delivery note) never lands on a browser printer
  const kept = must(await printDocumentPages({ printerId: a4.id, refId: "n", title: "תעודה", copies: 1, pages: [page], keep: true } as never));
  assert.notEqual(kept.printer, "A4 דפדפן");
  const job = (await raw(`select printer_id from print_jobs where id = $1`, [kept.jobId]))[0] as { printer_id: string };
  assert.notEqual(job.printer_id, a4.id);
  assert.ok(plantId);
});

test("per station: the tag and label printers are the existing station settings, read back with their kind; the station view carries them", async () => {
  const { plantId } = await plant("מפעל תחנות");
  const a4 = must(await savePrinter({ id: "", name: "A4", queueName: "", kind: "browser-a4" } as never));
  const sheet = must(await savePrinter({ id: "", name: "גיליון 24", queueName: "", kind: "a4-label-sheet", layout: { sheet: { preset: "24" } } } as never));
  must(await setStationPrinter({ centerId: "pack", printerId: a4.id, kind: "sign" } as never));
  must(await setStationPrinter({ centerId: "pack", printerId: sheet.id, kind: "label" } as never));
  const sign = await printerForCenter(plantId, "pack", "sign");
  const label = await printerForCenter(plantId, "pack", "label");
  assert.deepEqual([sign?.id, sign?.kind], [a4.id, "browser-a4"]);
  assert.deepEqual([label?.id, label?.kind, label?.layout?.sheet?.preset], [sheet.id, "a4-label-sheet", "24"]);
  // a stage without carton labels can't get a label printer (the existing rule)
  fails(await setStationPrinter({ centerId: "print", printerId: sheet.id, kind: "label" } as never), /אין מדבקות/);
  must(await api.updateStage({ id: "print", boxLabels: true } as never));
  must(await setStationPrinter({ centerId: "print", printerId: sheet.id, kind: "label" } as never));
  assert.equal((await printerForCenter(plantId, "print", "label"))?.id, sheet.id);

  const n = String(640000 + Math.floor(Math.random() * 9999));
  const orderId = must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `IT-${n}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2036-12-01" })).id;
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const view = must(await getStation(woId as never)) as any;
  assert.equal(view.printer.kind, "browser-a4", "the station knows its tag printer prints from the browser");
});

test("start at label n is remembered per printer: after printing it continues, a worker may set it, another plant can't touch it", async () => {
  const { uid } = await plant("מפעל גיליון");
  const sheet = must(await savePrinter({ id: "", name: "גיליון 8", queueName: "", kind: "a4-label-sheet", layout: { sheet: { preset: "8" } } } as never));
  const agent = must(await savePrinter({ id: "", name: "סוכן", queueName: "win:X", location: "" } as never));
  assert.equal(must(await setSheetNext({ printerId: sheet.id, start: 5, count: 21 } as never)).next, 2, "4 + 8 + 8 + 1: next is 2");
  assert.equal(must(await listPrinterSetup()).printers.find((p) => p.id === sheet.id)!.next, 2);
  assert.equal(must(await setSheetNext({ printerId: sheet.id, start: 7, count: 0 } as never)).next, 7, "set by hand");
  assert.equal(must(await setSheetNext({ printerId: sheet.id, start: 50, count: 0 } as never)).next, 1, "outside the sheet = 1");
  fails(await setSheetNext({ printerId: agent.id, start: 3, count: 0 } as never), /גיליון/);

  // a production manager (not the owner) prints and moves the start; the printer setup itself stays the owner's
  const prod = await manager(["production"]);
  asUser(prod);
  assert.equal(must(await setSheetNext({ printerId: sheet.id, start: 3, count: 2 } as never)).next, 5);
  fails(await savePrinter({ id: "", name: "של מנהל", queueName: "", kind: "browser-a4" } as never), /בעלים/);
  fails(await listPrinterSetup(), /בעלים/);

  // another plant: not found
  await plant("מפעל אחר");
  fails(await setSheetNext({ printerId: sheet.id, start: 3, count: 0 } as never), /גיליון/);
  fails(await setStationPrinter({ centerId: "pack", printerId: sheet.id, kind: "sign" } as never), /לא פעילה/);
  asUser(uid);
  assert.equal(must(await listPrinterSetup()).printers.find((p) => p.id === sheet.id)!.next, 5, "untouched by the other plant");
});

test("no printer never blocks: a station with no tag or label printer still makes the pallet, the carton labels and the job sign, and the sign can be printed later", async () => {
  const { plantId } = await plant("מפעל בלי מדפסת");
  // a new plant gets the seed printers today (ensurePrinters, on first use); clear its stations so none is set
  must(await listFloorPrinters());
  await raw(`delete from station_printers where plant_id = $1`, [plantId]);
  const n = String(650000 + Math.floor(Math.random() * 9999));
  const orderId = must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `IT-${n}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2036-12-01" })).id;
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["glue", "pack"] }));
  must(await api.releaseWork([woId]));
  const view = must(await getStation(woId as never)) as any;
  assert.equal(view.printer, null, "no tag printer for the station");
  const machine = ((await raw(`select id from machines where plant_id = $1 and center_id = 'glue' and active order by name limit 1`, [plantId]))[0] as { id: string }).id;
  must(await api.startSetup({ woId, machineId: machine }));
  must(await api.startRun(woId));
  // the station sends print=false when there is no printer: the pallet is made
  const made = must(await pallet.createPallet({ woId, qty: 300, print: false, kind: "split" } as never));
  assert.equal(made.qty, 300);
  // print=true with no printer is still refused (as before), so the screen never asks for it with none
  fails(await pallet.createPallet({ woId, qty: 100, print: true, kind: "split" } as never), /אין מדפסת/);
  // carton labels with no label printer: made and kept for printing
  must(await api.updateStage({ id: "glue", boxLabels: true } as never));
  const labels = must(await box.createBoxLabels({ woId, totalQty: 200, unitsPerBox: 100, spool: false } as never));
  assert.equal(labels.boxes.length, 2);
  // the sign is printed later: the pallet is in the restore list
  const signs = must(await pallet.listPallets(woId as never)) as { id: string }[];
  assert.ok(signs.some((s) => s.id === made.id), "restore list has the pallet");
});

test("calibration per printer: offset, scale and gap move every cell; what was measured goes in reversed; saved with the printer and read back", async () => {
  const calib = readCalib({ dx: 1.26, dy: -40, scale: 110, gx: 0.5, gy: -9 });
  assert.deepEqual(calib, { dx: 1.5, dy: -20, scale: 102, gx: 0.5, gy: -5 }, "half-mm steps, clamped to ±20 mm, 98–102 %, ±5 mm");
  assert.deepEqual(readCalib(undefined), NO_CALIB);
  // "the cross came out 2 mm right and 1.5 mm up": move 2 left and 1.5 down, on top of what was there
  assert.deepEqual(calibFromMeasure({ ...NO_CALIB, dx: 1 }, 2, -1.5), { ...NO_CALIB, dx: -1, dy: 1.5 });

  const s = DEFAULT_SHEET;
  const c = { ...NO_CALIB, dx: 2, dy: -1, scale: 100, gx: 0, gy: 1 };
  const cells = sheetCells(calibratedSheet(s, c)).map((cell) => placeCell(cell, c));
  assert.deepEqual([cells[0]!.x, cells[0]!.y], [2, 7.5], "cell 1 moved by the offset");
  assert.deepEqual([cells[7]!.x, cells[7]!.y], [107, 7.5 + 3 * 71], "cell 8: offset + 3 rows of (70 + 1) gap");
  const k = placeCell({ x: 100, y: 200, w: 105, h: 70 }, { ...NO_CALIB, scale: 98 });
  assert.deepEqual(k, { x: 98, y: 196, w: 102.9, h: 68.6 }, "scale from the page corner");

  await plant("מפעל כיול");
  const sheet = must(await savePrinter({ id: "", name: "גיליון", queueName: "", kind: "a4-label-sheet", layout: { sheet: { preset: "8" }, calib: { dx: -1.5, dy: 2, scale: 99, gx: 0, gy: 0.5 } } } as never));
  const read = must(await listPrinterSetup()).printers.find((p) => p.id === sheet.id)!;
  assert.deepEqual(read.layout?.calib, { dx: -1.5, dy: 2, scale: 99, gx: 0, gy: 0.5 });
  // the old manage screen (no kind sent) keeps the calibration
  must(await savePrinter({ id: sheet.id, name: "גיליון 2", queueName: read.queueName, location: "" } as never));
  assert.deepEqual(must(await listPrinterSetup()).printers.find((p) => p.id === sheet.id)!.layout?.calib?.dx, -1.5);
});

test("Brother rolls: DK-22205 62 mm continuous takes the label's length, the fixed DK sizes are their page; default sheet is 8-up and default roll is the Brother 62", () => {
  const dk62 = readLayout("browser-roll", { roll: { preset: "dk62" } });
  assert.deepEqual(labelSize("browser-roll", dk62, NATIVE.boxLabel), { w: 120, h: 62 }, "today's 120×62 label, as on the agent path");
  assert.deepEqual(labelSize("browser-roll", dk62, NATIVE.signA4), { w: 43.84, h: 62 }, "an A4 tag on 62: length by its aspect");
  assert.equal(pageCss("browser-roll", dk62, NATIVE.boxLabel), "@page { size: 120mm 62mm; margin: 0; }");
  assert.equal(pageCss("browser-roll", readLayout("browser-roll", { roll: { preset: "dk11202" } })), "@page { size: 100mm 62mm; margin: 0; }");
  assert.equal(pageCss("browser-roll", readLayout("browser-roll", { roll: { preset: "dk11241" } })), "@page { size: 152mm 102mm; margin: 0; }");
  assert.equal(pageCss("browser-roll", readLayout("browser-roll", { roll: { preset: "dk11201" } })), "@page { size: 90mm 29mm; margin: 0; }");
  assert.equal(DEFAULT_SHEET.preset, "8");
  assert.deepEqual([DEFAULT_SHEET.cols, DEFAULT_SHEET.rows, DEFAULT_SHEET.labelW, DEFAULT_SHEET.labelH], [2, 4, 105, 70]);
  assert.equal(readLayout("browser-roll", {}).roll?.preset, "dk62");
  assert.equal(readLayout("a4-label-sheet", {}).sheet?.preset, "8");
  // 29×90 (the smallest DK): a version-8 QR (57 modules) falls under 0.3 mm and is flagged on screen
  assert.ok(qrModuleMm(NATIVE.boxLabel.qrMm, fitScale(NATIVE.boxLabel, labelSize("browser-roll", readLayout("browser-roll", { roll: { preset: "dk11201" } }))).scale) < MIN_MODULE_MM, "29 mm high is flagged");
});

test("printers the plant's paired server found are listed (merged, own plant only, not a supplier's or a revoked server) and can be added as a browser printer that remembers the server", async () => {
  const { plantId } = await plant("מפעל עם שרת");
  const status = (printers: object[]) => JSON.stringify({ discovery: { printers: { local: printers, network: [{ name: "Brother QL-820NWB", ip: "10.20.30.252", model: "QL-820NWB", openPorts: [9100] }], localAt: new Date().toISOString() } } });
  const add = async (id: string, plant: string, kind: string, st: string, revoked = false) =>
    raw(`insert into servers (id, plant_id, kind, name, public_key, status, last_hello_at, revoked_at) values ($1, $2, $3, $4, 'k', $5::jsonb, now(), ${revoked ? "now()" : "null"})`, [id, plant, kind, `שרת ${id}`, st]);
  await add(`s1-${plantId}`, plantId, "plant", status([{ name: "HP LaserJet M402n", driver: "HP Universal", ip: "" }, { name: "Brother QL-820NWB", ip: "10.20.30.252" }]));
  await add(`s2-${plantId}`, plantId, "plant", status([]));
  await add(`s3-${plantId}`, plantId, "supplier", status([{ name: "של הספק" }]));
  await add(`s4-${plantId}`, plantId, "plant", status([{ name: "שרת שנותק" }]), true);
  const found = must(await listServerPrinters());
  assert.deepEqual(found.map((f) => f.name).sort(), ["Brother QL-820NWB", "HP LaserJet M402n"], "merged across servers and local/network, no supplier or revoked server");
  assert.ok(found.every((f) => f.online));

  const brother = found.find((f) => f.name.startsWith("Brother"))!;
  const saved = must(await savePrinter({ id: "", name: brother.name, queueName: "", kind: "browser-roll", layout: { roll: { preset: "dk62" }, server: { serverId: brother.serverId, name: brother.name, ip: brother.ip } } } as never));
  const card = must(await listPrinterSetup()).printers.find((p) => p.id === saved.id)!;
  assert.deepEqual(card.layout?.server, { serverId: brother.serverId, name: brother.name, ip: "10.20.30.252" });
  assert.equal(card.kind, "browser-roll", "prints from the browser until the server's direct print is built");

  // another plant sees nothing of this one's servers; not the owner — refused
  await plant("מפעל שני");
  assert.deepEqual(must(await listServerPrinters()), []);
  const prod = await manager(["production"]);
  asUser(prod);
  fails(await listServerPrinters(), /בעלים/);
});
