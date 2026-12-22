// אשף ההקמה, שלב "שדות לכל תחנה" (the owner 9.12: "אתה תציע את מה שאצלי היום, אבל יש אופציה להוספה או הסרה"):
// ההצעה = השדות בפועל של מפעל הייחוס (הגדרות בלבד), עריכה נשמרת רק למפעל החדש, והסרת שדה לא שוברת אף מסך שקורא אותו.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { techSheetFor } from "@/lib/mes/api/tech-sheet";
import { listTraitFields, saveTraitFields } from "@/lib/mes/api/trait-fields";
import { proposalFor, proposeStationFields, referencePlantId } from "@/lib/mes/api/setup-fields";
import { findOpenFixes } from "@/modules/legacy/server/open-fix.server";
import { jobInstructions, loadTraits, saveTraits } from "@/lib/mes/traits-api";
import { emptyQuote, type StepId } from "@/lib/mes/quote";
import { controlOf, definitionOf, kindOf } from "@/lib/mes/rules/setup-fields";
import { defaultFields } from "@/lib/mes/traits";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp): void {
  assert.equal(r.ok, false, "expected failure, got ok");
  assert.match((r as { error: string }).error, re);
}

async function plant(name: string) {
  const owner = `sf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name }));
  const userOf = async (n: string) => ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2 order by m.created_at desc limit 1`, [n, p.plantId]))[0] as any).user_id as string;
  const worker = async (n: string, machine: string) => {
    asUser(owner);
    must(await api.createOperator({ name: n, username: `w${crypto.randomUUID().slice(0, 6)}`, password: "12345678", role: "operator", machineIds: [`${p.plantId}-${machine}`] }));
    return userOf(n);
  };
  const manager = async (n: string, roles: string[]) => {
    asUser(owner);
    must(await api.createOperator({ name: n, email: `${crypto.randomUUID().slice(0, 6)}@t.test`, password: "12345678", role: "manager", roles: roles as never }));
    return userOf(n);
  };
  const job = async (customer = "לקוח אשף") => {
    asUser(owner);
    const jobNo = String(650000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `SF-${jobNo}`, description: "קופסה", qty: 1000, gross: 1000, dueDate: "2026-12-30" }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId: id, centers: ["paper", "print", "die", "glue", "pack"] }));
    return { id, orderId, jobNo };
  };
  return { owner, plantId: p.plantId, worker, manager, job };
}

/** 0343 (#469) gives every existing plant edition 'internal'. For the "no reference" cases every plant is set to 'pilot' for the call, then
 *  restored (release-1209: the batch has 0343, the branch alone did not). */
const hasEdition = async () => ((await raw(`select 1 from information_schema.columns where table_name = 'plants' and column_name = 'edition'`)) as unknown[]).length > 0;
async function noInternal<T>(fn: () => Promise<T>): Promise<T> {
  if (!(await hasEdition())) return fn();
  const saved = (await raw(`select id, edition from plants`)) as { id: string; edition: string }[];
  await raw(`update plants set edition = 'pilot'`);
  try {
    return await fn();
  } finally {
    for (const r of saved) await raw(`update plants set edition = $2 where id = $1`, [r.id, r.edition]);
  }
}

const fieldsOf = (stations: { centerId: string; fields: { key: string }[] }[], centerId: string) => stations.find((s) => s.centerId === centerId)?.fields ?? [];
const traitRows = async (plantId: string) => (await raw(`select center_id, key, label from trait_fields where plant_id = $1 order by center_id, position`, [plantId])) as { center_id: string; key: string; label: string }[];

