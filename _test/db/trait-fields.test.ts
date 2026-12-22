// הוראות לפקע והרשאות שדה: כל עובד רואה את כל הניתוב; עובד מורשה לתחנה משנה רק שדות "עובד יכול לשנות";
// מנהל וקדם־דפוס — הכל. ניהול שדות לכל שלב (הוספה / הסרה / הרשאה) משפיע על מסך המילוי. בחירה ממחסן צבע ומבלטים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { jobInstructions, saveTraits } from "@/lib/mes/traits-api";
import { listTraitFields, resetTraitFields, saveTraitFields, traitStoreOptions } from "@/lib/mes/api/trait-fields";
import { defaultFields, editableKeys, fieldsFor, jobKnife, seedTraits } from "@/lib/mes/traits";
import { emptySpec } from "@/lib/mes/catalog";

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
  const owner = `tf-${crypto.randomUUID().slice(0, 8)}`;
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
  const job = async () => {
    asUser(owner);
    const jobNo = String(630000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח הוראות", itemCode: `TF-${jobNo}`, description: "קופסה", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId: id, centers: ["print", "die", "glue"] }));
    must(await saveTraits({ woId: id, centerId: "die", values: { dot: "DOT 5566", knife: "40x50", note: "" } }));
    must(await saveTraits({ woId: id, centerId: "print", values: { pantones: "186 C", face: "4" } }));
    return { id, orderId, jobNo };
  };
  return { owner, plantId: p.plantId, worker, manager, job };
}

test("rule of thumb: manager / prepress change everything; a worker only 'worker can change' fields, only at his stations", () => {
  const die = defaultFields("die");
  assert.equal(die.find((f) => f.key === "dot")?.control, "store", "DOT is picked from the dies store");
  assert.equal(die.find((f) => f.key === "dot")?.store, "die");
  assert.equal(defaultFields("print").find((f) => f.key === "pantones")?.store, "pantone");
  assert.deepEqual(editableKeys(die, { all: true, centers: new Set() }, "die"), die.map((f) => f.key));
  assert.deepEqual(editableKeys(die, { all: false, centers: new Set(["die"]) }, "die"), ["note"]);
  assert.deepEqual(editableKeys(die, { all: false, centers: new Set(["print"]) }, "die"), [], "not his station — view only");
  const map = fieldsFor({ die: [{ key: "x", label: "X", control: "text" }] });
  assert.deepEqual(map.die?.map((f) => f.key), ["x"], "the plant's list wins");
  assert.ok((map.print?.length ?? 0) > 3, "other stages keep the defaults");
});

