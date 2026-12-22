/**
 * הזמנת ארוחות צהריים לעובדים (בעלים 11.11.2026).
 *
 * • mealToday: מה שהעובד רואה — האם הוא מזמין, התפריט של היום, שעת הסגירה וההזמנה שלו. קריאה אחת לכפתור "מה אוכלים היום?".
 * • saveMealOrder / cancelMealOrder: הזמנה אחת לעובד ליום (שעון ישראל). העובד — עד שעת הסגירה; כל מנהל — גם בשם עובד וגם אחריה.
 * • mealsBoard: הסיכום החי למנהל ב"היום": כמה מכל מנה, לפי עובד, מי עוד לא הזמין.
 * • mealsAdmin + הפעולות שאחריו: תפריט, שעת סגירה, מי מזמין, קריאת תפריט מצילום או טקסט — אדמיניסטרציה ובעלים.
 * • mealsMonth: הדוח החודשי.
 *
 * רשימת העובדים היא members הקיימת; ספק חיצוני ומפעל ניסיון נדחים ב־requireMember. הכללים עצמם ב־rules/meals.ts.
 * לא עושה: לא שולח את ההזמנה למסעדה (המנהל מעתיק או מדפיס), ולא מחייב.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { fmtDate, israelYmd } from "@/lib/mes/rules/dates";
import { mismatchOf } from "@/modules/meals/rules/post-close";
import { GUEST_PREFIX, isGuest, isLate, LATE_PREFIX, cleanNames, namesMissing, type MealNames, checkPicks, cutoffText, DEFAULT_CUTOFF, isMealDay, mealsOpen, monthRange, monthRows, parseCutoff, STARTER_CATEGORIES, type MealCategory, type MealOrder, type MealPick, type MonthRow } from "@/modules/meals/rules/meals";
import { hashToken } from "@/lib/mes/print-agent";
import { MesError, obj, requireManager, requireMember, requireModule, requireRole, settle, str, type Member, type Result } from "@/lib/mes/api/core";

const newId = () => crypto.randomUUID();

export async function loadMenu(sql: Sql, plantId: string, today: string): Promise<MealCategory[]> {
  const [cats, items] = await Promise.all([
    sql<{ id: string; name: string; names: unknown; max_picks: number }>`select id, name, names, max_picks from meal_categories where plant_id = ${plantId} order by sort, name`,
    sql<{ id: string; category_id: string; name: string; names: unknown; off: boolean }>`
      select id, category_id, name, names, coalesce(off_day = ${today}::date, false) as off from meal_menu_items where plant_id = ${plantId} order by sort, name
    `,
  ]);
  const names = (v: unknown) => cleanNames(typeof v === "string" ? JSON.parse(v) : v);
  return cats.map((c) => ({
    id: c.id,
    name: c.name,
    names: names(c.names),
    maxPicks: Number(c.max_picks) || 0,
    items: items.filter((i) => i.category_id === c.id).map((i) => ({ id: i.id, name: i.name, names: names(i.names), offToday: Boolean(i.off) })),
  }));
}

/**
 * התפריט של היום בלבד (בעלים 15.11.2026: "עוד לא עלה תפריט והמערכת כנראה מראה את הישן"): תפריט נחשב רק ביום שבו הוכנס
 * (menu_day). ביום אחר — אין תפריט, אי אפשר להזמין, עד שהבוט שולח תפריט או שהמנהל מאשר את הקיים להיום.
 * הזמנות שכבר נרשמו לא נוגעים בהן: הן שומרות את שמות המנות שלהן.
 */
export async function menuForToday(sql: Sql, plantId: string, day: string): Promise<{ menu: MealCategory[]; ready: boolean }> {
  const stamp = (await sql<{ menu_day: string | null }>`select menu_day::text as menu_day from meal_settings where plant_id = ${plantId}`)[0];
  if (stamp?.menu_day !== day) return { menu: [], ready: false };
  return { menu: await loadMenu(sql, plantId, day), ready: true };
}

/** שינוי ידני בתפריט בניהול → ארוחות: התפריט הזה הוא התפריט של היום */
async function markMenuToday(sql: Sql, plantId: string): Promise<void> {
  await sql`
    insert into meal_settings (plant_id, menu_day, menu_source, menu_at) values (${plantId}, ${israelYmd()}::date, 'manual', now())
    on conflict (plant_id) do update set menu_day = excluded.menu_day, menu_source = 'manual', menu_at = now()
  `;
}

export async function loadCutoff(sql: Sql, plantId: string): Promise<number> {
  const row = (await sql<{ cutoff_minute: number }>`select cutoff_minute from meal_settings where plant_id = ${plantId}`)[0];
  return row ? Number(row.cutoff_minute) : DEFAULT_CUTOFF;
}

/** תפריט להחלפה: מנה היא שם בעברית, או שם עם התרגומים שלו */
export type MenuInput = { name: string; names?: MealNames; maxPicks: number; items: (string | { name: string; names?: MealNames })[] }[];

/**
 * התרגומים (en / th / hi) מגיעים מהבוט: הוא אחראי על התרגום היומי (בעלים 12.11.2026: "מי שאחראי על התרגום היום יומי הוא הגרוק").
 * המערכת לא מתרגמת בעצמה; שם בלי תרגום מוצג לעובד בעברית עד שהבוט שולח אותו (POST /api/meals-bot/names).
 */
function withNames(menu: MenuInput): { name: string; names: MealNames; maxPicks: number; items: { name: string; names: MealNames }[] }[] {
  return menu.map((c) => ({ name: c.name, names: cleanNames(c.names), maxPicks: c.maxPicks, items: c.items.map((i) => (typeof i === "string" ? { name: i, names: {} } : { name: i.name, names: cleanNames(i.names) })) }));
}

/** החלפת כל התפריט, בטרנזקציה. הזמנות שכבר נרשמו שומרות את שמות המנות שלהן. source: 'bot' / 'manual' */
export async function writeMenu(plantId: string, input: MenuInput, source: "bot" | "manual", day = israelYmd()): Promise<void> {
  const menu = withNames(input);
  await withTransaction(async (sql) => {
    // שם שכבר תורגם בתפריט הקודם שומר את התרגום שלו, אם הבוט לא שלח תרגום חדש
    const known = new Map<string, MealNames>();
    for (const r of await sql<{ name: string; names: unknown }>`
      select c.name, c.names from meal_categories c where c.plant_id = ${plantId} union all select i.name, i.names from meal_menu_items i where i.plant_id = ${plantId}
    `) {
      const n = cleanNames(typeof r.names === "string" ? JSON.parse(r.names) : r.names);
      if (!namesMissing(n)) known.set(r.name, n);
    }
    const keep = (x: { name: string; names: MealNames }) => ({ ...x, names: { ...(known.get(x.name) ?? {}), ...x.names } });
    for (const c of menu) {
      Object.assign(c, keep(c));
      c.items = c.items.map(keep);
    }
    await sql`delete from meal_categories where plant_id = ${plantId}`;
    for (const [i, c] of menu.entries()) {
      const id = newId();
      await sql`insert into meal_categories (id, plant_id, name, names, max_picks, sort) values (${id}, ${plantId}, ${c.name}, ${JSON.stringify(c.names)}::jsonb, ${c.maxPicks}, ${i})`;
      for (const [j, item] of c.items.entries()) {
        await sql`insert into meal_menu_items (id, plant_id, category_id, name, names, sort) values (${newId()}, ${plantId}, ${id}, ${item.name}, ${JSON.stringify(item.names)}::jsonb, ${j})`;
      }
    }
    await sql`
      insert into meal_settings (plant_id, menu_day, menu_source, menu_at) values (${plantId}, ${day}::date, ${source}, now())
      on conflict (plant_id) do update set menu_day = excluded.menu_day, menu_source = excluded.menu_source, menu_at = now()
    `;
    await carryOrders(sql, plantId, day);
  });
}

