// תווית מיכל לפי בקשת הלקוח (בעלים 6.11): "לקוחות שמבקשים שלא יופיע שם הלקוח בתווית המיכל, והם מבקשים איזשהו תיאור
// שהוא מיוחד עבורם, לפעמים אפילו עם ברקוד שהוא מיוחד עבורם".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as box from "@/lib/mes/box-api";
import * as printers from "@/lib/mes/printer-api";
import * as pallet from "@/lib/mes/pallet-api";
import { palletLabelRange } from "@/lib/mes/rules/carton-count";
import { barcodeKindOf, cleanCustomLabel, customLabelSizes, ean13Bits, ean13Check, ean13Digits } from "@/lib/mes/rules/custom-label";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

let jobSeq = 790000;
async function plant() {
  const uid = `cl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל תוויות לקוח" }));
}
async function gluing(plantId: string, customer: string, item: string, details = "") {
  const jobNo = String(++jobSeq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: item, description: "קופסה", details, qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["glue", "pack"] }));
  must(await api.releaseWork([woId]));
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'glue' limit 1`, [plantId]))[0] as any;
  await raw(`delete from runs where machine_id = $1 and phase in ('setup', 'run')`, [machine.id]);
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
  return woId;
}

test("a customer's own label is kept for customer + item + details (owner 16.11: \"גם שם הלקוח, גם המקט וגם הפרטים, ואז זה שומר את הערך המיוחד\"): every job with that key prints it by itself, any other key the usual label; kept on the batch for a reprint", async () => {
  const p = await plant();
  const customer = `לקוח פרטי ${jobSeq}`;
  const a = await gluing(p.plantId, customer, "SKU-A", "מכסה");
  // בלי תבנית: התווית הרגילה
  let made = must(await box.createBoxLabels({ woId: a, totalQty: 200, unitsPerBox: 100, spool: false }));
  assert.equal(made.boxes[0]!.custom, null);

  // בלי השם, כותרת, ברקוד EAN-13 (12 ספרות, המערכת משלימה)
  const saved = must(await box.saveLabelTemplate({ woId: a, data: { hideCustomer: true, title: "Private Brand Box", lines: ["Made for Shop X"], barcode: "400638133393", barcodeKind: "auto", barcodeImage: "", showOurs: true } } as never));
  assert.deepEqual([saved.template?.title, saved.customer, saved.itemCode, saved.details], ["Private Brand Box", customer, "SKU-A", "מכסה"]);
  made = must(await box.createBoxLabels({ woId: a, totalQty: 200, unitsPerBox: 100, spool: false }));
  assert.deepEqual([made.boxes[0]!.custom?.title, made.boxes[0]!.custom?.hideCustomer, made.boxes[0]!.custom?.barcode], ["Private Brand Box", true, "400638133393"]);
  const move = (await raw(`select summary from movements where work_order_id = $1 and kind = 'box' order by created_at desc limit 1`, [a]))[0] as any;
  assert.match(move.summary, /לפי בקשת הלקוח/);
  const saveMove = (await raw(`select summary from movements where work_order_id = $1 and kind = 'trait' order by created_at desc limit 1`, [a]))[0] as any;
  assert.match(saveMove.summary, /מק״ט SKU-A · .* · פרטים: מכסה/);

  // פקע אחרת עם אותו לקוח, מק״ט ופרטים (רווחים לא משנים): מדפיסה אותה לבד
  const sameKey = await gluing(p.plantId, ` ${customer} `, "SKU-A", "מכסה ");
  assert.equal(must(await box.labelTemplate(sameKey as never)).template?.title, "Private Brand Box");
  assert.equal(must(await box.createBoxLabels({ woId: sameKey, totalQty: 100, unitsPerBox: 100, spool: false })).boxes[0]!.custom?.title, "Private Brand Box");
  // אותו מק״ט ולקוח, פרטים אחרים — התווית הרגילה
  const otherDetails = await gluing(p.plantId, customer, "SKU-A", "תחתית");
  assert.equal(must(await box.labelTemplate(otherDetails as never)).template, null);
  assert.equal(must(await box.createBoxLabels({ woId: otherDetails, totalQty: 100, unitsPerBox: 100, spool: false })).boxes[0]!.custom, null, "other details print the usual label");
  // מק״ט אחר של אותו לקוח — התווית הרגילה, עד שנשמרת לו משלו
  const b = await gluing(p.plantId, customer, "SKU-B");
  assert.equal(must(await box.createBoxLabels({ woId: b, totalQty: 100, unitsPerBox: 100, spool: false })).boxes[0]!.custom, null);
  must(await box.saveLabelTemplate({ woId: b, data: { hideCustomer: true, title: "Only B", lines: [], barcode: "", barcodeKind: "auto", barcodeImage: "", showOurs: false } } as never));
  const forB = must(await box.createBoxLabels({ woId: b, totalQty: 100, unitsPerBox: 100, spool: false }));
  assert.equal(forB.boxes[0]!.custom?.title, "Only B");
  // "none": התווית הרגילה בכל זאת
  const plain = must(await box.createBoxLabels({ woId: b, totalQty: 100, unitsPerBox: 100, spool: false, custom: "none" }));
  assert.equal(plain.boxes[0]!.custom, null);

  // סוג הקרטון מנתוני האריזה מגיע לתווית (בעלים 6.11: "להוסיף את סוג הקרטון")
  must(await api.savePackData({ woId: b, values: { carton: "3X" } }));
  const withCarton = must(await box.createBoxLabels({ woId: b, totalQty: 100, unitsPerBox: 100, spool: false }));
  assert.deepEqual([withCarton.boxes[0]!.carton, withCarton.boxes[0]!.custom?.carton], ["3X", ""], "by default the carton type comes from the packing data");
  assert.equal(cleanCustomLabel({ title: "X", showCarton: false })!.carton, "none", "an older template that hid it keeps it hidden");
  assert.equal(cleanCustomLabel({ title: "X", carton: "NX" })!.carton, "NX");

  // הדפסה חוזרת: אותה תווית של הלקוח
  const again = must(await box.reprintLabel({ woId: a, spool: false } as never));
  assert.equal(again.boxes[0]!.custom?.title, "Private Brand Box");

  // לקוח אחר עם אותו מק״ט ופרטים לא רואה את התבנית
  const other = await gluing(p.plantId, `לקוח אחר ${jobSeq}`, "SKU-A", "מכסה");
  assert.equal(must(await box.createBoxLabels({ woId: other, totalQty: 100, unitsPerBox: 100, spool: false })).boxes[0]!.custom, null);

  // הסרה: חוזרים לתווית הרגילה — בכל הפקעות עם המפתח
  must(await box.saveLabelTemplate({ woId: a, data: null } as never));
  assert.equal(must(await box.createBoxLabels({ woId: a, totalQty: 100, unitsPerBox: 100, spool: false })).boxes[0]!.custom, null);
  assert.equal(must(await box.createBoxLabels({ woId: sameKey, totalQty: 100, unitsPerBox: 100, spool: false })).boxes[0]!.custom, null);
});

