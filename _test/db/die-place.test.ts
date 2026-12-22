// הוראות שטאנץ ומחסן המבלטים (פקע 245364, מבלט 161567): המספר בלי "DOT", במלאי עם המיקום מהמחסן ובשורה אחת,
// מבלט שכבר נבחר מופיע בחיפוש "נבחר" (לא "לא נמצא"), שדה מיקום אחד (מרשימת האזורים, אפשר להקליד),
// "מיקום" הישן מתאחד ל"מיקום המבלט", וחיפוש קונפליקטים במחסן.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, withTransaction } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { traitStoreOptions } from "@/lib/mes/api/trait-fields";
import { mapTags } from "@/modules/legacy/rules/tags";
import { bareDot } from "@/lib/mes/rules/dies";
import { defaultFields } from "@/lib/mes/traits";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `dp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מיקום מבלטים" }));
  // מקובץ "מבלטים 2026": 161567 — איתור O, אזור אולם הדבקה (נשמר בישנה כ־DOT161567)
  const die = async (dot: string, key: string, location: string) =>
    raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, $3, $4, 'stock', $5)`, [crypto.randomUUID(), p.plantId, dot, key, location]);
  await die("DOT161567", "161567", "O · אולם הדבקה");
  await die("MY135788B", "MY135788B", "ליד מיכאל");
  await die("DOT150103", "150103", "B · מחסן חצים");
  const job = async (traits: object) => {
    const no = String(245000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח ד", itemCode: "2780", description: "תא חלוקה", qty: 20000, gross: 20000, dueDate: "2026-10-25" }));
    await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify(traits)]);
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 20000, gross: 20000 }));
    must(await api.saveRoute({ woId, centers: ["paper", "die", "glue"] }));
    return { no, woId, orderId };
  };
  return { ...p, job };
}

test("the die number as it is — no DOT added (DOT161567 → 161567, MY… stays); one location field, die and its place first", () => {
  assert.equal(bareDot("DOT161567"), "161567");
  assert.equal(bareDot("MY135788B"), "MY135788B");
  const die = defaultFields("die");
  assert.deepEqual(die.slice(0, 4).map((f) => f.key), ["dot", "diePlace", "strip", "stripPlace"], "number, then its place");
  assert.ok(!die.some((f) => f.key === "location"), "no second 'מיקום' field");
  assert.deepEqual([die.find((f) => f.key === "diePlace")?.store, die.find((f) => f.key === "stripPlace")?.store], ["place", "place"]);
  // מהישנה: "מיקום" (ST_LCT) נכנס ל"מיקום המבלט" כשאין ST_LCT_PI
  assert.equal(mapTags({ ST_LCT: "ליד קומפרסור" }).traits.die?.diePlace, "ליד קומפרסור");
  assert.equal(mapTags({ ST_LCT: "ישן", ST_LCT_PI: "O · אולם הדבקה" }).traits.die?.diePlace, "O · אולם הדבקה");
});

test("161567: search finds it in stock with its place on one line; already chosen shows 'נבחר', not 'not found'; the place list comes from the store", async () => {
  const p = await plant();
  // חיפוש: המספר בלי DOT, במלאי · O · אולם הדבקה, והמיקום שלו (ממלא את מיקום המבלט)
  const found = must(await traitStoreOptions({ store: "die", q: "161567", check: ["DOT161567"] }));
  assert.deepEqual(found.options, [{ value: "161567", hint: "במלאי · O · אולם הדבקה", place: "O · אולם הדבקה" }]);
  assert.deepEqual(found.missing, [], "DOT161567 in the job is the same die — in stock");
  assert.equal(found.known["DOT161567"], "במלאי · O · אולם הדבקה", "the chip shows status and place");
  assert.deepEqual(must(await traitStoreOptions({ store: "die", q: "MY135", check: [] })).options.map((o) => o.value), ["MY135788B"], "other prefixes stay");
  // רשימת המיקומים: האזורים מהמחסן
  const places = must(await traitStoreOptions({ store: "place", q: "", check: [] })).options.map((o) => o.value);
  for (const area of ["אולם הדבקה", "ליד מיכאל", "מחסן חצים"]) assert.ok(places.includes(area), area);
  assert.deepEqual(must(await traitStoreOptions({ store: "place", q: "חצים", check: [] })).options.map((o) => o.value), ["מחסן חצים", "B · מחסן חצים"]);
  // הוראות הפקע: "מיקום" ישן עובר ל"מיקום המבלט" (0081), בשורה אחת עם המבלט בכרטיס
  const j = await p.job({ die: { dot: "DOT161567", location: "O · אולם הדבקה" } });
  const fs = await import("node:fs");
  const statements = fs.readFileSync("migrations/0081_die_place_one_field.sql", "utf8").replace(/^--.*$/gm, "");
  await withTransaction(async (tx) => {
    // הפונקציה כוללת ";" בתוכה — יוצרים אותה בנפרד, ואז שאר הפקודות
    const fn = statements.slice(statements.indexOf("create or replace function"), statements.indexOf("end $$;") + "end $$;".length);
    await tx.query(fn);
    for (const st of statements.slice(statements.indexOf("end $$;") + "end $$;".length).split(";").map((x) => x.trim()).filter(Boolean)) await tx.query(st);
  });
  const traits = JSON.parse(((await raw(`select center_traits from orders where id = $1`, [j.orderId]))[0] as any).center_traits);
  assert.equal(traits.die.diePlace, "O · אולם הדבקה");
  const card = must(await api.getJobCard(j.woId));
  const dieTraits = card.traits.find((t) => t.centerId === "die")!;
  assert.deepEqual(dieTraits.filled.filter((f) => f.key === "dot" || f.key === "diePlace").map((f) => `${f.key}=${f.value}`), ["dot=161567 · O · אולם הדבקה"], "one line, no DOT prefix, no second place row");
});

test("dies store search: location conflict — an open job whose die place differs from the store", async () => {
  const p = await plant();
  const ok = await p.job({ die: { dot: "DOT161567", diePlace: "O · אולם הדבקה" } });
  const other = await p.job({ die: { dot: "161567", diePlace: "ליד מיכאל" } });
  const rows = must(await api.listDies({ q: "161567", status: "" })).rows;
  const die = rows.find((r) => r.dot === "DOT161567")!;
  assert.deepEqual(die.placeConflicts, [{ woNo: other.no, place: "ליד מיכאל" }], "only the job with another place");
  void ok;
  const calm = must(await api.listDies({ q: "150103", status: "" })).rows[0]!;
  assert.deepEqual(calm.placeConflicts, []);
});

test("a new die from the job instructions (owner 10.11, 193274): offered only to a manager of production or prepress, and only for the die store", async () => {
  const uid = `dn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל קליטת מבלט" }));
  const none = must(await traitStoreOptions({ store: "die", q: "184109", check: ["184109"] }));
  assert.deepEqual([none.options.length, none.missing, none.canAddDie], [0, ["184109"], true]);
  assert.equal(must(await traitStoreOptions({ store: "pantone", q: "", check: [] })).canAddDie, false, "only the die store");
  await raw(`update members set role = 'operator', roles = '' where user_id = $1`, [uid]);
  assert.equal(must(await traitStoreOptions({ store: "die", q: "", check: [] })).canAddDie, false, "a worker can't add to the store");
});