/**
 * הזמנות שנרשמו היום לפני שעלה התפריט של היום עוברות אליו (בעלים 15.11: "תזכור מי הזמין מה ותעביר להזמנת היום שעולה תפריט"):
 * כל מנה בהזמנה מקבלת את המנה באותו שם בתפריט החדש — קודם באותה קטגוריה, אחרת בכל קטגוריה. מנה שאין לה מקבילה
 * נשארת כמו שהוזמנה, ובסיכום היא מסומנת "מתפריט קודם". שום הזמנה לא נמחקת.
 */
export async function carryOrders(sql: Sql, plantId: string, day: string): Promise<number> {
  const rows = await sql<{ id: string; category_id: string; category: string; name: string }>`
    select i.id, i.category_id, c.name as category, i.name from meal_menu_items i join meal_categories c on c.id = i.category_id where i.plant_id = ${plantId}
  `;
  const ids = new Set(rows.map((r) => r.id));
  const orders = await sql<{ user_id: string; items: unknown }>`select user_id, items from meal_orders where plant_id = ${plantId} and day = ${day}::date`;
  let moved = 0;
  for (const o of orders) {
    const items = picksOf(o.items);
    let changed = false;
    const next = items.map((p) => {
      if (ids.has(p.id)) return p;
      const hit = rows.find((r) => r.name === p.name && r.category === p.category) ?? rows.find((r) => r.name === p.name);
      if (!hit) return p;
      changed = true;
      return { id: hit.id, name: hit.name, category: hit.category };
    });
    if (!changed) continue;
    await sql`update meal_orders set items = ${JSON.stringify(next)}::jsonb where plant_id = ${plantId} and user_id = ${o.user_id} and day = ${day}::date`;
    moved++;
  }
  return moved;
}


/** הזמנות החודש לפי עובד (שם עדכני מכרטיס העובד, או השם ששמור בהזמנה כשהעובד כבר לא במפעל) */
export async function monthData(sql: Sql, plantId: string, month: string): Promise<MonthRow[]> {
  const range = monthRange(month);
  if (!range) throw new MesError("חודש לא תקין");
  // שורה שנוספה אחרי סגירה (late_for) נספרת על העובד שלה: אותה שורה בדוח, והיום שלה נספר פעם אחת
  const rows = await sql<{ user_id: string; name: string; day: string }>`
    select case when o.late_for <> '' then o.late_for else o.user_id end as user_id, coalesce(m.display_name, o.user_name) as name, o.day::text as day
    from meal_orders o left join members m on m.user_id = (case when o.late_for <> '' then o.late_for else o.user_id end) and m.plant_id = o.plant_id
    where o.plant_id = ${plantId} and o.day >= ${range.from}::date and o.day < ${range.to}::date
    order by o.day
  `;
  return monthRows(rows.map((r) => ({ userId: r.user_id, name: isGuest(r.user_id) ? `${r.name} (אורח)` : r.name, day: r.day })));
}

/** מתי ומאיפה התפריט הוחלף לאחרונה */
export type MenuStamp = { menuDay: string; menuSource: string; menuAt: string };

export async function loadStamp(sql: Sql, plantId: string): Promise<MenuStamp & { botKey: boolean; botKeyAt: string; botSeenAt: string }> {
  const r = (
    await sql<{ menu_day: string | null; menu_source: string; menu_at: string | Date | null; bot_key_hash: string; bot_key_at: string | Date | null; bot_seen_at: string | Date | null }>`
      select menu_day::text as menu_day, menu_source, menu_at, bot_key_hash, bot_key_at, bot_seen_at from meal_settings where plant_id = ${plantId}
    `
  )[0];
  const iso = (v: string | Date | null | undefined) => (v ? new Date(v).toISOString() : "");
  return { menuDay: r?.menu_day ?? "", menuSource: r?.menu_source ?? "", menuAt: iso(r?.menu_at), botKey: Boolean(r?.bot_key_hash), botKeyAt: iso(r?.bot_key_at), botSeenAt: iso(r?.bot_seen_at) };
}

function picksOf(raw: unknown): MealPick[] {
  const list = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  if (!Array.isArray(list)) return [];
  return list.map((p) => obj(p)).map((p) => ({ id: String(p.id ?? ""), name: String(p.name ?? ""), category: String(p.category ?? "") }));
}

export type OrderDb = { user_id: string; user_name: string; items: unknown; note: string; note_he?: string | null; approved_by?: string | null; updated_at: string | Date };
export const toOrder = (r: OrderDb): MealOrder => ({ userId: r.user_id, name: r.user_name, items: picksOf(r.items), note: r.note, noteHe: r.note_he ?? "", updatedAt: new Date(r.updated_at).toISOString(), guest: isGuest(r.user_id), approvedBy: r.approved_by ?? "", late: isLate(r.user_id) });

export type MealToday = {
  /** סומן "מזמין ארוחות" (ברירת המחדל: לא) */
  eligible: boolean;
  day: string;
  /** ראשון עד חמישי, לא חג */
  mealDay: boolean;
  /** "10:00" */
  cutoff: string;
  /** לפני שעת הסגירה ביום הזמנה */
  open: boolean;
  menu: MealCategory[];
  /** יש תפריט שהוכנס היום. false — התפריט של היום עוד לא עלה, ואי אפשר להזמין */
  menuReady: boolean;
  order: MealOrder | null;
  /** העובד בחר "לא מזמין היום" */
  skipped: boolean;
};

