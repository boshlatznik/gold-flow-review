// מספר הזמנת לקוח שכבר נקלט (בעלים 11.11.2026, 660409): "בסיום הקלדת מספר הזמנת לקוח (ומעבר לשדה הבא) המערכת תתריע אם ההזמנה קלוטה"
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, control } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { orderNoKey, orderNoNotice, groupOrderNoMatches, type OrderNoCheck } from "@/lib/mes/rules/order-no-match";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function newPlant(name = "מפעל בדיקת מספר") {
  const uid = `pn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל הזמנות", `${uid}@t.test`]);
  asUser(uid);
  return { uid, ...must(await api.bootstrap({ plantName: name })) };
}

const NEW_ORDER = { dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, registerCustomer: true };
const lineOf = (itemCode: string, qty = 5000) => ({ itemCode, description: "מארז", details: "", qty, unitPrice: "1", due: "" });

test("the comparison key: spaces, case, a PO- style prefix and leading zeros do not matter; a real letter does", () => {
  for (const typed of ["660409", " 660409 ", "PO-660409", "po 660409", "P.O. 660409", "PO#660409", "PO: 0660409", "הזמנה 660409", "מס׳ 660409", "#660409", "660-409"]) {
    assert.equal(orderNoKey(typed), "660409", typed);
  }
  assert.equal(orderNoKey("PO260000083"), "260000083");
  assert.equal(orderNoKey("s072867"), "S072867");
  assert.equal(orderNoKey("POLY-55"), "POLY55", "POLY is a word, not the PO prefix");
  assert.notEqual(orderNoKey("660409A"), orderNoKey("660409"));
  assert.equal(orderNoKey("PO-12"), "", "too short to compare");
  assert.equal(orderNoKey(""), "");
});

test("the words: one order of the same customer; several (split / repeat) in a calm tone; another customer = probably a coincidence; only a draft", () => {
  const row = (orderCode: string, orderNo: string, customer: string, jobNo: string, openedAt = "2026-11-03 10:00:00+00") =>
    ({ orderCode, orderNo, customer, openedAt, jobNo, aux: false, cancelled: false, archived: false });
  const orders = groupOrderNoMatches("660409", [row("26/00012", "660409", "לקוח ב", "192001"), row("26/00012", "660409", "לקוח ב", "192002"), row("26/00013", "PO 1234", "לקוח ב", "192003")]);
  assert.deepEqual(orders.map((o) => [o.orderCode, o.jobNos]), [["26/00012", ["192001", "192002"]]], "two lines of one order are one order");
  const one: OrderNoCheck = { orderNo: "660409", orders, drafts: [] };
  const n1 = orderNoNotice(one, "לקוח ב")!;
  assert.equal(n1.tone, "warn");
  assert.match(n1.title, /הזמנה 660409 של לקוח ב כבר נקלטה/);
  assert.match(n1.hint, /לאותו לקוח לא תעבור בשמירה/, "the exact number is still refused on save, and it is said");

  const spelled = orderNoNotice({ orderNo: "660409", orders: groupOrderNoMatches("660409", [row("26/00012", "PO-660409", "לקוח ב", "192001")]), drafts: [] }, "")!;
  assert.match(spelled.title, /נכתב PO-660409/);
  assert.doesNotMatch(spelled.hint, /לא תעבור/, "another spelling saves; the owner decides");

  const split = orderNoNotice({ orderNo: "660409", orders: groupOrderNoMatches("660409", [row("26/00012", "660409", "לקוח ב", "192001"), row("26/00020", "PO 660409", "לקוח ב", "192050", "2026-11-05 10:00:00+00")]), drafts: [] }, "לקוח ב")!;
  assert.equal(orderNoKey("660409-2") === orderNoKey("660409"), false, "the suffix the hint offers really makes it another number");
  assert.match(split.title, /ב־2 הזמנות של לקוח ב/);
  assert.match(split.hint, /בחלקים או בהזמנה חוזרת/);

  const other = orderNoNotice({ orderNo: "660409", orders: groupOrderNoMatches("660409", [row("26/00012", "660409", "לקוח ב", "192001")]), drafts: [] }, "שיק")!;
  assert.equal(other.tone, "info");
  assert.match(other.title, /אצל לקוח אחר \(לקוח ב\)/);

  const draft = orderNoNotice({ orderNo: "660409", orders: [], drafts: [{ id: "d", title: "לקוח ב · 660409", customer: "לקוח ב", orderNo: "660409", updatedAt: "", by: "עדי" }] }, "")!;
  assert.equal(draft.tone, "info");
  assert.match(draft.title, /טיוטה פתוחה/);
  assert.equal(orderNoNotice({ orderNo: "660409", orders: [], drafts: [] }, ""), null);
});

test("on leaving the field: an order already opened with that number is found (also written PO-), with its internal number, customer, date and jobs; drafts too, not the one open now", async () => {
  await newPlant();
  const made = must(await api.createPurchaseOrder({ ...NEW_ORDER, customer: "לקוח ב", orderNo: "PO-660409", lines: [lineOf("PN-1"), lineOf("PN-2")] }));
  const draft = must(await api.saveOrderDraft({ id: "", title: "שיק · 660409", customer: "שיק", orderNo: "660409", lines: 1, data: JSON.stringify({ v: 1 }) }));
  const mine = must(await api.saveOrderDraft({ id: "", title: "פתוחה עכשיו", customer: "לקוח ב", orderNo: "660409", lines: 1, data: JSON.stringify({ v: 1 }) }));

  const found = must(await api.checkOrderNo({ orderNo: " 660409 ", draftId: mine.id }));
  assert.equal(found.orders.length, 1, "one order, two lines");
  const hit = found.orders[0]!;
  assert.equal(hit.orderCode, made.orderCode, "the internal order number");
  assert.equal(hit.customer, "לקוח ב");
  assert.equal(hit.orderNo, "PO-660409");
  assert.deepEqual(hit.jobNos, [...made.jobNos].sort());
  assert.ok(hit.openedAt, "the date it was opened");
  assert.deepEqual(found.drafts.map((d) => d.id), [draft.id], "the other draft, not the one open now");

  assert.deepEqual(must(await api.checkOrderNo({ orderNo: "660410", draftId: "" })).orders, [], "another number");
  assert.deepEqual(must(await api.checkOrderNo({ orderNo: "12", draftId: "" })), { orderNo: "12", orders: [], drafts: [] }, "too short: not checked");
});

test("owner 12.11 'רק אצל אותו לקוח': the exact same number is refused on save only for the same customer; another customer saves, and the notice says so", async () => {
  await newPlant("מפעל חסימה לפי לקוח");
  must(await api.createPurchaseOrder({ ...NEW_ORDER, customer: "לקוח ב", orderNo: "660500", lines: [lineOf("PN-1")] }));

  const sameCustomer = await api.createPurchaseOrder({ ...NEW_ORDER, customer: "לקוח ב", orderNo: "660500", lines: [lineOf("PN-2")] });
  assert.equal(sameCustomer.ok, false, "same customer, same number: refused as before");
  assert.match((sameCustomer as { error: string }).error, /הזמנה 660500 כבר קלוטה/);

  const other = await api.createPurchaseOrder({ ...NEW_ORDER, customer: "שיק אריזות", orderNo: "660500", lines: [lineOf("PN-3")] });
  assert.equal(other.ok, true, `another customer, same number: saves (${(other as { error?: string }).error ?? ""})`);

  const found = must(await api.checkOrderNo({ orderNo: "660500", draftId: "" }));
  assert.equal(found.orders.length, 2, "both are still shown in the notice");
  const forThird = orderNoNotice(found, "לקוח שלישי")!;
  assert.equal(forThird.tone, "info");
  assert.doesNotMatch(forThird.hint, /לא תעבור/, "a third customer is not told it will be refused");
  const forCustb = orderNoNotice(found, "לקוח ב")!;
  assert.equal(forCustb.tone, "warn");
  assert.match(forCustb.hint, /לאותו לקוח לא תעבור בשמירה/);
});

test("QA N1 (double click on save in the Hashavshevet window, 26/00265 + 26/00266): two saves of the same customer + PO at the same moment open ONE order; the other is refused as already in, and takes no order or job number", async () => {
  const { plantId } = await newPlant("מפעל לחיצה כפולה");
  const counters = async () => (await raw(`select next_order, next_job from plant_counters where plant_id = $1`, [plantId]))[0] as { next_order: number; next_job: number } | undefined;
  const send = () => api.createPurchaseOrder({ ...NEW_ORDER, customer: "לקוח ב", orderNo: "QA-1312-01", lines: [lineOf("DBL-1"), lineOf("DBL-2", 2000)] });
  // the second click is sent the moment the first save has checked "already in" and found nothing (the live race, two requests on two
  // servers): the first save waits right there until the second one is done
  let second: ReturnType<typeof send> | null = null;
  control.onRows = (text: string, rows: unknown[]) => {
    if (second || rows.length || !/o\.order_no = \$\d/.test(text) || !/cancelled_at is null/.test(text)) return;
    second = send();
    return second;
  };
  const a = await send().finally(() => (control.onRows = null));
  assert.ok(second, "the second save was sent during the first");
  const b = await second!;
  const ok = [a, b].filter((r) => r.ok);
  const refused = [a, b].filter((r) => !r.ok) as { ok: false; error: string }[];
  const rows = (await raw(`select distinct order_code from orders where plant_id = $1 and order_no = 'QA-1312-01'`, [plantId])) as { order_code: string }[];
  assert.equal(rows.length, 1, `one order, not ${rows.map((r) => r.order_code).join(" + ")}`);
  assert.equal(ok.length, 1, "exactly one save succeeded");
  assert.equal(refused.length, 1, "the other save was refused");
  assert.match(refused[0]!.error, /הזמנה QA-1312-01 כבר קלוטה/, "with the existing 'already in' message");
  const made = (ok[0] as { ok: true; data: { orderCode: string; jobNos: string[] } }).data;
  const after = await counters();
  assert.equal(Number(after?.next_job), Number(made.jobNos.at(-1)) + 1, "the refused save gave back its job numbers (no gap)");
  assert.equal(Number(after?.next_order), Number(made.orderCode.split("/")[1]) + 1, "and its order number");
  // another customer with the same PO at the same moment still saves (owner 12.11: only the same customer is refused)
  const [c, d] = await Promise.all([
    api.createPurchaseOrder({ ...NEW_ORDER, customer: "שיק אריזות", orderNo: "QA-1312-02", lines: [lineOf("DBL-3")] }),
    api.createPurchaseOrder({ ...NEW_ORDER, customer: "לקוח ב", orderNo: "QA-1312-02", lines: [lineOf("DBL-4")] }),
  ]);
  assert.equal(c.ok && d.ok, true, "two customers, one PO: both save");
});
