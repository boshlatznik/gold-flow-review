// המעבר מהמערכת הישנה (בעלים 31.10.2026, הלילה לפני שהישנה נכבית): "תמחק את כל מסד הנתונים באתר ותשאב את כל מסד הנתונים של
// המערכת הישנה מתחילת 2022 … תבדוק שהכמויות תואמות בכל הפקעות שנמצאות בתחנה — שכל מה שצריך הוכפל … מידע שאין לו מיקום
// טבעי — בהערות של התחנה". והמספרים: "שמספרי הפקע יהיו תואמים בין המערכות".
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyBatch, type LegacyBatch } from "@/modules/legacy/server/sync.server";
import { stationCompare } from "@/modules/legacy/server/screens.server";
import { unknownTagNotes } from "@/modules/legacy/rules/tags";
import { takeJobNos } from "@/lib/mes/api/numbering";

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

test("a tag with no field: to its station by prefix, else to every station on the route (not shipping), else prepress; 'לא' and empty stay out", () => {
  const values = { GL_NEW: "דבק חם", ZZ_NOTE: "לבדוק עם הלקוח", PK_X: "לא", QQ: "" };
  assert.deepEqual(unknownTagNotes(["GL_NEW", "ZZ_NOTE", "PK_X", "QQ"], values, ["print", "die", "glue", "ship"]), [
    { centerId: "glue", text: "מהמערכת הישנה · GL_NEW: דבק חם" },
    { centerId: "print", text: "מהמערכת הישנה · ZZ_NOTE: לבדוק עם הלקוח" },
    { centerId: "die", text: "מהמערכת הישנה · ZZ_NOTE: לבדוק עם הלקוח" },
    { centerId: "glue", text: "מהמערכת הישנה · ZZ_NOTE: לבדוק עם הלקוח" },
  ]);
  assert.deepEqual(unknownTagNotes(["ZZ_NOTE"], values, []), [{ centerId: "prepress", text: "מהמערכת הישנה · ZZ_NOTE: לבדוק עם הלקוח" }]);
});

const po = (POID: string, over: Record<string, unknown> = {}) => ({
  POUID: `u-${POID}`, POID, CatalogID: "BOX1", RequestedQty: 1000, Status: "InProcess", Created: "2026-05-01T08:00:00", AvailTime: "2026-05-01T09:00:00",
  UserID: "dana", CustomerName: "לקוח ישן", CustomerOrderNumber: "PO-1", ...over,
});
// ריצה מלאה כמו של הסוכן: 245900 אחרי השטאנץ בהדבקה (3,000 גיליונות × 4), 245901 וצד ב׳ שלו בהדפסה, וקובץ שמחכה במסך הפתיחה
const batch = (runId: string, extra: Partial<LegacyBatch> = {}): LegacyBatch => ({
  runId, first: true, last: true, full: true, cutoff: "2022-01-01",
  users: [{ UserID: "dana", Description: "דנה" }],
  catalog: [{ CatalogUID: "c1", CatalogID: "BOX1", Description: "קופסה" }],
  pos: [
    po("245900", { RequestedQty: 3000, OpenSteps: "הדבקה", Tags: ["PO_ITEMS_IN_SHEET⇒4", "PO_Type⇒A", "GL_NEW⇒דבק חם", "ZZ_NOTE⇒לבדוק", ""].join("‖") }),
    po("245901", { OpenSteps: "הדפסה" }),
    po("245901D", { OpenSteps: "הדפסה", CatalogID: "BOX1 - B צד" }),
  ] as LegacyBatch["pos"],
  route: [
    { POID: "245900", StepID: "הדפסה", Sequence: 1 },
    { POID: "245900", StepID: "שטאנץ", Sequence: 2 },
    { POID: "245900", StepID: "הדבקה", Sequence: 3 },
    { POID: "245901", StepID: "הדפסה", Sequence: 1 },
    { POID: "245901D", StepID: "הדפסה", Sequence: 1 },
  ],
  steps: [
    { POSUID: "s1", POID: "245900", StepID: "הדפסה", Status: "Closed", CurrentQty: 0, EndTime: "2026-05-02T16:00:00" },
    { POSUID: "s2", POID: "245900", StepID: "שטאנץ", Status: "Closed", CurrentQty: 0, EndTime: "2026-05-03T16:00:00" },
    { POSUID: "s3", POID: "245900", StepID: "הדבקה", Status: "InProcess", CurrentQty: 12000 },
    { POSUID: "s4", POID: "245901", StepID: "הדפסה", Status: "InProcess", CurrentQty: 1000 },
    { POSUID: "s5", POID: "245901D", StepID: "הדפסה", Status: "InProcess", CurrentQty: 1000 },
  ],
  pending: [{ File: "o1.xml", Modified: "2026-10-30T10:00:00", POID: "245950", CatalogID: "BOX1", RequestedQty: 500, RequestedDate: "15/11/2026", CustomerName: "לקוח חדש", POType: "A" }],
  ...extra,
});
const wo = async (plantId: string, poid: string) =>
  (await raw(`select w.id, w.wo_no, w.qty, w.qty_in_sheets, o.job_no, o.station_notes from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = $2`, [plantId, poid]))[0] as any;
