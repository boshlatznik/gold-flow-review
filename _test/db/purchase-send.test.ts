// מודול הרכש, חלק 4 (בעלים 16.11.2026: "קודם חלק 4"): PDF של ההזמנה ומייל לספק — מאחורי מתג כבוי, רק לספקים שברשימה,
// ורק אחרי שההזמנה נמצאה בחשבשבת וזהה. הזמנה שנמסרה בטלפון / WhatsApp — מסמנים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";
import { fakeGmailOut } from "./gmail-out.ts";
import type { OutMail } from "@/lib/mes/mail/send.server";
import { mailBlockers, parseEmails, parseKeys } from "@/modules/purchasing/rules/send";
import { poPdf } from "@/modules/purchasing/server/po-pdf.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import type { PurchaseLine } from "@/modules/purchasing/rules/status";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);

// PNG שקוף 1×1 — חתימה
const SIG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

test("when a mail may go: approved, found in Hashavshevet and equal, the switch on, the supplier on the list, an address", () => {
  const ok = { status: "approved", hashState: "verified", supplierKey: "30500" };
  const on = { mailOn: true, mailSuppliers: ["30500"] };
  assert.deepEqual(mailBlockers(ok, on, ["a@b.co"]), []);
  assert.deepEqual(mailBlockers({ ...ok, hashState: "file" }, on, ["a@b.co"]), ['קודם חשבשבת: ההזמנה עוד לא נמצאה בחשבשבת (רענון ב"רכש היום" אחרי הקליטה)']);
  assert.deepEqual(mailBlockers({ ...ok, hashState: "mismatch" }, on, ["a@b.co"]), ["ההזמנה בחשבשבת שונה ממה שאושר — מתקנים קודם"]);
  assert.deepEqual(mailBlockers(ok, { ...on, mailOn: false }, ["a@b.co"]), ["שליחת מיילים לספקים כבויה (הבעלים מדליק בהגדרות הרכש)"]);
  assert.deepEqual(mailBlockers(ok, { ...on, mailSuppliers: ["21728"] }, ["a@b.co"]), ["הספק עוד לא ברשימת הספקים שמקבלים מייל (הבעלים מוסיף בהגדרות הרכש)"]);
  assert.deepEqual(mailBlockers({ ...ok, status: "draft" }, on, []), ["ההזמנה לא מאושרת", "אין כתובת מייל לספק"]);
  assert.deepEqual(parseEmails("user91@example.com; user92@example.com, user91@example.com  bad@ <user93@example.com>"), { ok: ["user91@example.com", "user92@example.com", "user93@example.com"], bad: ["bad@"] });
  assert.deepEqual(parseKeys("30500, 21728\n30500 ;"), ["30500", "21728"]);
});

test("the PDF: an A4 document with the order, also with a signature and two currencies", async () => {
  const pdf = Buffer.from(
    await poPdf({
      letterhead: ['אות הזהב תעשיות אריזות ודפוס בע"מ', "טל׳ 09-5550010 · user18@example.com"],
      numberText: "26/R00001",
      docDate: "2026-11-17",
      supplierName: "ג.ר",
      supplierKey: "30500",
      lines: [
        { itemKey: "MIT429", itemName: "דבק אוקלין 4197", details: "4 גלונים של 31 ק\"ג", qty: 4, unit: "גלון", price: 7.6, currency: "אירו", due: "2026-11-24" },
        { itemKey: "HTS258", itemName: "ח\"צ איפלוט חום 61.5x71.5 ארוך", details: "", qty: 10000, unit: "", price: 1.234, currency: 'ש"ח', due: null },
      ],
      note: "לתאם אספקה עם אמג'ד",
      confirmText: "נא לאשר את קבלת ההזמנה ואת מועד האספקה בהשבה למייל זה",
      signer: { name: "הבעלים", image: SIG },
    }),
  );
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(pdf.length > 5000);
  const { PDFDocument } = await import("pdf-lib");
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), 1, "one page");
});

