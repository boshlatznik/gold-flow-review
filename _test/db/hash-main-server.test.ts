// הקליטה לחשבשבת רצה כולה ב־MAIN_SERVER (CTO + הבעלים 23.11.2026; המחשב של איש ה־IT לשעבר יצא משימוש), צד האתר:
// כרטיסי לקוח בשלב משלהם (אחרי כרטיסי הפריט, לפני התעודות), ריצה שנעצרה מדווחת (last_error + הריצה האחרונה) במקום לצאת בשקט,
// בדיקת המוכנות וקליטת הניסיון של השרת. הסוכן עצמו: hash-main-server-agent.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { hashSyncTaken, hashSyncWanted } from "@/lib/mes/hash-sync-flag";
import { ACCOUNTS_SENT_PREFIX, ACCOUNTS_STALE_TEXT, CARDS_STALE_MS } from "@/lib/mes/rules/hash-cards-retry";
import { store } from "@/lib/mes/hash-wake.server";
import { cleanCheck, cleanRun } from "@/lib/mes/rules/hash-diag";
import { israelYmd } from "@/lib/mes/rules/dates";
// שלב כרטיסי הפריט האוטומטי כבוי מאז CTO 25.11 (hash-missing-item.test.ts); הבדיקות כאן בודקות אותו כשהוא דולק
process.env.HASH_ITEM_CARDS_AUTO = "1";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function plant(mode: "live" | "dry" | "off" = "live") {
  const uid = `hm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חשבשבת" }));
  const { token } = must(await api.createHashToken());
  if (mode !== "dry") must(await api.setHashSyncMode({ mode }));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  return { uid, plantId: p.plantId, call };
}
/** תעודה שהונפקה. customerNo ריק: ללקוח אין מספר בחשבשבת (לקוח חדש) */
async function issuedNote(plantId: string, customer: string, code: string, customerNo = "") {
  const jobNo = freshJobNo(660000, 20000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: code, description: "קופסה", qty: 100, price: 2.5, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, $4) on conflict (plant_id, name) do update set customer_no = $4`, [crypto.randomUUID(), plantId, customer, customerNo]);
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return { id };
}
const note = async (id: string) => ((await raw(`select hash_sent_at, hash_status, hash_error, hash_guard, hash_doc_id from deliveries where id = $1`, [id])) as { hash_sent_at: string | null; hash_status: string; hash_error: string; hash_guard: string; hash_doc_id: number | null }[])[0]!;
const sync = async (plantId: string) => ((await raw(`select last_error, last_report from hash_sync where plant_id = $1`, [plantId])) as { last_error: string; last_report: string }[])[0]!;
const cardNo = async (plantId: string, name: string) => ((await raw(`select customer_no from customers where plant_id = $1 and name = $2`, [plantId, name])) as { customer_no: string }[])[0]!.customer_no;
const text = (b64: string) => Buffer.from(b64, "base64").toString("latin1");
const ITEMS = ["BOX-1"];

