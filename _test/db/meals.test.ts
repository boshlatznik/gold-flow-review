// הזמנת ארוחות צהריים (בעלים 11.11.2026): מי מזמין (ברירת מחדל: לא), בחירה לפי הקטגוריות, הזמנה אחת לעובד ליום,
// עדכון וביטול עד שעת הסגירה, מנהל בשם עובד גם אחריה, סיכום היום, ניהול תפריט, קריאת תפריט ב־AI, דוח חודשי ו־CSV.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as meals from "@/modules/meals/api";
import { useMealMenuAi } from "@/modules/meals/server/menu-ai.server";
import { israelInstant, israelYmd, minuteInIsrael } from "@/lib/mes/rules/dates";
import { checkPicks, cleanNames, countItems, cutoffText, isMealDay, mealsOpen, monthCsv, monthRange, monthRows, parseCutoff, restaurantText, type MealCategory } from "@/modules/meals/rules/meals";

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

async function plant(name: string) {
  const uid = `ml-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  // ארוחות הוא מודול (src/modules/registry.ts): מפעל חדש מתחיל בלעדיו, והבעלים מדליק
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [p.plantId]);
  const userOf = async (who: string) => ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2 order by m.created_at desc limit 1`, [who, p.plantId]))[0] as any).user_id as string;
  const worker = async (who: string) => {
    asUser(uid);
    must(await api.createOperator({ name: who, username: `w${crypto.randomUUID().slice(0, 6)}`, password: "1234", role: "operator", machineIds: [`${p.plantId}-kba`] }));
    return userOf(who);
  };
  const manager = async (who: string, roles: string[]) => {
    asUser(uid);
    must(await api.createOperator({ name: who, email: `${crypto.randomUUID().slice(0, 8)}@t.test`, password: "12345678", role: "manager", roles: roles as never }));
    return userOf(who);
  };
  /** תפריט: בשר (1) עוף, שניצל · תוספות (2) אורז, פירה, צ׳יפס · סלט (1) ירקות */
  const menu = async () => {
    asUser(uid);
    let view = must(await meals.mealsAdmin());
    const id = (cat: string) => view.menu.find((c) => c.name === cat)!.id;
    for (const [cat, item] of [["בשר", "עוף"], ["בשר", "שניצל"], ["תוספות", "אורז"], ["תוספות", "פירה"], ["תוספות", "צ׳יפס"], ["סלט", "סלט ירקות"]] as const) {
      view = must(await meals.saveMealItem({ categoryId: id(cat), name: item }));
    }
    const item = (n: string) => view.menu.flatMap((c) => c.items).find((i) => i.name === n)!.id;
    return { view, item };
  };
  /** שעת סגירה שתמיד פתוחה / תמיד סגורה עכשיו, כדי שהבדיקה לא תלויה בשעה שבה היא רצה */
  const cutoff = async (state: "open" | "closed") => {
    await raw(`insert into meal_settings (plant_id, cutoff_minute) values ($1, $2) on conflict (plant_id) do update set cutoff_minute = excluded.cutoff_minute`, [p.plantId, state === "open" ? 1440 : 0]);
  };
  return { owner: uid, plantId: p.plantId, worker, manager, menu, cutoff };
}

/** היום יום הזמנה? בשישי, בשבת ובחג הבדיקות של ההזמנה עצמה בודקות שהיא נדחית */
const mealDayToday = isMealDay(israelYmd());

test("rules: meal days are Sunday to Thursday without holidays, and the cutoff is by the Israel clock", () => {
  assert.equal(isMealDay("2026-11-08"), true, "Sunday");
  assert.equal(isMealDay("2026-11-12"), true, "Thursday");
  assert.equal(isMealDay("2026-11-13"), false, "Friday");
  assert.equal(isMealDay("2026-11-14"), false, "Saturday");
  assert.equal(isMealDay("2026-09-21"), false, "Yom Kippur 2026 is a rest day");
  assert.equal(cutoffText(600), "10:00");
  assert.equal(parseCutoff("9:30"), 570);
  assert.equal(parseCutoff("25:00"), null);
  // 09:59 בישראל פתוח, 10:00 סגור — גם כשהשרת ב־UTC
  assert.equal(mealsOpen(600, israelInstant("2026-11-11", 599)), true);
  assert.equal(mealsOpen(600, israelInstant("2026-11-11", 600)), false);
  assert.equal(mealsOpen(600, israelInstant("2026-11-13", 480)), false, "Friday morning: not a meal day");
  assert.equal(minuteInIsrael(israelInstant("2026-07-01", 599)), 599, "summer time too");
  assert.deepEqual(monthRange("2026-12"), { from: "2026-12-01", to: "2027-01-01" });
  assert.equal(monthRange("2026-13"), null);
});

test("rules: one meat, up to two sides, a dish that is off today is refused", () => {
  const menu: MealCategory[] = [
    { id: "c1", name: "בשר", maxPicks: 1, items: [{ id: "a", name: "עוף", offToday: false }, { id: "b", name: "שניצל", offToday: true }] },
    { id: "c2", name: "תוספות", maxPicks: 2, items: [{ id: "x", name: "אורז", offToday: false }, { id: "y", name: "פירה", offToday: false }, { id: "z", name: "צ׳יפס", offToday: false }] },
  ];
  const good = checkPicks(menu, ["a", "x", "y"]);
  assert.equal(good.ok, true);
  assert.deepEqual(good.ok && good.picks.map((p) => `${p.category}:${p.name}`), ["בשר:עוף", "תוספות:אורז", "תוספות:פירה"]);
  assert.equal(checkPicks(menu, ["a", "x", "y", "z"]).ok, false, "three sides");
  assert.equal(checkPicks(menu, ["b"]).ok, false, "off today");
  assert.equal(checkPicks(menu, ["a", "gone"]).ok, false, "not on the menu");
  assert.equal(checkPicks(menu, []).ok, false, "nothing picked");
});

test("default is not ordering: an unmarked worker gets no menu and cannot order; marking opens it", async () => {
  const p = await plant("מפעל ארוחות א");
  const dan = await p.worker("דן");
  const { item } = await p.menu();
  await p.cutoff("open");
  asUser(dan);
  const before = must(await meals.mealToday());
  assert.equal(before.eligible, false);
  assert.deepEqual(before.menu, []);
  fails(await meals.saveMealOrder({ itemIds: [item("עוף")], note: "" }), /לא סומנת/);
  asUser(p.owner);
  must(await meals.setMealMember({ userId: dan, meals: true }));
  asUser(dan);
  const after = must(await meals.mealToday());
  assert.equal(after.eligible, true);
  assert.equal(after.mealDay, mealDayToday);
  if (mealDayToday) assert.deepEqual(after.menu.map((c) => `${c.name}:${c.maxPicks}`), ["בשר:1", "תוספות:2", "סלט:1"]);
});

