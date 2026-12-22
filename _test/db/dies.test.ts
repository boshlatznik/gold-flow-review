// מחסן מבלטים: DOT אחד לכמה לקוחות, איחוד ישן וחדש, רשימת זריקה, מונה גיליונות, וממתין למבלט.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { syncLegacyDies, syncLegacyDieUses } from "@/lib/mes/api/dies";
import { getSql } from "@/lib/db";
import { bareDot, dotKey, dotText, scrapCandidate, scrapCutoff } from "@/lib/mes/rules/dies";
import { fill } from "@/lib/i18n/t";
import { keepDieStore } from "./die-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

async function plant(name: string) {
  const uid = `di-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}
const jobNo = () => String(700000 + Math.floor(Math.random() * 99999));
async function job(customer: string, dot: string, centers = ["print", "die"]) {
  const no = jobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  if (dot) await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ die: { dot } })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers }));
  must(await api.releaseWork([woId]));
  return { no, woId, orderId };
}
async function cut(p: { plantId: string }, woId: string, through = ["kba", "bobst"]) {
  // בלי מיקום אין סיום שטאנץ (diePlaceGate)
  if (must(await api.getDieAsks(woId)).location?.missing) must(await api.answerDieLocationAtStation({ woId, place: "מדף בדיקה" }));
  for (const machine of through) {
    must(await api.startSetup({ woId, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(woId));
    must(await api.finishStep({ woId }));
  }
}

test("die rules: one key for the same number, scrap cutoff by months", () => {
  assert.equal(dotKey("Dot163005"), "163005");
  assert.equal(dotKey("DOT 163005"), "163005");
  assert.equal(dotKey("MY135788B"), "MY135788B");
  // כתיבים של אותו מבלט: מקף, כוכבית, אפסים מובילים, טקסט אחרי המספר
  for (const [x, y] of [["57-646", "57646"], ["0570", "570"], ["0006", "6"], ["DOT137159*", "DOT137159"], ["DOT109*290", "dot109290"], ["140127גש", "140127"], ["126504 מבלט קיים קטן", "126504"], ["DOT111688 - ללא ידית", "Dot111688"], ["85-809", "DOT85809"]]) {
    assert.equal(dotKey(x), dotKey(y), `${x} = ${y}`);
  }
  assert.equal(dotKey("1264-32B"), "126432B");
  assert.equal(dotKey("צט171986"), "צט171986", "starts in Hebrew: kept");
  assert.notEqual(dotKey("82741C"), dotKey("82741"));
  assert.equal(scrapCutoff(18, new Date("2026-10-08T00:00:00Z")), "2025-04-08");
  assert.ok(scrapCandidate({ status: "stock", lastUsed: "2025-01-01", noHistory: false }, 18, new Date("2026-10-08T00:00:00Z")));
  assert.ok(!scrapCandidate({ status: "stock", lastUsed: "2025-01-01", noHistory: true }, 18, new Date("2026-10-08T00:00:00Z")), "no history is not thrown by itself");
  assert.ok(!scrapCandidate({ status: "scrapped", lastUsed: "2020-01-01", noHistory: false }, 6));
});

test("one DOT cuts for two customers: one record, both jobs linked, last customer is the latest", async () => {
  const p = await plant("מפעל מבלט משותף");
  const a = await job("לקוח א", "Dot163005");
  const b = await job("לקוח ב", "DOT163005");
  await cut(p, a.woId);
  await cut(p, b.woId);
  await raw(`update runs set finished_at = '2026-09-01T10:00:00Z' where work_order_id = $1`, [a.woId]);
  const rows = must(await api.listDies({ q: "163005" })).rows;
  assert.equal(rows.length, 1, "one record for the physical die");
  assert.equal(rows[0]!.jobs, 2);
  assert.equal(rows[0]!.lastCustomer, "לקוח ב");
  assert.equal(rows[0]!.noHistory, true, "nothing from the old system yet");
  const detail = must(await api.dieDetail(rows[0]!.id));
  assert.deepEqual(detail.cutJobs.map((j) => j.woNo).sort(), [a.no, b.no].sort());
  assert.ok(detail.sheets >= 2000, "sheets counted at the die");
});

test("old and new are one die by number; last use is the later date of the two", async () => {
  const p = await plant("מפעל ישן וחדש");
  const a = await job("לקוח חדש", "Dot170001");
  await cut(p, a.woId);
  await raw(`update runs set finished_at = '2025-03-01T10:00:00Z' where work_order_id = $1`, [a.woId]);
  const sql = await getSql();
  // בישנה: שימוש אחרון מאוחר יותר
  await syncLegacyDies(sql, p.plantId, [{ Dot: "DOT170001", Jobs: 7, FirstUsed: "2019-05-01", LastUsed: "2026-02-10", LastCustomer: "לקוח ישן", Sheets: 40000, Strip: "true" }]);
  let row = must(await api.listDies({ q: "170001" })).rows[0]!;
  assert.deepEqual([row.lastUsed, row.lastCustomer, row.jobs, row.noHistory, row.strip, row.arrivedOn], ["2026-02-10", "לקוח ישן", 8, false, "כן", "2019-05-01"]);
  // בחדשה מאוחר יותר
  await raw(`update runs set finished_at = '2026-08-20T10:00:00Z' where work_order_id = $1`, [a.woId]);
  row = must(await api.listDies({ q: "170001" })).rows[0]!;
  assert.deepEqual([row.lastUsed, row.lastCustomer], ["2026-08-20", "לקוח חדש"]);
  assert.equal(must(await api.listDies({})).rows.filter((r) => r.dot.endsWith("170001")).length, 1);
});

test("scrap list narrows from 18 to 6 months, oldest first; scrapping keeps history and a scrapped die needs an explicit return", async () => {
  await plant("מפעל זריקה");
  const sql = await getSql();
  const member = (await raw(`select plant_id from members order by created_at desc limit 1`))[0] as any;
  const plantId = member.plant_id;
  const ago = (months: number) => {
    const d = new Date();
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.toISOString().slice(0, 10);
  };
  await syncLegacyDies(sql, plantId, [
    { Dot: "OLD-20", Jobs: 3, LastUsed: ago(20), LastCustomer: "א" },
    { Dot: "OLD-8", Jobs: 2, LastUsed: ago(8), LastCustomer: "ב" },
    { Dot: "OLD-30", Jobs: 1, LastUsed: ago(30), LastCustomer: "ג" },
    { Dot: "FRESH-1", Jobs: 1, LastUsed: ago(1), LastCustomer: "ד" },
  ]);
  const at18 = must(await api.scrapList(18));
  assert.deepEqual(at18.rows.map((r) => r.dot), ["OLD-30", "OLD-20"], "default 18 months, oldest first");
  const at6 = must(await api.scrapList(6));
  assert.deepEqual(at6.rows.map((r) => r.dot), ["OLD-30", "OLD-20", "OLD-8"]);
  assert.equal(must(await api.scrapList(5)).months, 18, "only 6/12/18/24");
  const old30 = at6.rows[0]!;
  assert.equal(must(await api.scrapDies({ ids: [old30.id], note: "" })), 1);
  const after = must(await api.listDies({ q: "OLD-30" })).rows[0]!;
  assert.equal(after.status, "scrapped");
  // לא נגרע מרשימת הזריקה — נשאר בה, מסומן "נזרק"; סימון חוזר לא משנה דבר
  const marked = must(await api.scrapList(6)).rows.find((r) => r.dot === "OLD-30");
  assert.equal(marked?.status, "scrapped", "stays in the list, marked as scrapped");
  assert.equal(must(await api.scrapDies({ ids: [old30.id], note: "" })), 0);
  fails(await api.saveDie({ id: old30.id, status: "stock", location: "", strip: "", arrivedOn: "", note: "" }), /החזרה מזריקה/);
  must(await api.restoreDie({ id: old30.id, note: "נמצא בשימוש" }));
  const detail = must(await api.dieDetail(old30.id));
  assert.equal(detail.status, "stock");
  assert.deepEqual(detail.events.map((e) => e.kind).slice(0, 2), ["restore", "scrap"], "history kept");
});

test("sheet counter: over the limit the die is marked for a knife check, not for scrapping; renewal restarts the count", async () => {
  const p = await plant("מפעל סכינים");
  must(await api.setDieSheetLimit(1500));
  const a = await job("לקוח", "KN-1");
  const b = await job("לקוח", "KN-1");
  await cut(p, a.woId);
  let row = must(await api.listDies({ q: "KN-1" })).rows[0]!;
  assert.deepEqual([row.sheets, row.needsKnives], [1000, false]);
  await cut(p, b.woId);
  row = must(await api.listDies({ q: "KN-1" })).rows[0]!;
  assert.deepEqual([row.sheets, row.needsKnives, row.status], [2000, true, "stock"]);
  assert.ok(!must(await api.scrapList(6)).rows.some((r) => r.id === row.id), "not a scrap candidate");
  must(await api.renewKnives(row.id));
  row = must(await api.listDies({ q: "KN-1" })).rows[0]!;
  assert.deepEqual([row.sheets, row.sheetsSinceKnives, row.needsKnives], [2000, 0, false]);
});

test("a printed job with no die in stock and no order stops at the die as waiting; order, arrival, then it cuts", async () => {
  const p = await plant("מפעל ממתין למבלט");
  await keepDieStore(p.plantId);
  const w = await job("לקוח", "");
  must(await api.startSetup({ woId: w.woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(w.woId));
  must(await api.finishStep({ woId: w.woId }));
  // הודפסה, ואין מבלט — ברשימת ההמתנה, ובשטאנץ לא מתחילים
  let waiting = must(await api.waitingForDie());
  assert.deepEqual(waiting.map((x) => [x.woNo, x.state]), [[w.no, "waiting"]]);
  fails(await api.startSetup({ woId: w.woId, machineId: `${p.plantId}-bobst` }), /ממתין למבלט/);
  // הזמנה: עדיין לא חותכים, אבל זה כבר "הוזמן"
  const ordered = must(await api.orderDie({ woId: w.woId, dot: "NEW-55", note: "" }));
  waiting = must(await api.waitingForDie());
  assert.deepEqual(waiting.map((x) => [x.woNo, x.state, x.dot]), [[w.no, "ordered", "NEW-55"]]);
  // הגיע: במלאי, ותאריך הגעה נרשם
  must(await api.saveDie({ id: ordered.dieId, status: "stock", location: "מדף 3", strip: "לא", arrivedOn: "", note: "" }));
  assert.equal(must(await api.waitingForDie()).length, 0);
  must(await api.startSetup({ woId: w.woId, machineId: `${p.plantId}-bobst` }));
  assert.equal(must(await api.listDies({ q: "NEW-55" })).rows[0]!.status, "machine", "on the machine while cutting");
  must(await api.startRun(w.woId));
  must(await api.finishStep({ woId: w.woId }));
  const row = must(await api.listDies({ q: "NEW-55" })).rows[0]!;
  assert.deepEqual([row.status, row.jobs, row.sheets], ["stock", 1, 1000]);
  assert.ok(row.arrivedOn, "arrival date set when it came in");

  // הזמנה שנשכחה: פקע שהודפסה ועוד לא בשטאנץ (יש תחנה באמצע) — באותה רשימה; קישור DOT קיים פותר
  const f = await job("לקוח", "", ["print", "foil", "die"]);
  must(await api.startSetup({ woId: f.woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(f.woId));
  must(await api.finishStep({ woId: f.woId }));
  waiting = must(await api.waitingForDie());
  assert.deepEqual(waiting.map((x) => [x.woNo, x.atDie]), [[f.no, false]]);
  fails(await api.linkDie({ woId: f.woId, dot: "NOPE-1" }), /לא נמצא במחסן/);
  must(await api.linkDie({ woId: f.woId, dot: "new-55" }));
  assert.equal(must(await api.waitingForDie()).length, 0);
});

test("history only from the old system (no jobs): every DOT enters the die list and the scrap list by its last use", async () => {
  const p = await plant("מפעל היסטוריית מבלטים");
  const { applyBatch } = await import("@/modules/legacy/server/sync.server");
  const before = Number(((await raw(`select count(*)::int as n from work_orders where plant_id = $1`, [p.plantId]))[0] as any).n);
  const r = await applyBatch(p.plantId, "live", {
    runId: `dies-${crypto.randomUUID()}`,
    first: true,
    last: true,
    users: [],
    catalog: [],
    pos: [],
    dies: [
      { Dot: "Dot120001", Jobs: 14, FirstUsed: "2018-03-01T00:00:00", LastUsed: "2021-06-01T00:00:00", LastCustomer: "ישן מאוד", Sheets: 90000, Strip: "true", Location: "מדף 7" },
      { Dot: "MY999", Jobs: 2, FirstUsed: "2026-01-01T00:00:00", LastUsed: "2026-09-01T00:00:00", LastCustomer: "חדש" },
    ],
  });
  assert.equal(r.dies, 2);
  const listed = must(await api.listDies({})).rows.filter((x) => ["Dot120001", "MY999"].includes(x.dot));
  assert.equal(listed.length, 2);
  assert.ok(listed.every((x) => !x.noHistory));
  assert.equal(Number(((await raw(`select count(*)::int as n from work_orders where plant_id = $1`, [p.plantId]))[0] as any).n), before, "only the list — no work orders were created");
  const scrap = must(await api.scrapList(18));
  assert.deepEqual(scrap.rows.filter((x) => ["Dot120001", "MY999"].includes(x.dot)).map((x) => [x.dot, x.lastUsed, x.jobs, x.location]), [["Dot120001", "2021-06-01", 14, "מדף 7"]]);
});

test("scrap list goes back up to 60 months: 36, 48 and 60 narrow to the oldest", async () => {
  await plant("מפעל זריקה ארוכה");
  const sql = await getSql();
  const plantId = ((await raw(`select plant_id from members order by created_at desc limit 1`))[0] as any).plant_id;
  const ago = (months: number) => {
    const d = new Date();
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.toISOString().slice(0, 10);
  };
  await syncLegacyDies(sql, plantId, [
    { Dot: "Y-30", Jobs: 1, LastUsed: ago(30) },
    { Dot: "Y-40", Jobs: 1, LastUsed: ago(40) },
    { Dot: "Y-50", Jobs: 1, LastUsed: ago(50) },
    { Dot: "Y-70", Jobs: 1, LastUsed: ago(70) },
  ]);
  const dots = async (m: number) => must(await api.scrapList(m)).rows.map((r) => r.dot).filter((d) => d.startsWith("Y-"));
  assert.deepEqual(await dots(24), ["Y-70", "Y-50", "Y-40", "Y-30"]);
  assert.deepEqual(await dots(36), ["Y-70", "Y-50", "Y-40"]);
  assert.deepEqual(await dots(48), ["Y-70", "Y-50"]);
  assert.deepEqual(await dots(60), ["Y-70"]);
  assert.equal(must(await api.scrapList(72)).months, 18, "only the listed periods");
});

test("the die window lists every job cut in it: the old system's list plus the new system, an imported job once; the count matches", async () => {
  const p = await plant("מפעל היסטוריית פקעות");
  const sql = await getSql();
  // 40 פקעות בישנה עם Dot115005 (בכמה כתיבים), אחת מהן יובאה לחדשה
  const old = Array.from({ length: 40 }, (_, i) => ({
    Dot: i % 3 === 0 ? "DOT115005" : "Dot115005",
    POID: String(150000 + i),
    CustomerName: i === 39 ? "לקוח אחרון בישנה" : "דגמ",
    CatalogID: "BOX1217",
    UsedAt: `2025-${String((i % 12) + 1).padStart(2, "0")}-15T10:00:00`,
    Qty: 2000,
  }));
  assert.equal(await syncLegacyDieUses(sql, p.plantId, old, true), 40);
  await syncLegacyDies(sql, p.plantId, [{ Dot: "Dot115005", Jobs: 40, LastUsed: "2025-12-15T10:00:00", LastCustomer: "לקוח אחרון בישנה" }]);
  // פקע שיובאה מהישנה (150005) ונחתכה כאן, ופקע חדשה
  const imported = await job("דגמ", "Dot115005");
  await raw(`update work_orders set legacy_no = '150005' where id = $1`, [imported.woId]);
  await cut(p, imported.woId);
  const fresh = await job("לקוח חדש", "dot115005");
  await cut(p, fresh.woId);
  const row = must(await api.listDies({ q: "115005" })).rows[0]!;
  assert.equal(row.jobs, 41, "40 from the old system (the imported one among them) + 1 new");
  assert.equal(row.noHistory, false);
  const detail = must(await api.dieDetail(row.id));
  assert.deepEqual([detail.oldJobs, detail.newJobs, detail.cutJobs.length], [40, 2, 41], "the imported job is listed once");
  assert.ok(detail.cutJobs.some((j) => j.source === "old" && j.woNo === "150000" && j.qty === 2000));
  assert.ok(detail.cutJobs.some((j) => j.source === "new" && j.woNo.includes("ישנה 150005")));
  // החלפה מלאה: שליחה חוזרת עם reset לא מכפילה
  await syncLegacyDieUses(sql, p.plantId, old, true);
  assert.equal(must(await api.listDies({ q: "115005" })).rows[0]!.jobs, 41);
});

test("migration 0065: two spellings of one die merge into one record — history, location and job lists kept", async () => {
  const p = await plant("מפעל כתיבים");
  const add = (dot: string, extra: Record<string, unknown>) =>
    raw(`insert into dies (id, plant_id, dot, dot_key, status, location, legacy_jobs, legacy_history, legacy_last_used) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [
      crypto.randomUUID(), p.plantId, dot, String(extra.key ?? dot), String(extra.status ?? "stock"), String(extra.location ?? ""), Number(extra.jobs ?? 0), Boolean(extra.jobs), extra.last ?? null,
    ]);
  // מצב לפני: המפתח הישן הפריד ביניהם
  await add("DOT85809", { key: "85809", jobs: 3, last: "2025-05-01" });
  await add("85-809", { key: "85-809", location: "C · ליד קומפרסור" });
  await add("0570", { key: "0570", location: "H · ליד מיכאל" });
  await add("570", { key: "570", location: "H · ליד מיכאל" });
  await add("MY135788B", { key: "MY135788B" });
  const old = (await raw(`select id from dies where plant_id = $1 and dot = '85-809'`, [p.plantId]))[0] as any;
  await raw(`insert into die_events (id, plant_id, die_id, kind, note) values ($1, $2, $3, 'location', 'מהקובץ')`, [crypto.randomUUID(), p.plantId, old.id]);
  for (const [key, poid] of [["85809", "1"], ["85-809", "2"], ["85-809", "1"]]) {
    await raw(`insert into die_legacy_uses (plant_id, dot_key, poid) values ($1, $2, $3)`, [p.plantId, key, poid]);
  }
  const sql = (await import("node:fs")).readFileSync("migrations/0065_die_key_spellings.sql", "utf8");
  // בבדיקות "@/lib/db" הוא fake-db (PGlite), עם execSql לקובץ שלם — כמו migrate.mjs: טרנזקציה אחת
  await ((await import("@/lib/db")) as unknown as { execSql: (text: string) => Promise<void> }).execSql(`begin;\n${sql}\ncommit;`);
  const rows = (await raw(`select id, dot, dot_key, location, legacy_jobs from dies where plant_id = $1 order by dot_key`, [p.plantId])) as any[];
  assert.deepEqual(rows.map((r) => [r.dot, r.dot_key, r.location]), [
    ["570", "570", "H · ליד מיכאל"],
    ["DOT85809", "85809", "C · ליד קומפרסור"],
    ["MY135788B", "MY135788B", ""],
  ]);
  const kept = rows.find((r) => r.dot === "DOT85809");
  const events = (await raw(`select kind, note from die_events where die_id = $1 order by at`, [kept.id])) as any[];
  assert.ok(events.some((e) => e.note === "מהקובץ"), "history moved to the kept record");
  assert.ok(events.some((e) => e.kind === "merged" && /85-809/.test(e.note)));
  const uses = (await raw(`select dot_key, poid from die_legacy_uses where plant_id = $1 order by poid`, [p.plantId])) as any[];
  assert.deepEqual(uses.map((u) => [u.dot_key, u.poid]), [["85809", "1"], ["85809", "2"]]);
  assert.equal(kept.legacy_jobs, 3);
  const listed = must(await api.listDies({ q: "85-809" })).rows;
  assert.deepEqual(listed.map((r) => r.dot), ["DOT85809"], "search by either spelling finds the one die");
});

