// שלט משטח מודולרי (בעלים 15.11, 192891/1/1: "גם את שורת הלקוח והזמנת הלקוח — השלט יהיה מודולרי, כל פרמטר אפשר להסיר ב v").
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import { parseSignHide, signBranded, signHideText, signShowsLogo } from "@/lib/mes/rules/pallet-sign";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(name: string) {
  const uid = `sf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: name }));
  return uid;
}

test("sign fields: only known fields, in a fixed order", () => {
  assert.deepEqual(parseSignHide("lot, customer,junk"), ["customer", "lot"]);
  assert.equal(signHideText(["orderNo", "customer", "logo", "junk"]), "logo,customer,orderNo");
  assert.deepEqual(parseSignHide(""), []);
});

test("removing the customer and the customer order from a sign keeps them off every sign of the order — the next pallet too; another plant can't change it", async () => {
  await plant("מפעל שלט מודולרי");
  const no = String(560000 + Math.floor(Math.random() * 29999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח סודי", itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["glue", "ship"] }));
  must(await api.releaseWork([woId]));
  const first = must(await pallet.createPallet({ woId, qty: 300, print: false } as never)) as { id: string; hide: string[] };
  assert.deepEqual(first.hide, [], "everything on the sign by default");

  assert.deepEqual(must(await pallet.setSignHide({ palletId: first.id, hide: ["customer", "orderNo"] } as never)), ["customer", "orderNo"]);
  const listed = must(await pallet.listPallets(woId as never)) as { id: string; hide: string[] }[];
  assert.deepEqual(listed.find((p) => p.id === first.id)?.hide, ["customer", "orderNo"], "a restored sign keeps it");
  const next = must(await pallet.createPallet({ woId, qty: 300, print: false } as never)) as { hide: string[] };
  assert.deepEqual(next.hide, ["customer", "orderNo"], "the next pallet of the order too");

  await plant("מפעל אחר");
  assert.equal((await pallet.setSignHide({ palletId: first.id, hide: [] } as never)).ok, false, "not from another plant");
  const [{ sign_hide }] = (await raw(`select sign_hide from orders where id = $1`, [orderId])) as { sign_hide: string }[];
  assert.equal(sign_hide, "customer,orderNo");
});

test("the sign fields from the customer-label window's 'שילוט משטח' tab (owner 15.11: \"יהיה שתי לשוניות\") are kept for customer + item + details (owner 16.11: \"גם שם הלקוח, גם המקט וגם הפרטים, ואז זה שומר את הערך המיוחד\"): the tab's sample sign and the next pallet show them, a new order with the same key gets them, another key — the full sign, even when copied from it", async () => {
  await plant("מפעל לשוניות");
  const no = String(590000 + Math.floor(Math.random() * 9999));
  const order = async (n: string, details: string, sourceWoId?: string) => {
    const { id } = must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח לשוניות", itemCode: `TB-${no}`, description: "מוצר", details, qty: 500, gross: 500, dueDate: "2026-12-01" }));
    const { id: wo } = must(await api.advanceOrder({ orderId: id, qty: 500, gross: 500, ...(sourceWoId ? { sourceWoId } : {}) } as never));
    return { orderId: id, woId: wo };
  };
  const hideOf = async (orderId: string) => ((await raw(`select sign_hide from orders where id = $1`, [orderId])) as { sign_hide: string }[])[0]!.sign_hide;
  const first = await order(no, "מכסה");
  must(await api.saveRoute({ woId: first.woId, centers: ["glue", "ship"] }));
  must(await api.releaseWork([first.woId]));
  const sample = must(await pallet.signPreview(first.woId as never)) as { hide: string[]; customer: string };
  assert.deepEqual(sample.hide, []);
  assert.equal(sample.customer, "לקוח לשוניות");
  assert.deepEqual(must(await pallet.setSignHide({ woId: first.woId, hide: ["customer", "lot"] } as never)), ["customer", "lot"]);
  assert.deepEqual((must(await pallet.signPreview(first.woId as never)) as { hide: string[] }).hide, ["customer", "lot"]);
  const next = must(await pallet.createPallet({ woId: first.woId, qty: 300, print: false } as never)) as { hide: string[] };
  assert.deepEqual(next.hide, ["customer", "lot"], "a pallet of the job prints that way");
  // same customer, item and details, not copied: gets it when the job is opened
  const same = await order(String(Number(no) + 10000), " מכסה ");
  must(await api.saveRoute({ woId: same.woId, centers: ["glue", "ship"] }));
  must(await api.releaseWork([same.woId]));
  must(await api.getStation(same.woId));
  assert.equal(await hideOf(same.orderId), "customer,lot");
  // other details, copied from the job: the full sign
  const other = await order(String(Number(no) + 20000), "תחתית", first.woId);
  assert.equal(await hideOf(other.orderId), "", "a copy doesn't carry it to another key");
  // a change from the same key reaches every order with it
  must(await pallet.setSignHide({ woId: same.woId, hide: ["lot"] } as never));
  assert.deepEqual([await hideOf(first.orderId), await hideOf(same.orderId), await hideOf(other.orderId)], ["lot", "lot", ""]);
});

test("the logo at the top and the Gold Letter line at the bottom come off each on its own (owner 25.11: \"חסר אפשרות להורדת הלוגו עליון ושורה בתחתון אות הזהב\"), saved for the order", async () => {
  assert.deepEqual(parseSignHide("company,logo"), ["logo", "company"]);
  assert.equal(signShowsLogo({ withLogo: true, hide: ["logo"] }), false);
  assert.equal(signBranded({ withLogo: true, hide: ["logo"] }), true, "the line stays when only the logo is off");
  assert.equal(signBranded({ withLogo: true, hide: ["company"] }), false);
  assert.equal(signShowsLogo({ withLogo: true, hide: ["company"] }), true, "the logo stays when only the line is off");
  assert.equal(signShowsLogo({ withLogo: false, hide: [] }), false, "the per-pallet choice still removes both");

  await plant("מפעל לוגו בשלט");
  const no = String(590000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח בלי לוגו", itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["glue", "ship"] }));
  must(await api.releaseWork([woId]));
  assert.deepEqual(must(await pallet.setSignHide({ woId, hide: ["logo", "company"] } as never)), ["logo", "company"]);
  const next = must(await pallet.createPallet({ woId, qty: 300, print: false } as never)) as { hide: string[] };
  assert.deepEqual(next.hide, ["logo", "company"], "the next pallet of the order carries it");
});
