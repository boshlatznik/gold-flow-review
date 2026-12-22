/**
 * ייבוא חד־פעמי של מה שאסף בוט הארוחות ואין באתר (הבעלים 26.11 דרך ה־CTO: "תוודא שלא נופל המידע שנאסף לבוט הארוחות כל החודש").
 * ההזמנות עצמן, הדוח לפי עובד והפקסים כבר באתר (meal_orders, meal_bot_sent, meal_fax_log). מה שרק אצל הבוט: דמי המשלוח לכל יום
 * (delivery-fees.csv) ואינדקס כתב היד (handwriting/index.json). כאן הכללים בלבד: קריאה, בדיקה והשוואה מול האתר.
 *   • קובץ עם שגיאה אחת — לא מייבאים כלום.
 *   • מה שכבר באתר באותו ערך — "same", לא נכתב שוב (ייבוא פעמיים = פעם אחת).
 *   • מה שבאתר בערך אחר — "conflict": מוצג, לא נכתב. האתר לא נדרס לעולם.
 */
import { isMealDay } from "./meals";
import { deliveryFee } from "./automation";

export type FeeRow = { day: string; portions: number | null; fee: number };
export type ImportPlan<T> = { add: T[]; same: T[]; conflicts: { file: T; site: T }[]; errors: string[]; warnings: string[] };

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DMY = /^(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})$/;

/** 2026-11-26 / 26.11.2026 / 26/11/26 → 2026-11-26. אחרת "" */
export function readDay(v: unknown): string {
  const s = String(v ?? "").trim();
  let y: number, m: number, d: number;
  const iso = DAY.exec(s);
  const dmy = DMY.exec(s);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (dmy) [d, m, y] = [Number(dmy[1]), Number(dmy[2]), Number(dmy[3]) < 100 ? 2000 + Number(dmy[3]) : Number(dmy[3])];
  else return "";
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return "";
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const wholeNumber = (v: unknown): number | null => {
  const s = String(v ?? "").replace(/[₪\s]/g, "");
  if (!/^\d+$/.test(s)) return null;
  return Number(s);
};

function csvRows(text: string): string[][] {
  return text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split(",").map((c) => c.trim().replace(/^"(.*)"$/, "$1")));
}

const DAY_KEYS = ["day", "date", "תאריך", "יום"];
const PORTION_KEYS = ["portions", "meals", "total", "מנות", "כמות"];
const FEE_KEYS = ["delivery_fee_nis", "fee_nis", "fee", "delivery_fee", "דמי משלוח", "משלוח"];
const pickKey = (keys: string[], header: string[]) => header.findIndex((h) => keys.includes(h.toLowerCase()));