/** הכפתור "מה אוכלים היום?" — קריאה אחת. מי שלא מזמין מקבל תשובה קצרה, בלי תפריט */
export const mealToday = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MealToday>> => {
    return settle(async () => {
      const member = await memberOf(context.userId);
      const sql = await getSql();
      const day = israelYmd();
      const mealDay = isMealDay(day);
      const [flag, cutoff] = await Promise.all([
        sql<{ meals: boolean }>`select meals from members where user_id = ${member.userId} and plant_id = ${member.plantId}`,
        loadCutoff(sql, member.plantId),
      ]);
      const eligible = Boolean(flag[0]?.meals);
      const base = { eligible, day, mealDay, cutoff: cutoffText(cutoff), open: mealsOpen(cutoff) };
      if (!eligible || !mealDay) return { ...base, menu: [], menuReady: false, order: null, skipped: false };
      const [{ menu, ready }, mine, skip] = await Promise.all([
        menuForToday(sql, member.plantId, day),
        sql<OrderDb>`select o.user_id, coalesce(m.display_name, o.user_name) as user_name, o.items, o.note, o.note_he, o.approved_by, o.updated_at from meal_orders o left join members m on m.user_id = o.user_id and m.plant_id = o.plant_id where o.plant_id = ${member.plantId} and o.user_id = ${member.userId} and o.day = ${day}::date`,
        sql<{ day: string }>`select day::text as day from meal_skips where plant_id = ${member.plantId} and user_id = ${member.userId} and day = ${day}::date`,
      ]);
      return { ...base, menu, menuReady: ready, order: mine[0] ? toOrder(mine[0]) : null, skipped: Boolean(skip[0]) };
    }, "לא הצלחתי לטעון את התפריט");
  });

/** מי שההזמנה בשבילו: העובד עצמו, או עובד אחר של המפעל כשמנהל מזמין בשמו (לא משתמש של ספק) */
async function orderTarget(sql: Sql, member: Member, userId: string): Promise<{ userId: string; name: string; self: boolean }> {
  const self = !userId || userId === member.userId;
  if (!self) requireManager(member);
  const row = (
    await sql<{ user_id: string; display_name: string; meals: boolean; partner_id: string }>`
      select user_id, display_name, meals, partner_id from members where user_id = ${self ? member.userId : userId} and plant_id = ${member.plantId}
    `
  )[0];
  if (!row || row.partner_id) throw new MesError("העובד לא נמצא במפעל");
  if (self && !row.meals) throw new MesError("לא סומנת כמזמין ארוחות. פנו למנהל");
  return { userId: row.user_id, name: row.display_name, self };
}

/** העובד — רק ביום הזמנה ולפני הסגירה. מנהל (בשם עובד או לעצמו) — גם אחריה */
async function assertOpen(sql: Sql, member: Member, day: string) {
  if (!isMealDay(day)) throw new MesError("היום לא מזמינים ארוחות");
  if (member.role === "manager") return;
  const cutoff = await loadCutoff(sql, member.plantId);
  if (!mealsOpen(cutoff)) throw new MesError(`ההזמנות נסגרו ב־${cutoffText(cutoff)}`);
}

/** הזמנה או עדכון של ההזמנה של היום. userId — מנהל שמזמין בשם עובד */
export const saveMealOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { itemIds: (Array.isArray(o.itemIds) ? o.itemIds : []).map((v) => str(v, 80)).filter(Boolean).slice(0, 40), note: str(o.note, 200), userId: str(o.userId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealOrder>> => {
    return settle(async () => {
      const member = await memberOf(context.userId);
      const sql = await getSql();
      const day = israelYmd();
      const target = await orderTarget(sql, member, data.userId);
      await assertOpen(sql, member, day);
      const today = await menuForToday(sql, member.plantId, day);
      if (!today.ready) throw new MesError("התפריט של היום עוד לא עלה. אפשר להזמין אחרי שיעלה");
      const checked = checkPicks(today.menu, data.itemIds);
      if (!checked.ok) throw new MesError(checked.error);
      // הערה בשפה אחרת: הבוט מתרגם אותה לעברית לפני שההזמנה יוצאת למסעדה (POST /api/meals-bot/notes). שינוי בהערה מוחק תרגום ישן
      const noteHe = "";
      const rows = await sql<OrderDb>`
        insert into meal_orders (plant_id, user_id, day, user_name, items, note, note_he, updated_by)
        values (${member.plantId}, ${target.userId}, ${day}::date, ${target.name}, ${JSON.stringify(checked.picks)}::jsonb, ${data.note}, ${noteHe}, ${member.userId})
        on conflict (plant_id, user_id, day) do update
          set items = excluded.items, note = excluded.note, note_he = excluded.note_he, user_name = excluded.user_name, updated_at = now(), updated_by = excluded.updated_by
        returning user_id, user_name, items, note, note_he, updated_at
      `;
      await sql`delete from meal_skips where plant_id = ${member.plantId} and user_id = ${target.userId} and day = ${day}::date`;
      return toOrder(rows[0]!);
    }, "לא הצלחתי לשמור את ההזמנה");
  });

/** ביטול ההזמנה של היום */
export const cancelMealOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ userId: str(obj(input).userId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ cancelled: boolean }>> => {
    return settle(async () => {
      const member = await memberOf(context.userId);
      const sql = await getSql();
      const day = israelYmd();
      const target = await orderTarget(sql, member, data.userId);
      await assertOpen(sql, member, day);
      const gone = await sql<{ user_id: string }>`delete from meal_orders where plant_id = ${member.plantId} and user_id = ${target.userId} and day = ${day}::date returning user_id`;
      return { cancelled: gone.length > 0 };
    }, "לא הצלחתי לבטל את ההזמנה");
  });

export type MealsBoard = {
  plantName: string;
  day: string;
  mealDay: boolean;
  cutoff: string;
  open: boolean;
  menu: MealCategory[];
  orders: MealOrder[];
  /** ארוחות שנוספו אחרי סגירה (נספרות ביום, לא יוצאות למסעדה) */
  late: LateLine[];
  /** מסומנים כמזמינים ועוד לא הזמינו היום */
  missing: { userId: string; name: string }[];
  /** בחרו "לא מזמין היום" */
  skipped: { userId: string; name: string }[];
  /** כל עובדי המפעל (בלי ספקים) — להזמנה בשם עובד */
  people: { userId: string; name: string; meals: boolean }[];
} & MenuStamp;

