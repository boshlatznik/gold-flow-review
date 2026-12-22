/**
 * הזמנת ארוחות צהריים (בעלים 11.11.2026) — הכללים, בלי מסד, משותפים לדפדפן ולשרת.
 *
 * • יום הזמנה: ראשון עד חמישי, בלי חגים (לוח ימי המנוחה של המערכת), לפי שעון ישראל.
 * • שעת סגירה: עד אליה העובד מזמין, מעדכן ומבטל. אחריה רק מנהל.
 * • בחירה: מכל קטגוריה עד max_picks מנות (בשר 1, תוספות 2, סלט 1); 0 = בלי הגבלה. מנה שסומנה "לא זמינה היום" לא נבחרת.
 * • סיכומים: כמה מכל מנה, הטקסט למסעדה, הדוח החודשי ו־CSV.
 *
 * לא עושה: לא קורא ולא כותב במסד (api/meals.ts).
 */
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { fmtDate, israelYmd, minuteInIsrael, ymdShort } from "@/lib/mes/rules/dates";

export const DEFAULT_CUTOFF = 600;

/** השפות הנוספות של מסכי העובד; העברית היא name */
export const MEAL_LANGS = ["en", "th", "hi"] as const;
export type MealLang = (typeof MEAL_LANGS)[number];
export type MealNames = Partial<Record<MealLang, string>>;

export type MealItem = { id: string; name: string; names?: MealNames; offToday: boolean };
export type MealCategory = { id: string; name: string; names?: MealNames; maxPicks: number; items: MealItem[] };

/** השם בשפה של העובד; חסר — בעברית */
export function mealName(lang: string, name: string, names?: MealNames): string {
  return (lang !== "he" && names?.[lang as MealLang]) || name;
}

