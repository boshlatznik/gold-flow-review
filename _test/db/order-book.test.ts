// מסך פתיחת הזמנה (משתמש, 14.10.2026): חיפוש לקוח מהיר, טיוטות, ודפדוף בהזמנות שנפתחו — 50 בעמוד.
import assert from "node:assert/strict";
import { orderDraftHasContent } from "@/lib/mes/rules/order-form";
import { filterSuggestions, type SuggestOption } from "@/lib/mes/suggest-filter";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { draftTitle, findCustomers } from "@/lib/mes/rules/customer-search";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 200)}`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

async function newPlant(name = "מפעל הזמנות") {
  const uid = `ob-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל הזמנות", `${uid}@t.test`]);
  asUser(uid);
  return { uid, ...must(await api.bootstrap({ plantName: name })) };
}

test("quick customer search: by name (starts with first), by company ID in any format, by customer number; instant, up to 8", () => {
  const cards = [
    { id: "1", name: "לקוח ב", taxId: "513456789", customerNo: "1001" },
    { id: "2", name: "תעשיות הגליל", taxId: "51-900003-8", customerNo: "2002" },
    { id: "3", name: "Custr International", taxId: "", customerNo: "US-77" },
  ];
  assert.deepEqual(findCustomers(cards, "תעשיות").map((h) => h.card.id), ["2", "1"], "name that starts with it comes first");
  assert.deepEqual(findCustomers(cards, "519000038").map((h) => [h.card.id, h.why]), [["2", "taxId"]], "51-900003-8 = 519000038");
  assert.deepEqual(findCustomers(cards, "us-77").map((h) => [h.card.id, h.why]), [["3", "customerNo"]]);
  assert.deepEqual(findCustomers(cards, "custr").map((h) => h.card.id), ["3"], "case does not matter");
  assert.deepEqual(findCustomers(cards, "  "), []);
  const many = Array.from({ length: 30 }, (_, i) => ({ id: String(i), name: `לקוח ${i}`, taxId: "", customerNo: "" }));
  assert.equal(findCustomers(many, "לקוח").length, 8);
  assert.equal(draftTitle({ customer: "לקוח ב", orderNo: "PO-5" }, [{ itemCode: "", description: "" }, { itemCode: "MY1", description: "קופסה" }]), "לקוח ב · PO-5 · MY1");
  assert.equal(draftTitle({ customer: "", orderNo: "" }, []), "טיוטה בלי פרטים");
});

test("what makes a form a draft (owner 3.11): anything typed, not what the form fills by itself", () => {
  const blank = { customer: "", orderNo: "", openedOn: "2026-11-03", dueDate: "2026-11-10", jobType: "רגיל" };
  const line = { itemCode: "", barcode: "", description: "", qty: "", unitPrice: "", details: "", due: "2026-11-10", key: "1" };
  assert.equal(orderDraftHasContent(blank, blank, [line], {}), false, "an empty form");
  assert.equal(orderDraftHasContent({ ...blank, openedOn: "2026-11-04", dueDate: "2026-12-01" }, blank, [{ ...line, due: "2026-12-01" }], {}), false, "dates are filled by the form");
  assert.equal(orderDraftHasContent({ ...blank, customer: "לקוח" }, blank, [line], {}), true);
  assert.equal(orderDraftHasContent({ ...blank, jobType: "דוגמה" }, blank, [line], {}), true, "a field changed from its default");
  for (const key of ["itemCode", "barcode", "description", "qty", "unitPrice", "details"]) assert.equal(orderDraftHasContent(blank, blank, [line, { ...line, [key]: "1" }], {}), true, key);
  assert.equal(orderDraftHasContent(blank, blank, [line], { die: "הערה" }), true);
  assert.equal(orderDraftHasContent(blank, blank, [line], { die: "  " }), false);
});

test("a shared draft is not overwritten (review 3.11): a save carries the version it saw; changed since: nothing is written and who changed it is said; deleted since: said too; a save with no version writes as before", async () => {
  await newPlant();
  const draft = (title: string, id = "", base = "") => ({ id, base, title, customer: "לקוח", orderNo: "", lines: 0, data: JSON.stringify({ v: 1, title }) });
  const first = must(await api.saveOrderDraft(draft("א")));
  assert.ok(first.updatedAt);
  const opened = must(await api.getOrderDraft(first.id));
  assert.equal(opened.updatedAt, first.updatedAt, "the version comes with the draft");

  const second = must(await api.saveOrderDraft(draft("ב", first.id, first.updatedAt)));
  assert.equal(second.conflict, undefined);
  assert.notEqual(second.updatedAt, first.updatedAt);

  // מסך שעוד מחזיק את הגרסה הקודמת
  const stale = must(await api.saveOrderDraft(draft("ג", first.id, first.updatedAt)));
  assert.equal(stale.conflict, "changed");
  assert.ok(stale.by, "who changed it");
  assert.equal(stale.updatedAt, second.updatedAt);
  assert.equal(JSON.parse(must(await api.getOrderDraft(first.id)).data).title, "ב", "nothing was written");

  must(await api.deleteOrderDraft(first.id));
  const gone = must(await api.saveOrderDraft(draft("ד", first.id, second.updatedAt)));
  assert.equal(gone.conflict, "gone");
  assert.equal(must(await api.listOrderDrafts()).length, 0, "a deleted draft does not come back by itself");

  // בלי גרסה: כמו קודם
  assert.equal(must(await api.saveOrderDraft(draft("ה", first.id))).conflict, undefined);
  assert.equal(JSON.parse(must(await api.getOrderDraft(first.id)).data).title, "ה");
});