test("a worker orders, updates and cancels before the cutoff: one order per worker per day", { skip: !mealDayToday && "not a meal day today" }, async () => {
  const p = await plant("מפעל ארוחות ב");
  const dan = await p.worker("דן");
  const { item } = await p.menu();
  await p.cutoff("open");
  asUser(p.owner);
  must(await meals.setMealMember({ userId: dan, meals: true }));
  asUser(dan);
  fails(await meals.saveMealOrder({ itemIds: [item("עוף"), item("שניצל")], note: "" }), /בוחרים עד 1/);
  fails(await meals.saveMealOrder({ itemIds: [item("אורז"), item("פירה"), item("צ׳יפס")], note: "" }), /בוחרים עד 2/);
  const first = must(await meals.saveMealOrder({ itemIds: [item("עוף"), item("אורז"), item("פירה")], note: "בלי בצל" }));
  assert.deepEqual(first.items.map((i) => i.name), ["עוף", "אורז", "פירה"]);
  assert.equal(first.note, "בלי בצל");
  // עדכון: אותה שורה, לא הזמנה שנייה
  must(await meals.saveMealOrder({ itemIds: [item("שניצל"), item("צ׳יפס"), item("סלט ירקות")], note: "" }));
  const rows = await raw(`select items, note from meal_orders where plant_id = $1 and user_id = $2`, [p.plantId, dan]);
  assert.equal(rows.length, 1, "unique on worker + day");
  const mine = must(await meals.mealToday()).order!;
  assert.deepEqual(mine.items.map((i) => i.name), ["שניצל", "צ׳יפס", "סלט ירקות"]);
  assert.equal(mine.note, "");
  assert.deepEqual(must(await meals.cancelMealOrder({})), { cancelled: true });
  assert.equal(must(await meals.mealToday()).order, null);
});

test("after the cutoff a worker cannot order, change or cancel; any manager can, also for a worker", { skip: !mealDayToday && "not a meal day today" }, async () => {
  const p = await plant("מפעל ארוחות ג");
  const dan = await p.worker("דן");
  const gil = await p.worker("עובד ד");
  const prod = await p.manager("מנהל ייצור", ["production"]);
  const { item } = await p.menu();
  asUser(p.owner);
  must(await meals.setMealMember({ userId: dan, meals: true }));
  await p.cutoff("open");
  asUser(dan);
  must(await meals.saveMealOrder({ itemIds: [item("עוף")], note: "" }));
  await p.cutoff("closed");
  assert.equal(must(await meals.mealToday()).open, false);
  fails(await meals.saveMealOrder({ itemIds: [item("שניצל")], note: "" }), /נסגרו/);
  fails(await meals.cancelMealOrder({}), /נסגרו/);
  // עובד לא מזמין בשם אחר
  fails(await meals.saveMealOrder({ itemIds: [item("עוף")], note: "", userId: gil }), /מנהל/);
  // כל מנהל (לא רק אדמיניסטרציה): מתקן לדן ומזמין לאיש ה־IT לשעבר, שלא סומן, אחרי הסגירה
  asUser(prod);
  must(await meals.saveMealOrder({ itemIds: [item("שניצל"), item("אורז")], note: "תוקן", userId: dan }));
  must(await meals.saveMealOrder({ itemIds: [item("עוף")], note: "", userId: gil }));
  // הסיכום וה־PDF — רק אדמיניסטרציה ובעלים (בעלים 12.11: "תכניס את זה לאיזור בניהול")
  fails(await meals.mealsBoard(), /תפקיד/);
  fails(await meals.mealsOrderPdf(), /תפקיד/);
  asUser(p.owner);
  const board = must(await meals.mealsBoard());
  assert.deepEqual(board.orders.map((o) => `${o.name}: ${o.items.map((i) => i.name).join("+")}`).sort(), ["איש ה־IT לשעבר: עוף", "דן: שניצל+אורז"]);
  asUser(prod);
  must(await meals.cancelMealOrder({ userId: gil }));
  asUser(p.owner);
  assert.equal(must(await meals.mealsBoard()).orders.length, 1);
  // עובד לא רואה את הסיכום
  asUser(dan);
  fails(await meals.mealsBoard(), /מנהל/);
});

test("today's board: counts per dish, who has not ordered yet, and the text for the restaurant", { skip: !mealDayToday && "not a meal day today" }, async () => {
  const p = await plant("מפעל ארוחות ד");
  const dan = await p.worker("דן");
  const gil = await p.worker("עובד ד");
  const roni = await p.worker("רוני");
  await p.worker("לא מזמין");
  const { item } = await p.menu();
  await p.cutoff("open");
  asUser(p.owner);
  for (const u of [dan, gil, roni]) must(await meals.setMealMember({ userId: u, meals: true }));
  asUser(dan);
  must(await meals.saveMealOrder({ itemIds: [item("עוף"), item("אורז"), item("פירה")], note: "בלי בצל" }));
  asUser(gil);
  must(await meals.saveMealOrder({ itemIds: [item("עוף"), item("אורז")], note: "" }));
  asUser(p.owner);
  const board = must(await meals.mealsBoard());
  assert.deepEqual(board.missing.map((m) => m.name), ["רוני"], "only marked workers count as missing");
  const counts = countItems(board.orders, board.menu);
  assert.deepEqual(counts.map((c) => `${c.count} ${c.name}`), ["2 עוף", "2 אורז", "1 פירה"], "in menu order");
  const text = restaurantText(board.plantName, board.day, board.orders, board.menu);
  assert.match(text, /סה״כ 2 מנות/);
  assert.match(text, /2 × עוף/);
  assert.match(text, /דן: עוף, אורז, פירה \(בלי בצל\)/);
});

