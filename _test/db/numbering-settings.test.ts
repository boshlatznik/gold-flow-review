// מספור לפי מפעל (CTO 9.12.2026, מיגרציה 0352): מפעל שמגיע ממערכת אחרת ממשיך את הסדרות שלו. אות הזהב נשאר בדיוק כמו שהיה,
// כל מפעל לחוד, מונה אף פעם לא יורד מתחת למה שכבר קיים, ושתי הפקות במקביל לא מקבלות אותו מספר.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, getSql, raw, withTransaction } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { takeJobNos, takeOrderNo, takeShipNo } from "@/lib/mes/api/numbering";
import { CURRENT_FORMAT } from "@/lib/mes/rules/numbering-format";
import { numberProblem, previewNumber, previewShown, suggestNoteFromHash } from "@/lib/mes/rules/numbering-settings";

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

async function plant(name = "מפעל מספור") {
  const uid = `nm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@t.test`]);
  asUser(uid);
  const me = must(await api.bootstrap({ plantName: name }));
  return { uid, plantId: me.plantId as string };
}
const row = async (series: string) => must(await api.getNumbering()).rows.find((r) => r.series === series)!;
async function ilYear() {
  return Number(((await raw(`select extract(year from now() at time zone 'Asia/Jerusalem')::int as y`)) as { y: number }[])[0]!.y);
}
const yy = (y: number) => String(y % 100).padStart(2, "0");
async function note(plantId: string, docNo: string, extra = "") {
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status${extra ? ", hash_note_no" : ""}) values ($1, $2, $3, 'לקוח', 'issued'${extra ? ", $4" : ""})`, extra ? [crypto.randomUUID(), plantId, docNo, extra] : [crypto.randomUUID(), plantId, docNo]);
}
async function job(plantId: string, jobNo: string, code = "26/00001", internal = 1) {
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, order_code, internal_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by)
     values ($1, $2, $3, $4, $5, $6, 'לקוח', 'X1', 'פריט', 1, 1, 1, '2026-12-20', 't')`,
    [crypto.randomUUID(), plantId, jobNo, `ON-${crypto.randomUUID().slice(0, 6)}`, code, internal],
  );
}

test("rules: preview, prefix, floor and the Hashavshevet suggestion", () => {
  assert.equal(previewNumber("note", 412, 2026), "26/M00412");
  assert.equal(previewNumber("noteEn", 7, 2026), "26/P00007");
  assert.equal(previewNumber("noteAux", 7, 2026), "26/A00007");
  assert.equal(previewNumber("order", 12, 2026), "26/00012");
  assert.equal(previewNumber("job", 245353, 2026), "245353");
  assert.equal(previewNumber("item", 12, 2026), "GL-00012");
  assert.equal(previewNumber("item", 12, 2026, { ...CURRENT_FORMAT.item, prefix: "AB-" }), "AB-00012");
  assert.equal(previewShown("26/M00412"), "M00412/26");
  assert.equal(numberProblem("note", 400, 412), "below");
  assert.equal(numberProblem("note", 412, 412), "");
  assert.equal(numberProblem("note", 0, 1), "whole");
  assert.equal(numberProblem("note", 1.5, 1), "whole");
  assert.equal(numberProblem("note", 100000, 1), "above");
  assert.equal(suggestNoteFromHash(["2600412", "2600399"], 2026), 413);
  assert.equal(suggestNoteFromHash(["2500999"], 2026), null, "another year");
  assert.equal(suggestNoteFromHash(["26100012", "26200012"], 2026), null, "Packing List and auxiliary numbers are not the M series");
  assert.equal(suggestNoteFromHash(["", "abc"], 2026), null);
});