/** הסיכום החי של היום — ניהול → ארוחות, אדמיניסטרציה ובעלים (בעלים 12.11) */
export const mealsBoard = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MealsBoard>> => {
    return settle(async () => {
      const member = await memberOf(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const day = israelYmd();
      const [menu, cutoff, stamp, orders, people] = await Promise.all([
        loadMenu(sql, member.plantId, day),
        loadCutoff(sql, member.plantId),
        loadStamp(sql, member.plantId),
        sql<OrderDb>`select o.user_id, coalesce(m.display_name, o.user_name) as user_name, o.items, o.note, o.note_he, o.approved_by, o.updated_at from meal_orders o left join members m on m.user_id = o.user_id and m.plant_id = o.plant_id where o.plant_id = ${member.plantId} and o.day = ${day}::date and not o.late order by 2`,
        sql<{ user_id: string; display_name: string; meals: boolean }>`
          select user_id, display_name, meals from members where plant_id = ${member.plantId} and partner_id = '' order by display_name
        `,
      ]);
      const skips = new Set((await sql<{ user_id: string }>`select user_id from meal_skips where plant_id = ${member.plantId} and day = ${day}::date`).map((r) => r.user_id));
      const late = await lateLines(sql, member.plantId, day);
      const ordered = new Set([...orders.map((o) => o.user_id), ...late.map((l) => l.employeeUserId).filter(Boolean)]);
      return {
        plantName: member.plantName,
        day,
        mealDay: isMealDay(day),
        cutoff: cutoffText(cutoff),
        open: mealsOpen(cutoff),
        // תפריט מיום אחר לא מוצג ולא מזמינים ממנו (בעלים 15.11)
        menu: stamp.menuDay === day ? menu : [],
        orders: orders.map(toOrder),
        late,
        missing: people.filter((p) => p.meals && !ordered.has(p.user_id) && !skips.has(p.user_id)).map((p) => ({ userId: p.user_id, name: p.display_name })),
        skipped: people.filter((p) => p.meals && !ordered.has(p.user_id) && skips.has(p.user_id)).map((p) => ({ userId: p.user_id, name: p.display_name })),
        people: people.map((p) => ({ userId: p.user_id, name: p.display_name, meals: Boolean(p.meals) })),
        menuDay: stamp.menuDay,
        menuSource: stamp.menuSource,
        menuAt: stamp.menuAt,
      };
    }, "לא הצלחתי לטעון את הזמנות היום");
  });

export type MealsAdmin = {
  day: string;
  cutoff: string;
  menu: MealCategory[];
  people: { userId: string; name: string; meals: boolean }[];
  /** יש מפתח פעיל לבוט הוואטסאפ; מתי נוצר ומתי הבוט פנה לאחרונה */
  botKey: boolean;
  botKeyAt: string;
  botSeenAt: string;
} & MenuStamp;

/** מי המשתמש, והמודול דולק במפעל שלו: כל פעולה בקובץ הזה עוברת כאן (כיבוי המודול סוגר את כולן) */
async function memberOf(userId: string): Promise<Member> {
  const member = await requireMember(userId);
  requireModule(member, "meals");
  return member;
}

async function adminOf(userId: string): Promise<Member> {
  const member = await memberOf(userId);
  requireRole(member, "admin");
  return member;
}

async function adminView(sql: Sql, member: Member): Promise<MealsAdmin> {
  const day = israelYmd();
  const [menu, cutoff, stamp, people] = await Promise.all([
    loadMenu(sql, member.plantId, day),
    loadCutoff(sql, member.plantId),
    loadStamp(sql, member.plantId),
    sql<{ user_id: string; display_name: string; meals: boolean }>`
      select user_id, display_name, meals from members where plant_id = ${member.plantId} and partner_id = '' order by display_name
    `,
  ]);
  return { day, cutoff: cutoffText(cutoff), menu, people: people.map((p) => ({ userId: p.user_id, name: p.display_name, meals: Boolean(p.meals) })), ...stamp };
}

/** מסך ניהול הארוחות. מפעל בלי קטגוריות מקבל את שלוש קטגוריות הפתיחה (בשר 1, תוספות 2, סלט 1) */
export const mealsAdmin = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MealsAdmin>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const sql = await getSql();
      const any = await sql<{ id: string }>`select id from meal_categories where plant_id = ${member.plantId} limit 1`;
      if (!any.length) {
        for (const [i, c] of STARTER_CATEGORIES.entries()) {
          await sql`insert into meal_categories (id, plant_id, name, max_picks, sort) values (${newId()}, ${member.plantId}, ${c.name}, ${c.maxPicks}, ${i})`;
        }
      }
      return adminView(sql, member);
    }, "לא הצלחתי לטעון את ניהול הארוחות");
  });

const picksNum = (v: unknown) => Math.min(20, Math.max(0, Math.trunc(Number(v) || 0)));

/** קטגוריה חדשה (בלי id) או שינוי שם / כמה בוחרים */
export const saveMealCategory = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), name: str(o.name, 60), maxPicks: picksNum(o.maxPicks) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsAdmin>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      if (!data.name) throw new MesError("חסר שם לקטגוריה");
      const sql = await getSql();
      if (data.id) {
        const was = (await sql<{ name: string }>`select name from meal_categories where id = ${data.id} and plant_id = ${member.plantId}`)[0];
        if (!was) throw new MesError("הקטגוריה לא נמצאה");
        await sql`update meal_categories set name = ${data.name}, max_picks = ${data.maxPicks} where id = ${data.id}`;
        if (was.name !== data.name) await sql`update meal_categories set names = '{}'::jsonb where id = ${data.id}`;
      } else {
        await sql`
          insert into meal_categories (id, plant_id, name, names, max_picks, sort)
          values (${newId()}, ${member.plantId}, ${data.name}, '{}'::jsonb, ${data.maxPicks}, (select coalesce(max(sort), -1) + 1 from meal_categories where plant_id = ${member.plantId}))
        `;
      }
      await markMenuToday(sql, member.plantId);
      return adminView(sql, member);
    }, "לא הצלחתי לשמור את הקטגוריה");
  });

/** הסרת קטגוריה עם המנות שבה. הזמנות שכבר נרשמו לא משתנות */
export const deleteMealCategory = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsAdmin>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const sql = await getSql();
      await sql`delete from meal_categories where id = ${data} and plant_id = ${member.plantId}`;
      await markMenuToday(sql, member.plantId);
      return adminView(sql, member);
    }, "לא הצלחתי להסיר את הקטגוריה");
  });

/** מנה חדשה (בלי id) או שינוי שם */
export const saveMealItem = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), categoryId: str(o.categoryId, 80), name: str(o.name, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsAdmin>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      if (!data.name) throw new MesError("חסר שם למנה");
      const sql = await getSql();
      if (data.id) {
        const was = (await sql<{ name: string }>`select name from meal_menu_items where id = ${data.id} and plant_id = ${member.plantId}`)[0];
        if (!was) throw new MesError("המנה לא נמצאה");
        if (was.name !== data.name) await sql`update meal_menu_items set name = ${data.name}, names = '{}'::jsonb where id = ${data.id}`;
      } else {
        const cat = await sql<{ id: string }>`select id from meal_categories where id = ${data.categoryId} and plant_id = ${member.plantId}`;
        if (!cat[0]) throw new MesError("הקטגוריה לא נמצאה");
        await sql`
          insert into meal_menu_items (id, plant_id, category_id, name, names, sort)
          values (${newId()}, ${member.plantId}, ${data.categoryId}, ${data.name}, '{}'::jsonb, (select coalesce(max(sort), -1) + 1 from meal_menu_items where category_id = ${data.categoryId}))
        `;
      }
      await markMenuToday(sql, member.plantId);
      return adminView(sql, member);
    }, "לא הצלחתי לשמור את המנה");
  });

/** הסרת מנה מהתפריט. הזמנות שכבר נרשמו לא משתנות */
export const deleteMealItem = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsAdmin>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const sql = await getSql();
      await sql`delete from meal_menu_items where id = ${data} and plant_id = ${member.plantId}`;
      await markMenuToday(sql, member.plantId);
      return adminView(sql, member);
    }, "לא הצלחתי להסיר את המנה");
  });

