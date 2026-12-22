// אצווה חיה מהמערכת הישנה ובדיקת התור של המייל (T1, f55ef733). הבדיקה רצה בחיבור משלה, ולכן אחרי ה־commit של האצווה:
// בתוך הטרנזקציה היא לא ראתה את הפקעות שהאצווה כתבה, ובמסד עם חיבור אחד (PGlite) חיכתה לטרנזקציה עד שנסגרה אחרי 90 שניות —
// כל בדיקה שמריצה אצווה חיה נתקעה, והריצה השבועית לא הסתיימה בזמן (24.11.2026).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyBatch, type LegacyBatch } from "@/modules/legacy/server/sync.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("a live batch finishes at once, and the mail queue check after it sees the job the batch just wrote", async () => {
  const uid = `lr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל סנכרון ותור" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [p.plantId, `m-${uid}`]);
  const boxId = `box-${uid}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  const mid = `m-${uid}`;
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, 'user73@example.com', 'הזמנה 7712345', 'מצורפת הזמנה', 'processed', '[]')`,
    [mid, p.plantId, boxId, `g-${mid}`],
  );
  const proposal = `pr-${uid}`;
  const order = { customer: "לקוח", taxId: "", orderNo: "7712345", lines: [{ itemCode: "9100", description: "קופסה", qty: "1000" }] };
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה 7712345', $4, 'pending')`, [proposal, p.plantId, mid, JSON.stringify({ order })]);

  const batch = {
    runId: "r1",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "9100", Description: "קופסה" }],
    pos: [{ POUID: "u-91990", POID: "91990", CatalogID: "9100", RequestedQty: 1000, Status: "InProcess", Created: "2026-10-04T08:00:00", UserID: "dana", RequestedDate: "2026-11-20T00:00:00", CustomerName: "לקוח", CustomerOrderNumber: "7712345", Tags: "PO_Type⇒A‖", OpenSteps: "הדבקה", InRelease: 0, Released: "true" }],
    route: [{ POID: "91990", StepID: "הדבקה", Sequence: 1 }],
    steps: [],
  } as unknown as LegacyBatch;

  const started = Date.now();
  await applyBatch(p.plantId, "live", batch);
  const ms = Date.now() - started;
  assert.ok(ms < 20_000, `the batch waited ${ms} ms (the queue check inside the transaction waits for it)`);

  const job = (await raw<{ wo_no: string }>(`select wo_no from work_orders where plant_id = $1 and legacy_no = '91990'`, [p.plantId]))[0];
  assert.ok(job, "the job was imported");
  const card = JSON.parse((await raw<{ payload: string }>(`select payload from mail_proposals where id = $1`, [proposal]))[0]!.payload) as { reconcile?: { jobs?: string[]; sure?: boolean } };
  assert.ok(card.reconcile, "the queue item was checked against the imported order");
  assert.deepEqual(card.reconcile.jobs, [job.wo_no], "it saw the job the batch just wrote");
});
