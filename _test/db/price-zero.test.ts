// מחיר 0 (CTO 24.11.2026; הבעלים 12:42: "every line with no price goes to Hashavshevet at price 0. Nothing is held for a missing price"):
// התנאים של ה־CTO לסטייה של B (מחיר חסר נשאר ריק, לא "0"): (a) השליחה כותבת 0 למחיר ריק, בלי עצירה ובלי חסימה, גם במצב block;
// (b) התג "0 · חסר מחיר"; (c) סכומים ודוחות — ריק הוא 0, בלי NaN. ו־M00199: 0 שהוקלד הוא מחיר — לא מחפשים לו מחיר בהזמנה בחשבשבת,
// בלי הערת "נשלחת במחיר 0" ובלי משימת מחיר.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { IMOVEIN } from "@/lib/mes/rules/hash-limits";
import { he } from "@/lib/i18n/he";
import { en } from "@/lib/i18n/en";
import { hi } from "@/lib/i18n/hi";
import { th } from "@/lib/i18n/th";
import { lineTotal } from "@/lib/mes/catalog";
import { lineAmount, mergeTotal } from "@/lib/mes/rules/order-line-merge";
import { israelYmd } from "@/lib/mes/rules/dates";
import { priceTaskRule, PRICE_TASK_SENT_KIND } from "@/lib/mes/rules/price-missing";
import { ZERO_PRICE } from "@/lib/mes/rules/hash-zero-price";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("(b) the chip reads '0 · חסר מחיר', in every book; the chip shows that key", () => {
  assert.equal(he["price.missing"], "0 · חסר מחיר");
  for (const book of [en, hi, th]) assert.match(book.ui["price.missing"], /^0 · /);
  const chip = readFileSync("src/components/price-missing.tsx", "utf8");
  assert.match(chip, /export function PriceMissingChip[\s\S]*?\{t\("price\.missing"\)\}/);
});

test("(c) an empty price is 0 in every total, never NaN", () => {
  for (const price of ["", " ", "0", "abc", "-1"]) {
    const v = lineTotal(1500, price, "");
    assert.equal(v, 0, `lineTotal ${JSON.stringify(price)}`);
    assert.equal(lineAmount({ qty: 1500, unitPrice: price }), 0, `lineAmount ${JSON.stringify(price)}`);
  }
  assert.equal(lineTotal(1500, "2", ""), 3000);
  const merged = mergeTotal([{ qty: 1500, unitPrice: "" }, { qty: 10, unitPrice: "2.5" }]);
  assert.equal(merged, 25);
  assert.ok(Number.isFinite(merged));
});

// ───────── השליחה ─────────

let seq = 0;
async function plant(guardMode: "warn" | "block") {
  const uid = `pz-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מחיר 0" }));
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  must(await api.setHashGuardMode({ mode: guardMode } as never));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  return { plantId: p.plantId, call };
}

/** הזמנה שנפתחה במסך (פתיחת הזמנה, עם מספר הזמנה פנימי — כך נפתחת משימת המחיר), עם שתי שורות: בלי מחיר, ו־0 שהוקלד */
async function orderOf(plantId: string, customer: string, orderNo: string) {
  const made = must(
    await api.createPurchaseOrder({
      customer,
      orderNo,
      dueDate: israelYmd(),
      orderSource: "הזמנת רכש",
      sourceRef: "",
      spec: {},
      lines: [
        { itemCode: `MP-${++seq}`, description: "שורה בלי מחיר", qty: 100, unitPrice: "", due: "", details: "" },
        { itemCode: `FR-${seq}`, description: "שורה בחינם", qty: 100, unitPrice: "0", due: "", details: "" },
      ],
    } as never),
  );
  const rows = (await raw(`select id, job_no, item_code from orders where plant_id = $1 and order_code = $2 order by job_no`, [plantId, made.orderCode])) as { id: string; job_no: string; item_code: string }[];
  for (const r of rows) {
    const { id: woId } = must(await api.advanceOrder({ orderId: r.id, qty: 100, gross: 100 } as never));
    must(await api.saveRoute({ woId, centers: ["pack"] } as never));
    must(await api.releaseWork([woId] as never));
    must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
    must(await api.startRun(woId as never));
    must(await createPallet({ woId, qty: 100, print: false } as never));
  }
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10434') on conflict (plant_id, name) do update set customer_no = '10434'`, [crypto.randomUUID(), plantId, customer]);
  const id = must(await api.createDelivery({ lines: rows.map((r) => ({ orderId: r.id, qty: 100 })) } as never)).id as string;
  must(await api.issueDelivery({ id } as never));
  const missing = rows.find((r) => r.item_code.startsWith("MP-"))!;
  const free = rows.find((r) => r.item_code.startsWith("FR-"))!;
  return { id, orderCode: made.orderCode, missing, free };
}