/** "לא זמינה היום": נרשם התאריך של היום, ולמחרת המנה חוזרת מעצמה */
export const setMealItemOff = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), off: o.off === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsAdmin>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const sql = await getSql();
      const day = data.off ? israelYmd() : null;
      await sql`update meal_menu_items set off_day = ${day}::date where id = ${data.id} and plant_id = ${member.plantId}`;
      await markMenuToday(sql, member.plantId);
      return adminView(sql, member);
    }, "לא הצלחתי לעדכן את המנה");
  });

/** שעת הסגירה, "10:00" */
export const setMealCutoff = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 8))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsAdmin>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const minute = parseCutoff(data);
      if (minute === null || minute === 0) throw new MesError("שעת סגירה לא תקינה. לדוגמה 10:00");
      const sql = await getSql();
      await sql`insert into meal_settings (plant_id, cutoff_minute) values (${member.plantId}, ${minute}) on conflict (plant_id) do update set cutoff_minute = excluded.cutoff_minute`;
      return adminView(sql, member);
    }, "לא הצלחתי לשמור את שעת הסגירה");
  });

/** מי מזמין ארוחות (ברירת המחדל: לא). userId "*" — כל עובדי המפעל */
export const setMealMember = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), meals: o.meals === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsAdmin>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const sql = await getSql();
      if (data.userId === "*") await sql`update members set meals = ${data.meals} where plant_id = ${member.plantId} and partner_id = ''`;
      else {
        const done = await sql<{ user_id: string }>`update members set meals = ${data.meals} where user_id = ${data.userId} and plant_id = ${member.plantId} and partner_id = '' returning user_id`;
        if (!done[0]) throw new MesError("העובד לא נמצא במפעל");
      }
      return adminView(sql, member);
    }, "לא הצלחתי לעדכן את העובד");
  });

type MenuDraft = { name: string; maxPicks: number; items: string[] }[];

function draftOf(input: unknown): MenuDraft {
  return (Array.isArray(input) ? input : [])
    .slice(0, 12)
    .map((c) => obj(c))
    .map((c) => ({ name: str(c.name, 60), maxPicks: picksNum(c.maxPicks), items: [...new Set((Array.isArray(c.items) ? c.items : []).map((i) => str(typeof i === "object" && i ? (i as Record<string, unknown>).name : i, 80)).filter(Boolean))].slice(0, 60) }))
    .filter((c) => c.name);
}

/** קריאת התפריט מצילום או מטקסט שהודבק. מחזיר הצעה בלבד — שום דבר לא נשמר עד replaceMealMenu */
export const readMealMenu = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const image = obj(o.image);
    const mime = str(image.mime, 40);
    const data = typeof image.data === "string" ? image.data : "";
    return { text: str(o.text, 8000), image: /^image\/(jpeg|png|webp)$/.test(mime) && data && data.length < 6_000_000 ? { mime, data } : null };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MenuDraft>> => {
    return settle(async () => {
      await adminOf(context.userId);
      if (!data.text && !data.image) throw new MesError("צרפו צילום של התפריט או הדביקו את הטקסט שלו");
      const { mealMenuAi } = await import("@/modules/meals/server/menu-ai.server");
      const menu = await mealMenuAi()(data);
      if (!menu.length) throw new MesError("לא הצלחתי לקרוא מנות מהדף. נסו צילום ברור יותר, או הדביקו את הטקסט");
      return menu;
    }, "קריאת התפריט לא הצליחה. אפשר להזין את המנות ידנית");
  });

/** החלפת כל התפריט (אחרי שהמנהל אישר את מה שנקרא). הזמנות שכבר נרשמו לא משתנות */
export const replaceMealMenu = createServerFn({ method: "POST" })
  .validator((input: unknown) => draftOf(input))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealsAdmin>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      if (!data.length) throw new MesError("התפריט ריק");
      await writeMenu(member.plantId, data, "manual");
      return adminView(await getSql(), member);
    }, "לא הצלחתי להחליף את התפריט");
  });

/** הדוח החודשי ("2026-11"): לכל עובד מספר הימים שהזמין והתאריכים */
export const mealsMonth = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 7))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ month: string; rows: MonthRow[] }>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      return { month: data, rows: await monthData(await getSql(), member.plantId, data) };
    }, "לא הצלחתי להפיק את הדוח");
  });

/**
 * מפתח לבוט הוואטסאפ (בעלים 11.11.2026: הבוט מכניס את התפריט, לוקח את ההזמנה לקבוצה ואת הדוח החודשי למייל — docs/meals-bot.md).
 * מפתח חדש מחליף את הקודם; המפתח מוצג פעם אחת ורק ה־sha256 שלו נשמר.
 */
export const createMealBotKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ key: string }>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const { randomBytes } = await import("node:crypto");
      const key = `gfm_${randomBytes(24).toString("hex")}`;
      const sql = await getSql();
      await sql`
        insert into meal_settings (plant_id, bot_key_hash, bot_key_at) values (${member.plantId}, ${await hashToken(key)}, now())
        on conflict (plant_id) do update set bot_key_hash = excluded.bot_key_hash, bot_key_at = now(), bot_seen_at = null
      `;
      return { key };
    }, "לא הצלחתי ליצור מפתח לבוט");
  });

/** ניתוק הבוט: המפתח מפסיק לעבוד מיד */
export const revokeMealBotKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MealsAdmin>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const sql = await getSql();
      await sql`update meal_settings set bot_key_hash = '', bot_key_at = null, bot_seen_at = null where plant_id = ${member.plantId}`;
      return adminView(sql, member);
    }, "לא הצלחתי לנתק את הבוט");
  });

/**
 * "לא מזמין" (בעלים 12.11.2026: "אופציה להעיף את ההודעה עבור מישהו שלא מעוניין להזמין").
 * today — הפס נעלם עד מחר, והעובד לא נספר ב"עוד לא הזמינו". always — מוריד את הסימון "מזמין ארוחות" שלו; מנהל מסמן אותו מחדש.
 * לא נוגע בהזמנה שכבר נשלחה: אותה מבטלים בחלון. עובד מחליט על עצמו, ומותר גם אחרי שעת הסגירה (זה רק מסתיר).
 */
export const skipMeals = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ always: obj(input).always === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ skipped: boolean }>> => {
    return settle(async () => {
      const member = await memberOf(context.userId);
      const sql = await getSql();
      const day = israelYmd();
      const mine = await sql<{ user_id: string }>`select user_id from meal_orders where plant_id = ${member.plantId} and user_id = ${member.userId} and day = ${day}::date`;
      if (mine[0]) throw new MesError("כבר הזמנת היום. לביטול ההזמנה פותחים את החלון");
      if (data.always) await sql`update members set meals = false where user_id = ${member.userId} and plant_id = ${member.plantId}`;
      else await sql`insert into meal_skips (plant_id, user_id, day) values (${member.plantId}, ${member.userId}, ${day}::date) on conflict do nothing`;
      return { skipped: true };
    }, "הפעולה לא הצליחה");
  });

