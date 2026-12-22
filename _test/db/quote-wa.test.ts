// "פתח בוואטסאפ" בהצעת מחיר (the owner 6.12): קישור wa.me בלבד, בלי שליחה אוטומטית
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import { quoteWaEnabled, quoteWaJobIdem, quoteWaText, quoteWaUrl, sendChannelsError } from "@/lib/mes/rules/quote-wa";

test("wa.me link: Israeli mobile normalised, text encoded, bad numbers refused", () => {
  assert.equal(quoteWaUrl("050-123 4567", "שלום"), `https://wa.me/972501234567?text=${encodeURIComponent("שלום")}`);
  assert.equal(quoteWaUrl("+972501234567", "x"), "https://wa.me/972501234567?text=x");
  assert.equal(quoteWaUrl("03-1234567", "x"), null);
  assert.equal(quoteWaUrl("", "x"), null);
});

test("same enable rules as the send buttons: not busy, not cancelled, a valid number", () => {
  assert.equal(quoteWaEnabled({ busy: false, cancelled: false, phone: "0501234567" }), true);
  assert.equal(quoteWaEnabled({ busy: true, cancelled: false, phone: "0501234567" }), false);
  assert.equal(quoteWaEnabled({ busy: false, cancelled: true, phone: "0501234567" }), false);
  assert.equal(quoteWaEnabled({ busy: false, cancelled: false, phone: "123" }), false);
});

test("message holds the quote number and customer; the agent copy is short", () => {
  const t = quoteWaText({ quoteNo: "26/Q00050", customer: "לקוח", signer: "דנה", toAgent: false });
  assert.ok(t.includes("26/Q00050") && t.includes("לקוח") && t.includes("דנה"));
  assert.ok(quoteWaText({ quoteNo: "26/Q00050", customer: "לקוח", signer: "דנה", toAgent: true }).includes("26/Q00050"));
});

test("screen wiring: button, log, texts in he/en/th/hi, no auto-send server call", () => {
  const src = fs.readFileSync("src/routes/_app/quote.tsx", "utf8");
  assert.ok(src.includes("onDialogSend") && src.includes("logQuoteWa") && src.includes("quoteWaUrl"));
  for (const l of ["he", "en", "th", "hi"]) {
    const b = fs.readFileSync(`src/lib/i18n/${l}.ts`, "utf8");
    for (const k of ["opened"]) assert.ok(b.includes(`"quote.wa.${k}"`), `${l} ${k}`);
  }
  assert.ok(fs.readFileSync("src/lib/mes/quote-api.ts", "utf8").includes('"quote.wa-open"'), "logged in the action log");
});

test("send dialog (the owner 6.12): email and/or WhatsApp, the personal message leads both texts", () => {
  const ok = (a: string) => /^\S+@\S+\.\S+$/.test(a);
  assert.equal(sendChannelsError({ email: false, wa: false, emails: [], phone: "" }, ok), "none");
  assert.equal(sendChannelsError({ email: true, wa: false, emails: [], phone: "" }, ok), "email");
  assert.equal(sendChannelsError({ email: true, wa: false, emails: ["bad"], phone: "" }, ok), "email");
  assert.equal(sendChannelsError({ email: false, wa: true, emails: [], phone: "12" }, ok), "phone");
  assert.equal(sendChannelsError({ email: true, wa: true, emails: ["a@b.co"], phone: "0501234567" }, ok), "");
  const t = quoteWaText({ quoteNo: "26/Q1", customer: "ל", signer: "דנה", toAgent: false, message: "היי דני, תודה על הפגישה" });
  assert.ok(t.startsWith("היי דני, תודה על הפגישה\n") && t.includes("26/Q1"));
  const src = fs.readFileSync("src/routes/_app/quote.tsx", "utf8");
  assert.ok(src.includes("onDialogSend") && src.includes("sendMail(toAgent"), "dialog uses the existing mail path");
  const api = fs.readFileSync("src/lib/mes/quote-api.ts", "utf8");
  assert.ok(api.includes("...(data.message ? [data.message, \"\"] : [])"), "message in the mail body");
  for (const l of ["he", "en", "th", "hi"]) {
    const b = fs.readFileSync(`src/lib/i18n/${l}.ts`, "utf8");
    for (const k of ["title", "email", "wa", "waNote", "message", "greeting", "go", "cancel", "err.none", "err.email", "err.phone", "pick", "contacts", "noEmail", "noPhone", "editContact"]) assert.ok(b.includes(`"quote.send.${k}"`), `${l} ${k}`);
  }
});