test("a new customer's card goes out alone (HESHIN), after the item cards and before the note; the note is not marked sent and says why; a card that did not arrive is sent again with the same key; then the note goes with an empty HESHIN", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח חדש בלי מספר", "BOX-1");
  await call("pending", {});
  assert.equal(await hashSyncWanted(plantId), false);
  const first = await call("files", { ids: [a.id], items: ITEMS, usedKeys: ["10000", "10434"], cardsFirst: true, accountsFirst: true, missingAccounts: [] });
  assert.equal(first.phase, "accounts");
  assert.deepEqual(first.notes, []);
  assert.deepEqual(first.newItems, []);
  assert.deepEqual(first.newAccounts, [{ name: "לקוח חדש בלי מספר", key: "10435" }]);
  assert.ok(text(first.files.heshin.dat).startsWith("10435"), "the card is in HESHIN");
  assert.equal(first.files.itemin.dat, "", "no item cards in this step");
  assert.equal(first.files.imovein.doc, "", "no notes in this step");
  for (const prm of [first.files.heshin.prm, first.files.itemin.prm, first.files.imovein.prm]) assert.ok(Number(String(prm).split("\r\n")[0]) > 0, "a real PRM (record length on row 1)");
  const waiting = await note(a.id);
  assert.equal(waiting.hash_sent_at, null, "the note is not marked sent");
  assert.match(waiting.hash_guard, /כרטיס הלקוח נשלח לקליטה לפני התעודה/);
  assert.equal(await cardNo(plantId, "לקוח חדש בלי מספר"), "10435", "the key is kept on the card");
  // GOLD FLOW Server opens the same account itself (HESHIN has failed in Masofon2 since 24.11): the customer waits for it with that key
  assert.deepEqual(await raw(`select r.account_key, r.state from hash_account_requests r join customers c on c.id = r.customer_id where r.plant_id = $1 and c.name = $2`, [plantId, "לקוח חדש בלי מספר"]), [{ account_key: "10435", state: "waiting" }]);
  assert.ok((await sync(plantId)).last_error.startsWith(ACCOUNTS_SENT_PREFIX));
  assert.equal(await hashSyncWanted(plantId), true, "the step asks for the next run, like the item cards");

  // the import of the card failed: the agent looked the key up and did not find it. Same key again, never a new one
  const again = await call("files", { ids: [a.id], items: ITEMS, usedKeys: ["10000", "10434"], cardsFirst: true, accountsFirst: true, missingAccounts: ["10435"] });
  assert.equal(again.phase, "accounts");
  assert.deepEqual(again.newAccounts, [{ name: "לקוח חדש בלי מספר", key: "10435" }]);
  assert.equal((await note(a.id)).hash_sent_at, null);

  // the account is there now
  const third = await call("files", { ids: [a.id], items: ITEMS, usedKeys: ["10000", "10434", "10435"], cardsFirst: true, accountsFirst: true, missingAccounts: [] });
  assert.equal(third.phase, "notes");
  assert.deepEqual(third.notes.map((n: { id: string; customerKey: string }) => [n.id, n.customerKey]), [[a.id, "10435"]]);
  assert.equal(third.files.heshin.dat, "", "the card is not sent a second time with the note");
  assert.ok(text(third.files.imovein.doc).length > 0);
  const sent = await note(a.id);
  assert.ok(sent.hash_sent_at);
  assert.equal(sent.hash_status, "sent");
  assert.doesNotMatch(sent.hash_guard, /ממתינה/);
  assert.equal(JSON.parse((await sync(plantId)).last_report).cardsPhase, undefined, "the wait is over");
});

test("item cards first, then customer cards, then the note: three answers in that order for a note that needs both", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח חדש עם פריט חדש", "NEW-ITEM-9");
  const ask = (items: string[], missingAccounts: string[]) => call("files", { ids: [a.id], items, usedKeys: ["10100"], cardsFirst: true, accountsFirst: true, missingAccounts });
  const one = await ask(ITEMS, []);
  assert.equal(one.phase, "cards");
  assert.deepEqual(one.newItems, ["NEW-ITEM-9"]);
  assert.equal(one.files.heshin.dat, "", "no customer card with the item cards");
  assert.equal(await cardNo(plantId, "לקוח חדש עם פריט חדש"), "", "no key is taken before the item cards are in");
  const two = await ask([...ITEMS, "NEW-ITEM-9"], []);
  assert.equal(two.phase, "accounts");
  assert.deepEqual(two.newAccounts.map((x: { key: string }) => x.key), ["10101"]);
  const three = await ask([...ITEMS, "NEW-ITEM-9"], []);
  assert.equal(three.phase, "notes");
  assert.deepEqual(three.notes.map((n: { id: string }) => n.id), [a.id]);
  assert.deepEqual([three.newItems, three.newAccounts], [[], []]);
});

