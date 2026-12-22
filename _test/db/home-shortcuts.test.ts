// קיצורים בדף הבית (בעלים 16.11.2026): "כל מנהל יוכל לבחור קיצורים לדף הבית. למנהל אדמיניסטרציה תוסיף במסך הראשי,
// פתיחת הזמנה, תעודות משלוח, חשבשבת, פתיחת פקע, שחרור, ארוחות" — נשמר לכל משתמש במסד, ברירת מחדל לפי התפקיד,
// וקיצור שלא בתפקיד לא מוצג.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { ADMIN_DEFAULT, addableShortcuts, cleanShortcutIds, defaultShortcuts, MAX_SHORTCUTS, SHORTCUTS, visibleShortcuts } from "@/lib/mes/rules/home-shortcuts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(name: string) {
  const uid = `hs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const userOf = async (who: string) => ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2 order by m.created_at desc limit 1`, [who, p.plantId]))[0] as any).user_id as string;
  const manager = async (who: string, roles: string[]) => {
    asUser(uid);
    must(await api.createOperator({ name: who, email: `${crypto.randomUUID().slice(0, 8)}@t.test`, password: "12345678", role: "manager", roles: roles as never }));
    return userOf(who);
  };
  const worker = async (who: string) => {
    asUser(uid);
    must(await api.createOperator({ name: who, username: `w${crypto.randomUUID().slice(0, 6)}`, password: "1234", role: "operator", machineIds: [`${p.plantId}-kba`] }));
    return userOf(who);
  };
  return { owner: uid, plantId: p.plantId, manager, worker };
}

test("rules: the administration manager's default is exactly the owner's six, in his order", () => {
  assert.deepEqual(ADMIN_DEFAULT, ["order", "ship", "hash", "open", "release", "meals"]);
  const label = (id: string) => SHORTCUTS.find((s) => s.id === id)?.label;
  assert.deepEqual(ADMIN_DEFAULT.map(label), ["פתיחת הזמנה", "תעודות משלוח", "חשבשבת", "פתיחת פקע", "שחרור", "ארוחות"]);
  assert.deepEqual(defaultShortcuts({ role: "manager", roles: ["admin"] }), ADMIN_DEFAULT);
  assert.deepEqual(defaultShortcuts({ role: "manager", roles: ["owner"] }), ADMIN_DEFAULT);
  // שני תפקידים: האיחוד, בלי כפילויות, אדמיניסטרציה קודם
  const both = defaultShortcuts({ role: "manager", roles: ["admin", "production"] });
  assert.deepEqual(both.slice(0, 6), ADMIN_DEFAULT);
  assert.equal(new Set(both).size, both.length);
  assert.deepEqual(defaultShortcuts({ role: "operator" }), []);
});

test("rules: a shortcut outside the role is not shown, and a sent list is cleaned", () => {
  const owner = { role: "manager" as const, roles: ["owner" as const], modules: ["meals"] };
  assert.deepEqual(
    visibleShortcuts(owner, ADMIN_DEFAULT).map((s) => s.to),
    // ארוחות — המסך היומי /meals (הגדרות חלופה A שלב 5, 14.12.2026)
    ["/order", "/ship", "/hash", "/open", "/release", "/meals"],
  );
  // שחרור — גם למנהל אדמיניסטרציה (בעלים 16.11: "כן"): ששת האריחים מוצגים לו
  const admin = { role: "manager" as const, roles: ["admin" as const], modules: ["meals"] };
  assert.deepEqual(visibleShortcuts(admin, ADMIN_DEFAULT).map((s) => s.id), ADMIN_DEFAULT);
  assert.deepEqual(visibleShortcuts({ role: "manager", roles: ["admin", "production"], modules: ["meals"] }, ADMIN_DEFAULT).map((s) => s.id), ADMIN_DEFAULT);
  // ארוחות כמודול כבוי (src/modules/registry.ts): הקיצור לא מוצג, גם למנהל אדמיניסטרציה
  assert.equal(visibleShortcuts({ role: "manager", roles: ["admin"], modules: [] }, ADMIN_DEFAULT).some((s) => s.id === "meals"), false);
  // מכירות: אין ארוחות ואין תעודות משלוח
  const sales = { role: "manager" as const, roles: ["sales" as const] };
  assert.deepEqual(visibleShortcuts(sales, ADMIN_DEFAULT).map((s) => s.id), ["order", "hash"]);
  assert.equal(addableShortcuts(sales, []).some((s) => s.id === "meals"), false);
  // ספק חיצוני ומפעל ניסיון — כלום
  assert.deepEqual(visibleShortcuts({ role: "manager", roles: ["owner"], trial: {} }, ADMIN_DEFAULT), []);
  assert.deepEqual(cleanShortcutIds(["hash", "nope", "hash", 7, "ship"]), ["hash", "ship"]);
  assert.equal(cleanShortcutIds(SHORTCUTS.map((s) => s.id)).length, MAX_SHORTCUTS);
  assert.deepEqual(cleanShortcutIds("order"), []);
});