/** קובץ דמי המשלוח: CSV עם כותרת (day, portions, delivery_fee_nis — או השמות הנפוצים האחרים), או JSON (מערך, או { rows: [...] }) */
export function parseFeeFile(text: string): { rows: FeeRow[]; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  let raw: { day: unknown; portions: unknown; fee: unknown; line: number }[] = [];
  const t = text.trim();
  if (!t) return { rows: [], errors: ["הקובץ ריק"], warnings };
  if (t.startsWith("[") || t.startsWith("{")) {
    let data: unknown;
    try {
      data = JSON.parse(t);
    } catch {
      return { rows: [], errors: ["קובץ JSON לא תקין"], warnings };
    }
    const list = Array.isArray(data) ? data : Array.isArray((data as { rows?: unknown })?.rows) ? (data as { rows: unknown[] }).rows : null;
    if (!list) return { rows: [], errors: ["ב־JSON צריך מערך שורות, או { rows: [...] }"], warnings };
    const val = (o: Record<string, unknown>, keys: string[]) => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null && v !== "");
    raw = list.map((r, i) => {
      const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
      return { day: val(o, DAY_KEYS), portions: val(o, PORTION_KEYS), fee: val(o, FEE_KEYS), line: i + 1 };
    });
  } else {
    const rows = csvRows(t);
    const header = rows[0] ?? [];
    const iDay = pickKey(DAY_KEYS, header);
    const iFee = pickKey(FEE_KEYS, header);
    const iPortions = pickKey(PORTION_KEYS, header);
    if (iDay < 0 || iFee < 0) return { rows: [], errors: [`בשורת הכותרת חסרה עמודת ${iDay < 0 ? "תאריך (day)" : "דמי משלוח (delivery_fee_nis)"}`], warnings };
    raw = rows.slice(1).map((r, i) => ({ day: r[iDay], portions: iPortions >= 0 ? r[iPortions] : undefined, fee: r[iFee], line: i + 2 }));
  }
  if (raw.length > 400) return { rows: [], errors: ["יותר מדי שורות (עד 400)"], warnings };
  const seen = new Set<string>();
  const rows: FeeRow[] = [];
  for (const r of raw) {
    const day = readDay(r.day);
    const fee = wholeNumber(r.fee);
    const portions = r.portions === undefined || r.portions === "" ? null : wholeNumber(r.portions);
    if (!day) errors.push(`שורה ${r.line}: תאריך לא תקין (${String(r.day ?? "")})`);
    else if (fee === null || fee > 1000) errors.push(`שורה ${r.line}: דמי משלוח לא תקינים (${String(r.fee ?? "")})`);
    else if (r.portions !== undefined && r.portions !== "" && portions === null) errors.push(`שורה ${r.line}: מספר מנות לא תקין (${String(r.portions)})`);
    else if (seen.has(day)) errors.push(`שורה ${r.line}: התאריך ${day} מופיע פעמיים בקובץ`);
    else {
      seen.add(day);
      rows.push({ day, portions, fee });
      if (!isMealDay(day)) warnings.push(`${day}: לא יום הזמנה`);
      if (portions !== null && deliveryFee(portions) !== fee) warnings.push(`${day}: ${portions} מנות ודמי משלוח ${fee} ₪ (לפי הכלל ${deliveryFee(portions)} ₪). נשמר כמו שהבוט רשם`);
    }
  }
  return { rows, errors, warnings };
}

/**
 * מנות לפי יום: מה שהבוט רשם בקובץ מול מספר ההזמנות באתר (meal_orders) באותו יום. רק הפרשים, לתצוגה; לא משנה מה נכתב —
 * דמי המשלוח נשמרים כמו שהבוט רשם (הבעלים 26.11: "לבדוק מול האתר ולהראות הבדל, בלי לכתוב").
 */
export function portionDiffs(rows: FeeRow[], site: Record<string, number>): { day: string; file: number; site: number }[] {
  return rows.flatMap((r) => (r.portions === null || r.portions === (site[r.day] ?? 0) ? [] : [{ day: r.day, file: r.portions, site: site[r.day] ?? 0 }]));
}

/** השוואה מול מה שכבר באתר. אותו ערך — same; ערך אחר — conflict (לא נכתב) */
export function planFees(file: { rows: FeeRow[]; errors: string[]; warnings: string[] }, site: FeeRow[]): ImportPlan<FeeRow> {
  const byDay = new Map(site.map((r) => [r.day, r]));
  const plan: ImportPlan<FeeRow> = { add: [], same: [], conflicts: [], errors: file.errors, warnings: file.warnings };
  if (file.errors.length) return plan;
  for (const r of file.rows) {
    const s = byDay.get(r.day);
    if (!s) plan.add.push(r);
    else if (s.fee === r.fee && (r.portions === null || s.portions === r.portions)) plan.same.push(r);
    else plan.conflicts.push({ file: r, site: s });
  }
  return plan;
}

export type HandwritingRow = { dish: string; category: string; variants: string[]; context: string };