test("proposal = the reference plant's EFFECTIVE fields (overrides over the code defaults: labels, types, options, worker flag, order); other stations keep the code defaults", async () => {
  const ref = await plant("מפעל ייחוס אשף");
  process.env.GOLD_REFERENCE_PLANT_ID = ref.plantId;
  asUser(ref.owner);
  const die = must(await listTraitFields()).find((s) => s.centerId === "die")!;
  must(
    await saveTraitFields({
      centerId: "die",
      fields: [
        { key: "", label: "בדיקת איכות שלנו", control: "combo", options: ["עבר", "לא עבר"], workerEdit: true },
        ...die.fields.filter((f) => f.key !== "emboss").map((f) => (f.key === "strip" ? { ...f, label: "פירוק מתוקן", workerEdit: true } : f)),
      ],
    }),
  );
  const neu = await plant("מפעל חדש אשף");
  asUser(neu.owner);
  const res = must(await proposeStationFields({ centerIds: ["die", "print", "pack"] }));
  assert.equal(res.source, "reference");
  const dieFields = fieldsOf(res.stations, "die") as ReturnType<typeof defaultFields>;
  assert.equal(dieFields[0]!.label, "בדיקת איכות שלנו", "the reference's order: its own field first");
  assert.deepEqual(dieFields[0]!.options, ["עבר", "לא עבר"]);
  assert.equal(dieFields[0]!.workerEdit, true);
  assert.ok(!dieFields.some((f) => f.key === "emboss"), "what the reference removed is not proposed");
  const strip = dieFields.find((f) => f.key === "strip")!;
  assert.equal(strip.label, "פירוק מתוקן");
  assert.equal(strip.workerEdit, true);
  assert.deepEqual(fieldsOf(res.stations, "print").map((f) => f.key), defaultFields("print").map((f) => f.key), "an untouched station = the code defaults");
  assert.equal((dieFields.find((f) => f.key === "dot") as any).store, "die", "store fields keep their store");

  // בלי מפעל ייחוס — ברירות המחדל שבקוד
  delete process.env.GOLD_REFERENCE_PLANT_ID;
  const fallback = must(await noInternal(() => proposeStationFields({ centerIds: ["die"] })));
  assert.equal(fallback.source, "defaults");
  assert.deepEqual(fieldsOf(fallback.stations, "die").map((f) => f.key), defaultFields("die").map((f) => f.key));
  process.env.GOLD_REFERENCE_PLANT_ID = "no-such-plant";
  assert.equal(must(await proposeStationFields({ centerIds: ["die"] })).source, "defaults", "a configured id that is not a plant is no reference");
  delete process.env.GOLD_REFERENCE_PLANT_ID;
});

test("plants.edition = 'internal' names the reference (when the column exists); a plant never proposes from itself", async () => {
  const ref = await plant("מפעל פנימי אשף");
  const sql = await getSql();
  const had = await hasEdition();
  if (!had) {
    assert.equal(await referencePlantId(sql), null, "no column, no setting: no reference");
    await raw(`alter table plants add column if not exists edition text not null default ''`);
  }
  const saved = (await raw(`select id, edition from plants`)) as { id: string; edition: string }[];
  await raw(`update plants set edition = 'pilot'`);
  assert.equal(await referencePlantId(sql), null, "no internal plant, no setting: no reference");
  await raw(`update plants set edition = 'internal' where id = $1`, [ref.plantId]);
  assert.equal(await referencePlantId(sql), ref.plantId);
  const other = await plant("מפעל ייחוס בהגדרה");
  process.env.GOLD_REFERENCE_PLANT_ID = other.plantId;
  assert.equal(await referencePlantId(sql), other.plantId, "the setting wins over edition (0343 makes every existing plant 'internal')");
  delete process.env.GOLD_REFERENCE_PLANT_ID;
  asUser(ref.owner);
  assert.equal(must(await proposeStationFields({ centerIds: ["die"] })).source, "defaults", "the reference itself is not 'a new plant': code defaults");
  const neu = await plant("מפעל חדש אחרי עמודה");
  asUser(ref.owner);
  must(await saveTraitFields({ centerId: "die", fields: [{ key: "", label: "רק אצל הפנימי", control: "text" }] }));
  asUser(neu.owner);
  assert.deepEqual(fieldsOf(must(await proposeStationFields({ centerIds: ["die"] })).stations, "die").map((f: any) => f.label), ["רק אצל הפנימי"]);
  for (const r of saved) await raw(`update plants set edition = $2 where id = $1`, [r.id, r.edition]);
  if (!had) await raw(`alter table plants drop column edition`);
});

