// the owner 14.12.2026 (1003654/1/1/1/1/1 and 1003649/1/1/1-3: "אני יודע בוודאות שפקעות אלה בממתין למשלוח כבר נשלחו ... למה זה פוספס?"): the check
// of the notes waiting to ship against Hashavshevet ran only when someone opened the day plan (8 s wait), and a failed try counted as a
// check for a whole hour. Between 3.12 and 8.12 no note was marked, and jobs that had left stayed "ממתין למשלוח".
// Now the server asks the Hashavshevet agent itself once an hour in work hours, a failed answer is asked again after 10 minutes, and the
// page retries 10 minutes after a failure. A note on a truck for today or a later day is not marked, even when charged (14.12: Custr's
// export notes were charged before the truck left, and the check took them off the truck that was on its way).
// The agent is faked here (/next, /answer), as in hash-customer-sync.test.ts. Nothing is written to Hashavshevet: the check only reads,
// and the answer only marks notes in GOLD FLOW.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { hashDocNumber } from "@/lib/mes/hashavshevet";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();
const TOMORROW = addDaysYmd(DAY, 1);
const YESTERDAY = addDaysYmd(DAY, -1);
/** a time of DAY in Israel (winter UTC+2, summer UTC+3: 08:00Z is 10:00 or 11:00, 00:00Z is 02:00 or 03:00) */
const at = (utc: string) => Date.parse(`${DAY}T${utc}:00Z`);

async function plant(name: string) {
  const uid = `nha-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId;
  const { token } = must(await api.createHashToken());
  return { uid, plantId, token };
}

const usedJobNos = new Set<string>();
let seq = 0;
function freshJobNo(): string {
  let no: string;
  do no = String(760000 + Math.floor(Math.random() * 20000) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
/** a packed job on one pallet, and an issued note for all of it; woId = the pallet waiting at shipping (marking the note delivered closes it) */
async function issuedNote(customer: string, qty = 100) {
  const jobNo = freshJobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `NHA-${jobNo}`, description: "קופסה", qty, gross: qty, dueDate: TOMORROW } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const { destWoNo } = must(await createPallet({ woId, qty, print: false } as never)) as { destWoNo: string };
  const palletId = ((await raw(`select id from work_orders where wo_no = $1 and plant_id = $2`, [destWoNo, plantId]))[0] as any).id as string;
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const docNo = ((await raw(`select doc_no from deliveries where id = $1`, [id]))[0] as any).doc_no as string;
  return { id, woId: palletId, docNo, qty };
}
const note = async (id: string) =>
  (await raw(`select status, pod_name, pod_method, shipped_by_name from deliveries where id = $1`, [id]))[0] as any;
/** the note on a truck plan for that day */
async function onTruck(plantId: string, noteId: string, day: string) {
  const device = `dev-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into driver_devices (id, plant_id, name, created_by) values ($1, $2, 'משאית', 'x')`, [device, plantId]);
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4)`, [plantId, day, noteId, device]);
}
const truckDays = async (noteId: string) =>
  ((await raw(`select day::text as day from truck_assignments where delivery_id = $1 order by day`, [noteId])) as { day: string }[]).map((r) => r.day);
const woStatus = async (id: string) => ((await raw(`select status from work_orders where id = $1`, [id]))[0] as any).status as string;
const lastCheck = async (plantId: string) =>
  (await raw(`select checked, marked, error, at > now() - interval '1 minute' as recent from note_hash_checks where plant_id = $1`, [plantId]))[0] as
    | { checked: number; marked: number; error: string; recent: boolean }
    | undefined;

