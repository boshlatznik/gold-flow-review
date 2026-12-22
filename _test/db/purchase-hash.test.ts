// מודול הרכש, חלק 3: הזמנה מאושרת → IMOVEIN קוד 34 (המבנה שהוכח בחברה האמיתית 15-16.11) → קליטה אצל איש ה־IT לשעבר → קריאה חוזרת:
// "מאומת" / "פער", הבקשות משויכות לשורות האמיתיות לבד, וההזמנה ננעלת ב־GOLD FLOW.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";
import { encode1255 } from "@/lib/mes/hashavshevet";
import { buildPoFile, checkPoFile, type PoFileOrder } from "@/modules/purchasing/rules/po-file";
import { poNumber } from "@/modules/purchasing/rules/order";
import type { PurchaseLine } from "@/modules/purchasing/rules/status";
import { israelYmd } from "@/lib/mes/rules/dates";

// the purchase order's due date. It was "2026-12-01": from 2.12 the order counted as late and the "ordered, not late" check failed
// (a time bomb, like the plan clock of #320). A day that never comes keeps the test about the flow, not about the calendar
const DUE = "2099-12-01";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);

// ה־PRM של הקבצים שנקלטו ב־15-16.11 בחשבשבת האמיתית (הזמנה 26900021, קבלות 26900022-24): אותן שורות, אותם רוחבים
const PROVEN_PRM = (() => {
  const p = Array.from({ length: 87 }, () => "0  0");
  p[0] = "513";
  const at: [number, string][] = [
    [2, "1 15"], [3, "16 24"], [4, "25 26"], [9, "27 36"], [10, "37 46"], [12, "47 55"], [13, "56 305"], [18, "306 310"], [19, "311 312"], [20, "313 316"],
    [22, "317 336"], [23, "337 346"], [24, "347 356"], [25, "357 360"], [27, "361 370"], [28, "371 470"], [29, "471 475"], [34, "476 476"], [54, "477 485"],
    [55, "486 494"], [61, "495 503"], [83, "504 513"],
  ];
  for (const [row, v] of at) p[row - 1] = v;
  return `${p.join("\r\n")}\r\n`;
})();

/** הזמנת רכש לפי המפרט הרשמי: שורה 4 ברוחב 3, וכל מה שאחריה זז תו אחד (514) */
const PO_PRM = (() => {
  const p = PROVEN_PRM.split("\r\n");
  p[0] = "514";
  p[3] = "25 27";
  for (let i = 4; i < 87; i++) {
    const m = /^(\d+) (\d+)$/.exec(p[i]!);
    if (m) p[i] = `${Number(m[1]) + 1} ${Number(m[2]) + 1}`;
  }
  return p.join("\r\n");
})();

const ORDER: PoFileOrder = {
  supplierKey: "21728",
  number: 26200001,
  docDate: "2026-11-17",
  details: "הזמנת רכש 26/R00001 · GOLD FLOW",
  due: "2026-11-24",
  lines: [
    { itemKey: "GFTEST-001", itemName: "בדיקת GOLD FLOW - פריט ניסוי", qty: 2, price: 0.01, currency: 'ש"ח', unit: "", due: null },
    { itemKey: "MIT429", itemName: "דבק אוקלין", qty: 3, price: 7.6, currency: "אירו", unit: "גלון", due: "2026-12-01" },
  ],
  rates: { אירו: 3.9123 },
};

