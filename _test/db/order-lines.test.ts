// מסך פתיחת הזמנה: ה־+ שבשורה מוסיף שורה ריקה מיד מתחת לאותה שורה, ולא בסוף הטבלה
// (משרד, עובדת המשרד 19.11.2026: "אם אני רוצה להוסיף שורה בין שורות קיימות - לא נותן - רק בסוף").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { copyBelow, insertBelow, newLineFrom, valueFromAbove } from "@/lib/mes/rules/order-lines";

const line = (key: string, itemCode = "") => ({ key, itemCode });

test("a new line goes right below the line whose + was pressed; the other lines keep their keys and their order", () => {
  const lines = [line("1", "A"), line("2", "B"), line("3", "C")];
  const mid = insertBelow(lines, "1", line("4"));
  assert.deepEqual(mid.map((l) => l.key), ["1", "4", "2", "3"]);
  assert.deepEqual(mid.map((l) => l.itemCode), ["A", "", "B", "C"]);
  assert.deepEqual(insertBelow(lines, "2", line("4")).map((l) => l.key), ["1", "2", "4", "3"]);
  // מתחת לשורה האחרונה: בסוף
  assert.deepEqual(insertBelow(lines, "3", line("4")).map((l) => l.key), ["1", "2", "3", "4"]);
  // המערך המקורי לא משתנה, והשורות עצמן אותן שורות (סימון שדה חסר ובחירה לאיחוד הם לפי המפתח)
  assert.deepEqual(lines.map((l) => l.key), ["1", "2", "3"]);
  assert.equal(mid[2], lines[1]);
  // שורה שכבר לא קיימת (נמחקה בינתיים): השורה החדשה לא הולכת לאיבוד — בסוף
  assert.deepEqual(insertBelow(lines, "9", line("4")).map((l) => l.key), ["1", "2", "3", "4"]);
  // מפתח שכבר קיים לא נכנס פעמיים
  assert.equal(insertBelow(lines, "1", line("2")), lines);
  assert.deepEqual(insertBelow([], "1", line("1")).map((l) => l.key), ["1"]);
});

test("the order screen: the + on a line inserts below that line, there is a button that adds at the end, and the texts come from the books", () => {
  const src = readFileSync(new URL("../../src/routes/_app/order.tsx", import.meta.url), "utf8");
  assert.match(src, /e\.shiftKey \? copyLine\(line\.key\) : addLine\(line\.key\)/, "the row's + passes its own line");
  assert.match(src, /data-testid="order-line-add-end" onClick=\{\(\) => addLine\(\)\}/, "add at the end stays");
  assert.match(src, /insertBelow\(cur, below, blankLine\(head\.dueDate, key\)\)/);
  for (const book of ["he", "en", "th", "hi"]) {
    const text = readFileSync(new URL(`../../src/lib/i18n/${book}.ts`, import.meta.url), "utf8");
    for (const key of ["order.lines.addBelow", "order.lines.addBelowTitle", "order.lines.addEnd", "order.lines.hint"]) assert.ok(text.includes(`"${key}"`), `${book}: ${key}`);
  }
});

// ───────────── ORDER-EDIT-ROWS (owner 29.11.2026: "להוסיף את פונקציונאליות של העתקת שורה + f3 - זה מפתיחת ההזמנות") ─────────────

test("copy row: an identical line right below the one copied, with a new key; the rule is shared by the order screen and the edit dialog", () => {
  const lines = [{ key: "1", itemCode: "A", qty: "100" }, { key: "2", itemCode: "B", qty: "200" }];
  const out = copyBelow(lines, "1", "9");
  assert.deepEqual(out, [{ key: "1", itemCode: "A", qty: "100" }, { key: "9", itemCode: "A", qty: "100" }, { key: "2", itemCode: "B", qty: "200" }]);
  assert.notEqual(out[1], lines[0], "a new object: editing the copy does not change the source");
  assert.deepEqual(lines.map((l) => l.key), ["1", "2"], "the original list is untouched");
  assert.deepEqual(copyBelow(lines, "7", "9").map((l) => l.key), ["1", "2"]);
  assert.equal(copyBelow(lines, "1", "2"), lines, "a key that exists is never used twice");
});