test("the suggestion list (review 3.11): what was typed in full comes first whatever its rank; another spelling still matches; the order given wins over the alphabet; an empty field shows rank 0 only", () => {
  const opt = (value: string, rank: number, extra: Partial<SuggestOption> = {}): SuggestOption => ({ value, rank, group: rank ? "נוספים" : "של הלקוח", ...extra });
  const values = (q: string, list: SuggestOption[], limit?: number) => filterSuggestions(q, list, limit).map((o) => o.value);
  // לקוח עם 1234-A, ו־1234 של מישהו אחר: Enter לא מחליף את מה שהוקלד
  assert.deepEqual(values("1234", [opt("1234-A", 0), opt("1234", 10)]), ["1234", "1234-A"]);
  assert.deepEqual(values("6583", [opt("BX-1", 0, { hint: "מבלט 6583" }), opt("6583", 10)]), ["6583", "BX-1"]);
  // חלקי: של הלקוח קודם, והאחרים אחריו
  assert.deepEqual(values("12", [opt("120", 10), opt("125", 0), opt("X12", 0)]), ["125", "X12", "120"]);
  // כתיב אחר
  assert.deepEqual(values("pac16002 d2", [opt("PAC16002-D2", 10)]), ["PAC16002-D2"]);
  assert.deepEqual(values("255016-524509", [opt("IM#255016/524509", 10)]), ["IM#255016/524509"]);
  assert.deepEqual(values("box 1680", [opt("BOX1680", 10)]), ["BOX1680"]);
  // שדה ריק: רק של הלקוח, לפי הסדר שנשלח
  assert.deepEqual(values("", [opt("AAA", 0, { order: 2 }), opt("ZZZ", 0, { order: 0 }), opt("MMM", 0, { order: 1 }), opt("OTHER", 10)]), ["ZZZ", "MMM", "AAA"]);
  assert.equal(values("", Array.from({ length: 12 }, (_, i) => opt(`A${i}`, 0))).length, 8, "other fields keep their eight rows");
  assert.equal(values("", Array.from({ length: 12 }, (_, i) => opt(`A${i}`, 0)), 400).length, 12);
});

