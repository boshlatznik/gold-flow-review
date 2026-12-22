// תצוגה והורדה של קובץ חשבשבת של תעודה אחת לקליטה ידנית (בעלים 25.11: "תבנה תצוגה - ואפשרות הורדה לצורך קליטה ידנית (עריכה ידנית לפני קליטה)").
// הקובץ הוא בדיוק מה שהקליטה בונה (hashLinesFor + buildHashMove), גם לתעודה מוחזקת וגם לתעודת יצוא (מסמך 135, מטבע ההזמנה + שער בנק ישראל, מחיר 0);
// מה שרק הסוכן יודע מחשבשבת נאמר כפער; ההורדה לא מסמנת "נשלחה" ולא נוגעת בתעודה, רק שורה אחת ביומן; בעלים / אדמיניסטרציה בלבד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { hashLinesFor } from "@/lib/mes/api/delivery";
import { buildHashMove, encode1255 } from "@/lib/mes/hashavshevet";
import { EXPORT_HELD } from "@/lib/mes/rules/hash-guard";
import { hashFileFields, hashGapText, hashRowName, zipStore } from "@/lib/mes/rules/hash-file-preview";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function plant() {
  const uid = `hf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תצוגת קובץ" }));
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  return { uid, plantId: p.plantId, call };
}

async function issuedNote(plantId: string, customer: string, code: string, foreign = false) {
  const jobNo = freshJobNo(680000, 20000);
  const { id: orderId } = must(
    await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: code, description: "קופסה", qty: 100, dueDate: israelYmd(), spec: { unitPrice: "2.5" } } as never),
  );
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  await raw(
    `insert into customers (id, plant_id, name, customer_no, foreign_customer, currency, hs_code) values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (plant_id, name) do update set customer_no = excluded.customer_no, foreign_customer = excluded.foreign_customer, currency = excluded.currency, hs_code = excluded.hs_code`,
    [crypto.randomUUID(), plantId, customer, foreign ? "12009" : "10434", foreign, foreign ? "USD" : "", foreign ? "4819" : ""],
  );
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}

/** הקליטה האוטומטית מריצה את הבדיקה ושומרת אותה על התעודה (hash_guard); בנק ישראל מדומה, כמו ב־hash-missing-item */
async function runGuard(call: (a: string, b: unknown) => Promise<Record<string, any>>, ids: string[], items: string[]) {
  const realFetch = globalThis.fetch;
  const csv = `SERIES_CODE,FREQ,BASE_CURRENCY,COUNTER_CURRENCY,UNIT_MEASURE,DATA_TYPE,DATA_SOURCE,TIME_COLLECT,CONF_STATUS,PUB_WEBSITE,UNIT_MULT,COMMENTS,TIME_PERIOD,OBS_VALUE,RELEASE_STATUS\nRER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,${israelYmd()},3.11,YP\n`;
  globalThis.fetch = (async () => new Response(csv)) as typeof fetch;
  try {
    return await call("files", { ids, items, cardsFirst: true });
  } finally {
    globalThis.fetch = realFetch;
  }
}

const state = async (id: string) =>
  (await raw(`select hash_sent_at::text as hash_sent_at, hash_sent_by, hash_status, hash_batch, hash_guard, hash_error from deliveries where id = $1`, [id]))[0] as Record<string, string | null>;
const hashEvents = async (id: string) => (await raw(`select action, detail, user_name from delivery_events where delivery_id = $1 and action = 'חשבשבת' order by created_at, detail`, [id])) as { action: string; detail: string; user_name: string }[];

/** קריאת zip בלי דחיסה: שם → הבתים, ובדיקת ה־CRC של כל קובץ */
function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, Uint8Array>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    assert.equal(view.getUint16(at + 8, true), 0, "stored, no compression");
    const crc = view.getUint32(at + 14, true);
    const size = view.getUint32(at + 18, true);
    const nameLen = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLen));
    const body = bytes.subarray(at + 30 + nameLen, at + 30 + nameLen + size);
    // אותו CRC שמחושב שוב בבדיקה: zipStore של קובץ אחד מחזיר אותו בדיוק
    const again = new DataView(zipStore([{ name, bytes: body }]).buffer).getUint32(14, true);
    assert.equal(crc, again, `crc of ${name}`);
    out.set(name, body);
    at += 30 + nameLen + size;
  }
  assert.equal(view.getUint32(at, true), 0x02014b50, "the central directory follows the files");
  return out;
}

const cp1255 = new TextDecoder("windows-1255");

test("the preview of a local note is byte for byte buildHashMove(hashLinesFor(...)): record, PRM and the cp1255 bytes; a card with a customer number and a priced plain code has no gaps", async () => {
  const { plantId } = await plant();
  const id = await issuedNote(plantId, "לקוח תצוגה מקומית", "LOC-001");
  const p = must(await api.previewHashFile({ id } as never));
  const expected = buildHashMove(await hashLinesFor(await getSql(), plantId, id), new Date().toISOString());
  assert.equal(p.doc, expected.doc);
  assert.equal(p.prm, expected.prm);
  assert.deepEqual([...Buffer.from(p.docB64, "base64")], [...encode1255(expected.doc)]);
  assert.deepEqual([...Buffer.from(p.prmB64, "base64")], [...encode1255(expected.prm)]);
  assert.equal(p.docType, 21);
  assert.equal(p.length, 854);
  assert.equal(p.records, 1);
  assert.deepEqual(p.gaps, []);
  assert.equal(p.sent, false);
});

/** בנק ישראל בבדיקה: שער אחד ליום — בלי רשת */
const boiCsv = (date: string, rate: string) =>
  `SERIES_CODE,FREQ,BASE_CURRENCY,COUNTER_CURRENCY,UNIT_MEASURE,DATA_TYPE,DATA_SOURCE,TIME_COLLECT,CONF_STATUS,PUB_WEBSITE,UNIT_MULT,COMMENTS,TIME_PERIOD,OBS_VALUE,RELEASE_STATUS\nRER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,${date},${rate},YP\n`;
async function withFetch<T>(answer: () => Promise<Response>, run: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => answer()) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("an export note (foreign customer 12009, USD) held by the guard: the preview works — record 885, document 135, $ in rows 20 and 25 with the Bank of Israel rate of the note's day (21, 27, 78), price row 24 '     0.000' — shows the guard's reason and lists the gaps; no rate from the bank: the rows stay empty and it says so", async () => {
  delete process.env.HASH_EXPORT_SEND;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(boiCsv(israelYmd(), "3.335"))) as typeof fetch;
  try {
  const { plantId, call } = await plant();
  const id = await issuedNote(plantId, "לקוח יצוא תצוגה", "310650-648794", true);
  const r = await runGuard(call, [id], ["310650-648794"]);
  assert.deepEqual(r.notes, [], "held, not sent");
  assert.ok((await state(id)).hash_guard!.includes(EXPORT_HELD));

  // as issued the note is on one pallet: the footer's "No. of Pallets" goes in row 49 (50 wide), exactly as in the automatic file
  const onPallet = must(await api.previewHashFile({ id } as never));
  assert.equal(onPallet.length, 935);
  assert.equal(onPallet.fields.find((f) => f.row === 49)!.values[0]!.trim(), "1");
  assert.equal(onPallet.doc, buildHashMove((await hashLinesFor(await getSql(), plantId, id)).map((l) => ({ ...l, rate: 3.335 })), new Date().toISOString()).doc);
  // with no footer and no weight (the 12009 note of the brief) the export record is the base 885
  await raw(`update delivery_lines set pallets = 0, pallet_no = '', pack_by_line = false where delivery_id = $1`, [id]);
  await raw(`update deliveries set weight_kg = 0 where id = $1`, [id]);

  const p = must(await api.previewHashFile({ id } as never));
  assert.equal(p.docType, 135);
  assert.equal(p.length, 885);
  const record = p.doc.split("\r\n")[0]!;
  assert.equal(record.length, 885);
  const at = (row: number) => p.fields.find((f) => f.row === row)?.values[0];
  assert.equal(at(4), "135");
  assert.equal(at(20), "$   ");
  assert.equal(at(25), "$   ");
  assert.deepEqual([at(21), at(27), at(73), at(78)], ["    3.3350", "    3.3350", 'ש"ח  ', "3.335"], "the Bank of Israel rate of the note's day, as in the automatic import");
  assert.equal(at(24), "     0.000");
  assert.equal(at(18), " 0.00", "no VAT on an export note");
  assert.equal(at(2)!.trim(), "12009", "the card's customer number is the account key");
  assert.equal(at(22)!.trim(), "310650-648794", "the item code as in GOLD FLOW: the agent's IM# mapping is not known here");
  assert.ok(p.guard.includes(EXPORT_HELD), "the reason it is held");
  // the same bytes the automatic import builds (with the rate it asks the Bank of Israel for) before the agent's lookups
  assert.equal(p.doc, buildHashMove((await hashLinesFor(await getSql(), plantId, id)).map((l) => ({ ...l, rate: 3.335 })), new Date().toISOString()).doc);
  assert.deepEqual(p.gaps.map((g) => g.code).sort(), ["exportLink", "itemKey"]);
  assert.deepEqual(p.gaps.find((g) => g.code === "itemKey")!.vars, { code: "310650-648794", key: "IM#310650/648794" });
  assert.match(hashGapText(p.gaps.find((g) => g.code === "itemKey")!), /מק״ט 310650-648794 בשורה כפי שב־GOLD FLOW; בקליטה האוטומטית הסוכן ממיר ל־IM#310650\/648794 אם קיים בחשבשבת/);
    // the bank does not answer: no rate is invented — the rows stay empty and the gap says so
    globalThis.fetch = (async () => new Response("down", { status: 503 })) as typeof fetch;
    const plain = must(await api.previewHashFile({ id } as never));
    const blank = (row: number) => plain.fields.find((f) => f.row === row)?.values[0];
    assert.deepEqual([blank(21), blank(27), blank(78)], [" ".repeat(10), " ".repeat(10), " ".repeat(5)]);
    assert.ok(plain.gaps.some((g) => g.code === "rate" && g.vars.currency === "USD"));
    assert.match(hashGapText(plain.gaps.find((g) => g.code === "rate")!), /אין שער של בנק ישראל ל־USD/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a customer with no customer number and a line with no price: the account key and the price from the Hashavshevet order are listed as gaps (a local note has no export link gap)", async () => {
  const { plantId } = await plant();
  const id = await issuedNote(plantId, "לקוח בלי מספר", "NP-001");
  await raw(`update customers set customer_no = '' where plant_id = $1 and name = $2`, [plantId, "לקוח בלי מספר"]);
  const order = (await raw(`select o.id, o.spec from delivery_lines l join orders o on o.id = l.order_id where l.delivery_id = $1`, [id]))[0] as { id: string; spec: string };
  await raw(`update orders set spec = $1 where id = $2`, [JSON.stringify({ ...JSON.parse(order.spec || "{}"), unitPrice: "" }), order.id]);
  const p = must(await api.previewHashFile({ id } as never));
  assert.deepEqual(p.gaps.map((g) => g.code), ["orderPrice", "accountKey"]);
  assert.deepEqual(p.gaps[0]!.vars, { codes: "NP-001" });
  assert.equal(p.fields.find((f) => f.row === 24)!.values[0], "     0.000");
});

test("download changes none of hash_sent_at / hash_status / hash_batch / hash_guard and writes exactly one log line; the view writes none; the zip holds IMOVEIN-<doc>.DOC / .PRM in cp1255 and a README", async () => withFetch(async () => new Response(boiCsv(israelYmd(), "3.335")), async () => {
  delete process.env.HASH_EXPORT_SEND;
  const { plantId, call } = await plant();
  const id = await issuedNote(plantId, "לקוח הורדה", "310650-648795", true);
  await runGuard(call, [id], ["310650-648795"]);
  await raw(`update delivery_lines set pallets = 0, pallet_no = '', pack_by_line = false where delivery_id = $1`, [id]);
  await raw(`update deliveries set weight_kg = 0 where id = $1`, [id]);
  const before = await state(id);
  assert.ok(before.hash_guard, "held, with a guard text");
  const eventsBefore = await hashEvents(id);

  const p = must(await api.previewHashFile({ id } as never));
  assert.deepEqual(await state(id), before);
  assert.deepEqual(await hashEvents(id), eventsBefore, "viewing writes nothing");

  const d = must(await api.downloadHashFile({ id } as never));
  assert.deepEqual(await state(id), before, "nothing on the note changes: still waiting, same guard");
  const added = (await hashEvents(id)).slice(eventsBefore.length);
  assert.equal(added.length, 1, "exactly one log line");
  assert.match(added[0]!.detail, /^הורד קובץ לקליטה ידנית \(לא סומנה נשלחה\) — /);
  const docNo = ((await raw(`select doc_no from deliveries where id = $1`, [id]))[0] as { doc_no: string }).doc_no;
  const base = docNo.replace(/\//g, "-");
  assert.equal(d.name, `IMOVEIN-${base}.zip`);
  const files = unzip(new Uint8Array(Buffer.from(d.zip, "base64")));
  assert.deepEqual([...files.keys()], [`IMOVEIN-${base}.DOC`, `IMOVEIN-${base}.PRM`, "README.txt"]);
  assert.deepEqual([...files.get(`IMOVEIN-${base}.DOC`)!], [...encode1255(p.doc)]);
  assert.deepEqual([...files.get(`IMOVEIN-${base}.PRM`)!], [...encode1255(p.prm)]);
  assert.equal(cp1255.decode(files.get(`IMOVEIN-${base}.DOC`)!).split("\r\n")[0]!.length, 885);
  const readme = new TextDecoder().decode(files.get("README.txt")!);
  assert.deepEqual([...files.get("README.txt")!.subarray(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 with a BOM, for Notepad");
  assert.match(readme, /IMOVEIN\.DOC ו־IMOVEIN\.PRM/);
  assert.match(readme, /"כבר בחשבשבת"/, "how to mark it after a manual import");
  assert.match(readme, /# מק״ט 310650-648795 בשורה כפי שב־GOLD FLOW/, "each gap as a comment");
  assert.match(readme, /# אין קישור להזמנת היצוא/);
  assert.ok(readme.includes(`# ${before.hash_guard}`), "the guard's reason");
  // a second download is one more line, never a mark
  must(await api.downloadHashFile({ id } as never));
  assert.equal((await hashEvents(id)).length, eventsBefore.length + 2);
  assert.equal((await state(id)).hash_sent_at, null);
}));

