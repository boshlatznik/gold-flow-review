// מנוי וחבילות (הבעלים 8.12.2026, D-7/D-8): מכסת משתמשים לפי חבילה, פיילוט 30 יום ואז קריאה בלבד לשלוש פעולות בלבד
// (פתיחת הזמנה, פתיחת פקע, הוספת משתמש), הפעלה ידנית על ידי בעל הפלטפורמה (בעלים של מפעל הבית), ויומן שינויים.
// מפעל פנימי (אות הזהב) — אף פעם לא מוגבל. העמודה plants.edition היא של מיגרציה 0343: כאן מוסיפים אותה אם חסרה, כמו שהיא שם.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { judge, refusal, REFUSED_WHEN_READ_ONLY } from "@/lib/mes/rules/subscription";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails(r: R<unknown>, re: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
}
const call = (fn: unknown, arg?: unknown) => (fn as (o?: unknown) => Promise<R<never>>)(arg);
const id8 = () => crypto.randomUUID().slice(0, 8);
const DAY = "2026-12-01";

async function newUser(label: string) {
  const uid = `${label}-${id8()}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, label, `${uid}@t.test`]);
  return uid;
}

/** אות הזהב — מפעל הבית: המפעל הרגיל הראשון בקובץ (נפתח לפני כל מפעל אחר) */
let home: Promise<{ uid: string; plantId: string }> | null = null;
async function platform() {
  home ??= (async () => {
    // הקובץ מתחיל על מסד נקי: העמודה של 0343 (אם עוד אין) — כמו שהיא שם
    await raw(`alter table plants add column if not exists edition text not null default 'internal'`);
    const uid = await newUser("gl");
    asUser(uid);
    const p = must(await api.bootstrap({ plantName: "אות הזהב" }));
    return { uid, plantId: p.plantId };
  })();
  const h = await home;
  asUser(h.uid);
  return h;
}

/** מפעל לקוח (לא פנימי), אחרי שמפעל הבית כבר קיים */
async function customerPlant(edition = "standard") {
  await platform();
  const uid = await newUser("cust");
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: `מפעל ${id8()}` }));
  await raw(`update plants set edition = $2 where id = $1`, [p.plantId, edition]);
  return { uid, plantId: p.plantId };
}
const membersOf = async (plantId: string) => Number(((await raw(`select count(*)::int as n from members where plant_id = $1 and partner_id = ''`, [plantId])) as unknown as { n: number }[])[0]!.n);
async function addWorker(n: string) {
  return api.createOperator({ name: `עובד ${n}`, email: `w-${n}-${id8()}@t.test`, password: "12345678", role: "operator" } as never);
}
let jobSeq = 7_300_000;
const newOrder = async () => {
  const jobNo = String(++jobSeq);
  return api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: DAY } as never);
};
const setPkg = async (plantId: string, packageId: string) => {
  await platform();
  return call(api.setPlantSubscription, { plantId, action: "set_package", packageId, reason: "בדיקה" });
};

test("rules: the refused list is the three actions and nothing else; internal and trial plants are exempt", () => {
  assert.deepEqual([...REFUSED_WHEN_READ_ONLY].sort(), ["add_member", "create_order", "create_work_order"]);
  const base = { edition: "standard", isTrial: false, row: null, plantCreatedAt: new Date("2026-12-01"), pilotDays: 30, maxUsers: 10, used: 3, now: new Date("2026-12-10") };
  assert.equal(refusal(judge(base), "create_order"), null);
  const late = judge({ ...base, now: new Date("2027-01-15") });
  assert.equal(late.readOnlyReason, "pilot_expired");
  assert.match(refusal(late, "create_order")!, /שדרוג חבילה/);
  assert.equal(refusal(judge({ ...base, edition: "internal", now: new Date("2030-01-01"), used: 999 }), "add_member"), null);
  assert.equal(refusal(judge({ ...base, edition: null, now: new Date("2030-01-01") }), "create_order"), null, "a missing edition is internal");
  assert.equal(refusal(judge({ ...base, isTrial: true, now: new Date("2030-01-01") }), "create_order"), null);
});

test("limits: a package of 10 lets the 10th user in and blocks the 11th, with the upgrade link", async () => {
  const c = await customerPlant();
  must(await setPkg(c.plantId, "up_to_10").then((r) => r as R<unknown>));
  asUser(c.uid);
  assert.equal(await membersOf(c.plantId), 1);
  for (let i = 2; i <= 10; i++) must(await addWorker(String(i)));
  assert.equal(await membersOf(c.plantId), 10);
  const eleventh = await addWorker("11");
  fails(eleventh, /עד 10 משתמשים.*שדרוג חבילה/);
  assert.match((eleventh as { error: string }).error, /\/manage\?tab=subscription/);
  assert.equal(await membersOf(c.plantId), 10, "nothing was added");
});

test("limits: a supplier user does not count, a bigger package lets the next one in", async () => {
  const c = await customerPlant();
  must(await setPkg(c.plantId, "up_to_10").then((r) => r as R<unknown>));
  asUser(c.uid);
  for (let i = 2; i <= 10; i++) must(await addWorker(String(i)));
  await raw(`update members set partner_id = 'sup-1' where plant_id = $1 and display_name = 'עובד 10'`, [c.plantId]);
  must(await addWorker("again"));
  fails(await addWorker("over"), /שדרוג חבילה/);
  must(await setPkg(c.plantId, "up_to_25").then((r) => r as R<unknown>));
  asUser(c.uid);
  must(await addWorker("after-upgrade"));
});

test("internal plant is never limited, even with the smallest package row and an expired pilot", async () => {
  const gl = await platform();
  await raw(`update plants set created_at = now() - interval '400 days' where id = $1`, [gl.plantId]);
  await raw(`insert into plant_subscriptions (plant_id, package_id, status, pilot_ends_at) values ($1, 'up_to_10', 'pilot', now() - interval '300 days') on conflict (plant_id) do update set package_id = 'up_to_10', status = 'pilot', pilot_ends_at = now() - interval '300 days'`, [gl.plantId]);
  asUser(gl.uid);
  for (let i = 0; i < 12; i++) must(await addWorker(`gl${i}`));
  assert.ok((await membersOf(gl.plantId)) > 10);
  const o = must(await newOrder());
  must(await api.advanceOrder({ orderId: o.id, qty: 1000, gross: 1000 } as never));
  const mine = must(await call(api.getMySubscription));
  assert.equal(mine.state.exempt, true);
  assert.equal(mine.state.readOnly, false);
  await raw(`delete from plant_subscriptions where plant_id = $1`, [gl.plantId]);
});

test("pilot: open for 30 days, then exactly create-order / create-work-order / add-member are refused; reading and other writes stay", async () => {
  const c = await customerPlant();
  asUser(c.uid);
  const o = must(await newOrder());
  const inPilot = must(await call(api.getMySubscription));
  assert.equal(inPilot.state.status, "pilot");
  assert.equal(inPilot.state.readOnly, false);
  must(await addWorker("pilot-ok"));
  // היום ה־31
  await raw(`update plants set created_at = now() - interval '31 days' where id = $1`, [c.plantId]);
  fails(await newOrder(), /הפיילוט הסתיימה.*שדרוג חבילה/);
  fails(await api.advanceOrder({ orderId: o.id, qty: 1000, gross: 1000 } as never), /הפיילוט הסתיימה/);
  fails(await addWorker("late"), /הפיילוט הסתיימה/);
  // the main order screen (createPurchaseOrder) is refused too (release-1209 review: it was not guarded)
  fails(
    await api.createPurchaseOrder({
      customer: "לקוח פיילוט", orderNo: "PO-PILOT-31", dueDate: "2027-01-20", orderSource: "הזמנת רכש", sourceRef: "", spec: {},
      lines: [{ itemCode: "PIL-31", description: "קופסה", qty: 1000, unitPrice: "1.00", due: "", details: "" }], registerCustomer: false,
    } as never),
    /הפיילוט הסתיימה/,
  );
  // לא ברשימה: קריאה וכתיבה אחרת ממשיכות
  const mine = must(await call(api.getMySubscription));
  assert.equal(mine.state.readOnly, true);
  assert.equal(mine.state.pilotExpired, true);
  must(await api.listOrders());
  const worker = ((await raw(`select user_id from members where plant_id = $1 and display_name = 'עובד pilot-ok'`, [c.plantId])) as unknown as { user_id: string }[])[0]!.user_id;
  must(await api.renameMember({ userId: worker, name: "שם חדש" } as never));
  // יום 29 — עדיין פתוח
  await raw(`update plants set created_at = now() - interval '29 days' where id = $1`, [c.plantId]);
  must(await newOrder());
});

test("activation lifts the pilot lock; suspension blocks again; every change is logged with its reason", async () => {
  const c = await customerPlant();
  await raw(`update plants set created_at = now() - interval '60 days' where id = $1`, [c.plantId]);
  asUser(c.uid);
  fails(await newOrder(), /הפיילוט הסתיימה/);
  await platform();
  must(await call(api.setPlantSubscription, { plantId: c.plantId, action: "activate", packageId: "up_to_25", reason: "שולם בהעברה" }));
  asUser(c.uid);
  must(await newOrder());
  assert.equal(must(await call(api.getMySubscription)).state.status, "active");
  await platform();
  must(await call(api.setPlantSubscription, { plantId: c.plantId, action: "suspend", reason: "לא שולם" }));
  asUser(c.uid);
  fails(await newOrder(), /מושהה.*שדרוג חבילה/);
  fails(await addWorker("x"), /מושהה/);
  must(await api.listOrders());
  await platform();
  fails(await call(api.setPlantSubscription, { plantId: c.plantId, action: "activate", reason: "" }), /סיבה/);
  const log = must(await call(api.listSubscriptionLog, { plantId: c.plantId })) as { action: string; reason: string; byName: string; statusTo: string }[];
  assert.deepEqual(log.map((l) => [l.action, l.statusTo, l.reason]).reverse(), [["activate", "active", "שולם בהעברה"], ["suspend", "suspended", "לא שולם"]]);
  assert.ok(log.every((l) => l.byName));
});

test("only the platform owner (owner of the home plant) opens /platform/plants and changes subscriptions", async () => {
  const c = await customerPlant();
  const other = await customerPlant();
  const gl = await platform();
  // בעל הפלטפורמה רואה את כולם, עם מהדורה, חבילה, מצב ומשתמשים
  const list = must(await call(api.listPlatformPlants)) as { plants: { plantId: string; edition: string; status: string; used: number }[]; packages: unknown[] };
  const row = list.plants.find((p) => p.plantId === c.plantId)!;
  assert.deepEqual([row.edition, row.status, row.used], ["standard", "pilot", 1]);
  assert.equal(list.plants.find((p) => p.plantId === gl.plantId)!.edition, "internal");
  // בעלים של מפעל אחר
  for (const who of [c.uid, other.uid]) {
    asUser(who);
    fails(await call(api.listPlatformPlants), /בעל הפלטפורמה/);
    fails(await call(api.setPlantSubscription, { plantId: other.plantId, action: "activate", packageId: "up_to_50", reason: "ניסיון" }), /בעל הפלטפורמה/);
    fails(await call(api.savePackage, { id: "up_to_10", name: "x", maxUsers: 99, priceNote: "", active: true }), /בעל הפלטפורמה/);
    fails(await call(api.listSubscriptionLog, { plantId: c.plantId }), /בעל הפלטפורמה/);
  }
  // מנהל אחר (לא בעלים) במפעל הבית, ועובד
  asUser(gl.uid);
  for (const [role, roles] of [["manager", ["admin"]], ["operator", []]] as const) {
    const email = `h-${role}-${id8()}@t.test`;
    must(await api.createOperator({ name: role, email, password: "12345678", role, roles } as never));
    const uid = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.email = $1`, [email])) as unknown as { user_id: string }[])[0]!.user_id;
    asUser(uid);
    fails(await call(api.listPlatformPlants), /בעל הפלטפורמה|תפקיד/);
    fails(await call(api.setPlantSubscription, { plantId: c.plantId, action: "suspend", reason: "ניסיון" }), /בעל הפלטפורמה|תפקיד/);
    asUser(gl.uid);
  }
  assert.equal(((await raw(`select status from plant_subscriptions where plant_id = $1`, [c.plantId])) as unknown as { status: string }[]).length, 0, "no refused call changed anything");
  // פנימי: אין מנוי לשנות
  fails(await call(api.setPlantSubscription, { plantId: gl.plantId, action: "suspend", reason: "בדיקה" }), /פנימי/);
});

