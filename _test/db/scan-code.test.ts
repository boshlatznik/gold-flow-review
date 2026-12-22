// סריקת שילוט בתחנה: מהסריקה למספר הפקע, ומהמספר לפקע ולתחנה שבה היא עכשיו.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { jobFromScan } from "@/lib/mes/rules/scan-code";
import QRCode from "qrcode";
import { boxQrText, qrModuleMm, QR_LEVEL } from "@/lib/mes/box-qr";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("scan text → job: container label QR, a plain barcode (Code 39 stars too), an old-system number, a station link", () => {
  assert.deepEqual(jobFromScan("קוד: B-12\nפקע: 245355 | מק״ט: BOX1422\nלקוח: אר.אקס"), { code: "245355" });
  assert.deepEqual(jobFromScan("245355"), { code: "245355" });
  assert.deepEqual(jobFromScan("*245355*"), { code: "245355" });
  assert.deepEqual(jobFromScan("191161c"), { code: "191161C" });
  assert.deepEqual(jobFromScan("https://gold-mes.vercel.app/station/00000000-0000-4000-8000-000000000001?machineId=x"), { woId: "00000000-0000-4000-8000-000000000001" });
  assert.equal(jobFromScan(""), null);
  // התווית שהמערכת מדפיסה על מיכל (QR)
  const label = boxQrText({ code: "B-7", woNo: "245355", itemCode: "BOX1422", description: "גליונות", customer: "אר.אקס.בוקס", orderNo: "PO-1", qty: 10000, unitsPerBox: 500, boxNo: 1, boxCount: 20, center: "הדפסה", details: "", printedAt: "2026-10-07T10:00:00" });
  assert.deepEqual(jobFromScan(label), { code: "245355" });
});

test("container label QR (owner 26.10, photo: \"הברקוד מורכב מידי ולא ברור, לא ניתן לסריקה\"): even with long details the code stays small — version ≤ 8, modules ≥ 0.6 mm on the label, error correction M — and still names the container and the job", () => {
  const long = { code: "B-245353-0001", woNo: "245353", itemCode: "PAC16002-D2-BLACK-BOX-LARGE-245", description: "מארז BLACK BOX קרטון דופלקס 350 גרם עם חלון ולמינציה מט ".repeat(3), customer: "לקוח א טכנולוגיות ושיווק בינלאומי בע\"מ", orderNo: "PO2639005900", qty: 12450, unitsPerBox: 100, boxNo: 117, boxCount: 125, center: "אריזה", details: "PACK,PACKAGING BOX BLACK 245x180x60 LOT 2026-10 ".repeat(3), printedAt: "26.10.2026 10:55" };
  const text = boxQrText(long);
  const qr = QRCode.create(text, { errorCorrectionLevel: QR_LEVEL });
  assert.equal(QR_LEVEL, "M");
  assert.ok(qr.version <= 8, `version ${qr.version}:\n${text}`);
  assert.ok(qrModuleMm(text) >= 0.6, `module ${qrModuleMm(text).toFixed(2)} mm`);
  assert.match(text, /^קוד: B-245353-0001\nפקע: 245353 \| מק״ט: PAC16002-D2/);
  assert.match(text, /מיכל 117\/125/);
  assert.deepEqual(jobFromScan(text), { code: "245353" });
  // an ordinary item code keeps the print time; the customer, description and details are on the label itself
  assert.equal(boxQrText({ ...long, itemCode: "DGLW6583" }), "קוד: B-245353-0001\nפקע: 245353 | מק״ט: DGLW6583\nכמות: 12450 | מיכל 117/125 | 100 יח׳ במיכל\nהודפס: 26.10.2026 10:55");
});