/** ההזמנה של היום כ־PDF למסעדה (בעלים 12.11.2026), לכל מנהל — מסך "היום" */
export const mealsOrderPdf = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ fileName: string; base64: string }>> => {
    return settle(async () => {
      const member = await memberOf(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const day = israelYmd();
      const [menu, rows] = await Promise.all([
        loadMenu(sql, member.plantId, day),
        sql<OrderDb>`select o.user_id, coalesce(m.display_name, o.user_name) as user_name, o.items, o.note, o.note_he, o.approved_by, o.updated_at from meal_orders o left join members m on m.user_id = o.user_id and m.plant_id = o.plant_id where o.plant_id = ${member.plantId} and o.day = ${day}::date and not o.late order by 2`,
      ]);
      const { restaurantPdf, restaurantPdfName } = await import("@/modules/meals/server/pdf.server");
      const pdf = await restaurantPdf({ plantName: member.plantName, day, orders: rows.map(toOrder), menu });
      return { fileName: restaurantPdfName(day), base64: Buffer.from(pdf).toString("base64") };
    }, "לא הצלחתי להפיק את קובץ ההזמנה");
  });

/** "התפריט הזה גם להיום": התפריט הקיים נחשב לתפריט של היום (בעלים 15.11) — כשלא הגיע תפריט חדש והמסעדה מגישה את אותו דבר */
export const activateMenuToday = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MealsAdmin>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const sql = await getSql();
      const any = await sql<{ id: string }>`select id from meal_menu_items where plant_id = ${member.plantId} limit 1`;
      if (!any[0]) throw new MesError("אין מנות בתפריט");
      await markMenuToday(sql, member.plantId);
      return adminView(sql, member);
    }, "לא הצלחתי לעדכן את התפריט");
  });

/**
 * אורח (בעלים 15.11.2026: "כפתור להוספת אורח - שמו, ואישור ע"י"): אדמיניסטרציה ובעלים, מניהול → ארוחות.
 * נכנס להזמנה למסעדה כ"שם (אורח)", עם מי שאישר. id — עדכון אורח קיים; בלי id — אורח חדש. גם אחרי שעת הסגירה.
 */
export const saveGuestMeal = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      id: str(o.id, 80),
      name: str(o.name, 60),
      approvedBy: str(o.approvedBy, 60),
      itemIds: (Array.isArray(o.itemIds) ? o.itemIds : []).map((v) => str(v, 80)).filter(Boolean).slice(0, 40),
      note: str(o.note, 200),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealOrder>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      if (!data.name) throw new MesError("חסר שם האורח");
      if (!data.approvedBy) throw new MesError("חסר מי אישר את האורח");
      const sql = await getSql();
      const day = israelYmd();
      if (!isMealDay(day)) throw new MesError("היום לא מזמינים ארוחות");
      const today = await menuForToday(sql, member.plantId, day);
      if (!today.ready) throw new MesError("התפריט של היום עוד לא עלה. אפשר להזמין אחרי שיעלה");
      const checked = checkPicks(today.menu, data.itemIds);
      if (!checked.ok) throw new MesError(checked.error);
      const id = data.id && isGuest(data.id) ? data.id : `${GUEST_PREFIX}${newId()}`;
      const rows = await sql<OrderDb>`
        insert into meal_orders (plant_id, user_id, day, user_name, items, note, approved_by, updated_by)
        values (${member.plantId}, ${id}, ${day}::date, ${data.name}, ${JSON.stringify(checked.picks)}::jsonb, ${data.note}, ${data.approvedBy}, ${member.userId})
        on conflict (plant_id, user_id, day) do update
          set items = excluded.items, note = excluded.note, note_he = '', user_name = excluded.user_name, approved_by = excluded.approved_by, updated_at = now(), updated_by = excluded.updated_by
        returning user_id, user_name, items, note, note_he, approved_by, updated_at
      `;
      return toOrder(rows[0]!);
    }, "לא הצלחתי לשמור את האורח");
  });

/** הסרת אורח מההזמנה של היום */
export const deleteGuestMeal = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ cancelled: boolean }>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      if (!isGuest(data)) throw new MesError("זה לא אורח");
      const sql = await getSql();
      const gone = await sql<{ user_id: string }>`delete from meal_orders where plant_id = ${member.plantId} and user_id = ${data} and day = ${israelYmd()}::date returning user_id`;
      return { cancelled: gone.length > 0 };
    }, "לא הצלחתי להסיר את האורח");
  });

export type MealFaxView = {
  enabled: boolean;
  number: string;
  prefix: string;
  printerId: string;
  pjl: string;
  /** pcl — הסוכן בונה PCL 5 (ברירת המחדל); ps — הסוכן בונה PostScript; driver — דרך הדרייבר */
  mode: "pcl" | "ps" | "driver";
  defaultPjl: string;
  printers: { id: string; name: string; fax: boolean }[];
  agentOnline: boolean;
  log: import("@/modules/meals/server/fax.server").FaxLogRow[];
};

async function faxView(sql: Sql, member: Member): Promise<MealFaxView> {
  const fax = await import("@/modules/meals/server/fax.server");
  const { DEFAULT_FAX_PJL } = await import("@/modules/meals/rules/fax");
  const [settings, online, log, printers, seen] = await Promise.all([
    fax.faxSettings(sql, member.plantId),
    fax.agentOnline(sql, member.plantId),
    fax.faxLog(sql, member.plantId),
    sql<{ id: string; name: string; queue_name: string }>`select id, name, queue_name from printers where plant_id = ${member.plantId} and active = true and partner_id = '' order by name`,
    sql<{ discovered: string | null }>`select discovered from print_agents where plant_id = ${member.plantId} and partner_id = ''`,
  ]);
  // מדפסת שהסוכן (1.2.0) סימן שיכולה לשלוח פקס
  const faxTargets = new Set<string>();
  for (const r of seen) {
    try {
      for (const d of JSON.parse(r.discovered || "[]") as { target?: string; fax?: boolean }[]) if (d.fax && d.target) faxTargets.add(d.target.toLowerCase());
    } catch {
      /* רשימה פגומה — בלי סימון */
    }
  }
  return { ...settings, defaultPjl: DEFAULT_FAX_PJL, printers: printers.map((p) => ({ id: p.id, name: p.name, fax: faxTargets.has(p.queue_name.toLowerCase()) })), agentOnline: online, log };
}

/** פקס ההזמנה למסעדה (בעלים 15.11): הגדרות, מצב הסוכן ויומן — ניהול → ארוחות */
export const mealFax = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MealFaxView>> => {
    return settle(async () => faxView(await getSql(), await adminOf(context.userId)), "לא הצלחתי לטעון את הגדרות הפקס");
  });