test("a note of a customer that already has an account does not wait for another customer's card; a key outside our range is never reopened; an agent that does not ask for the step gets the one file it always did", async () => {
  const { call, plantId } = await plant();
  const fresh = await issuedNote(plantId, "לקוח חדש", "BOX-1");
  const known = await issuedNote(plantId, "לקוח י", "BOX-1", "10434");
  const first = await call("files", { ids: [fresh.id, known.id], items: ITEMS, usedKeys: ["10434"], cardsFirst: true, accountsFirst: true, missingAccounts: [] });
  assert.equal(first.phase, "notes");
  assert.deepEqual(first.notes.map((n: { id: string }) => n.id), [known.id]);
  assert.equal(first.files.heshin.dat, "");
  assert.equal((await note(fresh.id)).hash_sent_at, null);
  assert.match((await note(fresh.id)).hash_guard, /ממתינה: קודם יוצאות התעודות המוכנות וכרטיסי הפריט, ואחריהן נשלח כרטיס הלקוח/);
  assert.equal(await hashSyncWanted(plantId), true, "the waiting note asks for the next run");
  // a card key that is not one of ours (not 10000–19999) and is missing in Hashavshevet: nothing is opened for it
  const odd = await issuedNote(plantId, "לקוח עם מפתח זר", "BOX-1", "20001");
  const out = await call("files", { ids: [odd.id], items: ITEMS, usedKeys: ["10434"], cardsFirst: true, accountsFirst: true, missingAccounts: ["20001"] });
  assert.equal(out.phase, "notes");
  assert.deepEqual(out.newAccounts, []);
  // the old agent: the customer's card and the note in one file set
  const old = await call("files", { ids: [fresh.id], items: ITEMS, usedKeys: ["10434"], cardsFirst: true });
  assert.equal(old.phase, "notes");
  assert.deepEqual(old.newAccounts.map((x: { key: string }) => x.key), ["10435"]);
  assert.ok(text(old.files.heshin.dat).startsWith("10435"));
  assert.ok((await note(fresh.id)).hash_sent_at);
});

test("a run file that did not end in time is reported, not silent: the note is failed with the reason, last_error says what happened, and the last run (phase, seconds, timed out) is kept with the report", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח י", "BOX-1", "10434");
  const files = await call("files", { ids: [a.id], items: ITEMS, cardsFirst: true, accountsFirst: true, missingAccounts: [] });
  assert.equal(files.phase, "notes");
  const problem = "קובץ ההפעלה של Masofon2 לא הסתיים תוך 240 שניות ונעצר";
  const report = await call("report", {
    batch: files.batch,
    results: [{ id: a.id, error: `לא נמצאה בחשבשבת: ${problem}`, errLog: "" }],
    error: problem,
    run: { phase: "notes", at: "2026-11-24T07:00:00", seconds: 240, exitCode: -1, timedOut: true, computer: "MAIN_SERVER", runFile: "C:\\ProgramData\\GoldFlow\\gold-flow-import.bat", runDir: "C:\\Hash7", error: "" },
  });
  assert.deepEqual([report.imported, report.failed], [0, 1]);
  const failed = await note(a.id);
  assert.equal(failed.hash_status, "failed");
  assert.match(failed.hash_error, /לא הסתיים תוך 240 שניות/);
  const state = await sync(plantId);
  assert.equal(state.last_error, problem);
  const saved = JSON.parse(state.last_report);
  assert.deepEqual([saved.run.phase, saved.run.seconds, saved.run.timedOut, saved.run.computer], ["notes", 240, true, "MAIN_SERVER"]);
  const status = must(await api.hashSyncStatus());
  assert.equal(status.lastReport!.run!.timedOut, true);
  assert.equal(status.lastError, problem);

  // a good run afterwards clears the error and writes the document id back on the note
  must(await api.resendHashNote({ id: a.id } as never));
  const again = await call("files", { ids: [a.id], items: ITEMS, cardsFirst: true, accountsFirst: true, missingAccounts: [] });
  const ok = await call("report", { batch: again.batch, results: [{ id: a.id, stockId: 98765, documentId: 10 }], error: "", run: { phase: "notes", at: "2026-11-24T07:05:00", seconds: 12, exitCode: 0, timedOut: false } });
  assert.deepEqual([ok.imported, ok.failed], [1, 0]);
  const done = await note(a.id);
  assert.deepEqual([done.hash_status, done.hash_doc_id], ["imported", 98765]);
  assert.equal((await sync(plantId)).last_error, "");
  assert.equal(JSON.parse((await sync(plantId)).last_report).run.timedOut, false);
});