test("the purchase order file: the proven layout with the official 3-character document type (PRM row 4, owner 22.11) — 514 characters, header in shekels with the line's currency and the Bank of Israel rate, our number, code 34; the 2-character layout that was taken live on 15-16.11 is still what receipts (23) use", () => {
  const f = buildPoFile(ORDER);
  assert.equal(f.length, 514);
  assert.equal(f.prm, PO_PRM);
  // התקבלה ב־15-16.11 (2 תווים): הקבלה עדיין על המבנה הזה, שורה אחר שורה
  assert.equal(buildPoFile({ ...ORDER, code: 23 }).prm, PROVEN_PRM);
  const recs = f.doc.split("\r\n");
  assert.equal(recs.length, 3, "two records + the last CRLF");
  assert.equal(recs[2], "");
  const slice = (r: string, from: number, to: number) => [...r].slice(from - 1, to).join("");
  const [a, b] = [recs[0]!, recs[1]!];
  assert.equal([...a].length, 514);
  assert.equal(slice(a, 1, 15), "21728          ");
  assert.equal(slice(a, 16, 24), " 26200001");
  assert.equal(slice(a, 25, 27), " 34");
  assert.equal(slice(a, 28, 37), "17/11/2026");
  assert.equal(slice(a, 48, 56), "        1");
  assert.equal(slice(a, 307, 311), "18.00");
  assert.equal(slice(a, 314, 317), 'ש"ח ', "the header is always shekels");
  assert.equal(slice(a, 318, 337), "GFTEST-001          ");
  assert.equal(slice(a, 338, 347), "     2.000");
  assert.equal(slice(a, 348, 357), "     0.010");
  assert.equal(slice(a, 362, 371), "    1.0000");
  assert.equal(slice(a, 472, 476), "יח   ", "unit defaults to יח");
  assert.equal(slice(a, 478, 486), "        1");
  assert.equal(slice(a, 505, 514), "24/11/2026", "the header's delivery date when the line has none");
  assert.equal(slice(b, 358, 361), "אירו");
  assert.equal(slice(b, 362, 371), "    3.9123");
  assert.equal(slice(b, 478, 486), "        2");
  assert.equal(slice(b, 505, 514), "01/12/2026");
  const bytes = encode1255(f.doc);
  assert.equal(bytes.length, 2 * (514 + 2), "one byte per character in cp1255");
  assert.deepEqual([...encode1255('ש"ח')], [0xf9, 0x22, 0xe7]);
});

test("no file without a delivery date for every line, or without a rate for a foreign currency", () => {
  assert.deepEqual(checkPoFile({ ...ORDER, due: null }), ["שורה 1: חסר תאריך אספקה (בשורה או בכותרת)"]);
  assert.deepEqual(checkPoFile({ ...ORDER, rates: {} }), ["שורה 2: אין שער לאירו מבנק ישראל"]);
  assert.throws(() => buildPoFile({ ...ORDER, rates: {} }), /אין שער/);
});

async function setup() {
  const owner = `ph-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל קובץ" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  must(await api.createOperator({ name: "אביתר", username: `avi${crypto.randomUUID().slice(0, 4)}`, password: "12345678", role: "operator", machineIds: [`${p.plantId}-bobst`] }));
  const worker = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = 'אביתר' and m.plant_id = $1`, [p.plantId]))[0] as any).user_id as string;
  const mat = crypto.randomUUID();
  await raw(`insert into station_materials (id, plant_id, center_id, name) values ($1, $2, 'die', 'דבק')`, [mat, p.plantId]);
  const req = crypto.randomUUID();
  const item = { status: "found", at: new Date().toISOString(), item: { itemKey: "MIT429", itemName: "דבק אוקלין", details: "", number: 14403, date: "2026-11-03", accountKey: "21728", accountName: "לקוח ז", price: 7.6, currency: "אירו", qty: 4 } };
  await raw(`insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by, requested_by_name, sent_at, hash_item) values ($1, $2, 'die', $3, 3, $4, 'אביתר', now(), $5::jsonb)`, [req, p.plantId, mat, worker, JSON.stringify(item)]);
  pu.usePoRates(async (cs) => Object.fromEntries(cs.map((c) => [c, 3.9])));
  return { p, owner, worker, req };
}

const hashLine = (o: Partial<PurchaseLine>): PurchaseLine => ({
  lineId: 194000,
  docId: 99300,
  number: 0,
  date: israelYmd(),
  accountKey: "21728",
  accountName: "לקוח ז",
  line: 1,
  itemKey: "MIT429",
  itemName: "דבק אוקלין",
  details: "",
  qty: 3,
  open: 3,
  closed: 0,
  received: 0,
  receivedAt: null,
  due: DUE,
  price: 7.6,
  currency: "אירו",
  docClosed: false,
  ...o,
});

