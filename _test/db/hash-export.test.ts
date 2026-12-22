// תעודות משלוח לחשבשבת (בעלים 29.10.2026: "כל תעודה שהוצאה ב gold flow תיראה בחשבשבת", "עם מחיר לחשבשבת"): הממתינות,
// קובץ אחד לכמה תעודות (מסמך 21 = תעודת משלוח סוכן בטבלת הקודים של ממשק חשבשבת), סימון "נשלחה" בלי כפילויות, הורדה חוזרת של אצווה,
// "כבר בחשבשבת" והחזרה לממתינות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { hashDocNumber } from "@/lib/mes/hashavshevet";
import { parseSpec } from "@/lib/mes/catalog";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails(r: R<unknown>, re: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
}

async function newPlant() {
  const uid = `hx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "משרד", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל חשבשבת" }));
}

async function card(plantId: string, name: string, customerNo: string) {
  const has = (await raw(`select id from customers where plant_id = $1 and name = $2`, [plantId, name]))[0] as { id: string } | undefined;
  if (has) await raw(`update customers set customer_no = $1 where id = $2`, [customerNo, has.id]);
  else await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, $4)`, [crypto.randomUUID(), plantId, name, customerNo]);
}

// PRM: מיקום התחלה ומיקום סוף של כל שדה
const field = (row: string, from: number, to: number) => row.slice(from - 1, to);

test("delivery notes to Hashavshevet (owner 29.10): issued notes wait (not drafts); one file for several notes — document 21 (תעודת משלוח סוכן, owner 2.11) on every line, each note's own date, the order's price; they are marked sent and never go twice; the batch downloads again; 'already in Hashavshevet' and back to waiting; a customer without a number is flagged; the note's own download is rebuilt as document 21", async () => {
  const p = await newPlant();
  const a = (await raw(`select id, customer, spec from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as { id: string; customer: string; spec: string };
  const b = (await raw(`select id, customer from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as { id: string; customer: string };
  await card(p.plantId, a.customer, "20555");
  if (b.customer !== a.customer) await card(p.plantId, b.customer, "");
  const d1 = must(await api.createDelivery({ lines: [{ orderId: a.id, qty: 100 }] }));
  must(await api.issueDelivery(d1.id));
  await raw(`update deliveries set doc_date = '2026-10-20' where id = $1`, [d1.id]);
  const d2 = must(await api.createDelivery({ lines: [{ orderId: b.id, qty: 50 }] }));
  must(await api.issueDelivery(d2.id));
  await raw(`update deliveries set doc_date = '2026-10-21' where id = $1`, [d2.id]);
  const draft = must(await api.createDelivery({ lines: [{ orderId: a.id, qty: 10 }] }));

  let view = must(await api.listHashExport());
  const pendingIds = view.pending.map((r) => r.id);
  assert.ok(pendingIds.includes(d1.id) && pendingIds.includes(d2.id), "issued notes wait");
  assert.ok(!pendingIds.includes(draft.id), "a draft does not");
  const r1 = view.pending.find((r) => r.id === d1.id)!;
  assert.equal(r1.customerKey, "20555");
  const price = Number(parseSpec(a.spec).unitPrice) || 0;
  assert.equal(r1.value, Math.round(100 * price * 100) / 100, "value = qty × the order's price");
  assert.equal(r1.problems.some((x) => x.startsWith("שורה בלי מחיר — במחיר 0")), !(price > 0), "noted on the row; it does not hold the note (owner 24.11)");
  if (b.customer !== a.customer) assert.ok(view.pending.find((r) => r.id === d2.id)!.problems.some((x) => /חסר מס׳ לקוח/.test(x)), "no customer number is flagged");

  // one file for both, every line document 21, each with its note's date
  const file = must(await api.exportHash({ ids: [d1.id, d2.id] }));
  assert.equal(file.count, 2);
  const prm = file.prm.split("\r\n");
  const at = (row: number) => prm[row - 1]!.split(" ").map(Number) as [number, number];
  const rows = file.doc.split("\r\n").filter(Boolean);
  assert.ok(rows.length >= 2);
  // first import at the plant 29.10: Hashavshevet reads "from to" and stopped on "16 9" (חפיפת שדות 1-15, 16-9)
  assert.deepEqual([at(2), at(3), at(4)], [[1, 15], [16, 24], [25, 26]], "PRM fields are from–to positions, not lengths");
  const used = prm.slice(1).map((l) => l.split(/\s+/).map(Number) as [number, number]).filter(([from]) => from > 0).sort((x, y) => x[0] - y[0]);
  used.forEach(([from, to], i) => {
    assert.ok(to >= from, `field ${from}-${to} ends after it starts`);
    if (i) assert.equal(from, used[i - 1]![1] + 1, `field ${from}-${to} starts right after the one before — no overlap`);
  });
  assert.equal(used.at(-1)![1], Number(prm[0]), "the last field ends at the record length");
  // the interface's own code table (H-ERP stockfromtext.pdf): 21 = תעודת משלוח סוכן, 4 = חשבונית ריכוז — not the company's document numbers
  for (const row of rows) assert.equal(field(row, ...at(4)), "21", "document 21 = תעודת משלוח סוכן");
  const n1 = (await raw(`select doc_no from deliveries where id = $1`, [d1.id]))[0] as { doc_no: string };
  const first = rows.find((row) => Number(field(row, ...at(3))) === hashDocNumber(n1.doc_no))!;
  assert.ok(first, "note 1 is in the file");
  assert.equal(field(first, ...at(2)).trim(), "20555", "the customer's account key");
  assert.equal(field(first, ...at(9)), "20/10/2026", "note 1's own date");
  assert.ok(rows.some((row) => field(row, ...at(9)) === "21/10/2026"), "note 2's own date");

  // marked sent, in one batch; never twice
  view = must(await api.listHashExport());
  assert.ok(!view.pending.some((r) => r.id === d1.id || r.id === d2.id));
  assert.deepEqual(view.sent.filter((r) => r.id === d1.id || r.id === d2.id).map((r) => r.batch), [file.batch, file.batch]);
  fails(await api.exportHash({ ids: [d1.id] }), /כבר נשלחה לחשבשבת/);
  fails(await api.exportHash({ ids: [draft.id] }), /עוד לא הונפקה/);
  const again = must(await api.downloadHashBatch({ batch: file.batch }));
  assert.equal(again.doc, file.doc, "the same batch file again");
  const log = (await raw(`select detail from delivery_events where delivery_id = $1 and action = 'hash'`, [d1.id])) as { detail: string }[];
  assert.match(log[0]!.detail, /נשלחה לחשבשבת/);

  // back to waiting (the import failed), then "already in Hashavshevet" (typed there by hand)
  assert.equal(must(await api.markHashSent({ ids: [d2.id], sent: false })), 1);
  assert.ok(must(await api.listHashExport()).pending.some((r) => r.id === d2.id));
  assert.equal(must(await api.markHashSent({ ids: [d2.id], sent: true })), 1);
  view = must(await api.listHashExport());
  assert.deepEqual(view.sent.filter((r) => r.id === d2.id).map((r) => r.batch), [""], "marked by hand, no batch");

  // the note's own IMOVEIN is rebuilt: a note stored with the wrong type 4 (29.10) downloads as document 21
  await raw(`update deliveries set hash_doc = 'stored-with-4' where id = $1`, [d1.id]);
  const doc = must(await api.getDelivery(d1.id));
  assert.equal(field(doc.hashDoc.split("\r\n")[0]!, ...at(4)), "21");
});