/** what the agent returns for "docs" (public/hashavshevet/hash-query.ps1): the notes and their lines; invoiced on a line = how much was charged */
function docsAnswer(rows: { docNo: string; qty: number; invoiced: number; cancelled?: boolean }[]) {
  return {
    docs: rows.map((r, i) => ({ id: 50000 + i, type: 4, typeName: "תעודת משלוח", number: hashDocNumber(r.docNo), date: `${DAY}T00:00:00`, accountKey: "10001", accountName: "לקוח", total: r.qty, net: r.qty, cancelled: r.cancelled ? 1 : 0 })),
    lines: rows.map((r, i) => ({ id: 70000 + i, docId: 50000 + i, line: 1, itemKey: "ITEM", itemName: "קופסה", qty: r.qty, price: 1, total: r.qty, invoiced: r.invoiced })),
  };
}

/** the fake Hashavshevet agent, with Date.now moved to the given time of DAY. The relay gets the hooks the agent's address gives it */
async function agentOf(token: string) {
  const { handleHashQuery } = await import("@/lib/mes/hash-query.server");
  const { relayHooks } = await import("@/lib/mes/hash-query-hooks.server");
  const call = async (action: string, body: unknown) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action, relayHooks);
    return (await res.json()) as Record<string, any>;
  };
  /** the notes check the server added to this poll, if any */
  const notesRequest = async (utc: string) => {
    Date.now = () => at(utc);
    const next = await call("next", {});
    const docs = (next.requests as { id: string; agent: number; params: Record<string, unknown> }[]).filter((r) => r.params.kind === "docs");
    assert.ok(docs.length <= 1, "one notes check at a time");
    return docs[0];
  };
  return { call, notesRequest };
}

async function withServerCheck(fn: () => Promise<void>) {
  const { useHashStore } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const realNow = Date.now;
  const prev = process.env.HASH_NOTES_CHECK;
  process.env.HASH_NOTES_CHECK = "on";
  try {
    await fn();
  } finally {
    Date.now = realNow;
    if (prev === undefined) delete process.env.HASH_NOTES_CHECK;
    else process.env.HASH_NOTES_CHECK = prev;
  }
}

test("server: once an hour in work hours the server asks the Hashavshevet agent for the notes since the oldest waiting one, and the answer marks the charged notes delivered and closes their jobs, with nobody opening the day plan", async () => {
  await withServerCheck(async () => {
    const { SYSTEM_NOTES_NAME } = await import("@/lib/mes/note-hash-check.server");
    const p = await plant("מפעל בדיקת תעודות בשרת");
    const paid = await issuedNote("לקוח שחויב");
    const half = await issuedNote("לקוח שחויב בחלק", 200);
    const open = await issuedNote("לקוח שעוד לא חויב");
    const cancelled = await issuedNote("לקוח שהחשבונית שלו בוטלה");
    const agent = await agentOf(p.token);

    assert.equal(await agent.notesRequest("00:00"), undefined, "not at night");
    const req = await agent.notesRequest("08:00");
    assert.ok(req, "in work hours the server asks by itself");
    assert.equal(req!.agent, 0, "all customers, not one agent's");
    const issuedFrom = ((await raw(`select min(issued_at::date)::text as d from deliveries where plant_id = $1`, [p.plantId]))[0] as any).d as string;
    assert.deepEqual(req!.params, { kind: "docs", group: "notes", from: issuedFrom, to: DAY, key: "" }, "the same question as the day plan's check");

    const data = docsAnswer([
      { docNo: paid.docNo, qty: paid.qty, invoiced: paid.qty },
      { docNo: half.docNo, qty: half.qty, invoiced: 50 },
      { docNo: open.docNo, qty: open.qty, invoiced: 0 },
      { docNo: cancelled.docNo, qty: cancelled.qty, invoiced: cancelled.qty, cancelled: true },
    ]);
    assert.equal((await agent.call("answer", { id: req!.id, ok: true, data, ms: 40 })).ok, true);

    for (const n of [paid, half]) {
      const row = await note(n.id);
      assert.deepEqual([row.status, row.pod_method, row.pod_name, row.shipped_by_name], ["shipped", "hash", "סומנה כנמסרה · סופק לפי חשבשבת", SYSTEM_NOTES_NAME], `${docLabel(n.docNo)} charged in Hashavshevet: delivered`);
      assert.equal(await woStatus(n.woId), "done", "its job left shipping");
      // the clock is moved in this test (and PGlite's now() follows Date.now), so the row is found by its action, not as the latest one:
      // at 08:12 UTC the "08:00" mark was older than the note's real issue row
      const ev = (await raw(`select user_name from delivery_events where delivery_id = $1 and action = 'ship'`, [n.id])) as { user_name: string }[];
      assert.deepEqual(ev.map((e) => e.user_name), [SYSTEM_NOTES_NAME], "the note's log says who marked it, once");
    }
    for (const n of [open, cancelled]) {
      assert.equal((await note(n.id)).status, "issued", `${docLabel(n.docNo)}: not charged (or the invoice is cancelled), still waiting`);
      assert.equal(await woStatus(n.woId), "released");
    }
    assert.deepEqual(await lastCheck(p.plantId), { checked: 4, marked: 2, error: "", recent: true }, "the day plan shows the server's check");

    assert.equal(await agent.notesRequest("08:30"), undefined, "once an hour");
    // the day plan opened now does not ask again: the server checked a moment ago
    Date.now = () => at("08:31");
    const page = must(await api.checkNotesInHash({ force: false } as never)) as { asked: boolean; checked: number };
    assert.deepEqual([page.asked, page.checked], [false, 4]);
  });
});

