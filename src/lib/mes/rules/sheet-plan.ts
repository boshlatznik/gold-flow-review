/**
 * תכנון גיליון מאוחד (קומבינציה) — חישוב טהור, משותף למסך ולשרת.
 *
 * מושגים:
 *   מקומות (slots)   כמה עותקים נכנסים בגיליון. בלי מספר מקומות אין הצבה ואין שחרור.
 *   גיליונות (sheets) מספר הגיליונות — זהה לכל המקומות.
 *   לכל סוג מספר מקומות שלם; כמות לסוג = גיליונות × מקומות שקיבל.
 *   מקום ריק נספר בתפוסה, לא פותח פקע ולא מייצר כמות.
 *   יתרה: כמות הזמנה שלא נכנסה לגיליון — מסומנת, כמות ההזמנה לא משתנה.
 *
 * הצבה אוטומטית רק כשהכל מתחלק בדיוק: גיליונות = סה״כ כמות / מקומות, וכל כמות מתחלקת בגיליונות.
 * דוגמה: 4 סוגים × 3,000, 4 מקומות → 3,000 גיליונות ומקום לכל סוג. 8 מקומות → 1,500 גיליונות ושני מקומות לכל סוג.
 * כשלא מתחלק — לא מחלקים בשקט: השורות החריגות מסומנות עם היתרה, ומחכות להחלטה.
 *
 * פריט זהה בכמה תאריכים (CTO + הבעלים 29.11, 192752–192754: שלוש פעמים PAC30001-C2 × 1,000 על 2 מקומות נחסם "התפוסה 3 מקומות — מעל 2"):
 *   כשכל הפקעות שנבחרו הן אותו מק״ט ואותם פרטים (oneItem), המקומות אינם לפקע — כל מקום מדפיס את אותו פריט.
 *   הכמויות מתאחדות: גיליונות = ⌈סה״כ ÷ מקומות⌉ (3,000 ÷ 2 = 1,500), בלי תקרה של מספר פקעות מול מקומות.
 *   כל פקע שומרת את הכמות והתאריך שלה; עודף העיגול (פחות ממקום אחד לגיליון) על הפקע המאוחרת. מעורב — כמו קודם.
 *
 * לא עושה: לא קורא ולא כותב לבסיס הנתונים.
 */
import { oneItem } from "./one-item";


export type Decision = "" | "extra" | "exclude" | "leftover" | "excess";

export type PlanType = {
  id: string;
  label: string;
  /** כמות שהוזמנה לסוג */
  qty: number;
  /** מקומות שהסוג קיבל */
  slots: number;
  /** הוצא מהגיליון (נשאר פקע נפרדת) */
  excluded?: boolean;
  /** החלטה שהתקבלה על שורה חריגה */
  decision?: Decision;
  /** מק״ט ופרטי השורה — לזיהוי "פריט זהה" (oneItem) */
  item?: string;
  role?: string;
  /** תאריך אספקה (YYYY-MM-DD), לסדר ולעודף העיגול */
  due?: string;
};

export type PlanInput = {
  /** מקומות בגיליון. 0 = עוד לא נשאל */
  slots: number;
  /** גיליונות. 0 = לחשב */
  sheets: number;
  /** מקומות ריקים שנבחרו במפורש */
  empty: number;
  types: PlanType[];
};

export type PlanRow = PlanType & {
  /** כמות שתיוצר: גיליונות × מקומות */
  produced: number;
  /** יתרה שלא נכנסה לגיליון (qty − produced, אם חיובי) */
  leftover: number;
  /** עודף מעבר להזמנה (produced − qty, אם חיובי) */
  excess: number;
  /** שורה חריגה שעוד מחכה להחלטה */
  needsDecision: boolean;
};

