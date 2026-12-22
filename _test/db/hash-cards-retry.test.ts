// תיקון חירום: שלב כרטיסי הפריט לא ניסה שוב לבד (23.11, M00257). pending() מוריד את הדגל, ו־buildHashFiles החזיר phase "cards" בלי להרים אותו —
// הסוכן שמע רק פעימות. עכשיו: שלב כרטיסים מרים את הדגל (לכל היותר פעם בעשר דקות), ושלב שלא בא אחריו דיווח תוך 15 דקות הופך להודעה ברורה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { hashSyncTaken, hashSyncWanted } from "@/lib/mes/hash-sync-flag";
import { CARDS_RETRY_MS, CARDS_STALE_MS, CARDS_STALE_TEXT, cardsRetryDue, cardsStale, nextCardsPhase, readCardsPhase } from "@/lib/mes/rules/hash-cards-retry";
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
async function plant() {
  const uid = `hh-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חשבשבת" }));
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  return { uid, plantId: p.plantId, call };
}
async function issuedNote(plantId: string, customer: string, item: { code: string; description: string }) {
  const jobNo = freshJobNo(640000, 20000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: item.code, description: item.description, qty: 100, price: 2.5, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10434') on conflict (plant_id, name) do update set customer_no = '10434'`, [crypto.randomUUID(), plantId, customer]);
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return { id, orderId, woId };
}

test("rules: the flag is raised the first time, then at most once every ten minutes; a cards phase with no report for 15 minutes is stale, once", () => {
  const t0 = 1_000_000_000_000;
  assert.equal(cardsRetryDue(null, t0), true);
  const first = nextCardsPhase(null, t0);
  assert.deepEqual([first.raise, first.state.at, first.state.raisedAt], [true, t0, t0]);
  const soon = nextCardsPhase(first.state, t0 + CARDS_RETRY_MS - 1);
  assert.equal(soon.raise, false);
  assert.equal(soon.state.raisedAt, t0, "a skipped raise keeps the time of the last real one");
  assert.equal(soon.state.at, t0 + CARDS_RETRY_MS - 1, "but the phase is refreshed: the wait for a report starts from the latest send");
  assert.equal(nextCardsPhase(soon.state, t0 + CARDS_RETRY_MS).raise, true);
  assert.equal(cardsStale(first.state, t0 + CARDS_STALE_MS - 1), false);
  assert.equal(cardsStale(first.state, t0 + CARDS_STALE_MS), true);
  assert.equal(cardsStale({ ...first.state, expired: true }, t0 + CARDS_STALE_MS * 2), false);
  assert.equal(cardsStale(null, t0), false);
  // the clock runs from the FIRST unanswered cards send: retries refresh `at` but never `firstAt`, and the stale mark survives them
  assert.equal(soon.state.firstAt, t0);
  assert.equal(cardsStale(soon.state, t0 + CARDS_STALE_MS), true, "stale although the last send was seconds ago");
  const later = nextCardsPhase(soon.state, t0 + CARDS_STALE_MS + 5000);
  assert.deepEqual([later.state.firstAt, later.state.at], [t0, t0 + CARDS_STALE_MS + 5000]);
  assert.equal(nextCardsPhase({ ...first.state, expired: true }, t0 + 1).state.expired, true);
  assert.equal(readCardsPhase({ at: 5, raisedAt: 3 })!.firstAt, 5, "a state saved before the fix starts its clock at its last send");
  assert.equal(readCardsPhase({ at: "x" }), null);
  assert.deepEqual(readCardsPhase({ firstAt: 2, at: 5, raisedAt: 3, expired: true }), { firstAt: 2, at: 5, raisedAt: 3, expired: true });
});

test("a cards phase raises the sync flag again (pending had lowered it); a second call inside ten minutes does not", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח כרטיס", { code: "CARD-NEW-1", description: "מגש חדש" });
  await call("pending", {});
  assert.equal(await hashSyncWanted(plantId), false, "pending took the flag");
  const first = await call("files", { ids: [a.id], items: ["OLD-1"], cardsFirst: true });
  assert.equal(first.phase, "cards");
  assert.equal(await hashSyncWanted(plantId), true, "the cards phase asks for the next run");
  // the agent's next run takes it again, and every note still needs a card
  await call("pending", {});
  assert.equal(await hashSyncWanted(plantId), false);
  const second = await call("files", { ids: [a.id], items: ["OLD-1"], cardsFirst: true });
  assert.equal(second.phase, "cards");
  assert.equal(await hashSyncWanted(plantId), false, "inside the backoff: no new raise");
  // ten minutes later the raise is due again
  const state = JSON.parse(((await raw(`select last_report from hash_sync where plant_id = $1`, [plantId])) as { last_report: string }[])[0]!.last_report) as { cardsPhase: { at: number; raisedAt: number } };
  const back = (ms: number) => ({ cardsPhase: { at: state.cardsPhase.at - ms, raisedAt: state.cardsPhase.raisedAt - ms } });
  await raw(`update hash_sync set last_report = $2 where plant_id = $1`, [plantId, JSON.stringify(back(CARDS_RETRY_MS + 1000))]);
  await call("pending", {});
  await call("files", { ids: [a.id], items: ["OLD-1"], cardsFirst: true });
  assert.equal(await hashSyncWanted(plantId), true, "after the backoff the flag is raised again");
  await hashSyncTaken(plantId);
});