test("drafts: save keeps the form without opening an order; saving again updates the same draft; it opens with the fields; delete removes it; another plant does not see it", async () => {
  const p = await newPlant();
  const form = { v: 1, head: { customer: "לקוח ב", orderNo: "PO-777", dueDate: "2026-12-01" }, lines: [{ key: "1", itemCode: "MY1", description: "קופסה", qty: "500" }] };
  const saved = must(await api.saveOrderDraft({ id: "", title: "לקוח ב · PO-777 · MY1", customer: "לקוח ב", orderNo: "PO-777", lines: 1, data: JSON.stringify(form) }));
  let list = must(await api.listOrderDrafts());
  assert.deepEqual(list.map((d) => [d.id, d.title, d.lines]), [[saved.id, "לקוח ב · PO-777 · MY1", 1]]);
  assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1 and order_no = 'PO-777'`, [p.plantId]))[0] as any).n, 0, "no order was opened");
  // שמירה נוספת — אותה טיוטה
  const again = must(await api.saveOrderDraft({ id: saved.id, title: "לקוח ב · PO-777 · MY1", customer: "לקוח ב", orderNo: "PO-777", lines: 2, data: JSON.stringify({ ...form, lines: [...form.lines, { key: "2", itemCode: "MY2", description: "", qty: "100" }] }) }));
  assert.equal(again.id, saved.id);
  list = must(await api.listOrderDrafts());
  assert.equal(list.length, 1);
  assert.equal(list[0]!.lines, 2);
  const opened = JSON.parse(must(await api.getOrderDraft(saved.id)).data);
  assert.equal(opened.head.orderNo, "PO-777");
  assert.deepEqual(opened.lines.map((l: { itemCode: string }) => l.itemCode), ["MY1", "MY2"]);
  fails(await api.saveOrderDraft({ id: "", title: "x", customer: "", orderNo: "", lines: 0, data: "{not json" }), /לא תקינים/);
  // מפעל אחר לא רואה ולא מוחק
  await newPlant("מפעל אחר");
  assert.equal(must(await api.listOrderDrafts()).length, 0);
  fails(await api.getOrderDraft(saved.id), /לא נמצאה/);
  asUser(p.uid);
  must(await api.deleteOrderDraft(saved.id));
  assert.equal(must(await api.listOrderDrafts()).length, 0);
});

test("opened orders: one row per internal order number, newest first, 50 a page; search by customer, internal number (either way round), customer PO, job; a click shows the lines", async () => {
  const p = await newPlant();
  // 55 הזמנות (אחת עם שתי שורות) — ישירות במסד, כמו שנפתחו לאורך זמן
  for (let i = 1; i <= 55; i++) {
    const code = `26/${String(90000 + i)}`;
    const rows = i === 55 ? 2 : 1;
    for (let r = 0; r < rows; r++) {
      await raw(
        `insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'קופסה', '', 100, 1, 100, 100, '2026-12-01', 'רגיל', 0, 'x', '{}', '[]', now() + ($9 || ' minutes')::interval)`,
        [crypto.randomUUID(), p.plantId, `9${String(i).padStart(4, "0")}${r}`, `PO-${i}`, 90000 + i, code, i % 2 ? "לקוח דפדוף אי" : "לקוח דפדוף זוג", `IT-${i}-${r}`, String(i)],
      );
    }
  }
  const page1 = must(await api.listOpenedOrders({ q: "", from: "", to: "", page: 1 }));
  assert.equal(page1.rows.length, 50, "50 a page");
  assert.ok(page1.total >= 55);
  assert.equal(page1.rows[0]!.orderCode, "26/90055", "newest first");
  assert.equal(page1.rows[0]!.lines, 2, "one row per order, two lines");
  const page2 = must(await api.listOpenedOrders({ q: "", from: "", to: "", page: 2 }));
  assert.equal(page2.rows.length, page1.total - 50);
  assert.ok(!page2.rows.some((r) => page1.rows.some((x) => x.orderCode === r.orderCode)), "no order on both pages");
  assert.equal(must(await api.listOpenedOrders({ q: "דפדוף זוג", from: "", to: "", page: 1 })).total, 27);
  assert.deepEqual(must(await api.listOpenedOrders({ q: "90007/26", from: "", to: "", page: 1 })).rows.map((r) => r.orderCode), ["26/90007"], "as shown on screen (reversed) too");
  assert.deepEqual(must(await api.listOpenedOrders({ q: "PO-12", from: "", to: "", page: 1 })).rows.map((r) => r.orderNo), ["PO-12"]);
  assert.deepEqual(must(await api.listOpenedOrders({ q: "900550", from: "", to: "", page: 1 })).rows.map((r) => r.orderCode), ["26/90055"], "by job");
  const future = must(await api.listOpenedOrders({ q: "", from: "2099-01-01", to: "", page: 1 }));
  assert.equal(future.total, 0, "date range");
  const view = must(await api.getOpenedOrder("26/90055"));
  assert.deepEqual(view.items.map((i) => i.itemCode), ["IT-55-0", "IT-55-1"]);
  assert.equal(view.customer, "לקוח דפדוף אי");
  fails(await api.getOpenedOrder("26/00000"), /לא נמצאה/);
});

test("change an opened order (user, 15.10): customer PO and contact go to every line; item, description and price per line; quantity of a line not yet on the floor changes the job too (gross keeps its waste); a job already on the floor keeps its production quantity and is named back", async () => {
  const p = await newPlant();
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  for (const [i, id] of ids.entries()) {
    await raw(
      `insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
       values ($1, $2, $3, 'PO-OLD', 777, '26/00777', 'לקוח לה', $4, 'דגניה', '', 1000, 1, 1000, 1100, '2026-12-01', 'רגיל', 0, 'x', $5, '[]')`,
      [id, p.plantId, `77700${i}`, `IT-${i}`, JSON.stringify({ contact: "שמוליק", unitPrice: "0.35" })],
    );
  }
  // השורה השנייה כבר ברצפה
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, '777001', $3, 1000, 1100, 'released', 'x')`, [crypto.randomUUID(), p.plantId, ids[1]]);
  const view = must(await api.getOpenedOrder("26/00777"));
  const edit = {
    orderCode: "26/00777", orderNo: "PO-NEW", contact: "דנה", phone: "050-1", email: "d@x.test", address: "שפרינצק 14", city: "קריית אתא",
    lines: view.items.map((it, i) => ({ orderId: it.orderId, itemCode: `NEW-${i}`, description: `תיאור ${i}`, qty: 2000, unitPrice: "0.4" })),
  };
  const res = must(await api.updateOpenedOrder(edit));
  assert.deepEqual(res.kept, ["777001"], "the job on the floor is named back");
  const after = must(await api.getOpenedOrder("26/00777"));
  assert.equal(after.orderNo, "PO-NEW");
  assert.equal(after.contact, "דנה");
  assert.equal(after.city, "קריית אתא");
  assert.deepEqual(after.items.map((i) => [i.itemCode, i.description, i.qty, i.unitPrice]), [["NEW-0", "תיאור 0", 2000, "0.4"], ["NEW-1", "תיאור 1", 2000, "0.4"]]);
  const rows = await raw(`select job_no, qty_for_wo, gross_qty from orders where order_code = '26/00777' and plant_id = $1 order by job_no`, [p.plantId]);
  assert.deepEqual(rows.map((r: any) => [r.job_no, Number(r.qty_for_wo), Number(r.gross_qty)]), [["777000", 2000, 2200], ["777001", 1000, 1100]], "not on the floor: job qty and gross (10% waste) follow; on the floor: unchanged");
  const wo = await raw(`select qty from work_orders where order_id = $1`, [ids[1]]);
  assert.equal(Number((wo[0] as any).qty), 1000);
  fails(await api.updateOpenedOrder({ ...edit, orderNo: "" }), /חסר מספר הזמנת לקוח/);
  fails(await api.updateOpenedOrder({ ...edit, lines: [{ ...edit.lines[0]!, qty: 0 }] }), /חסרה כמות/);
  fails(await api.updateOpenedOrder({ ...edit, lines: [{ ...edit.lines[0]!, orderId: "other" }] }), /לא בהזמנה/);
});

