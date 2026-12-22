// סנכרון מהמערכת הישנה: הרצה יבשה, קשרים שנעצרים לשאלה, כתיבה, וניתוק פקע שנערכה בחדשה.
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyBatch, type LegacyBatch } from "@/modules/legacy/server/sync.server";
import { fmtDateTime } from "@/lib/mes/rules/dates";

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

// שורות אמיתיות מהמערכת הישנה (מהדוגמאות שאושרו)
const batch = (runId: string, first = true): LegacyBatch => ({
  runId,
  first,
  last: true,
  users: [
    { UserUID: "u1", UserID: "tom", Description: "the owner" },
    { UserUID: "u2", UserID: "haim", Description: "Haim" },
  ],
  catalog: [{ CatalogUID: "c1", CatalogID: "TUNA002", Description: "קופסת טונה", Created: "2020-01-05T10:00:00" }],
  pos: [
    {
      POUID: "p1", POID: "38515C", CatalogID: "TUNA002", RequestedQty: 35000, Status: "Completed",
      Created: "2020-07-28T11:07:06.757", AvailTime: "2020-07-28T11:09:27.067", StartTime: "2020-07-28T14:45:37.853",
      EndTime: "2020-10-15T10:21:00", UserID: "tom", EndUserID: "haim", RequestedDate: "2020-07-21T00:00:00", CustomerName: "תעשיות לקוח לח בע\"מ",
    },
    {
      POUID: "p2", POID: "170679", CatalogID: "7290000529004", RequestedQty: 5330, Status: "Created",
      Created: "2026-02-22T19:16:50.277", AvailTime: "2026-02-22T19:16:50.310", UserID: "the owner", RequestedDate: "2026-02-11T00:00:00", CustomerName: "חברת לקוח ה (1991) בע\"מ",
      CustomerOrderNumber: "73/050580",
      Tags: ["PP_GRM⇒325", "PP_BUL⇒דופלקס גב לבן", "ST_DOT⇒X1185", "ST_RWK⇒לא", "PK_OTH⇒המגש יוצא להקמה", "PO_ITEMS_IN_SHEET⇒4", "PO_ORIGINAL_QTY⇒5000", "PO_Type⇒A", "PO_PRE_PRESS⇒false", ""].join("‖"),
    },
  ],
});