test("worker sees the whole route read-only; at his station he changes only 'worker can change' fields; another station's worker — view only; manager and prepress — everything", async () => {
  const p = await plant("מפעל הרשאות הוראות");
  const dieWorker = await p.worker("עובד שטאנץ הוראות", "bobst");
  const printWorker = await p.worker("עובד דפוס הוראות", "kba");
  const pre = await p.worker("קדם הוראות", "pre");
  const j = await p.job();

  asUser(dieWorker);
  const v = must(await jobInstructions(j.id));
  assert.deepEqual(v.steps.map((s) => s.centerId), ["print", "die", "glue", "ship"], "the whole route");
  assert.equal(v.values.print?.pantones, "186 C", "sees another station's instructions");
  assert.equal(v.all, false);
  assert.deepEqual(v.editable.die, ["note"]);
  assert.deepEqual(v.editable.print, [], "print — view only");
  // משנה רק את מה שמותר; ניסיון לשנות שדה אחר נחסם עם שם השדה
  must(await saveTraits({ woId: j.id, centerId: "die", values: { ...v.values.die, note: "סכין שחוקה בצד ימין" } }));
  fails(await saveTraits({ woId: j.id, centerId: "die", values: { ...v.values.die, knife: "41x51" } }), /אין לך הרשאה לשנות: מידה סכין/);
  fails(await saveTraits({ woId: j.id, centerId: "print", values: { pantones: "485 C" } }), /צפייה בלבד/);
  asUser(p.owner);
  const after = must(await jobInstructions(j.id));
  assert.equal(after.values.die?.note, "סכין שחוקה בצד ימין");
  assert.equal(after.values.die?.knife, "40x50", "knife unchanged");
  assert.equal(after.values.print?.pantones, "186 C");
  const moves = (await raw(`select summary from movements where work_order_id = $1 and kind = 'trait' and actor_id = $2`, [j.id, dieWorker])) as { summary: string }[];
  assert.deepEqual(moves.map((m) => m.summary), ["הוראות שטאנץ: הערות מיוחדות / תקלות: — ← סכין שחוקה בצד ימין"], "who changed what, in the movements");

  // עובד דפוס: רואה את השטאנץ, לא משנה
  asUser(printWorker);
  const pv = must(await jobInstructions(j.id));
  assert.deepEqual(pv.editable.die, []);
  assert.deepEqual(pv.editable.print, ["pantoneKg"]);
  fails(await saveTraits({ woId: j.id, centerId: "die", values: { note: "x" } }), /צפייה בלבד/);

  // מנהל וקדם־דפוס — הכל
  for (const who of [p.owner, pre]) {
    asUser(who);
    const mv = must(await jobInstructions(j.id));
    assert.equal(mv.all, true);
    assert.deepEqual(mv.editable.die, mv.fields.die!.map((f) => f.key));
    must(await saveTraits({ woId: j.id, centerId: "die", values: { ...mv.values.die, knife: who === pre ? "42x52" : "41x51" } }));
  }
  assert.equal(must(await jobInstructions(j.id)).values.die?.knife, "42x52");
});

test("managing a stage's fields: add, remove, permission toggle — the fill screen follows; only production / admin / prepress manage; reset brings the defaults back; old values stay", async () => {
  const p = await plant("מפעל ניהול שדות");
  const dieWorker = await p.worker("עובד שטאנץ שדות", "bobst");
  const sales = await p.manager("מכירות שדות", ["sales"]);
  const prod = await p.manager("ייצור שדות", ["production"]);
  const j = await p.job();
  asUser(p.owner);
  must(await saveTraits({ woId: j.id, centerId: "die", values: { ...must(await jobInstructions(j.id)).values.die, emboss: "כן" } }));

  asUser(sales);
  fails(await saveTraitFields({ centerId: "die", fields: [] }), /לא בתפקיד שלך/);
  asUser(dieWorker);
  fails(await listTraitFields(), /מנהל/);

  asUser(prod);
  const die = must(await listTraitFields()).find((s) => s.centerId === "die")!;
  assert.equal(die.custom, false);
  const next = die.fields
    .filter((f) => f.key !== "emboss")
    .map((f) => (f.key === "strip" ? { ...f, workerEdit: true } : f));
  const saved = must(
    await saveTraitFields({
      centerId: "die",
      fields: [...next, { key: "", label: "בדיקת איכות", control: "combo", options: ["עבר", "לא עבר"], workerEdit: true }, { key: "", label: "מבלט נוסף", control: "store", store: "die" }],
    }),
  );
  const qc = saved.find((f) => f.label === "בדיקת איכות")!;
  assert.match(qc.key, /^f_/, "a new field gets its own key");
  fails(await saveTraitFields({ centerId: "die", fields: [{ key: "", label: "ריק", control: "combo", options: [] }] }), /לפחות אפשרות אחת/);
  fails(await saveTraitFields({ centerId: "die", fields: [{ key: "", label: "א", control: "text" }, { key: "", label: "א", control: "text" }] }), /פעמיים/);

  // מסך המילוי: השדה החדש מופיע, "הבלטה" לא; העובד משנה עכשיו גם "פירוק" והשדה החדש
  asUser(dieWorker);
  const v = must(await jobInstructions(j.id));
  const labels = v.fields.die!.map((f) => f.label);
  assert.ok(labels.includes("בדיקת איכות") && labels.includes("מבלט נוסף"));
  assert.ok(!labels.includes("הבלטה"), "removed field gone from the form");
  assert.deepEqual([...v.editable.die!].sort(), ["note", "strip", qc.key].sort());
  must(await saveTraits({ woId: j.id, centerId: "die", values: { ...v.values.die, strip: "כן", [qc.key]: "עבר" } }));
  const stored = JSON.parse(((await raw(`select center_traits from orders where id = $1`, [j.orderId]))[0] as any).center_traits);
  assert.equal(stored.die[qc.key], "עבר");
  assert.equal(stored.die.emboss, "כן", "a removed field's value is kept on the job");

  // חזרה לברירת המחדל
  asUser(prod);
  must(await resetTraitFields({ centerId: "die" }));
  const back = must(await listTraitFields()).find((s) => s.centerId === "die")!;
  assert.equal(back.custom, false);
  assert.ok(back.fields.some((f) => f.key === "emboss"));
  asUser(dieWorker);
  assert.deepEqual(must(await jobInstructions(j.id)).editable.die, ["note"]);
});

