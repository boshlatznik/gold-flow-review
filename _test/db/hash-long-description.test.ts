// M00171, M00172, M00188 (CTO 24.11.2026, step 0): התעודות של הזמנה 26/00048 (פקעות 1003378–80) נכשלו בקליטה. בשורות שלהן אין מק״ט ("—")
// והתיאור ארוך מ־100 (114 / 113 / 119 תווים). ה־CTO ב־24.11: "must pass through PR A's word-boundary truncation with a remark. Include a test for each".
// מ־25.11 (CTO, main: "truncate safely to 100 chars at export"; כך גם A אחרי המיזוג עם main) התיאור נכתב ב־100 התווים הראשונים, עם אזהרת
// הבדיקה NAME_CUT על התעודה — לא בגבול מילה. כאן, לכל אחת מהצורות: בלי מק״ט — נעצרת (אין מה לכתוב בשורה 22); מי שמשלים את המק״ט בשורת
// ההזמנה משחרר אותה, והיא יוצאת בריצה הבאה עם 100 התווים הראשונים של התיאור, האזהרה, והמחיר והכמות שלה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { fileLength, FIXED_PREFIX, IMOVEIN } from "@/lib/mes/rules/hash-limits";
import { NAME_CUT } from "@/lib/mes/rules/hash-guard";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** תיאור באורך מדויק, בלי רווח בסוף: מילים עד האורך */
function descriptionOf(len: number): string {
  const words = "מארז קרטון מודפס ארבעה צבעים עם חלון שקוף לכה מבריקה הדבקת צד ותחתית נעילה מבלט קיים משטח מלא אריזה בקרטונים".split(" ");
  let out = "";
  for (let i = 0; out.length < len; i++) out += (out ? " " : "") + words[i % words.length];
  out = out.slice(0, len);
  return out.endsWith(" ") ? `${out.slice(0, -1)}א` : out;
}

/** the file as Masofon2 reads it: Windows-1255 bytes, one record per CRLF line, fields by the PRM's byte positions */
const docOf = (files: Record<string, any>) => ({ bytes: Buffer.from(files.imovein.doc, "base64"), prm: files.imovein.prm as string });
function fieldOf(file: { bytes: Buffer; prm: string }, row: number, record = 0): string {
  const [from, to] = file.prm.split("\r\n")[row - 1]!.trim().split(/\s+/).map(Number);
  const records: Buffer[] = [];
  let start = 0;
  for (let i = 0; i + 1 < file.bytes.length; i++) {
    if (file.bytes[i] === 0x0d && file.bytes[i + 1] === 0x0a) {
      records.push(file.bytes.subarray(start, i));
      start = i + 2;
    }
  }
  if (start < file.bytes.length) records.push(file.bytes.subarray(start));
  return new TextDecoder("windows-1255").decode(records[record]!.subarray(from! - 1, to));
}

let seq = 0;
async function sendsAfterTheCode(shape: { note: string; job: string; len: number; price: string; qty: number }) {
  const uid = `ld-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תיאורים" }));
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  must(await api.setHashGuardMode({ mode: "block" } as never));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  const description = descriptionOf(shape.len);
  assert.equal(description.length, shape.len);
  assert.equal(fileLength(description), shape.len, "plain Hebrew: one byte per character");
  const jobNo = String(680000 + Math.floor(Math.random() * 20000) + ++seq);
  const customer = 'לקוח ב בע"מ';
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: "26/00048", customer, itemCode: "TMP-1", description: "זמני", qty: shape.qty, dueDate: israelYmd(), spec: { unitPrice: shape.price } } as never));
  // the order line as it is in production: no item code ("—") and the long description
  await raw(`update orders set item_code = '—', description = $2 where id = $1`, [orderId, description]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: shape.qty, gross: shape.qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${p.plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: shape.qty, print: false } as never));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '11500') on conflict (plant_id, name) do update set customer_no = '11500'`, [crypto.randomUUID(), p.plantId, customer]);
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: shape.qty }] } as never)).id as string;
  must(await api.issueDelivery({ id } as never));

  // no item code: nothing to write in row 22 — held, in every guard mode
  const held = await call("files", { ids: [id], items: [] });
  assert.equal(held.notes.length, 0);
  assert.match(held.guard[0].hard.join(), /שורה בלי מק״ט/);
  // the code is completed in the order window (here straight in the order line): the next run sends it with the first 100 characters and the warning
  const code = `AGM-${shape.job}`;
  await raw(`update orders set item_code = $2 where id = $1`, [orderId, code]);
  const sent = await call("files", { ids: [id], items: [code] });
  assert.equal(sent.notes.length, 1, `${shape.note} goes`);
  const file = docOf(sent.files);
  assert.equal(fieldOf(file, IMOVEIN.itemCode.row).trim(), code);
  const name = fieldOf(file, IMOVEIN.itemName.row).trimEnd();
  assert.equal(name, description.slice(0, IMOVEIN.itemName.len).trimEnd(), "the first 100 characters of the description (CTO 25.11)");
  assert.equal(Number(fieldOf(file, IMOVEIN.price.row).trim()), Number(shape.price));
  assert.equal(Number(fieldOf(file, IMOVEIN.qty.row).trim()), shape.qty);
  const warn = (sent.guard as { warn: string[] }[]).flatMap((g) => g.warn).join(" · ");
  const cut = `${NAME_CUT}${code} (${shape.len} תווים)`;
  assert.ok(warn.includes(cut), `the cut is said: ${warn}`);
  assert.ok(warn.includes(`${FIXED_PREFIX}מק״ט ${code} מההזמנה`), "and where the item code came from");
  const guardText = ((await raw(`select hash_guard from deliveries where id = $1`, [id]))[0] as { hash_guard: string }).hash_guard;
  assert.ok(guardText.includes(cut), "both are kept on the note");
}

test("M00171 shape (job 1003378: description of 114, price 1.346, 3,000): held with no code; with the code it goes with its first 100 characters and the warning", async () => {
  await sendsAfterTheCode({ note: "M00171", job: "1003378", len: 114, price: "1.346", qty: 3000 });
});

test("M00172 shape (job 1003379: description of 113, price 1.5, 1,200): held with no code; with the code it goes with its first 100 characters and the warning", async () => {
  await sendsAfterTheCode({ note: "M00172", job: "1003379", len: 113, price: "1.5", qty: 1200 });
});

test("M00188 shape (job 1003380: description of 119, price 1.5, 2,050): held with no code; with the code it goes with its first 100 characters and the warning", async () => {
  await sendsAfterTheCode({ note: "M00188", job: "1003380", len: 119, price: "1.5", qty: 2050 });
});