test("a stop before anything was sent is reported too: no run file, a card step that failed, an exception — last_error and the last run are saved; 'continue' asks for the next run at once", async () => {
  const { call, plantId } = await plant();
  await call("error", { error: "אין בשרת קובץ הפעלה של Masofon2 (C:\\ProgramData\\GoldFlow\\gold-flow-import.bat) — שום דבר לא נשלח לקליטה", kind: "no-run-file", run: null });
  assert.match((await sync(plantId)).last_error, /אין בשרת קובץ הפעלה/);
  assert.equal(JSON.parse((await sync(plantId)).last_report || "{}").run, undefined);
  await call("error", { error: "כרטיסי פריט לא נקלטו בחשבשבת: BXYESH001 · קובץ ההפעלה של Masofon2 לא הסתיים תוך 240 שניות ונעצר", kind: "import-timeout", run: { phase: "cards", at: "2026-11-24T07:00:00", seconds: 240, exitCode: -1, timedOut: true } });
  assert.match((await sync(plantId)).last_error, /BXYESH001/);
  assert.deepEqual([JSON.parse((await sync(plantId)).last_report).run.phase, JSON.parse((await sync(plantId)).last_report).run.timedOut], ["cards", true]);
  await hashSyncTaken(plantId);
  assert.equal(await hashSyncWanted(plantId), false);
  await call("error", { error: "השלב (cards) נקלט. לא נשאר זמן בריצה הזו לשלב הבא", kind: "continue", run: { phase: "cards", seconds: 200, exitCode: 0, timedOut: false } });
  assert.equal(await hashSyncWanted(plantId), true, "the next run starts at once, not at the hourly one");
});

test("a customer-cards step with no report for 15 minutes says so (its own text), and an error the agent reported is never replaced", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח חדש", "BOX-1");
  const first = await call("files", { ids: [a.id], items: ITEMS, cardsFirst: true, accountsFirst: true, missingAccounts: [] });
  assert.equal(first.phase, "accounts");
  const { expireStaleCards } = await import("@/lib/mes/hash-sync.server");
  const { getSql } = await import("@/lib/db");
  assert.equal(await expireStaleCards(await getSql(), plantId, Date.now() + CARDS_STALE_MS - 1000), false);
  assert.equal(await expireStaleCards(await getSql(), plantId, Date.now() + CARDS_STALE_MS + 1000), true);
  assert.equal((await sync(plantId)).last_error, ACCOUNTS_STALE_TEXT);
});

test("the server readiness check (hash-sync.ps1 -Check) is kept and shown to the admin, also while the import is off; credential lines are hidden; a later run report does not erase it", async () => {
  const { call } = await plant("off");
  const rows = [
    { state: "OK", name: "sql", detail: "localhost\\WIZSOFT / OT2016 as MAIN_SERVER\\Administrator" },
    { state: "FAIL", name: "run file", detail: "C:\\ProgramData\\GoldFlow\\gold-flow-import.bat is missing or empty" },
    { state: "INFO", name: "masofon", detail: "user=gil password=hunter2" },
    { state: "BOGUS", name: "x", detail: "dropped" },
    { state: "ok", name: "", detail: "no name: dropped" },
  ];
  const res = await call("check", { rows });
  assert.deepEqual([res.ok, res.mode], [true, "off"]);
  const status = must(await api.hashSyncStatus());
  const check = status.lastReport!.check!;
  assert.deepEqual(check.rows.map((r) => r.state), ["OK", "FAIL", "INFO"]);
  assert.doesNotMatch(JSON.stringify(check), /hunter2/);
  must(await api.setHashSyncMode({ mode: "live" }));
  await call("report", { batch: "b1", results: [] });
  assert.equal(must(await api.hashSyncStatus()).lastReport!.check!.rows.length, 3, "the check survives a run report");
  assert.equal(cleanCheck("nope", "t"), null);
  assert.equal(cleanRun({ seconds: 5 }), null, "a run with no phase is nothing");
  assert.deepEqual(cleanRun({ phase: "dry", notes: ["26/M00101", 7, ""], seconds: "x" })!.notes, ["26/M00101", "7"]);
});

