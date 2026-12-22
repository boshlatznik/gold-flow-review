// פקע 245415, מבלט MY171593: במחסן הוא רשום פעמיים — MY171593 (מהפקעות, בלי מיקום) ו־171593 (מהקובץ, I · אולם הדבקה).
// בפתיחת ההוראות: המיקום נכנס לבד, ומאפיינים זהים מהפקע המקשרת / הקודמת עם אותו מבלט עוברים — רק לשדות ריקים.
// בדיקת פקעות: במחסן / מיקום / מה חסר מול המקור, ופרמטרים מהישנה בלי שדה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { jobInstructions } from "@/lib/mes/traits-api";
import { traitStoreOptions } from "@/lib/mes/api/trait-fields";
import { dieAudit } from "@/lib/mes/api/die-audit";
import { sameDie } from "@/lib/mes/rules/dies";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `df-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל השלמת שטאנץ" }));
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, 'MY171593', 'MY171593', 'stock', '')`, [crypto.randomUUID(), p.plantId]);
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location, strip, strip_location) values ($1, $2, '171593', '171593', 'stock', 'I · אולם הדבקה', 'כן', 'I · אולם הדבקה')`, [crypto.randomUUID(), p.plantId]);
  const job = async (o: { spec?: object; traits?: object; centers: string[]; linked?: string; status?: "draft" | "released" | "done" }) => {
    const no = String(243000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח ב", itemCode: "BOX1452", description: "תחתיות לפרנה - MY171593", qty: 240000, gross: 240000, dueDate: "2026-11-01" }));
    await raw(`update orders set spec = $2, center_traits = $3 where id = $1`, [orderId, JSON.stringify(o.spec ?? {}), JSON.stringify(o.traits ?? {})]);
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 240000, gross: 240000 }));
    must(await api.saveRoute({ woId, centers: o.centers }));
    if (o.linked) await raw(`update work_orders set linked = $2 where id = $1`, [woId, o.linked]);
    if (o.status && o.status !== "draft") await raw(`update work_orders set status = $2 where id = $1`, [woId, o.status]);
    return { no, woId, orderId };
  };
  return { ...p, job };
}

const prevDie = { dot: "MY171593", knife: "300/200", strip: "כן", repeat: "כן", palletHeight: "לא", emboss: "לא", pallet: "לא", note: "סכין עליון חדש" };

test("same die, another spelling: MY171593 = 171593 (5+ digits); a short number is not matched", () => {
  assert.ok(sameDie("MY171593", "171593"));
  assert.ok(sameDie("171593", "MY171593"));
  assert.ok(!sameDie("MY171593", "171594"));
  assert.ok(!sameDie("A570", "570"), "short numbers — too many chance matches");
  // מבלט (Mavlet): אות + 4 ספרות, עם או בלי אותיות לפני (משתמש, 15.10)
  assert.ok(sameDie("LW9206", "W9206"));
  assert.ok(sameDie("DGLX2542", "X2542"));
  assert.ok(!sameDie("W9206", "X9206"), "the letter is part of the number");
});

test("245415-like: opening the instructions fills the die place from the store (the file record under 171593) and the same traits from the previous job with this die; nothing is overwritten", async () => {
  const p = await plant();
  // פקע קודמת עם אותו מבלט (מהישנה) — יש לה הוראות שטאנץ
  const prev = await p.job({ traits: { die: prevDie }, centers: ["print", "die", "glue"], status: "done" });
  await raw(`update work_orders set legacy_no = '191767' where id = $1`, [prev.woId]);
  // האב (243858): בלי שטאנץ בתהליך — אין ממנו מה להעתיק
  const parent = await p.job({ traits: { glue: { type: "ישרה" } }, centers: ["glue", "pack"], status: "released" });
  // הבן (245415): ה־DOT רק במפרט, הוראות השטאנץ ריקות; הערה שכבר נכתבה — לא נדרסת
  const son = await p.job({ spec: { dieTool: "MY171593" }, traits: { die: { note: "בדיקה אצלנו" } }, centers: ["die", "glue"], linked: parent.no });

  // בדיקה לפני הפתיחה: במחסן בכתיב אחר, המיקום ריק ויושלם, חסרים מאפיינים מול הקודמת
  const before = must(await dieAudit({ scope: "release" })).rows.find((r) => r.woId === son.woId)!;
  assert.deepEqual([before.store, before.storeStatus, before.storePlace, before.place], ["alias", "במלאי", "I · אולם הדבקה", "fill"]);
  assert.deepEqual([before.sourceWoNo, before.sourceWhy, before.sourceLegacy], [prev.no, "same-die", true]);
  assert.deepEqual(before.missing, ["מידה סכין", "פירוק", "עבודה חוזרת", "גובה משטח", "הבלטה", "סוג משטח"], "the note was already written");

  const v = must(await jobInstructions(son.woId));
  const die = v.values.die!;
  assert.equal(die.diePlace, "I · אולם הדבקה", "the place is there without searching");
  assert.equal(die.stripPlace, "I · אולם הדבקה", "strip place from the die record");
  assert.deepEqual([die.knife, die.strip, die.repeat, die.palletHeight, die.emboss, die.pallet], ["300/200", "כן", "כן", "לא", "לא", "לא"]);
  assert.equal(die.note, "בדיקה אצלנו", "an existing value is not overwritten");
  // הצ'יפ: MY171593 במלאי, עם המיקום מהרשומה של 171593
  const store = must(await traitStoreOptions({ store: "die", q: "", check: ["MY171593"] }));
  assert.equal(store.known["MY171593"], "במלאי · I · אולם הדבקה");

  const after = must(await dieAudit({ scope: "release" })).rows.find((r) => r.woId === son.woId)!;
  assert.deepEqual([after.place, after.missing], ["ok", []]);
});

test("the linked job's die traits come first; parameters from the old system without a field are listed, not guessed", async () => {
  const p = await plant();
  await p.job({ traits: { die: prevDie }, centers: ["print", "die"], status: "done" });
  const linked = await p.job({ traits: { die: { dot: "MY171593", knife: "310/210", repeat: "לא", strip: "לא" }, glue: { "legacy:GL_XYZ": "2 נקודות" } }, centers: ["die"], status: "released" });
  const son = await p.job({ spec: { dieTool: "MY171593" }, centers: ["die"], linked: linked.no });
  const v = must(await jobInstructions(son.woId));
  assert.deepEqual([v.values.die!.knife, v.values.die!.repeat], ["310/210", "לא"], "from the linked job, not the older job with the same die");
  assert.equal(v.values.die!.strip, "כן", "whether the die has a strip system — from the die in the store");
  const audit = must(await dieAudit({ scope: "all" }));
  const u = audit.unmapped.find((x) => x.label === "GL_XYZ")!;
  assert.deepEqual([u.center, u.jobs], ["הדבקה", 1]);
  assert.match(u.example, /2 נקודות/);
});

test("die check: a job is compared with an earlier job with the same die, not a newer one — after filling open jobs, old finished jobs do not suddenly 'miss' what was filled", async () => {
  const p = await plant();
  const old = await p.job({ traits: { die: { dot: "MY171593" } }, centers: ["print", "die"], status: "done" });
  await raw(`update work_orders set created_at = now() - interval '30 days' where id = $1`, [old.woId]);
  const fresh = await p.job({ traits: { die: prevDie }, centers: ["print", "die"], status: "released" });
  const audit = must(await dieAudit({ scope: "all" }));
  const oldRow = audit.rows.find((r) => r.woId === old.woId)!;
  assert.deepEqual([oldRow.missing, oldRow.sourceWoNo], [[], ""], "nothing earlier with this die — no source, nothing missing");
  const freshRow = audit.rows.find((r) => r.woId === fresh.woId)!;
  assert.deepEqual(freshRow.missing, [], "the newer job has its own traits");
});

test("245559-like (user, 18.10): no DOT in the instructions — the die is found by itself from the description ('… למגש - W9012'); the store has no place, so the place recorded on the previous job with this die comes in; an ordered die stays empty (its status shows above)", async () => {
  const p = await plant();
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, 'W9012', 'W9012', 'stock', '')`, [crypto.randomUUID(), p.plantId]);
  const make = async (description: string, traits: object, status: "released" | "done") => {
    const no = String(245000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח ד בע\"מ", itemCode: "50038", description, qty: 2000, gross: 2000, dueDate: "2026-11-01" }));
    await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify(traits)]);
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 2000, gross: 2000 }));
    must(await api.saveRoute({ woId, centers: ["print", "die", "pack"] }));
    await raw(`update work_orders set status = $2 where id = $1`, [woId, status]);
    return { no, woId };
  };
  // ריצה קודמת עם המבלט: נרשם בה איפה המבלט
  await make("מחיצה ל- 12 סופגניות למגש - W9012", { die: { dot: "W9012", diePlace: "מדף 7", knife: "552/336" } }, "done");
  // הפקע החדשה: הוראות השטאנץ ריקות
  const job = await make("מחיצה ל- 12 סופגניות למגש - W9012", {}, "released");
  const die = must(await jobInstructions(job.woId)).values.die!;
  assert.equal(die.dot, "W9012", "the die is found without searching");
  assert.equal(die.diePlace, "מדף 7", "no place in the store — the place from the previous job");
  assert.equal(die.knife, "552/336");
  // מבלט אחר שהוזמן ועוד לא הגיע: נמצא, בלי מיקום
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, 'X3260', 'X3260', 'ordered', '')`, [crypto.randomUUID(), p.plantId]);
  const ordered = await make("קופסה חדשה - X3260", {}, "released");
  const d2 = must(await jobInstructions(ordered.woId)).values.die!;
  assert.equal(d2.dot, "X3260");
  assert.equal(d2.diePlace ?? "", "");
});