test("the reference plant is unchanged: today's prefixes, counters continue where they stood, P and A count from the highest as before", async () => {
  const me = await plant("אות הזהב");
  const y = await ilYear();
  const p = yy(y);
  // מה שיש במפעל קיים: תעודות, פקעות והזמנות
  await note(me.plantId, `${p}/M00411`);
  await note(me.plantId, `${p}/P00007`);
  await note(me.plantId, `${p}/A00002`);
  await job(me.plantId, "245353", `${p}/00041`, 41);
  await raw(`insert into items (id, plant_id, item_code, description) values ($1, $2, 'GL-00099', 'ישן')`, [crypto.randomUUID(), me.plantId]);
  const sql = await getSql();
  const notes = [await takeShipNo(sql, me.plantId, "M"), await takeShipNo(sql, me.plantId, "P"), await takeShipNo(sql, me.plantId, "A")];
  assert.deepEqual(notes, [`${p}/M00412`, `${p}/P00008`, `${p}/A00003`]);
  const order = await takeOrderNo(sql, me.plantId);
  assert.equal(order.code, `${p}/00042`);
  assert.deepEqual(await takeJobNos(sql, me.plantId, 2), [245354, 245355]);
  await raw(`update plant_counters set next_item = 100 where plant_id = $1`, [me.plantId]);
  const item = must(await api.createItem({ description: "פריט חדש" }));
  assert.equal(item.code, "GL-00100");
  // מפעל שהמונה שלו עוד לא הגיע לקוד הגבוה: כמו היום, המונה רק מדלג על קוד שקיים
  await raw(`insert into items (id, plant_id, item_code, description) values ($1, $2, 'GL-00101', 'ישן')`, [crypto.randomUUID(), me.plantId]);
  assert.equal(must(await api.createItem({ description: "עוד פריט" })).code, "GL-00102");
  const cols = ((await raw(`select number_formats, item_year, next_ship_en, ship_en_year, next_ship_aux, ship_aux_year from plant_counters where plant_id = $1`, [me.plantId])) as Record<string, unknown>[])[0]!;
  assert.deepEqual(cols, { number_formats: {}, item_year: 0, next_ship_en: 1, ship_en_year: 0, next_ship_aux: 1, ship_aux_year: 0 });
});

test("the screen reads each series: the next number, the floor, the preview", async () => {
  const me = await plant();
  const y = await ilYear();
  const p = yy(y);
  await note(me.plantId, `${p}/M00411`);
  await job(me.plantId, "245353", `${p}/00041`, 41);
  const n = must(await api.getNumbering());
  assert.equal(n.year, y);
  const by = Object.fromEntries(n.rows.map((r) => [r.series, r]));
  assert.equal(by.note!.next, 412);
  assert.equal(by.note!.floor, 412);
  assert.equal(by.note!.preview, `${p}/M00412`);
  assert.equal(by.note!.shown, "M00412/26".replace("26", p));
  assert.equal(by.order!.preview, `${p}/00042`);
  assert.equal(by.job!.next, 245354);
  assert.equal(by.noteEn!.next, 1);
  assert.equal(by.item!.preview, "GL-00001");
  assert.deepEqual(by.item!.format, CURRENT_FORMAT.item);
  assert.equal(by.note!.suggested, null, "nothing from Hashavshevet yet");
});

