// מודול הרכש: שידור הזמנת רכש לחשבשבת דרך הסוכן (בעלים 20.11.2026: "כן, לבנות").
// מתג הבעלים (כבוי) → אישור מכניס לתור → hash-sync.ps1: pending (orders) → po-files (הקובץ שהוכח ב־15.11) → קליטה אצל איש ה־IT לשעבר → po-report:
// "נמצאה וזהה" והבקשה מתקשרת לשורה, או "לא נקלטה" עם הסיבה ומשימה. בזמן השידור ההזמנה נעולה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);

async function setup() {
  const owner = `hs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל שידור" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  const mat = crypto.randomUUID();
  await raw(`insert into station_materials (id, plant_id, center_id, name) values ($1, $2, 'die', 'דבק')`, [mat, p.plantId]);
  const req = crypto.randomUUID();
  const item = { status: "found", at: new Date().toISOString(), item: { itemKey: "MIT429", itemName: "דבק אוקלין", details: "", number: 14403, date: "2026-11-03", accountKey: "21728", accountName: "לקוח ז", price: 7.6, currency: "אירו", qty: 4 } };
  await raw(`insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by, requested_by_name, sent_at, hash_item) values ($1, $2, 'die', $3, 3, $4, 'אביתר', now(), $5::jsonb)`, [req, p.plantId, mat, owner, JSON.stringify(item)]);
  pu.usePoRates(async (cs) => Object.fromEntries(cs.map((c) => [c, 3.9])));
  const { handleHashSync } = await import("@/lib/mes/hash-sync.server");
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  const settings = async (hashAuto: boolean) => must(await pu.purchaseSettingsSave({ mailOn: false, hashAuto, mailSuppliers: "", letterhead: "אות הזהב", confirmText: "" }));
  /** טיוטה מהבקשה עם תאריך אספקה, מאושרת */
  const approved = async () => {
    const { id } = must(await pu.purchaseDraft({ requestIds: [req] }));
    const o = must(await pu.purchaseOrder(id));
    must(await pu.purchaseOrderSave({ id, head: { ...o.head, due: "2026-12-01" }, lines: o.lines }));
    return { id, o: must(await pu.purchaseApprove({ id })) };
  };
  return { p, owner, req, call, settings, approved };
}

/** שורה כמו שהסוכן מחזיר מ־StockMoves (אותם שמות של שאילתת הרכש) */
const agentLine = (o: Record<string, unknown>) => ({
  lineId: 194500,
  docId: 99400,
  number: "0",
  date: israelYmd(),
  accountKey: "21728",
  accountName: "לקוח ז CUSTG",
  line: 1,
  itemKey: "MIT429",
  itemName: "דבק אוקלין",
  details: "",
  qty: 3,
  openQty: 3,
  closedQty: 0,
  received: 0,
  expire: "2026-12-01",
  lineDue: "",
  price: 7.6,
  currency: "אירו",
  closeType: 0,
  ...o,
});

test("the owner's switch is off: approval doesn't queue, the agent's pending has no orders, and 'שידור לחשבשבת' refuses", async () => {
  const f = await setup();
  try {
    const { id, o } = await f.approved();
    assert.equal(o.hashState, "");
    assert.equal(o.hashAuto, false);
    const pending = await f.call("pending", {});
    assert.deepEqual(pending.orders, []);
    assert.match(err(await pu.purchaseHashSend({ id })), /השידור לחשבשבת כבוי/);
  } finally {
    pu.usePoRates(null);
  }
});

test("switch on: approval queues it, locked while on the way; a missing item stops it with the reason and a task; sent again it goes in the proven layout, and the report of what Hashavshevet made verifies it and links the station's request", async () => {
  const f = await setup();
  try {
    await f.settings(true);
    const { id, o } = await f.approved();
    assert.equal(o.hashState, "queued");
    assert.ok(o.events.some((e) => e.text === "נכנסה לתור לשידור לחשבשבת"));
    // נעולה בזמן השידור
    assert.match(err(await pu.purchaseOrderSave({ id, head: o.head, lines: o.lines })), /בשידור לחשבשבת/);
    assert.match(err(await pu.purchaseCancel({ id, reason: "" })), /בשידור לחשבשבת/);
    assert.match(err(await pu.purchaseOrderFile({ id })), /בשידור אוטומטי/);

    // הסוכן: מה מחכה — מספר, ספק ופריטים, כדי לבדוק בחשבשבת (קריאה בלבד)
    const pending = await f.call("pending", {});
    assert.deepEqual(pending.notes, []);
    assert.equal(pending.orders.length, 1);
    assert.equal(pending.orders[0].id, id);
    assert.equal(pending.orders[0].number, o.number);
    assert.equal(pending.orders[0].supplierKey, "21728");
    assert.deepEqual(pending.orders[0].items, ["MIT429"]);

    // פריט שאין לו כרטיס בחשבשבת: לא נשלחת, "לא נקלטה" עם הסיבה, ומשימה לאדמיניסטרציה
    // בלי רשימת importOrders (ברירת המחדל בשרת, וכל סוכן ישן): במצב live אין קבצים, שום דבר לא מסומן, וההזמנה נשארת בתור.
    // רק הזמנה שמספרה ברשימה מקבלת קבצים (CTO 23.11: הבעלים אישר הזמנה אחת, לפי מספר) — true, רשימה ריקה או מספר אחר לא פותחים כלום
    for (const importOrders of [undefined, false, true, [], [o.number! + 1], "26200001"]) {
      const held = await f.call("po-files", { ids: [id], missingItems: [], missingAccounts: [], importOrders });
      assert.deepEqual([held.held, held.orders, held.failed, held.files], [true, [], [], undefined], JSON.stringify(importOrders));
    }
    assert.equal(must(await pu.purchaseOrder(id)).hashState, "queued", "a supplier PO is never written to Hashavshevet by itself");
    assert.equal((await f.call("pending", {})).orders.length, 1);
    let files = await f.call("po-files", { ids: [id], missingItems: ["MIT429"], missingAccounts: [], importOrders: [o.number] });
    assert.deepEqual(files.orders, []);
    assert.match(files.failed[0].why, /פריט MIT429 לא קיים בחשבשבת/);
    assert.equal(Buffer.from(files.files.imovein.doc, "base64").length, 0, "no file for the import folder");
    let view = must(await pu.purchaseOrder(id));
    assert.equal(view.hashState, "failed");
    assert.match(view.hashError, /פריט MIT429 לא קיים/);
    const task = (await raw(`select status, assignee_role, title from tasks where id = $1`, [`purchase-hash-${id}`]))[0] as any;
    assert.equal(task.assignee_role, "admin");
    assert.match(task.title, /לא נקלטה בחשבשבת/);

    // הכרטיס נפתח בחשבשבת → "שידור לחשבשבת שוב"
    view = must(await pu.purchaseHashSend({ id }));
    assert.equal(view.hashState, "queued");
    files = await f.call("po-files", { ids: [id], missingItems: [], missingAccounts: [], importOrders: [String(o.number), 26299999] });
    assert.equal(files.mode, "live");
    assert.match(files.batch, /^po-\d{14}$/);
    assert.deepEqual(files.orders.map((x: any) => [x.id, x.number, x.supplierKey]), [[id, o.number, "21728"]]);
    const doc = Buffer.from(files.files.imovein.doc, "base64");
    assert.equal(doc.length, 504 + 2, "the layout proven on 15.11 without the rate field (row 27), with the official 3-character document type");
    assert.equal(doc.subarray(24, 27).toString("latin1"), " 34");
    assert.equal(doc.subarray(15, 24).toString("latin1").trim(), String(o.number), "our number");
    assert.equal(files.files.imovein.prm.split("\r\n")[0], "504");
    assert.equal(files.files.imovein.prm.split("\r\n")[26], "0  0", "no row 27");
    // אירו → שקלים לפי השער (בעלים 22.11: "להמיר לשקלים"; Masofon2 דוחה שורה במטבע חוץ): 7.6 × 3.9 = 29.64
    assert.equal(doc.subarray(347, 357).toString("latin1"), "    29.640", "price in shekels");
    assert.deepEqual([...doc.subarray(357, 361)], [0xf9, 0x22, 0xe7, 0x20], 'line currency ש"ח');
    assert.equal(Buffer.from(files.files.heshin.dat, "base64").length, 0, "no new accounts");
    view = must(await pu.purchaseOrder(id));
    assert.equal(view.hashState, "sent");
    assert.ok(view.hashSentAt);
    assert.equal((await f.call("pending", {})).orders.length, 0, "sent is not pending any more");

    // איש ה־IT לשעבר קלט, הסוכן מצא את המסמך ומדווח את השורות שלו
    const report = await f.call("po-report", { batch: files.batch, results: [{ id, stockId: 99400, documentId: 17, lines: [agentLine({ number: String(o.number), price: 29.64, currency: 'ש"ח' })] }] });
    assert.equal(report.imported, 1);
    view = must(await pu.purchaseOrder(id));
    assert.equal(view.hashState, "verified");
    assert.ok(view.events.some((e) => /נקלטה בחשבשבת · מזהה 99400/.test(e.text)));
    assert.equal(((await raw(`select po_line_id from material_requests where id = $1`, [f.req]))[0] as any).po_line_id, 194500, "the request links to the real line");
    assert.equal(((await raw(`select status from tasks where id = $1`, [`purchase-hash-${id}`]))[0] as any).status, "done", "the failure task closes");
    assert.equal(view.send.blockers.some((b) => /חשבשבת/.test(b)), false, "the supplier mail no longer waits for Hashavshevet");
  } finally {
    pu.usePoRates(null);
  }
});

test("imported by hand before the agent got to it: reported as found, not sent again; not found after the import: failed with the reason; a different price in Hashavshevet is a mismatch; dry mode builds the file and marks nothing", async () => {
  const f = await setup();
  try {
    await f.settings(true);
    // נקלטה כבר ביד: הסוכן מצא מסמך מופק במספר שלנו
    const a = await f.approved();
    assert.equal(a.o.hashState, "queued");
    let report = await f.call("po-report", { batch: "before", results: [{ id: a.id, stockId: 99410, documentId: 17, before: true, lines: [agentLine({ number: String(a.o.number), docId: 99410, lineId: 194510, price: 8.1 })] }] });
    assert.equal(report.imported, 1);
    let view = must(await pu.purchaseOrder(a.id));
    assert.equal(view.hashState, "mismatch");
    assert.equal(view.hashDiff, "שורה 1: מחיר 8.1 בחשבשבת, 7.6 אצלנו");
    assert.ok(view.events.some((e) => /נמצאה שם עוד לפני השידור/.test(e.text)));
    // דיווח שני על אותה הזמנה — כבר לא בדרך, לא נוגעים
    report = await f.call("po-report", { batch: "x", results: [{ id: a.id, error: "לא נמצאה" }] });
    assert.equal(report.failed, 0);
    assert.equal(must(await pu.purchaseOrder(a.id)).hashState, "mismatch");

    // הזמנה שנייה (בקשה חדשה) — dry: קבצים לבדיקה, בלי סימון
    const req2 = crypto.randomUUID();
    const mat = ((await raw(`select material_id from material_requests where id = $1`, [f.req]))[0] as any).material_id;
    await raw(
      `insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by, requested_by_name, sent_at, hash_item) select $1, plant_id, center_id, material_id, 2, requested_by, requested_by_name, now(), hash_item from material_requests where id = $2`,
      [req2, f.req],
    );
    void mat;
    const { id: b } = must(await pu.purchaseDraft({ requestIds: [req2] }));
    const ob = must(await pu.purchaseOrder(b));
    must(await pu.purchaseOrderSave({ id: b, head: { ...ob.head, due: "2026-12-01" }, lines: ob.lines }));
    assert.equal(must(await pu.purchaseApprove({ id: b })).hashState, "queued");
    must(await api.setHashSyncMode({ mode: "dry" }));
    const dry = await f.call("po-files", { ids: [b] });
    assert.equal(dry.mode, "dry");
    assert.equal(dry.orders.length, 1);
    assert.equal(must(await pu.purchaseOrder(b)).hashState, "queued", "dry marks nothing");
    must(await api.setHashSyncMode({ mode: "live" }));

    // live: נשלחה, ואחרי הקליטה הסוכן לא מצא אותה
    const nb = must(await pu.purchaseOrder(b)).number;
    const sent = await f.call("po-files", { ids: [b], importOrders: [nb] });
    assert.equal(sent.orders.length, 1);
    report = await f.call("po-report", { batch: sent.batch, results: [{ id: b, error: "לא נמצאה בחשבשבת אחרי הקליטה — ראו את יומן השגיאות של Masofon2" }] });
    assert.equal(report.failed, 1);
    view = must(await pu.purchaseOrder(b));
    assert.equal(view.hashState, "failed");
    assert.match(view.hashError, /יומן השגיאות של Masofon2/);
    // נכשלה: אפשר לשנות (שמירה = אישור מחדש, ואז שוב לתור)
    const again = must(await pu.purchaseOrderSave({ id: b, head: view.head, lines: view.lines.map((l) => ({ ...l, qty: 4 })) }));
    assert.equal(again.status, "draft");
    assert.equal(again.hashState, "");
    assert.equal(must(await pu.purchaseApprove({ id: b })).hashState, "queued");
  } finally {
    pu.usePoRates(null);
  }
});

test("the purchasing module off: the agent gets no orders and the PO actions answer empty", async () => {
  const f = await setup();
  try {
    await f.settings(true);
    const { id } = await f.approved();
    must(await mods.setModule({ id: "purchasing", enabled: false }));
    assert.deepEqual((await f.call("pending", {})).orders, []);
    const files = await f.call("po-files", { ids: [id] });
    assert.equal(files.off, true);
    assert.deepEqual(files.orders, []);
  } finally {
    pu.usePoRates(null);
  }
});