test("the trial import (hash-sync.ps1 -Probe): three empty files with real PRMs, nothing changes on the site; nothing is given while the import is off", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח י", "BOX-1", "10434");
  const before = await sync(plantId);
  const probe = await call("probe", {});
  assert.deepEqual([probe.files.heshin.dat, probe.files.itemin.dat, probe.files.imovein.doc], ["", "", ""]);
  assert.deepEqual([probe.files.heshin.prm.split("\r\n").length - 1, probe.files.itemin.prm.split("\r\n").length - 1], [85, 77]);
  assert.ok(Number(probe.files.imovein.prm.split("\r\n")[0]) > 0);
  assert.equal((await note(a.id)).hash_sent_at, null, "no note is touched");
  assert.deepEqual(await sync(plantId), before);
  must(await api.setHashSyncMode({ mode: "off" }));
  const off = await call("probe", {});
  assert.equal(off.files, undefined);
  assert.equal(off.skipped, true);
});

test("a dry run reports what it would have sent (so it can be confirmed from the site), and changes nothing", async () => {
  const { call, plantId } = await plant("dry");
  const a = await issuedNote(plantId, "לקוח חדש", "NEW-ITEM-1");
  const files = await call("files", { ids: [a.id], items: ITEMS, usedKeys: ["10434"], cardsFirst: true, accountsFirst: true, missingAccounts: [] });
  assert.deepEqual([files.mode, files.phase], ["dry", "notes"], "dry builds one set: cards, customers and notes together, nothing is imported");
  assert.deepEqual([files.newItems, files.newAccounts.map((x: { key: string }) => x.key)], [["NEW-ITEM-1"], ["10435"]]);
  const report = await call("report", { batch: files.batch, results: [], run: { phase: "dry", at: "2026-11-23T20:00:00", computer: "MAIN_SERVER", notes: files.notes.map((n: { docNo: string }) => n.docNo), newItems: files.newItems, newAccounts: ["10435"] } });
  assert.deepEqual([report.mode, report.imported, report.failed], ["dry", 0, 0]);
  const run = must(await api.hashSyncStatus()).lastReport!.run!;
  assert.deepEqual([run.phase, run.notes.length, run.newItems, run.newAccounts], ["dry", 1, ["NEW-ITEM-1"], ["10435"]]);
  assert.equal((await note(a.id)).hash_sent_at, null);
  assert.equal(await cardNo(plantId, "לקוח חדש"), "", "dry keeps no key on the card");
});

test("the owner 13.12 (M00441): when the server fails on files, the agent's '(500) Internal Server Error' report keeps the server's own reason in last_error; an agent error with no server failure behind it is saved as it is", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח בלי מפתח פנוי", "BOX-1");
  await call("pending", {});
  // הטווח מלא אחרי המפתח האחרון: השרת נכשל (500) והסיבה נכתבת
  const failed = await call("files", { ids: [a.id], items: ITEMS, usedKeys: Array.from({ length: 10000 }, (_, i) => String(10000 + i)), cardsFirst: true, accountsFirst: true, missingAccounts: [] });
  assert.match(String(failed.error), /אין מפתחות פנויים/);
  // הסוכן מדווח את מה שהוא קיבל — רק הקוד, בלי הסיבה
  await call("error", { error: "The remote server returned an error: (500) Internal Server Error.", kind: "exception" });
  const after = await sync(plantId);
  assert.match(after.last_error, /אין מפתחות פנויים/, "the server's reason is not overwritten by the agent's 500 text");
  assert.match(after.last_error, /\(500\)/);
  assert.equal(JSON.parse(after.last_report).serverError.action, "files");
  // שגיאה אחרת של הסוכן: נשמרת כמו שהיא
  await call("error", { error: "קובץ ההפעלה לא נמצא", kind: "exception" });
  assert.equal((await sync(plantId)).last_error, "קובץ ההפעלה לא נמצא");
  // 500 אחרי שהתקלה של השרת ישנה: נשמר כמו שהוא
  const old = JSON.parse((await sync(plantId)).last_report);
  old.serverError.at = new Date(Date.now() - 60 * 60_000).toISOString();
  await raw(`update hash_sync set last_report = $1 where plant_id = $2`, [JSON.stringify(old), plantId]);
  await call("error", { error: "The remote server returned an error: (500) Internal Server Error." });
  assert.equal((await sync(plantId)).last_error, "The remote server returned an error: (500) Internal Server Error.");
});

