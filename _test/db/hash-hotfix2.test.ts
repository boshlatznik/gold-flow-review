// תיקון חירום 2 לחשבשבת (23.11), צד האתר: יומן Masofon2 שאומר "קובץ לא קיים" / "מפתח פריט לא מופיע" / "פטור ממעמ" נשמר על התעודה
// בטקסט האמיתי, ו"קובץ PRM חסר" פותח משימה אחת למשרד (לא בכל ריצה). הפריסה ברמת הבית: hash-layout.test.ts. הסוכן: hash-hotfix2-agent.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync, MISSING_PRM_TITLE } from "@/lib/mes/hash-sync.server";
import { masofonFindings, missingPrm } from "@/lib/mes/rules/masofon-err";
import { cleanDiag } from "@/lib/mes/rules/hash-diag";
import { israelYmd } from "@/lib/mes/rules/dates";
// שלב כרטיסי הפריט האוטומטי כבוי מאז CTO 25.11 (hash-missing-item.test.ts); הבדיקות כאן בודקות אותו כשהוא דולק
process.env.HASH_ITEM_CARDS_AUTO = "1";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

// הטקסטים כפי שהם ביומני Err של Masofon2 בשרת (23.11)
const ITEMIN_ERR = "OT2016 -2 \\main_server\\hash\\rep\\goldflow\\itemin.dat \\main_server\\hash\\rep\\goldflow\\itemin.prm\nItemin.prm קובץ לא קיים\n";
const HESHIN_ERR = "Heshin.prm   קובץ לא קיים";
const IMOVEIN_ERR = "מפתח פריט לא מופיע בבסיס הנתונים\nBXYESH006/001/002\nפטור ממעמ חייב להיות 1 או 0 בלבד";

test("Masofon2 log: 'file does not exist', 'item key not in the database' and 'VAT exempt must be 1 or 0' are each recognised, with the real lines, whatever the spacing", () => {
  const a = masofonFindings(ITEMIN_ERR);
  assert.deepEqual(a.missingFile, ["Itemin.prm קובץ לא קיים"]);
  assert.equal(missingPrm(a), true);
  assert.equal(missingPrm(masofonFindings(HESHIN_ERR)), true);
  // the step the line came from: an empty heshin step is not an imovein failure
  assert.deepEqual([a.missingFileBy.itemin.length, a.missingFileBy.heshin.length, a.missingFileBy.imovein.length], [1, 0, 0]);
  assert.equal(masofonFindings(HESHIN_ERR).missingFileBy.heshin.length, 1);
  assert.equal(masofonFindings("Imovein.prm קובץ לא קיים").missingFileBy.imovein.length, 1);
  const c = masofonFindings(IMOVEIN_ERR);
  assert.deepEqual([c.missingFile.length, c.missingItem.length, c.vatFlag.length], [0, 1, 1]);
  assert.equal(missingPrm(c), false);
  assert.deepEqual(masofonFindings("Stock100 מטבע"), { missingFile: [], missingFileBy: { heshin: [], itemin: [], imovein: [], other: [] }, missingItem: [], vatFlag: [] });
  assert.deepEqual(masofonFindings(null), { missingFile: [], missingFileBy: { heshin: [], itemin: [], imovein: [], other: [] }, missingItem: [], vatFlag: [] });
});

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
const row = async (id: string) => (await raw(`select hash_sent_at, hash_status, hash_error from deliveries where id = $1`, [id]))[0] as { hash_sent_at: string | null; hash_status: string; hash_error: string };

test("a note whose Masofon2 log says the PRM file does not exist is failed with the real text, and the log is on the note", async () => {
  const { call, plantId } = await plant();
  const a = await issuedNote(plantId, "לקוח PRM", { code: "PRM-1", description: "קופסה" });
  const files = await call("files", { ids: [a.id], items: ["PRM-1"] });
  await call("report", { batch: files.batch, errLog: ITEMIN_ERR, results: [{ id: a.id, error: "לא נמצאה בחשבשבת אחרי הקליטה" }] });
  const failed = await row(a.id);
  assert.equal(failed.hash_status, "failed");
  assert.match(failed.hash_error, /קובץ לא קיים \(PRM\)/);
  assert.match(failed.hash_error, /Itemin\.prm קובץ לא קיים/);
  // a missing item key and a wrong VAT flag are named too
  const b = await issuedNote(plantId, "לקוח PRM", { code: "PRM-2", description: "קופסה" });
  const filesB = await call("files", { ids: [b.id], items: ["PRM-2"] });
  await call("report", { batch: filesB.batch, errLog: IMOVEIN_ERR, results: [{ id: b.id, error: "לא נמצאה בחשבשבת אחרי הקליטה" }] });
  assert.match((await row(b.id)).hash_error, /מפתח פריט לא מופיע בבסיס הנתונים/);
});

