// הזמנה ישראלית סרוקה (לקוח י, רכישה 1855): לקוח לפי ח.פ., שלוש עבודות, מק״ט מתוך הפרטים, כל הוראה לתחנה או לאישור.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyScan } from "@/lib/mes/scan-read";
import { checkTotals, jobCodeFrom } from "@/lib/mes/il-order";
import { completeParty, isPartnership } from "@/lib/mes/company-lookup";
import { draftStationNotes, unassignedInstructions } from "@/lib/mes/note-ai";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

// מה שהקריאה מהתמונה מחזירה למסמך הזה (העמודות לפי מיקום, הפרטים שורה בשורה). המק״ט נקרא בטעות כשם המוצר
const DETAILS1 = [
  "שם עבודה: מקט PK-DLLGBOX",
  "גודל: מותאם אישית | 57 ס\"מ/70 מ\"מ | צורני",
  "פרטי הדפסה:",
  "הדפסה: צד אחד | צבעוני | 4 צבעים CMYK",
  "מדיה: כרומו | 225 גר' | לבן",
  "גימור:",
  "למינציה: צד אחד | מט",
  "הצמדה: קרטון איפלוט | 3 מ\"מ | לבן",
  "ריצת שטנץ - מבלט קיים",
  "מבלט 158148",
  "מסופק פרוס ללא קיפול והקמה",
].join("\n");
const DETAILS2 = ["PK-DLSMBO מקט :שם עבודה", "34.5/34.5 מס", "קרטון איפלוט לבן ללא הדפסה", "גימור:", "ריצת שטנץ", "מבלט 159018", "מסופק פרוס ללא קיפול והקמה"].join("\n");
const DETAILS3 = ["שם עבודה: מקט PK-DLLABOX", "34.5/46 מס", "קרטון איפלוט לבן ללא הדפסה", "ריצת שטנץ", "מבלט חדש 183640", "מסופק שטוח ללא קיפול"].join("\n");
const reply = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    text: "",
    customer: "לקוח י",
    taxId: "519000145",
    orderNo: "1855",
    reference: "WT-2103956",
    openedOn: "04/10/2026",
    subtotal: "5200.00",
    vat: "936.00",
    total: "6136.00",
    lines: [
      { itemCode: "קרטונים / מארזים", productName: "קרטונים / מארזים", details: DETAILS1, qty: "500", unitPrice: "6.8", lineTotal: "3400.00" },
      { itemCode: "", productName: "קרטונים / מארזים", details: DETAILS2, qty: "1000", unitPrice: "1.2", lineTotal: "1200.00" },
      { itemCode: "PK-DLLABOX", productName: "קרטונים / מארזים", details: DETAILS3, qty: "500", unitPrice: "1.2", lineTotal: "600.00" },
    ],
    ...over,
  });

test("Israeli scan: three jobs, codes from the details, purchase no. vs linked order, totals with 18% VAT, not foreign", () => {
  assert.equal(jobCodeFrom(DETAILS1), "PK-DLLGBOX");
  assert.equal(jobCodeFrom(DETAILS2), "PK-DLSMBO", "code before the word, as scanned right to left");
  const order = applyScan(reply())!;
  assert.equal(order.lines.length, 3);
  assert.deepEqual(order.lines.map((l) => l.itemCode), ["PK-DLLGBOX", "PK-DLSMBO", "PK-DLLABOX"]);
  assert.ok(order.lines.every((l) => l.description === "קרטונים / מארזים"), "product name, not the code");
  assert.deepEqual(order.lines.map((l) => [l.qty, l.unitPrice]), [["500", "6.8"], ["1000", "1.2"], ["500", "1.2"]]);
  assert.equal(order.orderNo, "1855");
  assert.equal(order.reference, "WT-2103956");
  assert.equal(order.openedOn, "2026-10-04");
  assert.equal(order.taxId, "519000145");
  assert.ok(!order.foreign, "Israeli order: VAT kept, not the custr rule");
  assert.deepEqual(order.layoutNotes, [], "5,200 + 936 = 6,136, every line adds up");
  // ח.פ. שלנו (הנמען) לא נלקח
  assert.equal(applyScan(reply({ taxId: "519000038" }))!.taxId, "");
  // סכום שלא מתאים — מסומן, לא מתוקן בשקט
  assert.equal(checkTotals(order.lines.map((l, i) => ({ ...l, lineTotal: ["3400", "1200", "700"][i]! })), { subtotal: "5200", vat: "936", total: "6136" }).length, 1);
  assert.match(checkTotals([], { subtotal: "5200", vat: "900", total: "6100" })[0] ?? "", /18%/);
});

