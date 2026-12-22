// הזמנה לאישור הלקוח במייל (משתמש, 20.10.2026: "מצורפת הזמנה לאישורך" + שם הלקוח — נא להחזיר חתום): נשלחת מתיבת המפעל,
// עם אישור ההזמנה כ־PDF. שליחה מדומה — שום מייל לא יוצא.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";
import type { OutMail } from "@/lib/mes/mail/send.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("an opened order goes to the customer for approval: 'מצורפת הזמנה לאישורך – <customer>. נא להחזיר חתום.', the order as a PDF, from the plant's mailbox; a bad address or no PDF — refused, nothing sent", async () => {
  const uid = `oa-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "תם", `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל אישורים" }));
  const jobNo = String(700000 + Math.floor(Math.random() * 99999));
  const { id } = must(await api.createOrder({ jobNo, orderNo: "2026/1375", customer: "לקוח י שותפות מוגבלת", itemCode: "שרוול", description: "מארז", qty: 1000, gross: 1000, dueDate: "2026-11-17" } as never));
  const code = ((await raw(`select order_code from orders where id = $1`, [id]))[0] as { order_code: string }).order_code;
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(plantId, sent);
  try {
    const pdf = Buffer.from("%PDF-1.4 test").toString("base64");
    const bad = await api.sendOrderForApproval({ code, to: ["not-an-address"], pdf } as never);
    assert.ok(!bad.ok && /כתובת לא תקינה/.test(bad.error));
    const noPdf = await api.sendOrderForApproval({ code, to: ["user44@example.com"], pdf: "" } as never);
    assert.ok(!noPdf.ok && /PDF/.test(noPdf.error));
    assert.equal(sent.length, 0);
    const done = must(await api.sendOrderForApproval({ code, to: ["user44@example.com"], pdf } as never));
    assert.equal(done.sentTo, "user44@example.com");
    const mail = sent[0]!.mail!;
    assert.deepEqual(mail.to, ["user44@example.com"]);
    assert.equal(mail.subject, `הזמנה ${code} לאישורך · לקוח י שותפות מוגבלת`);
    assert.match(mail.text, /^מצורפת הזמנה לאישורך – לקוח י שותפות מוגבלת\.\nנא להחזיר חתום\./);
    assert.equal(mail.attachments?.[0]?.contentType, "application/pdf");
    assert.equal(mail.attachments?.[0]?.filename, `הזמנה ${code.replace(/\//g, "-")}.pdf`);
    const unknown = await api.sendOrderForApproval({ code: "99/99999", to: ["a@b.co"], pdf } as never);
    assert.ok(!unknown.ok && /לא נמצאה/.test(unknown.error));
  } finally {
    resetGmailOut();
  }
});