test("migration 0065: the SQL key is the same as dotKey on every spelling", async () => {
  const text = (await import("node:fs")).readFileSync("migrations/0065_die_key_spellings.sql", "utf8");
  const fn = text.slice(text.indexOf("create or replace function mes_dot_key"), text.indexOf("$$;") + 3);
  await ((await import("@/lib/db")) as unknown as { execSql: (text: string) => Promise<void> }).execSql(fn);
  const samples = ["Dot163005", "DOT 163005", "dot:163005", "MY135788B", "57-646", "0570", "0006", "6", "DOT137159*", "DOT109*290", "140127גש", "126504 מבלט קיים קטן", "DOT111688 - ללא ידית", "1264-32B", "צט171986", "82741CD", "1 1789718a", "X067387-668S", "00", "", "dot", "P12345", "12/34", "DOT\"5\""];
  for (const s of samples) {
    const got = ((await raw(`select mes_dot_key($1) as k`, [s]))[0] as any).k;
    assert.equal(got, dotKey(s), `"${s}"`);
  }
  await raw(`drop function mes_dot_key(text)`);
});

test("die store: the last job's name shows (new or old list); search by customer, location or job; mark many as scrapped at once", async () => {
  const p = await plant("מפעל חיפוש מבלטים");
  const sql = await getSql();
  // חדש: פקע שנחתכה ב־SR-1 (התיאור מההזמנה)
  const a = await job("לקוח חיפוש", "SR-1");
  await cut(p, a.woId);
  // ישן: רק רשימה — המק״ט מהישנה, התיאור מהפריטים
  await raw(`insert into items (id, plant_id, item_code, description) values ($1, $2, 'OLD-77', 'קופסת שוקולד')`, [crypto.randomUUID(), p.plantId]);
  await syncLegacyDieUses(sql, p.plantId, [{ Dot: "SR-2", POID: "900001", CustomerName: "לקוח ישן", CatalogID: "OLD-77", UsedAt: "2024-03-01", Qty: 500 }], false);
  await syncLegacyDies(sql, p.plantId, [{ Dot: "SR-2", Jobs: 1, FirstUsed: "2024-03-01", LastUsed: "2024-03-01", Customer: "לקוח ישן", Sheets: 500, Strip: "", Location: "" }]);
  await raw(`insert into dies (id, plant_id, dot, dot_key, location) values ($1, $2, 'SR-3', 'SR3', 'Q · מחסן עליון'), ($3, $2, 'SR-4', 'SR4', '')`, [crypto.randomUUID(), p.plantId, crypto.randomUUID()]);
  const rows = must(await api.listDies({ q: "SR" })).rows;
  const byDot = new Map(rows.map((r) => [r.dot, r]));
  assert.deepEqual([byDot.get("SR-1")?.lastJob, byDot.get("SR-1")?.lastItem.startsWith("IT-")], ["מוצר", true]);
  assert.deepEqual([byDot.get("SR-2")?.lastItem, byDot.get("SR-2")?.lastJob], ["OLD-77", "קופסת שוקולד"]);
  assert.deepEqual(must(await api.listDies({ q: "שוקולד" })).rows.map((r) => r.dot), ["SR-2"], "by job name");
  assert.deepEqual(must(await api.listDies({ q: "לקוח חיפוש" })).rows.map((r) => r.dot), ["SR-1"], "by customer");
  assert.deepEqual(must(await api.listDies({ q: "מחסן עליון" })).rows.map((r) => r.dot), ["SR-3"], "by location");
  // בלי מיקום ובלי היסטוריה: סימון מרובה כנזרק, בבת אחת; ההיסטוריה נרשמת לכל אחד
  const sr4 = byDot.get("SR-4")!;
  const sr2 = byDot.get("SR-2")!;
  assert.equal(must(await api.scrapDies({ ids: [sr4.id, sr2.id, sr4.id], note: "מלאי מבלטים — סומן כנזרק (בלי מיקום)" })), 2);
  const after = new Map(must(await api.listDies({ q: "SR" })).rows.map((r) => [r.dot, r.status]));
  assert.deepEqual([after.get("SR-4"), after.get("SR-2"), after.get("SR-3")], ["scrapped", "scrapped", "stock"]);
  const events = (await raw(`select note from die_events where die_id = $1 and kind = 'scrap'`, [sr4.id])) as any[];
  assert.deepEqual(events.map((e) => e.note), ["מלאי מבלטים — סומן כנזרק (בלי מיקום)"]);
  assert.equal(must(await api.scrapDies({ ids: [sr4.id], note: "" })), 0, "already scrapped: unchanged");
});