test("store fields: Pantones from the ink store (balance shown), DOT from the dies store (not scrapped); values not in the store are flagged", async () => {
  const p = await plant("מפעל מחסנים בשדות");
  await raw(`insert into pantones (id, plant_id, code, coated, balance_kg, last_used_at) values ($1, $2, '186', 'C', 2.5, now()), ($3, $2, '485', 'C', 0, null)`, [crypto.randomUUID(), p.plantId, crypto.randomUUID()]);
  await raw(
    `insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, 'DOT 5566', '5566', 'stock', 'מדף 3'), ($3, $2, 'DOT 7788', '7788', 'scrapped', '')`,
    [crypto.randomUUID(), p.plantId, crypto.randomUUID()],
  );
  const printWorker = await p.worker("דפס מחסן", "kba");
  asUser(printWorker);
  const pan = must(await traitStoreOptions({ store: "pantone", q: "186", check: ["186 C", "999 C"] }));
  assert.deepEqual(pan.options, [{ value: "186 C", hint: "2.5 ק״ג במחסן" }]);
  assert.deepEqual(pan.missing, ["999 C"]);
  const dies = must(await traitStoreOptions({ store: "die", q: "dot 55", check: ["DOT 7788", "5566"] }));
  assert.deepEqual(dies.options, [{ value: "5566", hint: "במלאי · מדף 3", place: "מדף 3" }], "the number as it is, without DOT");
  assert.equal(dies.known["5566"], "במלאי · מדף 3");
  assert.deepEqual(dies.located, ["5566"], "found with a place: the field shows it with no search");
  assert.deepEqual(dies.missing, ["DOT 7788"], "a scrapped die is not in the store");
  assert.deepEqual(must(await traitStoreOptions({ store: "die", q: "77" })).options, []);
});