test("no report within 15 minutes of a cards phase: last_error says the computer did not answer; a report (or the cards arriving) ends the wait", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח כרטיס", { code: "CARD-NEW-2", description: "מגש חדש" });
  await call("files", { ids: [a.id], items: ["OLD-1"], cardsFirst: true });
  const err = async () => must(await api.hashSyncStatus()).lastError;
  assert.match(await err(), /כרטיסי פריט חדשים נשלחו לקליטה/);
  // a heartbeat inside the window leaves the text alone
  await call("hello", {});
  assert.match(await err(), /כרטיסי פריט חדשים נשלחו לקליטה/);
  const state = JSON.parse(((await raw(`select last_report from hash_sync where plant_id = $1`, [plantId])) as { last_report: string }[])[0]!.last_report) as { cardsPhase: { firstAt: number; at: number; raisedAt: number } };
  await raw(`update hash_sync set last_report = $2 where plant_id = $1`, [plantId, JSON.stringify({ cardsPhase: { ...state.cardsPhase, firstAt: state.cardsPhase.firstAt - CARDS_STALE_MS - 1000, at: state.cardsPhase.at - CARDS_STALE_MS - 1000 } })]);
  await call("hello", {});
  assert.equal(await err(), CARDS_STALE_TEXT);
  assert.equal(CARDS_STALE_TEXT, "קליטת כרטיסי פריט לא הסתיימה — המחשב שמריץ את הקליטה לא הגיב");
  // written once: a later heartbeat does not rewrite it (an error the agent reports in between is kept)
  await call("error", { error: "שגיאה מהסוכן" });
  await call("hello", {});
  assert.equal(await err(), "שגיאה מהסוכן");
  // a report replaces last_report, and with it the wait
  await call("report", { batch: "b1", results: [] });
  await call("hello", {});
  assert.equal(await err(), "");
});

test("the cards arriving (a notes phase) ends the wait: no stale message later", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח כרטיס", { code: "CARD-NEW-3", description: "מגש חדש" });
  assert.equal((await call("files", { ids: [a.id], items: ["OLD-1"], cardsFirst: true })).phase, "cards");
  assert.equal((await call("files", { ids: [a.id], items: ["OLD-1", "CARD-NEW-3"], cardsFirst: true })).phase, "notes");
  const report = JSON.parse(((await raw(`select last_report from hash_sync where plant_id = $1`, [plantId])) as { last_report: string }[])[0]!.last_report) as Record<string, unknown>;
  assert.equal("cardsPhase" in report, false);
});

test("the 15 minutes run from the first unanswered cards send, not from the latest retry: retries keep firstAt, and the message appears while they continue (and stays through them)", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח כרטיס", { code: "CARD-NEW-4", description: "מגש חדש" });
  const lastReport = async () => JSON.parse(((await raw(`select last_report from hash_sync where plant_id = $1`, [plantId])) as { last_report: string }[])[0]!.last_report) as { cardsPhase: { firstAt: number; at: number; raisedAt: number; expired?: boolean } };
  const err = async () => must(await api.hashSyncStatus()).lastError;
  await call("files", { ids: [a.id], items: ["OLD-1"], cardsFirst: true });
  const first = (await lastReport()).cardsPhase;
  // the agent retries every few minutes: `at` moves, `firstAt` stays
  await raw(`update hash_sync set last_report = $2 where plant_id = $1`, [plantId, JSON.stringify({ cardsPhase: { ...first, firstAt: first.firstAt - 16 * 60_000, at: first.at - 8 * 60_000, raisedAt: first.raisedAt - 16 * 60_000 } })]);
  await call("files", { ids: [a.id], items: ["OLD-1"], cardsFirst: true });
  const retried = (await lastReport()).cardsPhase;
  assert.equal(retried.firstAt, first.firstAt - 16 * 60_000, "a retry keeps the first send");
  assert.ok(retried.at > first.at - 8 * 60_000, "and refreshes the last one");
  await call("hello", {});
  assert.equal(await err(), CARDS_STALE_TEXT, "16 minutes since the first unanswered send: the message, although the last retry was seconds ago");
  // the retries go on: the wait text is not put back over the message, and the mark stays
  await call("files", { ids: [a.id], items: ["OLD-1"], cardsFirst: true });
  assert.equal(await err(), CARDS_STALE_TEXT);
  assert.equal((await lastReport()).cardsPhase.expired, true);
  // a report ends it all
  await call("report", { batch: "b9", results: [] });
  assert.equal(await err(), "");
});

test("the stale message replaces only the 'cards sent' text: an error the agent reported stays, however long the wait", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח כרטיס", { code: "CARD-NEW-5", description: "מגש חדש" });
  await call("files", { ids: [a.id], items: ["OLD-1"], cardsFirst: true });
  await call("error", { error: "Masofon2 לא הגיב: Itemin.prm קובץ לא קיים" });
  const state = JSON.parse(((await raw(`select last_report from hash_sync where plant_id = $1`, [plantId])) as { last_report: string }[])[0]!.last_report) as { cardsPhase: { firstAt: number; at: number; raisedAt: number } };
  await raw(`update hash_sync set last_report = $2 where plant_id = $1`, [plantId, JSON.stringify({ cardsPhase: { ...state.cardsPhase, firstAt: state.cardsPhase.firstAt - 60 * 60_000, at: state.cardsPhase.at - 60 * 60_000 } })]);
  await call("hello", {});
  assert.equal(must(await api.hashSyncStatus()).lastError, "Masofon2 לא הגיב: Itemin.prm קובץ לא קיים", "the agent's own error is never replaced");
  const after = JSON.parse(((await raw(`select last_report from hash_sync where plant_id = $1`, [plantId])) as { last_report: string }[])[0]!.last_report) as { cardsPhase: { expired?: boolean } };
  assert.notEqual(after.cardsPhase.expired, true, "and the stale mark is not set, since nothing was written");
});
