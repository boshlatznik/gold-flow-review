// המערכת הישנה היא מודול (MODULES-1, 26.11.2026; src/modules/legacy, src/modules/registry.ts): הייבוא מהמערכת הישנה, הלשונית בניהול והכתובת של
// סוכן הסנכרון קיימים רק במפעל שהמודול דולק בו. כבוי = כאילו לא קיים: כל פונקציית שרת מסרבת, הכתובת מסרבת, הלשונית לא נפתחת גם לבעלים, ושום דבר
// לא רץ ברקע. הנתונים נשארים, והדלקה ממשיכה מאותו מקום. מפעל שכבר מסנכרן נחשב דולק גם לפני שמיגרציה 0311 רצה.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import * as legacy from "@/modules/legacy/api";
import * as legacyReset from "@/modules/legacy/api-reset";
import * as legacyPrepress from "@/modules/legacy/api-prepress";
import { legacySyncRoute } from "@/lib/mes/legacy-sync-hook";
import { loadMember, plantHasModule } from "@/lib/mes/api/core";
import { canTab } from "@/lib/mes/rules/roles";
import { MODULES, moduleOfTab } from "@/modules/registry";
import { LEGACY_STANDALONE } from "@/lib/mes/legacy/mapping";
import { ringLegacyAgent, setLegacyBellPublisher } from "@/lib/mes/legacy/bell.server";
import { hashToken } from "@/lib/mes/print-agent";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const OFF = /מודול מערכת ישנה לא פעיל במפעל/;