/** אינדקס כתב היד של הבוט (index.json): מערך מנות, { entries / dishes: [...] }, או { "<מנה>": {...} } */
export function parseHandwritingFile(text: string): { rows: HandwritingRow[]; errors: string[]; warnings: string[] } {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { rows: [], errors: ["קובץ JSON לא תקין"], warnings: [] };
  }
  const obj = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const list: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray(obj.entries)
      ? obj.entries
      : Array.isArray(obj.dishes)
        ? obj.dishes
        : Object.entries(obj)
            .filter(([k, v]) => k !== "unresolved" && v && typeof v === "object" && !Array.isArray(v))
            .map(([k, v]) => ({ dish: k, ...(v as object) }));
  const cut = (v: unknown, n = 80) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const rows: HandwritingRow[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const byDish = new Map<string, HandwritingRow>();
  list.slice(0, 500).forEach((e, i) => {
    const o = (e && typeof e === "object" ? e : {}) as Record<string, unknown>;
    const dish = cut(o.dish ?? o.name);
    if (!/[\u0590-\u05FF]/.test(dish)) return void errors.push(`רשומה ${i + 1}: אין שם מנה בעברית`);
    // צורה של כתב יד היא לפעמים משפט שמסביר מה נראה כמו מה ("ה-צ נראית כמו ב"): עד 200 תווים
    const variants = (Array.isArray(o.variants) ? o.variants : []).map((v) => cut(v, 200)).filter((v) => v && v !== dish);
    const context = [o.context, o.note, o.notes].map((v) => cut(v, 200)).filter(Boolean).join(" · ").slice(0, 400);
    const prev = byDish.get(dish);
    // הבוט רושם מנה שוב ביום אחר (חציל מטוגן 25.11 וגם 26.11): רשומה אחת, כל הצורות יחד
    if (prev) {
      prev.variants = [...new Set([...prev.variants, ...variants])].sort();
      if (context && !prev.context.includes(context)) prev.context = `${prev.context}${prev.context ? " · " : ""}${context}`.slice(0, 400);
      warnings.push(`${dish} מופיעה בקובץ יותר מפעם אחת: הצורות אוחדו`);
      return;
    }
    const row = { dish, category: cut(o.category, 40), variants: [...new Set(variants)].sort(), context };
    byDish.set(dish, row);
    rows.push(row);
  });
  const unresolved = Array.isArray(obj.unresolved) ? obj.unresolved.length : 0;
  if (unresolved) warnings.push(`${unresolved} שורות שלא נפתרו לא מיובאות (אין להן מנה)`);
  if (!rows.length && !errors.length) errors.push("לא נמצאו מנות בקובץ");
  return { rows, errors, warnings };
}

/**
 * site.source = 'seed': הרשימה ההתחלתית מהמפרט (automation.server handwritingIndex), לא נתון שנאסף — הייבוא מחליף אותה.
 * כל ערך אחר באתר (תשובת מסעדה, ייבוא קודם) — לא נדרס: אותו ערך = same, ערך אחר = conflict.
 */
export function planHandwriting(file: { rows: HandwritingRow[]; errors: string[]; warnings: string[] }, site: (HandwritingRow & { source?: string })[]): ImportPlan<HandwritingRow> {
  const byDish = new Map(site.map((r) => [r.dish, r]));
  const plan: ImportPlan<HandwritingRow> = { add: [], same: [], conflicts: [], errors: file.errors, warnings: file.warnings };
  if (file.errors.length) return plan;
  for (const r of file.rows) {
    const s = byDish.get(r.dish);
    if (!s || s.source === "seed") plan.add.push(r);
    else if ([...s.variants].sort().join("|") === r.variants.join("|")) plan.same.push(r);
    else plan.conflicts.push({ file: r, site: s });
  }
  return plan;
}

// ───────────── ספירה ידנית של תחילת חודש (הבעלים 30.11.2026: הדוח החודשי בשני קובצי PDF) ─────────────

export type ManualRow = { month: string; name: string; meals: number; from: string; to: string };