test("a plant coming from another system continues its series: numbers, prefix, P and A, and the log", async () => {
  const me = await plant();
  const y = await ilYear();
  const p = yy(y);
  must(await api.setNumbering({ series: "note", next: 4120, format: null }));
  must(await api.setNumbering({ series: "noteEn", next: 300, format: null }));
  must(await api.setNumbering({ series: "noteAux", next: 55, format: null }));
  must(await api.setNumbering({ series: "order", next: 850, format: null }));
  must(await api.setNumbering({ series: "job", next: 500123, format: null }));
  must(await api.setNumbering({ series: "item", next: 5000, format: { ...CURRENT_FORMAT.item, prefix: "XY-" } }));
  const sql = await getSql();
  assert.equal(await takeShipNo(sql, me.plantId, "M"), `${p}/M04120`);
  assert.equal(await takeShipNo(sql, me.plantId, "M"), `${p}/M04121`);
  const first = await takeShipNo(sql, me.plantId, "P");
  assert.equal(first, `${p}/P00300`);
  await note(me.plantId, first);
  assert.equal(await takeShipNo(sql, me.plantId, "P"), `${p}/P00301`);
  assert.equal(await takeShipNo(sql, me.plantId, "A"), `${p}/A00055`);
  assert.equal((await takeOrderNo(sql, me.plantId)).code, `${p}/00850`);
  assert.deepEqual(await takeJobNos(sql, me.plantId, 2), [500123, 500124]);
  assert.equal(must(await api.createItem({ description: "ראשון" })).code, "XY-05000");
  assert.equal(must(await api.createItem({ description: "שני" })).code, "XY-05001");
  const log = (await raw(`select series, old_next, new_next, new_format from numbering_log where plant_id = $1 order by created_at, series`, [me.plantId])) as { series: string; old_next: number; new_next: number; new_format: string }[];
  assert.equal(log.length, 6);
  assert.deepEqual(log.find((l) => l.series === "item"), { series: "item", old_next: 1, new_next: 5000, new_format: JSON.stringify({ ...CURRENT_FORMAT.item, prefix: "XY-" }) });
});

test("the guard: never below what already exists, in every series", async () => {
  const me = await plant();
  const y = await ilYear();
  const p = yy(y);
  await note(me.plantId, `${p}/M00411`);
  await note(me.plantId, `${p}/P00007`);
  await note(me.plantId, `${p}/A00002`);
  await job(me.plantId, "245353", `${p}/00041`, 41);
  await raw(`insert into items (id, plant_id, item_code, description) values ($1, $2, 'GL-00099', 'ישן')`, [crypto.randomUUID(), me.plantId]);
  const set = (series: string, next: number, prefix = "") => api.setNumbering({ series: series as never, next, format: prefix ? { ...CURRENT_FORMAT.item, prefix } : null });
  fails(await set("note", 411), /412/);
  fails(await set("noteEn", 7), /8/);
  fails(await set("noteAux", 2), /3/);
  fails(await set("order", 41), /42/);
  fails(await set("job", 245353), /245354/);
  fails(await set("item", 99, "GL-"), /100/);
  fails(await set("note", 0), /שלם/);
  fails(await set("note", 100000), /99999/);
  fails(await set("item", 5, "TOOLONGPFX"), /הפורמט/);
  // בדיוק על הרצפה — מותר
  must(await set("note", 412));
  must(await set("job", 245354));
  // תחילית חדשה: מק״טים שלא בה לא חוסמים
  must(await set("item", 1, "NEW-"));
  const sql = await getSql();
  const issued = await takeShipNo(sql, me.plantId, "M");
  assert.equal(issued, `${p}/M00412`);
  await note(me.plantId, issued);
  // מספר שכבר נלקח — לא חוזרים אליו
  fails(await set("note", 412), /413/);
  // שום דבר לא נשמר מהניסיונות שנדחו
  assert.equal((await row("noteEn")).next, 8);
});

test("every plant on its own: one plant's numbers and prefix never reach another", async () => {
  const a = await plant("מפעל א");
  must(await api.setNumbering({ series: "item", next: 700, format: { ...CURRENT_FORMAT.item, prefix: "AA-" } }));
  must(await api.setNumbering({ series: "note", next: 900, format: null }));
  must(await api.setNumbering({ series: "noteEn", next: 40, format: null }));
  const b = await plant("מפעל ב");
  const nb = must(await api.getNumbering());
  const by = Object.fromEntries(nb.rows.map((r) => [r.series, r]));
  assert.deepEqual(by.item!.format, CURRENT_FORMAT.item);
  assert.equal(by.item!.next, 1);
  assert.equal(by.note!.next, 1);
  assert.equal(by.noteEn!.next, 1);
  const sql = await getSql();
  const y = yy(await ilYear());
  assert.equal(await takeShipNo(sql, b.plantId, "M"), `${y}/M00001`);
  assert.equal(await takeShipNo(sql, b.plantId, "P"), `${y}/P00001`);
  assert.equal(must(await api.createItem({ description: "של ב" })).code, "GL-00001");
  // וא׳ ממשיך משלו
  asUser(a.uid);
  assert.equal(await takeShipNo(sql, a.plantId, "M"), `${y}/M00900`);
  assert.equal(await takeShipNo(sql, a.plantId, "P"), `${y}/P00040`);
  assert.equal(must(await api.createItem({ description: "של א" })).code, "AA-00700");
  assert.equal(((await raw(`select count(*)::int as n from numbering_log where plant_id = $1`, [b.plantId])) as { n: number }[])[0]!.n, 0);
});