test("menu management: admin only; a dish off today cannot be ordered and returns tomorrow; removing a dish keeps past orders", async () => {
  const p = await plant("מפעל ארוחות ה");
  const dan = await p.worker("דן");
  const prod = await p.manager("מנהל ייצור", ["production"]);
  const { view, item } = await p.menu();
  await p.cutoff("open");
  asUser(prod);
  fails(await meals.mealsAdmin(), /תפקיד/);
  fails(await meals.saveMealItem({ categoryId: view.menu[0]!.id, name: "סטייק" }), /תפקיד/);
  asUser(dan);
  fails(await meals.setMealCutoff("11:00"), /מנהל/);
  asUser(p.owner);
  must(await meals.setMealMember({ userId: dan, meals: true }));
  assert.equal(must(await meals.setMealCutoff("11:30")).cutoff, "11:30");
  fails(await meals.setMealCutoff("לא שעה"), /לא תקינה/);
  await p.cutoff("open");
  const off = must(await meals.setMealItemOff({ id: item("שניצל"), off: true }));
  assert.equal(off.menu[0]!.items.find((i) => i.name === "שניצל")!.offToday, true);
  if (mealDayToday) {
    asUser(dan);
    fails(await meals.saveMealOrder({ itemIds: [item("שניצל")], note: "" }), /לא זמינה היום/);
    must(await meals.saveMealOrder({ itemIds: [item("עוף")], note: "" }));
  }
  // הסימון על תאריך: אתמול כבר לא חל
  await raw(`update meal_menu_items set off_day = current_date - 3 where id = $1`, [item("שניצל")]);
  asUser(p.owner);
  assert.equal(must(await meals.mealsAdmin()).menu[0]!.items.find((i) => i.name === "שניצל")!.offToday, false);
  const less = must(await meals.deleteMealItem(item("עוף")));
  assert.deepEqual(less.menu[0]!.items.map((i) => i.name), ["שניצל"]);
  if (mealDayToday) assert.equal(must(await meals.mealsBoard()).orders[0]!.items[0]!.name, "עוף", "the order keeps the dish it was made with");
  // קטגוריה: שינוי כמה בוחרים, והסרה עם המנות
  const sides = less.menu.find((c) => c.name === "תוספות")!;
  assert.equal(must(await meals.saveMealCategory({ id: sides.id, name: "תוספות", maxPicks: 3 })).menu.find((c) => c.id === sides.id)!.maxPicks, 3);
  assert.equal(must(await meals.deleteMealCategory(sides.id)).menu.some((c) => c.name === "תוספות"), false);
});

test("reading a menu page: the AI only proposes; nothing changes until the admin approves", async () => {
  const p = await plant("מפעל ארוחות ו");
  await p.menu();
  useMealMenuAi(async ({ text }) => {
    assert.match(text, /שווארמה/);
    return [
      { name: "בשרים", maxPicks: 1, items: ["שווארמה", "קבב"] },
      { name: "תוספות", maxPicks: 2, items: ["חומוס", "מג׳דרה"] },
      { name: "סלט", maxPicks: 1, items: ["סלט קצוץ"] },
    ];
  });
  try {
    asUser(p.owner);
    fails(await meals.readMealMenu({ text: "" }), /צרפו/);
    const draft = must(await meals.readMealMenu({ text: "בשרים: שווארמה, קבב. תוספות: חומוס, מג׳דרה. סלט קצוץ" }));
    assert.equal(draft.length, 3);
    assert.deepEqual(must(await meals.mealsAdmin()).menu[0]!.items.map((i) => i.name), ["עוף", "שניצל"], "still the old menu");
    const next = must(await meals.replaceMealMenu(draft));
    assert.deepEqual(next.menu.map((c) => `${c.name}(${c.maxPicks}): ${c.items.map((i) => i.name).join(", ")}`), ["בשרים(1): שווארמה, קבב", "תוספות(2): חומוס, מג׳דרה", "סלט(1): סלט קצוץ"]);
  } finally {
    useMealMenuAi(null);
  }
});

test("translations are kept: a new menu keeps known names, a renamed dish loses its old translation (owner 12.11)", async () => {
  assert.deepEqual(cleanNames({ en: " Rice ", th: "ข้าว", hi: "", xx: "no", he: "אורז" }), { en: "Rice", th: "ข้าว" });
  const p = await plant("מפעל ארוחות תרגום");
  await p.menu();
  asUser(p.owner);
  const { key } = must(await meals.createMealBotKey());
  const full = (he: string) => ({ he, en: `EN ${he}`, th: `TH ${he}`, hi: `HI ${he}` });
  let view = must(await meals.mealsAdmin());
  const all = view.menu.flatMap((c) => [c, ...c.items]);
  must(await bot(key, "POST", "names", { names: all.map((x) => ({ id: x.id, ...full(x.name) })) }).then((r) => ({ ok: r.body.ok, data: r.body })));
  // שינוי שם: התרגום הישן כבר לא נכון
  view = must(await meals.mealsAdmin());
  const chicken = view.menu[0]!.items.find((i) => i.name === "עוף")!;
  assert.equal(chicken.names?.th, "TH עוף");
  view = must(await meals.saveMealItem({ id: chicken.id, categoryId: "", name: "עוף בגריל" }));
  assert.deepEqual(view.menu[0]!.items.find((i) => i.id === chicken.id)!.names, {});
  // תפריט חדש בלי תרגומים: שם שכבר תורגם שומר את התרגום, חדש — עברית עד שהבוט שולח
  view = must(await meals.replaceMealMenu([{ name: "בשר", maxPicks: 1, items: ["שניצל", "קבב"] }]));
  assert.equal(view.menu[0]!.names?.en, "EN בשר");
  assert.equal(view.menu[0]!.items.find((i) => i.name === "שניצל")!.names?.hi, "HI שניצל");
  assert.deepEqual(view.menu[0]!.items.find((i) => i.name === "קבב")!.names, {});
});

test("monthly report: days and dates per worker for the chosen month, and a CSV Excel opens in Hebrew", async () => {
  const p = await plant("מפעל ארוחות ז");
  const dan = await p.worker("דן");
  const gil = await p.worker("עובד ד");
  const put = (user: string, name: string, day: string) =>
    raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, $2, $3::date, $4, '[{"id":"a","name":"עוף","category":"בשר"}]'::jsonb)`, [p.plantId, user, day, name]);
  await put(dan, "דן", "2026-10-04");
  await put(dan, "דן", "2026-10-05");
  await put(dan, "דן", "2026-10-29");
  await put(gil, "עובד ד", "2026-10-05");
  await put(dan, "דן", "2026-11-01");
  await put("gone-user", "עובד שעזב", "2026-10-06");
  // אותו עובד באותו יום — נדחה במסד
  await assert.rejects(() => put(dan, "דן", "2026-10-04"));
  asUser(p.owner);
  const oct = must(await meals.mealsMonth("2026-10"));
  assert.deepEqual(oct.rows.map((r) => `${r.name}: ${r.days.length} (${r.days.join(",")})`), ["איש ה־IT לשעבר: 1 (2026-10-05)", "דן: 3 (2026-10-04,2026-10-05,2026-10-29)", "עובד שעזב: 1 (2026-10-06)"]);
  assert.deepEqual(must(await meals.mealsMonth("2026-11")).rows.map((r) => r.days), [["2026-11-01"]]);
  fails(await meals.mealsMonth("2026-1"), /חודש/);
  const csv = monthCsv(oct.rows);
  assert.equal(csv.charCodeAt(0), 0xfeff, "BOM first");
  assert.match(csv, /עובד,מספר ימים,תאריכים/);
  assert.match(csv, /דן,3,04\/10\/2026 · 05\/10\/2026 · 29\/10\/2026/);
  assert.deepEqual(monthRows([{ userId: "u", name: "א", day: "2026-10-02" }, { userId: "u", name: "א", day: "2026-10-01" }])[0]!.days, ["2026-10-01", "2026-10-02"]);
  // הדוח לאדמיניסטרציה בלבד
  asUser(dan);
  fails(await meals.mealsMonth("2026-10"), /מנהל/);
});

test("another plant never sees this plant's menu, orders or people", async () => {
  const a = await plant("מפעל ארוחות ח");
  const b = await plant("מפעל ארוחות ט");
  const dan = await a.worker("דן");
  const { item } = await a.menu();
  await a.cutoff("open");
  asUser(b.owner);
  fails(await meals.setMealMember({ userId: dan, meals: true }), /לא נמצא/);
  fails(await meals.saveMealItem({ id: item("עוף"), name: "שונה" }), /לא נמצאה/);
  must(await meals.deleteMealItem(item("עוף")));
  assert.equal(must(await meals.mealsBoard()).people.some((x) => x.userId === dan), false);
  asUser(a.owner);
  assert.equal(must(await meals.mealsAdmin()).menu[0]!.items.some((i) => i.name === "עוף"), true, "untouched by the other plant");
});

// בוט הוואטסאפ (בעלים 11.11.2026, docs/meals-bot.md): מפתח, תפריט מתמונה, ההזמנה לקבוצה, הדוח החודשי, ולא לשלוח פעמיים
const { handleMealsBot } = await import("@/modules/meals/server/bot.server");
const { lastMealDay, mealDaysOf, parseBotMenu, monthCsv: matrixCsv } = await import("@/modules/meals/rules/meals");
const { addDaysYmd } = await import("@/lib/mes/rules/dates");

async function bot(key: string, method: "GET" | "POST", action: string, body?: unknown) {
  const res = await handleMealsBot(
    new Request(`http://local/api/meals-bot/${action}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
    action.split("?")[0]!,
  );
  return { status: res.status, body: (await res.json()) as any };
}

