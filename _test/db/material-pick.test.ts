// MATERIAL-PICK (the owner 30.11: "מק"ט לא זוהה", 9887222212000 במקום 988722212000, והטיוטה לא הראתה את האפשרויות מהמייל):
// 1. התאמת קודים בעריכה אחת · 2. האפשרויות עוברות לשורת ההזמנה · 3. לולאת למידה · 4. חיפוש כשאין מה להציע.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";
import { matchCodes, normCode, oneEdit, searchItems, type MaterialLabel, type PurchasedItem } from "@/lib/mes/rules/material-match";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const item = (itemKey: string, itemName: string, extra: Partial<PurchasedItem> = {}): PurchasedItem => ({
  itemKey,
  itemName,
  alterNum: "",
  orders: 1,
  details: "",
  docId: 70000,
  number: 14423,
  date: "2026-11-09",
  due: null,
  accountKey: "21500",
  accountName: 'לקוח כה הפצות בע"מ',
  qty: 2400,
  price: 4.9,
  currency: 'ש"ח',
  ...extra,
});
const RIGHT = item("988722212000", "דבק למינטור 727 (MIT1398)", { alterNum: "MIT1398" });
const LABEL: MaterialLabel = { product: "TG-727", manufacturer: "", codes: ["9887222212000"] };

test("step 1: a label code is matched against item keys: exact after normalizing, or one digit off on 8+ digits, and only when exactly one item answers (the owner's case: 9887222212000 -> 988722212000)", () => {
  assert.equal(oneEdit("9887222212000", "988722212000"), true, "one digit inserted");
  assert.equal(oneEdit("988722212000", "9887222212000"), true, "one digit deleted");
  assert.equal(oneEdit("988722212001", "988722212000"), true, "one digit substituted");
  assert.equal(oneEdit("988722212000", "988722212000"), false);
  assert.equal(oneEdit("98872221200", "988722212000"), true);
  assert.equal(oneEdit("9887222120", "988722212000"), false, "two edits");
  assert.equal(normCode("988-722 212.000"), "988722212000");

  const others = [item("979094", "קרטון"), item("SH02", "מבלט")];
  const hit = matchCodes(LABEL, [...others, RIGHT]);
  assert.equal(hit?.item.itemKey, "988722212000", "identified from the extra digit");
  assert.equal(hit?.exact, false);
  assert.equal(matchCodes({ ...LABEL, codes: ["988-722-212-000"] }, [...others, RIGHT])?.exact, true, "exact, in another spelling");
  assert.equal(matchCodes({ ...LABEL, codes: ["MIT-1398"] }, [...others, RIGHT])?.item.itemKey, "988722212000", "the other code");
  // two items one digit away: nobody is identified
  assert.equal(matchCodes(LABEL, [...others, RIGHT, item("9887222212009", "דבק אחר")]), null, "two near items");
  // a short code is never fuzzy
  assert.equal(matchCodes({ ...LABEL, codes: ["12345"] }, [item("12346", "x")]), null);
  assert.equal(matchCodes({ ...LABEL, codes: ["12345"] }, [item("12345", "x")])?.exact, true);
  assert.equal(matchCodes(null, [RIGHT]), null);
  // an exact hit wins over a near one
  assert.equal(matchCodes({ ...LABEL, codes: ["988722212000"] }, [RIGHT, item("9887222120001", "near")])?.item.itemKey, "988722212000");
});

test("step 4 rule: the search finds by code or name, in any spelling", () => {
  const items = [RIGHT, item("SH02", "מבלט"), item("MIT429", "דבק חם")];
  assert.deepEqual(searchItems(items, "988-722").map((i) => i.itemKey), ["988722212000"]);
  assert.deepEqual(searchItems(items, "דבק").map((i) => i.itemKey).sort(), ["988722212000", "MIT429"]);
  assert.deepEqual(searchItems(items, "mit1398").map((i) => i.itemKey), ["988722212000"], "the other code");
  assert.deepEqual(searchItems(items, "  "), []);
});