test("customer barcode: EAN-13 from 12 or 13 digits with the right check digit, anything else as Code 128; a pasted picture is kept only as a small image", () => {
  assert.equal(ean13Check("400638133393"), 1);
  assert.equal(ean13Digits("400638133393"), "4006381333931");
  assert.equal(ean13Digits("4006381333931"), "4006381333931");
  assert.equal(ean13Digits("4006381333932"), "", "a wrong check digit isn't drawn");
  const bits = ean13Bits("4006381333931");
  assert.equal(bits.length, 95);
  assert.ok(bits.startsWith("101") && bits.endsWith("101") && bits.slice(45, 50) === "01010");
  assert.equal(barcodeKindOf({ barcode: "4006381333931", barcodeKind: "auto" }), "ean13");
  assert.equal(barcodeKindOf({ barcode: "ABC-123", barcodeKind: "auto" }), "code128");
  assert.equal(barcodeKindOf({ barcode: "4006381333931", barcodeKind: "code128" }), "code128");
  assert.equal(barcodeKindOf({ barcode: "", barcodeKind: "auto" }), "");

  const c = cleanCustomLabel({ title: "  X ", lines: ["a", "b", "c", "d"], barcodeImage: "javascript:alert(1)", hideCustomer: false })!;
  assert.deepEqual([c.title, c.lines.length, c.barcodeImage, c.hideCustomer, c.showOurs], ["X", 3, "", false, true]);
  assert.equal(cleanCustomLabel({ hideCustomer: false }), null, "nothing to print is not a template");
  // בעלים 6.11: "ברקוד ברירת המחדל הוא הברקוד הרגיל של תווית המיכל"
  assert.equal(cleanCustomLabel({ title: "X" })!.barcodeSource, "regular");
  assert.equal(cleanCustomLabel({ title: "X", barcodeSource: "number", barcode: "" })!.barcodeSource, "regular", "a customer number left empty is the usual code");
  assert.deepEqual([cleanCustomLabel({ title: "X", barcodeSource: "regular", barcode: "123" })!.barcode], [""], "the usual code drops a stray number");
  assert.equal(cleanCustomLabel({ title: "X", barcode: "ABC-1" })!.barcodeSource, "number", "an old template with a number keeps it");
  assert.equal(cleanCustomLabel({ barcodeImage: "data:image/png;base64,iVBORw0KGgo=" })!.barcodeImage, "data:image/png;base64,iVBORw0KGgo=");
});