export type PlanResult = {
  slots: number;
  sheets: number;
  empty: number;
  occupied: number;
  /** מקומות שלא הוקצו לסוג וגם לא סומנו ריקים */
  unassigned: number;
  rows: PlanRow[];
  /** חסימות (אין מקומות, תפוסה מעל הגיליון, מקומות לא מוקצים, שורות בלי החלטה) */
  blocks: string[];
  /** הפריסה: משבצת לכל מקום. בפריט זהה typeId = SAME_ITEM והתווית היא המק״ט */
  layout: { slot: number; typeId: string; label: string; qty: number }[];
  ready: boolean;
  /** כל הפקעות אותו פריט: כמויות מאוחדות, בלי מקום לפקע */
  sameItem: boolean;
  /** המק״ט, כשזה פריט זהה */
  item: string;
  /** תאריך האספקה המוקדם (של הפקע המאוחדת), כשזה פריט זהה */
  due: string;
};

/** שם ברירת המחדל: כל מק״ט פעם אחת ("גיליון PAC30001-C2", לא שלוש פעמים) */
export function defaultSheetName(items: string[]): string {
  const seen = new Map<string, string>();
  for (const i of items.map((x) => x.trim()).filter(Boolean)) if (!seen.has(i.toUpperCase())) seen.set(i.toUpperCase(), commonSpelling(items, i));
  return `גיליון ${[...seen.values()].join(" + ")}`.trim().slice(0, 80);
}