test("Israeli scan: every instruction goes to a station or stays flagged; existing and new die are not merged", () => {
  const by = (details: string) => {
    const map: Record<string, string[]> = {};
    for (const n of draftStationNotes(details)) (map[n.centerId] ??= []).push(n.text);
    return map;
  };
  const one = by(DETAILS1);
  assert.deepEqual(one.print, ["הדפסה: צד אחד | צבעוני | 4 צבעים CMYK"]);
  assert.deepEqual(one.paper, ["מדיה: כרומו | 225 גר' | לבן"], "media is paper, not printing");
  assert.deepEqual(one.pack, ["מסופק פרוס ללא קיפול והקמה"], "how it is supplied is a packing instruction");
  assert.deepEqual(one.lam, ["למינציה: צד אחד | מט"]);
  assert.deepEqual(one.mount, ["הצמדה: קרטון איפלוט | 3 מ\"מ | לבן"]);
  assert.deepEqual(one.die, ["ריצת שטנץ - מבלט קיים", "מבלט 158148"]);
  assert.ok(!JSON.stringify(one).includes("PK-DLLGBOX"), "the job-name line is the item code, not an instruction");
  assert.deepEqual(unassignedInstructions(DETAILS1), ["גודל: מותאם אישית | 57 ס\"מ/70 מ\"מ | צורני"]);
  // אותה עבודה כשהקריאה הדביקה שורות: אותה חלוקה לתחנות
  const glued = DETAILS1.replace("פרטי הדפסה:\nהדפסה: צד אחד | צבעוני | 4 צבעים CMYK\nמדיה:", "פרטי הדפסה: הדפסה: צד אחד | צבעוני | 4 צבעים CMYK | מדיה:").replace("גימור:\nלמינציה:", "גימור: למינציה:");
  assert.notEqual(glued, DETAILS1);
  assert.deepEqual(by(glued), one);

  // לקוח א 660078: ציפוי פוליפרופילן ללמינציה, שעווה סלקטיבית UV ל־UV
  const lam = by("מבלט מס׳: SB72196-828X484-8\nמט פוליפרופילן ציפוי");
  assert.deepEqual(lam.lam, ["מט פוליפרופילן ציפוי"]);
  assert.ok(!lam.uv);
  const uv = by("שעוות סלקטיבי UV לכה\nציפוי UV מבריק");
  assert.deepEqual(uv.uv, ["שעוות סלקטיבי UV לכה", "ציפוי UV מבריק"]);
  assert.ok(!uv.lam, "UV coating is not lamination");

  const two = by(DETAILS2);
  assert.ok(!two.print, "ללא הדפסה is not a print instruction");
  assert.deepEqual(two.die, ["ריצת שטנץ", "מבלט 159018"]);
  assert.deepEqual(two.paper, ["קרטון איפלוט לבן ללא הדפסה"]);
  assert.deepEqual(two.pack, ["מסופק פרוס ללא קיפול והקמה"]);
  assert.deepEqual(unassignedInstructions(DETAILS2), ["34.5/34.5 מס"]);

  const three = by(DETAILS3);
  assert.deepEqual(three.die, ["ריצת שטנץ", "מבלט חדש 183640"]);
  assert.ok(!JSON.stringify(three.die).includes("קיים"), "new die stays new");
  assert.deepEqual(three.pack, ["מסופק שטוח ללא קיפול"]);
  assert.deepEqual(unassignedInstructions(DETAILS3), ["34.5/46 מס"]);
});

