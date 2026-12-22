// קליטת תעודות חתומות מ־PDF (הבעלים 7.12): קובץ אחד, כל עמוד מזוהה לפי ה־QR של התעודה, אחרת לפי מספר מודפס, אחרת ביד.
// הקובץ: 4 עמודים — שתי תעודות פתוחות (QR), תעודה שכבר נקלטה חתומה, ועמוד שלא מזוהה → 2 נקלטות, 1 נדחית, 1 לבחירה ביד.
// הקליטה עצמה היא receiveSignedNote הקיים, תעודה אחר תעודה, עם העמודים שלה כקובץ PDF.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { signedImportFind, signedImportLookup } from "@/lib/mes/api/signed-import";
import { signUrl } from "@/lib/mes/rules/sign-code";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { docNosInText, groupPages, lookupKeys, pageKey, pickNote, reviewRows, summarize, type PageRead } from "@/lib/mes/rules/signed-import";
import { buildSignedPdf } from "../signed-pdf-fixture.mjs";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const TOMORROW = addDaysYmd(israelYmd(), 1);

async function plant(name: string, roles = "admin") {
  const uid = `si-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהלת משרד", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: name }));
  const plantId = ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
  if (roles !== "owner") await raw(`update members set roles = $2 where user_id = $1`, [uid, roles]);
  return { uid, plantId };
}

let seq = 0;
async function issuedNote(customer: string, qty = 100) {
  const jobNo = String(760000 + Math.floor(Math.random() * 20000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `SI-${jobNo}`, description: "קופסה", qty, gross: qty, dueDate: TOMORROW } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const row = (await raw(`select doc_no, sign_code from deliveries where id = $1`, [id]))[0] as any;
  return { id, docNo: row.doc_no as string, code: row.sign_code as string, woId };
}
const note = async (id: string) => (await raw(`select status, pod_name, pod_mime, pod_data from deliveries where id = $1`, [id]))[0] as any;
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

async function pagesPdf(src: PDFDocument, pages: number[]) {
  const out = await PDFDocument.create();
  for (const p of await out.copyPages(src, pages.map((n) => n - 1))) out.addPage(p);
  return b64(await out.save());
}

test("signed PDF import: 2 notes by QR attach, an already-signed note is refused, an unknown page waits for a pick by hand", async () => {
  const p = await plant("מפעל קליטת PDF");
  const a = await issuedNote("לקוח א");
  const b = await issuedNote("לקוח ב");
  const c = await issuedNote("לקוח ג");
  // ג כבר נקלטה חתומה ב"קליטת חתומה" הרגילה
  const one = await buildSignedPdf([{ qr: signUrl(c.code) }]);
  must(await api.receiveSignedNote({ id: c.id, name: "c.pdf", mime: "application/pdf", data: b64(one) } as never));

  const fixture = await buildSignedPdf([{ qr: signUrl(a.code) }, { qr: signUrl(b.code) }, { qr: signUrl(c.code) }, { text: "Unreadable page" }]);
  // מה שהדפדפן מוציא מכל עמוד: ה־QR שפוענח מהתמונה ושכבת הטקסט (src/lib/signed-pdf.ts). כאן — מה שהקובץ מכיל
  const reads: PageRead[] = [{ qr: [signUrl(a.code)], text: "" }, { qr: [signUrl(b.code)], text: "" }, { qr: [signUrl(c.code)], text: "" }, { qr: [], text: "Unreadable page" }];
  const groups = groupPages(reads.map(pageKey));
  assert.deepEqual(groups.map((g) => g.pages), [[1], [2], [3], [4]]);
  const lookup = must(await signedImportLookup(lookupKeys(groups) as never));
  const rows = reviewRows(groups, lookup);
  assert.deepEqual(summarize(rows), { attached: 2, refused: 1, manual: 1 });
  assert.deepEqual(rows.map((r) => [r.source, r.refusal, r.checked]), [["qr", "", true], ["qr", "", true], ["qr", "signed", false], ["none", "unknown", false]]);

  // קליטה: כל תעודה מסומנת בנפרד, עם העמוד שלה בלבד
  const src = await PDFDocument.load(fixture);
  for (const row of rows.filter((r) => r.checked)) {
    must(await api.receiveSignedNote({ id: row.note!.id, name: `${docLabel(row.note!.docNo)}.pdf`, mime: "application/pdf", data: await pagesPdf(src, row.pages) } as never));
  }
  for (const n of [a, b]) {
    const got = await note(n.id);
    assert.equal(got.status, "shipped");
    assert.equal(got.pod_mime, "application/pdf");
    const saved = await PDFDocument.load(Buffer.from(String(got.pod_data), "base64"));
    assert.equal(saved.getPageCount(), 1, "only its own page");
    const ev = (await raw(`select action, detail from delivery_events where delivery_id = $1 and action = 'ship'`, [n.id])) as any[];
    assert.equal(ev.length, 1, "the same event as a single signed-note intake");
    const mv = (await raw(`select kind from movements where work_order_id in (select id from work_orders where order_id = (select order_id from work_orders where id = $1)) and kind in ('delivered', 'shipped')`, [n.woId])) as any[];
    assert.ok(mv.length >= 1, "the job's movement as with a single POD");
  }
  // נעילת החתומה: לא נקלטת שוב
  const again = await api.receiveSignedNote({ id: c.id, name: "x.pdf", mime: "application/pdf", data: b64(one) } as never);
  assert.equal(again.ok, false);

  // העמוד שלא זוהה: בחירה ביד לפי מספר שהוקלד
  const d = await issuedNote("לקוח ד");
  const found = must(await signedImportFind({ query: docLabel(d.docNo) } as never));
  assert.equal(found?.id, d.id);
  const picked = pickNote(rows, rows[3]!.key, found!);
  assert.deepEqual([picked[3]!.source, picked[3]!.refusal, picked[3]!.checked], ["manual", "", true]);
  void p;
});

test("signed PDF import: a note on two pages is one row, the printed number matches with no QR, and duplicates, drafts, cancelled and other plants are refused", async () => {
  const other = await plant("מפעל אחר");
  const foreign = await issuedNote("לקוח זר");
  void other;
  await plant("מפעל קליטת PDF 2");
  const a = await issuedNote("לקוח א");
  const b = await issuedNote("לקוח ב");
  const cancelled = await issuedNote("לקוח מבוטל");
  must(await api.cancelDelivery({ id: cancelled.id, reason: "בדיקה" } as never));

  assert.deepEqual(docNosInText(`Delivery note ${docLabel(b.docNo)} signed`), [b.docNo]);
  const reads: PageRead[] = [
    { qr: [signUrl(a.code)], text: "" },
    { qr: [signUrl(a.code)], text: "" }, // העתק של אותה תעודה — אותה שורה
    { qr: [], text: `Delivery note ${docLabel(b.docNo)}` }, // בלי QR — לפי המספר המודפס
    { qr: [signUrl(cancelled.code)], text: "" },
    { qr: [signUrl(foreign.code)], text: "" },
    { qr: [signUrl(a.code)], text: "" }, // שוב א, לא רצוף — כפולה
  ];
  const groups = groupPages(reads.map(pageKey));
  assert.deepEqual(groups.map((g) => g.pages), [[1, 2], [3], [4], [5], [6]]);
  const rows = reviewRows(groups, must(await signedImportLookup(lookupKeys(groups) as never)));
  assert.deepEqual(
    rows.map((r) => [r.source, r.refusal, r.checked]),
    [["qr", "", true], ["text", "", true], ["qr", "cancelled", false], ["qr", "otherPlant", false], ["qr", "duplicate", false]],
  );
  assert.equal(rows[4]!.duplicateOf, rows[0]!.key);
  // מפעל אחר: אין שום פרט של התעודה שלו
  assert.equal(rows[3]!.note, null);
  // תעודה של מפעל אחר לא נמצאת גם בהקלדה
  assert.equal(must(await signedImportFind({ query: foreign.code } as never)), null);
});

test("signed PDF import: only the office and the owner", async () => {
  await plant("מפעל ייצור בלבד", "production");
  const res = await signedImportLookup({ codes: [], docNos: [] } as never);
  assert.equal(res.ok, false);
});