test("the owner 13.12 (M00441): a reserved key at the end of the range (19999) does not fail files — the new customer gets the next key after the last in the sequence, saved on the card", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "דפוס חדש בסוף הטווח", "BOX-1");
  await call("pending", {});
  const first = await call("files", { ids: [a.id], items: ITEMS, usedKeys: ["10425", "10439", "12009", "19999"], cardsFirst: true, accountsFirst: true, missingAccounts: [] });
  assert.equal(first.error, undefined);
  assert.equal(first.phase, "accounts");
  assert.deepEqual(first.newAccounts.map((x: { key: string }) => x.key), ["12010"]);
  assert.equal(await cardNo(plantId, "דפוס חדש בסוף הטווח"), "12010");
});

test("a customer card that Masofon2 did not import (accounts-failed, 16001 on 14.12) is not sent again for an hour: its note waits with the reason and no run is asked for, other notes go; after the hour one more try", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח שלא נקלט", "BOX-1");
  const ask = () => call("files", { ids: [a.id], items: ITEMS, usedKeys: ["10000", "10434"], cardsFirst: true, accountsFirst: true, missingAccounts: ["10435"] });
  const first = await ask();
  assert.equal(first.phase, "accounts");
  assert.deepEqual(first.newAccounts, [{ name: "לקוח שלא נקלט", key: "10435" }]);
  // the agent: Masofon2 did not take HESHIN
  await call("error", { error: "כרטיסי לקוח לא נקלטו בחשבשבת: 10435 · יומן Masofon2: Heshin.prm קובץ לא קיים 25. התעודות נשארות בתור", kind: "accounts-failed" });
  await hashSyncTaken(plantId);
  // before the fix: the same HESHIN again on every run (every minute)
  const next = await ask();
  assert.notEqual(next.phase, "accounts", "the failed card is not sent again at once");
  assert.equal(next.files?.heshin?.dat ?? "", "");
  assert.equal((await note(a.id)).hash_sent_at, null);
  assert.match((await note(a.id)).hash_guard, /Masofon2 לא קלטה את כרטיס הלקוח \(HESHIN\)\. ניסיון חוזר אוטומטי אחרי \d\d:\d\d/);
  assert.equal(await hashSyncWanted(plantId), false, "no run is asked for because of it");
  // a note of a customer with an account still goes
  const b = await issuedNote(plantId, "לקוח עם חשבון", "BOX-1", "10434");
  const both = await call("files", { ids: [a.id, b.id], items: ITEMS, usedKeys: ["10000", "10434"], cardsFirst: true, accountsFirst: true, missingAccounts: ["10435"] });
  assert.equal(both.phase, "notes");
  assert.deepEqual(both.notes.map((n: { id: string }) => n.id), [b.id]);
  // the hour is over: one more try with the same key
  await store().set(`hash-acct-failed:${plantId}`, { keys: ["10435"], until: Date.now() - 1 }, 60);
  const later = await ask();
  assert.equal(later.phase, "accounts");
  assert.deepEqual(later.newAccounts, [{ name: "לקוח שלא נקלט", key: "10435" }]);
});