test("rules: the last workday of the month and the monthly table with a count per date", () => {
  assert.equal(lastMealDay("2026-11"), "2026-11-30", "Monday 30.11");
  assert.equal(lastMealDay("2027-04"), "2027-04-29", "30.4.2027 is Friday");
  assert.equal(mealDaysOf("2026-11").includes("2026-11-13"), false, "no Fridays");
  const csv = matrixCsv([{ userId: "a", name: "דן", days: ["2026-11-01", "2026-11-02"] }, { userId: "b", name: "עובד ד", days: ["2026-11-02"] }], "2026-11");
  const lines = csv.slice(1).split("\r\n");
  assert.equal(lines[0]!.split(",").slice(0, 5).join(","), "עובד,מספר ימים,תאריכים,01/11,02/11");
  assert.equal(lines[1]!.split(",").slice(0, 5).join(","), "דן,2,01/11/2026 · 02/11/2026,1,1");
  assert.equal(lines[2]!.split(",").slice(0, 5).join(","), "איש ה־IT לשעבר,1,02/11/2026,,1");
  assert.equal(lines.at(-1)!.split(",").slice(0, 5).join(","), "סה״כ,3,,1,2", "count per date");
  assert.equal(lines[0]!.split(",").length - 3, mealDaysOf("2026-11").length, "a column for every meal day of the month");
  assert.deepEqual(parseBotMenu({ categories: [{ name: "בשר", pick: 1, items: ["עוף", "עוף", " "] }] }), { ok: true, day: "", menu: [{ name: "בשר", names: {}, maxPicks: 1, items: [{ name: "עוף", names: {} }] }] });
  assert.match((parseBotMenu({ categories: [] }) as { error: string }).error, /categories/);
  assert.match((parseBotMenu({ categories: [{ name: "בשר", items: [] }] }) as { error: string }).error, /items is empty/);
  assert.match((parseBotMenu({ day: "12/11", categories: [{ name: "x", items: ["y"] }] }) as { error: string }).error, /YYYY-MM-DD/);
});

test("the bot: no key, a revoked key and a wrong key are refused; the key is stored only as a hash", async () => {
  const p = await plant("מפעל בוט א");
  const dan = await p.worker("דן");
  assert.equal((await bot("gfm_" + "0".repeat(48), "GET", "status")).status, 401);
  asUser(dan);
  fails(await meals.createMealBotKey(), /מנהל/);
  asUser(p.owner);
  const { key } = must(await meals.createMealBotKey());
  assert.match(key, /^gfm_[0-9a-f]{48}$/);
  const stored = (await raw(`select bot_key_hash from meal_settings where plant_id = $1`, [p.plantId]))[0] as any;
  assert.notEqual(stored.bot_key_hash, key);
  const ok = await bot(key, "GET", "status");
  assert.equal(ok.status, 200);
  assert.equal(ok.body.today, israelYmd());
  assert.ok(must(await meals.mealsAdmin()).botSeenAt, "last seen recorded");
  const { key: second } = must(await meals.createMealBotKey());
  assert.equal((await bot(key, "GET", "status")).status, 401, "a new key replaces the old one");
  must(await meals.revokeMealBotKey());
  assert.equal((await bot(second, "GET", "status")).status, 401);
});

test("the bot sends the menu: it replaces the menu, marked as from the bot; tomorrow's menu waits until today closes", async () => {
  const p = await plant("מפעל בוט ב");
  await p.menu();
  asUser(p.owner);
  const { key } = must(await meals.createMealBotKey());
  const menu = { categories: [{ name: "בשרים", pick: 1, items: ["שניצל", "קבב"] }, { name: "תוספות", pick: 2, items: ["אורז", "פירה", "צ׳יפס"] }, { name: "סלט", pick: 1, items: ["סלט ירקות"] }] };
  const broken = await bot(key, "POST", "menu", { categories: [{ name: "בשרים", items: [] }] });
  assert.equal(broken.status, 400);
  assert.match(broken.body.error, /items is empty/);
  assert.equal((await bot(key, "POST", "menu", { ...menu, day: addDaysYmd(israelYmd(), -1) })).status, 400, "a past day");
  if (mealDayToday) {
    await p.cutoff("open");
    const later = await bot(key, "POST", "menu", { ...menu, day: addDaysYmd(israelYmd(), 1) });
    assert.equal(later.status, 409, "today is still open");
    assert.match(later.body.error, /still open/);
  }
  const sent = await bot(key, "POST", "menu", { ...menu, day: israelYmd() });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.items, 6);
  const view = must(await meals.mealsAdmin());
  assert.deepEqual(view.menu.map((c) => `${c.name}(${c.maxPicks})`), ["בשרים(1)", "תוספות(2)", "סלט(1)"]);
  assert.equal(view.menuSource, "bot");
  assert.equal(view.menuDay, israelYmd());
  assert.equal((await bot(key, "GET", "status")).body.menuUpdatedToday, true);
  if (mealDayToday) {
    await p.cutoff("closed");
    assert.equal((await bot(key, "POST", "menu", menu)).status, 409, "after closing, today's menu stays as ordered");
  }
});