async function setup() {
  const owner = `ps-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "הבעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל שליחה" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  await raw(`update members set signature_image = $1 where user_id = $2`, [SIG, owner]);
  must(await api.createOperator({ name: "משרד", email: `adm-${crypto.randomUUID().slice(0, 5)}@t.test`, password: "12345678", role: "manager", roles: ["admin"] } as never));
  must(await api.createOperator({ name: "מנהל ייצור", email: `prod-${crypto.randomUUID().slice(0, 5)}@t.test`, password: "12345678", role: "manager", roles: ["production"] } as never));
  const idOf = async (name: string) => ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2`, [name, p.plantId]))[0] as any).user_id as string;
  const admin = await idOf("משרד");
  const production = await idOf("מנהל ייצור");
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(p.plantId, sent, {});
  // הזמנה מאושרת לספק 30500 (ג.ר), עם קובץ, ונמצאת בחשבשבת וזהה
  const { id } = must(await pu.purchaseDraft({ requestIds: [] }));
  const head = { supplierKey: "30500", supplierName: "ג.ר", due: "2026-12-01", note: "", internalNote: "" };
  const line = { itemKey: "GR-100", itemName: "שירות ג.ר", details: "", qty: 2, unit: "", price: 50, currency: 'ש"ח', due: null, jobNo: "", requestId: null, lastPrice: null, lastCurrency: null, lastNumber: null, lastDate: null };
  must(await pu.purchaseOrderSave({ id, head, lines: [line] }));
  const o = must(await pu.purchaseApprove({ id }));
  must(await pu.purchaseOrderFile({ id }));
  const verify = async () => {
    const apply = await import("@/modules/purchasing/server/apply.server");
    const l: PurchaseLine = { lineId: 195000, docId: 99400, number: o.number!, date: israelYmd(), accountKey: "30500", accountName: "ג.ר", line: 1, itemKey: "GR-100", itemName: "שירות ג.ר", details: "", qty: 2, open: 2, closed: 0, received: 0, receivedAt: null, due: "2026-12-01", price: 50, currency: 'ש"ח', docClosed: false };
    await apply.applyPurchasing(p.plantId, [l], { at: new Date().toISOString() });
  };
  return { p, owner, admin, production, sent, id, number: o.numberText, verify };
}