test("station queue order: by due date (earliest first); by DOT — grouped per die (any spelling), groups by their earliest date, by date inside; no DOT last", async () => {
  const { orderQueue, dotCounts } = await import("@/lib/mes/rules/queue-order");
  const rows = [
    { woNo: "1", dueDate: "2026-10-20", dot: "DOT132573" },
    { woNo: "2", dueDate: "2025-07-01", dot: "" },
    { woNo: "3", dueDate: "2026-10-05", dot: "Dot132573" },
    { woNo: "4", dueDate: "2026-10-07", dot: "X1185" },
    { woNo: "5", dueDate: "2026-10-01", dot: "X-1185" },
    { woNo: "6", dueDate: "2026-12-01", dot: "DOT 132573" },
  ];
  assert.deepEqual(orderQueue(rows, "due").map((r) => r.woNo), ["2", "5", "3", "4", "1", "6"]);
  // X1185 מתחיל ב־01.10, DOT132573 ב־05.10; בתוך כל מבלט לפי תאריך; בלי DOT בסוף
  assert.deepEqual(orderQueue(rows, "dot").map((r) => r.woNo), ["5", "4", "3", "1", "6", "2"]);
  assert.deepEqual([...dotCounts(rows).entries()].sort(), [["132573", 3], ["X1185", 2]]);
});

