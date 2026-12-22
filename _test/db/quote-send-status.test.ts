// סטטוס ההצעה אחרי שליחה — כלל אחד לכל ערוץ (the owner 7.12: "ההצעה נשלחה לסוכן אך נראית עדיין כטיוטה") + בלי טאב ריק כשהבוט דולק
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { emptyQuote, type QuoteInput } from "@/lib/mes/quote";
import { jpegsToPdf, toBase64 } from "@/lib/mes/jpeg-pdf";
import { useBlobStore } from "@/lib/mes/files/blob.server";
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";
import type { OutMail } from "@/lib/mes/mail/send.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x20, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
const PDF = toBase64(jpegsToPdf([JPEG]));

function quoteInput(agentId: string, over: Partial<QuoteInput> = {}): QuoteInput {
  const q = emptyQuote();
  return { ...q, customer: "לקוח סטטוס", agentId, itemCode: "BOX-77", description: "קופסה", qty: 5000, ups: 4, sheetW: 70, sheetL: 100, gsm: 300, steps: { ...q.steps, print: true, die: true, glue: true, ship: true }, prices: { glue: 123.45 }, tiers: [5000], sale: [1.25], paymentTerms: "שוטף + 60", shipCity: "נתניה", ...over };
}

async function setup() {
  const uid = `qs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל מכירות", `${uid}@t.test`]);
  asUser(uid);
  const me = must(await api.bootstrap({ plantName: "מפעל סטטוס" }));
  const agent = `ag-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [agent, "סוכן", `${agent}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, sales_agent, phone) values ($1, $2, 'סוכן', 'operator', '', true, '0501234567')`, [agent, me.plantId]);
  const bot = async (enabled: boolean, dryRun: boolean) =>
    void (await raw(`insert into wa_sign_settings (plant_id, enabled, dry_run, link_hours, per_signer_day) values ($1, $2, $3, 48, 5) on conflict (plant_id) do update set enabled = $2, dry_run = $3`, [me.plantId, enabled, dryRun]));
  const draft = async (over: Partial<QuoteInput> = {}) => must(await quotes.saveQuote({ input: quoteInput(agent, over), id: "" })).id;
  const status = async (id: string) => must(await quotes.getQuote(id)).quote.status;
  const sentTo = async (id: string) => must(await quotes.getQuote(id)).quote.sentTo;
  const mail = (id: string, o: { to?: string[]; agent?: boolean }) => quotes.sendQuote({ id, to: o.to ?? [], contactId: "", pdf: PDF, agentId: o.agent ? agent : "" });
  const wa = (id: string, toAgent: boolean) => quotes.sendQuoteWaBot({ id, phone: "0501234567", pdf: PDF, message: "שלום", toAgent });
  return { me, agent, bot, draft, status, sentTo, mail, wa };
}

