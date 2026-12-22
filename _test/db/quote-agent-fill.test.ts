// מילוי פרטי הסוכן מחלון שליחת ההצעה (the owner 7.12): נשמר ברשומת הסוכן, ונקרא חזרה לאותו סוכן בהצעה אחרת ובכל מקום
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { emptyQuote, type QuoteInput } from "@/lib/mes/quote";
import { jpegsToPdf, toBase64 } from "@/lib/mes/jpeg-pdf";
import { agentEmailOf } from "@/lib/mes/rules/quote-wa";
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";
import type { OutMail } from "@/lib/mes/mail/send.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp): void {
  assert.equal(r.ok, false, "expected failure");
  assert.match((r as { error: string }).error, re);
}
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x20, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
const PDF = toBase64(jpegsToPdf([JPEG]));

function quoteInput(customer: string, agentId: string): QuoteInput {
  const q = emptyQuote();
  return { ...q, customer, agentId, itemCode: "BOX-77", description: "קופסה", qty: 5000, ups: 4, sheetW: 70, sheetL: 100, gsm: 300, steps: { ...q.steps, print: true, die: true, glue: true, ship: true }, prices: { glue: 123.45 }, tiers: [5000], sale: [1.25], paymentTerms: "שוטף + 60", shipCity: "נתניה" };
}

test("agentEmailOf: own contact email first, else a real account email; a user-name login has none", () => {
  assert.equal(agentEmailOf({ contactEmail: " A@B.co ", accountEmail: "user70@example.com", username: "" }), "a@b.co");
  assert.equal(agentEmailOf({ contactEmail: "", accountEmail: "user70@example.com", username: null }), "user70@example.com");
  assert.equal(agentEmailOf({ contactEmail: "", accountEmail: "worker@workers.invalid", username: "ibrahim" }), "");
  assert.equal(agentEmailOf({ contactEmail: "bad", accountEmail: "", username: "" }), "");
});

test("an agent's missing email/phone filled from the send dialog is saved on the agent and read back on another quote", async () => {
  const uid = `qf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל מכירות", `${uid}@t.test`]);
  asUser(uid);
  const me = must(await api.bootstrap({ plantName: "מפעל מילוי סוכן" }));
  // סוכן שנכנס בשם משתמש: אין לו מייל אמיתי ואין נייד
  const agent = `ag-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [agent, "סוכן בדיקה", `${agent}@workers.nativ.invalid`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, sales_agent, username) values ($1, $2, 'סוכן בדיקה', 'operator', '', true, $3)`, [agent, me.plantId, `u_${agent}`]);
  const c2 = `לקוח ב ${agent}`;
  await raw(`insert into customers (id, plant_id, name, agent_user_id) values ($1, $2, $3, $4)`, [crypto.randomUUID(), me.plantId, c2, agent]);

  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(me.plantId, sent);
  try {
    const read = async () => must(await quotes.quoteAgentContacts({ data: "" } as never)).find((a) => a.userId === agent)!;
    assert.deepEqual([(await read()).email, (await read()).phone], ["", ""]);
    const q1 = must(await quotes.saveQuote({ input: quoteInput("לקוח א", agent), id: "" }));
    fails(await quotes.sendQuote({ id: q1.id, to: [], contactId: "", pdf: PDF, agentId: agent }), /אין מייל/);

    // מילוי: מייל ונייד לא תקינים נדחים, סוכן שאינו סוכן נדחה
    fails(await quotes.setQuoteAgentContact({ userId: agent, email: "nope", phone: "" }), /לא תקינה/);
    fails(await quotes.setQuoteAgentContact({ userId: agent, email: "", phone: "123" }), /נייד/);
    fails(await quotes.setQuoteAgentContact({ userId: uid, email: "a@b.co", phone: "" }), /אינו סוכן/);
    fails(await quotes.setQuoteAgentContact({ userId: agent, email: "", phone: "" }), /כותבים/);
    // בלי הרשאה (עובד שאינו מנהל מכירות, גם אם הוא הסוכן עצמו): נדחה, ושום דבר לא נכתב
    asUser(agent);
    fails(await quotes.setQuoteAgentContact({ userId: agent, email: "own@firm.test", phone: "" }), /שמורה למנהל/);
    asUser(uid);
    assert.equal((await read()).email, "");
    must(await quotes.setQuoteAgentContact({ userId: agent, email: "Agent.One@firm.test", phone: "050-123 4567" }));

    // אותו סוכן, הצעה אחרת ולקוח אחר: הפרטים כבר שם
    assert.deepEqual([(await read()).email, (await read()).phone], ["agent.one@firm.test", "050-123 4567"]);
    const contacts = must(await quotes.listContacts(c2)).find((c) => c.agent);
    assert.deepEqual([contacts?.email, contacts?.phone], ["agent.one@firm.test", "050-123 4567"], "the customer card's agent contact reads the same record");
    const q2 = must(await quotes.saveQuote({ input: quoteInput(c2, agent), id: "" }));
    must(await quotes.sendQuote({ id: q2.id, to: [], contactId: "", pdf: PDF, agentId: agent, message: "הודעה אישית" }));
    assert.deepEqual(sent[0]!.mail!.to, ["agent.one@firm.test"]);
    assert.ok(sent[0]!.mail!.text.includes("הודעה אישית"));
    // לקוח + סוכן יחד: שני מיילים, והיומן אומר מי קיבל
    must(await quotes.sendQuote({ id: q1.id, to: ["cust@x.test"], contactId: "", pdf: PDF, agentId: agent }));
    assert.deepEqual(sent.map((s) => s.mail!.to), [["agent.one@firm.test"], ["cust@x.test"], ["agent.one@firm.test"]]);
    const logs = (await raw(`select input from delivery_actions where plant_id = $1 and action = 'quote.mail' order by at`, [me.plantId])) as { input: { toAgent: boolean; toCustomer: number } }[];
    assert.deepEqual(logs.map((l) => [l.input.toAgent, l.input.toCustomer]), [[true, 0], [true, 1]]);
  } finally {
    resetGmailOut();
  }
});