test("a manager who is not owner or admin is refused (view and download), with no log line; an admin is allowed", async () => {
  const { uid, plantId } = await plant();
  const id = await issuedNote(plantId, "לקוח הרשאות", "RL-001");
  const eventsBefore = await hashEvents(id);
  await raw(`update members set roles = 'production' where user_id = $1 and plant_id = $2`, [uid, plantId]);
  const view = (await api.previewHashFile({ id } as never)) as R<unknown>;
  const down = (await api.downloadHashFile({ id } as never)) as R<unknown>;
  assert.equal(view.ok, false);
  assert.equal(down.ok, false);
  assert.deepEqual(await hashEvents(id), eventsBefore);
  await raw(`update members set roles = 'admin' where user_id = $1 and plant_id = $2`, [uid, plantId]);
  assert.equal(must(await api.previewHashFile({ id } as never)).docType, 21);
  // a note of another plant is not found
  await plant();
  const theirs = (await api.previewHashFile({ id } as never)) as R<unknown>;
  assert.equal(theirs.ok, false);
});

test("the field table rows are the PRM's positions: one row per PRM line with a position, in record order, end to end with no gap or overlap, each value the slice of the record, with a name where one exists", async () => {
  const { plantId } = await plant();
  const id = await issuedNote(plantId, "לקוח טבלה", "TB-001");
  const p = must(await api.previewHashFile({ id } as never));
  const prm = p.prm.split("\r\n");
  const placed = prm.slice(1, 87).map((s, i) => ({ row: i + 2, span: s.trim().split(/\s+/).map(Number) })).filter((x) => x.span[0]! > 0);
  assert.equal(p.fields.length, placed.length);
  for (const x of placed) {
    const f = p.fields.find((g) => g.row === x.row)!;
    assert.deepEqual([f.from, f.to], x.span, `row ${x.row}`);
  }
  const record = p.doc.split("\r\n")[0]!;
  let next = 1;
  for (const f of p.fields) {
    assert.equal(f.from, next, `row ${f.row} starts where the previous ended`);
    assert.equal(f.values[0], record.slice(f.from - 1, f.to));
    assert.equal(f.name, hashRowName(f.row));
    next = f.to + 1;
  }
  assert.equal(next - 1, Number(prm[0]), "the last field ends at the record length");
  for (const row of [2, 3, 4, 22, 23, 24, 45, 71]) assert.ok(p.fields.find((f) => f.row === row)!.name, `row ${row} has a name`);
  // the pure function on a two-record file: one value per record
  const two = buildHashMove([...(await hashLinesFor(await getSql(), plantId, id)), ...(await hashLinesFor(await getSql(), plantId, id)).map((l) => ({ ...l, lineNo: 2, qty: 7 }))], new Date().toISOString());
  const t = hashFileFields(two.doc, two.prm);
  assert.deepEqual(t.find((f) => f.row === 23)!.values, ["   100.000", "     7.000"]);
});