test("DOT once: a value that already starts with DOT is not shown as 'DOT DOT…' — in server texts and in every language", () => {
  assert.equal(dotText("DOT132573"), "DOT 132573");
  assert.equal(dotText("DOT 132573"), "DOT 132573");
  assert.equal(dotText("dot:4455"), "DOT 4455");
  assert.equal(dotText("132573"), "DOT 132573");
  assert.equal(dotText("MY135788B"), "MY135788B");
  // לא של ספק כו — אות בהתחלה, בלי DOT (משתמש, 15.10)
  assert.equal(dotText("W9206"), "W9206");
  assert.equal(dotText("X3260"), "X3260");
  assert.equal(dotText("DGLX2542"), "DGLX2542");
  assert.equal(dotText("167203"), "DOT 167203");
  assert.equal(bareDot("DOTAN-1"), "DOTAN-1", "a word that only starts with DOT stays");
  assert.equal(bareDot("DOT"), "DOT");
  assert.equal(fill("מבלט · DOT {dot} · {status}", { dot: "DOT132573", status: "במלאי" }), "מבלט · DOT 132573 · במלאי");
  assert.equal(fill("Die · DOT {dot}", { dot: "5566" }), "Die · DOT 5566");
});

test("new die into the warehouse (production manager): DOT and location required; it opens in stock with arrival date and the place checked today, and open jobs with the DOT get the place; the same DOT again is refused (in stock / scrapped), an ordered die is marked as arrived; a sales manager can't", async () => {
  const p = await plant("מפעל מבלט חדש");
  const me = ((await raw(`select user_id from members where plant_id = $1`, [p.plantId]))[0] as any).user_id;
  const dot = `DOT${String(Math.floor(Math.random() * 899999) + 100000)}`;
  const j = await job("לקוח", dot);
  fails(await api.addDie({ dot: "", location: "מדף 4" }), /מספר DOT/);
  fails(await api.addDie({ dot, location: "" }), /איפה המבלט נשמר/);
  await raw(`update members set roles = 'sales' where user_id = $1 and plant_id = $2`, [me, p.plantId]);
  fails(await api.addDie({ dot, location: "מדף 4" }), /לא בתפקיד שלך/);
  await raw(`update members set roles = 'production' where user_id = $1 and plant_id = $2`, [me, p.plantId]);
  const added = must(await api.addDie({ dot, location: "מדף 4", strip: "כן", stripLocation: "מדף 5", arrivedOn: "2026-10-12", knife: "42x50", note: "חדש מהספק" }));
  assert.equal(added.arrived, false);
  const row = (await raw(`select status, location, strip, strip_location, arrived_on::text as arrived, location_checked::text as checked, note from dies where id = $1`, [added.id]))[0] as any;
  assert.equal(row.status, "stock");
  assert.equal(row.location, "מדף 4");
  assert.equal(row.strip, "כן");
  assert.equal(row.strip_location, "מדף 5");
  assert.equal(row.arrived, "2026-10-12");
  assert.ok(row.checked, "the place counts as checked");
  assert.equal(row.note, "חדש מהספק");
  const traits = JSON.parse(((await raw(`select center_traits from orders where id = $1`, [j.orderId]))[0] as any).center_traits);
  assert.equal(traits.die.diePlace, "מדף 4", "the open job shows where the die is");
  const listed = must(await api.listDies({ q: bareDot(dot) })).rows.find((r) => r.id === added.id);
  assert.equal(listed?.location, "מדף 4");
  const events = must(await api.dieDetail(added.id)).events;
  assert.ok(events.some((e) => /מבלט חדש נקלט במחסן · מיקום מדף 4/.test(e.note)));
  fails(await api.addDie({ dot: bareDot(dot), location: "מדף 9" }), /כבר במחסן · מיקום מדף 4/);
  // הוזמן ומחכה — מסומן כהגיע
  const j2 = await job("לקוח ב", "");
  const ordered = must(await api.orderDie({ woId: j2.woId, dot: "DOT 777001", note: "" }));
  const arrived = must(await api.addDie({ dot: "777001", location: "אולם הדבקה" }));
  assert.equal(arrived.id, ordered.dieId);
  assert.equal(arrived.arrived, true);
  const back = (await raw(`select status, location, ordered_for from dies where id = $1`, [ordered.dieId]))[0] as any;
  assert.deepEqual([back.status, back.location, back.ordered_for], ["stock", "אולם הדבקה", null]);
  await raw(`update dies set status = 'scrapped' where id = $1`, [added.id]);
  fails(await api.addDie({ dot, location: "מדף 1" }), /סומן כנזרק/);
});

