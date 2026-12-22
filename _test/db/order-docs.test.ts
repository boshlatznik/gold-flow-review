// קובץ ההזמנה של הלקוח מכל שלב של הפקע (הבעלים 16.12.2026): עד עכשיו הקובץ נשמר (order_files / mail_files) ואף מסך לא החזיר אותו.
// הבדיקה: פקע / שורה / קוד הזמנה מוצאים את הקובץ שהועלה ואת קובצי ה־PDF של המייל שממנו נפתחה, בלי לוגו ובלי כפילויות; קוד דומה
// (26/00012 מול 26/000123) לא מתבלבל; פקע מאוחדת מוצאת את ההזמנות של הפריטים; עובד רצפה ומפעל אחר לא מקבלים כלום.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { getOrderFile, listOrderFiles } from "@/lib/mes/api/order-docs";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const call = <T,>(fn: unknown, data: unknown) => (fn as (a: unknown) => Promise<R<T>>)(data);

async function seed() {
  const uid = `od-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קובצי הזמנה" }));
  const plantId = p.plantId;
  const box = `box-${uid}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source) values ($1, $2, 'gmail', 'orders@t.test', 'connected', 'gmail')`, [box, plantId]);
  const order = async (code: string, orderNo: string) => {
    const id = crypto.randomUUID();
    await raw(
      `insert into orders (id, plant_id, job_no, order_no, order_code, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by) values ($1, $2, $3, $4, $5, 'לקוח', 'X1', 'פריט', 1, 1, 1, '2026-12-30', 't')`,
      [id, plantId, `J${id.slice(0, 6)}`, orderNo, code],
    );
    return id;
  };
  const wo = async (orderId: string, no: string) => {
    const id = crypto.randomUUID();
    await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, $3, $4, 1, 1, 'open', 't')`, [id, plantId, no, orderId]);
    return id;
  };
  const mail = async (result: string, files: { name: string; mime: string; body: string; size?: number }[], status = "approved") => {
    const m = crypto.randomUUID();
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, from_address, subject) values ($1, $2, $3, $4, 'a@t.test', 'הזמנה')`, [m, plantId, box, `g-${m}`]);
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, status, result) values ($1, $2, $3, 'new_order', $4, $5)`, [crypto.randomUUID(), plantId, m, status, result]);
    for (const f of files) {
      const b = Buffer.from(f.body);
      await raw(`insert into mail_files (id, plant_id, message_id, name, mime, size, data) values ($1, $2, $3, $4, $5, $6, $7)`, [crypto.randomUUID(), plantId, m, f.name, f.mime, f.size ?? b.length, b.toString("base64")]);
    }
    return m;
  };
  const upload = async (orderNo: string, name: string, body: string) => {
    await raw(`insert into order_files (id, plant_id, order_no, file_name, mime, data) values ($1, $2, $3, $4, 'application/pdf', $5)`, [crypto.randomUUID(), plantId, orderNo, name, Buffer.from(body).toString("base64")]);
  };
  return { uid, plantId, order, wo, mail, upload };
}

test("an order opened from mail and an order with a dragged file: the job finds its own files, without logos, duplicates or a look-alike code", async () => {
  const s = await seed();
  const a = await s.order("26/00012", "PO-555");
  const other = await s.order("26/000123", "PO-777");
  const jobA = await s.wo(a, "1009001");
  await s.mail("נפתחה הזמנה 26/00012 · פקעות 1009001", [
    { name: "PO-555.pdf", mime: "application/pdf", body: "%PDF order 555" },
    { name: "image001.png", mime: "image/png", body: "logo" },
    { name: "art_1UP.pdf", mime: "application/pdf", body: "big", size: 9_000_000 },
  ]);
  // a forwarded copy of the same mail: the same file once
  await s.mail("נפתחה הזמנה 26/00012", [{ name: "PO-555.pdf", mime: "application/pdf", body: "%PDF order 555" }]);
  await s.mail("נפתחה הזמנה 26/000123 · פקעות 1009002", [{ name: "PO-777.pdf", mime: "application/pdf", body: "%PDF order 777" }]);
  // a proposal still waiting is not an opened order
  await s.mail("", [{ name: "waiting.pdf", mime: "application/pdf", body: "%PDF waiting" }], "pending");
  await s.upload("PO-555", "scan.pdf", "%PDF scan of 555");
  asUser(s.uid);

  for (const ref of [{ woId: jobA }, { orderId: a }, { orderCode: "26/00012" }]) {
    const docs = must(await call<{ id: string; name: string; source: string }[]>(listOrderFiles, ref));
    assert.deepEqual(docs.map((d) => d.name).sort(), ["PO-555.pdf", "scan.pdf"], JSON.stringify(ref));
    assert.deepEqual(docs.map((d) => d.source).sort(), ["mail", "upload"]);
    for (const d of docs) {
      const f = must(await call<{ name: string; data: string }>(getOrderFile, { ...ref, id: d.id }));
      assert.equal(Buffer.from(f.data, "base64").toString(), d.name === "scan.pdf" ? "%PDF scan of 555" : "%PDF order 555");
    }
  }
  // the other order's file is not reachable through this job, even with its id
  const otherDocs = must(await call<{ id: string; name: string }[]>(listOrderFiles, { orderId: other }));
  assert.deepEqual(otherDocs.map((d) => d.name), ["PO-777.pdf"]);
  const crossed = await call(getOrderFile, { woId: jobA, id: otherDocs[0]!.id });
  assert.equal(crossed.ok, false);
});

test("a merged job finds the orders of its parts; a floor worker and another plant get nothing", async () => {
  const s = await seed();
  const a = await s.order("26/00040", "");
  const b = await s.order("26/00041", "PO-B");
  const parent = await s.wo(a, "COMB/0001");
  await raw(`insert into wo_parts (id, plant_id, parent_wo_id, order_id, item_code, description, qty, ups) values ($1, $2, $3, $4, 'X2', 'פריט ב', 1, 1)`, [crypto.randomUUID(), s.plantId, parent, b]);
  await s.upload("26/00040", "a.pdf", "%PDF a"); // no customer number: kept under the internal code
  await s.mail("נפתחה הזמנה 26/00041", [{ name: "b.pdf", mime: "application/pdf", body: "%PDF b" }]);
  asUser(s.uid);
  const docs = must(await call<{ id: string; name: string }[]>(listOrderFiles, { woId: parent }));
  assert.deepEqual(docs.map((d) => d.name).sort(), ["a.pdf", "b.pdf"]);

  const worker = `odw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'עובד', $2, true)`, [worker, `${worker}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'עובד', 'operator', '')`, [worker, s.plantId]);
  asUser(worker);
  assert.equal((await call(listOrderFiles, { woId: parent })).ok, false, "floor workers don't see customer orders (prices)");
  assert.equal((await call(getOrderFile, { woId: parent, id: docs[0]!.id })).ok, false);

  const t2 = await seed();
  asUser(t2.uid);
  assert.deepEqual(must(await call<unknown[]>(listOrderFiles, { woId: parent })), [], "another plant's job is not found");
  assert.equal((await call(getOrderFile, { woId: parent, id: docs[0]!.id })).ok, false);
});

test("order-docs.server is imported statically only by .server.ts files", async () => {
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name)) files.push(path);
    }
  };
  walk("src");
  const offenders = files.filter((f) => !f.endsWith(".server.ts") && /^import (?!type)[^\n]*order-docs\.server/m.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders, [], offenders.join(", "));
});