test("a missing-PRM alert opens exactly one task for the office, however many runs report it; closing it allows the next one", async () => {
  const { call, plantId } = await plant();
  const count = async () => Number(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and title = $2 and status <> 'done'`, [plantId, MISSING_PRM_TITLE])) as { n: number }[])[0]!.n);
  const first = await call("error", { error: "קובץ PRM חסר: Itemin.prm קובץ לא קיים", kind: "missing-prm" });
  assert.equal(first.raised, true);
  const again = await call("error", { error: "קובץ PRM חסר: Itemin.prm קובץ לא קיים", kind: "missing-prm" });
  assert.equal(again.raised, false);
  assert.equal(await count(), 1);
  const task = ((await raw(`select assignee_role, description from tasks where plant_id = $1 and title = $2`, [plantId, MISSING_PRM_TITLE])) as { assignee_role: string; description: string }[])[0]!;
  assert.equal(task.assignee_role, "admin");
  assert.match(task.description, /HESHIN\.PRM, ITEMIN\.PRM ו־IMOVEIN\.PRM/);
  // an ordinary agent error is not an alert
  assert.equal((await call("error", { error: "שגיאה אחרת" })).raised, false);
  assert.equal(await count(), 1);
  // the last error is shown on the screen
  assert.match(((await raw(`select last_error from hash_sync where plant_id = $1`, [plantId])) as { last_error: string }[])[0]!.last_error, /^שגיאה אחרת/);
  await raw(`update tasks set status = 'done' where plant_id = $1 and title = $2`, [plantId, MISSING_PRM_TITLE]);
  assert.equal((await call("error", { error: "שוב", kind: "missing-prm" })).raised, true);
  assert.equal(await count(), 1);
});

test("only 'file does not exist' opens the missing-PRM task: a log that only says the item key is missing (or the VAT flag) never does, from a report or from the agent's error", async () => {
  const { call, plantId } = await plant();
  const count = async () => Number(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and title = $2`, [plantId, MISSING_PRM_TITLE])) as { n: number }[])[0]!.n);
  const a = await issuedNote(plantId, "לקוח מפתח", { code: "KEY-1", description: "קופסה" });
  const files = await call("files", { ids: [a.id], items: ["KEY-1"] });
  await call("report", { batch: files.batch, errLog: IMOVEIN_ERR, results: [{ id: a.id, error: "לא נמצאה בחשבשבת אחרי הקליטה" }] });
  assert.match((await row(a.id)).hash_error, /מפתח פריט לא מופיע בבסיס הנתונים/);
  assert.equal(await count(), 0, "a failed note with a missing item key is not a missing PRM");
  // an agent error without the missing-prm kind (the agent sends that kind only for 'קובץ לא קיים')
  await call("error", { error: "מפתח פריט לא מופיע בבסיס הנתונים" });
  assert.equal(await count(), 0);
  // the Itemin.prm log: exactly one
  await call("error", { error: `קובץ PRM חסר: ${masofonFindings(ITEMIN_ERR).missingFile[0]}`, kind: "missing-prm" });
  await call("error", { error: "קובץ PRM חסר: Heshin.prm קובץ לא קיים", kind: "missing-prm" });
  assert.equal(await count(), 1);
  assert.equal(MISSING_PRM_TITLE.includes("נעצרה"), false, "the import still runs: the title does not say it stopped");
});

