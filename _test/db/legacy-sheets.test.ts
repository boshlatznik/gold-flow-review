// יח׳ במבלט וחיתוך: הישנה מול החדשה (verify.ps1 → verifySheets). 245415 (BOX1452, מבלט MY171593) נפתחה בחדשה עם 1 בגיליון,
// ובישנה כל הפקעות של אותו מק״ט — 24 בגיליון (185954: "יח.לגיליון" 24, "פ.גיליון" 1). הבדיקה מוצאת: פקעות שיובאו עם מספר אחר
// מהישנה (גם שנערכו כאן), ופקעות שנפתחו בחדשה / מסך הפתיחה שלא כמו הפקע הישנה האחרונה עם אותו מק״ט. קורא בלבד.
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { parseSheetRows, verifySheets } from "@/modules/legacy/server/verify.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("units per sheet and cut, old vs new: imported jobs against their own old values (edited here too); jobs opened here and opening-screen rows against the latest old job with the same item", async () => {
  const uid = `ls-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל יח׳ במבלט מול הישנה" }));
  const tag = String(Math.floor(Math.random() * 9999));
  const item = `BOX1452-${tag}`;
  const job = async (o: { perSheet: number; cut?: number; legacy?: string; synced?: boolean; open?: boolean }) => {
    const no = String(245000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: "5334", customer: "לקוח ב", itemCode: item, description: "תחתיות לפרנה - MY171593", qty: 240000, gross: 240000, dueDate: "2026-11-01" }));
    await raw(`update orders set per_sheet = $2 where id = $1`, [orderId, o.perSheet]);
    if (o.open) return { no, orderId, woNo: "" };
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 10400, gross: 10400 }));
    await raw(`update work_orders set sheet_cut = $2, legacy_no = $3, legacy_sync = $4 where id = $1`, [woId, o.cut ?? 1, o.legacy ?? "", o.synced ?? true]);
    const woNo = ((await raw(`select wo_no from work_orders where id = $1`, [woId]))[0] as { wo_no: string }).wo_no;
    return { no, orderId, woNo };
  };
  const importedOk = await job({ perSheet: 24, legacy: `179698${tag}` });
  const importedWrong = await job({ perSheet: 1, legacy: `185954${tag}`, synced: false });
  // יח׳ במבלט נשמר לכל הגיליון: 48 בחיתוך 2 = 24 בכל חלק, כמו יח.לגיליון בישנה (1.11) — רק החיתוך שונה
  const importedCut = await job({ perSheet: 48, cut: 2, legacy: `137503${tag}` });
  const newJob = await job({ perSheet: 1 }); // כמו 245415
  const newOk = await job({ perSheet: 24 });
  const pending = await job({ perSheet: 1, open: true });

  const text = [
    `179698${tag}\t${item}\t2026-07-05\t24\t1`,
    `185954${tag}\t${item}\t2026-08-16\t24\t1`,
    `137503${tag}\t${item}\t2025-04-03\t24\t`,
    `OTHER${tag}\tOTHER-ITEM\t2026-01-01\t6\t2`,
  ].join("\n");
  const rows = parseSheetRows(text);
  assert.deepEqual(rows[2], { poid: `137503${tag}`, item, created: "2025-04-03", units: 24, split: null }, "an empty פ.גיליון is no cut");
  const report = (await verifySheets(p.plantId, rows)).join("\n");

  assert.match(report, new RegExp(`${importedWrong.woNo} \\(185954${tag}\\) 1 · בישנה 24 \\[נערכה בחדשה\\]`), "an imported job with a different number — also when edited here");
  assert.match(report, new RegExp(`${importedCut.woNo} \\(137503${tag}\\) 2 · בישנה 1`), "cut against פ.גיליון");
  assert.ok(!report.includes(importedOk.woNo), "the same as the old job — not listed");
  assert.match(report, new RegExp(`${newJob.woNo} \\(בשחרור\\) ${item}: 1 · בישנה 24 \\(185954${tag}, 16/08/2026\\)`), "opened here like 245415: against the latest old job with the item");
  assert.ok(!report.includes(newOk.woNo), "opened here with 24 — fine");
  assert.match(report, new RegExp(`${pending.no} \\(במסך הפתיחה\\) ${item}: 1 · בישנה 24`), "an opening-screen row too");
  assert.match(report, /פקעות מהישנה: 3 נבדקו · יח׳ במבלט שונות 1 · חיתוך שונה 1/);
});

test("the same check from what the sync already brought (no server run): 245415-like (opened here, 1) against the latest imported job with the item (24); the opening screen too; combinations are not a reference", async () => {
  const { sheetCheckFromDb } = await import("@/modules/legacy/server/verify.server");
  const uid = `lc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בדיקה מהסנכרון" }));
  await legacyApi.legacyOn(); // מודול המערכת הישנה דולק במפעל (src/modules/legacy)
  const item = `BOX1452-${Math.floor(Math.random() * 9999)}`;
  const make = async (perSheet: number, o: { legacy?: string; cut?: number; open?: boolean; created?: string } = {}) => {
    const no = String(245000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: "5334", customer: "לקוח ב", itemCode: item, description: "תחתיות לפרנה", qty: 240000, gross: 240000, dueDate: "2026-11-01" }));
    await raw(`update orders set per_sheet = $2 where id = $1`, [orderId, perSheet]);
    if (o.open) return { no, woNo: "" };
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 10400, gross: 10400 }));
    await raw(`update work_orders set legacy_no = $2, sheet_cut = $3, created_at = coalesce($4::timestamptz, created_at) where id = $1`, [woId, o.legacy ?? "", o.cut ?? 1, o.created ?? null]);
    return { no, woNo: ((await raw(`select wo_no from work_orders where id = $1`, [woId]))[0] as { wo_no: string }).wo_no };
  };
  await make(24, { legacy: "179698", created: "2026-07-05" });
  await make(24, { legacy: "185954", created: "2026-08-16" });
  const opened = await make(1);
  const screen = await make(1, { open: true });
  const fine = await make(24);
  const report = must(await legacyApi.legacySheetCheck()).join("\n");
  assert.match(report, /לפי מה שהסנכרון כבר הביא: 2 פקעות מהישנה \(מ־05\/07\/2026\), 1 מק״טים/);
  assert.ok(report.includes(`${opened.woNo} (בשחרור) ${item}: 1 · בישנה 24 (185954, 16/08/2026)`), "opened here like 245415");
  assert.ok(report.includes(`${screen.no} (במסך הפתיחה) ${item}: 1 · בישנה 24`), "an opening-screen row");
  assert.ok(!report.includes(fine.woNo));
  assert.ok(!/פקעות מהישנה: \d+ נבדקו/.test(report), "imported jobs are not compared with themselves here");
  void sheetCheckFromDb;
});