test("scanned job number → the job and the station it is at now; unknown → nothing", async () => {
  const uid = `sc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל סריקה" }));
  const jobNo = String(650000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die"] }));
  const draft = must(await api.findScannedJob(jobNo));
  assert.equal(draft?.woId, woId);
  assert.equal(draft?.status, "draft");
  must(await api.releaseWork([woId]));
  const live = must(await api.findScannedJob(jobNo))!;
  assert.deepEqual([live.woId, live.centerId, live.status], [woId, "print", "released"]);
  assert.equal(must(await api.findScannedJob("999999999")), null);
});

test("pallet sign: a short QR (owner 29.10: \"YES\" — shortened like the container label, 0.41 mm modules did not scan) with the destination, job and pallet, item, quantity and date — version ≤ 8, level M, ≥ 0.5 mm a module in the 30 mm square — and a station scan enters the job; Code 128 of the job number is well formed", async () => {
  const { signQrText, code128 } = await import("@/lib/mes/rules/pallet-sign");
  const data = { woNo: "243922", palletNo: "3", qty: 100, customer: "לקוח יט בתי קולנוע בע״מ", itemCode: "BOX1679", orderNo: "הבעלים 27.9.26", description: "אריזת פופקורן בינונית", lot: "", dest: "פויל", from: "הדפסה", date: "7.10.2026" };
  const qr = signQrText(data);
  assert.equal(qr, "שילוט משטח\nיעד: פויל\nפקע: 243922 | משטח: 3\nמק״ט: BOX1679 | כמות: 100\nתאריך: 7.10.2026");
  // the details are on the sign itself; long ones never make the code dense
  const long = signQrText({ ...data, woNo: "245353/12", palletNo: "12", itemCode: "PAC16002-D2-BLACK-BOX-LARGE-245", customer: "א".repeat(80), description: "ב".repeat(120), lot: "ג".repeat(120), dest: "245353/12 · הדבקה ידנית ואריזה לפי הוראות", cartons: "4×100 - 1×50", date: "28.10.2026 · 14:05" });
  const size = QRCode.create(long, { errorCorrectionLevel: QR_LEVEL });
  assert.ok(size.version <= 8, `version ${size.version}:\n${long}`);
  assert.ok(30 / (size.modules.size + 8) >= 0.5, `module ${(30 / (size.modules.size + 8)).toFixed(2)} mm`);
  assert.deepEqual(jobFromScan(long), { code: "245353/12" }, "the scan still goes to the pallet");
  assert.ok(!/gold|אות הזהב|http/i.test(qr), "no identifying details of ours in the code");
  assert.deepEqual(jobFromScan(qr), { code: "243922" }, "a station scan enters the job");
  const bars = code128("243922");
  // התחלה + 6 תווים + ספרת ביקורת = 8 סמלים של 11 מודולים, וסיום של 13
  assert.equal(bars.reduce((a, b) => a + b, 0), 8 * 11 + 13);
  assert.equal(bars.length % 2, 1, "starts and ends with a bar");
  // ספרת הביקורת לפי התקן: (104 + Σ ערך×מיקום) mod 103
  const values = [..."243922"].map((c) => c.charCodeAt(0) - 32);
  const check = values.reduce((s, v, i) => s + v * (i + 1), 104) % 103;
  assert.equal(check, 2, "104 + 18·1 + 20·2 + 19·3 + 25·4 + 18·5 + 18·6 = 517 → 517 mod 103 = 2");
  // הסמל השביעי (אחרי התחלה ו־6 תווים) הוא ספרת הביקורת: ערך 2 = "222221"
  assert.equal(bars.slice(7 * 6, 8 * 6).join(""), "222221");
  // התחלה B = "211214"
  assert.equal(bars.slice(0, 6).join(""), "211214");
});

test("printers: only the two Brother label printers print 62mm labels; the rest are A4; the type is editable", async () => {
  const uid = `pp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מדפסות" }));
  const { listFloorPrinters, savePrinter } = await import("@/lib/mes/printer-api");
  const list = must(await listFloorPrinters());
  const labels = list.filter((p) => p.paper === "label").map((p) => p.name).sort();
  assert.deepEqual(labels, ["מדפסת מדבקות לבנה", "מדפסת מדבקות משרד"]);
  for (const name of ["מדפסת הקמה", "מדפסת עובד ב", "מדפסת משרד ב", "מדפסת עובד", "מדפסת הדבקה"]) {
    assert.equal(list.find((p) => p.name === name)?.paper, "a4", name);
  }
  const hakama = list.find((p) => p.name === "מדפסת הקמה")!;
  must(await savePrinter({ id: hakama.id, name: hakama.name, queueName: hakama.queueName, location: hakama.location, paper: "label" }));
  assert.equal(must(await listFloorPrinters()).find((p) => p.id === hakama.id)?.paper, "label");
  // שמירה בלי סוג — לא משנה אותו
  must(await savePrinter({ id: hakama.id, name: hakama.name, queueName: hakama.queueName, location: "חדש" }));
  assert.equal(must(await listFloorPrinters()).find((p) => p.id === hakama.id)?.paper, "label");
});