test("order change rules (user, 15.10 — like SAP / IFS): a line with no follow-up deletes; a line with a job on the floor, a combination or a shipment cancels with a reason; a finished job does neither; the log says old → new", async () => {
  const { canDelete, canCancel, removeBlock, headChanges, lineChanges, addedText, removedText } = await import("@/lib/mes/rules/order-change");
  const f = (woStatus: string, more: Partial<{ combined: boolean; shipped: boolean; cancelled: boolean }> = {}) => ({ woStatus, combined: false, shipped: false, cancelled: false, ...more });
  assert.equal(canDelete(f("")), true, "no job yet");
  assert.equal(canDelete(f("draft")), true, "a draft job goes with it");
  assert.equal(canDelete(f("draft", { combined: true })), false, "in a combination");
  assert.equal(canDelete(f("released")), false);
  assert.equal(canCancel(f("released")), true);
  assert.equal(canCancel(f("held")), true);
  assert.equal(canCancel(f("draft", { shipped: true })), true);
  assert.equal(canCancel(f("")), false, "nothing to keep — delete instead");
  assert.equal(canCancel(f("done")), false);
  assert.match(removeBlock(f("done")), /הסתיימה/);
  assert.equal(canDelete(f("", { cancelled: true })) || canCancel(f("released", { cancelled: true })), false, "already cancelled");
  assert.deepEqual(headChanges({ orderNo: "A", contact: "שמוליק", phone: "", email: "", address: "", city: "" }, { orderNo: "A", contact: "דנה", phone: "050", email: "", address: "", city: "" }), ["איש קשר: שמוליק → דנה", "טלפון: — → 050"]);
  assert.deepEqual(lineChanges({ jobNo: "245454", itemCode: "8Z", description: "דגניה", qty: 20000, unitPrice: "0.35" }, { jobNo: "245454", itemCode: "8Z", description: "דגניה", qty: 25000, unitPrice: "0.4" }), ["245454 · כמות: 20,000 → 25,000", "245454 · מחיר: 0.35 → 0.4"]);
  assert.equal(addedText({ jobNo: "245460", itemCode: "MY1", description: "קופסה", qty: 5000, unitPrice: "", due: "2026-12-01" }), "נוספה שורה 245460 · MY1 קופסה · 5,000 · אספקה 01/12/2026");
  assert.equal(removedText({ jobNo: "245454", itemCode: "8Z", description: "דגניה", qty: 20000, unitPrice: "" }, "cancel", "הלקוח ביטל"), "בוטלה שורה 245454 · 8Z דגניה · 20,000 — הלקוח ביטל");
});

