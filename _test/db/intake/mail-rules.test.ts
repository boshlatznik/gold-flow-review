// כללי סינון כנתונים (תוכנית קליטת ההזמנות T3, בעלים 22.11.2026): מהם באו 51 מיילים שנדחו ידנית כ"לא הזמנה" — קובצי גרפיקה,
// הזמנות רכש שלנו, תעודות משלוח, דוחות וסטטוס, הצעות מחיר ודואר פנימי. הכללים הקבועים שבקוד נשארים; כאן מה שנוסף: טבלת mail_rules
// שמנהל עורך, שנבדקת לפני ה־AI, ושכל פגיעה בה נרשמת בקטלוג הדואר — לא בתור.
// הרשימה של 51 הדחיות עצמה לא הייתה בידי: הדוגמאות כאן נבנו מהמקרים שנקבו במשימה ובמקרים הקודמים (מסומן "reconstructed").
// הרשימה האמיתית נבדקת באותה בדיקה: MAIL_RULES_FIXTURES=/path/to/private.json — מערך של { subject, from?, body?, files? }.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { firstRule, globMatch, patternProblem, PATTERN_MAX, ruleMatches, ruleNoInReason, ruleReason, SEED_RULES, type MailRule } from "@/lib/mes/mail/mail-rules";
import { hardRule } from "@/lib/mes/mail/pre-rules.server";
import { forgetSeeded } from "@/lib/mes/mail/mail-rules.server";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
// השער המדומה אומר "הזמנה" לכל מה שנשאל: מה שלא נסגר קודם — נכנס לתור
let asked = 0;
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  asked += 1;
  const content = JSON.stringify({ isOrder: true, reason: "הזמנת רכש מלקוח", customer: "לקוח בדיקה", orderNo: "", items: [] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);

const rule = (over: Partial<MailRule>): MailRule => ({ id: "r", no: 1, category: "graphics_prepress", signal: "file", match: "glob", pattern: "FIWA*", enabled: true, ...over });

test("a pattern is literal, 'starts', or a glob (* any run, ? one character, # a digit) — never a free regular expression: too short, too long, too wide or too many stars is refused, and a pattern built to blow up a regex finishes at once", () => {
  assert.equal(patternProblem("contains", "סקיצה"), "");
  assert.equal(patternProblem("glob", "HashDoc_5_*"), "");
  assert.match(patternProblem("contains", "ab"), /קצרה מדי/);
  assert.match(patternProblem("contains", "x".repeat(PATTERN_MAX + 1)), /ארוכה מדי/);
  assert.match(patternProblem("glob", "*a*a*a*a*a*a*a*"), /יותר מדי כוכביות/);
  assert.match(patternProblem("glob", "*?#*"), /רחבה מדי/);
  assert.match(patternProblem("glob", "**__"), /רחבה מדי/);
  // regex syntax is plain text here: the dot and the parentheses mean themselves
  assert.equal(globMatch("(a+)+$", "aaaa"), false);
  assert.equal(globMatch("(a+)+$", "(a+)+$"), true);
  // the classic catastrophic case for a backtracking regex: 6 stars, 2,000 characters, no match
  const started = performance.now();
  assert.equal(globMatch("*a*a*a*a*a*b", "a".repeat(2000)), false);
  assert.ok(performance.now() - started < 500, `glob took ${Math.round(performance.now() - started)} ms`);

  // the real Custa artwork names, and what is not one
  for (const name of ["123456-0012_Box_UV.pdf", "654321-0007#final Foil.pdf"]) assert.ok(SEED_RULES.some((s) => s.signal === "file" && globMatch(s.pattern, name.toLowerCase())), name);
  assert.equal(SEED_RULES.some((s) => s.signal === "file" && globMatch(s.pattern, "PO_660080.pdf".toLowerCase())), false);
  assert.equal(globMatch("######-####?*uv*", "12345-0012_uv.pdf"), false, "five digits is not six");
  assert.equal(globMatch("hashdoc_5_*", "hashdoc_2_240105.pdf"), false, "HashDoc_2 is a customer's order document");
});

test("a file rule closes a mail only when every attached document fits a rule of the same category; a rule on a subject, a sender or the body looks only there; disabled rules and bad patterns never match", () => {
  const fiwa = rule({});
  assert.equal(ruleMatches(fiwa, { subject: "x", fileNames: ["FIWA_prepress.pdf"] }, [fiwa]), true);
  // a customer's PO next to the artwork: not closed
  assert.equal(ruleMatches(fiwa, { subject: "x", fileNames: ["FIWA_prepress.pdf", "PO_5375.pdf"] }, [fiwa]), false);
  // two artwork files that two rules of the same category cover between them: closed
  const fitz = rule({ id: "r2", no: 2, pattern: "FITZ*" });
  assert.equal(ruleMatches(fiwa, { subject: "x", fileNames: ["FIWA_a.pdf", "FITZ_b.pdf"] }, [fiwa, fitz]), true);
  // a rule of another category does not cover the second file
  const other = rule({ id: "r3", no: 3, pattern: "FITZ*", category: "quote" });
  assert.equal(ruleMatches(fiwa, { subject: "x", fileNames: ["FIWA_a.pdf", "FITZ_b.pdf"] }, [fiwa, other]), false);
  // pictures and signature-like names do not count as documents; no document at all: no match
  assert.equal(ruleMatches(fiwa, { subject: "FIWA", fileNames: [] }, [fiwa]), false);
  const sketch = rule({ id: "s", signal: "subject", match: "contains", pattern: "סקיצה", category: "graphics_prepress" });
  assert.equal(ruleMatches(sketch, { subject: "RE: סקיצה למארז חדש" }), true);
  assert.equal(ruleMatches(sketch, { subject: "הזמנה", body: "סקיצה" }), false, "a subject rule looks at the subject only");
  const sender = rule({ id: "e", signal: "sender", match: "contains", pattern: "@newsletter.example.com", category: "internal" });
  assert.equal(ruleMatches(sender, { subject: "x", from: "Promo <promo@newsletter.example.com>" }), true);
  assert.equal(ruleMatches({ ...sketch, enabled: false }, { subject: "סקיצה" }), false);
  assert.equal(ruleMatches(rule({ pattern: "**" }), { subject: "x", fileNames: ["FIWA.pdf"] }), false, "a bad pattern is ignored, not applied");
  // the first rule by number wins, and the reason carries its number
  const win = firstRule([fitz, fiwa], { subject: "x", fileNames: ["FIWA_a.pdf"] });
  assert.equal(win?.no, 1);
  assert.equal(ruleNoInReason(ruleReason(win!)), 1);
  assert.equal(ruleNoInReason("לא הזמנה"), 0);
});

async function plant(name: string): Promise<{ plantId: string; owner: string }> {
  forgetSeeded();
  const owner = `mr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  return { plantId: p.plantId, owner };
}

type Fx = { subject: string; from?: string; body?: string; files?: string[]; why: string };
const STAFF = "user46@example.com";
// reconstructed: names and subjects from the task brief and from the cases of 18-22.11, not the audit export
const NEGATIVES: Fx[] = [
  { why: "our own PO as a Hashavshevet document", subject: "FW: הזמנה", from: STAFF, files: ["HashDoc_5_240201.pdf"] },
  { why: "Custa artwork, UV", subject: "אישור עיצוב", from: "user149@example.com", files: ["123456-0012_Box_UV.pdf"] },
  { why: "Custa artwork, Foil with #", subject: "FW: קבצים", from: "user149@example.com", files: ["654321-0007#Lid Foil.pdf"] },
  { why: "FIWA prepress PDF", subject: "FIWA לאישור", from: "user35@example.com", files: ["FIWA_7731_prepress.pdf"] },
  { why: "FITZ prepress PDF", subject: "FW: FITZ", from: STAFF, files: ["FITZ-2210.pdf"] },
  { why: "FICA prepress PDF", subject: "FICA", from: "user35@example.com", files: ["FICA_proof.pdf"] },
  { why: "a sketch in the subject", subject: "סקיצה למארז החדש", from: "user35@example.com", body: "מצורפת סקיצה" },
  { why: "priority list for the next shipment (report)", subject: "FW: Priority for next shipment", from: "user150@example.com", body: "list" },
  { why: "a delivery note in the subject", subject: "תעודת משלוח 83283 לשבוע שעבר", from: "user151@example.com" },
  { why: "packing list file (built-in rule)", subject: "משלוח", from: "user38@example.com", files: ["PKL_55321.pdf"] },
  { why: "open-orders report (built-in rule)", subject: "דוח הזמנות פתוחות", from: "user39@example.com" },
  { why: "ready to ship (built-in rule)", subject: "מוכן למשלוח - 3 משטחים", from: "user38@example.com" },
  { why: "our own PO in the subject (built-in rule)", subject: "הזמנת רכש 14352 מאות הזהב", from: "user36@example.com" },
  { why: "graphic approval (built-in rule)", subject: "אישור גרפיקה לשקית", from: "user35@example.com" },
  { why: "a quote (built-in rule)", subject: "הצעת מחיר 4411", from: "user37@example.com" },
  { why: "internal staff mail with no attachment (built-in rule)", subject: "שאלה לגבי המשלוח", from: STAFF, body: "אחזור אליך מחר" },
];
const POSITIVES: Fx[] = [
  { why: "staff forwards an Custa PO", subject: "FW: PO_NUMBER _ 660080", from: "user18@example.com", files: ["PO_NUMBER _ 660080.PDF"], body: "From: Buyer <user152@example.com>\nמצורפת הזמנה" },
  { why: "staff forwards an Custb PO", subject: "Fwd: הזמנת טובין:5375", from: STAFF, files: ["Tovin_5375.pdf"], body: "---------- Forwarded message ---------\nמאת: Custb <user20@example.com>\nמצורף" },
  { why: "Custa PO with its artwork beside it: not every document is artwork", subject: "הזמנה 660080", from: "user152@example.com", files: ["660080.pdf", "123456-0012_Box_UV.pdf"] },
  { why: "a customer's PO named like our HashDoc (HashDoc_2 is the customer's order document)", subject: "FW: Big Bag 32799", from: STAFF, files: ["HashDoc_2_240105.pdf"] },
  { why: "prepress file name, but the body orders a quantity: the gate decides", subject: "FIWA", from: "user35@example.com", files: ["FIWA prepress v2.pdf"], body: "נא לייצר 12,000 יח׳ לפי הקובץ המצורף" },
  { why: "a PO whose subject says 'sketch' with the PO attached", subject: "הזמנה לפי סקיצה שאושרה", from: "user43@example.com", files: ["PO_77123.pdf"] },
];

const closed = async (plantId: string, f: Fx) =>
  hardRule(plantId, { subject: f.subject, body: f.body ?? "", files: (f.files ?? []).map((name) => ({ name, size: 90_000 })), from: f.from ?? "user43@example.com" });

test("the fixtures: every reconstructed rejected mail is closed before the AI (by the code rules or by the table), and staff forwards of real POs are not — plus the private export when MAIL_RULES_FIXTURES points at it", async () => {
  const { plantId } = await plant("מפעל כללי סינון — דוגמאות");
  const seen: string[] = [];
  for (const f of NEGATIVES) {
    const hit = await closed(plantId, f);
    assert.ok(hit, `not closed: ${f.why} — ${f.subject}`);
    seen.push(`${hit.kind}`);
  }
  assert.ok(seen.includes("data_rule"), "the table caught some of them");
  assert.ok(seen.filter((k) => k !== "data_rule").length >= 5, "the code rules still catch theirs");
  for (const f of POSITIVES) assert.equal(await closed(plantId, f), null, `blocked by mistake: ${f.why}`);
  // the closing rule is named in the reason, with its number
  const hash = (await closed(plantId, NEGATIVES[0]!))!;
  assert.deepEqual([hash.kind, hash.category, hash.docType], ["data_rule", "our_purchase_order", "our_purchase_order"]);
  assert.match(hash.reason, /^כלל סינון #\d+ \(הזמנת רכש שלנו לספק\): "HashDoc_5_\*" — לא הזמנה$/);
});

test("the private export (MAIL_RULES_FIXTURES): every mail in it is closed before the AI", { skip: !process.env.MAIL_RULES_FIXTURES }, async () => {
  const { plantId } = await plant("מפעל כללי סינון — ייצוא פרטי");
  const rows = JSON.parse(readFileSync(process.env.MAIL_RULES_FIXTURES!, "utf8")) as { subject: string; from?: string; body?: string; files?: string[] }[];
  const open: string[] = [];
  for (const r of rows) if (!(await closed(plantId, { ...r, why: "export" }))) open.push(`${r.subject} [${(r.files ?? []).join(", ")}]`);
  assert.deepEqual(open, [], `${open.length} of ${rows.length} are not closed`);
});

async function pdfOf(text: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText(text, { x: 50, y: 780, size: 12, font });
  return Buffer.from(await doc.save());
}
function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, from: string, subject: string, body: string, pdf?: { name: string; bytes: Buffer }) => {
    const head = [`Message-ID: <${messageId}>`, `From: ${from}`, "To: user4@example.com", `Subject: ${subject}`, "Date: Tue, 17 Nov 2026 12:27:00 +0200", "MIME-Version: 1.0"];
    const text = ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64")];
    const mime = pdf
      ? [...head, 'Content-Type: multipart/mixed; boundary="b1"', "", "--b1", ...text, "--b1", `Content-Type: application/pdf; name="${pdf.name}"`, `Content-Disposition: attachment; filename="${pdf.name}"`, "Content-Transfer-Encoding: base64", "", pdf.bytes.toString("base64"), "--b1--", ""]
      : [...head, ...text, ""];
    inbox.set(next++, Buffer.from(mime.join("\r\n")));
  };
  const client: InboxClient = {
    uidValidity: 7,
    listNew: async (after, limit) => [...inbox.keys()].filter((u) => u > after).sort((a, b) => a - b).slice(0, limit),
    fetch: async (uid) => inbox.get(uid)!,
    label: async () => undefined,
    findUid: async () => null,
    trash: async () => undefined,
    close: async () => undefined,
  };
  setInboxOpener(async () => client);
  return { add };
}
const rows = async (plantId: string) => (await raw(`select id, no, enabled, hits, misses, flagged, version, pattern from mail_rules where plant_id = $1 order by no`, [plantId])) as { id: string; no: number; enabled: boolean; hits: number; misses: number; flagged: boolean; version: number; pattern: string }[];

test("through the Gmail inbox: a mail the table closes never reaches the AI or the queue — it is filed in the mail catalog under the rule's category with the rule's number in the reason; 'this is an order, you missed it' the first confirmed mistake switches the rule off by itself, logged with the reason", async () => {
  const { plantId } = await plant("מפעל כללי סינון — תיבה");
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    // a rule an admin adds (a subject nobody in the code rules knows)
    const added = must(await api.saveMailRule({ id: "", category: "quote", signal: "subject", match: "contains", pattern: "קטלוג חורף", note: "קטלוגים של ספקים", enabled: true }));
    box.add("hash@gold", STAFF, "FW: הזמנה", "מצורף", { name: "HashDoc_5_240201.pdf", bytes: await pdfOf("Hash document 5 - supplier copy") });
    box.add("cat1@sup", "Sales <user37@example.com>", "קטלוג חורף 2026", "מצורף קטלוג");
    box.add("cat2@sup", "Sales <user37@example.com>", "FW: קטלוג חורף חדש", "מצורף קטלוג");
    asked = 0;
    const first = must(await api.pullGmailNow());
    assert.deepEqual([first.saved, first.notOrders, first.failed], [0, 3, 0]);
    assert.equal(asked, 0, "decided by the rules, no AI");
    assert.equal(((await raw(`select count(*)::int as n from mail_proposals where plant_id = $1`, [plantId])) as { n: number }[])[0]!.n, 0);

    const cat = (await raw(`select message_key, category, rule, reason from mail_catalog where plant_id = $1`, [plantId])) as { message_key: string; category: string; rule: string; reason: string }[];
    const of = (k: string) => cat.find((c) => c.message_key === k)!;
    assert.deepEqual([of("<hash@gold>").category, of("<hash@gold>").rule], ["supplier_po", "data-rule"]);
    assert.deepEqual([of("<cat1@sup>").category, of("<cat1@sup>").rule], ["quote", "data-rule"]);
    assert.match(of("<cat1@sup>").reason, new RegExp(`^כלל סינון #${added.no} \\(הצעת מחיר\\): "קטלוג חורף" — לא הזמנה$`));
    const hits = Object.fromEntries((await rows(plantId)).map((r) => [r.pattern, r.hits]));
    assert.deepEqual([hits["HashDoc_5_*"], hits["קטלוג חורף"]], [1, 2]);

    // "this is an order, you missed it": the FIRST confirmed mistake switches the rule off by itself (development manager, 22.11)
    const skipped = async (subject: string) => ((await raw(`select id from mail_messages where plant_id = $1 and subject = $2`, [plantId, subject])) as { id: string }[])[0]!.id;
    must(await api.markMissedOrder(await skipped("קטלוג חורף 2026")));
    let rule = (await rows(plantId)).find((r) => r.id === added.id)!;
    assert.deepEqual([rule.flagged, rule.enabled, rule.misses, rule.version], [true, false, 1, 2]);
    const shown = must(await api.listMailRules()).find((r) => r.id === added.id)!;
    assert.deepEqual([shown.flagged, shown.enabled, shown.autoDisabled], [true, false, true]);
    assert.match(shown.flagNote, /^נכבה אוטומטית: תפס הזמנה: "קטלוג חורף 2026" \(בעלים\)$/);
    // logged in the mail log, and kept in the version history with the reason and the mail (by the system)
    const log = (await raw(`select detail from mail_events where plant_id = $1 and action = 'rule' order by created_at`, [plantId])) as { detail: string }[];
    assert.ok(log.some((l) => /נכבה אוטומטית: תפס הזמנה "קטלוג חורף 2026"/.test(l.detail)), JSON.stringify(log));
    const history = must(await api.mailRuleHistory(added.id));
    assert.deepEqual(history.map((v) => [v.version, v.by, v.enabled]), [[1, "מערכת", true]]);
    assert.match(history[0]!.reason, /^תפס הזמנה: "קטלוג חורף 2026"/);
    // a second mail it had closed, marked later: still off, the counter goes up and the automatic-off note is kept
    must(await api.markMissedOrder(await skipped("FW: קטלוג חורף חדש")));
    rule = (await rows(plantId)).find((r) => r.id === added.id)!;
    assert.deepEqual([rule.flagged, rule.enabled, rule.misses], [true, false, 2]);
    assert.equal(must(await api.listMailRules()).find((r) => r.id === added.id)!.autoDisabled, true);

    // switched off: the same subject now goes on to the usual routing (here: the AI says order → the queue)
    box.add("cat3@sup", "Sales <user37@example.com>", "קטלוג חורף שלישי", "הזמנה מספר PO-9911 כמות 500", { name: "PO_9911.pdf", bytes: await pdfOf("Purchase Order PO-9911 qty 500") });
    must(await api.pullGmailNow());
    assert.ok(asked > 0, "no longer closed before the AI");
  } finally {
    setInboxOpener(null);
  }
});