const NAME_KEYS = ["name", "שם", "עובד", "שם עובד", "שם העובד"];
const MEALS_KEYS = ["meals", "ארוחות", "מנות", "סה״כ", 'סה"כ', "כמות", "סה״כ ארוחות", 'סה"כ ארוחות'];
const FROM_KEYS = ["from", "מתאריך", "מ", "מ־", "מיום"];
const TO_KEYS = ["to", "עד תאריך", "עד", "עד יום"];

/**
 * קובץ CSV: שם, ארוחות, מתאריך, עד תאריך (שורת כותרת). תאריך ריק בשורה — כמו בשורה שלפניה.
 * כל השורות באותו חודש; התאריכים מגדירים את הימים הידניים, והמערכת נספרת רק מהיום שאחריהם (לא פעמיים).
 */
export function parseManualFile(text: string): { rows: ManualRow[]; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const all = csvRows(text);
  if (!all.length) return { rows: [], errors: ["הקובץ ריק"], warnings };
  const header = all[0]!.map((h) => h.trim());
  const at = (keys: string[]) => header.findIndex((h) => keys.includes(h.toLowerCase()));
  const [iName, iMeals, iFrom, iTo] = [at(NAME_KEYS), at(MEALS_KEYS), at(FROM_KEYS), at(TO_KEYS)];
  const missing = [iName < 0 ? "שם (name)" : "", iMeals < 0 ? "ארוחות (meals)" : "", iFrom < 0 ? "מתאריך (from)" : "", iTo < 0 ? "עד תאריך (to)" : ""].filter(Boolean);
  if (missing.length) return { rows: [], errors: [`בשורת הכותרת חסרה עמודת ${missing.join(", ")}`], warnings };
  if (all.length > 201) return { rows: [], errors: ["יותר מדי שורות (עד 200)"], warnings };
  const rows: ManualRow[] = [];
  const seen = new Set<string>();
  let from = "";
  let to = "";
  all.slice(1).forEach((r, i) => {
    const line = i + 2;
    const name = (r[iName] ?? "").replace(/\s+/g, " ").trim();
    const meals = wholeNumber(r[iMeals]);
    if (r[iFrom]) from = readDay(r[iFrom]);
    if (r[iTo]) to = readDay(r[iTo]);
    if (!name) errors.push(`שורה ${line}: חסר שם`);
    else if (meals === null || meals > 31) errors.push(`שורה ${line}: מספר ארוחות לא תקין (${String(r[iMeals] ?? "")})`);
    else if (!from || !to) errors.push(`שורה ${line}: תאריך לא תקין`);
    else if (from > to || from.slice(0, 7) !== to.slice(0, 7)) errors.push(`שורה ${line}: התאריכים ${from} עד ${to} לא באותו חודש או הפוכים`);
    else if (seen.has(name)) errors.push(`שורה ${line}: ${name} מופיע פעמיים בקובץ`);
    else {
      seen.add(name);
      rows.push({ month: from.slice(0, 7), name, meals, from, to });
    }
  });
  if (new Set(rows.map((r) => r.month)).size > 1) errors.push("בקובץ יותר מחודש אחד");
  return { rows, errors, warnings };
}

/** מול מה שכבר באתר לאותו חודש ושם: אותו ערך — same; אחר — conflict (לא נכתב) */
export function planManual(file: { rows: ManualRow[]; errors: string[]; warnings: string[] }, site: ManualRow[]): ImportPlan<ManualRow> {
  const key = (r: ManualRow) => `${r.month}|${r.name}`;
  const bySite = new Map(site.map((r) => [key(r), r]));
  const plan: ImportPlan<ManualRow> = { add: [], same: [], conflicts: [], errors: file.errors, warnings: file.warnings };
  if (file.errors.length) return plan;
  for (const r of file.rows) {
    const s = bySite.get(key(r));
    if (!s) plan.add.push(r);
    else if (s.meals === r.meals && s.from === r.from && s.to === r.to) plan.same.push(r);
    else plan.conflicts.push({ file: r, site: s });
  }
  return plan;
}