test("GL_SYR / GL_MGR / GL_FOL from the old system are hidden from the glue instructions — also when a job holds a value (243606: GL_FOL כן); the value stays in the job", async () => {
  const uid = `gl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל הדבקה בלי GL" }));
  assert.ok(!defaultFields("glue").some((f) => /^GL_/.test(f.key)), "not in the glue fields");
  const jobNo = String(690000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח ב", itemCode: "G-1", description: "מארז", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["print", "glue"] }));
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify({ glue: { type: "ישרה", GL_FOL: "כן", GL_SYR: "2" } }), orderId]);
  const view = must(await (jobInstructions as unknown as (id: string) => Promise<R<{ fields: Record<string, { key: string }[]> }>>)(woId));
  assert.ok(!(view.fields.glue ?? []).some((f) => /^GL_/.test(f.key)), "the job's glue instructions don't show them");
  const card = must(await api.getJobCard(woId));
  const glue = card.traits.find((t) => t.centerId === "glue");
  assert.ok(glue && ![...glue.filled, ...glue.empty].some((f) => /GL_/.test(f.key)), "nor the lookup card");
  assert.equal(JSON.parse(((await raw(`select center_traits from orders where id = $1`, [orderId]))[0] as any).center_traits).glue.GL_FOL, "כן", "the value stays");
});

test("no packing station (owner 4.11: 'כל מאפייני תחנת אריזה יופיעו בה ... צריך לדעת כמה נכנס בקרטון - והוראות אריזה נוספות'): the last station shows the packing and its worker has a packing worker's rights, nobody else; the card shows it; a route with packing stays as it was", async () => {
  const p = await plant("מפעל אריזה בתחנה אחרונה");
  const gluer = await p.worker("עובד הדבקה אריזה", "glue");
  const printer = await p.worker("עובד דפוס אריזה", "kba");
  const dieWorker = await p.worker("עובד שטאנץ אריזה", "bobst");
  asUser(p.owner);
  const packFields = must(await listTraitFields()).find((s) => s.centerId === "pack")!.fields;
  must(await saveTraitFields({ centerId: "pack", fields: packFields.map((f) => (f.key === "note" ? { ...f, workerEdit: true } : f)) }));

  const j = await p.job();
  asUser(gluer);
  const v = must(await jobInstructions(j.id));
  assert.equal(v.packHost, "glue");
  assert.deepEqual(v.editable.pack, ["note"], "what a packing worker may change");
  must(await saveTraits({ woId: j.id, centerId: "pack", values: { ...v.values.pack, note: "לרשום מספר הזמנה על כל קרטון" } }));
  fails(await saveTraits({ woId: j.id, centerId: "pack", values: { ...v.values.pack, perCarton: "300" } }), /אין לך הרשאה לשנות: יח׳ בקרטון/);
  asUser(printer);
  const other = must(await jobInstructions(j.id));
  assert.equal(other.values.pack?.note, "לרשום מספר הזמנה על כל קרטון", "everyone reads it");
  assert.deepEqual(other.editable.pack, [], "another station: view only");
  fails(await saveTraits({ woId: j.id, centerId: "pack", values: { note: "x" } }), /צפייה בלבד/);

  asUser(p.owner);
  const card = must(await api.getJobCard(j.id));
  const order = card.traits.map((t) => t.centerId);
  assert.equal(order.indexOf("pack"), order.indexOf("glue") + 1, `right after the last station: ${order.join()}`);
  assert.ok(card.traits.find((t) => t.centerId === "pack")!.filled.some((f) => f.value === "לרשום מספר הזמנה על כל קרטון"));
  // מנהל משלים בדיעבד, כמו בתחנת אריזה
  must(await api.addTraitLater({ woId: j.id, centerId: "pack", key: "perCarton", value: "250" }));
  assert.equal(must(await jobInstructions(j.id)).values.pack?.perCarton, "250");
  fails(await api.addTraitLater({ woId: j.id, centerId: "foil", key: "note", value: "x" }), /לא עוברת/);

  // תחנת אריזה בניתוב: כמו שהיה
  must(await api.saveRoute({ woId: j.id, centers: ["print", "die", "glue", "pack"] }));
  const withPack = must(await jobInstructions(j.id));
  assert.equal(withPack.packHost, "");
  assert.equal(must(await api.getJobCard(j.id)).traits.filter((t) => t.centerId === "pack").length, 1);
  asUser(gluer);
  assert.deepEqual(must(await jobInstructions(j.id)).editable.pack, [], "the packing station's worker, not the gluer");
  fails(await saveTraits({ woId: j.id, centerId: "pack", values: { note: "x" } }), /צפייה בלבד/);

  // מסתיימת בשטאנץ: באותה תחנה מזינים נתוני אריזה, ובשטאנץ באמצע הניתוב לא
  asUser(p.owner);
  const dieLast = await p.job();
  must(await api.saveRoute({ woId: dieLast.id, centers: ["print", "die"] }));
  must(await api.releaseWork([dieLast.id]));
  const midway = await p.job();
  must(await api.releaseWork([midway.id]));
  for (const id of [dieLast.id, midway.id]) await raw(`update route_steps set status = case center_id when 'die' then 'active' when 'print' then 'done' else status end where work_order_id = $1`, [id]);
  asUser(dieWorker);
  assert.ok(must(await api.getStation(dieLast.id)).pack, "the station shows the packing");
  assert.equal(must(await api.getStation(midway.id)).pack, null, "not the last station");
  must(await api.savePackData({ woId: dieLast.id, values: { perCarton: "120" }, scope: "job" }));
  fails(await api.savePackData({ woId: midway.id, values: { perCarton: "120" } }), /נתוני אריזה/);
  asUser(p.owner);
  assert.match(((await raw(`select summary from movements where work_order_id = $1 and summary like 'נתוני אריזה%'`, [dieLast.id]))[0] as { summary: string }).summary, /נתוני אריזה \(שטאנץ\)/, "logged at the station, not as management");

  // מעבר קודם של אותה תחנה עוד לא אורז
  const cutWorker = await p.worker("עובד חיתוך אריזה", "cut");
  asUser(p.owner);
  const twice = await p.job();
  must(await api.saveRoute({ woId: twice.id, centers: ["cut", "print", "cut"] }));
  must(await api.releaseWork([twice.id]));
  asUser(cutWorker);
  const cuts = (await raw(`select seq from route_steps where work_order_id = $1 and center_id = 'cut' order by seq`, [twice.id])) as { seq: number }[];
  await raw(`update route_steps set status = case when seq = $2 then 'active' else 'pending' end where work_order_id = $1`, [twice.id, cuts[0]!.seq]);
  assert.equal(must(await api.getStation(twice.id)).pack, null, "first pass");
  fails(await api.savePackData({ woId: twice.id, values: { perCarton: "120" } }), /נתוני אריזה/);
  await raw(`update route_steps set status = case when seq = $2 then 'active' else 'done' end where work_order_id = $1`, [twice.id, cuts[1]!.seq]);
  assert.ok(must(await api.getStation(twice.id)).pack, "last pass");

  // צד ב׳ לא אורז; איחוד נסגר בשטאנץ; אריזה בפקע אחרת של אותה הזמנה (משטח שיצא מאריזה)
  asUser(p.owner);
  const sideB = await p.job();
  await raw(`update orders set item_code = item_code || ' - B צד' where id = $1`, [sideB.orderId]);
  // ניתוב של צד B (בלי הבחירה לשלוח אותו, the owner 7.12): נגמר בלי ממתין למשלוח
  must(await api.saveRoute({ woId: sideB.id, centers: ["print", "die", "glue"] }));
  assert.equal(must(await jobInstructions(sideB.id)).packHost, "");
  // צד ב׳ מהישנה בלי סימון: 82741CD, ומשטח שלו
  const oldB = await p.job();
  await raw(`update work_orders set wo_no = '82741CD/2', job_type = 'דו צדדי' where id = $1`, [oldB.id]);
  assert.equal(must(await jobInstructions(oldB.id)).packHost, "", "an unmarked old side B, on its pallet");
  const parent = await p.job();
  must(await api.saveRoute({ woId: parent.id, centers: ["print", "die"] }));
  await raw(`update work_orders set sheet_ups = 4 where id = $1`, [parent.id]);
  assert.equal(must(await jobInstructions(parent.id)).packHost, "", "the die of a combination");
  const sub = await p.job();
  assert.equal(must(await jobInstructions(sub.id)).packHost, "glue");
  // משטח של sub שעבר אריזה: לא מסתיר את ההוראות מ־sub (בעלים 9.11, 192893/1: המשטח הראשון יצא לאריזה, אחר כך הניתוב שונה)
  const palletJob = crypto.randomUUID();
  await raw(`insert into work_orders (id, plant_id, order_id, wo_no, qty, gross_qty, status, created_by) select $1, plant_id, order_id, wo_no || '/2', 10, 10, 'released', created_by from work_orders where id = $2`, [palletJob, sub.id]);
  await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, 'pack', 'done')`, [crypto.randomUUID(), palletJob]);
  assert.equal(must(await jobInstructions(sub.id)).packHost, "glue", "packing on a pallet that left this job doesn't count");
  // פקע שיצאה ממנה: האריזה לפניה סגורה או פעילה — כבר נארזה; ממתינה — עוד לא
  const child = crypto.randomUUID();
  await raw(`insert into work_orders (id, plant_id, order_id, wo_no, qty, gross_qty, status, created_by) select $1, plant_id, order_id, wo_no || '/1', 10, 10, 'released', created_by from work_orders where id = $2`, [child, sub.id]);
  await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, 'glue', 'active')`, [crypto.randomUUID(), child]);
  const parentPack = crypto.randomUUID();
  await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 99, 'pack', 'pending')`, [parentPack, sub.id]);
  assert.equal(must(await jobInstructions(child)).packHost, "glue", "owner 9.11, 192893/1: packing that only waits on the parent doesn't hide it");
  await raw(`update route_steps set status = 'done' where id = $1`, [parentPack]);
  assert.equal(must(await jobInstructions(child)).packHost, "", "a pallet past packing");

  // מפעל שהסיר את כל שדות האריזה: בשום מקום
  const fresh = await p.job();
  must(await saveTraitFields({ centerId: "pack", fields: [] }));
  assert.equal(must(await jobInstructions(fresh.id)).packHost, "");
  must(await api.saveRoute({ woId: fresh.id, centers: ["print", "die"] }));
  must(await api.releaseWork([fresh.id]));
  await raw(`update route_steps set status = case center_id when 'die' then 'active' when 'print' then 'done' else status end where work_order_id = $1`, [fresh.id]);
  assert.equal(must(await api.getStation(fresh.id)).pack, null);
});