test("change an opened order — lines (user, 15.10): add a line (a new job in the same order), delete a line with no job, a line on the floor cannot be deleted but cancels with a reason (stays, marked; production gets a task; not counted); restore it; every save is a numbered update in the log and on the printout", async () => {
  const p = await newPlant();
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  for (const [i, id] of ids.entries()) {
    await raw(
      `insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
       values ($1, $2, $3, 'PO-L', 888, '26/00888', 'לקוח שורות', $4, 'קופסה', '', 1000, 1, 1000, 1000, '2026-12-01', 'רגיל', 0, 'x', $5, '[]')`,
      [id, p.plantId, `88800${i}`, `L-${i}`, JSON.stringify({ wastePct: "10" })],
    );
  }
  const woId = crypto.randomUUID();
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, '888001', $3, 1000, 1000, 'released', 'x')`, [woId, p.plantId, ids[1]]);
  const head = { orderCode: "26/00888", orderNo: "PO-L", contact: "", phone: "", email: "", address: "", city: "", reason: "" };
  const asKeep = (o: Awaited<ReturnType<typeof api.getOpenedOrder>>) =>
    must(o).items.map((it) => ({ orderId: it.orderId, itemCode: it.itemCode, description: it.description, qty: it.qty, unitPrice: it.unitPrice, action: "keep", cancelReason: "" }));
  const keep = asKeep(await api.getOpenedOrder("26/00888"));
  // אי אפשר למחוק שורה שהפקע שלה ברצפה; ביטול בלי סיבה — לא; שורה חדשה בלי תאריך — לא
  fails(await api.updateOpenedOrder({ ...head, lines: keep.map((l, i) => (i === 1 ? { ...l, action: "delete" } : l)), added: [] }), /אי אפשר למחוק.*לבטל/);
  fails(await api.updateOpenedOrder({ ...head, lines: keep.map((l, i) => (i === 1 ? { ...l, action: "cancel" } : l)), added: [] }), /חסרה סיבת ביטול/);
  fails(await api.updateOpenedOrder({ ...head, lines: keep, added: [{ itemCode: "NEW", description: "", qty: 500, due: "", unitPrice: "" }] }), /חסר תאריך אספקה/);
  // עדכון 1: מחיקת 888000 (אין פקע), ביטול 888001 (ברצפה), הוספת שורה
  const r1 = must(
    await api.updateOpenedOrder({
      ...head,
      reason: "בקשת לקוח במייל",
      lines: keep.map((l, i) => (i === 0 ? { ...l, action: "delete" } : i === 1 ? { ...l, action: "cancel", cancelReason: "הלקוח ביטל את הפריט" } : l)),
      added: [{ itemCode: "NEW-1", description: "קופסה חדשה", qty: 500, due: "2026-12-20", unitPrice: "1.2" }],
    }),
  );
  assert.equal(r1.revision, 1);
  assert.equal(r1.added.length, 1);
  const after = must(await api.getOpenedOrder("26/00888"));
  assert.deepEqual(
    after.items.map((i) => [i.jobNo, i.cancelled, i.status]),
    [
      ["888001", true, "בוטלה"],
      ["888002", false, "עוד לא נפתחה פקע"],
      [r1.added[0], false, "עוד לא נפתחה פקע"],
    ],
  );
  const added = after.items[2]!;
  assert.deepEqual([added.itemCode, added.description, added.qty, added.due, added.unitPrice], ["NEW-1", "קופסה חדשה", 500, "2026-12-20", "1.2"]);
  const newRow = (await raw(`select order_no, internal_no, customer, gross_qty from orders where job_no = $1 and plant_id = $2`, [r1.added[0], p.plantId]))[0] as any;
  assert.deepEqual([newRow.order_no, Number(newRow.internal_no), newRow.customer, Number(newRow.gross_qty)], ["PO-L", 888, "לקוח שורות", 550], "same order, same customer; gross with the order's 10% waste");
  assert.equal(after.qty, 1500, "the cancelled line is not counted");
  assert.equal(after.revision, 1);
  assert.equal(after.history[0]!.reason, "בקשת לקוח במייל");
  assert.ok(after.history[0]!.changes.some((c) => c.startsWith("נמחקה שורה 888000")));
  assert.ok(after.history[0]!.changes.some((c) => c.startsWith("בוטלה שורה 888001") && c.endsWith("הלקוח ביטל את הפריט")));
  assert.ok(after.history[0]!.changes.some((c) => c.startsWith(`נוספה שורה ${r1.added[0]}`)));
  // משימת "חסר מחיר" של ההזמנה (CTO 24.11) נבדקת ב־order-price-alert.test.ts; כאן — משימת הביטול לייצור
  const tasks = (await raw(`select title, assignee_role, work_order_id from tasks where plant_id = $1 and kind not in ('order_price', 'order_price_sent')`, [p.plantId])) as any[];
  assert.deepEqual(
    tasks.map((t) => [t.title, t.assignee_role, t.work_order_id]),
    [["שורה בוטלה בהזמנה 26/00888 — פקע 888001", "production", woId]],
  );
  assert.equal(((await raw(`select status from work_orders where id = $1`, [woId]))[0] as any).status, "released", "the job itself is not stopped from here");
  // המסמך: עדכון 1, השורה המבוטלת מסומנת
  const doc = must(await api.getOrderConfirmation("26/00888"));
  assert.equal(doc.revision, 1);
  assert.deepEqual(
    doc.lines.map((l) => [l.jobNo, l.cancelled]),
    [
      ["888001", true],
      ["888002", false],
      [r1.added[0], false],
    ],
  );
  // שמירה בלי שינוי — לא עדכון; החזרת השורה שבוטלה — עדכון 2
  const keep2 = asKeep(await api.getOpenedOrder("26/00888"));
  assert.equal(must(await api.updateOpenedOrder({ ...head, lines: keep2, added: [] })).revision, 0, "nothing changed — no update");
  const r2 = must(await api.updateOpenedOrder({ ...head, lines: keep2.map((l, i) => (i === 0 ? { ...l, action: "restore" } : l)), added: [] }));
  assert.equal(r2.revision, 2);
  assert.equal(must(await api.getOpenedOrder("26/00888")).items[0]!.cancelled, false);
  // מחיקת כל השורות שאין להן פקע; השורה האחרונה (ברצפה) לא נמחקת
  const keep3 = asKeep(await api.getOpenedOrder("26/00888"));
  must(await api.updateOpenedOrder({ ...head, lines: keep3.map((l, i) => (i === 0 ? l : { ...l, action: "delete" })), added: [] }));
  assert.deepEqual(must(await api.getOpenedOrder("26/00888")).items.map((i) => i.jobNo), ["888001"]);
  // יומן הביטולים (בעלים 18.11, 192289: "ביטול הזמנה צריך להיות מתועד!"): מחיקה, ביטול והחזרה בחלון ההזמנה — מי ולמה, גם של שורה שנמחקה
  const log = (await raw(`select job_no, action, reason, by_name <> '' as named from order_cancellations where plant_id = $1 order by at, job_no, action`, [p.plantId])) as { job_no: string; action: string; reason: string; named: boolean }[];
  assert.deepEqual(
    log.map((l) => [l.job_no, l.action, l.reason, l.named]),
    [
      ["888000", "cancel", "נמחקה מהזמנה 26/00888", true],
      ["888001", "cancel", "הלקוח ביטל את הפריט", true],
      ["888001", "restore", "הוחזרה בחלון ההזמנה 26/00888", true],
      ["888002", "cancel", "נמחקה מהזמנה 26/00888", true],
      [r1.added[0], "cancel", "נמחקה מהזמנה 26/00888", true],
    ],
  );
});

test("cancel a whole order (owner 7.12, 26/00215: 'can't delete the order, no button'): a reason is required; a line with no job is cancelled and its draft job dropped; a job on the floor is cancelled too, not stopped, and production gets the task; the order stays cancelled in the book and the history; nothing is queued to Hashavshevet", async () => {
  const p = await newPlant();
  const mk = async (code: string, n: number, jobNo: string, spec: object = {}) => {
    const id = crypto.randomUUID();
    await raw(
      `insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
       values ($1, $2, $3, 'PO-C', $4, $5, 'שי שקדיה', 'X3769', 'מזוודה 9 חורים', '', 10000, 1, 10000, 10000, '2026-12-28', 'רגיל', 0, 'x', $6, '[]')`,
      [id, p.plantId, jobNo, n, code, JSON.stringify({ unitPrice: "3.6", ...spec })],
    );
    return id;
  };
  const hashRows = async () => Number(((await raw(`select count(*)::int as n from hash_sync where plant_id = $1`, [p.plantId]))[0] as any).n);
  const hashBefore = await hashRows();
  // 1) one line, no job; the customer card is marked "will be opened in Hashavshevet"
  const one = await mk("26/00215", 215, "1003693", { hashCard: "open" });
  const draftWo = crypto.randomUUID();
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, 'D1003693', $3, 10000, 10000, 'draft', 'x')`, [draftWo, p.plantId, one]);
  fails(await api.cancelOpenedOrder({ orderCode: "26/00215", reason: "   " }), /סיבת ביטול/);
  const done = must(await api.cancelOpenedOrder({ orderCode: "26/00215", reason: "שם לקוח שגוי" }));
  assert.deepEqual([done.revision, done.cancelled, done.withTask], [1, 1, 0]);
  const view = must(await api.getOpenedOrder("26/00215"));
  assert.equal(view.cancelled, true, "the order is cancelled, not deleted");
  assert.deepEqual(view.items.map((i) => [i.jobNo, i.cancelled, i.status]), [["1003693", true, "בוטלה"]]);
  assert.equal(view.qty, 0);
  assert.match(view.history[0]!.reason, /שם לקוח שגוי/);
  assert.ok(view.history[0]!.changes.some((c) => c.startsWith("בוטלה שורה 1003693") && c.endsWith("שם לקוח שגוי")));
  assert.equal(Number(((await raw(`select count(*)::int as n from work_orders where order_id = $1`, [one]))[0] as any).n), 0, "the draft job is dropped");
  assert.equal(((await raw(`select cancel_reason, cancelled_by_name <> '' as named from orders where id = $1`, [one]))[0] as any).cancel_reason, "שם לקוח שגוי");
  assert.equal(Number(((await raw(`select count(*)::int as n from order_cancellations where order_id = $1 and action = 'cancel' and reason = 'שם לקוח שגוי'`, [one]))[0] as any).n), 1, "logged");
  assert.equal(await hashRows(), hashBefore, "nothing queued to Hashavshevet");
  assert.equal(Number(((await raw(`select count(*)::int as n from delivery_lines where order_id = $1`, [one]))[0] as any).n), 0);
  assert.equal(must(await api.listOpenedOrders({ q: "26/00215", from: "", to: "", page: 1 })).rows[0]!.cancelled, true, "the book row says cancelled");
  fails(await api.cancelOpenedOrder({ orderCode: "26/00215", reason: "שוב" }), /כבר בוטלה/);
  assert.equal(await hashRows(), hashBefore);

  // 2) a job on the floor: cancelled with the reason, the job is NOT touched, production gets the task; the line with no job is cancelled too
  const a = await mk("26/00216", 216, "1003700");
  await mk("26/00216", 216, "1003701");
  const wo = crypto.randomUUID();
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, '1003700', $3, 10000, 10000, 'released', 'x')`, [wo, p.plantId, a]);
  const two = must(await api.cancelOpenedOrder({ orderCode: "26/00216", reason: "הלקוח ביטל" }));
  assert.deepEqual([two.cancelled, two.withTask], [2, 1]);
  assert.equal(((await raw(`select status, qty from work_orders where id = $1`, [wo]))[0] as any).status, "released", "a released job is never edited");
  const tasks = (await raw(`select title, assignee_role, work_order_id from tasks where plant_id = $1 and work_order_id is not null`, [p.plantId])) as any[];
  assert.deepEqual(tasks.map((t) => [t.title, t.assignee_role, t.work_order_id]), [["ההזמנה 26/00216 בוטלה — פקע 1003700", "production", wo]]);
  assert.equal(must(await api.getOpenedOrder("26/00216")).cancelled, true);
  assert.equal(await hashRows(), hashBefore);

  // 3) all or nothing: a finished job blocks the whole cancel, and nothing changes
  const d = await mk("26/00217", 217, "1003710");
  await mk("26/00217", 217, "1003711");
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, '1003710', $3, 10000, 10000, 'done', 'x')`, [crypto.randomUUID(), p.plantId, d]);
  fails(await api.cancelOpenedOrder({ orderCode: "26/00217", reason: "ביטול" }), /הסתיימה/);
  assert.equal(must(await api.getOpenedOrder("26/00217")).items.filter((i) => i.cancelled).length, 0, "nothing was cancelled");
  // the old per-line rule is unchanged: deleting every line in the edit window still stops (the screen now points to the cancel button)
  const lines = must(await api.getOpenedOrder("26/00217")).items.map((it) => ({ orderId: it.orderId, itemCode: it.itemCode, description: it.description, qty: it.qty, unitPrice: it.unitPrice, action: "delete", cancelReason: "" }));
  fails(await api.updateOpenedOrder({ orderCode: "26/00217", orderNo: "PO-C", contact: "", phone: "", email: "", address: "", city: "", reason: "", lines, added: [] }), /אי אפשר למחוק/);
});