test("contacts carry a phone (customer_contacts.phone / customers.phone, no migration) and the one send button shows the block reason", () => {
  const api = fs.readFileSync("src/lib/mes/quote-api.ts", "utf8");
  assert.ok(api.includes("insert into customer_contacts (id, plant_id, customer, name, role, email, phone)"));
  assert.ok(api.includes("set name = ${data.name}, role = ${data.role}, email = ${data.email}, phone = ${data.phone}"));
  assert.ok(api.includes("update customers set contact = ${data.name}, email = ${data.email}, phone = ${data.phone}"));
  const src = fs.readFileSync("src/routes/_app/quote.tsx", "utf8");
  assert.ok(src.includes('t("quote.send.button")') && src.includes("sendBlock") && !src.includes("שליחה ללקוח (${recipients.length})"));
  for (const l of ["he", "en", "th", "hi"]) {
    const b = fs.readFileSync(`src/lib/i18n/${l}.ts`, "utf8");
    for (const k of ["button", "cancelled", "blocked"]) assert.ok(b.includes(`"quote.send.${k}"`), `${l} ${k}`);
    assert.ok(b.includes('"quote.contact.phone"'));
  }
});

test("send through the bot (the owner 6.12): queue job + PDF, plant switch, 4-digit log, wa.me fallback, no auto-send", () => {
  assert.equal(quoteWaJobIdem("q1", "4567", 120_000), quoteWaJobIdem("q1", "4567", 150_000), "double click in the same minute = one job");
  assert.notEqual(quoteWaJobIdem("q1", "4567", 120_000), quoteWaJobIdem("q1", "4567", 190_000));
  const api = fs.readFileSync("src/lib/mes/quote-api.ts", "utf8");
  const fn = api.slice(api.indexOf("export const sendQuoteWaBot"), api.indexOf("export const addContact"));
  assert.ok(fn.includes("waSettingsOf") && fn.includes("!s.enabled") && fn.includes("'send_file'") && fn.includes("'quote_pdf'") && fn.includes("meal_wa_jobs"));
  assert.ok(fn.includes('"quote.wa-bot"') && fn.includes("tail") && !fn.includes("phone }") && !/logUserAction\([^)]*phone/.test(fn), "log holds only the last 4 digits");
  const src = fs.readFileSync("src/routes/_app/quote.tsx", "utf8");
  const send = src.slice(src.indexOf("const onDialogSend"), src.indexOf("async function sendMail"));
  assert.ok(send.includes("sendQuoteWaBot") && send.includes("quoteWaUrl"), "bot first, wa.me fallback");
  assert.equal(src.split("sendQuoteWaBot(").length - 1, 1, "called from one place only: the dialog's send button");
  assert.ok(fs.readFileSync("src/modules/meals/server/relay.server.ts", "utf8").includes("quote_pdf"));
  for (const l of ["he", "en", "th", "hi"]) {
    const b = fs.readFileSync(`src/lib/i18n/${l}.ts`, "utf8");
    for (const k of ["botSent", "botDry", "botOff"]) assert.ok(b.includes(`"quote.wa.${k}"`), `${l} ${k}`);
  }
  assert.ok(fs.readFileSync("src/lib/i18n/he.ts", "utf8").includes("שליחה דרך הבוט כבויה במפעל"));
});