/** the file as Masofon2 reads it: Windows-1255 bytes, one record per CRLF line, fields by the PRM's byte positions */
const docOf = (files: Record<string, any>) => ({ bytes: Buffer.from(files.imovein.doc, "base64"), prm: files.imovein.prm as string });
function recordsOf(bytes: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let start = 0;
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) {
      out.push(bytes.subarray(start, i));
      start = i + 2;
    }
  }
  if (start < bytes.length) out.push(bytes.subarray(start));
  return out;
}
function fieldOf(file: { bytes: Buffer; prm: string }, row: number, record = 0): string {
  const [from, to] = file.prm.split("\r\n")[row - 1]!.trim().split(/\s+/).map(Number);
  return new TextDecoder("windows-1255").decode(recordsOf(file.bytes)[record]!.subarray(from! - 1, to));
}
const priceOfItem = (file: { bytes: Buffer; prm: string }, code: string) => {
  const records = recordsOf(file.bytes).filter((r) => r.length);
  const i = records.findIndex((_, k) => fieldOf(file, IMOVEIN.itemCode.row, k).trim() === code);
  assert.ok(i >= 0, `${code} in the file`);
  return Number(fieldOf(file, IMOVEIN.price.row, i).trim());
};

test("(a) a line with no price goes at 0 even in block mode, with the remark; a typed 0 is a price: it goes at 0 with no remark", async () => {
  const { plantId, call } = await plant("block");
  const o = await orderOf(plantId, "לקוח מחיר", `PZ-${crypto.randomUUID().slice(0, 6)}`);
  const pending = (await call("pending", {})).notes.find((n: { id: string }) => n.id === o.id) as { items: { code: string; needsPrice: boolean }[] };
  assert.deepEqual(
    pending.items.map((i) => [i.code, i.needsPrice]).sort(),
    [
      [o.free.item_code, false],
      [o.missing.item_code, true],
    ].sort(),
    "only the line with no price is looked up in Hashavshevet's orders",
  );
  const files = await call("files", { ids: [o.id], items: [o.missing.item_code, o.free.item_code] });
  assert.equal(files.notes.length, 1, "nothing is held for a missing price, also in block mode");
  const file = docOf(files.files);
  assert.equal(priceOfItem(file, o.missing.item_code), 0);
  assert.equal(priceOfItem(file, o.free.item_code), 0);
  assert.doesNotMatch(new TextDecoder("windows-1255").decode(file.bytes), /NaN/);
  const guard = files.guard[0] as { stopped: boolean; warn: string[] };
  assert.equal(guard.stopped, false);
  assert.ok(guard.warn.includes(`${ZERO_PRICE}${o.missing.item_code}`), "the missing price is said");
  assert.equal(guard.warn.some((w) => w.includes(o.free.item_code)), false, "a typed 0 says nothing");
  // the order's price task: sent at 0 for the missing line only
  const task = (await raw(`select kind, description from tasks where plant_id = $1 and rule_id = $2`, [plantId, priceTaskRule(o.orderCode)]))[0] as { kind: string; description: string };
  assert.equal(task.kind, PRICE_TASK_SENT_KIND);
  assert.match(task.description, new RegExp(o.missing.job_no));
  assert.doesNotMatch(task.description, new RegExp(`פקע ${o.free.job_no}`));
});

test("a typed 0 is never replaced by the price of the Hashavshevet order; a missing price is", async () => {
  const { plantId, call } = await plant("warn");
  const orderNo = `PZ-${crypto.randomUUID().slice(0, 6)}`;
  const o = await orderOf(plantId, "לקוח הזמנה", orderNo);
  const prices = [
    { order: orderNo, code: o.missing.item_code, price: 7.5 },
    { order: orderNo, code: o.free.item_code, price: 9 },
  ];
  const files = await call("files", { ids: [o.id], items: [o.missing.item_code, o.free.item_code], prices });
  const file = docOf(files.files);
  assert.equal(priceOfItem(file, o.missing.item_code), 7.5, "the missing price comes from the Hashavshevet order");
  assert.equal(priceOfItem(file, o.free.item_code), 0, "the typed 0 stays 0");
  const warns = ((files.guard ?? []) as { warn: string[] }[]).flatMap((g) => g.warn);
  assert.equal(warns.some((w) => w.startsWith(ZERO_PRICE)), false, "nothing goes at 0 for a missing price here, so no remark at all");
});