export const saveMealFax = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { enabled: o.enabled === true, number: str(o.number, 30), prefix: str(o.prefix, 5), printerId: str(o.printerId, 80), pjl: str(o.pjl, 2000), mode: (o.mode === "driver" || o.mode === "ps" ? o.mode : "pcl") as "pcl" | "ps" | "driver" };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealFaxView>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const { dialNumber } = await import("@/modules/meals/rules/fax");
      if (data.number && !dialNumber("", data.number)) throw new MesError("מספר הפקס לא תקין");
      if (data.enabled && !data.number) throw new MesError("חסר מספר הפקס של המסעדה");
      if (data.prefix && !/^\d{1,3}$/.test(data.prefix)) throw new MesError("קידומת יציאה: ספרות בלבד (למשל 0 או 9), או ריק");
      const sql = await getSql();
      await sql`
        insert into meal_settings (plant_id, fax_enabled, fax_number, fax_prefix, fax_printer_id, fax_pjl, fax_mode)
        values (${member.plantId}, ${data.enabled}, ${data.number}, ${data.prefix}, ${data.printerId}, ${data.pjl}, ${data.mode})
        on conflict (plant_id) do update set fax_enabled = excluded.fax_enabled, fax_number = excluded.fax_number, fax_prefix = excluded.fax_prefix,
          fax_printer_id = excluded.fax_printer_id, fax_pjl = excluded.fax_pjl, fax_mode = excluded.fax_mode
      `;
      return faxView(sql, member);
    }, "לא הצלחתי לשמור את הגדרות הפקס");
  });

/** שליחה מהמסך: הזמנת היום שוב, פקס בדיקה למספר אחר, בדיקה בלי שליחה, או בדיקת המדפסת */
export const sendMealFax = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const kind = o.kind === "test" || o.kind === "probe" ? o.kind : "order";
    return { kind: kind as "order" | "test" | "probe", number: str(o.number, 30), dryRun: o.dryRun === true, resend: o.resend === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MealFaxView>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const { queueFax } = await import("@/modules/meals/server/fax.server");
      await queueFax(member.plantId, member.plantName, { ...data, requestedBy: member.displayName });
      return faxView(await getSql(), member);
    }, "לא הצלחתי לשלוח לפקס");
  });

// ───────────── ארוחה שנוספה אחרי סגירה (הוראת CTO 2.12.2026) ─────────────

export type LateLine = { id: string; day: string; name: string; employeeUserId: string; note: string; addedBy: string; addedAt: string };
export type LateLogRow = { action: "add" | "undo"; name: string; note: string; by: string; at: string };
/** group: what happened to the update for the meals group (queued / no group set / WhatsApp notifications off); empty on a plain load */
/** a message in the group that asked for a late meal and could not be written safely (ambiguous / missing name, or not an owner / admin): shown on the late screen until a manager closes it */
export type LateQuestion = { id: string; day: string; name: string; reason: string; sourceText: string; senderName: string; at: string };
/** the restaurant's own count against ours; null count = it has not said */
export type RestaurantCount = { count: number | null; system: number; state: "unknown" | "match" | "mismatch" };
export type LateView = {
  day: string;
  today: string;
  lines: LateLine[];
  log: LateLogRow[];
  people: { userId: string; name: string }[];
  questions: LateQuestion[];
  restaurant: RestaurantCount;
  group?: "queued" | "no-target" | "off" | "";
};

const isoOf = (v: string | Date) => new Date(v).toISOString();

/** השורות הפעילות של יום (לא כולל מה שבוטל) */
export async function lateLines(sql: Sql, plantId: string, day: string): Promise<LateLine[]> {
  const rows = await sql<{ user_id: string; late_for: string; name: string; note: string; approved_by: string; created_at: string | Date }>`
    select o.user_id, o.late_for, coalesce(m.display_name, o.user_name) as name, o.note, o.approved_by, o.created_at
    from meal_orders o left join members m on m.user_id = o.late_for and m.plant_id = o.plant_id and o.late_for <> ''
    where o.plant_id = ${plantId} and o.day = ${day}::date and o.late order by o.created_at
  `;
  return rows.map((r) => ({ id: r.user_id, day, name: r.name, employeeUserId: r.late_for, note: r.note, addedBy: r.approved_by, addedAt: isoOf(r.created_at) }));
}

const validDay = (v: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};

/**
 * The restaurant's count for a day against the system total (normal orders plus late meals, one row per meal in meal_orders).
 * Plant-scoped. Used by the late screen and by the automation's daily check.
 */
export async function restaurantOverview(sql: Sql, plantId: string, day: string): Promise<RestaurantCount> {
  const [c, t] = await Promise.all([
    sql<{ count: number }>`select count from meal_restaurant_counts where plant_id = ${plantId} and day = ${day}::date`,
    sql<{ n: number }>`select count(*)::int as n from meal_orders where plant_id = ${plantId} and day = ${day}::date`,
  ]);
  const m = mismatchOf({ restaurant: c[0] ? Number(c[0].count) : null, system: Number(t[0]?.n ?? 0) });
  return { count: m.restaurant, system: m.system, state: m.state };
}

async function lateView(sql: Sql, member: Member, day: string): Promise<LateView> {
  const [lines, log, people, sug, restaurant] = await Promise.all([
    lateLines(sql, member.plantId, day),
    sql<{ action: "add" | "undo"; name: string; note: string; by_name: string; at: string | Date }>`select action, name, note, by_name, at from meal_late_log where plant_id = ${member.plantId} and day = ${day}::date order by at, id`,
    sql<{ user_id: string; display_name: string }>`select user_id, display_name from members where plant_id = ${member.plantId} and partner_id = '' order by display_name`,
    sql<{ id: string; name: string; ask_reason: string; source_text: string; sender_name: string; created_at: string | Date }>`
      select id, name, ask_reason, source_text, sender_name, created_at from meal_late_suggestions
      where plant_id = ${member.plantId} and day = ${day}::date and status = 'asked' order by created_at, id
    `,
    restaurantOverview(sql, member.plantId, day),
  ]);
  return {
    day,
    today: israelYmd(),
    lines,
    log: log.map((l) => ({ action: l.action, name: l.name, note: l.note, by: l.by_name, at: isoOf(l.at) })),
    people: people.map((p) => ({ userId: p.user_id, name: p.display_name })),
    questions: sug.map((r) => ({ id: r.id, day, name: r.name, reason: r.ask_reason, sourceText: r.source_text, senderName: r.sender_name, at: isoOf(r.created_at) })),
    restaurant,
  };
}

/**
 * the owner 2.12.2026: a late add or cancel gets one short confirmation in the meals group (never the restaurant). A failure here never fails the update.
 * Silent when the notify module or its switches are off, or no group is set: the screen shows a quiet note instead.
 */
async function tellGroup(sql: Sql, o: { plantId: string; logId: string; action: "add" | "undo"; name: string; day: string }): Promise<"queued" | "no-target" | "off" | ""> {
  try {
    const { queueMealsGroupUpdate, dayTotal } = await import("@/modules/meals/server/late-notify.server");
    return await queueMealsGroupUpdate(sql, { ...o, total: await dayTotal(sql, o.plantId, o.day) });
  } catch (e) {
    console.error("[meals-late] group update failed", e instanceof Error ? e.message : e);
    return "";
  }
}