test("migration 0210 (owner 16.11): each job that printed a customer's label keeps it on its customer + item + details — the item's template first, else the customer's; a template no job prints is removed", async () => {
  const p = await plant();
  const customer = `לקוח מיגרציה ${jobSeq}`;
  const tpl = (title: string) => JSON.stringify({ hideCustomer: true, title, lines: [], barcode: "", barcodeKind: "auto", barcodeImage: "", showOurs: false });
  const a = await gluing(p.plantId, customer, "TRAY-A", "מכסה");
  const a2 = await gluing(p.plantId, customer, "TRAY-A", "תחתית");
  const b = await gluing(p.plantId, customer, "BAND-B");
  const off = await gluing(p.plantId, customer, "OFF-C");
  // the old shape: one template per item, one for all the customer's items, a flag on the jobs that print it
  await raw(`insert into customer_labels (id, plant_id, customer, item_code, details, data) values ($1, $2, $3, 'TRAY-A', '', $4), ($5, $2, $3, '', '', $6), ($7, $2, $3, 'OFF-C', '', $8)`,
    [crypto.randomUUID(), p.plantId, customer, tpl("של A"), crypto.randomUUID(), tpl("של הלקוח"), crypto.randomUUID(), tpl("אף אחד")]);
  for (const wo of [a, a2, b]) await raw(`update orders set custom_label = true where id = (select order_id from work_orders where id = $1)`, [wo]);

  await raw(readFileSync("migrations/0210_die_pack_and_special_keys.sql", "utf8").replace(/^--.*$/gm, "").trim());

  const title = async (wo: string) => must(await box.labelTemplate(wo as never)).template?.title ?? null;
  assert.deepEqual([await title(a), await title(a2), await title(b), await title(off)], ["של A", "של A", "של הלקוח", null]);
  const left = (await raw(`select item_code, details from customer_labels where plant_id = $1 order by item_code, details`, [p.plantId])) as { item_code: string; details: string }[];
  assert.deepEqual(left.map((r) => `${r.item_code}|${r.details}`), ["BAND-B|", "TRAY-A|מכסה", "TRAY-A|תחתית"], "no template for all items and none no job prints");
});

test("restoring one pallet's labels (owner 8.11, 191892): each pallet takes its cartons in order, and a reprint gives only that range", async () => {
  const pallets = [
    { id: "b", qty: 2000, createdAt: "2026-11-08 14:13" },
    { id: "a", qty: 2000, createdAt: "2026-11-08 14:10" },
    { id: "c", qty: 150, createdAt: "2026-11-08 14:20" },
  ];
  assert.deepEqual(palletLabelRange(pallets, "a", 100, 200), { from: 1, to: 20 });
  assert.deepEqual(palletLabelRange(pallets, "b", 100, 200), { from: 21, to: 40 });
  assert.deepEqual(palletLabelRange(pallets, "c", 100, 200), { from: 41, to: 42 }, "a part carton is a carton");
  assert.deepEqual(palletLabelRange(pallets, "b", 100, 30), { from: 21, to: 30 }, "no more than was printed");
  assert.equal(palletLabelRange(pallets, "c", 100, 40), null);
  assert.equal(palletLabelRange(pallets, "a", 0, 200), null);

  const p = await plant();
  const a = await gluing(p.plantId, `לקוח טווח ${jobSeq}`, "SKU-R");
  must(await box.createBoxLabels({ woId: a, totalQty: 300, unitsPerBox: 100, spool: false }));
  must(await box.createBoxLabels({ woId: a, totalQty: 300, unitsPerBox: 100, spool: false, series: true } as never));
  const got = must(await box.reprintLabel({ woId: a, spool: false, from: 3, to: 4, palletNo: "2" } as never));
  assert.equal(got.boxes.length, 2, "only the range");
  assert.ok(got.boxes.every((b) => b.reprint));
  const move = (await raw(`select summary from movements where work_order_id = $1 and kind = 'reprint' order by created_at desc limit 1`, [a]))[0] as any;
  assert.match(move.summary, /2 תוויות מיכל · משטח 2 · מיכלים 3–4/);
  const whole = must(await box.reprintLabel({ woId: a, spool: false } as never));
  assert.equal(whole.boxes.length, 3, "without a range: the last batch, as before");
  assert.equal((await box.reprintLabel({ woId: a, spool: false, from: 50, to: 60 } as never) as any).ok, false, "a range with no labels is refused");
});