const NEW_ORDER = { dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, registerCustomer: true };
const lineOf = (itemCode: string, details: string, qty = 5000) => ({ itemCode, description: "מארז עוגיות", details, qty, unitPrice: "1.4", due: "" });
const EDIT_HEAD = { contact: "", phone: "", email: "", address: "", city: "" };

test("line details (owner 2.11: 'חסרה עמודת פרטים'): what is typed on the order form reaches the job, the order window and the printed order; two sides carry it; changing it is in the log", async () => {
  const p = await newPlant();
  const made = must(await api.createPurchaseOrder({ ...NEW_ORDER, customer: "לקוח פרטים", orderNo: "PO-D1", lines: [lineOf("DET-1", "טעם וניל"), lineOf("DET-2", "")] }));
  const [one, two] = made.jobNos as [string, string];
  const row = must(await api.listOpenOrders()).find((r) => r.jobNo === one)!;
  assert.equal(row.lot, "טעם וניל", "the worker's details on the job");
  let view = must(await api.getOpenedOrder(made.orderCode));
  assert.deepEqual(view.items.map((i) => [i.jobNo, i.details]), [[one, "טעם וניל"], [two, ""]]);
  assert.match(must(await api.getOrderConfirmation(made.orderCode)).lines[0]!.details, /טעם וניל/);
  // שינוי: הפרטים נשמרים ונרשמים ביומן
  const edit = {
    ...EDIT_HEAD, orderCode: made.orderCode, orderNo: "PO-D1", reason: "",
    lines: view.items.map((i) => ({ orderId: i.orderId, itemCode: i.itemCode, description: i.description, details: i.details, qty: i.qty, unitPrice: i.unitPrice, action: "keep", cancelReason: "" })),
    added: [],
  };
  must(await api.updateOpenedOrder({ ...edit, lines: edit.lines.map((l, i) => (i === 1 ? { ...l, details: "טעם שוקולד" } : l)) }));
  view = must(await api.getOpenedOrder(made.orderCode));
  assert.equal(view.items[1]!.details, "טעם שוקולד");
  assert.ok(view.history[0]!.changes.includes(`${two} · פרטים: — → טעם שוקולד`), "in the log");
  // חלון ישן שנשאר פתוח לא שולח פרטים: הם לא נמחקים
  must(await api.updateOpenedOrder({ ...edit, lines: edit.lines.map(({ details: _d, ...l }, i) => (i === 0 ? { ...l, description: "מארז אחר" } : l)) }));
  assert.equal(must(await api.getOpenedOrder(made.orderCode)).items[0]!.details, "טעם וניל");
  // דו צדדי: גם צד ב׳ מראה את הפרטים
  const both = must(await api.createPurchaseOrder({ ...NEW_ORDER, customer: "לקוח פרטים", orderNo: "PO-D2", jobType: "דו צדדי", lines: [lineOf("DET-3", "סניף חיפה")] }));
  const orderId = must(await api.listOpenOrders()).find((r) => r.jobNo === both.jobNos[0])!.id;
  const wo = must(await api.advanceOrder({ orderId, qty: 5000, gross: 5000, jobType: "דו צדדי" }));
  must(await api.saveRoute({ woId: wo.id, centers: ["paper", "print", "die", "glue"] }));
  const side = (await raw(`select lot from orders where plant_id = $1 and job_no = $2`, [p.plantId, `${both.jobNos[0]}D`]))[0] as { lot: string };
  assert.equal(side.lot, "סניף חיפה");
});

