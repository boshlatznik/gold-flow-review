// מודול הרכש, חלק 5: קבלת סחורה בטלפון. מחסנאי (הרשאה בכרטיס העובד, גם לעובד ולמשתמש של ספק חיצוני) בוחר הזמנה פתוחה,
// מזין מה הגיע ומצלם את תעודת הספק. בלי מחירים. הבקשות של התחנה מתעדכנות מיד, חסר → משימה לאדמיניסטרציה,
// קובץ ת.מ. רכש (קוד 23, שורות 61/55 = השורה בהזמנה — כמו 26900023/24 ב־16.11), וקריאה חוזרת: "נמצא" / "פער".
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";
import { canOpen } from "@/lib/mes/rules/roles";
import { buildPoFile, type PoFileOrder } from "@/modules/purchasing/rules/po-file";
import { checkReceipt, openPos, receiptNumber, receiptNumberText } from "@/modules/purchasing/rules/receipt";
import type { PurchaseLine, ReceiptLineRead } from "@/modules/purchasing/rules/status";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);
const slice = (r: string, from: number, to: number) => [...r].slice(from - 1, to).join("");
const PHOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const PO = 26200007;

const hashLine = (o: Partial<PurchaseLine>): PurchaseLine => ({
  lineId: 194000,
  docId: 99300,
  number: PO,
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
  due: "2026-12-01",
  price: 7.6,
  currency: "אירו",
  docClosed: false,
  ...o,
});
const TWO = [hashLine({}), hashLine({ lineId: 194001, line: 2, itemKey: "GFTEST-001", itemName: "פריט ניסוי", qty: 10, open: 10, price: 0.01, currency: 'ש"ח' })];

test("receipt numbers 26/K, the open orders list (only lines with something left, by supplier and number), and the check: photo and quantity required, a fully received line refused, short and over are warnings", () => {
  assert.equal(receiptNumber(2026, 1), 26300001);
  assert.equal(receiptNumberText(26300001), "26/K00001");
  const pos = openPos([...TWO, hashLine({ lineId: 194002, line: 3, open: 0, received: 3 }), hashLine({ lineId: 195000, docId: 99400, number: 26200008, accountKey: "30001", accountName: "ג.ר" })]);
  assert.equal(pos.length, 2);
  const po = pos.find((p) => p.number === PO)!;
  assert.deepEqual(po.lines.map((l) => l.lineId), [194000, 194001], "the received line is not offered");
  assert.ok(!("price" in po.lines[0]!), "no prices for the storekeeper");

  assert.deepEqual(checkReceipt(po, [{ lineId: 194000, qty: 3 }], false).stop, ["חסר צילום של תעודת המשלוח של הספק"]);
  assert.deepEqual(checkReceipt(po, [{ lineId: 194000, qty: 0 }], true).stop, ["לא הוזנה כמות שהגיעה"]);
  assert.deepEqual(checkReceipt(po, [{ lineId: 194002, qty: 1 }], true).stop, ["שורה שלא בהזמנה"]);
  const c = checkReceipt(po, [{ lineId: 194000, qty: 3 }, { lineId: 194001, qty: 4 }], true);
  assert.deepEqual(c.stop, []);
  assert.deepEqual(c.warn, ["GFTEST-001: הגיע 4 מתוך 10 — חסרים 6"]);
  assert.deepEqual(c.short, [{ itemKey: "GFTEST-001", missing: 6 }]);
  const over = checkReceipt(po, [{ lineId: 194000, qty: 5 }, { lineId: 194001, qty: 10 }], true);
  assert.deepEqual(over.warn, ["MIT429: הגיע 5, יותר מהיתרה (3) — לאישור אדמיניסטרציה"]);
  assert.deepEqual(checkReceipt(po, [{ lineId: 194000, qty: 3 }], true).warn, ["GFTEST-001: לא הגיע (חסרים 10)"]);
});

