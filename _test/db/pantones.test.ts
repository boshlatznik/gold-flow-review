// מחסן צבע פנטונים: פורמולה רשמית ושלנו זו ליד זו, יתרה בקילו (חצאים), סימון כשאותו פנטון בשתי עבודות בתחנה, וחזרה בסיום.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { parsePantones, formulaProblem, isHalfKg } from "@/lib/mes/rules/pantone";
import { traitStoreOptions } from "@/lib/mes/api/trait-fields";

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

async function plant() {
  const uid = `pt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל פנטונים" }));
}

/** פקע בהדפסה עם טקסט המאפיין "פנטונים" */
async function printJob(pantones: string) {
  const jobNo = String(770000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `P-${jobNo}`, description: "קופסה", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ print: { pantones } })]);
  const { id } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId: id, centers: ["print", "die"] }));
  must(await api.releaseWork([id]));
  return { id, jobNo };
}

const OFFICIAL = [
  { base: "Rubine Red", pct: 50 },
  { base: "Warm Red", pct: 50 },
];
const OURS = [
  { base: "Rubine Red", pct: 45 },
  { base: "Warm Red", pct: 50 },
  { base: "Black", pct: 5 },
];

test("pantone rules: numbers and names from the free-text trait, formula sums to 100, kilos in halves", () => {
  assert.deepEqual(parsePantones("PMS 186 C בלוגו").map((p) => p.label), ["186 C"]);
  assert.deepEqual(parsePantones("ירוק 348 + 286U").map((p) => p.label), ["348", "286 U"]);
  assert.deepEqual(parsePantones("Pantone Warm Red, Pantone Black C").map((p) => p.label), ["WARM RED", "BLACK C"]);
  assert.deepEqual(parsePantones("כסף מטאלי"), [], "no number — not a pantone");
  assert.deepEqual(parsePantones(""), []);
  assert.equal(formulaProblem(OURS), "");
  assert.match(formulaProblem([{ base: "Yellow", pct: 60 }]), /100/);
  assert.equal(isHalfKg(1.5), true);
  assert.equal(isHalfKg(1.2), false);
});

test("pantone 186 at the print station: both formulas and the balance; a second job with 186 at the station marks both; finishing returns 1 kg and the balance updates", async () => {
  await plant();
  const card = must(await api.savePantone({ label: "186 C", official: OFFICIAL, ours: OURS, balanceKg: 1.5 }));
  assert.equal(card.corrected, true, "ours differs from the official — kept as a correction");
  const a = await printJob("PMS 186 C בלוגו");
  let mine = must(await api.jobPantones(a.id));
  assert.equal(mine.length, 1);
  assert.equal(mine[0]!.label, "186 C");
  assert.deepEqual(mine[0]!.card!.official, OFFICIAL, "official for reference");
  assert.deepEqual(mine[0]!.card!.ours, OURS, "ours for use");
  assert.equal(mine[0]!.card!.balanceKg, 1.5);
  assert.deepEqual(mine[0]!.sharedWith, []);

  // עבודה שנייה עם אותו פנטון (כתיב אחר) בתחנה, ועבודה עם פנטון אחר
  const b = await printJob("186C");
  const c = await printJob("286 U");
  mine = must(await api.jobPantones(a.id));
  assert.deepEqual(mine[0]!.sharedWith.map((s) => s.woNo), [b.jobNo], "marked on the first");
  assert.deepEqual(must(await api.jobPantones(b.id))[0]!.sharedWith.map((s) => s.woNo), [a.jobNo], "and on the second");
  assert.deepEqual(must(await api.jobPantones(c.id))[0]!.sharedWith, []);
  const shares = must(await api.pantoneShares());
  assert.deepEqual(Object.keys(shares).sort(), [a.id, b.id].sort());

  // סיום: חזר 1 ק״ג (היתרה נלקחה לעבודה) — היתרה 1
  fails(await api.returnPantones({ woId: a.id, items: [{ label: "186 C", kg: 1.2, took: true }] }), /חצי/);
  fails(await api.returnPantones({ woId: a.id, items: [{ label: "286 U", kg: 1, took: false }] }), /לא שייך/, "never into another pantone");
  const back = must(await api.returnPantones({ woId: a.id, items: [{ label: "186 C", kg: 1, took: true }] }));
  assert.equal(back[0]!.balanceKg, 1);
  assert.equal(back[0]!.lastWoNo, a.jobNo);
  assert.ok(back[0]!.lastUsedAt);
  // בפעם הבאה עם 186 — היתרה מוצגת
  assert.equal(must(await api.jobPantones(b.id))[0]!.card!.balanceKg, 1);
  // עבודה שלא לקחה מהמחסן: מה שחזר מתווסף
  assert.equal(must(await api.returnPantones({ woId: b.id, items: [{ label: "186C", kg: 0.5, took: false }] }))[0]!.balanceKg, 1.5);
  const hist = must(await api.getPantone(card.id)).moves.filter((m) => m.kind === "return");
  assert.deepEqual(hist.map((m) => m.balanceAfter), [1.5, 1]);
});

test("our formula from the station (after approval) does not overwrite the official; only for the job's own pantone", async () => {
  await plant();
  must(await api.savePantone({ label: "186 C", official: OFFICIAL, ours: null, balanceKg: null }));
  const a = await printJob("186 C");
  fails(await api.setOurFormula({ woId: a.id, label: "186 C", bases: [{ base: "Rubine Red", pct: 90 }] }), /100/);
  fails(await api.setOurFormula({ woId: a.id, label: "286 C", bases: OURS }), /לא מופיע/);
  const saved = must(await api.setOurFormula({ woId: a.id, label: "186 C", bases: OURS }));
  assert.deepEqual(saved.ours, OURS);
  assert.deepEqual(saved.official, OFFICIAL, "official kept");
  assert.equal(saved.oursWoNo, a.jobNo);
  assert.equal(saved.corrected, true);
  // פק״ע חדשה בלי קשר עם אותו פנטון: הפורמולה שלנו מוצעת
  const later = await printJob("PMS 186 C");
  assert.deepEqual(must(await api.jobPantones(later.id))[0]!.card!.ours, OURS);
});

test("pantone store: search by number, filter by last use, a job without pantones has none", async () => {
  await plant();
  must(await api.savePantone({ label: "186 C", official: OFFICIAL, ours: null, balanceKg: 2 }));
  must(await api.savePantone({ label: "032 U", official: null, ours: null, balanceKg: 0.5 }));
  const a = await printJob("186 C");
  must(await api.returnPantones({ woId: a.id, items: [{ label: "186 C", kg: 0.5, took: true }] }));
  assert.deepEqual(must(await api.listPantones({ q: "186" })).map((p) => p.label), ["186 C"]);
  assert.deepEqual(must(await api.listPantones({ q: "PMS 032" })).map((p) => p.label), ["032 U"]);
  assert.deepEqual(must(await api.listPantones({ used: "30" })).map((p) => p.label), ["186 C"]);
  assert.deepEqual(must(await api.listPantones({ used: "never" })).map((p) => p.label), ["032 U"]);
  fails(await api.savePantone({ label: "186 C", official: null, ours: null, balanceKg: 0.7 }), /חצי/);
  const none = await printJob("");
  assert.deepEqual(must(await api.jobPantones(none.id)), []);
});

test("handwritten formula photo: read by xAI and returned for approval only — nothing is saved", async () => {
  await plant();
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "test-key";
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ pantone: "186 C", bases: [{ base: "Rubine Red", pct: 45 }, { base: "Warm Red", pct: 55 }] }) } }] }), { status: 200 })) as typeof fetch;
  try {
    const read = must(await api.readPantonePhoto({ image: "AAAA", mime: "image/jpeg" }));
    assert.equal(read.label, "186 C");
    assert.deepEqual(read.bases, [{ base: "Rubine Red", pct: 45 }, { base: "Warm Red", pct: 55 }]);
    assert.equal(read.problem, "");
    assert.equal(must(await api.listPantones({ q: "186" })).length, 0, "not saved before approval");
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
  }
});

test("handwritten 7527 (photo at 90°): the prompt asks for parts as written, any orientation, no standard formula — צהוב פרוצס 10, שחור P 20, שקוף 1000 become 0.97 / 1.94 / 97.09 %, not Warm Gray", async () => {
  await plant();
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "test-key";
  let sent: any = null;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body ?? "{}"));
    const reply = { pantone: "7527", bases: [{ base: "צהוב פרוצס", parts: 10 }, { base: "שחור P", parts: 20 }, { base: "שקוף", parts: 1000 }] };
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const read = must(await api.readPantonePhoto({ image: "AAAA", mime: "image/jpeg" }));
    const prompt = String(sent.messages[0].content);
    for (const part of ["rotated, upside down, or at 90 degrees", "Do not guess a standard Pantone formula", "The numbers are parts, not percentages. Do not convert.", "Do not force the total to 100", "צהוב פרוצס, שחור P, שקוף"]) {
      assert.ok(prompt.includes(part), `prompt has: ${part}`);
    }
    assert.equal(read.label, "7527");
    assert.deepEqual(read.parts, [{ base: "צהוב פרוצס", parts: 10 }, { base: "שחור P", parts: 20 }, { base: "שקוף", parts: 1000 }], "as written");
    assert.deepEqual(read.bases, [{ base: "צהוב פרוצס", pct: 0.97 }, { base: "שחור P", pct: 1.94 }, { base: "שקוף", pct: 97.09 }]);
    assert.equal(read.problem, "", "sums to 100");
    assert.ok(!read.bases.some((b) => /warm gray/i.test(b.base)));
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
  }
});

test("parts to percent: exact 100 after rounding (1:1:1 → 33.34 / 33.33 / 33.33); empty or zero rows dropped", async () => {
  const { partsToPct } = await import("@/lib/mes/rules/pantone");
  const thirds = partsToPct([{ base: "a", parts: 1 }, { base: "b", parts: 1 }, { base: "c", parts: 1 }]);
  assert.equal(Math.round(thirds.reduce((s, l) => s + l.pct, 0) * 100) / 100, 100);
  assert.deepEqual(partsToPct([{ base: "", parts: 5 }, { base: "x", parts: 0 }]), []);
  assert.deepEqual(partsToPct([{ base: "Rubine Red", parts: 45 }, { base: "Warm Red", parts: 55 }]), [{ base: "Rubine Red", pct: 45 }, { base: "Warm Red", pct: 55 }]);
});

test("pantones from the old system (three years, the 'colors' field — usually P186, not always): a list per pantone without importing jobs; cards open, last use moves forward only; a new run replaces the list", async () => {
  const p = await plant();
  const { applyBatch } = await import("@/modules/legacy/server/sync.server");
  const jobsBefore = Number(((await raw(`select count(*)::int as n from work_orders where plant_id = $1`, [p.plantId]))[0] as any).n);
  const send = (rows: object[], first = true) =>
    applyBatch(p.plantId, "live", { runId: `pt-${crypto.randomUUID()}`, first, last: true, users: [], catalog: [], pos: [], pantoneUses: rows as never, pantoneUsesReset: first });
  const r = await send([
    { POID: "230001", Colors: "P186 + P485C", CustomerName: "יקב ישן", CatalogID: "BOX-1", UsedAt: "2024-02-01T10:00:00.000", Qty: 5000 },
    { POID: "230002", Colors: "P 186", CustomerName: "יקב אחר", CatalogID: "BOX-2", UsedAt: "2025-05-03T08:00:00.000", Qty: 2000 },
    { POID: "230003", Colors: "פנטון 7737 ושחור", CustomerName: "מזון", CatalogID: "BOX-3", UsedAt: "2023-11-11T00:00:00.000", Qty: 100 },
    { POID: "230004", Colors: "שחור בלבד", CustomerName: "בלי פנטון", CatalogID: "BOX-4", UsedAt: "2024-01-01T00:00:00.000", Qty: 1 },
  ]);
  assert.equal(r.pantoneUses, 4, "186 ×2, 485 C, 7737 — 'שחור בלבד' is not a pantone");
  const list = must(await api.listPantones({}));
  const card = (label: string) => list.find((c) => c.label === label);
  assert.deepEqual([card("186")?.legacyJobs, card("485 C")?.legacyJobs, card("7737")?.legacyJobs], [2, 1, 1]);
  assert.deepEqual([card("186")?.lastUsedAt.slice(0, 10), card("186")?.lastWoNo], ["2025-05-03", "230002"]);
  const detail = must(await api.getPantone(card("186")!.id));
  assert.deepEqual(detail.legacy.map((u) => [u.woNo, u.customer, u.usedOn, u.colors]), [
    ["230002", "יקב אחר", "2025-05-03", "P 186"],
    ["230001", "יקב ישן", "2024-02-01", "P186 + P485C"],
  ]);
  assert.equal(Number(((await raw(`select count(*)::int as n from work_orders where plant_id = $1`, [p.plantId]))[0] as any).n), jobsBefore, "no jobs imported");
  // שימוש חדש בתחנה (מאוחר יותר) לא נדרס על ידי הישנה
  await raw(`update pantones set last_used_at = '2026-10-01', last_wo_no = '245999' where plant_id = $1 and code = '186' and coated = ''`, [p.plantId]);
  await send([{ POID: "230005", Colors: "P186", CustomerName: "שוב", CatalogID: "BOX-5", UsedAt: "2025-09-09T00:00:00.000", Qty: 10 }]);
  const after = must(await api.listPantones({ q: "186" })).find((c) => c.label === "186")!;
  assert.deepEqual([after.lastUsedAt.slice(0, 10), after.lastWoNo, after.legacyJobs], ["2026-10-01", "245999", 1], "a new run replaces the list; a later station use stays");
});

test("print station: the official formula (from the book) can be entered too — saved as official, ours untouched; ours still separate", async () => {
  await plant();
  const j = await printJob("PMS 7737 C");
  const official = [{ base: "Yellow", pct: 60 }, { base: "Green", pct: 40 }];
  const card = must(await api.setOurFormula({ woId: j.id, label: "7737 C", bases: official, kind: "official" }));
  assert.deepEqual([card.official, card.ours], [official, []]);
  const ours = [{ base: "Yellow", pct: 55 }, { base: "Green", pct: 45 }];
  const after = must(await api.setOurFormula({ woId: j.id, label: "7737 C", bases: ours }));
  assert.deepEqual([after.official, after.ours, after.corrected], [official, ours, true]);
  const moves = must(await api.getPantone(after.id)).moves.map((m) => m.kind);
  assert.deepEqual(moves.sort(), ["official", "ours"]);
});

test("usage estimate: the printer says how many kg per 1,000 sheets for each Pantone of the job — saved in the print instructions (shown to him), updated later, only for the job's Pantones", async () => {
  await plant();
  const j = await printJob("P186 + P485C");
  let mine = must(await api.jobPantones(j.id));
  assert.deepEqual(mine.map((p) => [p.label, p.kgPer1000]), [["186", null], ["485 C", null]], "not asked yet");
  must(await api.savePantoneUsage({ woId: j.id, label: "186", kgPer1000: 1.5 }));
  must(await api.savePantoneUsage({ woId: j.id, label: "485 C", kgPer1000: 0.5 }));
  must(await api.savePantoneUsage({ woId: j.id, label: "186", kgPer1000: 2 }));
  mine = must(await api.jobPantones(j.id));
  assert.deepEqual(mine.map((p) => [p.label, p.kgPer1000]), [["186", 2], ["485 C", 0.5]]);
  const traits = JSON.parse(((await raw(`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = $1`, [j.id]))[0] as any).center_traits);
  assert.equal(traits.print.pantoneKg, "186: 2 · 485 C: 0.5", "in the print instructions");
  assert.equal(traits.print.pantones, "P186 + P485C", "the Pantones text is untouched");
  fails(await api.savePantoneUsage({ woId: j.id, label: "7737", kgPer1000: 1 }), /לא מופיע בפקע/);
  fails(await api.savePantoneUsage({ woId: j.id, label: "186", kgPer1000: 0 }), /גדול מאפס/);
  const moves = must(await api.getInquiry(j.id)).movements.filter((m) => m.kind === "trait").map((m) => m.summary);
  assert.ok(moves.some((s) => /הערכת צריכת פנטון 186: 1\.5 → 2 ק״ג ל־1000 גיליון/.test(s)), JSON.stringify(moves));
});

test("instructions field and the ink store (owner 9.11, 190766): P647 finds 647, and only a manager of print or prepress may add one from there", async () => {
  const uid = `pi-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל הוספת צבע" }));
  must(await api.savePantone({ label: "647 C", official: null, ours: null, balanceKg: null }));
  const found = must(await traitStoreOptions({ store: "pantone", q: "P647", check: [] }));
  assert.deepEqual(found.options.map((o) => o.value), ["647 C"], "the P the plant writes before the number");
  assert.equal(found.canAddInk, true);
  assert.equal(must(await traitStoreOptions({ store: "die", q: "", check: [] })).canAddInk, false, "only the ink store");
  await raw(`update members set role = 'operator', roles = '' where user_id = $1`, [uid]);
  assert.equal(must(await traitStoreOptions({ store: "pantone", q: "", check: [] })).canAddInk, false, "a worker sees no add button");
});