test("a cancelled line comes back (owner 2.11: 'להחזיר אותה ולהוסיף שורה נוספת ולהוסיף פרטים לשתי השורות'): in the order window one save restores it with its changes and adds a line with its own details; on the open screen a recent list brings it back; the home count skips cancelled lines", async () => {
  const p = await newPlant();
  const made = must(await api.createPurchaseOrder({ ...NEW_ORDER, customer: "לקוח ביטול", orderNo: "PO-C1", lines: [lineOf("BAK-1", "גרסה א"), lineOf("BAK-2", "", 1)] }));
  const [one, two] = made.jobNos as [string, string];
  const openRow = async (job: string) => must(await api.listOpenOrders()).find((r) => r.jobNo === job);
  const toOpen = async () => must(await api.roleHome()).flatMap((s) => s.stats).find((t) => t.label === "ממתינות לפתיחה")?.value;
  const waiting = (await toOpen())!;
  const id = (await openRow(one))!.id;
  must(await api.deleteOpenOrders({ ids: [id], reason: "חסר חבק" }));
  assert.equal(await openRow(one), undefined, "off the open screen");
  assert.equal(await toOpen(), waiting - 1, "a cancelled line does not wait for opening");
  assert.deepEqual(must(await api.listCancelledOpen()).map((c) => [c.jobNo, c.orderCode, c.reason]), [[one, made.orderCode, "חסר חבק"]]);

  // חלון ההזמנה: החזרה, פרטים, כמות ושורה חדשה בשמירה אחת
  let view = must(await api.getOpenedOrder(made.orderCode));
  const res = must(await api.updateOpenedOrder({
    ...EDIT_HEAD, orderCode: made.orderCode, orderNo: "PO-C1", reason: "נוסף חבק",
    lines: view.items.map((i) => ({ orderId: i.orderId, itemCode: i.itemCode, description: i.description, details: i.jobNo === one ? "גרסה ב" : i.details, qty: i.jobNo === one ? 6000 : i.qty, unitPrice: i.jobNo === one ? "1.5" : i.unitPrice, action: i.jobNo === one ? "restore" : "keep", cancelReason: "" })),
    added: [{ itemCode: "BAK-3", description: "חבק", details: "חבק זהב", qty: 5000, due: "2026-12-20", unitPrice: "0.2" }],
  }));
  assert.deepEqual(res.restored, [one]);
  view = must(await api.getOpenedOrder(made.orderCode));
  const back = view.items.find((i) => i.jobNo === one)!;
  assert.deepEqual([back.cancelled, back.details, back.qty, back.unitPrice], [false, "גרסה ב", 6000, "1.5"], "restored with its changes in the same save");
  assert.equal(view.items.find((i) => i.jobNo === res.added[0])!.details, "חבק זהב", "the new line has its own details, not its neighbour's");
  const row = (await openRow(one))!;
  assert.deepEqual([row.lot, row.qtyOrdered], ["גרסה ב", 6000], "back on the open screen with the changes");
  assert.equal(must(await api.listCancelledOpen()).length, 0);
  const log = view.history[0]!.changes;
  for (const text of [/^שורה הוחזרה/, new RegExp(`^${one} · פרטים: גרסה א → גרסה ב`), new RegExp(`^${one} · כמות`), /^נוספה שורה .*חבק זהב/]) assert.ok(log.some((c) => text.test(c)), String(text));
  // בלי לשלוח כמות: שורה מוחזרת נבדקת כמו כל שורה
  must(await api.deleteOpenOrders({ ids: [row.id], reason: "שוב" }));
  view = must(await api.getOpenedOrder(made.orderCode));
  fails(await api.updateOpenedOrder({ ...EDIT_HEAD, orderCode: made.orderCode, orderNo: "PO-C1", reason: "", lines: view.items.filter((i) => i.jobNo === one).map((i) => ({ orderId: i.orderId, itemCode: i.itemCode, description: i.description, details: i.details, qty: 0, unitPrice: i.unitPrice, action: "restore", cancelReason: "" })), added: [] }), /חסרה כמות/);

  // מהרשימה במסך הפתיחה: חוזרת בלחיצה, ויש עדכון בהיסטוריה
  const before = must(await api.getOpenedOrder(made.orderCode)).revision;
  must(await api.restoreOpenOrders({ ids: [row.id] }));
  assert.ok(await openRow(one), "back on the open screen");
  assert.equal(must(await api.listCancelledOpen()).length, 0);
  const after = must(await api.getOpenedOrder(made.orderCode));
  assert.equal(after.revision, before + 1);
  assert.ok(after.history[0]!.changes.some((c) => c.startsWith("שורה הוחזרה")));
  fails(await api.restoreOpenOrders({ ids: [row.id] }), /לא בוטלה/);
  // שורה שבוטלה כשהפקע שלה ברצפה לא ברשימה: שם מחליט מנהל הייצור
  const floorId = (await openRow(two))!.id;
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, $3, $4, 1, 1, 'released', 'x')`, [crypto.randomUUID(), p.plantId, two, floorId]);
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'הלקוח ביטל' where id = $1`, [floorId]);
  assert.equal(must(await api.listCancelledOpen()).length, 0);
});