test("the receipt file is the one Hashavshevet took on 16.11: code 23, our number, the order line in rows 61 and 55, the same PRM as the order", () => {
  const base: PoFileOrder = {
    supplierKey: "21728",
    number: 26300001,
    docDate: "2026-11-17",
    details: "קבלה 26/K00001 · GOLD FLOW",
    due: "2026-11-17",
    lines: [{ itemKey: "MIT429", itemName: "דבק אוקלין", qty: 3, price: 7.6, currency: "אירו", unit: "", due: null }],
    rates: { אירו: 3.9 },
  };
  const order = buildPoFile(base);
  const f = buildPoFile({ ...base, code: 23, lines: [{ ...base.lines[0]!, baseLineId: 194000, baseLineNo: 1 }] });
  // ההזמנה ברוחב 3 לסוג המסמך (מפרט רשמי, 22.11), הקבלה ברוחב 2 כמו שנקלטה ב־16.11: אורך אחד יותר, ושאר השדות זזים בתו
  assert.equal(order.length, f.length + 1);
  const a = f.doc.split("\r\n")[0]!;
  assert.equal([...a].length, 513);
  assert.equal(slice(a, 16, 24), " 26300001");
  assert.equal(slice(a, 25, 26), "23");
  assert.equal(slice(a, 486, 494), "        1", "row 55: the line number in the order");
  assert.equal(slice(a, 495, 503), "   194000", "row 61: the order line (BaseMoveID)");
  assert.equal(slice(order.doc.split("\r\n")[0]!, 496, 504), "        0", "an order has no base line");
});

test("the storekeeper grant opens the receive screen to a worker and to a supplier's user — only while the module is on; nothing else opens with it", () => {
  const storekeeper = { role: "operator" as const, modules: ["purchasing"], grants: ["purchasing.receive"] };
  assert.equal(canOpen(storekeeper, "/receive"), true);
  assert.equal(canOpen(storekeeper, "/receive/abc"), true);
  assert.equal(canOpen(storekeeper, "/purchasing"), false);
  assert.equal(canOpen({ ...storekeeper, partnerId: "gr" }, "/receive"), true);
  assert.equal(canOpen({ ...storekeeper, partnerId: "gr" }, "/purchasing"), false);
  assert.equal(canOpen({ ...storekeeper, modules: [] }, "/receive"), false, "module off");
  assert.equal(canOpen({ role: "operator", modules: ["purchasing"] }, "/receive"), false, "a worker without the grant");
  assert.equal(canOpen({ role: "manager", roles: ["production"], modules: ["purchasing"] }, "/receive"), true);
  assert.equal(canOpen({ role: "manager", roles: ["sales"], modules: ["purchasing"] }, "/receive"), false);
  assert.equal(canOpen({ role: "manager", roles: ["owner"], modules: ["purchasing"] }, "/receive"), true);
});

async function setup() {
  const owner = `pr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל קבלה" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  must(await api.createOperator({ name: "אביתר", username: `avi${crypto.randomUUID().slice(0, 4)}`, password: "12345678", role: "operator", machineIds: [`${p.plantId}-bobst`] }));
  must(await api.createOperator({ name: "מחסנאי", username: `mhs${crypto.randomUUID().slice(0, 4)}`, password: "12345678", role: "operator", machineIds: [] }));
  const idOf = async (name: string) => ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2`, [name, p.plantId]))[0] as any).user_id as string;
  const worker = await idOf("אביתר");
  const keeper = await idOf("מחסנאי");
  const mat = crypto.randomUUID();
  await raw(`insert into station_materials (id, plant_id, center_id, name) values ($1, $2, 'die', 'דבק')`, [mat, p.plantId]);
  const req = crypto.randomUUID();
  await raw(`insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by, requested_by_name, sent_at) values ($1, $2, 'die', $3, 3, $4, 'אביתר', now())`, [req, p.plantId, mat, worker]);
  pu.usePoRates(async (cs) => Object.fromEntries(cs.map((c) => [c, 3.9])));
  return { p, owner, worker, keeper, req };
}