test("the bot takes the order: not ready before closing, ready after, with the text and the CSV; 'sent' stops a second post", { skip: !mealDayToday && "not a meal day today" }, async () => {
  const p = await plant("מפעל בוט ג");
  const dan = await p.worker("דן");
  const { item } = await p.menu();
  await p.cutoff("open");
  asUser(p.owner);
  must(await meals.setMealMember({ userId: dan, meals: true }));
  const { key } = must(await meals.createMealBotKey());
  asUser(dan);
  must(await meals.saveMealOrder({ itemIds: [item("עוף"), item("אורז")], note: "בלי בצל" }));
  const early = await bot(key, "GET", "order");
  assert.equal(early.body.ready, false);
  await p.cutoff("closed");
  const order = (await bot(key, "GET", "order")).body;
  assert.equal(order.ready, true);
  assert.equal(order.total, 1);
  assert.deepEqual(order.counts.map((c: any) => `${c.count} ${c.name}`), ["1 עוף", "1 אורז"]);
  assert.match(order.text, /דן: עוף, אורז \(בלי בצל\)/);
  assert.match(order.csv, /עוף,1/);
  assert.match(order.fileName, /\.csv$/);
  assert.equal(order.sentAt, "");
  assert.equal((await bot(key, "POST", "sent", { kind: "order", ref: "יום" })).status, 400);
  assert.equal((await bot(key, "POST", "sent", { kind: "order", ref: israelYmd() })).status, 200);
  assert.ok((await bot(key, "GET", "order")).body.sentAt, "the bot sees it already posted");
});

