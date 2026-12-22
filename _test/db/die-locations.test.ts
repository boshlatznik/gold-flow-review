// מיקומי מבלטים מקובץ הבדיקה הפיזית: פירוק (P), מקום שנבדק אחרון, שאלה כשיש כמה מקומות, השמדה, ועדכון הפקעות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { readXlsx } from "@/lib/mes/xlsx.server";
import { checkDate, parseDieNo, planDieLocations } from "@/lib/mes/rules/die-locations";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

// zip בלי דחיסה (stored) — מספיק כדי לבנות xlsx לבדיקה
function zip(files: Record<string, string>): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8");
    const nameBuf = Buffer.from(name, "utf8");
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt32LE(crc(data), 14);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(nameBuf.length, 26);
    locals.push(h, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt32LE(crc(data), 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    centrals.push(c, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function sheetXml(rows: string[][]) {
  return `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
    .map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (v === "" ? "" : `<c r="${colName(ci)}${ri + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`)).join("")}</row>`)
    .join("")}</sheetData></worksheet>`;
}
function workbook(sheets: Record<string, string[][]>): Buffer {
  const names = Object.keys(sheets);
  return zip({
    "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns:r="r"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0"?><Relationships>${names.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`,
    ...Object.fromEntries(names.map((n, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(sheets[n]!)])),
  });
}

// כמו הקובץ האמיתי: שורה 1 "נבדק", 2 תאריך, 3 כותרות (מס מבלט + אזור), ומ־4 מבלטים; קבוצה ראשונה = הושמדו
const book = workbook({
  "רשימת מבלטים": [
    ["", "", "", "נבדק פיזית ומיחשובית", "", "", "נבדק פיזית ומיחשובית", "", "", "נבדק פיזית לא נמצאו", "", "", "נבדק פיזית ומיחשובית"],
    ["", "", "", "23.5.24", "", "", "6.25", "", "", "26.5.24", "", "", "3.6.24"],
    ["מבלטים שהושמדו", "", "", "מס מבלט", "אולם הדבקה", "", "מס מבלט", "אולם הדבקה", "", "מס מבלט", "אולם הדבקה", "", "מס מבלט", "ליד מיכאל"],
    ["900001", "H", "", "800001", "Z", "", "800002", "Y", "", "800009", "S", "", "800001P", "H"],
    ["", "", "", "800002", "Z", "", "Dot800003", "Y", "", "", "", "", "154556/161809", "G"],
  ],
  "מבלטים להשמדה": [[], [], ["", "", "תאריך", "איתור", "מבלט", "מס"], ["", "", "3.6.24", "L", "800008", "1"]],
});

test("die locations file: numbers, P = stripping unit, check dates", () => {
  assert.deepEqual(parseDieNo("134088P"), [{ base: "134088", strip: true }]);
  assert.deepEqual(parseDieNo("P 144305"), [{ base: "144305", strip: true }]);
  assert.deepEqual(parseDieNo("172633P]"), [{ base: "172633", strip: true }]);
  assert.deepEqual(parseDieNo("154556/161809").map((x) => x.base), ["154556", "161809"]);
  assert.deepEqual(parseDieNo("165744A"), [{ base: "165744A", strip: false }]);
  assert.deepEqual(parseDieNo("לא נמצא על המדף"), []);
  assert.equal(checkDate("23.5.24"), "2024-05-23");
  assert.equal(checkDate("6.25"), "2025-06-01");
  assert.equal(checkDate("12.07.26"), "2026-07-12");
  const { plans } = planDieLocations(readXlsx(book));
  const p = (k: string) => plans.find((x) => x.key === k)!;
  assert.deepEqual([p("800001").location, p("800001").hasStrip, p("800001").stripLocation], ["Z · אולם הדבקה", true, "H · ליד מיכאל"], "stripping elsewhere");
  // 800002 רשום ב־Z (23.5.24) וב־Y (6.25): המקום שנבדק אחרון + שאלה
  assert.equal(p("800002").location, "Y · אולם הדבקה");
  assert.deepEqual(p("800002").dieQuestion.map((q) => q.locator), ["Y", "Z"]);
  assert.equal(p("800003").location, "Y · אולם הדבקה", "Dot prefix — same die");
  assert.match(p("900001").scrap, /הושמד/);
  assert.match(p("800008").scrap, /ברשימת השמדה/);
  assert.deepEqual([p("800009").location, p("800009").notes], ["", ["לא נמצא בבדיקה פיזית 26/05/2024"]]);
  assert.equal(p("161809").location, "G · ליד מיכאל");
});