async function setup() {
  const owner = `mp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל בחירה" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  pu.usePoRates(async (cs) => Object.fromEntries(cs.map((c) => [c, 3.9])));
  const request = async (label: MaterialLabel | null, name: string, hashItem: unknown) => {
    // חומר אחד לכל שם בתחנה (אינדקס ייחודי): בקשה חוזרת היא אותו חומר
    const same = (await raw(`select id from station_materials where plant_id = $1 and center_id = 'die' and lower(name) = lower($2)`, [p.plantId, name]))[0] as { id: string } | undefined;
    const mat = same?.id ?? crypto.randomUUID();
    if (!same) await raw(`insert into station_materials (id, plant_id, center_id, name, label) values ($1, $2, 'die', $3, $4::jsonb)`, [mat, p.plantId, name, label ? JSON.stringify(label) : null]);
    const req = crypto.randomUUID();
    await raw(`insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by, requested_by_name, sent_at, hash_item) values ($1, $2, 'die', $3, 2, $4, 'משה', now(), $5::jsonb)`, [req, p.plantId, mat, owner, JSON.stringify(hashItem)]);
    return req;
  };
  return { p, owner, request };
}

const NAME = "קוביה לדבק מכונת הצמדה";

test("steps 2 + 3: the options travel to the draft line; one tap fills item, supplier, price and last purchase and is saved; the next request with the same label or name is identified from memory with no AI", async () => {
  const f = await setup();
  const ai = await import("@/lib/mes/ai/material-label.server");
  const mi = await import("@/lib/mes/material-item.server");
  const calls = { reads: 0, picks: 0 };
  ai.useMaterialAi({ read: async () => (calls.reads++, null), pick: async () => (calls.picks++, null) });
  try {
    const unidentified = { status: "maybe", at: new Date().toISOString(), label: LABEL, item: null, via: "", hits: [], candidates: [RIGHT], note: "", searched: 90 };
    const r1 = await f.request(LABEL, NAME, unidentified);
    const { id } = must(await pu.purchaseDraft({ requestIds: [r1] }));
    let o = must(await pu.purchaseOrder(id));
    const line = o.lines[0]!;
    assert.equal(line.itemKey, "", "the draft line has no item (the old behaviour)");
    assert.equal(o.head.supplierKey, "", "and no supplier");
    assert.deepEqual(line.options.map((x) => [x.itemKey, x.accountName, x.price, x.number]), [["988722212000", 'לקוח כה הפצות בע"מ', 4.9, 14423]], "the option from the mail is on the line");

    o = must(await pu.purchaseChooseItem({ id, lineId: line.id!, itemKey: "988722212000", save: true }));
    const chosen = o.lines[0]!;
    assert.equal(chosen.itemKey, "988722212000");
    assert.equal(chosen.itemName, RIGHT.itemName);
    assert.equal(chosen.price, 4.9);
    assert.equal(chosen.lastPrice, 4.9);
    assert.equal(chosen.lastNumber, 14423);
    assert.equal(o.head.supplierKey, "21500", "the supplier, since the draft had none");
    assert.deepEqual(chosen.options, [], "the chosen item is not offered again");

    // נשמר בזיכרון של המפעל: לפי קוד התווית ולפי השם
    const keys = (await raw(`select label_key, source from material_item_index where plant_id = $1 order by label_key`, [f.p.plantId])) as { label_key: string; source: string }[];
    assert.ok(keys.some((k) => k.label_key === "code:9887222212000" && k.source === "manual"), "by label code");
    assert.ok(keys.some((k) => k.label_key.startsWith("name:die:")), "by name");

    // הבקשה הבאה: אותה תווית, ואחת בלי תווית עם אותו שם: מזוהות מהזיכרון, בלי AI
    const r2 = await f.request({ product: "TG 727", manufacturer: "", codes: ["9887222212000"] }, "דבק", { status: "none" });
    const second = await mi.locateMaterialItem({ plantId: f.p.plantId, userId: f.owner, requestId: r2 });
    assert.equal(second?.status, "found");
    assert.equal(second?.item?.itemKey, "988722212000");
    const r3 = await f.request(null, NAME, { status: "none" });
    const third = await mi.locateMaterialItem({ plantId: f.p.plantId, userId: f.owner, requestId: r3 });
    assert.equal(third?.status, "found", "the same name");
    assert.equal(third?.item?.itemKey, "988722212000");
    assert.deepEqual(calls, { reads: 0, picks: 0 }, "no AI call at all");

    // "להבא שמור" כבוי: נבחר, ולא נשמר
    const other = await f.request({ product: "XY 9", manufacturer: "", codes: ["5550001112"] }, "חומר אחר", { ...unidentified, label: null, candidates: [RIGHT] });
    const d2 = must(await pu.purchaseDraft({ requestIds: [other] }));
    const o2 = must(await pu.purchaseOrder(d2.id));
    must(await pu.purchaseChooseItem({ id: d2.id, lineId: o2.lines[0]!.id!, itemKey: "988722212000", save: false }));
    assert.equal((await raw(`select 1 from material_item_index where plant_id = $1 and label_key = 'code:5550001112'`, [f.p.plantId])).length, 0, "not saved");
  } finally {
    ai.useMaterialAi(null);
  }
});

test("step 4: nothing offered, so the line searches the plant's purchased items; the chosen item is saved and the next request with that name is identified", async () => {
  const f = await setup();
  const ai = await import("@/lib/mes/ai/material-label.server");
  const mi = await import("@/lib/mes/material-item.server");
  const calls = { reads: 0, picks: 0 };
  ai.useMaterialAi({ read: async () => (calls.reads++, null), pick: async () => (calls.picks++, null) });
  try {
    const rows = [RIGHT, item("MIT429", "דבק חם", { accountKey: "21728", accountName: "לקוח ז" })];
    for (const i of rows) await raw(`insert into material_items (plant_id, item_key, item_name, last_order) values ($1, $2, $3, $4::jsonb)`, [f.p.plantId, i.itemKey, i.itemName, JSON.stringify(i)]);
    const r1 = await f.request(null, "מסטיק מיוחד", { status: "none", at: new Date().toISOString(), label: null, item: null, via: "", hits: [], candidates: [], note: "", searched: 90 });
    const { id } = must(await pu.purchaseDraft({ requestIds: [r1] }));
    let o = must(await pu.purchaseOrder(id));
    assert.deepEqual(o.lines[0]!.options, [], "nothing offered");
    assert.deepEqual(must(await pu.purchaseSearchItems({ q: "mit 429" })).map((x) => x.itemKey), ["MIT429"], "by code");
    assert.deepEqual(must(await pu.purchaseSearchItems({ q: "דבק" })).map((x) => x.itemKey).sort(), ["988722212000", "MIT429"], "by name");
    o = must(await pu.purchaseChooseItem({ id, lineId: o.lines[0]!.id!, itemKey: "MIT429", save: true }));
    assert.equal(o.lines[0]!.itemKey, "MIT429");
    assert.equal(o.head.supplierName, "לקוח ז");

    const r2 = await f.request(null, "מסטיק מיוחד", { status: "none" });
    const next = await mi.locateMaterialItem({ plantId: f.p.plantId, userId: f.owner, requestId: r2 });
    assert.equal(next?.item?.itemKey, "MIT429", "the manual pick is used next time");
    assert.equal(calls.picks + calls.reads, 0);

    // שינוי המק"ט בשורה (לא אפשרות ולא חיפוש) נלמד גם הוא
    const r3 = await f.request(null, "סרט מיוחד", { status: "none", candidates: [] });
    const d3 = must(await pu.purchaseDraft({ requestIds: [r3] }));
    const o3 = must(await pu.purchaseOrder(d3.id));
    must(await pu.purchaseOrderSave({ id: d3.id, head: o3.head, lines: o3.lines.map((l) => ({ ...l, itemKey: "988722212000" })) }));
    const r4 = await f.request(null, "סרט מיוחד", { status: "none" });
    assert.equal((await mi.locateMaterialItem({ plantId: f.p.plantId, userId: f.owner, requestId: r4 }))?.item?.itemKey, "988722212000", "an edited item key is learned");
  } finally {
    ai.useMaterialAi(null);
  }
});