test("die names in every language (user, 15.10): only an Oman Laser number gets 'DOT'; a die that starts with a letter is shown as it is", async () => {
  const { fill } = await import("@/lib/i18n/t");
  assert.equal(fill("Die · DOT {dot} · {status}", { dot: "167203", status: "in stock" }), "Die · DOT 167203 · in stock");
  assert.equal(fill("Die · DOT {dot} · {status}", { dot: "W9206", status: "ordered" }), "Die · W9206 · ordered");
  assert.equal(fill("מבלט · DOT {dot}", { dot: "DOT 132573" }), "מבלט · DOT 132573");
  assert.equal(fill("מבלט · DOT {dot}", { dot: "DGLX2542" }), "מבלט · DGLX2542");
});

test("intended for scrapping (user, 19.10: the 312 dies without a place go to 'מיועדים לזריקה'): marked dies stay in stock and in their place, appear in the scrap list at any period until really scrapped; unmarking takes them out; scrapping clears the mark", async () => {
  await plant("מפעל ייעוד לזריקה");
  const sql = await getSql();
  const plantId = ((await raw(`select plant_id from members order by created_at desc limit 1`))[0] as any).plant_id;
  const ago = (months: number) => {
    const d = new Date();
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.toISOString().slice(0, 10);
  };
  await syncLegacyDies(sql, plantId, [
    { Dot: "PLAN-50", Jobs: 4, LastUsed: ago(50), LastCustomer: "א" },
    { Dot: "PLAN-3", Jobs: 1, LastUsed: ago(3), LastCustomer: "ב", Location: "מדף 4" },
  ]);
  const rows = must(await api.listDies({ q: "PLAN-" })).rows;
  const [old, fresh] = [rows.find((r) => r.dot === "PLAN-50")!, rows.find((r) => r.dot === "PLAN-3")!];
  assert.equal(must(await api.planDieScrap({ ids: [old.id, fresh.id], on: true, note: "בלי מיקום, 4 שנים" } as never)), 2);
  const at6 = must(await api.scrapList(6)).rows;
  const plannedFresh = at6.find((r) => r.id === fresh.id);
  assert.ok(plannedFresh, "a die used 3 months ago is in the list because it is intended");
  assert.deepEqual([plannedFresh.status, plannedFresh.location, plannedFresh.plannedNote], ["stock", "מדף 4", "בלי מיקום, 4 שנים"], "still in stock, in its place");
  assert.ok(plannedFresh.planned, "marked");
  assert.equal(must(await api.planDieScrap({ ids: [fresh.id], on: true } as never)), 0, "marking again changes nothing");
  must(await api.planDieScrap({ ids: [fresh.id], on: false } as never));
  assert.ok(!must(await api.scrapList(6)).rows.some((r) => r.id === fresh.id), "unmarked — out of the list");
  must(await api.scrapDies({ ids: [old.id], note: "" }));
  const gone = must(await api.dieDetail(old.id));
  assert.deepEqual([gone.status, gone.planned], ["scrapped", ""], "scrapped — the mark is done");
});