test("customer by registration number: partnership registry, never a name search that finds another company", async () => {
  assert.equal(isPartnership("519000145"), true);
  assert.equal(isPartnership("519000327"), false);
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    asked.push(url);
    const partnerships = url.includes("139aa193");
    const records = partnerships
      ? [{ "מספר שותפות": 519000145, "שם שותפות": "לקוח י שותפות מוגבלת", "סטטוס תאגיד": "פעילה", "ישוב": "", "רחוב": "קבוץ לקוח י ד.נ. נגב", "מספר בית": "", "ת.ד": "" }]
      : [{ "מספר חברה": 519000327, "שם חברה": "לקוח י - טכנולוגיות מתקדמות בע~מ", "סטטוס חברה": "פעילה" }];
    return new Response(JSON.stringify({ success: true, result: { records } }), { status: 200 });
  }) as typeof fetch;
  try {
    const order = applyScan(reply())!;
    const done = await completeParty(order);
    assert.equal(done.customer, "לקוח י שותפות מוגבלת");
    assert.equal(done.taxId, "519000145");
    assert.ok(asked.every((u) => !u.includes("&q=")), "no search by the brand name");
  } finally {
    globalThis.fetch = real;
  }
});

test("saving: existing customer with the same registration number is used, no new customer; flagged instructions kept on the job", async () => {
  const uid = `il-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל הזמנה ישראלית" }));
  await raw(`insert into customers (id, plant_id, name, tax_id) values ($1, $2, 'לקוח י שותפות מוגבלת', '55-000516-9')`, [crypto.randomUUID(), p.plantId]);
  const order = applyScan(reply())!;
  must(await api.createPurchaseOrder({
    customer: "לקוח י", taxId: order.taxId, orderNo: order.orderNo, dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "",
    spec: { reference: order.reference },
    lines: order.lines.map((l) => ({ ...l, qty: Number(l.qty) })),
    registerCustomer: true,
  }));
  const customers = await raw(`select name from customers where plant_id = $1`, [p.plantId]);
  assert.deepEqual(customers.map((c: any) => c.name), ["לקוח י שותפות מוגבלת"], "no new customer for the brand");
  const jobs = await raw(`select customer, item_code, description, qty_ordered, spec, station_notes from orders where plant_id = $1 and order_no = '1855' order by item_code`, [p.plantId]);
  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs.map((j: any) => j.item_code), ["PK-DLLABOX", "PK-DLLGBOX", "PK-DLSMBO"]);
  assert.ok(jobs.every((j: any) => j.customer === "לקוח י שותפות מוגבלת"));
  const big = jobs.find((j: any) => j.item_code === "PK-DLLGBOX") as any;
  const notes = JSON.parse(big.station_notes) as { centerId: string; text: string }[];
  for (const center of ["print", "lam", "mount", "die"]) assert.ok(notes.some((n) => n.centerId === center), center);
  assert.match(JSON.parse(big.spec).internalNote, /לאישור — הוראות בלי תחנה: גודל/);
  for (const center of ["paper", "pack"]) assert.ok(notes.some((n) => n.centerId === center), center);
  assert.equal(JSON.parse(big.spec).unitPrice, "6.8");
  const fresh = jobs.find((j: any) => j.item_code === "PK-DLLABOX") as any;
  assert.ok((JSON.parse(fresh.station_notes) as { text: string }[]).some((n) => n.text === "מבלט חדש 183640"));
});

test("order confirmation to print: after opening, the internal order's lines with the customer, its PO, quantities, due dates and amounts", async () => {
  const uid = `oc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל אישור הזמנה" }));
  const order = applyScan(reply())!;
  const made = must(await api.createPurchaseOrder({
    customer: "לקוח י", taxId: order.taxId, orderNo: order.orderNo, dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "",
    phone: "03-5555555",
    spec: { reference: order.reference },
    lines: order.lines.map((l) => ({ ...l, qty: Number(l.qty) })),
    registerCustomer: true,
  }));
  const doc = must(await api.getOrderConfirmation(made.orderCode));
  assert.equal(doc.orderCode, made.orderCode);
  assert.equal(doc.customerPo, "1855");
  assert.equal(doc.phone, "03-5555555");
  assert.deepEqual(doc.lines.map((l) => l.jobNo), [...made.jobNos].sort());
  assert.equal(doc.lines.length, 3);
  assert.ok(doc.lines.every((l) => l.qty > 0 && l.due));
  assert.ok(doc.lines.some((l) => l.unitPrice === "6.8"));
  const missing = await api.getOrderConfirmation("99/99999");
  assert.equal(missing.ok, false);
});