test("the bot takes the monthly report: workers, days, count per date, subject and body for the mail", async () => {
  const p = await plant("מפעל בוט ד");
  const dan = await p.worker("דן");
  await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, $2, '2026-10-04', 'דן', '[]'), ($1, $2, '2026-10-05', 'דן', '[]')`, [p.plantId, dan]);
  asUser(p.owner);
  const { key } = must(await meals.createMealBotKey());
  const res = await handleMealsBot(new Request("http://local/api/meals-bot/month?month=2026-10", { headers: { authorization: `Bearer ${key}` } }), "month");
  const month = (await res.json()) as any;
  assert.equal(month.lastWorkday, "2026-10-29", "30.10.2026 is Friday");
  assert.equal(month.workers, 1);
  assert.equal(month.totalMeals, 2);
  assert.deepEqual(month.rows, [{ name: "דן", days: 2, dates: ["2026-10-04", "2026-10-05"] }]);
  assert.deepEqual(month.perDate.filter((d: any) => d.count).map((d: any) => d.date), ["2026-10-04", "2026-10-05"]);
  assert.match(month.subject, /10\/2026/);
  assert.match(month.body, /דן: 2/);
  assert.match(month.csv, /סה״כ,2/);
  assert.equal((await bot(key, "POST", "sent", { kind: "month", ref: "2026-10" })).status, 200);
  const again = await handleMealsBot(new Request("http://local/api/meals-bot/month?month=2026-10", { headers: { authorization: `Bearer ${key}` } }), "month");
  assert.ok(((await again.json()) as any).sentAt);
  // מפתח של מפעל אחר לא רואה את ההזמנות האלה
  const other = await plant("מפעל בוט ה");
  asUser(other.owner);
  const { key: otherKey } = must(await meals.createMealBotKey());
  const theirs = await handleMealsBot(new Request("http://local/api/meals-bot/month?month=2026-10", { headers: { authorization: `Bearer ${otherKey}` } }), "month");
  assert.equal(((await theirs.json()) as any).workers, 0);
});

test("not ordering (owner 12.11): today hides the bar and leaves 'not ordered yet'; ordering clears it; 'never' unmarks the worker", { skip: !mealDayToday && "not a meal day today" }, async () => {
  const p = await plant("מפעל ארוחות ויתור");
  const dan = await p.worker("דן");
  const gil = await p.worker("עובד ד");
  const { item } = await p.menu();
  await p.cutoff("open");
  asUser(p.owner);
  for (const u of [dan, gil]) must(await meals.setMealMember({ userId: u, meals: true }));
  asUser(dan);
  must(await meals.skipMeals({}));
  assert.equal(must(await meals.mealToday()).skipped, true);
  asUser(p.owner);
  let board = must(await meals.mealsBoard());
  assert.deepEqual(board.missing.map((m) => m.name), ["עובד ד"]);
  assert.deepEqual(board.skipped.map((m) => m.name), ["דן"]);
  // ממשיך להזמין בכל זאת: חוזר להיות "הזמין"
  asUser(dan);
  must(await meals.saveMealOrder({ itemIds: [item("עוף")], note: "" }));
  assert.equal(must(await meals.mealToday()).skipped, false);
  fails(await meals.skipMeals({}), /כבר הזמנת/);
  asUser(gil);
  must(await meals.skipMeals({ always: true }));
  assert.equal(must(await meals.mealToday()).eligible, false);
  asUser(p.owner);
  board = must(await meals.mealsBoard());
  assert.deepEqual([board.missing.length, board.skipped.length], [0, 0]);
  assert.equal(board.people.find((x) => x.userId === gil)!.meals, false, "unmarked; a manager can mark again");
});

// התפריט בשפות של מסכי העובד (בעלים 12.11.2026). את התרגום היומי עושה הבוט ("מי שאחראי על התרגום היום יומי הוא הגרוק"):
// המערכת שומרת ומציגה, ולא מתרגמת בעצמה
const { mealName } = await import("@/modules/meals/rules/meals");

test("menu names in the worker's language: the bot sends them, the system shows them, Hebrew where missing", async () => {
  assert.equal(mealName("en", "שניצל", { en: "Schnitzel" }), "Schnitzel");
  assert.equal(mealName("th", "שניצל", { en: "Schnitzel" }), "שניצל", "missing language falls back to Hebrew");
  assert.equal(mealName("he", "שניצל", { en: "Schnitzel" }), "שניצל");
  const p = await plant("מפעל ארוחות שפות");
  const dan = await p.worker("דן");
  await p.cutoff("open");
  asUser(p.owner);
  must(await meals.setMealMember({ userId: dan, meals: true }));
  const { key } = must(await meals.createMealBotKey());
  const res = await bot(key, "POST", "menu", {
    day: israelYmd(),
    categories: [
      { name: "בשרים", names: { en: "Meat", th: "เนื้อ", hi: "मांस" }, pick: 1, items: [{ he: "שניצל עוף", en: "Chicken schnitzel", th: "ชนิทเซลไก่", hi: "चिकन श्नित्ज़ेल" }, "קבב"] },
    ],
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.untranslated, ["קבב"], "the system doesn't translate by itself");
  assert.equal(res.body.menu[0].items[0].th, "ชนิทเซลไก่");
  // מנה שמנהל הוסיף ידנית: בלי תרגום, עד שהבוט שולח
  const view = must(await meals.mealsAdmin());
  const added = must(await meals.saveMealItem({ categoryId: view.menu[0]!.id, name: "עוף בגריל" }));
  assert.deepEqual(added.menu[0]!.items.find((i) => i.name === "עוף בגריל")!.names, {});
  // הבוט: GET menu מראה מה חסר, POST names משלים לפי מזהה, גם אחרי שעת הסגירה
  const menu = (await bot(key, "GET", "menu")).body;
  assert.deepEqual(menu.untranslated.map((x: any) => x.he).sort(), ["עוף בגריל", "קבב"]);
  await p.cutoff("closed");
  const filled = await bot(key, "POST", "names", { names: [...menu.untranslated.map((x: any) => ({ id: x.id, en: `EN ${x.he}`, th: `TH ${x.he}`, hi: `HI ${x.he}` })), { id: "no-such-id", en: "x" }] });
  assert.equal(filled.status, 200);
  assert.equal(filled.body.updated, 2);
  assert.deepEqual(filled.body.unknown, ["no-such-id"]);
  assert.deepEqual(filled.body.untranslated, []);
  assert.equal((await bot(key, "GET", "status")).body.menuUntranslated, 0);
  if (mealDayToday) {
    await p.cutoff("open");
    asUser(dan);
    const cat = must(await meals.mealToday()).menu[0]!;
    assert.equal(mealName("th", cat.name, cat.names), "เนื้อ");
    assert.equal(mealName("hi", cat.items.find((i) => i.name === "קבב")!.name, cat.items.find((i) => i.name === "קבב")!.names), "HI קבב");
    // ההזמנה למסעדה נשארת בעברית
    must(await meals.saveMealOrder({ itemIds: [cat.items[0]!.id], note: "" }));
    asUser(p.owner);
    assert.deepEqual(must(await meals.mealsBoard()).orders[0]!.items.map((i) => i.name), ["שניצל עוף"]);
  }
  // מפעל אחר לא משנה שמות בתפריט הזה
  const other = await plant("מפעל ארוחות שפות ב");
  asUser(other.owner);
  const { key: otherKey } = must(await meals.createMealBotKey());
  const theirs = await bot(otherKey, "POST", "names", { names: [{ id: menu.untranslated[0].id, en: "hacked" }] });
  assert.deepEqual(theirs.body.unknown, [menu.untranslated[0].id]);
});

test("the restaurant gets everything in Hebrew: the bot translates a note written in Thai before sending (owner 12.11)", { skip: !mealDayToday && "not a meal day today" }, async () => {
  const p = await plant("מפעל ארוחות מסעדה");
  const somchai = await p.worker("Somchai");
  const dan = await p.worker("דן");
  const { item } = await p.menu();
  await p.cutoff("open");
  asUser(p.owner);
  for (const u of [somchai, dan]) must(await meals.setMealMember({ userId: u, meals: true }));
  asUser(somchai);
  must(await meals.saveMealOrder({ itemIds: [item("עוף")], note: "ไม่ใส่หัวหอม" }));
  asUser(dan);
  must(await meals.saveMealOrder({ itemIds: [item("שניצל")], note: "בלי רוטב" }));
  asUser(p.owner);
  const { key } = must(await meals.createMealBotKey());
  await p.cutoff("closed");
  let order = (await bot(key, "GET", "order")).body;
  assert.deepEqual(order.notesToTranslate, [{ id: somchai, name: "Somchai", note: "ไม่ใส่หัวหอม" }], "only the note without Hebrew");
  // תרגום שאינו בעברית נדחה: זה מה שמגיע למסעדה
  assert.deepEqual((await bot(key, "POST", "notes", { notes: [{ id: somchai, he: "no onion" }] })).body.refused, [somchai]);
  const saved = await bot(key, "POST", "notes", { notes: [{ id: somchai, he: "בלי בצל" }] });
  assert.equal(saved.body.updated, 1);
  order = (await bot(key, "GET", "order")).body;
  assert.deepEqual(order.notesToTranslate, []);
  assert.match(order.text, /Somchai: עוף \(בלי בצל\)/);
  assert.match(order.text, /דן: שניצל \(בלי רוטב\)/);
  assert.doesNotMatch(order.text + order.csv, /[\u0E00-\u0E7F]/, "no Thai reaches the restaurant");
  // העובד עדיין רואה את מה שהוא כתב
  asUser(somchai);
  const mine = must(await meals.mealToday()).order!;
  assert.equal(mine.note, "ไม่ใส่หัวหอม");
  assert.equal(mine.noteHe, "בלי בצל");
});

test("the restaurant order as a PDF (owner 12.11): today's date on top, a row per worker with what they ordered, Hebrew only", { skip: !mealDayToday && "not a meal day today" }, async () => {
  const { visualRtl } = await import("@/lib/mes/rules/bidi-line");
  assert.equal(visualRtl("Somchai P."), "Somchai P.", "an English name stays as it is");
  assert.equal(visualRtl("בלי בצל"), "לצב ילב");
  assert.equal(visualRtl("יום חמישי · 12.11.2026"), "12.11.2026 · ישימח םוי", "a date inside Hebrew keeps its order");
  assert.equal(visualRtl("יום חמישי · 12/11/2026"), "12/11/2026 · ישימח םוי", "so does a DD/MM/YYYY date (the owner 16.12)");
  assert.equal(visualRtl("רוטב (מעט)"), "(טעמ) בטור", "brackets turn with the Hebrew");
  const p = await plant("מפעל ארוחות PDF");
  const somchai = await p.worker("Somchai");
  const dan = await p.worker("דן");
  const { item } = await p.menu();
  await p.cutoff("open");
  asUser(p.owner);
  for (const u of [somchai, dan]) must(await meals.setMealMember({ userId: u, meals: true }));
  asUser(somchai);
  must(await meals.saveMealOrder({ itemIds: [item("עוף"), item("אורז")], note: "ไม่ใส่หัวหอม" }));
  asUser(dan);
  must(await meals.saveMealOrder({ itemIds: [item("שניצל")], note: "" }));
  fails(await meals.mealsOrderPdf(), /מנהל/);
  asUser(p.owner);
  const { key } = must(await meals.createMealBotKey());
  await bot(key, "POST", "notes", { notes: [{ id: somchai, he: "בלי בצל" }] });
  const file = must(await meals.mealsOrderPdf());
  assert.match(file.fileName, /^הזמנת-צהריים-\d{2}-\d{2}-\d{4}\.pdf$/);
  const pdf = Buffer.from(file.base64, "base64");
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  // הבוט: אותו קובץ
  const order = (await bot(key, "GET", "order")).body;
  assert.equal(order.pdf, `/api/meals-bot/order.pdf?day=${israelYmd()}`);
  const res = await handleMealsBot(new Request(`http://local${order.pdf}`, { headers: { authorization: `Bearer ${key}` } }), "order.pdf");
  assert.equal(res.headers.get("content-type"), "application/pdf");
  const viaBot = Buffer.from(await res.arrayBuffer());
  assert.equal(viaBot.subarray(0, 5).toString(), "%PDF-");
  assert.ok(viaBot.length > 5_000, "fonts embedded");
  // הטקסט שבקובץ: התאריך, שני העובדים, המנות וההערה בעברית; בלי תאית
  const { PDFDocument } = await import("pdf-lib");
  assert.equal((await PDFDocument.load(viaBot)).getPageCount(), 1);
  const { execFileSync } = await import("node:child_process");
  let text = "";
  try {
    const fs = await import("node:fs");
    const tmp = `${process.env.TMPDIR ?? "/tmp"}/meal-${crypto.randomUUID()}.pdf`;
    fs.writeFileSync(tmp, viaBot);
    text = execFileSync("pdftotext", ["-layout", tmp, "-"]).toString();
    fs.rmSync(tmp);
  } catch {
    return; // אין pdftotext במחשב הזה: הבדיקה של הטקסט לא רצה
  }
  const [y, m, d] = israelYmd().split("-");
  assert.ok(text.includes(`${d}/${m}/${y}`), "today's date on top");
  for (const word of ["הזמנת צהריים", "Somchai", "דן", "עוף", "אורז", "שניצל", "בלי בצל"]) assert.ok(text.includes(word), `${word} in the PDF`);
  assert.doesNotMatch(text, /[฀-๿]/, "no Thai in the restaurant's file");
});