test("server: an error answer from Hashavshevet is asked again after 10 minutes, not after an hour; no waiting note, no question", async () => {
  await withServerCheck(async () => {
    const p = await plant("מפעל בדיקת תעודות שנכשלה");
    const agent = await agentOf(p.token);
    assert.equal(await agent.notesRequest("08:00"), undefined, "no note waits: nothing to ask");
    const n = await issuedNote("לקוח אחרי תקלה");
    assert.equal(await agent.notesRequest("08:20"), undefined, "the empty check also counts for the hour");

    const req = await agent.notesRequest("09:01");
    assert.ok(req, "an hour later, with a note waiting");
    assert.equal((await agent.call("answer", { id: req!.id, ok: false, error: "Timeout expired" })).ok, true);
    assert.equal((await note(n.id)).status, "issued");
    assert.equal(await lastCheck(p.plantId), undefined, "a failed server check is not recorded as a check");
    assert.equal(await agent.notesRequest("09:05"), undefined);

    const again = await agent.notesRequest("09:12");
    assert.ok(again, "asked again 10 minutes after the error");
    assert.equal((await agent.call("answer", { id: again!.id, ok: true, data: docsAnswer([{ docNo: n.docNo, qty: n.qty, invoiced: n.qty }]) })).ok, true);
    assert.equal((await note(n.id)).status, "shipped");
  });
});

test("day plan: a failed check (agent not connected, no answer) is retried 10 minutes later instead of blocking the check for an hour; a good check still holds an hour", async () => {
  const { useHashStore } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const p = await plant("מפעל בדיקת תעודות מהמסך");
  await issuedNote("לקוח מהמסך");
  const check = async () => must(await api.checkNotesInHash({ force: false } as never)) as { asked: boolean; error: string };
  // the agent never called in: the check fails at once and says so
  assert.match((await check()).error, /לא מחובר/);
  const first = await lastCheck(p.plantId);
  assert.deepEqual([first?.error, first?.recent], ["הסוכן בשרת חשבשבת לא מחובר", true]);

  // 5 minutes after the failure: still the same answer, no new try
  await raw(`update note_hash_checks set at = now() - interval '5 minutes' where plant_id = $1`, [p.plantId]);
  await check();
  assert.equal((await lastCheck(p.plantId))?.recent, false, "within 10 minutes of a failure: not tried again");

  // 11 minutes after the failure: tried again (before 14.12 this waited a full hour)
  await raw(`update note_hash_checks set at = now() - interval '11 minutes' where plant_id = $1`, [p.plantId]);
  await check();
  assert.equal((await lastCheck(p.plantId))?.recent, true, "a failure 11 minutes ago is tried again");

  // a good check 11 minutes ago still counts for the hour
  await raw(`update note_hash_checks set at = now() - interval '11 minutes', error = '', checked = 1 where plant_id = $1`, [p.plantId]);
  const held = await check();
  assert.deepEqual([held.asked, held.error], [false, ""]);
  assert.equal((await lastCheck(p.plantId))?.recent, false, "a good check holds for an hour, as before");
});