test("db: each manager's shortcuts are saved for that user, the admin starts from the six, reset goes back", async () => {
  const p = await plant("מפעל קיצורים");
  const anat = await p.manager("ענת קיצורים", ["admin"]);
  const yossi = await p.manager("יוסי קיצורים", ["production"]);

  asUser(anat);
  assert.deepEqual(must(await api.myShortcuts()), { ids: ADMIN_DEFAULT, saved: false });

  // הוספה, הסרה וסידור: הרשימה כולה נשמרת לפי הסדר; מזהה לא מוכר וכפילות נזרקים
  assert.deepEqual(must(await api.saveShortcuts({ ids: ["hash", "ship", "bogus", "hash", "lookup"] })), { ids: ["hash", "ship", "lookup"], saved: true });
  assert.deepEqual(must(await api.myShortcuts()), { ids: ["hash", "ship", "lookup"], saved: true });
  const row = (await raw(`select ids from home_shortcuts where plant_id = $1 and user_id = $2`, [p.plantId, anat]))[0] as any;
  assert.deepEqual(typeof row.ids === "string" ? JSON.parse(row.ids) : row.ids, ["hash", "ship", "lookup"]);

  // מנהל אחר לא מושפע — ברירת המחדל שלו
  asUser(yossi);
  assert.deepEqual(must(await api.myShortcuts()), { ids: defaultShortcuts({ role: "manager", roles: ["production"] }), saved: false });

  // רשימה ריקה היא בחירה (לא ברירת המחדל)
  asUser(anat);
  assert.deepEqual(must(await api.saveShortcuts({ ids: [] })), { ids: [], saved: true });
  assert.deepEqual(must(await api.resetShortcuts()), { ids: ADMIN_DEFAULT, saved: false });

  // הבעלים — גם הוא מתחיל מהשישה
  asUser(p.owner);
  assert.deepEqual(must(await api.myShortcuts()).ids, ADMIN_DEFAULT);

  // עובד — לא
  const worker = await p.worker("עובד קיצורים");
  asUser(worker);
  const res = await api.saveShortcuts({ ids: ["hash"] });
  assert.equal(res.ok, false);
});