test("QA N2 (26/00265, live): side B is the back of the same product, not a line the customer pays for — the order confirmation and the order book's quantity leave it out", async () => {
  await newPlant();
  const made = must(await api.createPurchaseOrder({ ...NEW_ORDER, customer: "לקוח דו צדדי", orderNo: "PO-N2", jobType: "דו צדדי", lines: [lineOf("N2-A", "", 2000), { ...lineOf("N2-B", "", 4000), unitPrice: "0.25" }] }));
  const [first] = made.jobNos as [string, string];
  const orderId = must(await api.listOpenOrders()).find((r) => r.jobNo === first)!.id;
  const wo = must(await api.advanceOrder({ orderId, qty: 2000, gross: 2000, jobType: "דו צדדי" }));
  must(await api.saveRoute({ woId: wo.id, centers: ["paper", "print", "die", "glue"] }));
  const view = must(await api.getOpenedOrder(made.orderCode));
  assert.ok(view.items.some((i) => i.jobNo === `${first}D`), "side B is a row of the order (the job card and the window show it)");

  const doc = must(await api.getOrderConfirmation(made.orderCode));
  assert.deepEqual(doc.lines.map((l) => l.itemCode), ["N2-A", "N2-B"], "no side B line on the customer's confirmation");
  const total = doc.lines.reduce((sum, l) => sum + l.qty * Number(l.unitPrice), 0);
  assert.equal(total, 2000 * 1.4 + 4000 * 0.25, "the total counts each product once");

  assert.equal(view.qty, 6000, "the order window's quantity: 2,000 + 4,000, not 8,000");
  const row = must(await api.listOpenedOrders({ q: made.orderCode, page: 1, from: "", to: "" })).rows.find((r) => r.orderCode === made.orderCode)!;
  assert.equal(row.qty, 6000, "the order book's quantity too");
});

test("change order: deleting the only line and adding a new one in the same save replaces it (it failed with 'ההזמנה לא נמצאה': the new line read its details from the line being deleted)", async () => {
  await newPlant();
  const made = must(await api.createPurchaseOrder({ ...NEW_ORDER, customer: "לקוח החלפה", orderNo: "PO-SWAP", spec: { wastePct: "10" }, lines: [lineOf("SWAP-OLD", "")] }));
  const view = must(await api.getOpenedOrder(made.orderCode));
  assert.equal(view.items.length, 1);
  const only = view.items[0]!;
  const res = must(
    await api.updateOpenedOrder({
      ...EDIT_HEAD, orderCode: made.orderCode, orderNo: "PO-SWAP", reason: "הלקוח החליף פריט",
      lines: [{ orderId: only.orderId, itemCode: only.itemCode, description: only.description, details: only.details, qty: only.qty, unitPrice: only.unitPrice, action: "delete", cancelReason: "" }],
      added: [{ itemCode: "SWAP-NEW", description: "מארז חדש", details: "", qty: 3000, due: "2026-12-20", unitPrice: "1.1" }],
    }),
  );
  assert.equal(res.added.length, 1, "the new line got a job number");
  const after = must(await api.getOpenedOrder(made.orderCode));
  assert.deepEqual(after.items.map((i) => [i.itemCode, i.qty, i.unitPrice]), [["SWAP-NEW", 3000, "1.1"]], "only the new line is left");
  assert.equal(after.customer, "לקוח החלפה", "same customer and order");
  assert.equal(after.orderNo, "PO-SWAP");
  const gross = (await raw(`select gross_qty from orders where order_code = $1 and item_code = 'SWAP-NEW'`, [made.orderCode]))[0] as { gross_qty: number };
  assert.equal(Number(gross.gross_qty), 3300, "the order's waste (10%) still applies to the new line");
});