test("upgrade request: one open task for the platform owner, from the plant's owner only", async () => {
  const c = await customerPlant();
  asUser(c.uid);
  must(await call(api.requestUpgrade, { packageId: "up_to_50", note: "מתרחבים" }));
  fails(await call(api.requestUpgrade, { packageId: "up_to_50", note: "" }), /כבר נשלחה/);
  assert.equal(must(await call(api.getMySubscription)).requested, true);
  const gl = await platform();
  const tasks = (await raw(`select title, assignee_role, plant_id from tasks where plant_id = $1 and description like $2`, [gl.plantId, `[plan-upgrade:${c.plantId}]%`])) as unknown as { title: string; assignee_role: string }[];
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]!.assignee_role, "owner");
  // מפעל פנימי: אין מה לבקש
  fails(await call(api.requestUpgrade, { packageId: "", note: "" }), /אין מנוי/);
  // עובד במפעל הלקוח לא מבקש
  asUser(c.uid);
  must(await addWorker("req"));
});

test("packages are seeded as configurable bands with no prices", async () => {
  await platform();
  const rows = (await raw(`select id, max_users, price_note from plan_packages order by sort`)) as unknown as { id: string; max_users: number | null; price_note: string }[];
  assert.deepEqual(rows.map((r) => r.max_users), [10, 25, 50], "exactly three packages, no unlimited one");
  assert.ok(rows.every((r) => r.price_note === ""), "the price is a text the owner fills");
  must(await call(api.savePackage, { id: "up_to_10", name: "עד 10 משתמשים", maxUsers: 12, priceNote: "לפי הצעה", active: true }));
  assert.equal(((await raw(`select max_users from plan_packages where id = 'up_to_10'`)) as unknown as { max_users: number }[])[0]!.max_users, 12);
  must(await call(api.savePackage, { id: "up_to_10", name: "עד 10 משתמשים", maxUsers: 10, priceNote: "", active: true }));
  // מפעל מעל 50: חבילה מותאמת נוצרת ידנית (לא נזרעת)
  must(await call(api.savePackage, { id: "custom_big", name: "מותאם 80", maxUsers: 80, priceNote: "", active: true }));
  assert.equal(((await raw(`select max_users from plan_packages where id = 'custom_big'`)) as unknown as { max_users: number }[])[0]!.max_users, 80);
  await raw(`delete from plan_packages where id = 'custom_big'`);
});

test("a pilot plant with no package choice gets the 10-user package", async () => {
  const c = await customerPlant();
  asUser(c.uid);
  const s = must(await call(api.getMySubscription)).state;
  assert.deepEqual([s.packageId, s.maxUsers], ["up_to_10", 10]);
});