test("the mail: refused before Hashavshevet, while the switch is off, and for a supplier not on the list; then it goes from the plant's box with the PDF, the addresses are kept, and the log says to whom", async () => {
  const f = await setup();
  asUser(f.admin);
  assert.match(err(await pu.purchaseSend({ id: f.id, emails: "user91@example.com" })), /קודם חשבשבת/);
  await f.verify();
  assert.match(err(await pu.purchaseSend({ id: f.id, emails: "user91@example.com" })), /שליחת מיילים לספקים כבויה/);
  assert.match(err(await pu.purchaseSettingsSave({ mailOn: true, mailSuppliers: "30500", letterhead: "", confirmText: "" })), /לבעלים בלבד/, "the office can't switch it on");
  assert.equal((await pu.purchaseSettingsGet()).ok, false);

  asUser(f.owner);
  must(await pu.purchaseSettingsSave({ mailOn: true, mailSuppliers: "21728", letterhead: 'אות הזהב תעשיות אריזות ודפוס בע"מ\nטל׳ 09-5550010', confirmText: "" }));
  asUser(f.admin);
  assert.match(err(await pu.purchaseSend({ id: f.id, emails: "user91@example.com" })), /לא ברשימת הספקים/);
  assert.match(err(await pu.purchaseSend({ id: f.id, emails: "orders@" })), /כתובת לא תקינה/);
  assert.equal(f.sent.length, 0, "nothing left so far");

  asUser(f.owner);
  const s = must(await pu.purchaseSettingsSave({ mailOn: true, mailSuppliers: "21728, 30500", letterhead: 'אות הזהב תעשיות אריזות ודפוס בע"מ\nטל׳ 09-5550010', confirmText: "" }));
  assert.equal(s.mailSuppliers, "21728, 30500");
  assert.equal(s.confirmText, "נא לאשר את קבלת ההזמנה ואת מועד האספקה בהשבה למייל זה", "an empty text falls back to the default");
  asUser(f.admin);
  const page = must(await pu.purchaseSend({ id: f.id, emails: "user91@example.com, user92@example.com" }));
  assert.equal(f.sent.length, 1);
  const mail = f.sent[0]!.mail!;
  assert.deepEqual(mail.to, ["user91@example.com", "user92@example.com"]);
  assert.equal(mail.subject, `הזמנת רכש ${f.number} · אות הזהב תעשיות אריזות ודפוס בע"מ`);
  assert.equal(mail.fromName, "משרד");
  assert.match(mail.text, /נא לאשר את קבלת ההזמנה/);
  assert.equal(mail.attachments?.[0]?.contentType, "application/pdf");
  assert.equal(mail.attachments?.[0]?.filename, `PO-${f.number.replace("/", "-")}.pdf`);
  assert.equal(mail.attachments?.[0]?.content.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.equal(page.sentVia, "mail");
  assert.equal(page.sentTo, "user91@example.com, user92@example.com");
  assert.ok(page.events.some((e) => e.text === "נמסרה לספק · מייל ל־user91@example.com, user92@example.com"));
  const again = must(await pu.purchaseOrder(f.id));
  assert.equal(again.send.emails, "user91@example.com, user92@example.com", "the supplier's addresses are kept for next time");
  assert.deepEqual(again.send.blockers, []);

  asUser(f.production);
  assert.match(err(await pu.purchaseSend({ id: f.id, emails: "user91@example.com" })), /לבעלים ולאדמיניסטרציה/);
  assert.match(err(await pu.purchaseOrderPdf({ id: f.id })), /לבעלים ולאדמיניסטרציה/);
});

test("delivered by phone or WhatsApp: marked with a note, without the switch; never for a draft; mail stays the send button's", async () => {
  const f = await setup();
  asUser(f.admin);
  const page = must(await pu.purchaseMarkSent({ id: f.id, via: "phone", note: "דיברתי עם רונן" }));
  assert.equal(page.sentVia, "phone");
  assert.equal(page.sentNote, "דיברתי עם רונן");
  assert.ok(page.events.some((e) => e.text === "נמסרה לספק · נמסרה בטלפון · דיברתי עם רונן"));
  assert.match(err(await pu.purchaseMarkSent({ id: f.id, via: "mail", note: "" })), /דרך כפתור השליחה/);
  assert.match(err(await pu.purchaseMarkSent({ id: f.id, via: "pigeon", note: "" })), /לא מוכרת/);
  const { id } = must(await pu.purchaseDraft({ requestIds: [] }));
  assert.match(err(await pu.purchaseMarkSent({ id, via: "whatsapp", note: "" })), /רק הזמנה מאושרת/);
  const pdf = must(await pu.purchaseOrderPdf({ id: f.id }));
  assert.equal(Buffer.from(pdf.pdf, "base64").subarray(0, 5).toString("latin1"), "%PDF-");
  assert.equal(f.sent.length, 0, "no mail");
});

test("send log (CTO 1.12): a failed mail is logged with to whom and why, the order is not marked sent, /ops lists it; a resend that works clears it; nothing leaves without the button", async () => {
  const f = await setup();
  await f.verify();
  asUser(f.owner);
  must(await pu.purchaseSettingsSave({ mailOn: true, mailSuppliers: "30500", letterhead: "אות הזהב", confirmText: "" }));
  // the plant's box refuses: Gmail 503
  let down = true;
  await fakeGmailOut(f.p.plantId, f.sent, { fail: () => down });
  asUser(f.admin);
  assert.match(err(await pu.purchaseSend({ id: f.id, emails: "user91@example.com" })), /השליחה לספק נכשלה, ההזמנה לא סומנה כנשלחה: Gmail 503/);
  let page = must(await pu.purchaseOrder(f.id));
  assert.equal(page.sentAt ?? "", "", "not marked sent");
  assert.equal(page.sendFailed, true);
  assert.deepEqual(page.sends.map((s) => [s.ok, s.via, s.to, s.why, s.by]), [[false, "mail", ["user91@example.com"], "Gmail 503", "משרד"]]);
  assert.ok(page.events.some((e) => e.text === "השליחה לספק נכשלה · user91@example.com · Gmail 503"));
  const { opsItems, opsCenter } = await import("@/modules/ops_center/server/ops-center.server");
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const now = new Date();
  const failedItems = (await opsItems(sql, f.p.plantId, now)).filter((i) => i.kind === "poSendFailed");
  assert.deepEqual(failedItems.map((i) => [i.href, i.owner, i.area]), [[`/purchasing/${f.id}`, "admin", "purchasing"]]);
  const gh = async () => ({ read: false as const, alertsUrl: "a", todoUrl: "t" });
  const tile = (await opsCenter(sql, f.p.plantId, now, gh, async () => ({ count: 0, rows: [] }))).tiles.find((t) => t.id === "purchasing")!;
  assert.deepEqual([tile.level, tile.problems.find((p) => p.key === "poSendFailed")?.n], ["bad", 1]);

  // resend: the same button, now it goes; the log keeps both, newest first, and /ops is clear
  down = false;
  page = must(await pu.purchaseSend({ id: f.id, emails: "user91@example.com" }));
  assert.equal(f.sent.length, 1, "one mail, only from the press that worked");
  assert.equal(page.sendFailed, false);
  assert.deepEqual(page.sends.map((s) => s.ok), [true, false]);
  assert.deepEqual(page.sends[0]!.to, ["user91@example.com"]);
  assert.equal((await opsItems(sql, f.p.plantId, now)).filter((i) => i.kind === "poSendFailed").length, 0);
  // a second resend works too and is a separate line
  page = must(await pu.purchaseSend({ id: f.id, emails: "user91@example.com" }));
  assert.equal(f.sent.length, 2);
  assert.deepEqual(page.sends.map((s) => s.ok), [true, true, false]);
});

test("send log rule: newest first, the last attempt decides; phone after a failure clears it", async () => {
  const { sendLog, lastSendFailed } = await import("@/modules/purchasing/rules/send");
  const ev = (at: string, action: string, detail: unknown) => ({ at, by_name: "משרד", action, detail });
  const log = sendLog([
    ev("2026-12-01 08:00:00+00", "approve", {}),
    ev("2026-12-01 09:00:00+00", "send-failed", { via: "mail", to: ["a@b.co"], why: "Gmail 503" }),
    ev("2026-12-01 09:05:00+00", "sent", JSON.stringify({ via: "mail", to: ["a@b.co", "c@d.co"], rejected: ["c@d.co"] })),
  ]);
  assert.deepEqual(log.map((s) => [s.ok, s.to.length, s.rejected]), [[true, 2, ["c@d.co"]], [false, 1, []]]);
  assert.equal(lastSendFailed(log), false);
  assert.equal(lastSendFailed(sendLog([ev("1", "sent", { via: "phone", note: "רונן" }), ev("2", "send-failed", "{bad json")])), true, "a broken detail still counts as an attempt");
  assert.equal(lastSendFailed(sendLog([ev("1", "send-failed", {}), ev("2", "sent", { via: "phone", note: "רונן" })])), false);
  assert.equal(lastSendFailed([]), false);
});

test("money on the PO: each line and the VAT rounded to the agora, half up, without floating-point drift; the screen's totals match the PDF", async () => {
  const { cents, totalsByCurrency } = await import("@/modules/purchasing/rules/order");
  const { poDoc } = await import("@/modules/purchasing/rules/po-doc");
  assert.equal(cents(1.005), 1.01, "1.005 is 100.49999… in floating point");
  assert.equal(cents(1.25 * 0.18), 0.23, "0.22499999999999998");
  assert.equal(cents(0.1 * 3), 0.3);
  assert.equal(cents(2.344), 2.34);
  assert.equal(cents(-1.005), -1.01);
  assert.equal(cents(Number.NaN), 0);
  const doc = poDoc([{ itemKey: "A", itemName: "a", details: "", qty: 1, unit: "", price: 1.25, currency: 'ש"ח', due: null }], (d) => d);
  assert.deepEqual(doc.totals[0], { currency: 'ש"ח', net: "₪ 1.25", vat: "₪ 0.23", gross: "₪ 1.48" });
  // three lines of 0.335: each line is 0.34, the sum 1.02 on both the screen and the PDF (until 1.12 the screen rounded the running sum: 1.01)
  const lines = [0, 1, 2].map(() => ({ itemKey: "B", itemName: "b", details: "", qty: 1, unit: "", price: 0.335, currency: 'ש"ח', due: null }));
  assert.deepEqual(totalsByCurrency(lines), [{ currency: 'ש"ח', total: 1.02 }]);
  assert.equal(poDoc(lines, (d) => d).totals[0]!.net, "₪ 1.02");
});