test("Inco Terms (the owner 26.11: 'Inco terms לא עבר לחשבונית'): the export note's terms reach row 47 (Stock.ExtraText3) through hashLinesFor — in the download and in the automatic file alike; a local note's never do", async () => withFetch(async () => new Response(boiCsv(israelYmd(), "3.335")), async () => {
  const { plantId } = await plant();
  const exportId = await issuedNote(plantId, "לקוח יצוא אינקו", "310650-648796", true);
  await raw(`update deliveries set incoterms = 'EXW' where id = $1`, [exportId]);
  const p = must(await api.previewHashFile({ id: exportId } as never));
  assert.equal(p.fields.find((f) => f.row === 47)?.values[0], "EXW".padEnd(50));
  assert.deepEqual((await hashLinesFor(await getSql(), plantId, exportId)).map((l) => l.incoterms), ["EXW"]);
  // the same note without terms: no row 47
  await raw(`update deliveries set incoterms = '' where id = $1`, [exportId]);
  assert.equal(must(await api.previewHashFile({ id: exportId } as never)).fields.find((f) => f.row === 47), undefined);
  const localId = await issuedNote(plantId, "לקוח מקומי אינקו", "NP-INCO");
  await raw(`update deliveries set incoterms = 'EXW' where id = $1`, [localId]);
  assert.deepEqual((await hashLinesFor(await getSql(), plantId, localId)).map((l) => l.incoterms), [""]);
  assert.equal(must(await api.previewHashFile({ id: localId } as never)).fields.find((f) => f.row === 47), undefined);
}));