/** ניקוי שמות שהגיעו מבחוץ (הבוט, ה־AI): רק en / th / hi, עד 80 תווים */
export function cleanNames(raw: unknown): MealNames {
  const o = (typeof raw === "object" && raw ? raw : {}) as Record<string, unknown>;
  const out: MealNames = {};
  for (const l of MEAL_LANGS) {
    const v = String(o[l] ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (v) out[l] = v;
  }
  return out;
}

/** חסר תרגום לאחת השפות */
export const namesMissing = (names?: MealNames) => MEAL_LANGS.some((l) => !names?.[l]);
/** מנה כפי שנשמרה בהזמנה */
export type MealPick = { id: string; name: string; category: string };
export type MealOrder = { userId: string; name: string; items: MealPick[]; note: string; noteHe?: string; updatedAt: string; guest?: boolean; approvedBy?: string; late?: boolean };

/** אורח (בעלים 15.11): מזהה שמתחיל ב־guest:. השם כפי שמופיע למסעדה ובדוחות: "שם (אורח)" */
export const GUEST_PREFIX = "guest:";
export const isGuest = (userId: string) => userId.startsWith(GUEST_PREFIX);

/** ארוחה שנוספה אחרי סגירה (CTO 2.12.2026): מזהה שמתחיל ב־late:. רשומה בלבד — לא יוצאת למסעדה, נספרת בסך היום ובדוחות החודשיים */
export const LATE_PREFIX = "late:";
export const isLate = (userId: string) => userId.startsWith(LATE_PREFIX);
export const orderLabel = (o: Pick<MealOrder, "name" | "guest">) => (o.guest ? `${o.name} (אורח)` : o.name);

/** הערה שאין בה עברית (תאית, הינדי, אנגלית): מתורגמת לפני שהיא מגיעה למסעדה */
export const needsHebrew = (note: string) => Boolean(note.trim()) && !/[\u0590-\u05FF]/.test(note);

/** ההערה כפי שהיא יוצאת למסעדה: בעברית (התרגום כשיש), אחרת כפי שנכתבה */
export const kitchenNote = (o: Pick<MealOrder, "note" | "noteHe">) => o.noteHe || o.note;

/** קטגוריות הפתיחה של מפעל חדש (בעלים: "סוגי בשרים בחירה של 1, סוגי תוספות בחירה של 2, וסלט") */
export const STARTER_CATEGORIES: { name: string; maxPicks: number }[] = [
  { name: "בשר", maxPicks: 1 },
  { name: "תוספות", maxPicks: 2 },
  { name: "סלט", maxPicks: 1 },
];

/** האם מזמינים ביום הזה (YYYY-MM-DD): ראשון עד חמישי, לא חג */
export function isMealDay(ymd: string): boolean {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return false;
  return isBusinessDay(new Date(y, m - 1, d));
}

/** "10:00" */
export function cutoffText(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** "10:00" / "9:30" → דקות. null כשלא שעה */
export function parseCutoff(text: string): number | null {
  const m = text.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const minute = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[1]) < 24 && Number(m[2]) < 60 ? minute : null;
}

/** ההזמנות של היום פתוחות לעובד: יום הזמנה, ולפני שעת הסגירה */
export function mealsOpen(cutoffMinute: number, at: Date = new Date()): boolean {
  return isMealDay(israelYmd(at)) && minuteInIsrael(at) < cutoffMinute;
}

/**
 * בדיקת בחירה מול התפריט. מחזיר את המנות כפי שיישמרו, או הודעה למה לא.
 * מזהה שלא בתפריט, מנה שלא זמינה היום, או יותר מדי מקטגוריה — נדחה.
 */
export function checkPicks(menu: MealCategory[], ids: string[]): { ok: true; picks: MealPick[] } | { ok: false; error: string } {
  const wanted = [...new Set(ids)];
  const picks: MealPick[] = [];
  for (const cat of menu) {
    const chosen = cat.items.filter((i) => wanted.includes(i.id));
    const off = chosen.find((i) => i.offToday);
    if (off) return { ok: false, error: `"${off.name}" לא זמינה היום` };
    if (cat.maxPicks > 0 && chosen.length > cat.maxPicks) return { ok: false, error: `מ"${cat.name}" בוחרים עד ${cat.maxPicks}` };
    for (const i of chosen) picks.push({ id: i.id, name: i.name, category: cat.name });
  }
  if (picks.length !== wanted.length) return { ok: false, error: "אחת המנות כבר לא בתפריט. רעננו ובחרו שוב" };
  if (!picks.length) return { ok: false, error: "לא נבחרה מנה" };
  return { ok: true, picks };
}

export type MealCount = { category: string; name: string; count: number };

/** כמה הוזמן מכל מנה, לפי סדר התפריט (מנה שכבר לא בתפריט — בסוף) */
export function countItems(orders: Pick<MealOrder, "items">[], menu: MealCategory[] = []): MealCount[] {
  const order = new Map<string, number>();
  let n = 0;
  for (const cat of menu) for (const item of cat.items) order.set(`${cat.name}\n${item.name}`, n++);
  const counts = new Map<string, MealCount>();
  for (const o of orders) {
    for (const p of o.items) {
      const key = `${p.category}\n${p.name}`;
      const hit = counts.get(key);
      if (hit) hit.count += 1;
      else counts.set(key, { category: p.category, name: p.name, count: 1 });
    }
  }
  return [...counts.entries()].sort((a, b) => (order.get(a[0]) ?? 1e6) - (order.get(b[0]) ?? 1e6) || a[0].localeCompare(b[0], "he")).map(([, v]) => v);
}

/** ההזמנה המרוכזת למסעדה, כטקסט להעתקה (וואטסאפ / מייל) */
export function restaurantText(plantName: string, ymd: string, orders: MealOrder[], menu: MealCategory[] = []): string {
  const lines = [`הזמנת צהריים · ${plantName} · ${fmtDate(ymd)}`, `סה״כ ${orders.length} מנות`, ""];
  let category = "";
  for (const c of countItems(orders, menu)) {
    if (c.category !== category) {
      if (category) lines.push("");
      category = c.category;
      lines.push(`${category}:`);
    }
    lines.push(`${c.count} × ${c.name}`);
  }
  const each = orders.map((o) => `${orderLabel(o)}: ${o.items.map((i) => i.name).join(", ")}${kitchenNote(o) ? ` (${kitchenNote(o)})` : ""}`);
  if (each.length) lines.push("", "פירוט לפי עובד:", ...each);
  return lines.join("\n");
}

export type MonthRow = { userId: string; name: string; days: string[] };

/** הדוח החודשי: לכל עובד התאריכים שהזמין בהם, ממוין לפי שם */
export function monthRows(orders: { userId: string; name: string; day: string }[]): MonthRow[] {
  const byUser = new Map<string, MonthRow>();
  for (const o of orders) {
    const row = byUser.get(o.userId) ?? { userId: o.userId, name: o.name, days: [] };
    if (!row.days.includes(o.day)) row.days.push(o.day);
    byUser.set(o.userId, row);
  }
  return [...byUser.values()].map((r) => ({ ...r, days: r.days.sort() })).sort((a, b) => a.name.localeCompare(b.name, "he"));
}

const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** ימי ההזמנה של החודש ("2026-11"): ראשון עד חמישי, בלי חגים */
export function mealDaysOf(month: string): string[] {
  const range = monthRange(month);
  if (!range) return [];
  const days: string[] = [];
  const [y, m] = month.split("-").map(Number);
  for (let d = 1; d <= 31; d++) {
    const ymd = `${month}-${String(d).padStart(2, "0")}`;
    if (new Date(y!, m! - 1, d).getMonth() !== m! - 1) break;
    if (isMealDay(ymd)) days.push(ymd);
  }
  return days;
}

/** יום העבודה האחרון בחודש — היום שבו יוצא הדוח החודשי. "" כשאין */
export function lastMealDay(month: string): string {
  return mealDaysOf(month).at(-1) ?? "";
}

/**
 * הטבלה החודשית (בעלים 11.11.2026: "טבלה שמכילה את כל העובדים שהזמינו, וספירה לפי תאריכים"):
 * שורה לכל עובד — שם, מספר ימים, התאריכים, ואז עמודה לכל יום הזמנה בחודש (1 כשהזמין). בסוף שורת סה״כ: כמה הזמינו בכל יום.
 * ימים מחוץ ללוח (מנהל שהזמין בשישי) נכנסים גם הם כעמודה. מתחיל ב־BOM כדי שהעברית תיפתח נכון ב־Excel.
 */
export function monthCsv(rows: MonthRow[], month = "", fee?: { days: number; nis: number }): string {
  const days = [...new Set([...mealDaysOf(month), ...rows.flatMap((r) => r.days)])].sort();
  const short = (d: string) => ymdShort(d);
  const head = ["עובד", "מספר ימים", "תאריכים", ...days.map(short)];
  const body = rows.map((r) => [r.name, r.days.length, r.days.map((d) => fmtDate(d)).join(" · "), ...days.map((d) => (r.days.includes(d) ? 1 : ""))]);
  const total = ["סה״כ", rows.reduce((n, r) => n + r.days.length, 0), "", ...days.map((d) => rows.filter((r) => r.days.includes(d)).length)];
  // דמי משלוח (אוטומציית הארוחות, 26.11): שורה אחרונה רק כשנגבו בחודש — בלי זה הדוח כמו קודם
  const feeRow = fee && fee.days > 0 ? [["דמי משלוח", fee.days, `${fee.days} ימים × 10 ₪ = ${fee.nis} ₪`]] : [];
  return "\uFEFF" + [head, ...body, total, ...feeRow].map((l) => l.map(csvCell).join(",")).join("\r\n");
}

/** ההזמנה של יום כ־CSV למסעדה: מנה וכמות, ואז הפירוט לפי עובד */
export function orderCsv(orders: MealOrder[], menu: MealCategory[] = []): string {
  const lines: (string | number)[][] = [["קטגוריה", "מנה", "כמות"], ...countItems(orders, menu).map((c) => [c.category, c.name, c.count]), [], ["עובד", "מנות", "הערה"], ...orders.map((o) => [orderLabel(o), o.items.map((i) => i.name).join(", "), kitchenNote(o)])];
  return "\uFEFF" + lines.map((l) => l.map(csvCell).join(",")).join("\r\n");
}

export type BotMenu = { name: string; names: MealNames; maxPicks: number; items: { name: string; names: MealNames }[] }[];

/**
 * התפריט שהבוט שולח (docs/meals-bot.md): { "day": "YYYY-MM-DD", "categories": [{ "name", "pick", "items": [...] }] }.
 * בודק ומנקה; מחזיר הודעה ברורה כשמשהו חסר, כדי שהבוט יוכל לתקן ולשלוח שוב.
 */
export function parseBotMenu(input: unknown): { ok: true; day: string; menu: BotMenu } | { ok: false; error: string } {
  const o = (typeof input === "object" && input ? input : {}) as Record<string, unknown>;
  const day = typeof o.day === "string" ? o.day.trim() : "";
  if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return { ok: false, error: "day must be YYYY-MM-DD" };
  if (!Array.isArray(o.categories) || !o.categories.length) return { ok: false, error: "categories is missing or empty" };
  const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const menu: BotMenu = [];
  for (const [i, raw] of o.categories.slice(0, 12).entries()) {
    const c = (typeof raw === "object" && raw ? raw : {}) as Record<string, unknown>;
    const name = text(c.name, 60);
    if (!name) return { ok: false, error: `categories[${i}].name is empty` };
    const pick = c.pick === undefined ? 1 : Math.trunc(Number(c.pick));
    if (!Number.isFinite(pick) || pick < 0 || pick > 20) return { ok: false, error: `categories[${i}].pick must be a whole number 0-20` };
    // מנה: מחרוזת בעברית, או { "he", "en", "th", "hi" }
    const items: { name: string; names: MealNames }[] = [];
    for (const raw of (Array.isArray(c.items) ? c.items : []).slice(0, 60)) {
      const item: Record<string, unknown> = typeof raw === "object" && raw ? (raw as Record<string, unknown>) : { he: raw };
      const he = text(item.he ?? item.name, 80);
      if (he && !items.some((x) => x.name === he)) items.push({ name: he, names: cleanNames(item) });
    }
    if (!items.length) return { ok: false, error: `categories[${i}].items is empty` };
    if (menu.some((m) => m.name === name)) return { ok: false, error: `category "${name}" appears twice` };
    menu.push({ name, names: cleanNames(c.names), maxPicks: pick, items });
  }
  return { ok: true, day, menu };
}

/** "2026-11" → היום הראשון של החודש והראשון של הבא. null כשלא חודש */
export function monthRange(month: string): { from: string; to: string } | null {
  const m = month.match(/^(\d{4})-(\d{2})$/);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  return { from: `${month}-01`, to: `${next}-01` };
}