test("F3: the cell above goes into the cell; an empty cell above copies nothing; a struck row is skipped; only that cell", () => {
  type Row = { itemCode: string; description: string; struck?: boolean };
  const rows: Row[] = [
    { itemCode: "A-1", description: "קופסה" },
    { itemCode: "B-2", description: "", struck: true },
    { itemCode: "", description: "מכסה" },
    { itemCode: "", description: "" },
  ];
  const code = (r: Row) => r.itemCode;
  const text = (r: Row) => r.description;
  const struck = (r: Row) => Boolean(r.struck);
  assert.equal(valueFromAbove(rows, 0, code), "", "the first row has nothing above");
  assert.equal(valueFromAbove(rows, 1, code), "A-1");
  // בלי דילוג (מסך הפתיחה): השורה שמעל, כמו שהיא
  assert.equal(valueFromAbove(rows, 2, code), "B-2");
  // חלון שינוי ההזמנה: שורה מבוטלת / מחוקה בקו לא נחשבת, והמקור הוא השורה שמעליה
  assert.equal(valueFromAbove(rows, 2, code, struck), "A-1");
  assert.equal(valueFromAbove(rows, 2, text, struck), "קופסה");
  // תא ריק מעל: כלום — לא ממשיכים לחפש למעלה
  assert.equal(valueFromAbove(rows, 3, code, struck), "", "the row above counts and its cell is empty");
  assert.equal(valueFromAbove(rows, 3, text, struck), "מכסה", "each cell on its own: the item code did not come with it");
  assert.equal(valueFromAbove([{ itemCode: "X", description: "", struck: true }, rows[3]!], 1, code, struck), "", "nothing above but struck rows");
  assert.equal(valueFromAbove(rows, 99, code), "", "a row that is not there");
});

test("a row copied in the edit dialog is a NEW line: the values only, nothing of the source row's identity", () => {
  const existing = { orderId: "o-1", jobNo: "888001", status: "ברצפה", woStatus: "released", action: "cancel", cancelReason: "x", cancelled: true, itemCode: "L-1", description: "קופסה", details: "זהב", qty: "1,000", due: "2026-12-01", unitPrice: "0.35", aux: false };
  const fresh = newLineFrom(existing, "k-1", "o-1");
  assert.deepEqual(fresh, { key: "k-1", under: "o-1", itemCode: "L-1", description: "קופסה", details: "זהב", qty: "1,000", due: "2026-12-01", unitPrice: "0.35", aux: false });
  assert.deepEqual(Object.keys(fresh).sort(), ["aux", "description", "details", "due", "itemCode", "key", "qty", "under", "unitPrice"], "no job number, no state, no order id");
  assert.equal(newLineFrom({ ...existing, aux: true }, "k-2").under, "", "a copy of a new row has no existing row above it");
  assert.equal(newLineFrom({ ...existing, aux: true }, "k-2").aux, true);
});