test("knife size is one value for paper and die-cut (owner 16.11, 1003352: \"מידה סכין הוא פרמטר זהה מתחנת הנייר\"; die-cut showed 'לא' — the order's die-cut yes/no)", async () => {
  // the order's "שטאנץ: לא" is not a knife size
  const spec = { ...emptySpec(), die: "לא" };
  assert.equal(seedTraits(spec, {}).die!.knife, "");
  assert.equal(seedTraits(spec, { paper: { knife: "716/695" } }).die!.knife, "716/695", "die-cut shows the paper's");
  assert.equal(seedTraits(spec, { paper: { knife: "716/695" }, die: { knife: "לא" } }).die!.knife, "716/695");
  assert.equal(seedTraits(spec, { die: { knife: "528/884" } }).paper!.knife, "528/884", "paper shows die-cut's when it has none");
  assert.equal(jobKnife({ die: { knife: "כן" } }), "");
  // saved at one station — both have it
  const p = await plant("מפעל סכין");
  const j = await p.job();
  must(await saveTraits({ woId: j.id, centerId: "paper", values: { knife: "933/540" } }));
  const traits = async () => JSON.parse(((await raw(`select center_traits from orders where id = $1`, [j.orderId]))[0] as { center_traits: string }).center_traits);
  let t = await traits();
  assert.deepEqual([t.paper.knife, t.die.knife], ["933/540", "933/540"]);
  must(await saveTraits({ woId: j.id, centerId: "die", values: { dot: "DOT 5566", knife: "940/545", note: "" } }));
  t = await traits();
  assert.deepEqual([t.paper.knife, t.die.knife], ["940/545", "940/545"]);
  const spec2 = ((await raw(`select spec from orders where id = $1`, [j.orderId]))[0] as { spec: string }).spec;
  assert.notEqual(JSON.parse(spec2).die, "940/545", "the order's die-cut yes/no is not overwritten by the size");
});

test("knife size typed at the paper station goes to the die and every job with the DOT, like at die-cut (owner 16.11, 192628: \"זה נתון שמחובר למאפייני מבלט - ממחסן המבלטים\")", async () => {
  const p = await plant("מפעל סכין במחסן");
  const a = await p.job();
  const b = await p.job();
  const traits = async (orderId: string) => JSON.parse(((await raw(`select center_traits from orders where id = $1`, [orderId]))[0] as { center_traits: string }).center_traits);
  // both jobs are on DOT 5566 (the helper sets it at die-cut)
  must(await saveTraits({ woId: a.id, centerId: "paper", values: { knife: "716/695" } }));
  const die = (await raw(`select knife from dies where plant_id = $1 and knife <> ''`, [p.plantId]))[0] as { knife: string } | undefined;
  assert.equal(die?.knife, "716/695", "saved on the die");
  const tb = await traits(b.orderId);
  assert.deepEqual([tb.paper?.knife, tb.die?.knife], ["716/695", "716/695"], "the other job with the DOT, both stations");
});