test("a job at the die with no DOT says so before anyone presses READY, on the station and in the queue (owner 10.11, COMB/0029)", async () => {
  await keepDieStore((await plant()).plantId);
  const bare = await job("לקוח", "", ["die"]);
  const withDot = await job("לקוח", "DOT 771122", ["die"]);
  assert.match(must(await api.getStation(bare.woId)).dieBlock, /לפקע אין DOT/);
  assert.equal(must(await api.getStation(withDot.woId)).dieBlock, "");
  const queue = must(await api.listQueue("die"));
  assert.equal(queue.find((r) => r.id === bare.woId)?.noDot, true);
  assert.equal(queue.find((r) => r.id === withDot.woId)?.noDot, undefined);
});

test("a die that was ordered or sent for repair arrives by itself when work enters the die with it: no block, in stock then on the machine, arrival date, history line, mail tasks closed; scrapped still blocks (owner 11.11, 1003320 / DOT 183861)", async () => {
  const p = await plant("מפעל מבלט שהגיע עם העבודה");
  const w = await job("לקוח", "", ["die"]);
  const ordered = must(await api.orderDie({ woId: w.woId, dot: "DOT 183861", note: "" }));
  await raw(`insert into tasks (id, plant_id, title, status, created_by_name) values ($1, $2, $3, 'todo', 'מייל')`, [crypto.randomUUID(), p.plantId, `${dotText("DOT 183861")} — לקלוט במחסן`]);
  // לפני ההתחלה: המסך לא חוסם
  assert.equal(must(await api.getStation(w.woId)).dieBlock, "");
  // נכנסה עבודה: SETUP בשטאנץ עובר, והמבלט על המכונה
  must(await api.startSetup({ woId: w.woId, machineId: `${p.plantId}-bobst` }));
  let row = must(await api.listDies({ q: "183861" })).rows[0]!;
  assert.equal(row.status, "machine");
  assert.ok(row.arrivedOn, "arrival date set");
  const detail = must(await api.dieDetail(ordered.dieId));
  assert.ok(detail.events.some((e) => /נקלט מעצמו: עבודה נכנסה בשטאנץ \(פקע \d+\)/.test(e.note)), "history says why");
  const open = await raw<{ n: number }>(`select count(*)::int as n from tasks where plant_id = $1 and status <> 'done' and title like '%183861%'`, [p.plantId]);
  assert.equal(Number(open[0]?.n ?? 0), 0, "mail tasks for the die closed");
  // דיווח: ריצה, משטח וסיום
  must(await api.startRun(w.woId));
  if (must(await api.getDieAsks(w.woId)).location?.missing) must(await api.answerDieLocationAtStation({ woId: w.woId, place: "מדף 1" }));
  must(await api.finishStep({ woId: w.woId }));
  row = must(await api.listDies({ q: "183861" })).rows[0]!;
  assert.deepEqual([row.status, row.sheets], ["stock", 1000]);

  // בתיקון — אותו דבר
  const r = await job("לקוח", "DOT 183862", ["die"]);
  await raw(`insert into dies (id, plant_id, dot, dot_key, status) values ($1, $2, 'DOT 183862', $3, 'repair')`, [crypto.randomUUID(), p.plantId, dotKey("DOT 183862")]);
  assert.equal(must(await api.getStation(r.woId)).dieBlock, "");
  must(await api.startSetup({ woId: r.woId, machineId: `${p.plantId}-bobst` }));
  assert.equal(must(await api.listDies({ q: "183862" })).rows[0]!.status, "machine");

  // נזרק — עדיין חוסם
  const s2 = await job("לקוח", "DOT 183863", ["die"]);
  await raw(`insert into dies (id, plant_id, dot, dot_key, status) values ($1, $2, 'DOT 183863', $3, 'scrapped')`, [crypto.randomUUID(), p.plantId, dotKey("DOT 183863")]);
  assert.match(must(await api.getStation(s2.woId)).dieBlock, /נזרק/);
  fails(await api.startSetup({ woId: s2.woId, machineId: `${p.plantId}-bobst` }), /נזרק/);
});