test("pallets are numbered 245353/1, 245353/2 (no מ) and the sign's regular barcode is that number — a scan at glue enters the pallet job, not the mother at the die; the QR (יעד) too; an old sign (mother number) finds the pallets waiting there — one opens, two are offered; a pallet named the old way (245353/מ1) is found by 245353/1 and counted in the numbering; 'איחוד משטח' merges /1 into /2", async () => {
  const uid = `sm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל משטחים בסריקה" }));
  const { createPallet, palletsToMerge, mergePallets } = await import("@/lib/mes/pallet-api");
  const { signQrText } = await import("@/lib/mes/rules/pallet-sign");
  const jobNo = String(660000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "פ.ש.", itemCode: "8614994", description: "דגניה", qty: 2000, gross: 2000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 2000, gross: 2000 }));
  must(await api.saveRoute({ woId, centers: ["print", "glue"] }));
  must(await api.releaseWork([woId]));
  const p1 = must(await createPallet({ woId, qty: 100, print: false }));
  const p2 = must(await createPallet({ woId, qty: 100, print: false }));
  const sub = async (n: number) => ((await raw(`select id, wo_no from work_orders where wo_no = $1`, [`${jobNo}/${n}`]))[0] as any);
  const m1 = await sub(1);
  const m2 = await sub(2);
  assert.ok(m1 && m2, `pallet jobs: ${p1.destWoNo}, ${p2.destWoNo}`);

  // QR של שלט 2 — ישר לתת־הפק״ע בהדבקה
  const qr = signQrText({ woNo: jobNo, palletNo: "2", qty: 100, customer: "פ.ש.", itemCode: "8614994", orderNo: "13/019696", description: "דגניה", lot: "", dest: `${jobNo}/2 הדבקה`, from: "הדפסה", date: "13.10.2026" });
  const target = jobFromScan(qr);
  assert.deepEqual(target, { code: `${jobNo}/2` });
  const byQr = must(await api.findScannedJob({ code: (target as { code: string }).code, centerId: "glue" }))!;
  assert.equal(byQr.woId, m2.id);

  // הברקוד הרגיל של השלט: מספר המשטח ("…/2") — נכנס ישר לתת־הפק״ע
  const { palletBarcode, code128 } = await import("@/lib/mes/rules/pallet-sign");
  const bar = palletBarcode(`${jobNo}/2`);
  assert.equal(bar, `${jobNo}/2`);
  assert.ok(code128(bar).length > 0, "Code 128 encodes it");
  assert.deepEqual(jobFromScan(bar), { code: `${jobNo}/2` });
  assert.equal(must(await api.findScannedJob({ code: `${jobNo}/2`, centerId: "glue" }))?.woId, m2.id);
  assert.deepEqual(jobFromScan("245353"), { code: "245353" }, "a job number stays a job number");

  // שלט ישן — הברקוד = מספר פקע האם: בהדבקה יש שני משטחים שלה — מוצעים שניהם
  const both = must(await api.findScannedJob({ code: jobNo, centerId: "glue" }))!;
  assert.deepEqual(both.pallets, [`${jobNo}/1`, `${jobNo}/2`]);
  // בתחנה של פקע האם — היא עצמה; בלי תחנה — כמו קודם
  assert.equal(must(await api.findScannedJob({ code: jobNo, centerId: "print" }))?.woId, woId);
  assert.equal(must(await api.findScannedJob(jobNo))?.woId, woId);

  // איחוד משטח: מ1 לתוך מ2
  assert.deepEqual(must(await palletsToMerge(m2.id)).map((m) => m.woNo), [`${jobNo}/1`]);
  const merged = must(await mergePallets({ woId: m2.id, from: [m1.id] }));
  assert.equal(merged.qty, 200);
  const after = await raw(`select wo_no, qty, status from work_orders where id in ($1, $2) order by wo_no`, [m1.id, m2.id]);
  assert.deepEqual(after.map((r: any) => `${r.wo_no}:${r.qty}:${r.status}`), [`${jobNo}/1:0:done`, `${jobNo}/2:200:released`]);
  assert.deepEqual(must(await palletsToMerge(m2.id)), [], "nothing left to merge");
  // עכשיו הברקוד בהדבקה מוצא משטח אחד — נכנסים אליו
  assert.equal(must(await api.findScannedJob({ code: jobNo, centerId: "glue" }))?.woId, m2.id);

  // משטח שנוצר לפני השינוי ("…/מ2"): הברקוד שלו "…/2" מוצא אותו, והמשטח הבא אחריו הוא 3 (לא 2 שוב)
  await raw(`update work_orders set wo_no = $2 where id = $1`, [m2.id, `${jobNo}/מ2`]);
  const { palletBarcode: pb } = await import("@/lib/mes/rules/pallet-sign");
  assert.equal(pb(`${jobNo}/מ2`), `${jobNo}/2`);
  assert.equal(must(await api.findScannedJob({ code: `${jobNo}/2`, centerId: "glue" }))?.woId, m2.id);
  const p3 = must(await createPallet({ woId, qty: 100, print: false }));
  assert.equal(p3.destWoNo, `${jobNo}/3`);
});

test("איחוד משטח with a pallet on the machine (245353/4 in setup at glue, /6 open): /6 lists /4 marked on-machine and joins into it — /4 keeps running with both quantities, /6 closes; a pallet after the cut vs before is listed with the reason", async () => {
  const uid = `sj-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל איחוד על מכונה" }));
  const { createPallet, palletsToMerge, mergePallets } = await import("@/lib/mes/pallet-api");
  const jobNo = String(670000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "פ.ש.", itemCode: "8614994", description: "דגניה", qty: 2000, gross: 2000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 2000, gross: 2000 }));
  must(await api.saveRoute({ woId, centers: ["print", "glue"] }));
  must(await api.releaseWork([woId]));
  for (const qty of [250, 1500, 100]) must(await createPallet({ woId, qty, print: false }));
  const wo = async (n: number) => ((await raw(`select id, qty, status from work_orders where wo_no = $1`, [`${jobNo}/${n}`]))[0] as any);
  const [p1, p2, p3] = [await wo(1), await wo(2), await wo(3)];
  // /1 על מכונה בהדבקה (SETUP)
  const machine = ((await raw(`select id from machines where plant_id = $1 and center_id = 'glue' limit 1`, [p.plantId]))[0] as any).id;
  const step = ((await raw(`select id from route_steps where work_order_id = $1 and status = 'active'`, [p1.id]))[0] as any).id;
  await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase) values ($1, $2, $3, $4, $5, $6, 'setup')`, [crypto.randomUUID(), p.plantId, p1.id, step, machine, uid]);
  // /3 אחרי החיתוך (יחידת מידה אחרת). לא qty_in_sheets: מאז 1003530 (הבעלים 13.12) היחידה נקבעת בשלב הפעיל, ובהדבקה אחרי הפיצול היא יחידות
  const p3step = ((await raw(`select id from route_steps where work_order_id = $1 and status = 'active'`, [p3.id]))[0] as any).id;
  await raw(`update work_orders set cut_step_id = $2 where id = $1`, [p3.id, p3step]);

  const list = must(await palletsToMerge(p2.id));
  assert.deepEqual(list.map((m) => [m.woNo, m.onMachine, Boolean(m.blocked)]), [[`${jobNo}/1`, true, false], [`${jobNo}/3`, false, true]]);
  assert.match(list[1]!.blocked, /לפני החיתוך מול אחרי/);
  // /2 מתחבר לתוך /1 שעל המכונה
  const res = must(await mergePallets({ woId: p1.id, from: [p2.id] }));
  assert.equal(res.qty, 1750);
  assert.deepEqual([(await wo(1)).status, Number((await wo(1)).qty)], ["released", 1750]);
  assert.deepEqual([(await wo(2)).status, Number((await wo(2)).qty)], ["done", 0]);
  assert.equal(((await raw(`select phase from runs where work_order_id = $1`, [p1.id]))[0] as any).phase, "setup", "the pallet on the machine keeps running");
});

test("pallets named the old way (245353/מ1, 245353/מ2) are renamed to 245353/1, 245353/2 by migration 0089 — the job, its links and its pallet signs; a number already taken is left as it is", async () => {
  const uid = `rn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל שינוי שם משטחים" }));
  const { createPallet } = await import("@/lib/mes/pallet-api");
  const jobNo = String(680000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "פ.ש.", itemCode: "8614994", description: "דגניה", qty: 2000, gross: 2000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 2000, gross: 2000 }));
  must(await api.saveRoute({ woId, centers: ["print", "glue"] }));
  must(await api.releaseWork([woId]));
  for (const _ of [1, 2, 3]) must(await createPallet({ woId, qty: 100, print: false }));
  // כמו לפני השינוי: /מ1, /מ2; ו־/3 כבר קיים כך שאם יש גם /מ3 — לא נוגעים בו
  for (const n of [1, 2]) {
    await raw(`update work_orders set wo_no = $2 where wo_no = $1`, [`${jobNo}/${n}`, `${jobNo}/מ${n}`]);
    await raw(`update pallets set dest_wo_no = $2 where dest_wo_no = $1`, [`${jobNo}/${n}`, `${jobNo}/מ${n}`]);
  }
  const extra = ((await raw(`select order_id from work_orders where wo_no = $1`, [`${jobNo}/3`]))[0] as any).order_id;
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) select $1, plant_id, $2, order_id, 1, 1, 'cancelled', created_by from work_orders where wo_no = $3`, [crypto.randomUUID(), `${jobNo}/מ3`, `${jobNo}/3`]);
  const fs = await import("node:fs");
  const { withTransaction } = await import("@/lib/db");
  const statements = fs.readFileSync("migrations/0089_pallet_numbers_plain.sql", "utf8").replace(/^--.*$/gm, "").split(";").map((x) => x.trim()).filter(Boolean);
  await withTransaction(async (tx) => {
    for (const st of statements) await tx.query(st);
  });
  const nos = (await raw(`select wo_no from work_orders where wo_no like $1 order by wo_no`, [`${jobNo}/%`])).map((r: any) => r.wo_no);
  assert.deepEqual(nos.sort(), [`${jobNo}/1`, `${jobNo}/2`, `${jobNo}/3`, `${jobNo}/מ3`].sort(), "renamed; the taken /3 left the old /מ3 as it was");
  const dests = (await raw(`select dest_wo_no from pallets p join work_orders w on w.id = p.source_wo_id where w.id = $1 order by dest_wo_no`, [woId])).map((r: any) => r.dest_wo_no);
  assert.deepEqual(dests, [`${jobNo}/1`, `${jobNo}/2`, `${jobNo}/3`], "the pallet signs too");
  void extra;
});

// COMB/0071 at lamination (CTO + the owner 29.11): the job sign of a combined job carries "A+B+C+D", the combination's number can be in
// another order (a part added / renamed after printing), and the station said "פקע … לא נמצאה"
test("combined job: its number in any order, with spaces from an old link, shortened or with -2, or one member still waiting for the split, finds the combination — at the station, on the flow page, in the lookup search and at shipping", async () => {
  const { comboMembers } = await import("@/lib/mes/rules/scan-code");
  const { flowFromScan, flowUrl } = await import("@/lib/mes/rules/flow");
  const { parsePalletCode } = await import("@/lib/mes/rules/ship-scan");
  const { startPlan } = await import("@/lib/mes/rules/sheet-plan");
  // pure: the members, from every form the sign / link / screen can give
  assert.deepEqual(comboMembers("1003477+1003480+1003570+1003479"), ["1003477", "1003480", "1003570", "1003479"]);
  assert.deepEqual(comboMembers("1003477 1003480 1003570 1003479"), ["1003477", "1003480", "1003570", "1003479"], "a raw + in a link reads as a space");
  assert.deepEqual(comboMembers("1003477+1003480…+2"), ["1003477", "1003480"]);
  assert.deepEqual(comboMembers("1003477+1003480-2"), ["1003477", "1003480"]);
  assert.deepEqual(comboMembers("1003479"), []);
  assert.deepEqual(comboMembers("PAC30001 box"), [], "free text with a space is not a combination");
  // the link: new signs encode the +, old signs carry it raw — both decode to the joined number
  const link = flowUrl("https://gold-mes.vercel.app", { code: "1003477+1003480+1003570+1003479" });
  assert.equal(link, "https://gold-mes.vercel.app/f?c=1003477%2B1003480%2B1003570%2B1003479");
  assert.equal(flowFromScan(link)?.code, "1003477+1003480+1003570+1003479");
  assert.equal(flowFromScan("https://gold-mes.vercel.app/f?c=1003477+1003480+1003570+1003479")?.code, "1003477+1003480+1003570+1003479");
  assert.equal(flowFromScan(flowUrl("https://x.test", { code: "245353/2" }))?.code, "245353/2", "a pallet number still reads the same");
  assert.deepEqual(jobFromScan(link), { code: "1003477+1003480+1003570+1003479" });
  assert.deepEqual(parsePalletCode(link), { jobNo: "1003477+1003480+1003570+1003479" });

  const uid = `sc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל סריקת איחוד" }));
  const base = 760000 + Math.floor(Math.random() * 9000);
  const nos = [base, base + 3, base + 93, base + 2].map(String);
  const jobs: { id: string; jobNo: string }[] = [];
  for (const jobNo of nos) {
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 2200, gross: 2200, dueDate: "2027-01-03" }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 2200, gross: 2200 }));
    must(await api.saveRoute({ woId: id, centers: ["lam", "die", "glue"] }));
    jobs.push({ id, jobNo });
  }
  const made = must(await api.combineSheet({ name: "", plan: startPlan(4, jobs.map((j) => ({ id: j.id, label: j.jobNo, qty: 2200 }))) }));
  must(await api.releaseWork([made.id]));
  assert.equal(made.woNo, nos.join("+"));
  // the sign printed with the members in another order (the screenshot's 1003477+1003480+1003570+1003479 against 1003479 on the floor)
  const printed = [nos[0], nos[1], nos[2], nos[3]].reverse().join("+");
  for (const code of [printed, printed.replace(/\+/g, " "), `${nos[0]}+${nos[1]}…+2`, made.woNo]) {
    const hit = must(await api.findScannedJob({ code, centerId: "lam" }))!;
    assert.deepEqual([hit?.woId, hit?.centerId], [made.id, "lam"], code);
  }
  // one member, still held until the die: the combination
  const one = must(await api.findScannedJob({ code: nos[3], centerId: "lam" }))!;
  assert.equal(one.woId, made.id);
  // the flow page and the lookup search
  const { jobFlow: flowPage } = await import("@/lib/mes/api/flow");
  const flow = must(await flowPage({ code: printed.replace(/\+/g, " ") } as never));
  assert.equal(flow.kind, "job");
  const found = must(await api.searchJobs({ q: printed } as never));
  assert.ok(found.rows.some((r) => r.id === made.id), JSON.stringify(found.rows.map((r) => r.woNo)));
});

