// "ללא לוגו" (הבעלים 1.12): שדה הלוגו של ההוראות — השלט ותווית המיכל יוצאים בלי זיהוי, כמו בעבודות מ.מ.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as box from "@/lib/mes/box-api";
import * as pallet from "@/lib/mes/pallet-api";
import { isNoLogoTraits, isNoLogoValue } from "@/lib/mes/rules/no-logo";
import { signBranded, signShowsLogo } from "@/lib/mes/rules/pallet-sign";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

let seq = 640000;
async function plant(name: string) {
  const uid = `nl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: name }));
  return uid;
}
async function job(traits: string | null, customer = "לקוח מזוהה") {
  const no = String(++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["glue", "ship"] }));
  must(await api.releaseWork([woId]));
  if (traits) await raw(`update orders set center_traits = $1 where id = $2`, [traits, orderId]);
  return { woId, orderId };
}
const NO_LOGO = JSON.stringify({ pack: { logo: " ללא לוגו ", carton: "3X" } });

test("the trait value is matched by the whole value, trimmed, with the usual variants — not a free note", () => {
  for (const v of ["ללא לוגו", " ללא  לוגו ", "בלי לוגו", "ללא לוגו.", "No logo"]) assert.equal(isNoLogoValue(v), true, v);
  for (const v of ["", "לוגו", "לוגו זהב", "הערה: ללא לוגו בצד אחד", "עם לוגו"]) assert.equal(isNoLogoValue(v), false, v);
  assert.equal(isNoLogoTraits(NO_LOGO), true);
  assert.equal(isNoLogoTraits(JSON.stringify({ glue: { logo: "בלי לוגו" } })), true);
  assert.equal(isNoLogoTraits(JSON.stringify({ pack: { carton: "3X" } })), false);
  assert.equal(isNoLogoTraits("not json"), false);
  assert.equal(isNoLogoTraits(null), false);
});

test("a no-logo job: the sign has no logo, customer or company line and a short QR (new pallet and reprint); a job without the trait is unchanged", async () => {
  await plant("מפעל ללא לוגו");
  const plain = await job(null);
  const noLogo = await job(NO_LOGO);

  const p = must(await pallet.createPallet({ woId: noLogo.woId, qty: 300, print: false } as never)) as { id: string; withLogo: boolean; hide: string[] };
  assert.deepEqual(p.hide, ["logo", "customer", "company"]);
  assert.equal(signShowsLogo(p), false);
  assert.equal(signBranded(p), false, "QR without the site URL");
  const again = (must(await pallet.listPallets(noLogo.woId as never)) as { id: string; withLogo: boolean; hide: string[] }[]).find((x) => x.id === p.id)!;
  assert.deepEqual(again.hide, ["logo", "customer", "company"], "a reprint too");
  assert.equal(signBranded(again), false);

  // a per-job setting is merged in, not replaced
  must(await pallet.setSignHide({ woId: noLogo.woId, hide: ["lot"] } as never));
  const merged = (must(await pallet.listPallets(noLogo.woId as never)) as { id: string; hide: string[] }[]).find((x) => x.id === p.id)!;
  assert.deepEqual(merged.hide, ["logo", "customer", "lot", "company"]);

  const q = must(await pallet.createPallet({ woId: plain.woId, qty: 300, print: false } as never)) as { id: string; withLogo: boolean; hide: string[] };
  assert.deepEqual(q.hide, []);
  assert.equal(signShowsLogo(q), q.withLogo);
  assert.equal(signBranded(q), q.withLogo);
});

test("a no-logo job: the container label has no customer and its QR no site URL (print and reprint); a job without the trait is unchanged", async () => {
  await plant("מפעל תווית ללא לוגו");
  const plain = await job(null);
  const noLogo = await job(NO_LOGO);

  const a = must(await box.createBoxLabels({ woId: noLogo.woId, totalQty: 200, unitsPerBox: 100, spool: false }));
  assert.equal(a.boxes[0]!.noId, true);
  assert.equal(a.boxes[0]!.qr.includes("http"), false, "no URL in the QR");
  assert.ok(a.boxes[0]!.qr.includes(a.boxes[0]!.code));
  const re = must(await box.reprintLabel({ woId: noLogo.woId, spool: false } as never));
  assert.equal(re.boxes[0]!.noId, true);
  assert.equal(re.boxes[0]!.qr.includes("http"), false, "a reprint too");

  const b = must(await box.createBoxLabels({ woId: plain.woId, totalQty: 200, unitsPerBox: 100, spool: false }));
  assert.equal(b.boxes[0]!.noId, undefined);
  assert.ok(b.boxes[0]!.qr.startsWith("http"), "the usual QR keeps the site address");
  assert.equal(b.boxes[0]!.customer, "לקוח מזוהה");
});

test("no-logo is per job and per plant: another plant's job without the trait prints as usual, and cannot reach this plant's signs", async () => {
  await plant("מפעל א׳");
  const mine = await job(NO_LOGO);
  const p = must(await pallet.createPallet({ woId: mine.woId, qty: 100, print: false } as never)) as { hide: string[] };
  assert.deepEqual(p.hide, ["logo", "customer", "company"]);
  await plant("מפעל ב׳");
  const other = await job(null);
  const q = must(await pallet.createPallet({ woId: other.woId, qty: 100, print: false } as never)) as { hide: string[] };
  assert.deepEqual(q.hide, []);
  const foreign = await pallet.listPallets(mine.woId as never);
  assert.deepEqual(foreign.ok ? foreign.data : [], [], "not another plant's signs");
});