test("the edit dialog offers copy on every row and F3 in its cells, with the hint from the books, and saves copies through the same list as '+ הוספת שורה'", () => {
  const src = readFileSync(new URL("../../src/components/order-book.tsx", import.meta.url), "utf8");
  assert.match(src, /<tbody onKeyDown=\{copyCellFromAbove\}>/);
  assert.match(src, /onClick=\{\(\) => copyItem\(i\)\}/, "copy on an existing row");
  assert.match(src, /onClick=\{\(\) => copyAdded\(a\.key\)\}/, "copy on a new row");
  assert.match(src, /newLineFrom\(\{ itemCode: line\.itemCode,/, "an existing row is copied through newLineFrom");
  assert.match(src, /valueFromAbove\(\s*shown,/, "F3 reads the rows as they are shown");
  assert.match(src, /\(r\) => r\.kind === "item" && struckAt\(r\.i\)/, "a struck row is skipped");
  assert.match(src, /else if \(f !== "due" && editableAt\(here\.i\)\) setLine/, "a read-only cell is never written");
  assert.equal(src.match(/added: added\.map\(/g)?.length, 1, "one save path for every new row");
  assert.match(src, /t\("orderEdit\.rowsHint"\)/);
  const order = readFileSync(new URL("../../src/routes/_app/order.tsx", import.meta.url), "utf8");
  assert.match(order, /copyBelow\(cur, key, String\(seq\)\)/, "the order screen uses the same copy rule");
  assert.match(order, /valueFromAbove\(lines, row\.sectionRowIndex,/, "and the same F3 rule");
  for (const book of ["he", "en", "th", "hi"]) {
    const text = readFileSync(new URL(`../../src/lib/i18n/${book}.ts`, import.meta.url), "utf8");
    for (const key of ["orderEdit.copyRow", "orderEdit.copyRowOf", "orderEdit.copyRowTitle", "orderEdit.rowsHint"]) assert.ok(text.includes(`"${key}"`), `${book}: ${key}`);
  }
});

test("a copied row saves as a new line of the order: a new job number, the source row untouched", async () => {
  const uid = `ol-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל הזמנות", `${uid}@t.test`]);
  asUser(uid);
  const boot = await api.bootstrap({ plantName: "מפעל העתקת שורה" });
  assert.ok(boot.ok);
  const sourceId = crypto.randomUUID();
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
     values ($1, $2, '777001', 'PO-C', 777, '26/00777', 'לקוח העתקה', 'CP-1', 'קופסה להעתקה', 'זהב', 1000, 1, 1000, 1000, '2026-12-01', 'רגיל', 0, 'x', '{}', '[]')`,
    [sourceId, boot.data.plantId],
  );
  const opened = await api.getOpenedOrder("26/00777");
  assert.ok(opened.ok);
  const item = opened.data.items[0]!;
  // מה שהחלון עושה בלחיצה על "העתקה" בשורה הקיימת, ואז בשמירה
  const copy = newLineFrom({ itemCode: item.itemCode, description: item.description, details: item.details, qty: String(item.qty), due: item.due.slice(0, 10), unitPrice: item.unitPrice, aux: item.aux }, "k-1", item.orderId);
  const saved = await api.updateOpenedOrder({
    orderCode: "26/00777", orderNo: "PO-C", contact: "", phone: "", email: "", address: "", city: "", reason: "הלקוח ביקש עוד שורה",
    lines: [{ orderId: item.orderId, itemCode: item.itemCode, description: item.description, qty: item.qty, unitPrice: item.unitPrice, action: "keep", cancelReason: "" }],
    added: [{ itemCode: copy.itemCode, description: copy.description, details: copy.details, qty: Number(copy.qty), due: copy.due, unitPrice: copy.unitPrice, aux: copy.aux }],
  } as never);
  assert.ok(saved.ok, JSON.stringify(saved));
  assert.equal(saved.data.added.length, 1, "one new job");
  const rows = (await raw(`select id, job_no, item_code, description, details, qty_ordered, due_date::text as due from orders where order_code = '26/00777' and plant_id = $1 order by job_no`, [boot.data.plantId])) as any[];
  assert.equal(rows.length, 2);
  const [source, fresh] = rows[0].id === sourceId ? [rows[0], rows[1]] : [rows[1], rows[0]];
  assert.notEqual(fresh.id, source.id);
  assert.notEqual(fresh.job_no, source.job_no, "a new job number, not the source's");
  assert.ok(String(fresh.job_no).trim(), "and it has one, like any added line");
  assert.deepEqual([fresh.item_code, fresh.description, fresh.details, Number(fresh.qty_ordered), fresh.due], ["CP-1", "קופסה להעתקה", "זהב", 1000, "2026-12-01"]);
  const again = await api.getOpenedOrder("26/00777");
  assert.ok(again.ok);
  assert.equal(again.data.items.find((x) => x.orderId === fresh.id)!.unitPrice, item.unitPrice, "the price came with it");
  assert.deepEqual([source.job_no, source.item_code, Number(source.qty_ordered)], ["777001", "CP-1", 1000], "the source row is as it was");
});