const count = async (table: string, plantId: string, where = "") => Number(((await raw(`select count(*)::int as n from ${table} where plant_id = $1 ${where}`, [plantId]))[0] as any).n);

test("switch-over: old job numbers kept, new jobs continue after the highest; the reset deletes production data, quotes and items made here and keeps the rest; the re-import starts clean; the old station screens' quantities show what was not multiplied", async () => {
  const uid = `lr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מעבר" }));
  const { token } = must(await legacyApi.createLegacyToken());
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "dana", decision: "member" }));
  // מסך התחנה בישנה: 245900 בהדבקה 12,000 (מוכפל), 245901 בהדפסה 2,000 — בחדשה 1,000: פער שחייב להופיע
  const shown = { stationQty: [{ POID: "245900", StepID: "הדבקה", Qty: 12000, Current: 12000 }, { POID: "245901", StepID: "הדפסה", Qty: 2000, Current: 1000 }, { POID: "245901D", StepID: "הדפסה", Qty: 1000, Current: 1000 }] };
  const report = await applyBatch(p.plantId, "live", batch("r1", shown));
  assert.equal(report.workOrders.stopped, 0);
  assert.equal(report.stationQty, 3, "the old screens' quantities were saved");

  // המספרים כמו בישנה, גם צד ב׳ וגם הקובץ שבמסך הפתיחה
  const a = await wo(p.plantId, "245900");
  assert.deepEqual([a.wo_no, a.job_no], ["245900", "245900"]);
  assert.equal((await wo(p.plantId, "245901")).wo_no, "245901");
  assert.equal((await wo(p.plantId, "245901D")).wo_no, "245901D");
  const pending = (await raw(`select job_no from orders where plant_id = $1 and id like 'lgo-%'`, [p.plantId]))[0] as any;
  assert.equal(pending.job_no, "245950");
  // פקע חדשה ב־GOLD FLOW ממשיכה מהמספר הגבוה ביותר
  assert.deepEqual(await takeJobNos(await getSql(), p.plantId, 1), [245951]);

  // אחרי השטאנץ — ביחידות: 3,000 × 4
  assert.equal(Number(a.qty), 12000);
  // תג בלי שדה: GL_ להדבקה, ZZ_ לכל תחנה בניתוב
  const notes = JSON.parse(a.station_notes) as { centerId: string; text: string }[];
  assert.deepEqual(notes.map((n) => `${n.centerId}:${n.text}`), [
    "glue:מהמערכת הישנה · GL_NEW: דבק חם",
    "print:מהמערכת הישנה · ZZ_NOTE: לבדוק",
    "die:מהמערכת הישנה · ZZ_NOTE: לבדוק",
    "glue:מהמערכת הישנה · ZZ_NOTE: לבדוק",
  ]);

  // תחנה מול תחנה, עם הכמות שהמסך הישן מציג
  const st = (await stationCompare(p.plantId)).stations;
  const row = (station: string, poid: string) => st.find((s) => s.station === station)?.rows.find((r) => r.oldNo === poid);
  assert.equal(row("הדבקה", "245900")?.match, true, JSON.stringify(row("הדבקה", "245900")));
  const gap = row("הדפסה", "245901");
  assert.equal(gap?.match, false);
  assert.match(gap?.why ?? "", /כמות: בישנה 2,000 · בחדשה 1,000 יח׳/);

  // ── המחיקה. לפני: הצעת מחיר, פריט שנוצר כאן, משימה של פקע
  await raw(`insert into quotes (id, plant_id, quote_no, payload) values ($1, $2, 'Q-1', '{}')`, [`q-${uid}`, p.plantId]);
  await raw(`insert into items (id, plant_id, item_code, description, origin) values ($1, $2, 'GL-00001', 'פריט חדש', 'manual')`, [`it-${uid}`, p.plantId]);
  const jobs = await count("work_orders", p.plantId);
  // רק הבעלים
  await raw(`update members set roles = 'production' where user_id = $1 and plant_id = $2`, [uid, p.plantId]);
  fails(await legacyApi.previewLegacyReset());
  await raw(`update members set roles = 'owner' where user_id = $1 and plant_id = $2`, [uid, p.plantId]);
  const preview = must(await legacyApi.previewLegacyReset());
  assert.deepEqual(preview.slice(0, 1), [{ label: "פקעות", count: jobs }]);
  assert.equal(preview.find((x) => x.label === "הצעות מחיר")?.count, 1);
  // GL-00001 נוצר כאן; "BOX1 - B צד" נוצר בייבוא כי אינו ב־tbl_Catalog — חוזר בייבוא מחדש. BOX1 מהקטלוג הישן — נשאר
  assert.equal(preview.find((x) => x.label === "פריטים שנוצרו ב־GOLD FLOW")?.count, 2);
  fails(await legacyApi.runLegacyReset({ confirm: jobs + 1 } as never), new RegExp(`הקלידו את מספר הפקעות שיימחקו: ${jobs}`));
  assert.equal(await count("work_orders", p.plantId), jobs, "a wrong number deletes nothing");
  const after = must(await legacyApi.runLegacyReset({ confirm: jobs } as never));
  assert.ok(after.every((x) => x.count === 0), JSON.stringify(after));
  for (const table of ["orders", "work_orders", "runs", "movements", "quotes", "legacy_screens"]) assert.equal(await count(table, p.plantId), 0, table);
  assert.equal(await count("legacy_map", p.plantId, "and source_table = 'tbl_PO'"), 0, "the import starts clean");
  // נשאר: הפריט מהישנה, הלקוח, התחנות, ההחלטות; הסנכרון כבוי עד שמחזירים לכתיבה; מספרי הפקע מתחילים מחדש מהישנה
  assert.equal(await count("items", p.plantId, "and item_code = 'BOX1'"), 1);
  assert.equal(await count("items", p.plantId, "and item_code = 'GL-00001'"), 0);
  assert.ok((await count("customers", p.plantId)) > 0);
  assert.ok((await count("plant_stages", p.plantId)) > 0);
  assert.equal(await count("legacy_decisions", p.plantId, "and kind = 'user'"), 1);
  const sync = (await raw(`select mode, last_report from legacy_sync where plant_id = $1`, [p.plantId]))[0] as any;
  assert.deepEqual([sync.mode, sync.last_report], ["off", "{}"]);
  // הסוכן שואל בכל דקה: מבקשים ממנו לאפס את עצמו מ־1.1.2022 (גם כשעצור), עם מזהה שהוא שומר כדי לא לאפס שוב
  const { handleLegacySync } = await import("@/modules/legacy/server/sync.server");
  const hello = (await (await handleLegacySync(new Request("http://x/api/legacy-sync/hello", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" }), "hello")).json()) as { mode: string; reset: { id: string; cutoff: string } | null };
  assert.equal(hello.mode, "off");
  assert.equal(hello.reset?.cutoff, "2022-01-01");
  assert.ok(hello.reset?.id);

  // ── הייבוא מחדש: אותם מספרים, לא "נמחקה כאן"
  const again = await applyBatch(p.plantId, "live", batch("r2", shown));
  assert.deepEqual([again.workOrders.new, again.workOrders.detached], [3, 0]);
  assert.equal((await wo(p.plantId, "245900")).wo_no, "245900");
  assert.equal(await count("items", p.plantId, "and item_code = 'BOX1 - B צד'"), 1, "the code of an old job comes back with the job");
  assert.deepEqual(await takeJobNos(await getSql(), p.plantId, 1), [245951]);
});

test("GOLD-SERVER: the agent sends the old station screens' quantities in a full run (read only), and reimport-2022.cmd updates the agent, sets 1.1.2022 and a full run", async () => {
  const { readFileSync } = await import("node:fs");
  const agent = readFileSync("public/legacy/sync-agent.ps1", "utf8");
  assert.match(agent, /exec SP_MOBILE_GET_PRODUCTION_ORDERS_ON_STEP @step, 'gold'/);
  assert.match(agent, /\$stationQty = if \(\$isFull\) \{ StationQty \} else \{ \$null \}/);
  assert.match(agent, /\$body\["stationQty"\] = @\(\$stationQty\)/);
  const cmd = readFileSync("public/legacy/reimport-2022.cmd", "utf8");
  assert.match(cmd, /Select-String -Path sync-agent\.new\.ps1 -Pattern "resetId"/, "refuses an old agent from the site");
  // 31.10: the owner's user was denied writing the agent's state — the agent (its own user) resets itself when the site asks
  assert.match(agent, /if \(\$hello\.reset -and \$hello\.reset\.id -and \[string\]\$state\.resetId -ne \[string\]\$hello\.reset\.id\)/);
  assert.match(cmd, /catch \{\s+Write-Host "This user may not write the agent state/);
  assert.match(cmd, /cutoff = "2022-01-01"/);
  assert.match(cmd, /watermark = ""; lastFullAt = ""/);
  assert.match(cmd, /Start-ScheduledTask/);
  assert.ok([...cmd].every((c) => c.charCodeAt(0) < 128), "plain ASCII for cmd.exe");
});

test("live after the reset: refused until a full dry run finished; then allowed — also while the next half-hourly dry run is already running (31.10, the owner could not switch while one ran)", async () => {
  const uid = `lv-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מעבר לכתיבה" }));
  must(await legacyApi.createLegacyToken());
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "dana", decision: "member" }));
  fails(await legacyApi.setLegacyMode({ mode: "live" } as never), /קודם צריך הרצה יבשה מלאה שהסתיימה/);
  await applyBatch(p.plantId, "dry", batch("d1"));
  // ההרצה היבשה הבאה כבר התחילה ועוד לא הסתיימה
  await applyBatch(p.plantId, "dry", { ...batch("d2"), last: false });
  const report = JSON.parse(((await raw(`select last_report from legacy_sync where plant_id = $1`, [p.plantId]))[0] as any).last_report);
  assert.equal(report.finishedAt, "", "the new run is still going");
  must(await legacyApi.setLegacyMode({ mode: "live" } as never));
  assert.equal(((await raw(`select mode from legacy_sync where plant_id = $1`, [p.plantId]))[0] as any).mode, "live");
});