/** הכתיב הנפוץ של אותו מק״ט (בלי הבדל אותיות גדולות), ובשוויון — הראשון */
function commonSpelling(items: string[], code: string): string {
  const same = items.map((x) => x.trim()).filter((x) => x.toUpperCase() === code.toUpperCase());
  const count = new Map<string, number>();
  for (const x of same) count.set(x, (count.get(x) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? code;
}

/**
 * כמות הייצור של פקע ביחידות, לתכנון הגיליון (CTO + הבעלים 29.11, 192752+192753+192754: 1,500 במקום 3,000).
 * בשחרור, כמות של פקע עם יותר מיח׳ אחת בגיליון היא גיליונות (כ.בפקע), והיחידות = גיליונות × יח׳ בגיליון — כמו "כמות לייצור".
 * המתכנן איחד את הגיליונות (1,000 לכל פקע) כאילו היו יחידות, וחילק שוב במקומות.
 * inSheets: הכמות כבר בגיליונות (qty_in_sheets, או יח׳ בגיליון שנשמרו בשורה). אחרת היא ביחידות כמו שהיא.
 */
export function jobUnits(job: { qty: number; perSheet: number; inSheets: boolean }): number {
  const qty = Math.max(0, Math.floor(Number(job.qty) || 0));
  const per = Math.max(1, Math.round(Number(job.perSheet) || 1));
  return job.inSheets ? qty * per : qty;
}

/** משבצת של "פריט זהה": כל מקום מדפיס את אותו פריט, לא של פקע אחת */
export const SAME_ITEM = "*";

/** הפקעות שבגיליון (לא הוצאו) הן אותו מק״ט ואותם פרטים */
export function sameItemPlan(types: PlanType[]): boolean {
  const active = types.filter((t) => !t.excluded);
  return active.length > 1 && oneItem(active);
}

/** סדר לפי תאריך אספקה (המוקדם ראשון); בלי תאריך — בסוף, בסדר שנבחרו */
export function byDue<T extends { due?: string }>(types: T[]): T[] {
  return types.map((t, i) => ({ t, i })).sort((a, b) => (a.t.due || "9999").localeCompare(b.t.due || "9999") || a.i - b.i).map((x) => x.t);
}

/** פריט זהה: גיליונות לפי סה״כ הכמות, כל פקע עם הכמות שלה, כל מקום אותו פריט */
function evaluateSameItem(input: PlanInput, slots: number): PlanResult {
  const active = input.types.filter((t) => !t.excluded);
  const total = active.reduce((n, t) => n + Math.max(0, t.qty), 0);
  const need = slots && total > 0 ? Math.ceil(total / slots) : 0;
  // גיליונות שהוקלדו: לא פחות מהנדרש (כמו "פריט אחד" בשחרור, comboForUnits); יותר — מותר, והעודף על הפקע המאוחרת
  const sheets = Math.max(need, Math.floor(input.sheets) || 0);
  const blocks: string[] = [];
  if (!slots) blocks.push("כמה מקומות יש בגיליון? בלי מספר מקומות אין הצבה ואין שחרור");
  if (active.some((t) => !(t.qty > 0))) blocks.push("לכל פקע בגיליון צריכה להיות כמות");
  if (slots && !sheets) blocks.push("חסרה כמות כדי לחשב גיליונות");
  const extra = Math.max(0, sheets * slots - total);
  const ordered = byDue(active);
  const last = ordered[ordered.length - 1]?.id;
  const rows: PlanRow[] = input.types.map((t) => {
    if (t.excluded) return { ...t, slots: 0, produced: 0, leftover: 0, excess: 0, needsDecision: false };
    const over = t.id === last ? extra : 0;
    return { ...t, slots: 0, produced: Math.max(0, t.qty) + over, leftover: 0, excess: over, needsDecision: false };
  });
  const item = commonSpelling(active.map((t) => t.item ?? ""), (active[0]?.item ?? "").trim());
  const layout = Array.from({ length: slots }, (_, i) => ({ slot: i + 1, typeId: SAME_ITEM, label: item, qty: sheets }));
  return { slots, sheets, empty: 0, occupied: slots, unassigned: 0, rows, blocks, layout, ready: blocks.length === 0, sameItem: true, item, due: ordered[0]?.due ?? "" };
}

const fmt = (n: number) => n.toLocaleString("he-IL");

/** הצבה אוטומטית: מחזיר מקומות לכל סוג וגיליונות, או null כשלא מתחלק בדיוק */
export function autoPlace(slots: number, types: { id: string; qty: number }[]): { sheets: number; slots: Record<string, number> } | null {
  if (slots < 1 || types.length === 0 || types.length > slots) return null;
  const total = types.reduce((n, t) => n + t.qty, 0);
  if (total <= 0 || total % slots !== 0) return null;
  const sheets = total / slots;
  if (types.some((t) => t.qty <= 0 || t.qty % sheets !== 0)) return null;
  return { sheets, slots: Object.fromEntries(types.map((t) => [t.id, t.qty / sheets])) };
}

/** גיליונות ברירת מחדל כשלא מתחלק: הכמות־למקום הנפוצה ביותר (השורות האחרות יסומנו) */
export function baselineSheets(types: { qty: number; slots: number }[]): number {
  const per = types.filter((t) => t.slots > 0 && t.qty > 0).map((t) => Math.floor(t.qty / t.slots));
  if (!per.length) return 0;
  const count = new Map<number, number>();
  for (const v of per) count.set(v, (count.get(v) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
}

/** חישוב הפריסה והבדיקות. לא משנה כלום — רק מתאר. */
export function evaluatePlan(input: PlanInput): PlanResult {
  const slots = Math.max(0, Math.floor(input.slots || 0));
  const empty = Math.max(0, Math.floor(input.empty || 0));
  if (sameItemPlan(input.types)) return evaluateSameItem(input, slots);
  const active = input.types.filter((t) => !t.excluded);
  const sheets = input.sheets > 0 ? Math.floor(input.sheets) : baselineSheets(active);
  const blocks: string[] = [];
  if (!slots) blocks.push("כמה מקומות יש בגיליון? בלי מספר מקומות אין הצבה ואין שחרור");
  if (active.length < 2) blocks.push("בגיליון מאוחד צריכים להיות לפחות שני סוגים");
  if (active.some((t) => !Number.isInteger(t.slots) || t.slots < 1)) blocks.push("לכל סוג בגיליון צריך מספר מקומות שלם (לפחות 1)");
  const rows: PlanRow[] = input.types.map((t) => {
    if (t.excluded) return { ...t, produced: 0, leftover: 0, excess: 0, needsDecision: false };
    const produced = sheets * t.slots;
    const leftover = Math.max(0, t.qty - produced);
    const excess = Math.max(0, produced - t.qty);
    const accepted = (leftover > 0 && t.decision === "leftover") || (excess > 0 && (t.decision === "excess" || t.decision === "extra"));
    return { ...t, produced, leftover, excess, needsDecision: (leftover > 0 || excess > 0) && !accepted };
  });
  const occupied = active.reduce((n, t) => n + t.slots, 0) + empty;
  if (slots && occupied > slots) {
    blocks.push(`התפוסה ${occupied} מקומות — מעל ${slots} המקומות בגיליון. מורידים מקום מסוג, מוציאים סוג או מקום ריק`);
  }
  const unassigned = slots ? Math.max(0, slots - occupied) : 0;
  if (unassigned) blocks.push(`${unassigned} מקומות לא הוקצו. מסמנים אותם כריקים או נותנים אותם לסוג`);
  const pending = rows.filter((r) => r.needsDecision);
  for (const r of pending) {
    blocks.push(
      r.leftover
        ? `${r.label}: ${fmt(r.qty)} לא מתחלק ב־${fmt(sheets)} גיליונות — יתרה ${fmt(r.leftover)}. צריך להחליט`
        : `${r.label}: ייוצרו ${fmt(r.produced)} מול ${fmt(r.qty)} שהוזמנו — עודף ${fmt(r.excess)}. צריך להחליט`,
    );
  }
  if (slots && !sheets) blocks.push("חסרה כמות כדי לחשב גיליונות");
  const layout: PlanResult["layout"] = [];
  for (const t of active) for (let i = 0; i < t.slots; i++) layout.push({ slot: layout.length + 1, typeId: t.id, label: t.label, qty: sheets });
  for (let i = 0; i < empty; i++) layout.push({ slot: layout.length + 1, typeId: "", label: "ריק", qty: 0 });
  return { slots, sheets, empty, occupied, unassigned, rows, blocks, layout, ready: blocks.length === 0, sameItem: false, item: "", due: "" };
}

/** פתיחת תכנון: שואלים מקומות; אם מתחלק — מציבים אוטומטית; אחרת מקום אחד לכל סוג וגיליונות לפי הרוב */
export function startPlan(slots: number, types: { id: string; label: string; qty: number; item?: string; role?: string; due?: string }[]): PlanInput {
  // פריט זהה: אין מקומות לפקע; הגיליונות מחושבים מסה״כ הכמות (sheets 0 = לחשב)
  if (sameItemPlan(types.map((t) => ({ ...t, slots: 0 })))) return { slots, sheets: 0, empty: 0, types: byDue(types).map((t) => ({ ...t, slots: 0 })) };
  const auto = autoPlace(slots, types);
  if (auto) return { slots, sheets: auto.sheets, empty: 0, types: types.map((t) => ({ ...t, slots: auto.slots[t.id]! })) };
  const base = types.map((t) => ({ ...t, slots: 1 }));
  return { slots, sheets: baselineSheets(base), empty: 0, types: base };
}

/** החלטה על שורה חריגה, ואז חישוב מחדש */
export function decide(plan: PlanInput, typeId: string, choice: "extra" | "empty" | "exclude" | "leftover" | "excess"): PlanInput {
  if (choice === "empty") return { ...plan, empty: plan.empty + 1 };
  return {
    ...plan,
    types: plan.types.map((t) => {
      if (t.id !== typeId) return t;
      if (choice === "extra") return { ...t, slots: t.slots + 1, decision: "extra" };
      if (choice === "exclude") return { ...t, excluded: true, decision: "exclude" };
      return { ...t, decision: choice };
    }),
  };
}
