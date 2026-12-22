// audit 2026-12, PR-5: opening an order read every job number of the plant on every order; now only when the user picks the first
// job number (the only use of that list). Both ways still number as before: picked numbers skip what is taken, automatic ones count on.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, control } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `fj-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל מספור" })).plantId as string;
}

let seq = 0;
async function open(firstJobNo: string, items: string[]) {
  seq += 1;
  const orderNo = `FJ-${Date.now()}-${seq}`;
  const seen: string[] = [];
  control.onRows = (text: string) => {
    if (/select job_no from orders where plant_id/.test(text)) seen.push(text);
  };
  try {
    must(
      await api.createPurchaseOrder({
        customer: "לקוח מספור",
        orderNo,
        dueDate: "2026-12-20",
        orderSource: "הזמנת רכש",
        sourceRef: "",
        spec: {},
        registerCustomer: false,
        firstJobNo,
        lines: items.map((itemCode) => ({ itemCode, description: itemCode, qty: 100, due: "", details: "", unitPrice: "" })),
      } as never),
    );
  } finally {
    control.onRows = undefined;
  }
  const rows = (await raw(`select job_no from orders where order_no = $1 order by job_no`, [orderNo])) as { job_no: string }[];
  return { jobNos: rows.map((r) => r.job_no), scans: seen.length };
}

test("a picked first job number skips the taken ones, and only then is the plant's job list read", async () => {
  await plant();
  const a = await open("7000", ["A1", "A2"]);
  assert.deepEqual(a.jobNos, ["7000", "7001"]);
  assert.equal(a.scans, 1, "picked: the taken numbers are read once");
  const b = await open("7001", ["B1", "B2"]);
  assert.deepEqual(b.jobNos, ["7002", "7003"], "7001 is taken: the next free numbers");
  const c = await open("", ["C1"]);
  assert.equal(c.scans, 0, "automatic numbering: no scan of every job number");
  assert.equal(c.jobNos.length, 1);
  assert.ok(Number(c.jobNos[0]) > 7003, `the automatic number counts on after the picked ones: ${c.jobNos[0]}`);
});