test("a renamed worker (owner 13.11: names moved to Hebrew) keeps their orders and shows the new name everywhere", async () => {
  const p = await plant("מפעל ארוחות שינוי שם");
  const w = await p.worker("DHARMA");
  const { item } = await p.menu();
  await p.cutoff("open");
  asUser(p.owner);
  must(await meals.setMealMember({ userId: w, meals: true }));
  // הזמנה מאתמול והזמנה מהיום, בשם הישן
  await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, $2, '2026-10-05', 'DHARMA', '[{"id":"a","name":"עוף","category":"בשר"}]'::jsonb)`, [p.plantId, w]);
  await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, $2, $3::date, 'DHARMA', $4::jsonb)`, [p.plantId, w, israelYmd(), JSON.stringify([{ id: item("עוף"), name: "עוף", category: "בשר" }])]);
  asUser(p.owner);
  must(await api.renameMember({ userId: w, name: "דהרמה" }));
  assert.deepEqual(must(await meals.mealsMonth("2026-10")).rows.map((r) => `${r.name}:${r.days.length}`), ["דהרמה:1"], "the month report follows the worker, not the old name");
  const board = must(await meals.mealsBoard());
  assert.deepEqual(board.orders.map((o) => o.name), ["דהרמה"], "today's summary");
  const { key } = must(await meals.createMealBotKey());
  const order = (await bot(key, "GET", "order")).body;
  assert.match(order.text, /דהרמה: עוף/, "the restaurant text");
  assert.doesNotMatch(order.text + order.csv, /DHARMA/);
  assert.deepEqual(order.byWorker.map((w: any) => w.name), ["דהרמה"]);
  if (mealDayToday) {
    asUser(w);
    assert.equal(must(await meals.mealToday()).order!.name, "דהרמה");
  }
});