test("restoring a pallet's labels counts only what the pallet took from labelled containers (owner 17.11, 190397C: 3 pallets without labels, then 12 labels went on the 4th)", async () => {
  const p = await plant();
  const a = await gluing(p.plantId, `לקוח משטחים ${jobSeq}`, "SKU-P");
  must(await pallet.createPallet({ woId: a, qty: 300, print: false } as never));
  must(await box.createBoxLabels({ woId: a, totalQty: 300, unitsPerBox: 100, spool: false }));
  must(await pallet.createPallet({ woId: a, qty: 300, print: false } as never));
  const list = (must(await pallet.listPallets(a as never)) as pallet.PalletLabel[]).filter((x) => x.fromCenterId === "glue");
  // tie-break on the pallet number: under load both pallets can share a created_at millisecond (full-suite flake 13.12)
  const [bare, labelled] = [...list].sort((x, y) => x.createdAt.localeCompare(y.createdAt) || x.palletNo.localeCompare(y.palletNo, undefined, { numeric: true }));
  assert.deepEqual([bare!.boxedQty, labelled!.boxedQty], [0, 300], "how much of each pallet left in labelled containers");
  assert.equal(palletLabelRange(list, bare!.id, 100, 3), null, "the first pallet never got labels: new ones, not the 4th pallet's");
  assert.deepEqual(palletLabelRange(list, labelled!.id, 100, 3), { from: 1, to: 3 }, "the labelled pallet gets the labels that went on it");
});

test("recent label print jobs and what came of them (owner 8.11, 191892/1), this plant only", async () => {
  const p = await plant();
  const printer = must(await printers.savePrinter({ name: "Brother רשימה", queueName: "10.255.255.40", location: "", paper: "label" } as never));
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, format, error) values ('lj-1', $1, $2, 'glue', 12, 'failed', 'Brother QL · 12 תוויות', 'ql-raster', 'המדפסת לא עונה')`, [p.plantId, (printer as any).id]);
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, format) values ('lj-2', $1, $2, 'glue', 1, 'done', 'A4', 'png')`, [p.plantId, (printer as any).id]);
  const rows = must(await printers.listLabelPrints());
  assert.deepEqual(rows.map((r) => [r.id, r.status, r.error, r.printer]), [["lj-1", "failed", "המדפסת לא עונה", "Brother רשימה"]], "labels only");
});