test("only field DEFINITIONS are copied: no job values, customers, Pantone / die store contents reach the proposal", async () => {
  const ref = await plant("מפעל ייחוס ערכים");
  process.env.GOLD_REFERENCE_PLANT_ID = ref.plantId;
  await raw(`insert into pantones (id, plant_id, code, coated, balance_kg) values ($1, $2, 'SECRETPAN777', 'C', 9.5)`, [crypto.randomUUID(), ref.plantId]);
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, 'DOT 9988776', '9988776', 'stock', 'מדף סודי')`, [crypto.randomUUID(), ref.plantId]);
  const j = await ref.job("לקוח סודי בע״מ");
  must(await saveTraits({ woId: j.id, centerId: "print", values: { pantones: "SECRETPAN777 C", face: "SECRETFACE" } }));
  asUser(ref.owner);
  must(await saveTraitFields({ centerId: "print", fields: [{ key: "pantones", label: "פנטונים", control: "store", store: "pantone" }, { key: "", label: "שדה שלנו", control: "text" }] }));
  const neu = await plant("מפעל חדש ללא ערכים");
  asUser(neu.owner);
  const json = JSON.stringify(must(await proposeStationFields({ centerIds: ["paper", "print", "die", "glue", "pack", "ship"] })));
  for (const secret of ["SECRETPAN777", "SECRETFACE", "9988776", "מדף סודי", "לקוח סודי", j.jobNo, ref.plantId, "ערכים"]) assert.ok(!json.includes(secret), `leaked: ${secret}`);
  assert.deepEqual(
    Object.keys(definitionOf({ key: "a", label: "b", control: "combo", options: ["x"], workerEdit: true, ...({ value: "leak", plant_id: "p" } as object) })).sort(),
    ["control", "key", "label", "options", "workerEdit"],
    "definitionOf keeps only definition properties",
  );
  delete process.env.GOLD_REFERENCE_PLANT_ID;
});

test("edits are saved only to the new plant (saveTraitFields); the reference and its stations are untouched; reset-to-proposal re-reads the reference", async () => {
  const ref = await plant("מפעל ייחוס שמירה");
  process.env.GOLD_REFERENCE_PLANT_ID = ref.plantId;
  asUser(ref.owner);
  must(await saveTraitFields({ centerId: "glue", fields: [{ key: "", label: "הדבקה שלנו", control: "text", workerEdit: true }] }));
  const before = await traitRows(ref.plantId);
  const neu = await plant("מפעל חדש שמירה");
  asUser(neu.owner);
  const proposal = must(await proposeStationFields({ centerIds: ["glue"] }));
  const proposed = fieldsOf(proposal.stations, "glue") as ReturnType<typeof defaultFields>;
  const saved = must(await saveTraitFields({ centerId: "glue", fields: [...proposed, { key: "", label: "שדה שהוספתי", control: "combo", options: ["א", "ב"] }] }));
  assert.equal(saved.length, proposed.length + 1);
  assert.deepEqual(await traitRows(ref.plantId), before, "the reference plant did not change");
  assert.deepEqual((await traitRows(neu.plantId)).map((r) => r.label), ["הדבקה שלנו", "שדה שהוספתי"]);
  // "חזרה להצעה המקורית": קוראים שוב — ההצעה לא הושפעה מהעריכה במפעל החדש
  assert.deepEqual(must(await proposeStationFields({ centerIds: ["glue"] })), proposal);
  delete process.env.GOLD_REFERENCE_PLANT_ID;
});

test("roles and scoping: workers / sales are refused; only the asking plant's stations come back; unknown stations are ignored", async () => {
  const p = await plant("מפעל הרשאות אשף");
  const w = await p.worker("עובד אשף", "bobst");
  const sales = await p.manager("מכירות אשף", ["sales"]);
  const prod = await p.manager("ייצור אשף", ["production"]);
  const other = await plant("מפעל אחר אשף");
  asUser(w);
  fails(await proposeStationFields({ centerIds: ["die"] }), /מנהל/);
  asUser(sales);
  fails(await proposeStationFields({ centerIds: ["die"] }), /לא בתפקיד שלך/);
  asUser(prod);
  const res = must(await proposeStationFields({ centerIds: ["die", "nonexistent", "../etc"] }));
  assert.deepEqual(res.stations.map((s) => s.centerId), ["die"]);
  const all = must(await (proposeStationFields as unknown as (a: { data: { centerIds: null } }) => Promise<R<{ stations: { centerId: string }[] }>>)({ data: { centerIds: null } }));
  assert.ok(all.stations.length > 5 && all.stations.some((s) => s.centerId === "print"), "no list = every active station of the plant");
  assert.equal((await proposalFor(await getSql(), p.plantId, [])).stations.length, 0, "an empty list is no station");
  // תחנה שהוסרה מהמפעל לא מוצעת; שלב של מפעל אחר לא נראה
  asUser(other.owner);
  must(await api.createStage({ name: "שלב פרטי אחר" } as never).catch(() => ({ ok: true, data: null }) as never));
  const otherStations = must(await proposeStationFields({ centerIds: ["die"] })).stations;
  assert.ok(otherStations.every((s) => s.centerId === "die"));
  assert.deepEqual(kindOf({ control: "combo", options: ["לא", "כן"] }), "yesno");
  assert.deepEqual(controlOf("yesno", [], undefined), { control: "combo", options: ["לא", "כן"] });
  assert.deepEqual(controlOf("store", [], "die"), { control: "store", options: [], store: "die" });
});

const STEPS_ALL: StepId[] = ["print", "lam", "die", "glue", "strip", "pack", "plates"];

test("removing fields never breaks a screen that reads them: a plant that removed ALL print / paper / pack fields — instructions, release «הצג מאפיינים», job card, station, tech sheet, quote→job, legacy import", async () => {
  const p = await plant("מפעל שהסיר שדות");
  const j = await p.job();
  asUser(p.owner);
  must(await saveTraits({ woId: j.id, centerId: "print", values: { pantones: "186 C", face: "4" } }));
  must(await saveTraits({ woId: j.id, centerId: "paper", values: { gsm: "300", sheetSize: "72/102" } }));
  must(await saveTraits({ woId: j.id, centerId: "pack", values: { perCarton: "250", type: "קרטון" } }));
  for (const centerId of ["print", "paper", "pack", "die", "glue"]) must(await saveTraitFields({ centerId, fields: [] }));

  assert.deepEqual(must(await api.getJobCard(j.id)).traits.filter((t) => ["die", "glue"].includes(t.centerId)).flatMap((t) => t.filled), [], "die / glue fields removed too: no rows, no crash");
  // הוראות לפקע / «הצג מאפיינים» בשחרור
  const view = must(await jobInstructions(j.id));
  assert.deepEqual(view.fields.print, []);
  assert.deepEqual(view.fields.paper, []);
  const load = must(await loadTraits(j.id));
  assert.deepEqual(load.fields.pack, []);
  // שמירה בתחנה שהסירה את השדות: לא קורסת, והערך הישן נשאר בפקע
  fails(await saveTraits({ woId: j.id, centerId: "print", values: { pantones: "485 C" } }), /.+/);
  const stored = JSON.parse(((await raw(`select center_traits from orders where id = $1`, [j.orderId]))[0] as any).center_traits);
  assert.equal(stored.print.pantones, "186 C", "a removed field's value stays on the job");
  // כרטיס הפקע בשאילתא
  const card = must(await api.getJobCard(j.id));
  assert.ok(!card.traits.some((t) => t.centerId === "print" && t.filled.length), "no print rows");
  // תחנה (אחרי שחרור) — כולל תחנת אריזה בלי שדות
  must(await api.releaseWork([j.id]));
  await raw(`update route_steps set status = case center_id when 'pack' then 'active' else 'done' end where work_order_id = $1 and center_id <> 'ship'`, [j.id]);
  const st = must(await api.getStation(j.id));
  assert.equal(st.pack?.current.perCarton, "250", "the packing station still opens, with the values stored on the job");
  // דף טכני
  const tech = await techSheetFor(p.plantId, j.id, "בדיקה");
  assert.ok(tech);
  // הצעה → פקע
  const quote = { ...emptyQuote(), customer: `לקוח ${crypto.randomUUID().slice(0, 4)}`, description: "קופסה", tiers: [5000], qty: 5000, sale: [1.5], ups: 3, sheetW: 72, sheetL: 90, gsm: 325, paperId: "duplex-white", colors: 4, perCarton: 250, steps: Object.fromEntries(Object.keys(emptyQuote().steps).map((k) => [k, STEPS_ALL.includes(k as StepId)])) as never };
  const saved = must(await quotes.saveQuote({ input: quote, id: "" }));
  const done = must(await quotes.convertQuote({ id: saved.id, tier: 0 }));
  assert.deepEqual(must(await loadTraits(done.woId)).fields.print, []);
  // ייבוא ישן: הרשימה של תיקוני פתיחה קוראת את שדות המפעל
  assert.ok(Array.isArray(await findOpenFixes(await getSql(), p.plantId)));
});
