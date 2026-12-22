// הזמנות ישנות (החלטת המשתמש 14.10.2026): מחיקה עד 2019, ארכיון עד 2023, ובשוטף 18 חודשים אחרונים בלשונית "הזמנות".
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyBatch, type LegacyBatch } from "@/modules/legacy/server/sync.server";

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

async function plant(name: string) {
  const uid = `oa-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return { ...must(await api.bootstrap({ plantName: name })), uid };
}
const no = () => String(600000 + Math.floor(Math.random() * 99999));
async function order(due: string) {
  const jobNo = no();
  const { id } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  await raw(`update orders set due_date = $2 where id = $1`, [id, due]);
  return { id, jobNo };
}
/** מה שהמיגרציה 0092 עושה בהעלאה — על הנתונים של הבדיקה */
async function archiveLikeDeploy() {
  const sqlText = fs.readFileSync("migrations/0092_orders_archive.sql", "utf8");
  const update = sqlText.slice(sqlText.indexOf("update orders"));
  await raw(update.replace(/;\s*$/, ""));
}

test("speed 2.11: the orders tab gets only what it shows (4,186 orders were 14MB on every opening of /manage); the fields it does show are as before", async () => {
  await plant("מפעל רשימה");
  const a = await order("2026-11-20");
  await raw(`update orders set spec = $2, station_notes = $3, details = $4 where id = $1`, [a.id, JSON.stringify({ productKind: "קופסה", material: "דופלקס 300", notes: "ה".repeat(700) }), JSON.stringify([{ centerId: "print", text: "ה".repeat(500) }]), "פ".repeat(500)]);
  const [row] = must(await api.listOrders({ year: 0 })).filter((o) => o.id === a.id);
  assert.deepEqual(row, {
    id: a.id,
    jobNo: a.jobNo,
    customer: "לקוח",
    itemCode: `IT-${a.jobNo}`,
    description: "מוצר",
    qtyOrdered: 1000,
    dueDate: "2026-11-20",
    dueWaiting: false,
    originalDueDate: "2026-11-20",
    spec: { productKind: "קופסה", material: "דופלקס 300" },
    archived: false,
    aux: false,
  });
  assert.ok(JSON.stringify(row).length < 400, "a row stays small whatever the order carries");
});

test("old orders: through 2023 archived (hidden from the orders tab, opening and release, kept for history — a job on the floor stays); the tab shows the last 18 months, a chosen year shows all of it; the owner deletes through 2019 after a preview with the exact count, jobs with production history stay", async () => {
  const p = await plant("מפעל ארכיון");
  const draft2019 = await order("2019-05-01");
  const { id: woA } = must(await api.advanceOrder({ orderId: draft2019.id, qty: 1000, gross: 1000 }));
  const bare2019 = await order("2019-08-01");
  const released2019 = await order("2019-09-01");
  const { id: woC } = must(await api.advanceOrder({ orderId: released2019.id, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId: woC, centers: ["print"] }));
  must(await api.releaseWork([woC]));
  const old2022 = await order("2022-03-01");
  const { id: woD } = must(await api.advanceOrder({ orderId: old2022.id, qty: 1000, gross: 1000 }));
  const now = await order(new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10));
  await archiveLikeDeploy();

  const archived = async (id: string) => Boolean(((await raw(`select archived_at from orders where id = $1`, [id]))[0] as any)?.archived_at);
  assert.equal(await archived(old2022.id), true);
  assert.equal(await archived(draft2019.id), true);
  assert.equal(await archived(released2019.id), false, "a job on the floor is not hidden");
  assert.equal(await archived(now.id), false);

  const tab = must(await api.listOrders({ year: 0 })).map((o) => o.id);
  assert.ok(tab.includes(now.id) && !tab.includes(old2022.id) && !tab.includes(draft2019.id), "the tab: last 18 months only");
  const y2022 = must(await api.listOrders({ year: 2022 }));
  assert.deepEqual(y2022.map((o) => o.id), [old2022.id]);
  assert.equal(y2022[0]!.archived, true, "a chosen year shows its archive, marked");
  const years = must(await api.orderYears());
  assert.deepEqual(years.find((y) => y.year === 2019), { year: 2019, total: 3, archived: 2 });
  const release = must(await api.listRelease()).map((r) => r.id);
  assert.ok(!release.includes(woD) && !release.includes(woA), "archived drafts are not on the release screen");
  const open = must(await api.listOpenOrders()).map((o) => o.id);
  assert.ok(!open.includes(bare2019.id), "an archived order does not wait for opening");

  // מחיקה עד 2019: תצוגה מקדימה, מספר מדויק, ורק אז
  const preview = must(await api.previewPurge({ through: 2019 }));
  assert.deepEqual([preview.delete, preview.keep], [2, 1], "the draft and the bare order go, the released job stays");
  fails(await api.purgeOldOrders({ through: 2019, confirm: 5 }), /המספר השתנה/);
  const done = must(await api.purgeOldOrders({ through: 2019, confirm: 2 }));
  assert.deepEqual(done, { deleted: 2, kept: 1, deliveries: 0 });
  const left = (await raw(`select id from orders where id = any($1)`, [[draft2019.id, bare2019.id, released2019.id]])) as { id: string }[];
  assert.deepEqual(left.map((r) => r.id), [released2019.id]);
  assert.equal(((await raw(`select count(*)::int as n from work_orders where id = $1`, [woA]))[0] as any).n, 0, "its draft too");
  fails(await api.previewPurge({ through: new Date().getFullYear() }), /לפחות שנתיים/);
  // רק הבעלים
  await raw(`update members set roles = 'admin' where user_id = $1 and plant_id = $2`, [p.uid, p.plantId]);
  fails(await api.previewPurge({ through: 2019 }), /לא בתפקיד שלך/);
});

test("a job deleted here is not brought back by the old-system sync (the map remembers it, the row is gone — skipped)", async () => {
  const p = await plant("מפעל מחיקה וסנכרון");
  must(await legacyApi.createLegacyToken());
  const batch = (runId: string): LegacyBatch => ({
    runId,
    first: true,
    last: true,
    users: [{ UserUID: "u1", UserID: "tom", Description: "the owner" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "OLD-1", Description: "מוצר ישן", Created: "2018-01-05T10:00:00" }],
    pos: [{ POUID: "p9", POID: "99001", CatalogID: "OLD-1", RequestedQty: 1000, Status: "Created", Created: "2018-03-01T10:00:00", AvailTime: "2018-03-01T10:00:00", UserID: "tom", RequestedDate: "2018-04-01T00:00:00", CustomerName: "לקוח ישן" }],
  });
  await applyBatch(p.plantId, "live", batch("r1"));
  const wo = ((await raw(`select id, order_id from work_orders where plant_id = $1 and legacy_no = '99001'`, [p.plantId]))[0] as any);
  assert.ok(wo, "imported");
  await raw(`delete from work_orders where id = $1`, [wo.id]);
  await raw(`delete from orders where id = $1`, [wo.order_id]);
  const r = await applyBatch(p.plantId, "live", batch("r2"));
  assert.equal(((await raw(`select count(*)::int as n from work_orders where plant_id = $1 and legacy_no = '99001'`, [p.plantId]))[0] as any).n, 0, "not recreated");
  assert.ok(r.workOrders.detached >= 1);
});

test("purge modes (owner 25.10: \"באג שלא מאפשר למחוק את השנים שלפני\" → \"תאפשר את כל המצבים, יהיה בחירה\"): old years whose jobs all have history — 'with history' deletes them with their job, steps and reports but keeps an order that has a delivery note; 'all' deletes the note too, except a note that also carries a newer order; 'archive' only hides", async () => {
  const p = await plant("מפעל מצבי ניקוי");
  const job = async (due: string) => {
    const o = await order(due);
    const { id: woId } = must(await api.advanceOrder({ orderId: o.id, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId, centers: ["print"] }));
    must(await api.releaseWork([woId]));
    return { ...o, woId };
  };
  const note = async (docNo: string, orders: { id: string; jobNo: string }[]) => {
    const id = crypto.randomUUID();
    await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, $3, 'לקוח', 'issued')`, [id, p.plantId, docNo]);
    for (const o of orders) await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, job_no) values ($1, $2, $3, 'IT', 'מוצר', 100, $4)`, [crypto.randomUUID(), id, o.id, o.jobNo]);
    return id;
  };
  const made = await job("2018-03-01"); // ייצור בלי תעודה
  const shipped = await job("2018-04-01"); // עם תעודה משלה
  const mixedOld = await job("2018-05-01"); // בתעודה עם הזמנה חדשה
  const fresh = await job(new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10));
  const ownNote = await note("18/M00001", [shipped]);
  const mixedNote = await note("18/M00002", [mixedOld, fresh]);
  const exists = async (table: string, id: string) => Number(((await raw(`select count(*)::int as n from ${table} where id = $1`, [id]))[0] as { n: number }).n) === 1;

  // בלי היסטוריה (כמו קודם) — אף אחת
  assert.equal(must(await api.previewPurge({ through: 2018 })).delete, 0, "the old rule keeps them all — what the owner hit");
  // ארכיון: רק מסתיר
  const arch = must(await api.previewPurge({ through: 2018, mode: "archive" }));
  assert.deepEqual([arch.delete, arch.deliveries], [3, 0]);
  must(await api.purgeOldOrders({ through: 2018, mode: "archive", confirm: 3 }));
  assert.ok(await exists("orders", made.id), "archive deletes nothing");
  assert.equal(must(await api.previewPurge({ through: 2018, mode: "archive" })).delete, 0, "already archived");
  // עם היסטוריה, בלי תעודות: הזמנה + הפקע + השלבים שלה נמחקים; שתי ההזמנות עם תעודה נשארות
  const hist = must(await api.previewPurge({ through: 2018, mode: "history" }));
  assert.deepEqual([hist.delete, hist.keep, hist.deliveries], [1, 2, 0]);
  fails(await api.purgeOldOrders({ through: 2018, mode: "history", confirm: 3 }), /המספר השתנה/);
  assert.deepEqual(must(await api.purgeOldOrders({ through: 2018, mode: "history", confirm: 1 })), { deleted: 1, kept: 2, deliveries: 0 });
  assert.equal(await exists("orders", made.id), false);
  assert.equal(await exists("work_orders", made.woId), false, "its job too");
  assert.equal(Number(((await raw(`select count(*)::int as n from route_steps where work_order_id = $1`, [made.woId]))[0] as { n: number }).n), 0, "and its steps");
  // הכל: התעודה שלה בלבד נמחקת עם ההזמנה; תעודה עם הזמנה חדשה — נשארת, וגם ההזמנה הישנה שבה
  const all = must(await api.previewPurge({ through: 2018, mode: "all" }));
  assert.deepEqual([all.delete, all.keep, all.deliveries], [1, 1, 1]);
  assert.deepEqual(must(await api.purgeOldOrders({ through: 2018, mode: "all", confirm: 1 })), { deleted: 1, kept: 1, deliveries: 1 });
  assert.equal(await exists("orders", shipped.id), false);
  assert.equal(await exists("deliveries", ownNote), false, "its own note is gone");
  assert.ok(await exists("deliveries", mixedNote), "a note with a newer order stays");
  assert.ok((await exists("orders", mixedOld.id)) && (await exists("orders", fresh.id)));
});
