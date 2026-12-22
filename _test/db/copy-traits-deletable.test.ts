// בעלים 15.12.2026, פקע 1003746: "שחור X2 לא ניתן למחיקה - הגיע מתוך העתקת פקע - תבדוק ותוודא שאין מידע שמגיע בהעתקה ולא ניתן למחיקה!"
// 1. שדה הפנטונים: טקסט שאין בו קוד פנטון ("שחור X2") הוצג כשורה אפורה בלי X — לא היה איך למחוק אותו.
// 2. ערכים מהמערכת הישנה בלי שדה בחדשה (legacy:<תווית>): כרטיס הפקע מציג אותם, העתקה מעבירה אותם, ואין להם שדה בטופס —
//    עכשיו הם מוצגים בעריכת התחנה עם מחיקה (מנהל / קדם־דפוס), והמחיקה נרשמת בתנועות.
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { jobInstructions, loadTraits, saveTraits } from "@/lib/mes/traits-api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

let server: { ssrLoadModule: (p: string) => Promise<Record<string, unknown>>; close: () => Promise<void> } | null = null;
let TraitInput: unknown;
let LegacyTraitRows: unknown;
before(async () => {
  const { createServer } = (await import("vite")) as unknown as { createServer: (o: unknown) => Promise<NonNullable<typeof server>> };
  server = await createServer({
    root: process.cwd(),
    configFile: false,
    logLevel: "warn",
    resolve: { alias: { "@": path.resolve("src") } },
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  TraitInput = (await server.ssrLoadModule("/src/components/trait-input.tsx")).TraitInput;
  LegacyTraitRows = (await server.ssrLoadModule("/src/components/legacy-traits.tsx")).LegacyTraitRows;
});
after(async () => {
  await server?.close();
});

const pantoneField = { key: "pantones", label: "פנטונים", control: "store", store: "pantone", spec: "pantones" };
const render = (value: string) => renderToStaticMarkup(createElement(TraitInput as never, { field: pantoneField, label: "פנטונים", value, onChange: () => undefined }));

test("1003746: free text in the Pantones field with no Pantone code (\"שחור X2\") has its own remove button, like every Pantone in the field", () => {
  const html = render("שחור X2");
  assert.match(html, /שחור X2/, "the text is shown");
  assert.match(html, /aria-label="הסרת שחור X2"/, "and it can be removed");
  // text with codes in it: each code has its X, and the leftover text too
  const mixed = render("PMS 186 C בלוגו");
  assert.match(mixed, /aria-label="הסרת 186 C"/);
  assert.match(mixed, /aria-label="הסרת PMS 186 C בלוגו"/);
});

test("old-system values with no field: shown in the station's edit with a remove button for a manager, view only for others; removed ones are hidden", () => {
  const items = [{ key: "legacy:צבע מיוחד", label: "צבע מיוחד", value: "זהב 2" }, { key: "legacy:GL_XYZ", label: "GL_XYZ", value: "2 נקודות" }];
  const html = (canDrop: boolean, drop: string[] = []) => renderToStaticMarkup(createElement(LegacyTraitRows as never, { items, drop, onDrop: () => undefined, canDrop }));
  assert.match(html(true), /aria-label="הסרת צבע מיוחד"/);
  assert.match(html(true), /זהב 2/);
  assert.doesNotMatch(html(false), /<button/, "a worker sees them without a remove button");
  assert.doesNotMatch(html(true, ["legacy:צבע מיוחד"]), /זהב 2/, "removed in this edit: not shown");
  assert.equal(html(true, items.map((i) => i.key)), "", "nothing left: nothing shown");
});

test("1003746: what a copy brings (Pantone text, old-system values with no field) can be deleted, and the job card no longer shows it", async () => {
  const uid = `cd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל העתקה" }));
  const jobNo = String(640000 + Math.floor(Math.random() * 9999));
  // the source: released, with Pantone text that has no code and an old-system value with no field
  const { id: srcOrder } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "קופסה", qty: 1000, gross: 1000, dueDate: "2026-12-20" }));
  const { id: srcWo } = must(await api.advanceOrder({ orderId: srcOrder, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId: srcWo, centers: ["print", "die"] }));
  must(await saveTraits({ woId: srcWo, centerId: "print", values: { pantones: "שחור X2" } }));
  const traits = JSON.parse(((await raw(`select center_traits from orders where id = $1`, [srcOrder]))[0] as { center_traits: string }).center_traits);
  traits.print["legacy:צבע מיוחד"] = "זהב 2";
  await raw(`update orders set center_traits = $1 where id = $2`, [JSON.stringify(traits), srcOrder]);
  must(await api.releaseWork([srcWo]));

  // the new job, copied from it
  const newNo = String(Number(jobNo) + 1);
  const { id: newOrder } = must(await api.createOrder({ jobNo: newNo, orderNo: `PO-${newNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "קופסה", qty: 500, gross: 500, dueDate: "2026-12-24" }));
  const { id: newWo } = must(await api.advanceOrder({ orderId: newOrder, qty: 500, gross: 500, sourceWoId: srcWo } as never));
  const view = must(await jobInstructions(newWo));
  assert.equal(view.values.print?.pantones, "שחור X2", "the copy brought the Pantone text");
  assert.deepEqual(view.legacy.print, [{ key: "legacy:צבע מיוחד", label: "צבע מיוחד", value: "זהב 2" }], "and the old-system value, now listed for the edit");
  const cardPrint = async () => must(await api.getJobCard(newWo)).traits.find((s: { centerId: string }) => s.centerId === "print");
  assert.ok((await cardPrint())?.filled.some((f: { key: string }) => f.key === "legacy:צבע מיוחד"), "the job card shows it");

  // a printer at the station (may edit only worker fields) can't delete the old-system value
  const username = `dfs${crypto.randomUUID().slice(0, 4)}`;
  must(await api.createOperator({ name: "דפס", username, password: "12345678", role: "operator", machineIds: [`${p.plantId}-kba`] }));
  const printer = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = 'דפס' and m.plant_id = $1 limit 1`, [p.plantId]))[0] as { user_id: string }).user_id;
  asUser(printer);
  const refused = await saveTraits({ woId: newWo, centerId: "print", values: {}, drop: ["legacy:צבע מיוחד"] } as never);
  assert.equal(refused.ok, false, "a worker can't delete it");
  assert.match((refused as { error: string }).error, /שמורה למנהל או לקדם־דפוס/);

  // the manager deletes both
  asUser(uid);
  must(await saveTraits({ woId: newWo, centerId: "print", values: { ...view.values.print, pantones: "" }, drop: ["legacy:צבע מיוחד"] } as never));
  const after = must(await loadTraits(newWo));
  assert.equal(after.values.print?.pantones, "", "the Pantone text is gone");
  assert.equal(after.legacy.print, undefined, "the old-system value is gone");
  const card = await cardPrint();
  assert.ok(!card?.filled.some((f: { key: string }) => f.key === "legacy:צבע מיוחד" || f.key === "pantones"), "and the job card no longer shows either");
  const spec = JSON.parse(((await raw(`select spec from orders where id = $1`, [newOrder]))[0] as { spec: string }).spec);
  assert.equal(spec.pantones ?? "", "", "the order spec too");
  const moves = (await raw(`select summary from movements where work_order_id = $1 and kind = 'trait' order by created_at`, [newWo])) as { summary: string }[];
  assert.ok(moves.some((m) => m.summary.includes("צבע מיוחד: זהב 2 ← —")), "the deletion is in the job's movements");
  // the source keeps its own
  const src = must(await loadTraits(srcWo));
  assert.equal(src.values.print?.pantones, "שחור X2");
  assert.equal(src.legacy.print?.[0]?.value, "זהב 2");
});