test("a job with no die in its route shows no DOT in the queue (owner 17.11, 1003445: \"פקעות ללא שטאנץ - לא להציג DOT\"); with a die, or as a part of a sheet that had one, it still does", async () => {
  await plant("מפעל בלי שטאנץ");
  const noDie = await job("נהג", "AKK153278", ["prepress", "print", "mount"]);
  const withDie = await job("ד\"ר עור", "DOT 132573", ["prepress", "print", "die"]);
  const queue = must(await api.listQueue("prepress"));
  assert.equal(queue.find((r) => r.id === noDie.woId)?.dot, "", "no die-cut: no DOT");
  assert.equal(queue.find((r) => r.id === withDie.woId)?.dot, "DOT 132573");
  // a child of a sheet after the die: its own route has no die, the die was on the sheet
  const sheet = await job("ד\"ר עור", "", ["prepress", "die"]);
  const kid = await job("ד\"ר עור", "DOT 132574", ["prepress", "pack"]);
  await raw(`insert into wo_parts (id, plant_id, parent_wo_id, order_id, child_wo_id, item_code, description, qty, ups) values ($1, (select plant_id from work_orders where id = $2), $2, $3, $4, 'IT', 'x', 1000, 1)`, [crypto.randomUUID(), sheet.woId, kid.orderId, kid.woId]);
  const again = must(await api.listQueue("prepress"));
  assert.equal(again.find((r) => r.id === kid.woId)?.dot, "DOT 132574", "a part of a sheet keeps its DOT");
});

