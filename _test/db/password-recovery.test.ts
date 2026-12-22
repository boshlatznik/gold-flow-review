// שחזור סיסמה: "שכחתי סיסמה" שולח קישור למנהלים שסומנו (לא למשתמש), והסימון מנוהל במסך העובדים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setMailSender, type OutMail } from "@/lib/mes/mail/send.server";
import { sealSecret } from "@/lib/mes/mail/secret.server";
import { sendRecoveryRequest } from "@/lib/mes/mail/recovery.server";
import { workerEmail } from "@/lib/mes/rules/worker-login";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("password recovery: the request goes to the checked managers with the one-time link (never the password); the checkbox is for managers only and never left empty", async () => {
  const uid = `pr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "תם", `${uid}@gold.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל שחזור" }));
  // תיבת Gmail מחוברת לשליחה (השליחה עצמה מדומה)
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'user4@example.com', 'connected', 'gmail', $3)`, [
    `gmail-${p.plantId}`,
    p.plantId,
    sealSecret("abcdabcdabcdabcd"),
  ]);
  const sent: { from: string; mail: OutMail }[] = [];
  setMailSender(async (from, mail) => {
    sent.push({ from: from.address, mail });
  });
  try {
    must(await api.createOperator({ name: "מתן", username: "matan", email: "", password: "first-pass-1", role: "operator", machineIds: [] }));
    must(await api.setRecoveryReceiver({ userId: uid, on: true }));
    const people = must(await api.listPeople()).people;
    assert.equal(people.find((x) => x.userId === uid)!.getsRecovery, true);
    const matan = people.find((x) => x.username === "matan")!;
    assert.equal((await api.setRecoveryReceiver({ userId: matan.userId, on: true })).ok, false, "only managers");
    assert.equal((await api.setRecoveryReceiver({ userId: uid, on: false })).ok, false, "at least one manager keeps receiving");

    // "שכחתי סיסמה" של העובד: better-auth יוצר קישור וקורא לזה — מייל למנהל המסומן, עם הקישור
    await sendRecoveryRequest({ id: matan.userId, email: workerEmail("matan"), name: "מתן" }, "https://gold-mes.vercel.app/api/auth/reset-password/TOKEN1?callbackURL=/reset-password");
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]!.mail.to, [`${uid}@gold.test`], "to the checked manager, not to the worker");
    assert.equal(sent[0]!.from, "user4@example.com", "sent from the connected Gmail");
    assert.match(sent[0]!.mail.text, /מתן ביקש\/ה לשחזר סיסמה/);
    assert.match(sent[0]!.mail.text, /TOKEN1/);
    assert.ok(!sent[0]!.mail.text.includes("first-pass-1"), "never the password");
    assert.ok(!sent[0]!.mail.text.includes("workers.nativ.invalid"), "the internal worker address is not shown");

    // מנהל שני מסומן — אפשר להוריד את הראשון, והבקשה הולכת לשני
    const other = `pr2-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכן א', $2, true)`, [other, `${other}@gold.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role) values ($1, $2, 'סוכן א', 'manager')`, [other, p.plantId]);
    must(await api.setRecoveryReceiver({ userId: other, on: true }));
    must(await api.setRecoveryReceiver({ userId: uid, on: false }));
    await sendRecoveryRequest({ id: matan.userId, email: workerEmail("matan"), name: "מתן" }, "https://x/TOKEN2");
    assert.deepEqual(sent[1]!.mail.to, [`${other}@gold.test`]);
    // הרשאת אישור מייל מהמסך: הראשון — כל מנהל; אחר כך רק מורשה מרשה; לא מורידים את האחרון
    await raw(`update members set can_approve_mail = false where plant_id = $1`, [p.plantId]);
    must(await api.setMailApprover({ userId: uid, on: true }));
    assert.equal(must(await api.listPeople()).people.find((x) => x.userId === uid)!.canApproveMail, true);
    assert.equal((await api.setMailApprover({ userId: uid, on: false })).ok, false, "the last approver stays");
    must(await api.setMailApprover({ userId: other, on: true }));
    must(await api.setMailApprover({ userId: other, on: false }));
    // הפיכה לעובד מבטלת את הסימון
    must(await api.setRecoveryReceiver({ userId: uid, on: true }));
    must(await api.setMemberRole({ userId: other, role: "operator" }));
    assert.equal(must(await api.listPeople()).people.find((x) => x.userId === other)!.getsRecovery, false);
  } finally {
    setMailSender(null);
  }
});