test("245415 exactly: in the old system the item code was the die (MY171593, 24 per sheet); here BOX1452 '… - MY171593' with 1 — found by the die when no old job has the item", async () => {
  const uid = `ld-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מבלט במק״ט" }));
  await legacyApi.legacyOn(); // מודול המערכת הישנה דולק במפעל (src/modules/legacy)
  const make = async (itemCode: string, perSheet: number, legacy = "") => {
    const no = String(245000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: "5334", customer: "לקוח ב", itemCode, description: "תחתיות לפרנה - MY171593", qty: 240000, gross: 240000, dueDate: "2026-11-01" }));
    await raw(`update orders set per_sheet = $2 where id = $1`, [orderId, perSheet]);
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 10400, gross: 10400 }));
    await raw(`update work_orders set legacy_no = $2, created_at = case when $2 = '' then created_at else timestamptz '2026-08-16 10:00+03' end where id = $1`, [woId, legacy]);
    return ((await raw(`select wo_no from work_orders where id = $1`, [woId]))[0] as { wo_no: string }).wo_no;
  };
  await make("MY171593", 24, "185954");
  const job = await make("BOX1452", 1);
  const report = must(await legacyApi.legacySheetCheck()).join("\n");
  assert.ok(report.includes(`${job} (בשחרור) BOX1452: 1 · בישנה 24 (185954 · MY171593, 16/08/2026)`), report);
});