// Production on 29.11 (read-only data from the CTO): the live job is the combination's pallet "1003479+1003480+1003570+1003477…+2/1"
// (released at lamination, 6 parts), its parent "…+2" is done with no parts, an older "1003479+1003480" is cancelled, 1003479 is held.
// The sign carried 4 of the 6 members, in another order, and a plain barcode lost everything after the first "+".
test("combined job as in production: 4 of 6 members in another order, a plain barcode, 'פקע:' text, the flow link, the pallet's own name and one held member all open the released pallet at the station, never the done parent or a cancelled combination", async () => {
  const { comboMembers } = await import("@/lib/mes/rules/scan-code");
  const { startPlan } = await import("@/lib/mes/rules/sheet-plan");
  assert.deepEqual(comboMembers("1003479+1003480+1003570+1003477…+2/1"), ["1003479", "1003480", "1003570", "1003477"], "the /1 of the pallet and the …+2 count are not members");
  assert.deepEqual(comboMembers("1003479+1003480+1003570+1003477…+2"), ["1003479", "1003480", "1003570", "1003477"]);
  assert.deepEqual(jobFromScan("1003477+1003480+1003570+1003479"), { code: "1003477+1003480+1003570+1003479" }, "a plain barcode keeps every member");
  assert.deepEqual(jobFromScan("פקע: 1003477+1003480+1003570+1003479"), { code: "1003477+1003480+1003570+1003479" });
  assert.deepEqual(jobFromScan("*1003477+1003480*"), { code: "1003477+1003480" });

  const uid = `sc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const plant = must(await api.bootstrap({ plantName: "מפעל איחוד כמו בייצור" }));
  const base = 1070000 + Math.floor(Math.random() * 90000);
  const nos = [0, 1, 91, -2, 300, 301].map((d) => String(base + d));
  const jobs: { id: string; jobNo: string }[] = [];
  for (const jobNo of nos) {
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 2200, gross: 2200, dueDate: "2027-01-03" }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 2200, gross: 2200 }));
    must(await api.saveRoute({ woId: id, centers: ["lam", "die", "glue"] }));
    jobs.push({ id, jobNo });
  }
  const made = must(await api.combineSheet({ name: "", plan: startPlan(6, jobs.map((j) => ({ id: j.id, label: j.jobNo, qty: 2200 }))) }));
  // the production shape: parent renamed "…+2" and done with no parts; its pallet "/1" released at lamination holds the parts
  const parentNo = `${nos.slice(0, 4).join("+")}…+2`;
  const palletNo = `${parentNo}/1`;
  const palletId = crypto.randomUUID();
  await raw(`update work_orders set wo_no = $2, status = 'done', qty = 0 where id = $1`, [made.id, parentNo]);
  await raw(
    `insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, sheet_ups)
     select $2, plant_id, $3, order_id, 2200, 2200, job_type, '', 'released', created_by, sheet_ups from work_orders where id = $1`,
    [made.id, palletId, palletNo],
  );
  await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, 'lam', 'active'), ($3, $2, 2, 'die', 'pending')`, [crypto.randomUUID(), palletId, crypto.randomUUID()]);
  await raw(`update wo_parts set parent_wo_id = $2 where parent_wo_id = $1`, [made.id, palletId]);
  // an older combination of two of them, cancelled
  await raw(
    `insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by)
     select $2, plant_id, $3, order_id, 1, 1, job_type, '', 'cancelled', created_by from work_orders where id = $1`,
    [made.id, crypto.randomUUID(), `${nos[0]}+${nos[1]}`],
  );
  assert.equal(((await raw(`select status from work_orders where plant_id = $1 and wo_no = $2`, [plant.plantId, nos[0]]))[0] as any).status, "held");

  const printed = [nos[3], nos[1], nos[2], nos[0]].join("+");
  const scans = [
    printed,
    (jobFromScan(printed) as { code: string }).code,
    (jobFromScan(`פקע: ${printed}`) as { code: string }).code,
    (jobFromScan(`https://gold-mes.vercel.app/f?c=${printed}`) as { code: string }).code,
    printed.replace(/\+/g, " "),
    palletNo,
    parentNo,
    nos[0],
  ];
  for (const code of scans) {
    const hit = must(await api.findScannedJob({ code, centerId: "lam" }));
    assert.deepEqual([hit?.woId, hit?.centerId, hit?.status], [palletId, "lam", "released"], `scan "${code}"`);
  }
});