test("diagnostics from the agent (folder listing, run file, full Err files) are kept with the report, shown to the admin only, with credential lines hidden and sizes capped", async () => {
  const { call } = await plant();
  const diag = {
    at: "2026-11-23T10:00:00",
    computer: "MAIN_SERVER",
    importDir: "C:\\hash\\rep\\goldflow",
    importShare: "\\\\main_server\\hash\\rep\\goldflow",
    dir: [{ name: "ITEMIN.PRM", size: 3214, mtime: "2026-11-23T09:59:00" }, { name: "HESHIN.PRM", size: 3000, mtime: "2026-11-23T09:59:00" }],
    share: [{ name: "IMOVEIN.PRM", size: 100, mtime: "2026-11-23T09:59:00" }],
    bat: [{ path: "C:\\Hash7\\goldflow.bat", mtime: "2026-11-01T08:00:00", text: "Masofon2 -2 \\\\main_server\\hash\\rep\\goldflow\\itemin.dat \\\\main_server\\hash\\rep\\goldflow\\itemin.prm\nset PASSWORD=hunter2\nuser -p secret99" }],
    err: [{ name: "goldflow.bat.err", mtime: "2026-11-23T09:59:30", text: ITEMIN_ERR + "x".repeat(20000) }],
    extra: "dropped",
  };
  await call("report", { batch: "b1", results: [], diag });
  const status = must(await api.hashSyncStatus());
  const kept = status.lastReport!.diag!;
  assert.equal(kept.dir[0]!.name, "ITEMIN.PRM");
  assert.equal(kept.bat[0]!.text.includes("hunter2"), false);
  assert.equal(kept.bat[0]!.text.includes("secret99"), false);
  assert.match(kept.bat[0]!.text, /Masofon2 -2 .*itemin\.prm/);
  assert.equal(kept.err[0]!.text.length <= 6000, true);
  assert.match(kept.err[0]!.text, /Itemin\.prm קובץ לא קיים/);
  assert.equal("extra" in kept, false);
  // an error call with a diag keeps the last report and replaces only the diag
  await call("error", { error: "x", diag: { ...diag, computer: "SECOND" } });
  const again = must(await api.hashSyncStatus());
  assert.equal(again.lastReport!.diag!.computer, "SECOND");
  assert.equal(again.lastReport!.batch, "b1");
  assert.equal(cleanDiag("nope"), null);
});

test("a note whose item cards are already in Hashavshevet is not held behind another note's missing card: it goes now, the other waits (with its reason on the note screen) and its card goes out on the next run", async () => {
  const { call, plantId } = await plant();
  const needs = await issuedNote(plantId, "לקוח כרטיס חדש", { code: "NEWCARD-1", description: "מגש חדש" });
  const ready = await issuedNote(plantId, "לקוח י", { code: "OLD-1", description: "קופסה ישנה" });
  const have = ["OLD-1"];
  const first = await call("files", { ids: [needs.id, ready.id], items: have, cardsFirst: true });
  assert.equal(first.phase, "notes", "no cards batch while a note without a new card can go");
  assert.deepEqual(first.notes.map((n: { id: string }) => n.id), [ready.id]);
  assert.deepEqual(first.newItems, []);
  assert.ok((await row(ready.id)).hash_sent_at, "the ready note is marked sent");
  const waiting = await row(needs.id);
  assert.equal(waiting.hash_sent_at, null, "the other one is not sent");
  const guard = ((await raw(`select hash_guard from deliveries where id = $1`, [needs.id])) as { hash_guard: string }[])[0]!.hash_guard;
  assert.match(guard, /ממתינה לכרטיס פריט בחשבשבת: NEWCARD-1/);
  const readyGuard = ((await raw(`select hash_guard from deliveries where id = $1`, [ready.id])) as { hash_guard: string }[])[0]!.hash_guard;
  assert.doesNotMatch(readyGuard, /ממתינה/);
  // the next run: only the waiting note is left, and now its card goes out alone
  const second = await call("files", { ids: [needs.id], items: have, cardsFirst: true });
  assert.equal(second.phase, "cards");
  assert.deepEqual(second.newItems, ["NEWCARD-1"]);
  assert.match(((await raw(`select hash_guard from deliveries where id = $1`, [needs.id])) as { hash_guard: string }[])[0]!.hash_guard, /כרטיסי הפריט נשלחים לקליטה לפני התעודות/);
  // and when every pending note needs a card (nobody can go), it is the cards batch as before
  const also = await issuedNote(plantId, "עוד לקוח", { code: "NEWCARD-2", description: "מגש" });
  const both = await call("files", { ids: [needs.id, also.id], items: have, cardsFirst: true });
  assert.equal(both.phase, "cards");
  assert.deepEqual([...both.newItems].sort(), ["NEWCARD-1", "NEWCARD-2"]);
  // the card arrived: the note goes
  const third = await call("files", { ids: [needs.id], items: [...have, "NEWCARD-1"], cardsFirst: true });
  assert.equal(third.phase, "notes");
  assert.deepEqual(third.notes.map((n: { id: string }) => n.id), [needs.id]);
});
