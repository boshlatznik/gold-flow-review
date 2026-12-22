// הצעת מחיר ככלי עבודה: שמירה (טיוטה במקום, גרסה חדשה אחרי שליחה), אנשי קשר, שליחה מ־Gmail עם PDF, וטעינה חזרה בלי לאבד תחנות ומחיר.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { calcQuote, emptyQuote, type QuoteInput } from "@/lib/mes/quote";
import { jpegSize, jpegsToPdf, toBase64 } from "@/lib/mes/jpeg-pdf";
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";
import type { OutMail } from "@/lib/mes/mail/send.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

/** JPEG מינימלי (כותרת SOF0 בלבד, 32×16) — מספיק לבניית PDF */
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x20, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
const PDF = toBase64(jpegsToPdf([JPEG]));

async function plant() {
  const uid = `qd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "רונית מכירות", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל הצעות מחיר" }));
}

function quoteInput(customer: string, over: Partial<QuoteInput> = {}): QuoteInput {
  const q = emptyQuote();
  return {
    ...q,
    customer,
    itemCode: "BOX-77",
    description: "קופסת מתנה",
    qty: 5000,
    ups: 4,
    sheetW: 70,
    sheetL: 100,
    gsm: 300,
    steps: { ...q.steps, print: true, die: true, glue: true, ship: true },
    prices: { glue: 123.45 },
    // בלי מחיר מכירה אין מכתב ללקוח (שליחה נחסמת)
    tiers: [5000],
    sale: [1.25],
    // לקוח חדש בלי תנאים בכרטיס — בוחרים בהצעה (בעלים 25.10)
    paymentTerms: "שוטף + 60",
    shipCity: "נתניה",
    ...over,
  };
}

test("jpeg → pdf: size from the header, one A4 page per image", () => {
  assert.deepEqual(jpegSize(JPEG), { width: 32, height: 16 });
  const pdf = new TextDecoder("latin1").decode(jpegsToPdf([JPEG, JPEG]));
  assert.ok(pdf.startsWith("%PDF-1.4"));
  assert.match(pdf, /\/Type \/Pages \/Count 2/);
  assert.equal((pdf.match(/\/Subtype \/Image/g) ?? []).length, 2);
  assert.match(pdf, /%%EOF\n$/);
});

test("quote desk: save, two contacts, send to one from Gmail in the manager's name with the PDF, load back with stations and price; edit after send is a new version", async () => {
  const me = await plant();
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(me.plantId, sent);
  try {
    const customer = `לקוח הצעות ${crypto.randomUUID().slice(0, 4)}`;
    const input = quoteInput(customer);
    const first = must(await quotes.saveQuote({ input, id: "" }));
    assert.equal(first.version, 1);
    // טיוטה נשמרת במקום: אותו מספר, בלי שורה חדשה
    const again = must(await quotes.saveQuote({ input: { ...input, qty: 6000 }, id: first.id }));
    assert.deepEqual([again.id, again.quoteNo, again.newVersion], [first.id, first.quoteNo, false]);
    assert.equal(((await raw(`select count(*)::int as n from quotes where plant_id = $1`, [me.plantId]))[0] as any).n, 1);

    // שני אנשי קשר
    const michal = must(await quotes.addContact({ customer, name: "מיכל", role: "רכש", email: "Michal@Cust.test" }));
    const dani = must(await quotes.addContact({ customer, name: "דני", role: "מנכ״ל", email: "dani@cust.test" }));
    fails(await quotes.addContact({ customer, name: "בלי מייל", role: "", email: "x" }), /מייל/);
    assert.deepEqual(must(await quotes.listContacts(customer)).map((c) => [c.name, c.role, c.email]), [["מיכל", "רכש", "michal@cust.test"], ["דני", "מנכ״ל", "dani@cust.test"]]);

    // שליחה לאחד מהם
    const done = must(await quotes.sendQuote({ id: first.id, to: [michal.email], contactId: michal.id, pdf: PDF }));
    assert.equal(sent.length, 1);
    const mail = sent[0]!.mail!;
    assert.deepEqual(mail.to, ["michal@cust.test"], "only the chosen contact");
    assert.ok(!mail.to.includes(dani.email));
    assert.ok(mail.subject.includes(first.quoteNo) && mail.subject.includes(customer), mail.subject);
    assert.match(mail.text, /שלום מיכל/);
    assert.ok(mail.text.includes(me.displayName), "signed by the manager who sent it");
    assert.ok(mail.fromName?.includes(me.displayName));
    assert.equal(mail.attachments?.length, 1);
    assert.match(mail.attachments![0]!.filename, /\.pdf$/);
    assert.equal(mail.attachments![0]!.content.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.deepEqual([done.sentTo, done.sentBy], ["michal@cust.test", me.displayName]);

    // טעינה חזרה לטופס: אותן תחנות, אותו מחיר ידני, אותו סה״כ
    const back = must(await quotes.getQuote(first.id)).quote;
    assert.equal(back.status, "sent");
    assert.equal(back.sentTo, "michal@cust.test");
    assert.equal(back.sentBy, me.displayName);
    assert.ok(back.sentAt);
    assert.deepEqual(back.input.steps, input.steps);
    assert.deepEqual(back.input.prices, input.prices);
    assert.equal(back.input.qty, 6000);
    assert.equal(back.total, calcQuote(back.input, must(await quotes.getQuoteRules())).total, "same price as the form calculates");

    // עריכה אחרי שליחה: גרסה חדשה; מה שהלקוח קיבל לא נדרס
    const v2 = must(await quotes.saveQuote({ input: { ...back.input, qty: 8000 }, id: first.id }));
    assert.equal(v2.newVersion, true);
    assert.notEqual(v2.id, first.id);
    assert.equal(v2.version, 2);
    assert.equal(v2.quoteNo, `${first.quoteNo}-2`);
    const kept = must(await quotes.getQuote(first.id));
    assert.equal(kept.quote.status, "sent");
    assert.equal(kept.quote.input.qty, 6000, "the sent version is unchanged");
    assert.deepEqual(kept.versions.map((v) => [v.version, v.status]), [[1, "sent"], [2, "draft"]]);
    // ברשימה: הגרסה האחרונה של כל הצעה
    const listed = must(await quotes.searchQuotes({ q: first.quoteNo })).rows;
    assert.deepEqual(listed.map((r) => r.id), [v2.id]);
    // טיוטת הגרסה החדשה נשמרת במקום
    const v2b = must(await quotes.saveQuote({ input: { ...back.input, qty: 9000 }, id: v2.id }));
    assert.deepEqual([v2b.id, v2b.newVersion], [v2.id, false]);
  } finally {
    resetGmailOut();
  }
});

test("quote send that fails leaves the quote a draft and returns the error", async () => {
  const me = await plant();
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(me.plantId, sent, { fail: () => true });
  try {
    const q = must(await quotes.saveQuote({ input: quoteInput("לקוח כשל"), id: "" }));
    fails(await quotes.sendQuote({ id: q.id, to: ["a@b.test"], contactId: "", pdf: PDF }), /השליחה נכשלה.*Gmail 503/);
    const back = must(await quotes.getQuote(q.id)).quote;
    assert.equal(back.status, "draft");
    assert.equal(back.sentAt, "");
    fails(await quotes.sendQuote({ id: q.id, to: ["not-an-email"], contactId: "", pdf: PDF }), /כתובת לא תקינה/);
    fails(await quotes.sendQuote({ id: q.id, to: [], contactId: "", pdf: PDF }), /נמען/);
  } finally {
    resetGmailOut();
  }
});

test("quote list is not cut at 40: search by number, customer, item code and date; status filter", async () => {
  const me = await plant();
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(me.plantId, sent);
  try {
    const made: { id: string; quoteNo: string }[] = [];
    for (let i = 0; i < 45; i++) made.push(must(await quotes.saveQuote({ input: quoteInput(i === 7 ? "לקוח מיוחד" : "לקוח רגיל", { itemCode: i === 9 ? "ITEM-NINE" : "BOX-77" }), id: "" })));
    const all = must(await quotes.searchQuotes({}));
    assert.equal(all.total, 45);
    assert.equal(all.rows.length, 45, "the whole list, not 40");
    assert.deepEqual(must(await quotes.searchQuotes({ q: "מיוחד" })).rows.map((r) => r.id), [made[7]!.id]);
    assert.deepEqual(must(await quotes.searchQuotes({ q: "ITEM-NINE" })).rows.map((r) => r.id), [made[9]!.id]);
    assert.deepEqual(must(await quotes.searchQuotes({ q: made[3]!.quoteNo })).rows.map((r) => r.id), [made[3]!.id]);
    const today = (await raw(`select to_char(now() at time zone 'Asia/Jerusalem', 'DD.MM.YYYY') as d`))[0] as any;
    assert.equal(must(await quotes.searchQuotes({ q: today.d })).total, 45, "by date");
    must(await quotes.sendQuote({ id: made[0]!.id, to: ["x@y.test"], contactId: "", pdf: PDF }));
    assert.deepEqual(must(await quotes.searchQuotes({ status: "sent" })).rows.map((r) => r.id), [made[0]!.id]);
    assert.equal(must(await quotes.searchQuotes({ status: "draft" })).total, 44);
  } finally {
    resetGmailOut();
  }
});

test("+ הצעה חדשה (owner 26.10: \"ההצעה תיהיה מיד טיוטה\"): a draft with a number at once, with strip / pack / shipping on; your own untouched empty draft opens again instead of a new one; once it has a customer — the next one is new", async () => {
  await plant();
  const first = must(await quotes.startQuote());
  assert.match(first.quoteNo, /^\d\d\/Q\d{5}$/);
  assert.equal(first.reused, false);
  const card = must(await quotes.getQuote(first.id as never)).quote;
  assert.equal(card.status, "draft");
  assert.deepEqual([card.input.steps.strip, card.input.steps.pack, card.input.steps.ship], [true, true, true]);
  const again = must(await quotes.startQuote());
  assert.deepEqual([again.id, again.reused], [first.id, true], "the same empty draft, not another");
  // saved with a customer: no longer empty
  must(await quotes.saveQuote({ input: quoteInput("לקוח טיוטה"), id: first.id, contactId: "" } as never));
  const next = must(await quotes.startQuote());
  assert.notEqual(next.id, first.id);
  assert.equal(next.reused, false);
});

test("the agent's mail (owner 12.11: \"מייל של הסוכן יהיה אופציה לכל לקוחותיו\"): offered on every customer of that agent, after the customer's own contacts; not on another agent's customer; not for an agent who logs in with a username (no real mail)", async () => {
  const me = await plant();
  const tag = crypto.randomUUID().slice(0, 6);
  const agent = async (name: string, email: string, username: string | null) => {
    const id = `ag-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, email]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, sales_agent, username) values ($1, $2, $3, 'operator', '', true, $4)`, [id, me.plantId, name, username]);
    return id;
  };
  const agentb = await agent("סוכנת ב", `agentb-${tag}@gold.test`, null);
  const other = await agent("אבי", `avi-${tag}@gold.test`, null);
  const worker = await agent("עובד א", `u-${tag}@workers.test`, `ibr${tag}`);
  const customer = async (name: string, agentId: string) => {
    await raw(`insert into customers (id, plant_id, name, email, agent_user_id) values ($1, $2, $3, $4, $5)`, [`c-${crypto.randomUUID().slice(0, 8)}`, me.plantId, name, `buy-${crypto.randomUUID().slice(0, 4)}@cust.test`, agentId]);
    return name;
  };
  const a = await customer(`לקוח א ${tag}`, agentb);
  const b = await customer(`לקוח ב ${tag}`, agentb);
  const c = await customer(`לקוח ג ${tag}`, other);
  const d = await customer(`לקוח ד ${tag}`, worker);
  must(await quotes.addContact({ customer: a, name: "מיכל", role: "רכש", email: "michal@cust.test" }));

  const list = async (name: string) => must(await quotes.listContacts(name)).map((x) => [x.name, x.role, x.email, Boolean(x.agent)]);
  const limorRow = ["סוכנת ב", "הסוכן", `agentb-${tag}@gold.test`, true];
  const la = await list(a);
  assert.deepEqual(la.at(-1), limorRow, JSON.stringify(la));
  assert.equal(la.length, 3, "card mail, מיכל, the agent");
  assert.deepEqual((await list(b)).at(-1), limorRow, "every customer of the agent");
  assert.ok(!(await list(c)).some((x) => x[2] === `agentb-${tag}@gold.test`), "not on another agent's customer");
  assert.deepEqual((await list(c)).at(-1), ["אבי", "הסוכן", `avi-${tag}@gold.test`, true]);
  assert.ok(!(await list(d)).some((x) => x[3]), "an agent with a username login has no real mail");
});

/* ───── בעלים 17.11: עריכה והסרה של אנשי קשר, סוכן שחותם על ההצעה, שליחה לסוכן או ללקוח ───── */

test("contacts (owner 17.11: \"אפשרות להסרת איש קשר שהוספתי - או לעריכת איש קשר קיים (אפילו אם מכרטיס הלקוח)\"): edit an added one and the card's own; remove an added one; the card's and the agent's are not removed", async () => {
  const me = await plant();
  const tag = crypto.randomUUID().slice(0, 6);
  const customer = `לקוח אנשי קשר ${tag}`;
  const cardId = `c-${tag}`;
  await raw(`insert into customers (id, plant_id, name, contact, email) values ($1, $2, $3, $4, $5)`, [cardId, me.plantId, customer, "רונית", `ronit-${tag}@cust.test`]);
  const added = must(await quotes.addContact({ customer, name: "מיכל", role: "רכש", email: "michal@cust.test" }));

  // עריכת מי שנוסף
  const edited = must(await quotes.updateContact({ id: added.id, name: "מיכל כהן", role: "מנהלת רכש", email: "Michal.K@Cust.test" }));
  assert.deepEqual([edited.name, edited.role, edited.email], ["מיכל כהן", "מנהלת רכש", "michal.k@cust.test"]);
  fails(await quotes.updateContact({ id: added.id, name: "מיכל", role: "", email: "x" }), /מייל/);
  // עריכת איש הקשר מכרטיס הלקוח — נשמר בכרטיס
  must(await quotes.updateContact({ id: `card:${cardId}`, name: "רונית לוי", role: "", email: `ronit.l-${tag}@cust.test` }));
  const card = (await raw(`select contact, email from customers where id = $1`, [cardId]))[0] as { contact: string; email: string };
  assert.deepEqual([card.contact, card.email], ["רונית לוי", `ronit.l-${tag}@cust.test`]);
  assert.deepEqual(
    must(await quotes.listContacts(customer)).map((c) => [c.name, c.email]),
    [
      ["רונית לוי", `ronit.l-${tag}@cust.test`],
      ["מיכל כהן", "michal.k@cust.test"],
    ],
  );

  // הסרה: רק מי שנוסף
  fails(await quotes.removeContact(`card:${cardId}`), /לא מוסרים/);
  fails(await quotes.removeContact("agent:someone"), /לא מוסרים/);
  must(await quotes.removeContact(added.id));
  assert.deepEqual(must(await quotes.listContacts(customer)).map((c) => c.name), ["רונית לוי"]);
  fails(await quotes.removeContact(added.id), /לא נמצא/);
});

test("versions by saves (owner 22.11; CTO 23.11): a changed save over 30 min after the last opens a new version, the old draft / agent version becomes \"גרסה קודמת\"; unchanged or within 30 min — in place; the list shows one row per thread, older versions open from the thread", async () => {
  await plant();
  const stale = (id: string) => raw(`update quotes set updated_at = now() - interval '2 hours' where id = $1`, [id]);
  const statusOf = async (id: string) => ((await raw(`select status from quotes where id = $1`, [id]))[0] as any).status;
  for (const start of ["draft", "agent"] as const) {
    const customer = `לקוח גרסאות ${start} ${crypto.randomUUID().slice(0, 4)}`;
    const input = quoteInput(customer);
    const first = must(await quotes.saveQuote({ input, id: "" }));
    await raw(`update quotes set status = $2 where id = $1`, [first.id, start]);
    const soon = must(await quotes.saveQuote({ input: { ...input, qty: 6000 }, id: first.id }));
    assert.deepEqual([soon.id, soon.newVersion], [first.id, false], `${start}: within 30 min — in place`);
    await stale(first.id);
    const same = must(await quotes.saveQuote({ input: { ...input, qty: 6000 }, id: first.id }));
    assert.deepEqual([same.id, same.newVersion], [first.id, false], `${start}: unchanged after a gap — in place`);
    await stale(first.id);
    const later = must(await quotes.saveQuote({ input: { ...input, qty: 7000 }, id: first.id }));
    assert.deepEqual([later.newVersion, later.version, later.quoteNo], [true, 2, `${first.quoteNo}-2`], start);
    assert.equal(await statusOf(first.id), "superseded", `${start}: old version superseded`);
    // גרסה קודמת לא נשלחת ולא הופכת להזמנה — בשרת (CTO 23.11)
    fails(await quotes.sendQuote({ id: first.id, to: ["a@b.test"], contactId: "", pdf: PDF }), /גרסה קודמת — פתחו את הגרסה האחרונה/);
    fails(await quotes.sendQuote({ id: first.id, to: ["a@b.test"], contactId: "", pdf: PDF, toAgent: true } as never), /גרסה קודמת — פתחו את הגרסה האחרונה/);
    fails(await quotes.convertQuote({ id: first.id, tier: 0 }), /גרסה קודמת — פתחו את הגרסה האחרונה/);
    assert.equal(await statusOf(first.id), "superseded", "nothing changed");
    assert.equal(await statusOf(later.id), "draft");
    const list = must(await quotes.searchQuotes({ q: customer, status: "", offset: 0 } as any));
    assert.deepEqual(list.rows.map((r: any) => r.quoteNo), [later.quoteNo], "one row per thread — the latest");
    const thread = must(await quotes.getQuote(later.id as never));
    assert.deepEqual(thread.versions.map((v: any) => [v.version, v.status]), [[1, "superseded"], [2, "draft"]]);
    // שמירה של הגרסה הקודמת — לא במקום, גרסה חדשה
    const fromOld = must(await quotes.saveQuote({ input: { ...input, qty: 8000 }, id: first.id }));
    assert.deepEqual([fromOld.newVersion, fromOld.version], [true, 3]);
  }
});

test("quote agent (owner 17.11: \"שיוך סוכן להצעה - הוא גם יהיה חתום עליה\" · \"שליחה לסוכן או שליחה ללקוח\"): the customer's agent is offered, only a plant agent is saved; send to the agent goes to their mail only and marks it נשלחה לסוכן (owner 18.11), still edited in place, not a customer send", async () => {
  const me = await plant();
  const tag = crypto.randomUUID().slice(0, 6);
  const agentId = `ag-${tag}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [agentId, "סוכנת ב", `agentb-${tag}@gold.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, sales_agent, username) values ($1, $2, $3, 'operator', '', true, null)`, [agentId, me.plantId, "סוכנת ב"]);
  const customer = `לקוח סוכן ${tag}`;
  await raw(`insert into customers (id, plant_id, name, email, agent_user_id) values ($1, $2, $3, $4, $5)`, [`c-${tag}`, me.plantId, customer, `buy-${tag}@cust.test`, agentId]);

  const offer = must(await quotes.quoteAgents(customer));
  assert.ok(offer.agents.some((a) => a.userId === agentId && a.name === "סוכנת ב"));
  assert.equal(offer.customerAgent, agentId);
  // רק סוכן במפעל
  fails(await quotes.saveQuote({ input: quoteInput(customer, { agentId: "not-an-agent" }), id: "" }), /אינו סוכן/);
  const saved = must(await quotes.saveQuote({ input: quoteInput(customer, { agentId }), id: "" }));
  assert.equal(must(await quotes.getQuote(saved.id)).quote.input.agentId, agentId);

  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(me.plantId, sent);
  try {
    const done = must(await quotes.sendQuote({ id: saved.id, to: [], contactId: "", pdf: PDF, toAgent: true }));
    assert.equal(done.sentTo, `agentb-${tag}@gold.test`);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]!.mail!.to, [`agentb-${tag}@gold.test`], "the agent only, not the customer");
    assert.match(sent[0]!.mail!.text, /שלום סוכנת ב/);
    assert.match(sent[0]!.mail!.text, /עוד לא נשלחה ללקוח/);
    // בעלים 18.11: "ההצעה נשלחה לסוכן אך עדיין ממתינה כטיוטה" — מסומנת "נשלחה לסוכן", ללקוח עוד לא
    const atAgent = must(await quotes.getQuote(saved.id)).quote;
    assert.equal(atAgent.status, "agent", "sent to the agent, not a draft");
    assert.equal(atAgent.sentAt, "", "sending to the agent is not sending to the customer");
    const listed = async (status: string) => must(await quotes.searchQuotes({ q: saved.quoteNo, status, offset: 0 })).rows.map((r) => r.quoteNo);
    assert.deepEqual(await listed("agent"), [saved.quoteNo], "under נשלחה לסוכן");
    assert.deepEqual(await listed("draft"), [], "not under טיוטה");
    // עדיין נערכת במקום, בלי גרסה חדשה, ונשארת "נשלחה לסוכן"
    const again = must(await quotes.saveQuote({ input: quoteInput(customer, { agentId }), id: saved.id }));
    assert.equal(again.newVersion, false);
    assert.equal(must(await quotes.getQuote(saved.id)).quote.status, "agent");
    // שליחה ללקוח אחריה — נשלחה; שליחה נוספת לסוכן לא מחזירה אותה אחורה
    must(await quotes.sendQuote({ id: saved.id, to: [`buy-${tag}@cust.test`], contactId: "", pdf: PDF }));
    must(await quotes.sendQuote({ id: saved.id, to: [], contactId: "", pdf: PDF, toAgent: true }));
    assert.equal(must(await quotes.getQuote(saved.id)).quote.status, "sent");
    // בלי סוכן — לא נשלח
    const bare = must(await quotes.saveQuote({ input: quoteInput(customer), id: "" }));
    fails(await quotes.sendQuote({ id: bare.id, to: [], contactId: "", pdf: PDF, toAgent: true }), /לא נבחר סוכן/);
  } finally {
    resetGmailOut();
  }
});

