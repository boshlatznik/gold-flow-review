// קישור חד פעמי לחתימת לקוח (בעלים 5.11, 9.11: "מיד"): נשרף בחתימה, סוגר את התעודה, לא חושף מחירים, ומסומן בנפרד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function plant() {
  const uid = `sl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל קישור", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל קישור" }));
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
async function issued() {
  const jobNo = freshJobNo(610000, 60000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח קישור", itemCode: "ITEM-L", description: "קופסה", qty: 100, price: 9, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}
const PNG = "iVBORw0KGgo=";
const link = async (id: string) => must(await api.createSignLink({ id, sentTo: "050-1234567" } as never)).token;
const sign = (token: string, signer = "דנה לוי") => api.signByLink({ token, signer, png: PNG } as never);
const noteRow = async (id: string) => (await raw(`select status, pod_signer, pod_method, pod_device_id, pod_data from deliveries where id = $1`, [id]))[0] as any;

test("opening does not burn the link; signing closes the note at once and burns it", async () => {
  await plant();
  const id = await issued();
  const token = await link(id);
  must(await api.signLinkView({ token } as never));
  const view = must(await api.signLinkView({ token } as never))!;
  assert.equal(view.customer, "לקוח קישור");
  assert.equal(view.lines[0]!.qty, 100);
  assert.equal(JSON.stringify(view).includes("price"), false, "no prices on the customer's page");
  must(await sign(token));
  const row = await noteRow(id);
  assert.equal(row.status, "shipped");
  assert.equal(row.pod_signer, "דנה לוי");
  assert.equal(row.pod_method, "link");
  assert.equal(row.pod_data, PNG);
  assert.equal(must(await api.signLinkView({ token } as never)), null, "a used link shows nothing");
  const again = await sign(token, "מישהו אחר");
  assert.ok(!again.ok);
  assert.equal((await noteRow(id)).pod_signer, "דנה לוי");
  assert.ok(must(await api.getDelivery(id as never)).podPhone?.byLink, "the note screen marks it as signed by link");
});

test("two signatures at the same moment close the note once", async () => {
  await plant();
  const id = await issued();
  const token = await link(id);
  const results = await Promise.all([sign(token, "ראשון"), sign(token, "שני")]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(((await raw(`select count(*)::int as n from delivery_events where delivery_id = $1 and action = 'ship'`, [id]))[0] as any).n, 1);
});

test("a new link cancels the old one; an expired, cancelled or unknown link does nothing", async () => {
  await plant();
  const id = await issued();
  const first = await link(id);
  const second = await link(id);
  assert.equal(must(await api.signLinkView({ token: first } as never)), null);
  assert.ok(must(await api.signLinkView({ token: second } as never)));
  await raw(`update delivery_sign_links set expires_at = now() - interval '1 minute' where delivery_id = $1 and revoked_at is null`, [id]);
  assert.equal(must(await api.signLinkView({ token: second } as never)), null);
  assert.ok(!(await sign(second)).ok);
  const third = await link(id);
  must(await api.revokeSignLink({ id } as never));
  assert.ok(!(await sign(third)).ok);
  assert.equal(must(await api.signLinkView({ token: "0".repeat(48) } as never)), null);
  assert.equal((await noteRow(id)).status, "issued");
});

test("a link dies when the note was signed another way or cancelled", async () => {
  await plant();
  const id = await issued();
  const token = await link(id);
  await raw(`update deliveries set status = 'shipped', pod_name = 'נייר' where id = $1`, [id]);
  assert.equal(must(await api.signLinkView({ token } as never)), null);
  assert.ok(!(await sign(token)).ok);
  assert.equal((await noteRow(id)).pod_signer, "");
});

test("only an issued note gets a link", async () => {
  await plant();
  const id = await issued();
  await raw(`update deliveries set status = 'draft' where id = $1`, [id]);
  assert.ok(!(await api.createSignLink({ id, sentTo: "" } as never)).ok);
});

test("'יש בעיה' opens one task and the note stays open", async () => {
  await plant();
  const id = await issued();
  const token = await link(id);
  must(await api.reportLinkProblem({ token, text: "חסר קרטון" } as never));
  must(await api.reportLinkProblem({ token, text: "חסר קרטון" } as never));
  assert.equal((await noteRow(id)).status, "issued");
  assert.equal(((await raw(`select count(*)::int as n from tasks where title like 'בעיה בקישור חתימה%'`))[0] as any).n, 1);
  const state = must(await api.signLinkState({ id } as never))!;
  assert.equal(state.problem, "חסר קרטון");
});

test("undo works on a signature by link too", async () => {
  await plant();
  const id = await issued();
  must(await sign(await link(id)));
  must(await api.undoSignature({ id, reason: "נחתם בטעות" } as never));
  const row = await noteRow(id);
  assert.equal(row.status, "issued");
  assert.equal(row.pod_signer, "");
  assert.equal(row.pod_method, "");
});

test("the mail link goes to the card's note addresses with the link in the body, and opens a blank mail when there are none", async () => {
  const { signLinkMail } = await import("@/lib/mes/rules/sign-link");
  const mail = signLinkMail(["user54@example.com", "user55@example.com"], "M00012/26", "https://gold-mes.vercel.app/s/abc");
  assert.match(mail, /^mailto:a@x\.co\.il,b@x\.co\.il\?subject=/);
  assert.ok(decodeURIComponent(mail).includes("https://gold-mes.vercel.app/s/abc"));
  assert.ok(decodeURIComponent(mail).includes("M00012/26"));
  assert.match(signLinkMail([], "M1", "u"), /^mailto:\?subject=/);
});

test("the note itself from the link (owner 11.11: the number \"יהיה קישור לפתיחת התעודה עצמה\"): the printed note, with nothing internal, only while the link is active", async () => {
  await plant();
  const id = await issued();
  await raw(`update deliveries set hash_doc = 'SECRET-HASH', hash_prm = 'SECRET-PRM' where id = $1`, [id]);
  const token = await link(id);
  const doc = must(await api.signLinkDoc({ token } as never))!;
  assert.equal(doc.customer, "לקוח קישור");
  assert.equal(doc.lines[0]!.qty, 100);
  assert.equal(doc.lines[0]!.itemCode, "ITEM-L");
  const text = JSON.stringify(doc);
  assert.equal(text.includes("SECRET"), false, "no Hashavshevet files");
  assert.equal(/price/i.test(text), false, "no prices");
  assert.equal(doc.lines[0]!.orderId, "");
  assert.equal(must(await api.signLinkView({ token } as never))!.docNo, doc.docNo.replace(/^(\d+)\/(.+)$/, "$2/$1"), "the same note as the page");
  assert.equal(must(await api.signLinkDoc({ token: "0".repeat(48) } as never)), null, "an unknown link shows nothing");
  assert.equal(must(await api.signLinkDoc({ token: "not-a-token" } as never)), null);
  must(await sign(token));
  assert.equal(must(await api.signLinkDoc({ token } as never)), null, "after signing the link shows nothing");
});

test("a shared link for several notes (owner 12.11: \"ניתן לחתום אחת אחת, או על כולן יחד\"): the page lists them; signing one closes only it; one signature closes the rest; each burns on its own; a problem reaches the office once", async () => {
  await plant();
  const [a, b, c] = [await issued(), await issued(), await issued()];
  const old = await link(a);
  const plantId = ((await raw(`select plant_id from deliveries where id = $1`, [a]))[0] as any).plant_id as string;
  const { withTransaction } = await import("@/lib/db");
  const { createBatchLink } = await import("@/lib/mes/api/sign-link-batch.server");
  const made = await withTransaction((sql) => createBatchLink(sql, plantId, [a, b, c], "buyer@x.test", "מנהל קישור"));
  assert.deepEqual(made.ids.sort(), [a, b, c].sort());
  assert.equal(must(await api.signLinkView({ token: old } as never)), null, "the note's earlier single link is revoked");
  const token = made.token;
  const view = must(await api.signLinkView({ token } as never))!;
  assert.equal(view.customer, "לקוח קישור");
  assert.equal(view.notes!.length, 3);
  assert.ok(view.notes!.every((n) => !n.signed && n.lines[0]!.qty === 100));
  assert.equal(JSON.stringify(view).includes("price"), false, "no prices");
  assert.equal(must(await api.signLinkDoc({ token, id: b } as never))!.id, b, "each note opens from the list");
  assert.equal(must(await api.signLinkDoc({ token, id: "not-in-link" } as never)), null);
  // אחת לבד
  const first = must(await api.signByLink({ token, signer: "דנה לוי", png: PNG, ids: [b] } as never));
  assert.equal(first.signed.length, 1);
  assert.equal((await noteRow(b)).status, "shipped");
  assert.equal((await noteRow(a)).status, "issued", "the others stay open");
  const after = must(await api.signLinkView({ token } as never))!;
  assert.deepEqual(after.notes!.filter((n) => n.signed).map((n) => n.id), [b]);
  // השאר בחתימה אחת
  const rest = must(await api.signByLink({ token, signer: "דנה לוי", png: PNG } as never));
  assert.equal(rest.signed.length, 2);
  for (const id of [a, c]) {
    const row = await noteRow(id);
    assert.deepEqual([row.status, row.pod_signer, row.pod_method], ["shipped", "דנה לוי", "link"]);
  }
  assert.match(((await raw(`select detail from delivery_events where delivery_id = $1 and action = 'ship'`, [a]))[0] as any).detail, /חתימה אחת על 2 תעודות/);
  assert.equal(must(await api.signLinkView({ token } as never)), null, "nothing left to sign: the link is done");
  assert.ok(!(await api.signByLink({ token, signer: "מישהו", png: PNG } as never)).ok);
  // בעיה: משימה אחת עם כל התעודות הפתוחות
  const [d, e] = [await issued(), await issued()];
  const two = await withTransaction((sql) => createBatchLink(sql, plantId, [d, e], "", "מנהל קישור"));
  must(await api.reportLinkProblem({ token: two.token, text: "חסר משטח" } as never));
  must(await api.reportLinkProblem({ token: two.token, text: "שוב" } as never));
  const tasks = (await raw(`select title from tasks where plant_id = $1 and title like 'בעיה בקישור חתימה%'`, [plantId])) as { title: string }[];
  assert.equal(tasks.length, 1);
  assert.match(tasks[0]!.title, /, /, "both notes in the one task");
  assert.equal(must(await api.signLinkView({ token: two.token } as never))!.notes!.length, 2, "the link keeps working after a problem");
});

test("signature files (spec 04 §5): with Blob each note of a shared link gets its own object, and a note closed another way meanwhile leaves no object behind", async () => {
  const { useBlobStore } = await import("@/lib/mes/files/blob.server");
  const objects = new Map<string, Buffer>();
  const before = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = "test-token";
  useBlobStore({ put: async (p, body) => (objects.set(p, body), p), get: async (p) => (objects.has(p) ? { bytes: objects.get(p)!, contentType: "image/png" } : null), remove: async (p) => void objects.delete(p) });
  try {
    await plant();
    const [a, b, c] = [await issued(), await issued(), await issued()];
    const plantId = ((await raw(`select plant_id from deliveries where id = $1`, [a]))[0] as any).plant_id as string;
    const { withTransaction } = await import("@/lib/db");
    const { createBatchLink } = await import("@/lib/mes/api/sign-link-batch.server");
    const made = await withTransaction((sql) => createBatchLink(sql, plantId, [a, b, c], "buyer@x.test", "מנהל קישור"));
    // התעודה c נסגרת בדרך אחרת לפני החתימה
    await raw(`update deliveries set status = 'shipped', pod_name = 'ידני' where id = $1`, [c]);
    const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("-sig")]).toString("base64");
    must(await api.signByLink({ token: made.token, signer: "דנה לוי", png } as never));
    const refA = (await noteRow(a)).pod_data as string;
    const refB = (await noteRow(b)).pod_data as string;
    assert.match(refA, /^blob:plants\/.+\/pod\/.+\//);
    assert.notEqual(refA, refB, "one object per note");
    assert.equal(objects.size, 2, "the note that closed meanwhile left no object");
    objects.delete(refA.slice(5));
    assert.ok(objects.has(refB.slice(5)), "removing one note's object does not touch another's evidence");
  } finally {
    useBlobStore(null);
    if (before === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = before;
  }
});
