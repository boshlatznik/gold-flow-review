// מיון אוטומטי של תור הקליטה, שלב 2 — מצב צל (CTO 24.11.2026). off: כמו היום, שום החלטה לא נרשמת. shadow: כל הזמנה חדשה שנקלטת
// (וכל מה שכבר ממתין בתור) מקבלת payload.triage ושורה אחת ביומן — הסטטוס והסוג לא משתנים, שום דבר לא נסגר. כשל במיון לא עוצר את הקליטה.
// המתג: בעלים בלבד; "on" (סגירה וטיוטות, שלב 3) נבדק ב־triage-on.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { TRIAGE_RULE_VERSION } from "@/lib/mes/rules/intake-triage";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyApi = api as any;

// xAI מדומה: "הזמנה" כשיש PO- במייל; קריאת הקובץ עצמה נכשלת (הטיוטה נבנית ממה שהשער זיהה)
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  const mail = texts.slice(1).join("\n");
  const orderNo = mail.match(/PO-[\w-]+/)?.[0] ?? "";
  const content = JSON.stringify(orderNo ? { isOrder: true, reason: "הזמנת רכש", customer: "לקוח ד", orderNo, items: [{ item: "BOX-1", qty: "3000" }] } : { isOrder: false, reason: "לא הזמנה", customer: "", orderNo: "", items: [] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

const APP_PASS = "abcd efgh ijkl mnop";
function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, subject: string, body: string) => {
    const mime = [`Message-ID: <${messageId}>`, "From: Buyer <user76@example.com>", `Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"), ""].join("\r\n");
    inbox.set(next, Buffer.from(mime));
    return next++;
  };
  const client: InboxClient = {
    uidValidity: 11,
    async listNew(after, limit) {
      return [...inbox.keys()].filter((u) => u > after).sort((a, c) => a - c).slice(0, limit);
    },
    async fetch(uid) {
      const m = inbox.get(uid);
      if (!m) throw new Error("no message");
      return m;
    },
    async label() {},
    async findUid() {
      return null;
    },
    async trash() {},
    async close() {},
  };
  setInboxOpener(async () => client);
  return { add };
}

async function plant(name: string) {
  const inbox = fakeInbox();
  const uid = `ts-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  return { plantId: p.plantId, owner: uid, inbox };
}
const proposals = async (plantId: string) =>
  (await raw(`select id, kind, status, payload from mail_proposals where plant_id = $1 order by created_at, id`, [plantId])) as { id: string; kind: string; status: string; payload: string }[];
const triageEvents = async (plantId: string) => (await raw(`select proposal_id, detail, user_name from mail_events where plant_id = $1 and action = 'triage'`, [plantId])) as { proposal_id: string; detail: string; user_name: string }[];

test("off (the default): intake is as today — no decision is written to the proposal and nothing to the log", async () => {
  const f = await plant("מפעל מיון כבוי");
  f.inbox.add("po-off@client", "הזמנה PO-7001", "הזמנה מספר PO-7001\nמק\"ט BOX-1 כמות 3000");
  assert.equal(must(await api.pullGmailNow()).saved, 1);
  const [p] = await proposals(f.plantId);
  assert.equal(p!.kind, "new_order");
  assert.equal(p!.status, "pending");
  assert.equal(JSON.parse(p!.payload).triage, undefined);
  assert.deepEqual(await triageEvents(f.plantId), []);
});

test("shadow: a new order that comes in gets payload.triage and one log line, and stays exactly where it was (pending, new_order); the queue sweep measures what was waiting before the switch", async () => {
  const f = await plant("מפעל מיון צל");
  // waiting in the queue before the switch
  f.inbox.add("po-before@client", "הזמנה PO-7101", "הזמנה מספר PO-7101\nמק\"ט BOX-1 כמות 3000");
  must(await api.pullGmailNow());
  const [before] = await proposals(f.plantId);
  assert.equal(JSON.parse(before!.payload).triage, undefined);

  asUser(f.owner);
  assert.deepEqual(must(await anyApi.intakeTriageMode({ mode: "shadow" })), { mode: "shadow" });
  f.inbox.add("po-after@client", "הזמנה PO-7102", "הזמנה מספר PO-7102\nמק\"ט BOX-1 כמות 3000");
  assert.equal(must(await api.pullGmailNow()).saved, 1);
  const rows = await proposals(f.plantId);
  assert.equal(rows.length, 2);
  for (const p of rows) {
    assert.equal(p.status, "pending", "nothing is closed or approved");
    assert.equal(p.kind, "new_order");
    const t = JSON.parse(p.payload).triage as { decision: string; category: string; score: number; reasons: string[]; version: string; at: string };
    assert.ok(t, "the decision is written");
    assert.ok(["draft", "dismiss", "review"].includes(t.decision));
    assert.equal(t.version, TRIAGE_RULE_VERSION);
    assert.equal(typeof t.score, "number");
    assert.ok(Array.isArray(t.reasons) && t.reasons.length > 0);
    assert.match(t.at, /^\d{4}-\d{2}-\d{2}T/);
    // the rest of the payload is untouched
    assert.ok(JSON.parse(p.payload).order || JSON.parse(p.payload).gate);
  }
  const events = await triageEvents(f.plantId);
  assert.deepEqual(events.map((e) => e.proposal_id).sort(), rows.map((r) => r.id).sort(), "one log line per proposal");
  for (const e of events) {
    assert.match(e.detail, /^מיון \(צל, לא בוצע\): (draft|dismiss|review)/);
    assert.ok(!/PO-71|BOX-1|buyer@|client\.co\.il/.test(e.detail), "no mail content in the log");
    assert.equal(e.user_name, "מיון אוטומטי (צל)");
  }
  // a second pull writes nothing new: each proposal is measured once
  must(await api.pullGmailNow());
  assert.equal((await triageEvents(f.plantId)).length, 2);
  // no notice is written in step 2
  assert.equal(((await raw(`select count(*)::int as n from intake_notices where plant_id = $1`, [f.plantId]))[0] as { n: number }).n, 0);
});

test("a failure in the triage never stops intake: the mail is saved, the proposal waits as always, and the error is only logged", async () => {
  const f = await plant("מפעל מיון כשל");
  asUser(f.owner);
  must(await anyApi.intakeTriageMode({ mode: "shadow" }));
  await raw(`create or replace function ts_fail() returns trigger as $$ begin if new.action = 'triage' then raise exception 'triage boom'; end if; return new; end $$ language plpgsql`);
  await raw(`create trigger ts_fail_t before insert on mail_events for each row execute function ts_fail()`);
  const errors: string[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.map(String).join(" "));
  try {
    f.inbox.add("po-fail@client", "הזמנה PO-7201", "הזמנה מספר PO-7201\nמק\"ט BOX-1 כמות 3000");
    assert.equal(must(await api.pullGmailNow()).saved, 1, "the mail is saved");
  } finally {
    console.error = original;
    await raw(`drop trigger if exists ts_fail_t on mail_events`);
  }
  const [p] = await proposals(f.plantId);
  assert.equal(p!.status, "pending");
  assert.ok(errors.some((e) => /intake triage \(shadow\) failed/.test(e)), "the failure is logged");
});

test("the switch: owner only; off, shadow and on (step 3); a change is logged", async () => {
  const f = await plant("מפעל מתג מיון");
  const office = `ts-o-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'משרד', $2, true)`, [office, `${office}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, can_approve_mail) values ($1, $2, 'משרד', 'manager', 'admin', true)`, [office, f.plantId]);
  asUser(office);
  assert.equal((await anyApi.intakeTriageMode({})).ok, false, "a non-owner cannot even read it");
  assert.equal((await anyApi.intakeTriageMode({ mode: "shadow" })).ok, false);
  asUser(f.owner);
  assert.deepEqual(must(await anyApi.intakeTriageMode({})), { mode: "off" });
  assert.deepEqual(must(await anyApi.intakeTriageMode({ mode: "shadow" })), { mode: "shadow" });
  assert.deepEqual(must(await anyApi.intakeTriageMode({})), { mode: "shadow" });
  assert.deepEqual(must(await anyApi.intakeTriageMode({ mode: "on" })), { mode: "on" });
  assert.deepEqual(must(await anyApi.intakeTriageMode({ mode: "off" })), { mode: "off" });
  assert.deepEqual(must(await anyApi.intakeTriageMode({ mode: "always" })), { mode: "off" }, "an unknown mode changes nothing");
  const logs = (await raw(`select detail from mail_events where plant_id = $1 and action = 'settings' order by created_at`, [f.plantId])) as { detail: string }[];
  assert.deepEqual(
    logs.map((l) => l.detail).filter((d) => d.startsWith("מיון אוטומטי")),
    ["מיון אוטומטי: מצב צל (רק רושם, לא פועל)", "מיון אוטומטי: פעיל — כפילות ו\"לא רלוונטי\" נסגרים לבד, הזמנה ברורה נפתחת כטיוטה והודעה לעובדת המשרד", "מיון אוטומטי: כבוי"],
  );
  setInboxOpener(null);
});