/** הארוחות שנוספו אחרי סגירה ביום, והיומן שלהן — ניהול → ארוחות, אדמיניסטרציה ובעלים */
export const mealsLate = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 10))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<LateView>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      if (!validDay(data)) throw new MesError("תאריך לא תקין");
      return lateView(await getSql(), member, data);
    }, "לא הצלחתי לטעון את הארוחות שנוספו אחרי סגירה");
  });

/**
 * The one way a late meal is written, for a manager's own add and for an addition the automation read in the group (the owner 9.12.2026): the day must be past, or today after
 * the cutoff; the employee counts once; the line and the log row are written together. With a suggestion id, the suggestion row is marked applied
 * in the same transaction (only if it is still pending), so a re-read writes one meal.
 */
export type LateActor = { plantId: string; userId: string; displayName: string };
export async function createLate(sql: Sql, member: LateActor, data: { day: string; userId: string; name: string; note: string }, suggestionId = ""): Promise<{ name: string; logId: string }> {
  if (!validDay(data.day)) throw new MesError("תאריך לא תקין");
  const today = israelYmd();
  if (data.day > today) throw new MesError("אי אפשר להוסיף ארוחה ליום עתידי");
  if (data.day === today && mealsOpen(await loadCutoff(sql, member.plantId))) throw new MesError("ההזמנות של היום עדיין פתוחות. מזמינים כרגיל, לא כאן");
  let name = data.name;
  let employee = "";
  if (data.userId) {
    const row = (await sql<{ display_name: string; partner_id: string }>`select display_name, partner_id from members where user_id = ${data.userId} and plant_id = ${member.plantId}`)[0];
    if (!row || row.partner_id) throw new MesError("העובד לא נמצא במפעל");
    name = row.display_name;
    employee = data.userId;
  }
  if (!name) throw new MesError("חסר שם העובד");
  const id = `${LATE_PREFIX}${newId()}`;
  const logId = newId();
  await withTransaction(async (tx) => {
    if (suggestionId) {
      const done = await tx<{ id: string }>`
        update meal_late_suggestions set status = 'applied', line_id = ${id}, decided_by = ${member.displayName}, decided_at = now()
        where id = ${suggestionId} and plant_id = ${member.plantId} and status = 'pending' returning id
      `;
      if (!done[0]) throw new MesError("ההודעה כבר טופלה");
    }
    const dup = employee
      ? await tx<{ user_id: string }>`select user_id from meal_orders where plant_id = ${member.plantId} and day = ${data.day}::date and (user_id = ${employee} or late_for = ${employee}) limit 1`
      : await tx<{ user_id: string }>`select user_id from meal_orders where plant_id = ${member.plantId} and day = ${data.day}::date and late and late_for = '' and lower(user_name) = lower(${name}) limit 1`;
    if (dup[0]) throw new MesError(`${name} כבר רשום לארוחה ב־${fmtDate(data.day)}`);
    await tx`
      insert into meal_orders (plant_id, user_id, day, user_name, items, note, approved_by, updated_by, late, late_for)
      values (${member.plantId}, ${id}, ${data.day}::date, ${name}, '[]'::jsonb, ${data.note}, ${member.displayName}, ${member.userId}, true, ${employee})
    `;
    await tx`
      insert into meal_late_log (id, plant_id, day, line_id, action, employee_user_id, name, note, by_user_id, by_name)
      values (${logId}, ${member.plantId}, ${data.day}::date, ${id}, 'add', ${employee}, ${name}, ${data.note}, ${member.userId}, ${member.displayName})
    `;
  });
  return { name, logId };
}

/**
 * מוסיף ארוחה שכבר הוגשה ונאכלה, ליום שעבר או להיום אחרי שעת הסגירה. רשומה בלבד: נספרת בסך היום ובדוחות החודשיים,
 * ולא יוצאת למסעדה — לא PDF, לא פקס, לא וואטסאפ (שורת late לא נכנסת ל־orderRows ולא לתמונת המצב של האוטומציה).
 * עובד מהרשימה (userId) או שם חופשי. אדמיניסטרציה ובעלים בלבד.
 */
export const addLateMeal = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { day: str(o.day, 10), userId: str(o.userId, 80), name: str(o.name, 60), note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<LateView>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const sql = await getSql();
      const { name, logId } = await createLate(sql, member, data);
      const group = await tellGroup(sql, { plantId: member.plantId, logId, action: "add", name, day: data.day });
      return { ...(await lateView(sql, member, data.day)), group };
    }, "לא הצלחתי להוסיף את הארוחה");
  });

/** A question the automation put on the late screen (a message it could not write safely): closed by a manager, nothing is written */
export const dismissLateQuestion = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<LateView>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      const sql = await getSql();
      const r = await sql<{ day: string }>`
        update meal_late_suggestions set status = 'dismissed', decided_by = ${member.displayName}, decided_at = now()
        where id = ${data} and plant_id = ${member.plantId} and status = 'asked' returning day::text as day
      `;
      if (!r[0]) throw new MesError("השאלה כבר טופלה");
      return lateView(sql, member, r[0].day);
    }, "לא הצלחתי לסגור את השאלה");
  });

/** ביטול ארוחה שנוספה אחרי סגירה: השורה יוצאת מהספירה, והביטול נרשם ביומן (מי ומתי) */
export const undoLateMeal = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<LateView>> => {
    return settle(async () => {
      const member = await adminOf(context.userId);
      if (!isLate(data)) throw new MesError("זו לא ארוחה שנוספה אחרי סגירה");
      const sql = await getSql();
      const logId = newId();
      const gone = await withTransaction(async (tx) => {
        const gone = await tx<{ day: string; user_name: string; note: string; late_for: string }>`
          delete from meal_orders where plant_id = ${member.plantId} and user_id = ${data} and late returning day::text as day, user_name, note, late_for
        `;
        const row = gone[0];
        if (!row) throw new MesError("הרשומה לא נמצאה. אולי כבר בוטלה");
        await tx`
          insert into meal_late_log (id, plant_id, day, line_id, action, employee_user_id, name, note, by_user_id, by_name)
          values (${logId}, ${member.plantId}, ${row.day}::date, ${data}, 'undo', ${row.late_for}, ${row.user_name}, ${row.note}, ${member.userId}, ${member.displayName})
        `;
        // a meal the automation wrote from a group message: its row shows as undone (a re-read never adds it again: one row per message)
        await tx`update meal_late_suggestions set status = 'undone' where plant_id = ${member.plantId} and line_id = ${data} and status = 'applied'`;
        return row;
      });
      const group = await tellGroup(sql, { plantId: member.plantId, logId, action: "undo", name: gone.user_name, day: gone.day });
      return { ...(await lateView(sql, member, gone.day)), group };
    }, "לא הצלחתי לבטל את הרישום");
  });