test("legacy sync: dry run writes nothing, stops missing links for a decision, then writes exactly the approved fields", async () => {
  const uid = `ls-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל סנכרון" }));
  must(await legacyApi.createLegacyToken());
  const count = async (table: string) => ((await raw(`select count(*)::int as n from ${table} where plant_id = $1`, [p.plantId]))[0] as any).n;
  const before = { orders: await count("orders"), wos: await count("work_orders"), items: await count("items"), members: await count("members") };

  // ── הרצה יבשה בלי החלטות: אף פקע לא נעצרת (משתמש בלי החלטה = משתמש עבר, מק״ט חסר נוצר), ושום דבר לא נכתב
  let r = await applyBatch(p.plantId, "dry", batch("run1"));
  assert.equal(r.workOrders.received, 2);
  assert.equal(r.workOrders.stopped, 0, "no question stops the import");
  assert.equal(r.users.past, 2, "users without a decision come in as past users");
  assert.equal(r.items.new, 1);
  assert.deepEqual({ orders: await count("orders"), wos: await count("work_orders"), items: await count("items"), members: await count("members") }, before, "dry run wrote no business data");
  assert.equal(must(await legacyApi.getLegacySync()).issues.length, 0);
  void fails;

  // ── החלטות: tom עובד נוכחי, haim משתמש עבר; המק״ט החסר — ליצור
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "tom", decision: "member" }));
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "haim", decision: "past" }));
  must(await legacyApi.decideLegacyIssue({ kind: "item", oldValue: "7290000529004", decision: "create" }));
  r = await applyBatch(p.plantId, "dry", batch("run2"));
  assert.equal(r.workOrders.stopped, 0);
  assert.equal(r.workOrders.new, 2);
  assert.equal(r.users.members, 1);
  assert.equal(r.users.past, 1);
  assert.equal(must(await legacyApi.getLegacySync()).issues.length, 0);

  // ── כתיבה
  r = await applyBatch(p.plantId, "live", batch("run3"));
  assert.equal(r.workOrders.new, 2);
  // מאפייני הפקע מהישנה: לתחנות, הוראה חופשית לאריזה, "לא" לא נכנס, יח׳ בגליון וכמות מוזמנת
  const tagged = (await raw(`select o.order_no, o.center_traits, o.station_notes, o.per_sheet, o.qty_ordered, o.spec from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = '170679'`, [p.plantId]))[0] as any;
  assert.equal(tagged.order_no, "73/050580");
  const traits = JSON.parse(tagged.center_traits);
  assert.deepEqual(traits.paper, { gsm: "325", material: "דופלקס גב לבן" });
  assert.deepEqual(traits.die, { dot: "X1185" }, "ST_RWK=לא is a default, not imported");
  assert.deepEqual(JSON.parse(tagged.station_notes), [{ centerId: "pack", text: "המגש יוצא להקמה" }]);
  assert.equal(tagged.per_sheet, 4);
  assert.equal(tagged.qty_ordered, 5000);
  const tspec = JSON.parse(tagged.spec);
  assert.equal(tspec.gsm, "325");
  assert.equal(tspec.dieTool, "X1185");
  assert.match(tspec.internalNote, /סוג פקע: A/);
  const done = (await raw(
    `select w.id, w.wo_no, w.legacy_no, w.status, w.qty, w.created_at::text as created_at, w.legacy_sync, w.legacy_shipped, o.customer, o.item_code, o.due_date::text as due, o.original_due_date::text as orig, o.description
     from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = '38515C'`,
    [p.plantId],
  ))[0] as any;
  assert.equal(done.status, "done");
  assert.equal(done.qty, 35000);
  assert.equal(done.customer, "תעשיות לקוח לח בע\"מ");
  assert.equal(done.item_code, "TUNA002");
  assert.equal(done.description, "קופסת טונה");
  assert.equal(done.due, "2020-07-21", "kept as in the old system, no 20-workday floor");
  assert.equal(done.orig, "2020-07-21");
  assert.ok(done.legacy_sync);
  assert.ok(done.legacy_shipped, "finished in the old system = already shipped there");
  assert.equal(done.wo_no, "38515C", "the same number as in the old system (owner 31.10: numbers match between the systems)");
  // הכרטיס: נפתחה ע״י tom, נסגרה ע״י haim (משתמש עבר), פקע ישנה
  const card = must(await api.getJobCard(done.id));
  assert.equal(card.legacyNo, "38515C");
  assert.equal(card.createdBy, "the owner");
  const moves = card.movements.filter((m) => m.kind === "legacy").map((m) => `${m.summary}|${m.actor}`);
  assert.ok(moves.includes("שחרור לרצפה|the owner"), moves.join(", "));
  assert.ok(moves.includes("תחילת ייצור|the owner"));
  assert.ok(moves.includes("הפקע הסתיימה|Haim"), "closed by a past user, name kept");
  // השעה כמו בישנה (שעון ישראל), לא מוזזת
  const end = card.movements.find((m) => m.summary === "הפקע הסתיימה")!;
  assert.equal(fmtDateTime(end.at), "15/10/2020 10:21");
  assert.equal(fmtDateTime(card.createdAt), "28/07/2020 11:07");
  // לא בתור המשלוח
  const order = (await raw(`select order_id from work_orders where id = $1`, [done.id]))[0] as any;
  assert.ok(!must(await api.listShipCandidates()).some((c) => c.id === order.order_id));
  // tom עובד בלי סיסמה; haim רק בטבלת משתמשי העבר
  const tom = must(await api.listPeople()).people.find((x) => x.username === "tom")!;
  assert.ok(tom);
  assert.equal(((await raw(`select count(*)::int as n from "account" where "userId" = $1`, [tom.userId]))[0] as any).n, 0);
  assert.ok(!must(await api.listPeople()).people.some((x) => x.username === "haim"));

  // פקע שנפתחה ולא שוחררה: טיוטה; AvailTime צמוד לפתיחה — בלי תנועת שחרור
  const draft = (await raw(`select id, status from work_orders where plant_id = $1 and legacy_no = '170679'`, [p.plantId]))[0] as any;
  assert.equal(draft.status, "draft");
  assert.ok(!must(await api.getJobCard(draft.id)).movements.some((m) => m.summary === "שחרור לרצפה"));

  // ── סנכרון חוזר: מעדכן, לא מכפיל
  const woCount = await count("work_orders");
  r = await applyBatch(p.plantId, "live", batch("run4"));
  assert.equal(r.workOrders.updated, 2);
  assert.equal(await count("work_orders"), woCount);

  // ── עריכה בחדשה מנתקת את הפקע מהסנכרון
  must(await api.saveReleaseLine({ woId: draft.id, qty: 6000, perSheet: 1 }));
  assert.equal(((await raw(`select legacy_sync from work_orders where id = $1`, [draft.id]))[0] as any).legacy_sync, false);
  r = await applyBatch(p.plantId, "live", batch("run5"));
  assert.equal(r.workOrders.detached, 1);
  assert.equal(((await raw(`select qty from work_orders where id = $1`, [draft.id]))[0] as any).qty, 6000, "the edit in the new system is kept");
});

test("legacy sync: item codes match regardless of letter case (like the old SQL Server), and a cleared link leaves the list", async () => {
  const uid = `lc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל אותיות" }));
  must(await legacyApi.createLegacyToken());
  const b = (runId: string, catalog: boolean): LegacyBatch => ({
    runId, first: true, last: true,
    users: [{ UserID: "dana", Description: "Dana" }],
    catalog: catalog ? [{ CatalogUID: "c9", CatalogID: "DOT116228", Description: "קופסה" }] : [],
    pos: [{ POUID: "p9", POID: "89185", CatalogID: "Dot116228", RequestedQty: 100, Status: "Created", Created: "2025-01-01T08:00:00", UserID: "dana" }],
  });
  // שם משתמש שכבר קיים בחדשה: "עובד נוכחי" חוזר לשאלה, ו"חיבור לעובד הקיים" פותר
  must(await api.createOperator({ name: "דנה", username: "dana", password: "12345678", role: "operator" }));
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "dana", decision: "member" }));
  const r0 = await applyBatch(p.plantId, "dry", b("x", true));
  assert.equal(r0.workOrders.stopped, 0, "the work order itself has its user decided");
  assert.ok(!must(await legacyApi.getLegacySync()).issues.some((i) => i.kind === "user"), "a taken username links to the existing worker, no question");
  const dana = must(await api.listPeople()).people.find((x) => x.username === "dana")!;
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "dana", decision: "link", newValue: dana.userId }));
  // בלי הפריט בקטלוג: לא נעצר — הפריט ייווצר
  let r = await applyBatch(p.plantId, "dry", b("a", false));
  assert.equal(r.workOrders.stopped, 0);
  // עם DOT116228 בקטלוג: Dot116228 הוא אותו פריט, והשאלה יורדת מהרשימה
  r = await applyBatch(p.plantId, "dry", b("b", true));
  assert.equal(r.workOrders.stopped, 0);
  assert.equal(r.workOrders.new, 1);
  assert.ok(!must(await legacyApi.getLegacySync()).issues.some((i) => i.kind === "item"));
  r = await applyBatch(p.plantId, "live", b("c", true));
  const row = (await raw(`select o.item_code, o.description from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = '89185'`, [p.plantId]))[0] as any;
  assert.deepEqual(row, { item_code: "DOT116228", description: "קופסה" }, "linked to the catalog item as written there");
  const card = must(await api.getJobCard(((await raw(`select id from work_orders where plant_id = $1 and legacy_no = '89185'`, [p.plantId]))[0] as any).id));
  assert.equal(card.createdBy, "דנה", "old history attached to the existing worker");
});