test("only the owner or the office gives the grant, a known one, while the module is on; without it the worker gets no receive screen", async () => {
  const f = await setup();
  try {
    asUser(f.keeper);
    assert.match(err(await pu.receiveToday({ read: false })), /למחסנאי/);
    assert.match(err(await mods.setMemberGrant({ userId: f.keeper, grantId: "purchasing.receive", on: true })), /לבעלים ולאדמיניסטרציה/);
    asUser(f.owner);
    assert.match(err(await mods.setMemberGrant({ userId: f.keeper, grantId: "nope", on: true })), /לא מוכרת/);
    must(await mods.setMemberGrant({ userId: f.keeper, grantId: "purchasing.receive", on: true }));
    asUser(f.keeper);
    assert.deepEqual(must(await api.bootstrap({ plantName: "x" })).grants, ["purchasing.receive"], "the profile carries the grant");
    must(await pu.receiveToday({ read: false }));
    asUser(f.owner);
    must(await mods.setModule({ id: "purchasing", enabled: false }));
    assert.match(err(await mods.setMemberGrant({ userId: f.keeper, grantId: "purchasing.receive", on: true })), /לא פעיל/);
    asUser(f.keeper);
    assert.ok(err(await pu.receiveToday({ read: false })), "module off: no receive screen even with the grant");
    asUser(f.owner);
    must(await mods.setModule({ id: "purchasing", enabled: true }));
    must(await mods.setMemberGrant({ userId: f.keeper, grantId: "purchasing.receive", on: false }));
    asUser(f.keeper);
    assert.match(err(await pu.receiveToday({ read: false })), /למחסנאי/);
  } finally {
    pu.usePoRates(null);
  }
});

