// QR בתחתית תעודת משלוח, לפי הסקיצה שהבעלים אישרו ב־4.11. הקוד נוצר בהנפקה, ותעודה ישנה נשארת בלי קוד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { newSignCode, readSignCode, signUrl } from "@/lib/mes/rules/sign-code";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `dc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מחסנאי", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל קרטונים" }));
}

let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function shipJob(o: { customer: string; item: string; pallets: number[]; perCarton?: number }) {
  const jobNo = freshJobNo(310000, 60000);
  const qty = o.pallets.reduce((n, q) => n + q, 0);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: o.customer, itemCode: o.item, description: `קופסה ${o.item}`, qty, gross: qty, dueDate: "2026-12-01" }));
  if (o.perCarton) await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ pack: { perCarton: String(o.perCarton) } })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` }));
  must(await api.startRun(woId));
  const subs: string[] = [];
  for (const q of o.pallets) subs.push(must(await createPallet({ woId, qty: q, print: false } as never)).destWoNo);
  return { orderId, subs, plantId };
}


test("the code: 12 characters nobody can mix up, and it reads back from the URL on the note or by hand", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 2000; i++) {
    const code = newSignCode();
    assert.match(code, /^[A-HJ-NP-Z2-9]{12}$/);
    seen.add(code);
  }
  assert.equal(seen.size, 2000);
  assert.equal(signUrl("K7M2QXPA9TRB"), "https://gold-mes.vercel.app/n/K7M2QXPA9TRB");
  assert.equal(readSignCode("https://gold-mes.vercel.app/n/K7M2QXPA9TRB"), "K7M2QXPA9TRB");
  assert.equal(readSignCode(" k7m2qxpa9trb "), "K7M2QXPA9TRB");
  for (const bad of ["", "K7M2", "K7M2QXPA9TR0", "K7M2QXPA9TRBX", "https://evil.example/x/K7M2QXPA9TRB"]) assert.equal(readSignCode(bad), "");
});

test("a note gets its code when it is issued, once: a draft has none, and reading it again does not change it", async () => {
  await plant();
  const j = await shipJob({ customer: "לקוח קוד", item: "SIGN-1", pallets: [100] });
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 100 }] } as never)).id;
  assert.equal(must(await api.getDelivery(id)).signCode, "");
  must(await api.issueDelivery({ id } as never));
  const code = must(await api.getDelivery(id)).signCode;
  assert.match(code, /^[A-HJ-NP-Z2-9]{12}$/);
  assert.equal(must(await api.getDelivery(id)).signCode, code);
});

test("a note issued before this change stays as it was printed: no code, so no QR", async () => {
  await plant();
  const j = await shipJob({ customer: "לקוח ישן", item: "SIGN-2", pallets: [100] });
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  await raw(`update deliveries set sign_code = null where id = $1`, [id]);
  assert.equal(must(await api.getDelivery(id)).signCode, "");
});

test("opening a note by its code: only inside its own plant, and a stranger learns nothing", async () => {
  await plant();
  const j = await shipJob({ customer: "לקוח איתור", item: "SIGN-3", pallets: [100] });
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const code = must(await api.getDelivery(id)).signCode;
  assert.equal(must(await api.noteBySignCode({ code } as never)), id);
  assert.equal(must(await api.noteBySignCode({ code: signUrl(code) } as never)), id);
  assert.equal(must(await api.noteBySignCode({ code: "K7M2QXPA9TRB" } as never)), "");
  await plant();
  assert.equal(must(await api.noteBySignCode({ code } as never)), "");
});