test("more items in one quote (owner 18.11: \"2 טאבים נוספים - לצורך תחשיב פריטים נוספים לאותה הצעה\"): up to 3 items saved together, each with its own calc; customer / terms / agent are the quote's; an empty tab is not saved; an item without sizes is refused by number; the letter lists every item with its own rows; the order is opened from the chosen item", async () => {
  const { itemAt, putItem, addItem, dropItem, quoteItems, readQuoteInput, letterRows } = await import("@/lib/mes/quote");
  const { quoteDocFromQuote } = await import("@/lib/mes/rules/quote-doc");
  await plant();
  const customer = `ריבוי ${crypto.randomUUID().slice(0, 6)}`;
  let input = quoteInput(customer);
  // לשונית חדשה: פריט ריק עם הלקוח והתנאים של ההצעה
  input = addItem(input);
  assert.equal(input.more.length, 1);
  assert.equal(itemAt(input, 1).customer, customer);
  assert.equal(itemAt(input, 1).paymentTerms, "שוטף + 60");
  // עריכה בפריט 2 לא נוגעת בפריט 1; שינוי לקוח בפריט 2 — של כל ההצעה
  const second = { ...itemAt(input, 1), itemCode: "BAG-9", description: "שקית", qty: 2000, tiers: [2000, 4000], sale: [0.8, 0.6], ups: 2, sheetW: 50, sheetL: 70, gsm: 250 };
  input = putItem(input, 1, second);
  assert.equal(input.itemCode, "BOX-77");
  assert.equal(input.more[0]!.itemCode, "BAG-9");
  input = putItem(input, 1, { ...itemAt(input, 1), shipCity: "חיפה" });
  assert.equal(input.shipCity, "חיפה");
  // שלוש לשוניות לכל היותר
  input = addItem(addItem(input));
  assert.equal(input.more.length, 2);
  assert.equal(quoteItems(input).length, 3);
  // קריאה מה־JSON: פריט בתוך פריט לא נקרא, ולא יותר משניים נוספים
  const read = readQuoteInput({ ...input, more: [...input.more, { ...second, itemCode: "X" }].map((row) => ({ ...row, more: [{ itemCode: "deep" }] })) });
  assert.equal(read.more.length, 2);
  assert.deepEqual(read.more.map((row) => row.more.length), [0, 0]);

  // פריט 3 ריק לא נשמר; פריט עם תיאור בלי מידות — נדחה עם המספר שלו
  const withBad = putItem(input, 2, { ...itemAt(input, 2), description: "מדבקה", sheetW: 0 });
  fails(await quotes.saveQuote({ input: withBad, id: "", contactId: "" }), /פריט 3: חסרים מידות גיליון/);
  fails(await quotes.saveQuote({ input: putItem(input, 2, { ...itemAt(input, 2), description: "מדבקה", qty: 0, tiers: [] }), id: "", contactId: "" }), /פריט 3: חסרה כמות/);
  const saved = must(await quotes.saveQuote({ input, id: "", contactId: "" }));
  const back = must(await quotes.getQuote(saved.id)).quote;
  assert.equal(back.input.more.length, 1, "the empty third tab is dropped on save");
  assert.equal(back.input.more[0]!.itemCode, "BAG-9");
  assert.deepEqual(back.input.more[0]!.tiers, [2000, 4000]);
  assert.equal(itemAt(back.input, 1).customer, customer);

  // המכתב: כל פריט עם הכרטיס והשורות שלו (כמות × מחיר)
  const doc = quoteDocFromQuote({ quoteNo: back.quoteNo, date: back.createdAt, version: 1, description: "", input: back.input, book: null, seller: "רונית", newDie: false, charges: [], validDays: 14 });
  assert.equal(doc.product.title, "קופסת מתנה · BOX-77");
  assert.equal(doc.more?.length, 1);
  assert.equal(doc.more![0]!.product.title, "שקית · BAG-9");
  assert.deepEqual(doc.more![0]!.rows, letterRows(itemAt(back.input, 1)));
  assert.deepEqual(doc.more![0]!.rows.map((r) => r.total), [1600, 2400]);
  // הסרת פריט 2 — ההצעה חוזרת לפריט אחד
  assert.equal(dropItem(back.input, 1).more.length, 0);
  assert.equal(dropItem(back.input, 0).more.length, 1, "the first item is not removed");

  // הזמנה מהפריט שנבחר (הלשונית הפתוחה): הכמות והמחיר שלו
  fails(await quotes.convertQuote({ id: saved.id, tier: 0, item: 2 }), /אין פריט 3/);
  must(await quotes.convertQuote({ id: saved.id, tier: 1, item: 1 }));
  const order = (await raw(`select qty_ordered, spec from orders where quote_id = $1`, [saved.id]))[0] as { qty_ordered: number; spec: string };
  assert.equal(Number(order.qty_ordered), 4000);
  assert.equal(JSON.parse(order.spec).unitPrice, "0.6");
  assert.match(JSON.parse(order.spec).internalNote, /פריט 2/);
});

