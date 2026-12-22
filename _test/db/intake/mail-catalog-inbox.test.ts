// קטלוג הדואר בתוך הקליטה (שלב הצל): כל מייל שנמשך מתיבת ה־Gmail נרשם בקטלוג פעם אחת, לצד מה שהקליטה החליטה —
// הזמנה נכנסת לתור בדיוק כמו קודם ונרשמת "הזמנת לקוח" עם מה שנקרא ממנה; מה שאינו הזמנה נרשם עם הסוג שלו. משיכה חוזרת לא מוסיפה שורה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { pullGmail, setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { sealSecret } from "@/lib/mes/mail/secret.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

process.env.XAI_API_KEY = "test-xai";
let answer: Record<string, unknown> = {};
setGateFetcher((async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 })) as typeof fetch);

const eml = (id: string, from: string, subject: string, body: string) =>
  Buffer.from([`Message-ID: <${id}@mail.test>`, `From: ${from}`, "To: orders@gmail.test", `Subject: ${subject}`, "Date: Sun, 15 Nov 2026 10:00:00 +0200", "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "", body].join("\r\n"), "utf8");

function inbox(mails: Buffer[]): InboxClient {
  return {
    uidValidity: 7,
    listNew: async (after, limit) => mails.map((_, i) => i + 1).filter((uid) => uid > after).slice(0, limit),
    fetch: async (uid) => mails[uid - 1]!,
    label: async () => undefined,
    findUid: async () => null,
    trash: async () => undefined,
    close: async () => undefined,
  };
}

test("a pull catalogs every mail once beside what intake decided: the order goes to the queue as before and is a 'customer order' with what was read; the rest get their kind; pulling again adds nothing", async () => {
  const uid = `mci-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קטלוג בקליטה" })).plantId;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, $3, 'orders@gmail.test', 'connected', 'gmail', $4)`, [crypto.randomUUID(), p, uid, sealSecret("app-password")]);
  const mails = [
    eml("order-1", "user121@example.com", "הזמנת טובין:5375 - לקוח ב", "שלום, מצורפת הזמנה. מק\"ט BOX1640 כמות 2000"),
    eml("po-1", "user46@example.com", "FW: נייר דוגמה - הזמנת רכש 14352 מאות הזהב תעשיות אריזות ודפוס", "מצורף"),
    eml("open-1", "user121@example.com", "OPEN ORDERS INQUIRY", "please send status of all open orders"),
  ];
  setInboxOpener(async () => inbox(mails));
  try {
    answer = { docType: "customer_order", isOrder: true, reason: "הזמנת טובין מלקוח", customer: "לקוח ב דוגמה", orderNo: "5375", items: [{ item: "BOX1640", qty: "2000" }] };
    const first = await pullGmail(p, { force: true });
    assert.equal(first.error, "");
    assert.deepEqual([first.saved, first.notOrders], [1, 2], "intake itself decided exactly as before");
    const rows = (await raw(`select message_key, category, rule, decided_by, facts from mail_catalog where plant_id = $1 order by message_key`, [p])) as { message_key: string; category: string; rule: string; decided_by: string; facts: { orders?: { orderNo: string; lines: number }[]; docNumbers: { no: string }[] } | string }[];
    const by = Object.fromEntries(rows.map((r) => [r.message_key, r]));
    assert.deepEqual(Object.keys(by).sort(), ["<open-1@mail.test>", "<order-1@mail.test>", "<po-1@mail.test>"]);
    assert.deepEqual([by["<order-1@mail.test>"]!.category, by["<order-1@mail.test>"]!.decided_by], ["customer_order", "ai"]);
    const facts = by["<order-1@mail.test>"]!.facts;
    const orderFacts = typeof facts === "string" ? (JSON.parse(facts) as Exclude<typeof facts, string>) : facts;
    assert.equal(orderFacts.orders?.[0]?.orderNo, "5375", "what was read from the order is in the facts");
    assert.deepEqual([by["<po-1@mail.test>"]!.category, by["<po-1@mail.test>"]!.rule], ["supplier_po", "our-outgoing-subject"]);
    assert.deepEqual([by["<open-1@mail.test>"]!.category, by["<open-1@mail.test>"]!.rule], ["open_orders_report", "gate-pre-rule"]);
    const queued = (await raw(`select count(*)::int as n from mail_proposals where plant_id = $1 and kind = 'new_order'`, [p])) as { n: number }[];
    assert.equal(queued[0]!.n, 1);

    // אותה תיבה שוב מההתחלה (התיבה נבנתה מחדש): כל מייל כבר מוכר — אין שורה שנייה בקטלוג
    await raw(`update mailboxes set last_uid = 0, last_pull_at = null where plant_id = $1`, [p]);
    await pullGmail(p, { force: true });
    const again = (await raw(`select count(*)::int as n from mail_catalog where plant_id = $1`, [p])) as { n: number }[];
    assert.equal(again[0]!.n, 3);
  } finally {
    setInboxOpener(null);
  }
});