test("the owner only edits (an admin and other roles only look):  a bad pattern, a twin of an existing rule and an unknown category are refused; an edit keeps the earlier version and clears the flag; the seed rules appear once per plant and a deleted-in-effect (disabled) seed is not re-added", async () => {
  const { plantId, owner } = await plant("מפעל כללי סינון — מנהל");
  const office = `mr-o-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מכירות', $2, true)`, [office, `${office}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מכירות', 'manager', 'sales')`, [office, plantId]);
  const admin = `mr-a-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'אדמיניסטרציה', $2, true)`, [admin, `${admin}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'אדמיניסטרציה', 'manager', 'admin')`, [admin, plantId]);
  const list = must(await api.listMailRules());
  assert.equal(list.length, SEED_RULES.length, "every seed rule, once");
  assert.equal(must(await api.listMailRules()).length, SEED_RULES.length, "reading again adds nothing");
  assert.ok(list.every((r) => r.seed && r.enabled && r.version === 1));
  assert.deepEqual(list.map((r) => r.no), list.map((_, i) => i + 1));

  const save = (over: Record<string, unknown>) => api.saveMailRule({ id: "", category: "report_status", signal: "subject", match: "contains", pattern: "דוח שבועי", note: "", enabled: true, ...over });
  assert.match(err(await save({ pattern: "ab" })), /קצרה מדי/);
  assert.match(err(await save({ match: "glob", pattern: "*a*a*a*a*a*a*a*" })), /יותר מדי כוכביות/);
  assert.match(err(await save({ match: "glob", pattern: "***" })), /רחבה מדי/);
  assert.match(err(await save({ category: "everything" })), /קטגוריה לא מוכרת/);
  assert.match(err(await save({ signal: "headers" })), /איפה לחפש/);
  const created = must(await save({}));
  assert.deepEqual([created.version, created.enabled, created.hits], [1, true, 0]);
  assert.match(err(await save({ pattern: "דוח שבועי" })), /כבר קיים/);

  // edit: a new version, the earlier one kept, the flag cleared
  await raw(`update mail_rules set flagged = true, flag_note = 'x', misses = 1 where id = $1`, [created.id]);
  const edited = must(await save({ id: created.id, pattern: "דוח שבועי חדש", enabled: true }));
  assert.deepEqual([edited.version, edited.flagged, edited.misses, edited.pattern], [2, false, 0, "דוח שבועי חדש"]);
  const off = must(await save({ id: created.id, pattern: "דוח שבועי חדש", enabled: false }));
  assert.deepEqual([off.version, off.enabled], [3, false]);
  const history = must(await api.mailRuleHistory(created.id));
  assert.deepEqual(history.map((v) => [v.version, v.pattern, v.enabled]), [[2, "דוח שבועי חדש", true], [1, "דוח שבועי", true]]);
  assert.equal(history[0]!.by, "בעלים");

  // a seed rule turned off stays off and is not added back
  const seed = list.find((r) => r.seed)!;
  must(await save({ id: seed.id, category: seed.category, signal: seed.signal, match: seed.match, pattern: seed.pattern, enabled: false }));
  forgetSeeded();
  const again = must(await api.listMailRules());
  assert.equal(again.length, SEED_RULES.length + 1);
  assert.equal(again.find((r) => r.id === seed.id)?.enabled, false);

  // a disabled rule does not close
  assert.equal(await closed(plantId, { subject: "דוח שבועי חדש", why: "x" }), null);

  // an admin and any other member can read the rules and the history, but not add, edit, switch on or switch off
  for (const who of [admin, office]) {
    asUser(who);
    assert.ok(must(await api.listMailRules()).length > 0, "can read");
    assert.ok(Array.isArray(must(await api.mailRuleHistory(created.id))), "can read the history");
    assert.match(err(await save({ pattern: "משהו אחר" })), /לא בתפקיד שלך/);
    assert.match(err(await save({ id: created.id, pattern: "דוח שבועי חדש", enabled: true })), /לא בתפקיד שלך/, "switching on is editing");
    assert.match(err(await save({ id: created.id, pattern: "דוח שבועי חדש", enabled: false })), /לא בתפקיד שלך/, "so is switching off");
  }
  assert.equal(must(await api.listMailRules()).find((r) => r.id === created.id)!.enabled, false, "nothing changed");
  asUser(owner);
  assert.equal(must(await save({ pattern: "משהו אחר" })).no, again.length + 1);

  // one-click re-enable (owner only): a switched-off rule comes back in a new version, with a "הופעל מחדש" row in the history (who, when and why it
  // had been off); the earlier rows stay; an enabled rule is left alone (no duplicate row); the panel button exists only for the owner
  const reenable = (id: string) => api.reenableMailRule(id);
  const offRule = must(await api.listMailRules()).find((r) => r.id === created.id)!;
  assert.equal(offRule.enabled, false);
  await raw(`update mail_rules set flagged = true, flag_note = $2, misses = 1 where id = $1`, [created.id, "נכבה אוטומטית: תפס הזמנה: \"דוח שבועי חדש\" (בעלים)"]);
  for (const who of [admin, office]) {
    asUser(who);
    assert.match(err(await reenable(created.id)), /לא בתפקיד שלך/, "only the owner re-enables");
  }
  assert.equal(must(await api.listMailRules()).find((r) => r.id === created.id)!.enabled, false, "still off");
  asUser(owner);
  const before = must(await api.mailRuleHistory(created.id)).length;
  const back = must(await reenable(created.id));
  assert.deepEqual([back.enabled, back.version, back.flagged, back.misses], [true, off.version + 1, false, 0]);
  const after = must(await api.mailRuleHistory(created.id));
  assert.equal(after.length, before + 1, "one new row");
  assert.deepEqual([after[0]!.by, after[0]!.enabled], ["בעלים", false], "the state it was re-enabled from");
  assert.match(after[0]!.reason, /^הופעל מחדש · לפני כן: נכבה אוטומטית: תפס הזמנה: "דוח שבועי חדש" \(בעלים\)$/, "the reason it was off stays in the history");
  assert.deepEqual(after.slice(1).map((v) => v.version), history.map((v) => v.version), "the earlier rows are untouched");
  const log = (await raw(`select detail from mail_events where plant_id = $1 and action = 'rule' order by created_at desc limit 1`, [plantId])) as { detail: string }[];
  assert.match(log[0]!.detail, /^כלל סינון #\d+ הופעל מחדש \(גרסה \d+\)/);
  // already on: nothing changes, no second row
  const same = must(await reenable(created.id));
  assert.equal(same.version, back.version);
  assert.equal(must(await api.mailRuleHistory(created.id)).length, after.length);
  // and it closes again
  assert.ok(await closed(plantId, { subject: "דוח שבועי חדש", why: "x" }), "the re-enabled rule closes mail again");
  assert.match(err(await reenable("no-such-rule")), /לא נמצא/);
});