test("status after a send is one rule for mail, bot and wa.me: customer = sent, agent only = agent, a dry run changes nothing, never downgrades", async () => {
  const s = await setup();
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(s.me.plantId, sent);
  const objects = new Map<string, Buffer>();
  const before = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = "test-token";
  useBlobStore({ put: async (p, b) => (objects.set(p, b), p), get: async (p) => (objects.has(p) ? { bytes: objects.get(p)!, contentType: "application/pdf" } : null), remove: async (p) => void objects.delete(p) });
  try {
    // מייל
    let q = await s.draft();
    must(await s.mail(q, { agent: true }));
    assert.equal(await s.status(q), "agent", "mail → agent only");
    q = await s.draft();
    must(await s.mail(q, { to: ["c@x.test"] }));
    assert.equal(await s.status(q), "sent", "mail → customer");
    q = await s.draft();
    must(await s.mail(q, { to: ["c@x.test"], agent: true }));
    assert.equal(await s.status(q), "sent", "mail → both");

    // בוט דולק (שליחה אמיתית לתור)
    await s.bot(true, false);
    q = await s.draft();
    assert.equal(must(await s.wa(q, true)).state, "queued");
    assert.equal(await s.status(q), "agent", "WA bot → agent only");
    q = await s.draft();
    assert.equal(must(await s.wa(q, false)).state, "queued");
    assert.equal(await s.status(q), "sent", "WA bot → customer");
    assert.match(await s.sentTo(q), /וואטסאפ …4567/);
    q = await s.draft();
    must(await s.wa(q, true));
    must(await s.wa(q, false));
    assert.equal(await s.status(q), "sent", "WA bot → both");

    // מייל + וואטסאפ יחד: שניהם ב־sent_to
    q = await s.draft();
    must(await s.mail(q, { to: ["c@x.test"] }));
    must(await s.wa(q, false));
    assert.equal(await s.status(q), "sent");
    assert.match(await s.sentTo(q), /c@x\.test.*וואטסאפ …4567/, "mail + WA together: both recorded");

    // כבר "נשלחה": שליחה נוספת לסוכן לא מורידה
    q = await s.draft();
    must(await s.mail(q, { to: ["c@x.test"] }));
    must(await s.mail(q, { agent: true }));
    must(await s.wa(q, true));
    assert.equal(await s.status(q), "sent", "already sent, sent again to the agent: stays sent");

    // ניסיון (dry run): לא נשלח כלום — הסטטוס לא משתנה
    await s.bot(true, true);
    q = await s.draft();
    assert.equal(must(await s.wa(q, false)).state, "dry");
    assert.equal(must(await s.wa(q, true)).state, "dry");
    assert.equal(await s.status(q), "draft", "dry run sends nothing");

    // wa.me (בוט כבוי): נרשם כשהוואטסאפ נפתח
    await s.bot(false, false);
    q = await s.draft();
    assert.equal(must(await s.wa(q, false)).state, "off");
    assert.equal(await s.status(q), "draft", "bot off sends nothing by itself");
    must(await quotes.logQuoteWa({ id: q, tail: "4567", toAgent: true }));
    assert.equal(await s.status(q), "agent", "wa.me opened for the agent");
    must(await quotes.logQuoteWa({ id: q, tail: "4567", toAgent: false }));
    assert.equal(await s.status(q), "sent", "wa.me opened for the customer");
    must(await quotes.logQuoteWa({ id: q, tail: "4567", toAgent: true }));
    assert.equal(await s.status(q), "sent", "never downgraded");

    // הצעה שלא מוכנה ללקוח לא מסומנת נשלחה בוואטסאפ, כמו שמייל לא יוצא
    const bad = await s.draft({ sale: [0] });
    const r = await s.wa(bad, false);
    assert.equal(r.ok, false);
    const r2 = await quotes.logQuoteWa({ id: bad, tail: "4567", toAgent: false });
    assert.equal(r2.ok, false);
    assert.equal(await s.status(bad), "draft");
  } finally {
    resetGmailOut();
    useBlobStore(null);
    if (before === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = before;
  }
});

test("the list filters: «נשלחה לסוכן» shows an agent-only quote and «טיוטה» does not", async () => {
  const s = await setup();
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(s.me.plantId, sent);
  try {
    const q = await s.draft();
    const other = await s.draft();
    must(await s.mail(q, { agent: true }));
    assert.deepEqual(must(await quotes.searchQuotes({ status: "agent" })).rows.map((r) => r.id), [q]);
    assert.deepEqual(must(await quotes.searchQuotes({ status: "draft" })).rows.map((r) => r.id), [other]);
  } finally {
    resetGmailOut();
  }
});

test("no blank tab: pre-opened only when the bot is off, closed on every exit; the bot state comes from the plant's setting", async () => {
  const src = fs.readFileSync("src/routes/_app/quote.tsx", "utf8");
  const send = src.slice(src.indexOf("const onDialogSend"), src.indexOf("async function makePdf") > 0 ? src.indexOf("/** המכתב מצויר מחוץ למסך") : undefined);
  assert.ok(send.includes('dlg.wa && botOn === false ? window.open("", "_blank") : null'), "pre-open only with the bot off");
  assert.equal(send.split('window.open("", "_blank")').length - 1, 2, "the only other open is the late fallback when the bot could not send");
  assert.ok(send.includes("finally") && send.includes("if (win && !tabUsed) win.close()"), "every exit closes an unused tab");
  assert.ok(!send.includes("win?.close()"), "no scattered closes left");
  const s = await setup();
  await s.bot(true, false);
  assert.equal(must(await quotes.quoteWaBotOn({ data: "" } as never)).enabled, true);
  await s.bot(false, false);
  assert.equal(must(await quotes.quoteWaBotOn({ data: "" } as never)).enabled, false);
});