test("quote validity (CTO 1.12): counted from the day it was sent, expired the day after; computed only; an expired quote turns into an order only when a person confirms, checked on the server", async () => {
  const { quoteExpired, quoteValidUntil } = await import("@/lib/mes/rules/quote-expiry");
  // rule: 14 days from the Israeli day it was sent; 23:30 UTC on 1.12 is already 2.12 in Israel
  assert.equal(quoteValidUntil("2026-12-01 10:00:00+00", 14), "2026-12-15");
  assert.equal(quoteValidUntil("2026-12-01 23:30:00+00", 14), "2026-12-16");
  assert.equal(quoteValidUntil("2026-12-01 10:00:00+00", 0), "2026-12-15", "no days in the book = the default 14");
  assert.equal(quoteValidUntil("", 14), "");
  const sent = { status: "sent", sentAt: "2026-12-01 10:00:00+00", validDays: 14 };
  assert.equal(quoteExpired(sent, "2026-12-15"), false, "the last day is still valid");
  assert.equal(quoteExpired(sent, "2026-12-16"), true);
  assert.equal(quoteExpired({ ...sent, status: "order" }, "2027-01-01"), false, "an ordered quote never expires");
  assert.equal(quoteExpired({ ...sent, status: "draft" }, "2027-01-01"), false, "a draft has no validity yet");

  const me = await plant();
  const sentMail: { mail?: OutMail }[] = [];
  await fakeGmailOut(me.plantId, sentMail);
  try {
    const customer = `לקוח תוקף ${crypto.randomUUID().slice(0, 4)}`;
    const q = must(await quotes.saveQuote({ input: quoteInput(customer), id: "", contactId: "" }));
    assert.equal(must(await quotes.getQuote(q.id)).quote.validUntil, "", "a draft has no date");
    must(await quotes.sendQuote({ id: q.id, to: ["buyer@cust.test"], contactId: "", pdf: PDF }));
    const fresh = must(await quotes.getQuote(q.id)).quote;
    assert.equal(fresh.expired, false);
    assert.match(fresh.validUntil, /^\d{4}-\d{2}-\d{2}$/);
    // sent 20 days ago: expired, the status stays "sent" (nothing stored changes)
    await raw(`update quotes set sent_at = now() - interval '20 days' where id = $1`, [q.id]);
    const old = must(await quotes.getQuote(q.id)).quote;
    assert.deepEqual([old.status, old.expired], ["sent", true]);
    const listed = must(await quotes.searchQuotes({ q: customer, status: "", offset: 0 })).rows.find((r) => r.id === q.id)!;
    assert.equal(listed.expired, true, "the list shows it too");
    // the server refuses without the person's yes, then converts with it; the price stays as sent
    fails(await quotes.convertQuote({ id: q.id, tier: 0 }), /תוקף ההצעה פג/);
    fails(await quotes.convertQuote(q.id as never), /תוקף ההצעה פג/);
    assert.equal(((await raw(`select count(*)::int as n from orders where quote_id = $1`, [q.id]))[0] as any).n, 0);
    must(await quotes.convertQuote({ id: q.id, tier: 0, allowExpired: true } as never));
    const order = (await raw(`select spec from orders where quote_id = $1`, [q.id]))[0] as { spec: string };
    assert.equal(JSON.parse(order.spec).unitPrice, "1.25");
    const after = must(await quotes.getQuote(q.id)).quote;
    assert.deepEqual([after.status, after.expired], ["order", false], "ordered = no longer expired");
  } finally {
    resetGmailOut();
  }
});