test("advancing the balance prints a job sign (owner 8.11, 1003311): the whole quantity, to the next station, no pallet number; undo removes it; the last station and a station with no sign printer", async () => {
  const p = await plant();
  const a = await gluing(p.plantId, `לקוח קידום ${jobSeq}`, "SKU-ADV");
  const sheet = must(await printers.savePrinter({ name: "A4 קידום", queueName: "win:Adv-A4", location: "", paper: "a4" } as never)) as any;
  must(await printers.setStationPrinter({ centerId: "glue", printerId: sheet.id, kind: "sign" } as never));
  const done = must(await api.finishStep({ woId: a } as never));
  assert.equal(done.printerId, sheet.id);
  assert.deepEqual([done.sign?.qty, done.sign?.palletNo, done.sign?.kind, done.sign?.fromCenterId], [1000, "", "job", "glue"]);
  assert.match(done.sign?.toCenter ?? "", /אריזה/);
  assert.equal(must(await api.getStation(a as never)).pallets.filter((x) => x.kind === "job").length, 1, "can be reprinted from the restore window");

  const finish = must(await api.getInquiry(a as never)).movements.find((m) => m.kind === "finish" && m.canUndo)!;
  must(await api.undoMovement({ id: finish.id, reason: "בדיקה" } as never));
  const left = (await raw(`select count(*)::int as n from pallets where source_wo_id = $1 and kind = 'job'`, [a]))[0] as any;
  assert.equal(left.n, 0, "undo removes the sign");
  const first = must(await pallet.createPallet({ woId: a, qty: 100, print: false } as never));
  assert.equal(first.palletNo, "1", "the first real pallet is still 1");

  const b = await gluing(p.plantId, `לקוח קידום ב ${jobSeq}`, "SKU-ADV2");
  must(await printers.setStationPrinter({ centerId: "glue", printerId: "", kind: "sign" } as never)).valueOf?.();
  const noPrinter = must(await api.finishStep({ woId: b } as never));
  assert.equal(noPrinter.sign, null);
  assert.match(noPrinter.signNote, /אין מדפסת שילוט/);
  assert.equal(((await raw(`select count(*)::int as n from pallets where source_wo_id = $1 and kind = 'job'`, [b]))[0] as any).n, 1, "recorded anyway");
});

test("cancelling labels still waiting (owner 8.11): one job, a station's, or all; a batch already taken by the agent stays; the agent never gets a cancelled one", async () => {
  const p = await plant();
  const printer = must(await printers.savePrinter({ name: "Brother ביטול", queueName: "10.255.255.41", location: "", paper: "label" } as never)) as any;
  const add = (id: string, status: string, center: string) =>
    raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, format, payload) values ($1, $2, $3, $4, 15, $5, 'x', 'ql-raster', 'AA')`, [id, p.plantId, printer.id, center, status]);
  await add("c-1", "queued", "glue");
  await add("c-2", "queued", "glue");
  await add("c-3", "queued", "pack");
  await add("c-4", "printing", "glue");
  // אדמיניסטרציה, ייצור ובעלים בלבד
  const me = (await raw(`select user_id, roles from members where plant_id = $1 limit 1`, [p.plantId]))[0] as any;
  await raw(`update members set roles = 'sales' where user_id = $1`, [me.user_id]);
  assert.equal((await printers.cancelLabelPrints({ id: "c-1" } as never) as any).ok, false, "sales may not");
  await raw(`update members set roles = 'production' where user_id = $1`, [me.user_id]);
  assert.equal(must(await printers.cancelLabelPrints({ id: "c-1" } as never)), 1);
  await raw(`update members set roles = $2 where user_id = $1`, [me.user_id, me.roles]);
  assert.equal(must(await printers.cancelLabelPrints({ centerId: "glue" } as never)), 1, "only what waits, only that station");
  const status = async () => Object.fromEntries(((await raw(`select id, status from print_jobs where id like 'c-%' order by id`)) as any[]).map((r) => [r.id, r.status]));
  assert.deepEqual(await status(), { "c-1": "cancelled", "c-2": "cancelled", "c-3": "queued", "c-4": "printing" });
  assert.equal(must(await printers.cancelLabelPrints({} as never)), 1);
  assert.equal(((await raw(`select payload from print_jobs where id = 'c-3'`))[0] as any).payload, null, "the drawing is gone");
});

test("title and quantity grow up to 3 times as far as the label allows (owner 9.11, 192893/1)", () => {
  const plain = { lines: 0, hideCustomer: true, regularCode: true, customerBarcode: false, carton: false, en: false };
  assert.deepEqual(customLabelSizes({ ...plain, title: "אריזות" }).titlePt, 57, "a short title reaches 3 times");
  const owner = customLabelSizes({ ...plain, title: "אריזות ביו 1 חום" });
  assert.ok(owner.titlePt >= 38 && owner.qtyPt >= 28, `at least double on the owner's label, got ${JSON.stringify(owner)}`);
  const crowded = customLabelSizes({ ...plain, title: "אריזות ביו 1 חום", lines: 3, hideCustomer: false, regularCode: false, customerBarcode: true, carton: true });
  assert.ok(crowded.titlePt < owner.titlePt, "less room, smaller");
  assert.ok(crowded.titlePt >= 19 && crowded.qtyPt >= 14, "never below the old size");
});