async function plant() {
  const uid = `lm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: `מפעל מודול ${uid}` }));
  return { uid, plantId: p.plantId };
}
const trialOf = (p: { uid: string; plantId: string }) => raw(`insert into trial_plants (plant_id, user_id, contact_name, email, country, locks_at) values ($1, $2, 'ניסיון', $3, 'IL', now() + interval '30 days')`, [p.plantId, p.uid, `${p.uid}@t.test`]);
const moduleRow = async (plantId: string) => (await raw(`select enabled, updated_by_name from plant_modules where plant_id = $1 and module_id = 'legacy'`, [plantId]))[0] as { enabled: boolean; updated_by_name: string } | undefined;
const call = (token: string, action: string, body: unknown = {}) =>
  legacySyncRoute(new Request(`http://t/api/legacy-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }), action);

/** כל פונקציות השרת של המודול, עם קלט שעובר את הבדיקה של הקלט: מה שנבדק הוא הסירוב של המודול */
const everyFn = (): [string, () => Promise<unknown>][] => [
  ["revertToLegacy", () => legacy.revertToLegacy({ kind: "reopen", woId: "x" } as never)],
  ["legacyScreenCompare", () => legacy.legacyScreenCompare()],
  ["legacyCopyAudit", () => legacy.legacyCopyAudit()],
  ["legacySheetCheck", () => legacy.legacySheetCheck()],
  ["getLegacySync", () => legacy.getLegacySync()],
  ["createLegacyToken", () => legacy.createLegacyToken()],
  ["decideLegacyIssue", () => legacy.decideLegacyIssue({ id: "x", decision: "skip" } as never)],
  ["setLegacyMode", () => legacy.setLegacyMode({ mode: "off" } as never)],
  ["decideLegacyIssuesBulk", () => legacy.decideLegacyIssuesBulk({ kind: "x", decision: "skip" } as never)],
  ["legacyDiagnose", () => legacy.legacyDiagnose({ woId: "x" } as never)],
  ["legacyReconcile", () => legacy.legacyReconcile({ kind: "keep", woId: "x", poids: [] } as never)],
  ["checkLegacyUnits", () => legacy.checkLegacyUnits()],
  ["fixLegacyUnits", () => legacy.fixLegacyUnits({ woIds: null } as never)],
  ["fixLegacyCombos", () => legacy.fixLegacyCombos({ woIds: null } as never)],
  ["fixLegacyOpens", () => legacy.fixLegacyOpens({ woIds: null } as never)],
  ["fixLegacyOpenPallets", () => legacy.fixLegacyOpenPallets({ woIds: null } as never)],
  ["revertLegacyDoubles", () => legacy.revertLegacyDoubles()],
  ["previewLegacyReset", () => legacyReset.previewLegacyReset()],
  ["runLegacyReset", () => legacyReset.runLegacyReset({ expected: 0 } as never)],
  ["previewLegacyPrepress", () => legacyPrepress.previewLegacyPrepress()],
  ["deleteLegacyPrepress", () => legacyPrepress.deleteLegacyPrepress({ expected: 0 } as never)],
];

test("the registry lists the module with its tab, and every server function of the module is in the off-list below (a new one can't be added without a guard)", () => {
  const def = MODULES.find((m) => m.id === "legacy")!;
  assert.deepEqual([def.screens, def.tabs], [[], ["legacy"]]);
  assert.equal(moduleOfTab("legacy"), "legacy");
  const names = everyFn().map(([n]) => n).sort();
  for (const file of ["api.ts", "api-reset.ts", "api-prepress.ts"]) {
    const src = readFileSync(`src/modules/legacy/${file}`, "utf8");
    const fns = [...src.matchAll(/^export const (\w+) = createServerFn\(/gm)].map((m) => m[1]!);
    assert.ok(fns.length > 0, file);
    for (const fn of fns) assert.ok(names.includes(fn), `${fn} (${file}) is not in the off-list of this test`);
    // כל handler: requireMember ומיד אחריו requireModule, לפני בדיקת התפקיד וכל שאילתה
    assert.equal((src.match(/const member = await requireMember\(context\.userId\);\n\s+requireModule\(member, "legacy"\);/g) ?? []).length, fns.length, `${file}: a server function without the module guard right after requireMember`);
  }
  assert.equal(names.length, 21);
});

test("a new plant has no old-system module: the tab is closed to the owner, every server function refuses, and nothing is written", async () => {
  const p = await plant();
  const me = await loadMember(p.uid);
  assert.ok(!me!.modules.includes("legacy"));
  assert.equal(canTab(me!, "legacy"), false, "the owner, by address too: manage.tsx filters its tabs with canTab");
  assert.equal(await plantHasModule(p.plantId, "legacy"), false);
  for (const [name, fn] of everyFn()) {
    const r = (await fn()) as R<unknown>;
    assert.equal(r.ok, false, `${name} answered with the module off`);
    assert.match((r as { error: string }).error, OFF, name);
  }
  assert.equal(((await raw(`select count(*)::int as n from legacy_sync where plant_id = $1`, [p.plantId]))[0] as { n: number }).n, 0, "no key was created");
  // המודולים: הבעלים רואה אותו כבוי
  const row = must(await mods.listModules()).find((m) => m.id === "legacy")!;
  assert.deepEqual([row.enabled, row.kind, row.name], [false, "module", "מערכת ישנה"]);
});

test("turned on by the owner it works; turned off, the agent's key is refused with 403 and nothing runs: no import, no last_seen, no bell; the data stays and turning it on continues", async () => {
  const p = await plant();
  must(await mods.setModule({ id: "legacy", enabled: true }));
  assert.equal(canTab((await loadMember(p.uid))!, "legacy"), true);
  const { token } = must(await legacy.createLegacyToken());
  must(await legacy.getLegacySync());
  // דולק: הכתובת עונה כמו תמיד
  const hello = await call(token, "hello", { computer: "GOLD-SERVER" });
  assert.equal(hello.status, 200);
  assert.equal(((await hello.json()) as { mode: string }).mode, "dry");
  const seen = async () => (await raw(`select computer, last_seen::text as last_seen, last_batch_at from legacy_sync where plant_id = $1`, [p.plantId]))[0] as { computer: string; last_seen: string | null; last_batch_at: string | null };
  assert.equal((await seen()).computer, "GOLD-SERVER");
  assert.equal((await call("nls_" + "0".repeat(48), "hello")).status, 401, "an unknown key is still 401, module or not");

  must(await mods.setModule({ id: "legacy", enabled: false }));
  await raw(`update legacy_sync set last_seen = null, computer = '', mode = 'live' where plant_id = $1`, [p.plantId]);
  for (const action of ["hello", "batch", "verify"]) {
    const res = await call(token, action, { computer: "X", runId: "r1", first: true, last: true, users: [{ UserUID: "u1", UserID: "tom", Description: "the owner" }], catalog: [{ CatalogUID: "c1", CatalogID: "BOX1", Description: "קופסה" }], pos: [] });
    assert.equal(res.status, 403, action);
    assert.deepEqual(await res.json(), { error: "module off", module: "legacy" });
  }
  assert.deepEqual(await seen(), { computer: "", last_seen: null, last_batch_at: null }, "the refused calls wrote nothing");
  assert.equal(((await raw(`select count(*)::int as n from legacy_map where plant_id = $1`, [p.plantId]))[0] as { n: number }).n, 0, "the batch was not imported");
  assert.equal(canTab((await loadMember(p.uid))!, "legacy"), false);
  assert.match(((await legacy.getLegacySync()) as { error: string }).error, OFF);
  // ברקע: במצב עצמאי הליבה מצלצלת לסוכן כשמנהל מבקש פקע. מודול כבוי = אין צלצול
  await raw(`update legacy_sync set mode = $2 where plant_id = $1`, [p.plantId, LEGACY_STANDALONE]);
  const rings: string[] = [];
  setLegacyBellPublisher((topic) => void rings.push(topic));
  try {
    ringLegacyAgent(p.plantId);
    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(rings, [], "no ring with the module off");
    // הדלקה מחדש: אותו מפתח, אותם נתונים, והצלצול חוזר
    must(await mods.setModule({ id: "legacy", enabled: true }));
    ringLegacyAgent(p.plantId);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(rings.length, 1);
  } finally {
    setLegacyBellPublisher(null);
  }
  await raw(`update legacy_sync set mode = 'dry' where plant_id = $1`, [p.plantId]);
  assert.equal((await call(token, "hello", { computer: "GOLD-SERVER" })).status, 200);
  assert.equal((await seen()).computer, "GOLD-SERVER");
  assert.equal(must(await legacy.getLegacySync()).configured, true);
});

test("the mail heartbeat is the core's, not the module's: with the module off the agent's hello still runs a due Gmail pull (and is still refused)", async () => {
  const p = await plant();
  const token = `nls_${"a".repeat(40)}${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, $3)`, [p.plantId, await hashToken(token), LEGACY_STANDALONE]);
  await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values ($1, 'legacy', false, 'בדיקה')`, [p.plantId]);
  // תיבה מחוברת עם סוד שלא נפתח: המשיכה רצה ונכשלת מיד, בלי רשת, ורושמת שרצה (last_pull_at)
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@lm.test', 'connected', 'gmail', 'not-a-sealed-secret')`, [`gmail-${p.plantId}`, p.plantId]);
  const claimed = async () => ((await raw(`select last_pull_at from mailboxes where plant_id = $1`, [p.plantId]))[0] as { last_pull_at: string | null }).last_pull_at;
  assert.equal((await call(token, "batch", { runId: "r" })).status, 403);
  assert.equal(await claimed(), null, "only hello is the heartbeat");
  assert.equal((await call(token, "hello")).status, 403);
  assert.ok(await claimed(), "the pull ran on the refused hello");
});