// COMB-BARCODE: a combined job's sign / pallet label carries the combination's own short code (COMB/0071, its comb_code), not the
// joined members string ("+" broke scanning twice). Scanning the short code resolves the same combination; old signs and a lone member work as before.
test("combined job short code: the sign prints COMB/NNNN[/pallet] instead of the members, scans back to the same combination (station, flow page, lookup, shipping); the old joined string and a lone member still resolve", async () => {
  const { combIdOf, signScanCode } = await import("@/lib/mes/rules/scan-code");
  const { flowUrl } = await import("@/lib/mes/rules/flow");
  const { parsePalletCode } = await import("@/lib/mes/rules/ship-scan");
  const { startPlan } = await import("@/lib/mes/rules/sheet-plan");
  const { withCombCodes } = await import("@/lib/mes/pallet-api");
  const { getSql } = await import("@/lib/db");
  // pure: what is printed, and what a scan reads back
  const joined = "1003477+1003480+1003570+1003479";
  assert.equal(signScanCode(joined, "COMB/0071"), "COMB/0071");
  assert.equal(signScanCode(`${joined}/2`, "COMB/0071"), "COMB/0071/2");
  assert.equal(signScanCode(joined, ""), joined, "no combination code: the number as before");
  assert.equal(signScanCode("245353/2", "COMB/0071"), "245353/2", "a plain job never takes a code");
  const url = flowUrl("https://gold-mes.vercel.app", { code: "COMB/0071/2" });
  assert.deepEqual(combIdOf(url), { comb: "COMB/0071", pallet: "2" }, "print → scan");
  assert.deepEqual(combIdOf("*comb/71*"), { comb: "COMB/0071", pallet: "" });
  assert.equal(combIdOf(joined), null);
  assert.equal(combIdOf("245353/2"), null);

  const uid = `sc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const plant = must(await api.bootstrap({ plantName: "מפעל קוד איחוד קצר" }));
  const base = 1280000 + Math.floor(Math.random() * 9000);
  const nos = [base, base + 3, base + 93, base + 2].map(String);
  const jobs: { id: string; jobNo: string }[] = [];
  for (const jobNo of nos) {
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 2200, gross: 2200, dueDate: "2027-01-03" }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 2200, gross: 2200 }));
    must(await api.saveRoute({ woId: id, centers: ["lam", "die", "glue"] }));
    jobs.push({ id, jobNo });
  }
  const made = must(await api.combineSheet({ name: "", plan: startPlan(4, jobs.map((j) => ({ id: j.id, label: j.jobNo, qty: 2200 }))) }));
  must(await api.releaseWork([made.id]));
  const comb = ((await raw(`select comb_code from work_orders where id = $1`, [made.id]))[0] as { comb_code: string }).comb_code;
  assert.match(comb, /^COMB\/\d{4}$/);

  // the label gets the combination's code from the data, the members stay in woNo (printed as text)
  const [label] = await withCombCodes(await getSql(), plant.plantId, [{ woNo: made.woNo, destWoNo: "" } as never]);
  assert.equal((label as { combCode?: string }).combCode, comb);
  const printed = signScanCode(made.woNo, comb);
  assert.equal(printed, comb);
  const sign = flowUrl("https://gold-mes.vercel.app", { code: printed });
  assert.ok(!sign.includes("%2B") && !sign.includes("+"), sign);

  // the short code → the same combination, everywhere a sign is scanned
  for (const scan of [printed, sign, comb.toLowerCase(), `*${comb}*`]) {
    const code = (jobFromScan(scan) as { code: string }).code;
    const hit = must(await api.findScannedJob({ code, centerId: "lam" }))!;
    assert.deepEqual([hit?.woId, hit?.centerId], [made.id, "lam"], `scan "${scan}"`);
  }
  const { jobFlow: flowPage } = await import("@/lib/mes/api/flow");
  const flow = must(await flowPage({ code: comb } as never));
  assert.deepEqual([flow.kind, flow.woNo], ["job", made.woNo]);
  const found = must(await api.searchJobs({ q: comb } as never));
  assert.ok(found.rows.some((r) => r.id === made.id), JSON.stringify(found.rows.map((r) => r.woNo)));
  assert.deepEqual(parsePalletCode(sign), { jobNo: comb }, "the shipping parser keeps the code for the server to resolve");
  // another combination's code never opens this one
  const other = must(await api.findScannedJob({ code: "COMB/9999", centerId: "lam" }));
  assert.equal(other, null);

  // old signs keep working exactly as before: the joined string (any order), and one member alone
  const old = [...nos].reverse().join("+");
  for (const code of [made.woNo, old, old.replace(/\+/g, " "), nos[3]]) {
    const hit = must(await api.findScannedJob({ code, centerId: "lam" }))!;
    assert.deepEqual([hit?.woId, hit?.centerId], [made.id, "lam"], code);
  }
});

test("pallet sign without the logo: its QR text (not a link) scans in /ship-scan, the truck app and the pickup flow like the Code 128 does — a 3-level pallet 192380/1/5 (the owner 6.12.2026: \"למה אי אפשר לסרוק את המשטח\")", async () => {
  const { signQrText, palletBarcode } = await import("@/lib/mes/rules/pallet-sign");
  const { parsePalletCode } = await import("@/lib/mes/rules/ship-scan");
  const qr = signQrText({ woNo: "192380/1", palletNo: "5", qty: 252, customer: "", itemCode: "52290", orderNo: "", description: "", lot: "", dest: "192380/1/5", from: "", date: "06.12.2026" });
  assert.deepEqual(parsePalletCode(palletBarcode("192380/1/5")), { woNo: "192380/1/5" }, "the 1D barcode");
  assert.deepEqual(parsePalletCode(qr), { woNo: "192380/1/5" }, "the QR text");
  assert.deepEqual(parsePalletCode("https://gold-mes.vercel.app/f?c=192380%2F1%2F5"), { woNo: "192380/1/5" }, "the QR link of a sign with the logo");
  assert.deepEqual(parsePalletCode("192380/1"), { woNo: "192380/1" }, "a 2-level pallet is unchanged");
  assert.deepEqual(parsePalletCode("192380"), { jobNo: "192380" }, "a job alone still picks from the list");
});