test("the last choice sets the label (owner 16.11, 192891/1/3: \"אני רוצה להדפיס מדבקה מודולרית (כמו שנבחר ועוצב לפקע בשאר המשטחים) ... פעולה אחרונה קובעת את הסטנרט\"): a reprint and extra labels follow what the job prints now, on a pallet of it too, not what the batch was printed with", async () => {
  const p = await plant();
  const customer = `לקוח אחרון קובע ${jobSeq}`;
  const tpl = { hideCustomer: true, title: "Modular Box", lines: ["line 1"], barcode: "", barcodeKind: "auto", barcodeImage: "", showOurs: true };
  const a = await gluing(p.plantId, customer, "MOD-1");
  // labels printed before the choice: the usual one, then a pallet of the job
  assert.equal(must(await box.createBoxLabels({ woId: a, totalQty: 200, unitsPerBox: 100, spool: false })).boxes[0]!.custom, null);
  const sub = must(await pallet.createPallet({ woId: a, qty: 500, print: false } as never));
  const subId = ((await raw(`select id from work_orders where wo_no = $1`, [sub.destWoNo]))[0] as { id: string }).id;
  // the choice is made in the window: from now on everything prints it
  must(await box.saveLabelTemplate({ woId: a, data: tpl as never } as never));
  assert.equal(must(await box.reprintLabel({ woId: a, spool: false } as never)).boxes[0]!.custom?.title, "Modular Box", "a reprint of the earlier batch");
  assert.equal(must(await box.labelTemplate(subId as never)).template?.title, "Modular Box", "the pallet shares the job's order");
  assert.equal(must(await box.extraBoxLabels({ woId: subId, totalQty: 200, unitsPerBox: 100 } as never)).boxes[0]!.custom?.title, "Modular Box", "extra labels on the pallet");
  assert.equal(must(await box.reprintLabel({ woId: subId, spool: false } as never)).boxes[0]!.custom?.title, "Modular Box", "a reprint on the pallet");
  // and back: the usual label is the last choice now
  must(await box.saveLabelTemplate({ woId: a, data: null } as never));
  assert.equal(must(await box.reprintLabel({ woId: a, spool: false } as never)).boxes[0]!.custom, null);
  assert.equal(must(await box.reprintLabel({ woId: subId, spool: false } as never)).boxes[0]!.custom, null);
});

test("container labels from the sign reprint for a pallet that never had any (owner 16.11, 192378/1/1/11: \"שחזור שלט יהיה גם אפשרויות תוויות מיכל (גם אם לא הודפסה למשטח מסויים)\"): the pallet's quantity by units per carton, the balance untouched, logged", async () => {
  const p = await plant();
  const a = await gluing(p.plantId, `לקוח משטח בלי תוויות ${jobSeq}`, "PL-480");
  const made = must(await pallet.createPallet({ woId: a, qty: 480, print: false } as never));
  const palletId = ((await raw(`select id from pallets where source_wo_id = $1 order by created_at desc limit 1`, [a]))[0] as { id: string }).id;
  const destId = ((await raw(`select id from work_orders where wo_no = $1`, [made.destWoNo]))[0] as { id: string }).id;
  const qtyBefore = Number(((await raw(`select qty from work_orders where id = $1`, [destId]))[0] as { qty: number }).qty);
  const got = must(await box.palletBoxLabels({ palletId, unitsPerBox: 40 } as never));
  assert.equal(got.boxes.length, 12, "480 / 40");
  assert.deepEqual([got.boxes[0]!.qty, got.boxes[0]!.woNo], [40, made.destWoNo]);
  assert.equal(Number(((await raw(`select qty from work_orders where id = $1`, [destId]))[0] as { qty: number }).qty), qtyBefore, "the balance is untouched");
  const extra = ((await raw(`select count(*)::int as n from box_labels where work_order_id = $1 and extra`, [destId]))[0] as { n: number }).n;
  assert.equal(extra, 12);
  const move = (await raw(`select summary from movements where work_order_id = $1 and kind = 'reprint' order by created_at desc limit 1`, [destId]))[0] as { summary: string };
  assert.match(move.summary, /תוויות מיכל למשטח .* \(לא הודפסו לו\) · 12 · 480 יח׳ · 40 בקופסה/);
});
