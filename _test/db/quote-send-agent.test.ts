// שליחת הצעה לסוכן או לנמעני הלקוח (the owner 7.12): מייל ונייד מהרשומה של הסוכן, הודעה אישית לכל מי שסומן, ויומן מי קיבל
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import { defaultAgent, sendRecipientsError } from "@/lib/mes/rules/quote-wa";

const ok = (a: string) => /^\S+@\S+\.\S+$/.test(a);

test("recipients: customer, agent or both; each channel needs its own valid detail", () => {
  // סוכן בלבד במייל
  assert.equal(sendRecipientsError({ email: true, wa: false, emails: ["agent@x.co"], phones: [] }, ok), "");
  // לסוכן אין מייל — לא נשלח, והשגיאה ברורה
  assert.equal(sendRecipientsError({ email: true, wa: false, emails: [], phones: [] }, ok), "email");
  // וואטסאפ לסוכן ולנמען הלקוח יחד; נייד לא תקין אצל אחד חוסם
  assert.equal(sendRecipientsError({ email: false, wa: true, emails: [], phones: ["0501234567", "0580000014"] }, ok), "");
  assert.equal(sendRecipientsError({ email: false, wa: true, emails: [], phones: ["0501234567", ""] }, ok), "phone");
  assert.equal(sendRecipientsError({ email: false, wa: true, emails: [], phones: [] }, ok), "phone");
  assert.equal(sendRecipientsError({ email: false, wa: false, emails: [], phones: [] }, ok), "none");
});

test("the dialog's agent defaults to the quote's agent, and only when still a plant agent", () => {
  const list = [{ userId: "a1" }, { userId: "a2" }];
  assert.equal(defaultAgent("a2", list), "a2");
  assert.equal(defaultAgent("gone", list), "");
  assert.equal(defaultAgent("", list), "");
});

test("server: agent mail/phone from the member's own record (no new field), sent by the existing mail path, logged who got it", () => {
  const api = fs.readFileSync("src/lib/mes/quote-api.ts", "utf8");
  assert.ok(api.includes("export const quoteAgentContacts"), "agent list with email + phone");
  assert.ok(api.includes("select m.user_id, m.display_name as name, u.email, m.phone, m.username"), "email from the account, phone from members.phone");
  assert.ok(api.includes("agentId: str(o.agentId, 80)"), "sendQuote takes the chosen agent");
  assert.ok(api.includes("אינו סוכן במפעל"), "a non-agent id is refused");
  assert.ok((api.match(/"quote\.mail"/g) ?? []).length === 2, "agent-only and customer(+agent) sends are logged");
  assert.ok(api.includes("toAgent: !!agentToo, toCustomer: data.to.length"), "log says agent vs customer");
  assert.ok(api.includes("(סוכן)"), "the quote's sent_to shows the agent copy");
  assert.ok(fs.readFileSync("migrations/0341_member_contact_email.sql", "utf8").includes("add column if not exists contact_email"), "additive migration");
});

test("screen: agent section with pick, mail/WhatsApp ticks, plain missing-detail notes with links; texts in he/en/th/hi", () => {
  const src = fs.readFileSync("src/routes/_app/quote.tsx", "utf8");
  assert.ok(src.includes("quoteAgentContacts") && src.includes("agentWaTicked") && src.includes("agentTicked"));
  assert.ok(src.includes("setQuoteAgentContact") && src.includes("saveAgentFill"), "missing email / phone filled inline, saved on the agent");
  assert.ok(src.includes("sendMail(toAgent"), "the existing mail path");
  for (const l of ["he", "en", "th", "hi"]) {
    const b = fs.readFileSync(`src/lib/i18n/${l}.ts`, "utf8");
    for (const k of ["agent", "agentPick", "agentNone", "fillEmail", "fillPhone", "fillSave", "waSkipped"]) assert.ok(b.includes(`"quote.send.${k}"`), `${l} ${k}`);
  }
});