test("a receipt: photo + quantities → 26/K00001, the station's request moves at once, short → a task for the office, the order shows what's left; a later read before the import doesn't undo it; the file → imported → verified", async () => {
  const f = await setup();
  try {
    const apply = await import("@/modules/purchasing/server/apply.server");
    await apply.applyPurchasing(f.p.plantId, TWO, { at: new Date().toISOString() });
    asUser(f.owner);
    must(await pu.purchaseLink({ requestId: f.req, lineId: 194001 }));
    must(await mods.setMemberGrant({ userId: f.keeper, grantId: "purchasing.receive", on: true }));

    asUser(f.keeper);
    let v = must(await pu.receiveToday({ read: false }));
    assert.equal(v.canFile, false);
    assert.equal(v.pos.length, 1);
    assert.deepEqual(v.pos[0]!.lines.map((l) => [l.lineId, l.open]), [[194000, 3], [194001, 10]]);
    assert.ok(!JSON.stringify(v.pos).includes("7.6"), "no prices on the storekeeper's screen");

    const input = { poNumber: PO, supplierKey: "21728", noteNumber: "T-55", note: "", photo: PHOTO };
    assert.match(err(await pu.receiveSubmit({ ...input, photo: "", lines: [{ lineId: 194000, qty: 3 }] })), /חסר צילום/);
    assert.match(err(await pu.receiveSubmit({ ...input, poNumber: 26200999, lines: [{ lineId: 194000, qty: 3 }] })), /לא נמצאה/);
    const done = must(await pu.receiveSubmit({ ...input, lines: [{ lineId: 194000, qty: 3 }, { lineId: 194001, qty: 4 }] }));
    assert.equal(done.number, receiptNumberText(receiptNumber(Number(israelYmd().slice(0, 4)), 1)));
    assert.deepEqual(done.warn, ["GFTEST-001: הגיע 4 מתוך 10 — חסרים 6"]);

    // הבקשה של התחנה — עכשיו, לפני חשבשבת
    const status = async () => ((await raw(`select status, po_received from material_requests where id = $1`, [f.req]))[0] as any) as { status: string; po_received: string };
    assert.equal((await status()).status, "partial");
    assert.equal(Number((await status()).po_received), 4);
    const task = (await raw(`select assignee_role, title from tasks where id = $1`, [`purchase-receipt-${done.id}`]))[0] as any;
    assert.equal(task.assignee_role, "admin");
    assert.match(task.title, /חסר/);

    // ההזמנה ברשימה: מה שהתקבל אצלנו כבר יורד, גם לפני שחשבשבת קלטה
    v = must(await pu.receiveToday({ read: false }));
    assert.deepEqual(v.pos[0]!.lines.map((l) => [l.lineId, l.open]), [[194001, 6]]);
    assert.match(err(await pu.receiveSubmit({ ...input, lines: [{ lineId: 194000, qty: 1 }] })), /שורה שלא בהזמנה/);
    assert.equal(v.recent[0]!.hashState, "");

    // קריאה מחשבשבת לפני שאיש ה־IT לשעבר קלט את הקבלה: הבקשה לא חוזרת ל"הוזמן"
    await apply.applyPurchasing(f.p.plantId, TWO, { at: new Date().toISOString() });
    assert.equal((await status()).status, "partial");

    // פרטי הקבלה — בלי מחירים; הקובץ — רק לבעלים ולאדמיניסטרציה
    const r = must(await pu.receiptGet(done.id));
    assert.equal(r.canFile, false);
    assert.equal(r.noteNumber, "T-55");
    assert.ok(r.photo);
    // בלי המחיר (7.6). חותמות זמן לא נספרות: "…:07.612Z" מכילה "7.6", והבדיקה נכשלה פעם בכמה ריצות (main 25.11)
    assert.ok(!JSON.stringify(r).replace(/\d{4}-\d{2}-\d{2}[T ][\d:.]+(Z|[+-]\d{2}(:?\d{2})?)?/g, "").includes("7.6"), "no price in the receipt");
    assert.match(err(await pu.receiptFile({ id: done.id })), /.+/);
    asUser(f.owner);
    const file = must(await pu.receiptFile({ id: done.id }));
    const recs = Buffer.from(file.doc, "base64").toString("latin1").split("\r\n");
    assert.equal(recs.length, 3);
    assert.equal(recs[0]!.slice(24, 26), "23");
    assert.equal(recs[0]!.slice(494, 503), "   194000");
    assert.equal(recs[1]!.slice(494, 503), "   194001");
    assert.equal(recs[1]!.slice(336, 346), "     4.000");
    assert.equal(must(await pu.receiptGet(done.id)).hashState, "file");
    assert.equal(must(await pu.purchaseToday({ read: false })).receipts[0]!.id, done.id, "רכש היום shows the receipt");

    // נקלטה בחשבשבת: הקריאה מוצאת אותה לפי המספר שלנו, והשורות כבר כוללות אותה
    const number = receiptNumber(Number(israelYmd().slice(0, 4)), 1);
    const read = (qty2: number): ReceiptLineRead[] => [
      { lineId: 300001, docId: 99500, number, date: israelYmd(), accountKey: "21728", baseId: 194000, itemKey: "MIT429", qty: 3 },
      { lineId: 300002, docId: 99500, number, date: israelYmd(), accountKey: "21728", baseId: 194001, itemKey: "GFTEST-001", qty: qty2 },
    ];
    const after = [hashLine({ open: 0, received: 3 }), { ...TWO[1]!, open: 6, received: 4 }];
    await apply.applyPurchasing(f.p.plantId, after, { at: new Date().toISOString(), receipts: read(4) });
    assert.equal(must(await pu.receiptGet(done.id)).hashState, "verified");
    assert.equal((await status()).status, "partial");
    assert.equal(Number((await status()).po_received), 4, "counted once — not 8");
    asUser(f.keeper);
    assert.deepEqual(must(await pu.receiveToday({ read: false })).pos[0]!.lines.map((l) => [l.lineId, l.open]), [[194001, 6]]);
    asUser(f.owner);
    assert.match(err(await pu.receiptFile({ id: done.id })), /כבר נמצאה בחשבשבת/);

    // מישהו שינה כמות בחשבשבת
    await apply.applyPurchasing(f.p.plantId, after, { at: new Date().toISOString(), receipts: read(5) });
    const m = must(await pu.receiptGet(done.id));
    assert.equal(m.hashState, "mismatch");
    assert.equal(m.hashDiff, "GFTEST-001: 5 בחשבשבת, 4 אצלנו");
  } finally {
    pu.usePoRates(null);
  }
});

test("everything arrived: no task, the request is 'arrived'", async () => {
  const f = await setup();
  try {
    const apply = await import("@/modules/purchasing/server/apply.server");
    await apply.applyPurchasing(f.p.plantId, TWO, { at: new Date().toISOString() });
    asUser(f.owner);
    must(await pu.purchaseLink({ requestId: f.req, lineId: 194000 }));
    const done = must(await pu.receiveSubmit({ poNumber: PO, supplierKey: "21728", noteNumber: "", note: "", photo: PHOTO, lines: [{ lineId: 194000, qty: 3 }, { lineId: 194001, qty: 10 }] }));
    assert.deepEqual(done.warn, []);
    assert.equal(((await raw(`select count(*)::int as n from tasks where id = $1`, [`purchase-receipt-${done.id}`]))[0] as any).n, 0);
    assert.equal(((await raw(`select status from material_requests where id = $1`, [f.req]))[0] as any).status, "arrived");
    assert.equal(must(await pu.receiveToday({ read: false })).pos.length, 0, "nothing left to receive");
  } finally {
    pu.usePoRates(null);
  }
});