test("only an admin changes or reads the numbering", async () => {
  const me = await plant();
  await raw(`update members set roles = 'sales' where user_id = $1`, [me.uid]);
  fails(await api.getNumbering(), /בתפקיד/);
  fails(await api.setNumbering({ series: "note", next: 900, format: null }), /בתפקיד/);
  await raw(`update members set roles = 'admin' where user_id = $1`, [me.uid]);
  must(await api.setNumbering({ series: "note", next: 900, format: null }));
  assert.equal((await row("note")).next, 900);
});

test("two creates at once never get the same number: notes of every series, orders, jobs and item codes", async () => {
  const me = await plant();
  const many = <T>(n: number, f: () => Promise<T>) => Promise.all(Array.from({ length: n }, f));
  const inTx = <T>(f: (s: Awaited<ReturnType<typeof getSql>>) => Promise<T>) => withTransaction(f);
  // כמו ההפקה האמיתית: המספר נלקח והתעודה נרשמת באותה עסקה (P ו־A נגזרות מהמספר הגבוה בטבלה)
  const issue = (series: "M" | "P" | "A") =>
    inTx(async (s) => {
      const docNo = await takeShipNo(s, me.plantId, series);
      await s`insert into deliveries (id, plant_id, doc_no, customer, status) values (${crypto.randomUUID()}, ${me.plantId}, ${docNo}, 'לקוח', 'issued')`;
      return docNo;
    });
  const m = await many(8, () => issue("M"));
  const pEn = await many(8, () => issue("P"));
  const a = await many(8, () => issue("A"));
  const o = await many(8, () => inTx((s) => takeOrderNo(s, me.plantId)));
  const j = (await many(8, () => inTx((s) => takeJobNos(s, me.plantId, 1)))).flat();
  for (const [name, list] of [["M", m], ["P", pEn], ["A", a], ["order", o.map((x) => x.code)], ["job", j.map(String)]] as const) {
    assert.equal(new Set(list).size, list.length, `${name} numbers are all different: ${list.join(", ")}`);
  }
  const items = await many(6, () => api.createItem({ description: `פריט ${crypto.randomUUID().slice(0, 4)}` }));
  const codes = items.map((r) => must(r as R<{ code: string }>).code);
  assert.equal(new Set(codes).size, codes.length, `item codes are all different: ${codes.join(", ")}`);
  // גם ההגדרה עצמה לא מתנגשת עם הפקה באותו רגע: או לפניה או אחריה, אף פעם לא אותו מספר פעמיים
  const [set, taken] = await Promise.all([api.setNumbering({ series: "note", next: 5000, format: null }), inTx((s) => takeShipNo(s, me.plantId, "M"))]);
  must(set);
  const after = await inTx((s) => takeShipNo(s, me.plantId, "M"));
  assert.notEqual(after, taken);
});

test("Hashavshevet numbers that came in are suggested, and only when they are above the floor", async () => {
  const me = await plant();
  const y = await ilYear();
  const p = yy(y);
  await note(me.plantId, `H2600412`, `${p}00412`);
  await note(me.plantId, `H245353`, ""); // מסמך פקע בלי מספר תעודה: לא נספר
  const n = await row("note");
  assert.equal(n.suggested, 413);
  assert.equal(n.suggestedFrom, "hash");
  assert.equal((await row("order")).suggested, null);
  must(await api.setNumbering({ series: "note", next: 413, format: null }));
  assert.equal((await row("note")).suggested, null, "already there");
});