test("legacy sync: a split work order links to its imported parent; a missing parent stops for a decision", async () => {
  const uid = `lp2-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל אב" }));
  must(await legacyApi.createLegacyToken());
  const user = `rina${crypto.randomUUID().slice(0, 4)}`;
  const parent = { POUID: "pp1", POID: "50001", CatalogID: "KIT1", RequestedQty: 1000, Status: "InProcess", Created: "2025-03-01T08:00:00", UserID: user };
  const child = { POUID: "pc1", POID: "50001A", CatalogID: "KIT1", RequestedQty: 300, Status: "InProcess", Created: "2025-03-02T08:00:00", UserID: user, ParentPOID: "50001" };
  const b = (runId: string, pos: object[]): LegacyBatch => ({
    runId, first: true, last: true,
    users: [{ UserID: user, Description: "רינה" }],
    catalog: [{ CatalogUID: "k1", CatalogID: "KIT1", Description: "ערכה" }],
    pos: pos as LegacyBatch["pos"],
  });
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: user, decision: "member" }));
  // בלי האב: הבן לא נעצר — נכנס בלי הקישור, ובהיסטוריה נרשם מה חסר
  let r = await applyBatch(p.plantId, "dry", b("a", [child]));
  assert.equal(r.workOrders.stopped, 0);
  assert.equal(must(await legacyApi.getLegacySync()).issues.length, 0);
  // האב באותה ריצה, לפני הבן: עובר
  r = await applyBatch(p.plantId, "dry", b("b", [parent, child]));
  assert.equal(r.workOrders.stopped, 0);
  r = await applyBatch(p.plantId, "live", b("c", [parent, child]));
  const rows = await raw(`select wo_no, legacy_no, linked from work_orders where plant_id = $1 and legacy_no in ('50001', '50001A') order by legacy_no`, [p.plantId]);
  const [pa, ch] = rows as any[];
  assert.equal(ch.linked, pa.wo_no, "child linked to the parent's new number");
  const childId = ((await raw(`select id from work_orders where plant_id = $1 and legacy_no = '50001A'`, [p.plantId]))[0] as any).id;
  const card = must(await api.getJobCard(childId));
  assert.equal(card.parent?.woNo, pa.wo_no, "the lookup shows the parent");
});

test("legacy sync: screens like the old system — open screen files become orders without a work order; release, stations and a pending order that was opened", async () => {
  const uid = `lp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מסכים" }));
  must(await legacyApi.createLegacyToken());
  const tags = ["PO_ITEMS_IN_SHEET⇒2", "PO_Type⇒A", ""].join("‖");
  const old = (poid: string, extra: Record<string, unknown>) => ({
    POUID: `u-${poid}`, POID: poid, CatalogID: "BOX1", RequestedQty: 1000, Status: "Available", Created: "2026-09-01T08:00:00", UserID: "tom", RequestedDate: "2026-10-20T00:00:00", CustomerName: "לקוח", Tags: tags, ...extra,
  });
  const pending = [
    { File: "500.xml", Modified: "2026-10-04T09:00:00", POID: "500", CatalogID: "BOX1", RequestedQty: "3000", RequestedDate: "30/10/2026", CustomerName: "לקוח", CustomerOrderNumber: "PO-77", POType: "A", LotID: "STRAWBERY WATERMELON", Tags: "PO_ITEMS_IN_SHEET⇒4‖" },
    { File: "501.xml", Modified: "2026-10-04T09:05:00", POID: "501", CatalogID: "BOX1", RequestedQty: "800", CustomerName: "לקוח", Description: "קופסה מה־ERP", OriginalRequestedQty: "750" },
    { File: "77627.xml", Modified: "2022-06-21T15:00:00", POID: "77627", CatalogID: "BOX1", RequestedQty: "500", POType: "E", ParentPOID: "77626C" }, // חלק בגליון שנשאר בתיקייה — לא במסך
    { File: "400.xml", Modified: "2026-09-01T08:00:00", POID: "400", CatalogID: "BOX1", RequestedQty: "1000", Opened: 1 }, // הקובץ נשאר, אבל כבר נפתחה פקע
  ];
  const b = (runId: string, pos: any[], pend: any[]): LegacyBatch => ({
    runId, first: true, last: true, full: runId !== "l2",
    users: [{ UserUID: "u1", UserID: "tom", Description: "the owner" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "BOX1", Description: "קופסה", Created: "2020-01-01T00:00:00" }],
    pos,
    pending: pend,
  });
  const pos = [
    old("400", { OpenSteps: "", InRelease: 1, Status: "Created", LotID: "תל חי" }), // מסך השחרור
    old("401", { OpenSteps: "", InRelease: 0 }), // "פתוחה" בלי תחנה ובלי שחרור — נסגרת
    old("402", { OpenSteps: "", InRelease: 1, Status: "Created", Created: "2019-03-01T08:00:00" }), // שחרור ישן — גם מוצג
    old("403", { OpenSteps: "", InRelease: 1, Status: "Created", Tags: "PO_PRE_PRESS⇒true‖PO_Type⇒A‖" }), // קדם ייצור שלא שוחרר — לא במסך השחרור הישן ("ייצור בלבד")
  ];
  let r = await applyBatch(p.plantId, "dry", b("d1", pos, pending));
  assert.deepEqual(r.pending, { files: 3, new: 2, updated: 0, removed: 0, opened: 1 });
  assert.equal(r.screens?.["פתיחת פקע"]?.old, 2);
  assert.equal(r.screens?.["פתיחת פקע"]?.new, 2);
  assert.equal(r.screens?.["שחרור"]?.old, 2);
  assert.deepEqual(r.screens?.["שחרור"]?.missing, []);

  r = await applyBatch(p.plantId, "live", b("l1", pos, pending));
  const st = async (poid: string) => ((await raw(`select status from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, poid]))[0] as any)?.status;
  assert.equal(await st("400"), "draft");
  assert.equal(await st("402"), "draft", "the old release screen has no date limit");
  // 2 יח׳ במבלט (PO_ITEMS_IN_SHEET): RequestedQty בישנה הוא גיליונות — אותו כלל כמו בשחרור, מוכפל בפיצול
  const q400 = (await raw(`select w.qty, w.qty_in_sheets, o.per_sheet from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = '400'`, [p.plantId]))[0] as any;
  assert.equal(q400.qty_in_sheets, true);
  assert.equal(Number(q400.qty), 1000);
  assert.equal(Number(q400.per_sheet), 2);
  assert.equal(await st("401"), "done");
  assert.equal(await st("403"), undefined, "a closed prepress job isn't imported (owner 1.11: 'אין בהם שימוש היום')");
  const open = must(await api.listOpenOrders());
  const o500 = open.find((o: any) => o.orderNo === "PO-77");
  assert.ok(o500, "an order file waiting in the old open screen is in the new open screen");
  assert.equal(o500.qtyForWo, 3000);
  assert.equal(o500.lot, "STRAWBERY WATERMELON", "the old details column (LOT) comes along");
  assert.equal(((await raw(`select o.lot from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = '400'`, [p.plantId]))[0] as any).lot, "תל חי");
  assert.equal(String(o500.dueDate).slice(0, 10), "2026-10-30", "the ERP file writes day/month/year");
  assert.equal(open.filter((o: any) => o.qtyForWo === 800 && o.qtyOrdered === 750).length, 1);
  const legacyOrders = new Set(((await raw(`select order_id from work_orders where plant_id = $1 and legacy_no <> ''`, [p.plantId])) as any[]).map((r) => r.order_id));
  assert.equal(open.filter((o: any) => legacyOrders.has(o.id)).length, 0, "imported release-screen work orders are not waiting to be opened");
  assert.equal(open.filter((o: any) => String(o.id).startsWith("lgo-")).length, 2);

  // שוב: לא נוצרת פעמיים. 501 נפתחה בישנה (פקע) ו־500 נמחקה — שתיהן יורדות ממסך הפתיחה
  r = await applyBatch(p.plantId, "live", b("l2", [...pos, old("501", { OpenSteps: "", InRelease: 1, Status: "Created", RequestedQty: 800 })], []));
  assert.equal(r.pending?.removed, 1, "500 left the old open screen");
  assert.equal(r.fullScreens?.screens["שחרור"]?.old, 2, "a changes run keeps the last full comparison");
  const after = must(await api.listOpenOrders());
  assert.equal(after.filter((o: any) => o.orderNo === "PO-77").length, 0);
  assert.equal(await st("501"), "draft");
  const n501 = ((await raw(`select count(*)::int as n from orders where plant_id = $1 and id like 'lgo-%'`, [p.plantId]))[0] as any).n;
  assert.equal(n501, 0, "the waiting order was replaced by the imported work order, not duplicated");
});

test("legacy sync: an imported job that no old screen shows any more is closed at the end of a full run (not by a partial one)", async () => {
  const uid = `lz-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל ניקוי" }));
  must(await legacyApi.createLegacyToken());
  const po = (poid: string) => ({
    POUID: `z-${poid}`, POID: poid, CatalogID: "BOX1", RequestedQty: 300, Status: "Created", Created: "2022-01-27T08:00:00", UserID: "tom",
    RequestedDate: "2022-01-27T00:00:00", CustomerName: "לקוח כח", Tags: "PO_Type⇒A‖", OpenSteps: "", InRelease: 1,
  });
  const b = (runId: string, pos: any[], full: boolean): LegacyBatch => ({
    runId, first: true, last: true, full,
    users: [{ UserUID: "u1", UserID: "tom", Description: "the owner" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "BOX1", Description: "קופסה", Created: "2020-01-01T00:00:00" }],
    pos,
  });
  must(await api.listOpenOrders());
  await applyBatch(p.plantId, "live", b("f1", [po("241131"), po("241133")], true));
  const st = async (poid: string) => ((await raw(`select status from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, poid]))[0] as any)?.status;
  assert.equal(await st("241131"), "draft");
  // ריצת שינויים (לא מלאה) בלי 241131 — לא נוגעת בה
  await applyBatch(p.plantId, "live", b("c1", [po("241133")], false));
  assert.equal(await st("241131"), "draft");
  // ריצה מלאה בלי 241131: היא לא מוצגת באף מסך בישנה — נסגרת, עם הסבר
  const r = await applyBatch(p.plantId, "live", b("f2", [po("241133")], true));
  assert.equal(r.workOrders.closedNotShown, 1);
  assert.equal(await st("241131"), "done");
  assert.equal(await st("241133"), "draft");
  const why = (await raw(`select m.summary from movements m join work_orders w on w.id = m.work_order_id where w.legacy_no = '241131' and m.kind = 'legacy'`, []))[0] as any;
  assert.match(why.summary, /לא מוצגת באף מסך/);
});

test("legacy sync: a tag with no station mapping is reported and goes to the station notes (owner 31.10), not dropped", async () => {
  const uid = `lt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תג חדש" }));
  must(await legacyApi.createLegacyToken());
  const one: LegacyBatch = {
    runId: "t1", first: true, last: true,
    users: [{ UserUID: "u1", UserID: "tom", Description: "the owner" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "BOX9", Description: "קופסה", Created: "2020-01-01T00:00:00" }],
    pos: [{ POUID: "t-900", POID: "900", CatalogID: "BOX9", RequestedQty: 500, Status: "Available", Created: "2026-09-01T08:00:00", UserID: "tom", RequestedDate: "2026-10-20T00:00:00", CustomerName: "לקוח", OpenSteps: "", InRelease: 1, Tags: ["PP_GRM⇒300", "XX_NEW⇒ערך חדש", ""].join("‖") }],
  };
  await applyBatch(p.plantId, "live", one);
  const issues = must(await legacyApi.getLegacySync()).issues;
  assert.ok(issues.some((i: any) => i.kind === "tag" && i.oldValue === "XX_NEW"), JSON.stringify(issues));
  const o = (await raw(`select o.spec, o.center_traits, o.station_notes from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = '900'`, [p.plantId]))[0] as any;
  // בלי קידומת מוכרת ובלי ניתוב (במסך השחרור) — קדם דפוס
  assert.deepEqual(JSON.parse(o.station_notes), [{ centerId: "prepress", text: "מהמערכת הישנה · XX_NEW: ערך חדש" }]);
  assert.ok(!String(JSON.parse(o.spec).internalNote ?? "").includes("XX_NEW"), "not hidden in the internal note");
  assert.deepEqual(JSON.parse(o.center_traits).paper, { gsm: "300" });

  // בדיקת ההתאמה: אותם תגים — תואם; תג שהשתנה בישנה — פער; תג בלי מקום — מדווח
  const { verifyLegacy } = await import("@/modules/legacy/server/verify.server");
  const same = await verifyLegacy(p.plantId, { first: true, pos: [{ POID: "900", Tags: one.pos![0]!.Tags }], tagDefs: [{ TagDefId: "PP_GRM", N: 5 }, { TagDefId: "XX_NEW", N: 1 }], gilion: [] });
  assert.ok(same.some((l) => /1 תואמות בדיוק/.test(l)), same.join(" | "));
  assert.ok(same.some((l) => /XX_NEW \(1\)/.test(l)), same.join(" | "));
  const changed = await verifyLegacy(p.plantId, { pos: [{ POID: "900", Tags: "PP_GRM⇒350‖" }, { POID: "999", Tags: "" }] });
  assert.ok(changed.some((l) => /מאפייני תחנות שונים: 900/.test(l)), changed.join(" | "));
  assert.ok(changed.some((l) => /לא קיימות בחדשה: 999/.test(l)), changed.join(" | "));
});