test("leaving the last station for shipping asks where the die is only when there was a die-cut (owner 18.11, 1003445 at printing: \"לפקע זו אין שטאנץ! מבלט לא רלוונטי, ובטח לא בתחנת ההדפסה! לאחר ביצוע עבודת השטאנץ זה רלוונטי\")", async () => {
  const p = await plant("מפעל מבלט רק אחרי שטאנץ");
  // AKK153278 in the details looks like a die, but the route has no die-cut: printing goes on to shipping
  const noDie = await job("נהג לדוגמה", "AKK153278", ["print", "ship"]);
  assert.equal(must(await api.getDieAsks(noDie.woId)).location?.missing, true, "the die has no place");
  must(await api.startSetup({ woId: noDie.woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(noDie.woId));
  must(await api.finishStep({ woId: noDie.woId }));
  const view = must(await api.getStation(noDie.woId as never)) as { wo: { steps: { centerId: string; status: string }[] } };
  assert.equal(view.wo.steps.find((s) => s.status === "active")?.centerId, "ship", "no die-cut: no question, the job is at shipping");

  // with a die-cut, the last station before shipping still needs the place (owner 10.11)
  const withDie = await job("נהג לדוגמה", "AKK153279", ["die", "glue", "ship"]);
  await raw(`update route_steps set status = case center_id when 'glue' then 'active' when 'die' then 'done' else status end where work_order_id = $1`, [withDie.woId]);
  must(await api.startSetup({ woId: withDie.woId, machineId: `${p.plantId}-glue` }));
  must(await api.startRun(withDie.woId));
  fails(await api.finishStep({ woId: withDie.woId }), /קודם רושמים איפה נשמר המבלט/);
  const station = must(await api.getStation(withDie.woId as never)) as { dieRoute: boolean };
  assert.equal(station.dieRoute, true, "the screen asks too");
});