test("before migration 0311 ran: a plant that already syncs counts as on (tab, server functions, the agent's address); a row always wins; a trial plant never", async () => {
  const p = await plant();
  const token = `nls_${"b".repeat(40)}${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
  // המפעל של היום: יש סנכרון, ואין שורה למודול (המיגרציה עוד לא רצה)
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, 'dry')`, [p.plantId, await hashToken(token)]);
  assert.equal(await moduleRow(p.plantId), undefined);
  const me = (await loadMember(p.uid))!;
  assert.ok(me.modules.includes("legacy"));
  assert.deepEqual(me.modules, [...me.modules].sort(), "modules stay sorted");
  assert.equal(canTab(me, "legacy"), true);
  assert.equal(await plantHasModule(p.plantId, "legacy"), true);
  assert.equal(must(await legacy.getLegacySync()).configured, true);
  assert.equal((await call(token, "hello")).status, 200);
  assert.equal(must(await mods.listModules()).find((m) => m.id === "legacy")!.enabled, true, "the modules screen shows what the server enforces");
  // רק למודול הזה: מודול אחר בלי שורה נשאר כבוי
  assert.equal(await plantHasModule(p.plantId, "purchasing"), false);
  assert.ok(!me.modules.includes("purchasing"));
  // בעלים שמכבה: השורה קובעת, והכלל כבר לא חל
  must(await mods.setModule({ id: "legacy", enabled: false }));
  assert.equal(await plantHasModule(p.plantId, "legacy"), false);
  assert.ok(!(await loadMember(p.uid))!.modules.includes("legacy"));
  assert.equal((await call(token, "hello")).status, 403);
  assert.equal(must(await mods.listModules()).find((m) => m.id === "legacy")!.enabled, false);
  // מפעל ניסיון עם שורת סנכרון (לא אמור לקרות; גם אז לא)
  const t = await plant();
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, 'dry')`, [t.plantId, `tr-${t.plantId}`]);
  await trialOf(t);
  assert.equal(await plantHasModule(t.plantId, "legacy"), false);
  assert.ok(!(await loadMember(t.uid))!.modules.includes("legacy"));
});

test("migration 0311: a row for every plant that already syncs, none for a trial plant or a plant with no old system, an existing row is not changed, and running it twice changes nothing", async () => {
  const syncing = await plant();
  const turnedOff = await plant();
  const fresh = await plant();
  const trial = await plant();
  for (const x of [syncing, turnedOff, trial]) await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, 'live')`, [x.plantId, `mg-${x.plantId}`]);
  await trialOf(trial);
  await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values ($1, 'legacy', false, 'הבעלים')`, [turnedOff.plantId]);
  const sqlText = readFileSync("migrations/0311_legacy_module.sql", "utf8");
  assert.doesNotMatch(sqlText.replace(/--.*$/gm, ""), /\b(update|delete|drop|alter|truncate)\b/i, "additive: the migration only inserts");
  await execSql(sqlText);
  await execSql(sqlText);
  assert.deepEqual(await moduleRow(syncing.plantId), { enabled: true, updated_by_name: "מיגרציה 0311" });
  assert.deepEqual(await moduleRow(turnedOff.plantId), { enabled: false, updated_by_name: "הבעלים" });
  assert.equal(await moduleRow(fresh.plantId), undefined);
  assert.equal(await moduleRow(trial.plantId), undefined);
  assert.equal(await plantHasModule(syncing.plantId, "legacy"), true);
  assert.equal(await plantHasModule(fresh.plantId, "legacy"), false);
});