test("prepress manager (owner 17.11: \"מנהל קדם דפוס יראה גם מסך שחרור בקיצורי הבית. ואת תחנת קדם הדפוס ממסך העובד\"): release and the prepress station in his default and shown; the release screen and its server open for him; migration 0224 adds both to a list he already saved, once", async () => {
  const prep = { role: "manager" as const, roles: ["prepress" as const] };
  const ids = defaultShortcuts(prep);
  assert.ok(ids.includes("release") && ids.includes("prepress-station"), ids.join());
  const shown = visibleShortcuts(prep, ids);
  assert.deepEqual(shown.filter((s) => ["release", "prepress-station"].includes(s.id)).map((s) => s.to), ["/release", "/queue/prepress"]);
  const { canOpen } = await import("@/lib/mes/rules/roles");
  for (const path of ["/release", "/route/abc", "/sheet/abc", "/queue/prepress"]) assert.equal(canOpen(prep, path), true, path);

  const p = await plant("מפעל קדם דפוס");
  const manager = await p.manager("מנהל קדם", ["prepress"]);
  asUser(p.owner);
  const { id: orderId } = must(await api.createOrder({ jobNo: String(880000 + Math.floor(Math.random() * 9999)), orderNo: "PO-KD", customer: "לקוח קדם", itemCode: "KD-1", description: "קופסה", qty: 500, gross: 500, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 500, gross: 500 }));
  asUser(manager);
  must(await api.listRelease());
  must(await api.saveRoute({ woId, centers: ["prepress", "pack"] }));
  must(await api.releaseWork([woId]));

  // a list he saved before: both added at the end, once; the owner's list untouched
  const file = (await import("node:fs")).readFileSync(new URL("../../migrations/0224_prepress_home_shortcuts.sql", import.meta.url), "utf8");
  await raw(`insert into home_shortcuts (plant_id, user_id, ids) values ($1, $2, '["dies", "lookup"]'::jsonb) on conflict (plant_id, user_id) do update set ids = excluded.ids`, [p.plantId, manager]);
  await raw(`insert into home_shortcuts (plant_id, user_id, ids) values ($1, $2, '["order"]'::jsonb) on conflict (plant_id, user_id) do update set ids = excluded.ids`, [p.plantId, p.owner]);
  await raw(file);
  await raw(file);
  const saved = async (user: string) => ((await raw(`select ids from home_shortcuts where plant_id = $1 and user_id = $2`, [p.plantId, user]))[0] as { ids: string[] }).ids;
  assert.deepEqual(await saved(manager), ["dies", "lookup", "release", "prepress-station"]);
  assert.deepEqual(await saved(p.owner), ["order"]);
  asUser(manager);
  assert.deepEqual(must(await api.myShortcuts()).ids, ["dies", "lookup", "release", "prepress-station"]);
});

test("prepress manager (owner 18.11: \"תוסיף קיצור דרך למנהלי קדם דפוס של תחנת דפוס ממסך העובד\"): the print station's queue is in his default and shown, opens for him and for the owner; migration 0257 adds it to a list he already saved, once", async () => {
  const prep = { role: "manager" as const, roles: ["prepress" as const] };
  const ids = defaultShortcuts(prep);
  assert.ok(ids.indexOf("print-station") === ids.indexOf("prepress-station") + 1, ids.join());
  assert.deepEqual(
    visibleShortcuts(prep, ids)
      .filter((s) => s.id === "print-station")
      .map((s) => [s.label, s.to]),
    [["תחנת דפוס", "/queue/print"]],
  );
  const owner = { role: "manager" as const, roles: ["owner" as const] };
  assert.equal(visibleShortcuts(owner, ["print-station"]).length, 1, "the owner may add it too");

  const p = await plant("מפעל קיצור דפוס");
  const manager = await p.manager("מנהל קדם דפוס", ["prepress"]);
  const file = (await import("node:fs")).readFileSync(new URL("../../migrations/0257_prepress_print_shortcut.sql", import.meta.url), "utf8");
  await raw(`insert into home_shortcuts (plant_id, user_id, ids) values ($1, $2, '["release", "prepress-station"]'::jsonb) on conflict (plant_id, user_id) do update set ids = excluded.ids`, [p.plantId, manager]);
  await raw(`insert into home_shortcuts (plant_id, user_id, ids) values ($1, $2, '["order"]'::jsonb) on conflict (plant_id, user_id) do update set ids = excluded.ids`, [p.plantId, p.owner]);
  await raw(file);
  await raw(file);
  const saved = async (user: string) => ((await raw(`select ids from home_shortcuts where plant_id = $1 and user_id = $2`, [p.plantId, user]))[0] as { ids: string[] }).ids;
  assert.deepEqual(await saved(manager), ["release", "prepress-station", "print-station"]);
  assert.deepEqual(await saved(p.owner), ["order"]);
  asUser(manager);
  assert.deepEqual(must(await api.myShortcuts()).ids, ["release", "prepress-station", "print-station"]);
});