test("loading the file: preview, then locations, questions, scrapped, and the die station traits of every job with the DOT", async () => {
  const uid = `dl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מיקומי מבלטים" }));
  // שתי פקעות עם DOT 800002 (בכתיב אחר) — המיקום ייכתב במאפייני השטאנץ של שתיהן
  const orderIds: string[] = [];
  for (const dot of ["DOT800002", "800002"]) {
    const no = String(760000 + Math.floor(Math.random() * 99999));
    const { id } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
    await raw(`update orders set center_traits = $2 where id = $1`, [id, JSON.stringify({ die: { dot, knife: "30x40" } })]);
    orderIds.push(id);
  }
  const file = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${book.toString("base64")}`;
  const preview = must(await api.previewDieLocations({ file }));
  assert.equal(preview.questions, 1);
  assert.equal(preview.scrap, 2);
  assert.equal(must(await api.listDies({ q: "800001" })).rows.length, 0, "preview writes nothing");
  const done = must(await api.applyDieLocations({ file }));
  assert.deepEqual([done.scrapped, done.questions, done.jobs], [2, 1, 2]);
  const d1 = must(await api.listDies({ q: "800001" })).rows[0]!;
  assert.deepEqual([d1.location, d1.strip, d1.stripLocation], ["Z · אולם הדבקה", "כן", "H · ליד מיכאל"]);
  const d2 = must(await api.listDies({ q: "800002" })).rows[0]!;
  assert.equal(d2.location, "Y · אולם הדבקה");
  assert.deepEqual(d2.question?.die.map((q) => q.locator), ["Y", "Z"]);
  assert.equal(must(await api.listDies({ q: "900001" })).rows[0]!.status, "scrapped");
  // מאפייני השטאנץ של שתי הפקעות: "מיקום המבלט" — בלי לגעת בשאר המאפיינים
  for (const id of orderIds) {
    const t = JSON.parse(((await raw(`select center_traits from orders where id = $1`, [id]))[0] as any).center_traits);
    assert.equal(t.die.diePlace, "Y · אולם הדבקה");
    assert.equal(t.die.knife, "30x40");
  }
  // תשובה לשאלה: Z — נסגרת, ונכתבת בכל הפקעות
  must(await api.answerDieLocation({ id: d2.id, kind: "die", place: "Z · אולם הדבקה" }));
  const after = must(await api.listDies({ q: "800002" })).rows[0]!;
  assert.deepEqual([after.location, after.question], ["Z · אולם הדבקה", null]);
  for (const id of orderIds) {
    const t = JSON.parse(((await raw(`select center_traits from orders where id = $1`, [id]))[0] as any).center_traits);
    assert.equal(t.die.diePlace, "Z · אולם הדבקה");
  }
  // טעינה חוזרת: לא מכפילה הערות ולא מחזירה מבלט שנזרק
  must(await api.applyDieLocations({ file }));
  assert.equal(must(await api.listDies({ q: "900001" })).rows[0]!.status, "scrapped");
});

test("a die written differently in the file (owner 25.10: \"המבלט נמצא ב S - משום מה לא נראה באפליקציה עם מיקום!\" — 150922 in the file, MY150922 in the store): matched by its digits when exactly one die in the store has them — it gets the place, no new '150922' die opens, the jobs with either spelling get it; two dies with the same digits — not guessed, listed in the preview", async () => {
  const uid = `dd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל כתיבים" }));
  const die = (dot: string) => raw(`insert into dies (id, plant_id, dot, dot_key, status) values ($1, $2, $3, $4, 'stock')`, [crypto.randomUUID(), plantId, dot, dot.toUpperCase()]);
  await die("MY150922");
  await die("MY777777");
  await die("XY777777");
  const no = String(760000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "נייטק", itemCode: "BOX673", description: "שמן הזנה", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ die: { dot: "MY150922" } })]);
  const file = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${workbook({
    "רשימת מבלטים": [
      ["", "", "", "נבדק פיזית ומיחשבת"],
      ["", "", "", "26.5.24"],
      ["", "", "", "מס מבלט", "אולם הדבקה"],
      ["", "", "", "150922", "S"],
      ["", "", "", "777777", "T"],
    ],
  }).toString("base64")}`;
  const preview = must(await api.previewDieLocations({ file }));
  assert.equal(preview.byDigits, 1, "150922 = MY150922");
  assert.equal(preview.known, 1);
  assert.equal(preview.fresh, 0, "no new die");
  assert.equal(preview.ambiguous.length, 1);
  assert.match(preview.ambiguous[0]!, /^777777: /);
  assert.ok(preview.doubles.some((d) => /MY777777/.test(d) && /XY777777/.test(d)), "the double in the store is shown");
  must(await api.applyDieLocations({ file }));
  const rows = must(await api.listDies({ q: "150922" })).rows;
  assert.deepEqual(rows.map((r) => [r.dot, r.location]), [["MY150922", "S · אולם הדבקה"]], "MY150922 has S, and there is no second die");
  const t = JSON.parse(((await raw(`select center_traits from orders where id = $1`, [orderId]))[0] as { center_traits: string }).center_traits);
  assert.equal(t.die.diePlace, "S · אולם הדבקה", "the job with MY150922 too");
  assert.deepEqual(must(await api.listDies({ q: "777777" })).rows.map((r) => r.location || ""), ["", ""], "not guessed");
});
