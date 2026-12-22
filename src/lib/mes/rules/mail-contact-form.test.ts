import assert from "node:assert/strict";
import { test } from "node:test";
import { contactMail, contactRecipients, createLimiter, handleContact, invalidFields, parseContact, type ContactDeps } from "./mail-contact-form.ts";

const good = { name: "דנה כהן", company: "דפוס לוי", phone: "050-1234567", email: "Dana@Example.com", message: "מעוניינים בהדגמה", consent: true, website: "", lang: "he" };
const post = (body: unknown, type = "application/json") =>
  new Request("https://x.test/api/public/contact", { method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body) });

function deps(over: Partial<ContactDeps> = {}) {
  const sent: { to: string[]; mail: ReturnType<typeof contactMail> }[] = [];
  const logs: string[] = [];
  const d: ContactDeps = {
    recipients: ["owner@example.com"],
    limiter: createLimiter({ perKey: 2, global: 3 }),
    now: () => 1_000_000,
    sourceKey: "a",
    send: async (to, mail) => (sent.push({ to, mail }), true),
    log: (l) => logs.push(l),
    ...over,
  };
  return { d, sent, logs };
}

test("validation: each required field is checked, phone only when given, consent must be true", () => {
  assert.deepEqual(invalidFields(parseContact(good)), []);
  assert.deepEqual(invalidFields(parseContact({ ...good, phone: "" })), []);
  assert.deepEqual(invalidFields(parseContact({ ...good, name: "א", email: "nope", phone: "abc", message: "x", consent: false })).sort(), ["consent", "email", "message", "name", "phone"]);
  assert.deepEqual(invalidFields(parseContact({ ...good, email: "a@b" })), ["email"]);
  assert.deepEqual(invalidFields(parseContact({ ...good, consent: "false" })), ["consent"]);
  assert.equal(parseContact({ ...good, email: "Dana@Example.com" }).email, "dana@example.com");
});

test("handler: a good message is mailed once to the configured recipients; nothing but a bare log line is kept", async () => {
  const { d, sent, logs } = deps();
  const r = await handleContact(post(good), d);
  assert.deepEqual([r.status, r.body], [200, { ok: true }]);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ["owner@example.com"]);
  assert.match(sent[0].mail.text, /דנה כהן/);
  assert.equal(sent[0].mail.replyTo, "dana@example.com");
  assert.deepEqual(logs, ["[contact] sent"], "no personal data in the log");
});

test("handler: invalid input is 400 with the field names and sends nothing", async () => {
  const { d, sent } = deps();
  const r = await handleContact(post({ ...good, email: "bad", consent: false }), d);
  assert.equal(r.status, 400);
  assert.deepEqual((r.body as { fields: string[] }).fields.sort(), ["consent", "email"]);
  assert.equal(sent.length, 0);
});

test("honeypot: a filled hidden field looks like success, sends nothing and does not use up the rate limit", async () => {
  const { d, sent } = deps();
  const r = await handleContact(post({ ...good, website: "http://spam.example" }), d);
  assert.deepEqual([r.status, r.body], [200, { ok: true }]);
  assert.equal(sent.length, 0);
  for (let i = 0; i < 2; i++) assert.equal((await handleContact(post(good), d)).status, 200);
});

test("rate limit: per source, then global; the window frees up after an hour", async () => {
  let t = 0;
  const { d, sent } = deps({ now: () => t });
  assert.equal((await handleContact(post(good), d)).status, 200);
  assert.equal((await handleContact(post(good), d)).status, 200);
  const blocked = await handleContact(post(good), d);
  assert.deepEqual([blocked.status, blocked.body], [429, { ok: false, error: "rate_limited" }]);
  assert.equal(sent.length, 2);
  assert.equal((await handleContact(post(good), { ...d, sourceKey: "b" })).status, 200, "another source still gets through");
  assert.equal((await handleContact(post(good), { ...d, sourceKey: "c" })).status, 429, "global cap of 3 reached");
  t += 3_600_001;
  assert.equal((await handleContact(post(good), d)).status, 200);
});

test("unconfigured, wrong method / type, oversize and broken JSON are refused without sending", async () => {
  const a = deps({ recipients: [] });
  assert.equal((await handleContact(post(good), a.d)).status, 503);
  const b = deps();
  assert.equal((await handleContact(new Request("https://x.test/", { method: "GET" }), b.d)).status, 415);
  assert.equal((await handleContact(post("x", "text/plain"), b.d)).status, 415);
  assert.equal((await handleContact(post("{nope"), b.d)).status, 400);
  assert.equal((await handleContact(post("[]"), b.d)).status, 400);
  assert.equal((await handleContact(post({ ...good, message: "א".repeat(20_000) }), b.d)).status, 413);
  assert.equal(b.sent.length, 0);
});

test("a failed send is a clear 500 (not a silent success) and the form-encoded body works", async () => {
  const { d, logs } = deps({ send: async () => { throw new Error("smtp down"); } });
  const r = await handleContact(post(new URLSearchParams({ ...good, consent: "on" }).toString(), "application/x-www-form-urlencoded"), d);
  assert.deepEqual([r.status, r.body], [500, { ok: false, error: "send_failed" }]);
  assert.deepEqual(logs, ["[contact] send failed"]);
});

test("mail: header injection is stripped from name / company, html is escaped, recipients come only from the env value", () => {
  const m = contactMail(parseContact({ ...good, name: "Eve\r\nBcc: x@evil.test", company: "<b>Co</b>", message: "<script>alert(1)</script>" }));
  assert.doesNotMatch(m.subject, /[\r\n]/);
  assert.doesNotMatch(m.html, /<script>|<b>Co/);
  assert.deepEqual(contactRecipients("user21@example.com, user22@example.com; bad, user21@example.com"), ["user21@example.com", "user22@example.com"]);
  assert.deepEqual(contactRecipients(undefined), []);
});