test("a menu from another day isn't shown and can't be ordered from; today's orders stay; the admin can use it today (owner 15.11)", async () => {
  const p = await plant("מפעל ארוחות תפריט ישן");
  const dan = await p.worker("דן");
  const gil = await p.worker("עובד ד");
  const { item } = await p.menu();
  await p.cutoff("open");
  asUser(p.owner);
  for (const u of [dan, gil]) must(await meals.setMealMember({ userId: u, meals: true }));
  // דן הזמין היום מהתפריט, ואז מתברר שהתפריט הוא מיום קודם (כך היה ב־15.11: התפריט של חמישי עדיין שמור)
  await raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, $2, $3::date, 'דן', $4::jsonb)`, [p.plantId, dan, israelYmd(), JSON.stringify([{ id: item("עוף"), name: "עוף", category: "בשר" }])]);
  await raw(`update meal_settings set menu_day = current_date - 3 where plant_id = $1`, [p.plantId]);
  let board = must(await meals.mealsBoard());
  assert.deepEqual(board.menu, [], "no menu for today");
  assert.deepEqual(board.orders.map((o) => `${o.name}: ${o.items.map((i) => i.name).join("+")}`), ["דן: עוף"], "what was ordered is kept");
  let view = must(await meals.mealsAdmin());
  assert.notEqual(view.menuDay, view.day);
  assert.ok(view.menu.length, "the admin still sees the stored menu");
  if (mealDayToday) {
    asUser(gil);
    const today = must(await meals.mealToday());
    assert.equal(today.menuReady, false);
    assert.deepEqual(today.menu, []);
    fails(await meals.saveMealOrder({ itemIds: [item("שניצל")], note: "" }), /עוד לא עלה/);
    asUser(dan);
    assert.deepEqual(must(await meals.mealToday()).order!.items.map((i) => i.name), ["עוף"], "Dan still sees his order");
  }
  // בלי תפריט חדש: המנהל מאשר את הקיים להיום
  asUser(p.owner);
  view = must(await meals.activateMenuToday());
  assert.equal(view.menuDay, view.day);
  board = must(await meals.mealsBoard());
  assert.ok(board.menu.length);
  if (mealDayToday) {
    asUser(gil);
    assert.equal(must(await meals.mealToday()).menuReady, true);
    must(await meals.saveMealOrder({ itemIds: [item("שניצל")], note: "" }));
  }
  // תפריט שהבוט שולח היום פותח את ההזמנות, ושינוי ידני בתפריט גם
  await raw(`update meal_settings set menu_day = current_date - 1 where plant_id = $1`, [p.plantId]);
  asUser(p.owner);
  const cat = must(await meals.mealsAdmin()).menu[0]!;
  assert.equal(must(await meals.saveMealItem({ categoryId: cat.id, name: "קבב" })).menuDay, israelYmd(), "an edit makes it today's menu");
});

test("orders placed on the old menu move to today's menu by dish name when it goes up (owner 15.11, MATAN and MISHA)", async () => {
  const p = await plant("מפעל ארוחות העברה");
  const matan = await p.worker("MATAN");
  const misha = await p.worker("MISHA");
  await p.cutoff("open");
  asUser(p.owner);
  for (const u of [matan, misha]) must(await meals.setMealMember({ userId: u, meals: true }));
  const { key } = must(await meals.createMealBotKey());
  // התפריט של חמישי, ושתי הזמנות שנרשמו ממנו היום
  await bot(key, "POST", "menu", { day: israelYmd(), categories: [{ name: "עיקריות", pick: 1, items: ["עוף בדבש", "מוקפץ צ׳ילי מתוק"] }, { name: "תוספות", pick: 2, items: ["שעועית ירוקה", "פתיתים", "אורז"] }, { name: "סלטים", pick: 1, items: ["גזר מרוקאי"] }] });
  const old = must(await meals.mealsAdmin()).menu;
  const id = (n: string) => old.flatMap((c) => c.items).find((i) => i.name === n)!.id;
  const pick = (n: string, c: string) => ({ id: id(n), name: n, category: c });
  const put = (u: string, name: string, items: unknown[]) => raw(`insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, $2, $3::date, $4, $5::jsonb)`, [p.plantId, u, israelYmd(), name, JSON.stringify(items)]);
  await put(matan, "MATAN", [pick("עוף בדבש", "עיקריות"), pick("שעועית ירוקה", "תוספות"), pick("פתיתים", "תוספות"), pick("גזר מרוקאי", "סלטים")]);
  await put(misha, "MISHA", [pick("מוקפץ צ׳ילי מתוק", "עיקריות"), pick("אורז", "תוספות")]);
  // מגיע התפריט של היום: עוף בדבש, שעועית ירוקה ואורז עדיין בו; פתיתים, גזר מרוקאי ומוקפץ צ׳ילי — לא
  const res = await bot(key, "POST", "menu", { day: israelYmd(), categories: [{ name: "עיקריות", pick: 1, items: ["עוף בדבש", "שניצל"] }, { name: "תוספות", pick: 2, items: ["אורז", "שעועית ירוקה"] }, { name: "סלטים", pick: 1, items: ["סלט ירקות"] }] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const board = must(await meals.mealsBoard());
  const now = new Set(board.menu.flatMap((c) => c.items.map((i) => i.id)));
  const of = (name: string) => board.orders.find((o) => o.name === name)!.items;
  assert.deepEqual(of("MATAN").map((i) => i.name), ["עוף בדבש", "שעועית ירוקה", "פתיתים", "גזר מרוקאי"], "nothing is lost");
  assert.deepEqual(of("MATAN").map((i) => now.has(i.id)), [true, true, false, false], "same names moved; the rest stays marked as from the old menu");
  assert.deepEqual(of("MISHA").map((i) => `${i.name}:${now.has(i.id)}`), ["מוקפץ צ׳ילי מתוק:false", "אורז:true"]);
  if (mealDayToday) {
    // מתן רואה בחלון את מה שעבר מסומן, ויכול לעדכן
    asUser(matan);
    const today = must(await meals.mealToday());
    const ids = new Set(today.order!.items.map((i) => i.id));
    assert.deepEqual(today.menu.flatMap((c) => c.items).filter((i) => ids.has(i.id)).map((i) => i.name), ["עוף בדבש", "שעועית ירוקה"]);
  }
});

test("a guest (owner 15.11): name and who approved, in today's orders, the restaurant text and the month; admin only; can be removed", async () => {
  const p = await plant("מפעל ארוחות אורח");
  const prod = await p.manager("מנהל ייצור", ["production"]);
  const { item } = await p.menu();
  await p.cutoff("open");
  asUser(prod);
  fails(await meals.saveGuestMeal({ name: "יוסי", approvedBy: "הבעלים", itemIds: [item("עוף")], note: "" }), /תפקיד/);
  asUser(p.owner);
  fails(await meals.saveGuestMeal({ name: "", approvedBy: "הבעלים", itemIds: [item("עוף")], note: "" }), /שם האורח/);
  fails(await meals.saveGuestMeal({ name: "יוסי", approvedBy: "", itemIds: [item("עוף")], note: "" }), /אישר/);
  if (!mealDayToday) {
    fails(await meals.saveGuestMeal({ name: "יוסי", approvedBy: "הבעלים", itemIds: [item("עוף")], note: "" }), /לא מזמינים/);
    return;
  }
  const g = must(await meals.saveGuestMeal({ name: "יוסי לקוח", approvedBy: "הבעלים", itemIds: [item("עוף"), item("אורז")], note: "" }));
  assert.ok(g.userId.startsWith("guest:"));
  assert.equal(g.guest, true);
  assert.equal(g.approvedBy, "הבעלים");
  // עדכון אותו אורח — לא אורח שני
  must(await meals.saveGuestMeal({ id: g.userId, name: "יוסי לקוח", approvedBy: "סוכן א", itemIds: [item("שניצל")], note: "" }));
  let board = must(await meals.mealsBoard());
  assert.deepEqual(board.orders.map((o) => `${o.name}|${o.guest}|${o.approvedBy}|${o.items.map((i) => i.name).join("+")}`), ["יוסי לקוח|true|סוכן א|שניצל"]);
  assert.equal(board.missing.some((m) => m.name === "יוסי לקוח"), false, "a guest isn't a worker who hasn't ordered");
  const { key } = must(await meals.createMealBotKey());
  const order = (await bot(key, "GET", "order")).body;
  assert.match(order.text, /יוסי לקוח \(אורח\): שניצל/);
  assert.equal(order.byWorker[0].name, "יוסי לקוח (אורח)");
  const pdf = await handleMealsBot(new Request(`http://local${order.pdf}`, { headers: { authorization: `Bearer ${key}` } }), "order.pdf");
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.deepEqual(must(await meals.mealsMonth(israelYmd().slice(0, 7))).rows.map((r) => r.name), ["יוסי לקוח (אורח)"]);
  // עובד לא יכול להזמין בשם אורח דרך ההזמנה הרגילה
  fails(await meals.cancelMealOrder({ userId: g.userId }), /לא נמצא/);
  assert.deepEqual(must(await meals.deleteGuestMeal(g.userId)), { cancelled: true });
  board = must(await meals.mealsBoard());
  assert.equal(board.orders.length, 0);
});

// ארוחות כמודול (src/modules/registry.ts, בעלים 22.11.2026): כבוי במפעל = כאילו אין אותו — הפעולות, הבוט והלשונית
test("module off: every meals action, the bot and the manage tab are closed, and turning it back on restores them", async () => {
  const { canTab } = await import("@/lib/mes/rules/roles");
  const p = await plant("מפעל בלי ארוחות");
  asUser(p.owner);
  const key = must(await meals.createMealBotKey()).key;
  must(await meals.mealsAdmin());
  assert.equal((await bot(key, "GET", "status")).status, 200);
  await raw(`update plant_modules set enabled = false where plant_id = $1 and module_id = 'meals'`, [p.plantId]);
  fails(await meals.mealsAdmin(), /לא פעיל/);
  fails(await meals.mealToday(), /לא פעיל/);
  fails(await meals.mealsBoard(), /לא פעיל/);
  const off = await bot(key, "GET", "status");
  assert.equal(off.status, 403);
  assert.match(off.body.error, /module off/);
  assert.equal(canTab({ role: "manager", roles: ["owner"], modules: [] }, "meals"), false);
  assert.equal(canTab({ role: "manager", roles: ["admin"], modules: ["meals"] }, "meals"), true);
  await raw(`update plant_modules set enabled = true where plant_id = $1 and module_id = 'meals'`, [p.plantId]);
  must(await meals.mealsAdmin());
  assert.equal((await bot(key, "GET", "status")).status, 200);
});