test("a charged note on a truck for today or a later day is not marked delivered (the truck may still be on its way); a truck day that has passed does not hold it", async () => {
  await withServerCheck(async () => {
    const p = await plant("מפעל תעודות על משאית");
    const today = await issuedNote("לקוח ייצוא, משאית היום");
    const later = await issuedNote("לקוח, משאית מחר");
    const before = await issuedNote("לקוח, משאית אתמול");
    await onTruck(p.plantId, today.id, DAY);
    await onTruck(p.plantId, later.id, TOMORROW);
    await onTruck(p.plantId, before.id, YESTERDAY);
    const agent = await agentOf(p.token);
    const req = await agent.notesRequest("08:00");
    assert.ok(req);
    const data = docsAnswer([today, later, before].map((n) => ({ docNo: n.docNo, qty: n.qty, invoiced: n.qty })));
    assert.equal((await agent.call("answer", { id: req!.id, ok: true, data })).ok, true);

    assert.equal((await note(today.id)).status, "issued", "on today's truck: not marked, even though charged");
    assert.deepEqual(await truckDays(today.id), [DAY], "and it stays on the truck");
    assert.equal(await woStatus(today.woId), "released");
    assert.equal((await note(later.id)).status, "issued", "on tomorrow's truck: not marked");
    assert.equal((await note(before.id)).status, "shipped", "yesterday's truck has passed: charged = delivered");
    assert.equal(await woStatus(before.woId), "done");
    assert.deepEqual(await lastCheck(p.plantId), { checked: 3, marked: 1, error: "", recent: true });

    // the day plan's check (the button) asks the agent the same question, and says which charged notes were left on a truck
    Date.now = () => at("08:05");
    const pending = api.checkNotesInHash({ force: true } as never);
    let answered = false;
    for (let i = 0; i < 120 && !answered; i++) {
      await new Promise((r) => setTimeout(r, 25));
      const next = await agent.call("next", {});
      const docs = (next.requests as { id: string; params: Record<string, unknown> }[]).find((r) => r.params.kind === "docs");
      if (docs) {
        await agent.call("answer", { id: docs.id, ok: true, data });
        answered = true;
      }
    }
    assert.ok(answered, "the day plan asked the agent");
    const page = must(await pending) as { marked: string[]; onTruck: string[]; skipped: string[] };
    assert.deepEqual(page.marked, []);
    assert.deepEqual([...page.onTruck].sort(), [docLabel(today.docNo), docLabel(later.docNo)].sort(), "the day plan lists the notes left on a truck");
    assert.deepEqual(page.skipped, []);
    assert.equal((await note(today.id)).status, "issued");
  });
});

test("the agent's address gives the relay the hooks: without them the server's own check would ask Hashavshevet every hour and mark nothing", () => {
  // the relay can't import the marking itself (it reaches dispatch.server, which comes back to the relay: hash-bell.test "no import in a cycle")
  const route = readFileSync("src/routes/api/hash-query/$.ts", "utf8");
  assert.match(route, /import \{ relayHooks \} from "@\/lib\/mes\/hash-query-hooks\.server"/);
  assert.match(route, /handleHashQuery\(request, [^\n]*, relayHooks\)/);
});