test("approved → file (only then) → imported → the read finds it by our number: verified, the request links to the real line by itself, and the order locks; a different price is a mismatch", async () => {
  const f = await setup();
  try {
    const apply = await import("@/modules/purchasing/server/apply.server");
    asUser(f.owner);
    const { id } = must(await pu.purchaseDraft({ requestIds: [f.req] }));
    assert.match(err(await pu.purchaseOrderFile({ id })), /רק להזמנה מאושרת/);
    let o = must(await pu.purchaseOrder(id));
    must(await pu.purchaseOrderSave({ id, head: o.head, lines: o.lines }));
    o = must(await pu.purchaseApprove({ id }));
    assert.match(err(await pu.purchaseOrderFile({ id })), /חסר תאריך אספקה/);
    o = must(await pu.purchaseOrderSave({ id, head: { ...o.head, due: DUE }, lines: o.lines }));
    o = must(await pu.purchaseApprove({ id }));
    const file = must(await pu.purchaseOrderFile({ id }));
    const doc = Buffer.from(file.doc, "base64");
    assert.equal(doc.length, 514 + 2);
    assert.equal(Buffer.from(file.prm, "base64").toString("latin1").split("\r\n")[0], "514");
    assert.equal(doc.subarray(361, 371).toString("latin1"), "    3.9000", "the rate from the Bank of Israel (stubbed here)");
    o = must(await pu.purchaseOrder(id));
    assert.equal(o.hashState, "file");
    assert.equal(o.fileCurrent, true);

    // נקלטה בחשבשבת והקריאה מוצאת אותה
    const number = poNumber(Number(israelYmd().slice(0, 4)), 1);
    assert.equal(o.number, number);
    await apply.applyPurchasing(f.p.plantId, [hashLine({ number })], { at: new Date().toISOString() });
    o = must(await pu.purchaseOrder(id));
    assert.equal(o.hashState, "verified");
    assert.ok(o.events.some((e) => e.text === "נמצאה בחשבשבת וזהה"));
    asUser(f.worker);
    const h = must(await api.listMaterials("die")).history.find((x) => x.id === f.req)!;
    assert.deepEqual(h.purchase, { status: "ordered", number, due: DUE, qty: 3, received: 0, late: false });
    assert.equal(((await raw(`select po_line_id from material_requests where id = $1`, [f.req]))[0] as any).po_line_id, 194000, "linked to the real line by itself");

    asUser(f.owner);
    assert.match(err(await pu.purchaseOrderSave({ id, head: o.head, lines: o.lines })), /כבר בחשבשבת/);
    assert.match(err(await pu.purchaseCancel({ id, reason: "" })), /כבר בחשבשבת/);
    assert.match(err(await pu.purchaseOrderFile({ id })), /כבר נמצאה בחשבשבת/);

    // נקלט בחשבשבת אחרת ממה ששלחנו (מישהו שינה את המחיר בחשבשבת)
    await apply.applyPurchasing(f.p.plantId, [hashLine({ number, price: 8.1 })], { at: new Date().toISOString() });
    o = must(await pu.purchaseOrder(id));
    assert.equal(o.hashState, "mismatch");
    assert.equal(o.hashDiff, "שורה 1: מחיר 8.1 בחשבשבת, 7.6 אצלנו");
    // ומשם הקבלות ממשיכות את הבקשה כמו בחלק 1
    await apply.applyPurchasing(f.p.plantId, [hashLine({ number, price: 8.1, open: 0, received: 3 })], { at: new Date().toISOString() });
    asUser(f.worker);
    assert.equal(must(await api.listMaterials("die")).history.find((x) => x.id === f.req)!.purchase?.status, "arrived");
  } finally {
    pu.usePoRates(null);
  }
});

test("a change after the file came down makes it outdated: approve again and download again; an order of another supplier with the same number isn't ours", async () => {
  const f = await setup();
  try {
    const apply = await import("@/modules/purchasing/server/apply.server");
    asUser(f.owner);
    const { id } = must(await pu.purchaseDraft({ requestIds: [f.req] }));
    let o = must(await pu.purchaseOrder(id));
    o = must(await pu.purchaseOrderSave({ id, head: { ...o.head, due: DUE }, lines: o.lines }));
    o = must(await pu.purchaseApprove({ id }));
    must(await pu.purchaseOrderFile({ id }));
    o = must(await pu.purchaseOrderSave({ id, head: o.head, lines: o.lines.map((l) => ({ ...l, qty: 5 })) }));
    assert.equal(o.status, "draft");
    assert.equal(o.hashState, "");
    o = must(await pu.purchaseApprove({ id }));
    assert.equal(o.fileCurrent, false, "the file that came down is of the old version");
    await apply.applyPurchasing(f.p.plantId, [hashLine({ number: o.number!, accountKey: "99999" })], { at: new Date().toISOString() });
    assert.equal(must(await pu.purchaseOrder(id)).hashState, "", "same number, another supplier: not ours");
  } finally {
    pu.usePoRates(null);
  }
});
