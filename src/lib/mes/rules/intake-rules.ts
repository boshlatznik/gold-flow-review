/**
 * כללים מתיקונים של המשרד (קליטה שלומדת, שלב B; docs/specs/intake-learning-build.md סעיף 4). טהור: בלי מסד ובלי מודל.
 *
 * תיקון אחד של שדה בהזמנה שנשמרה ממסמך הוא כבר כלל בניסיון (trial) ללקוח ולפורמט הזה: ההזמנה הבאה מגיעה איתו, מסומנת.
 * ארבעה סוגים, דטרמיניסטיים בלבד:
 * • constant — הקורא השאיר ריק והמשרד מילא: הערך הזה נכנס כשהשדה ריק.
 * • map — נקרא X ונשמר Y: כשנקרא שוב X, נכנס Y.
 * • source — מה שנשמר הוא מה שהקורא שם בשדה אחר: הערך נלקח משם.
 * • date-offset — התאריך שנשמר הוא התאריך שנקרא ועוד מספר קבוע של ימי עבודה; רק מהפעם השנייה באותו הפרש (תאריך אחד לא מוכיח כלום).
 *
 * גבולות שלא זזים (סעיף 2 במפרט): רשימת השדות סגורה כאן. כמות, מחיר, מטבע, לקוח, ח.פ. ומק״ט לא נקבעים על ידי כלל לעולם.
 * שום דבר לא בשקט: כל שדה שכלל קבע נרשם על הקריאה (learned) עם מה שנקרא במקור.
 * השמירה, המצבים והיומן: mail/intake-rules.server.ts.
 */
import type { PulledOrder } from "@/lib/mes/po-read";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { headerDue } from "@/lib/mes/rules/intake-dates";

export type RuleKind = "constant" | "map" | "source" | "date-offset";
export type RuleState = "trial" | "on" | "off" | "proposed" | "rejected";
export type RulesMode = "off" | "shadow" | "on";

/** השדות שכלל רשאי לקבוע, ואילו סוגים בכל אחד. רשימה סגורה: שדה שאינו כאן לא מקבל כלל */
export const RULE_FIELDS = {
  orderNo: ["source"],
  customerPo: ["source", "constant", "map"],
  reference: ["source", "constant", "map"],
  dueDate: ["date-offset"],
} as const satisfies Record<string, readonly RuleKind[]>;
export type RuleField = keyof typeof RULE_FIELDS;
/** לעולם לא על ידי כלל (נבדק בבדיקה, ובשרת לפני כל כתיבה) */
export const NEVER_BY_RULE = ["qty", "unitPrice", "currency", "customer", "taxId", "itemCode"] as const;

export const isRuleField = (field: string): field is RuleField => Object.prototype.hasOwnProperty.call(RULE_FIELDS, field);
export function ruleAllowed(field: string, kind: string): boolean {
  return isRuleField(field) && (RULE_FIELDS[field] as readonly string[]).includes(kind);
}

export type IntakeRule = {
  id: string;
  customer: string;
  formatKey: string;
  field: string;
  kind: RuleKind;
  pattern: string;
  value: string;
  state: RuleState;
  hits: number;
  misses: number;
  pinned: boolean;
};

export type LearnedMark = {
  ruleId: string;
  field: RuleField;
  kind: RuleKind;
  /** trial — "נלמד מההזמנה הקודמת" (סימון חזק); on — "לפי כלל" (שקט) */
  state: "trial" | "on";
  /** מה שהקורא נתן לפני הכלל */
  read: string;
  /** מה שהכלל שם (במצב צל: מה שהיה שם) */
  value: string;
  shadow?: boolean;
};

const text = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (ymd: string) => new Date(`${ymd}T12:00:00`);
const ymdOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** הערך של שדה בקריאה, כמו שיומן המקור של כל שדה רואה אותו */
export function readValue(order: PulledOrder, field: RuleField): string {
  if (field === "dueDate") return headerDue(order);
  return text(order[field]);
}

function setValue(order: PulledOrder, field: RuleField, value: string): PulledOrder {
  if (field !== "dueDate") return { ...order, [field]: value };
  // התאריך שבראש המסמך, והשורות שנשענו עליו
  const head = headerDue(order);
  return { ...order, dueDate: value, lines: order.lines.map((l) => (head && text(l.due).slice(0, 10) === head ? { ...l, due: value } : l)) };
}

/** n ימי עבודה מהתאריך (גם אחורה). "" — תאריך לא תקין */
export function shiftWorkdays(from: string, n: number): string {
  if (!YMD.test(from) || !Number.isInteger(n)) return "";
  const d = dayOf(from);
  const step = n < 0 ? -1 : 1;
  for (let left = Math.abs(n); left > 0; ) {
    d.setDate(d.getDate() + step);
    if (isBusinessDay(d)) left -= 1;
  }
  return ymdOf(d);
}

/** כמה ימי עבודה מ־from עד to. null — לא תאריכים, אותו יום, רחוק מדי (מעל 60), או ש־to אינו יום עבודה (אין הפרש שמחזיר אותו) */
export function workdayOffset(from: string, to: string): number | null {
  if (!YMD.test(from) || !YMD.test(to) || from === to) return null;
  const step = to > from ? 1 : -1;
  const d = dayOf(from);
  let n = 0;
  for (let guard = 0; guard < 120 && ymdOf(d) !== to; guard++) {
    d.setDate(d.getDate() + step);
    if (isBusinessDay(d)) n += step;
  }
  if (ymdOf(d) !== to || n === 0 || Math.abs(n) > 60) return null;
  return shiftWorkdays(from, n) === to ? n : null;
}

export type RuleShape = { field: RuleField; kind: RuleKind; pattern: string; value: string };

/**
 * הכלל שתיקון אחד נותן. read — הקריאה המקורית (לפני כללים); field / saved — השדה ומה שנשמר בו.
 * null — אין כלל: שדה שאינו ברשימה, לא תוקן, נמחק (נשמר ריק), או שהסוג לא מותר בשדה.
 */
export function ruleFromCorrection(read: PulledOrder, field: string, savedValue: string): RuleShape | null {
  if (!isRuleField(field)) return null;
  const was = readValue(read, field);
  const saved = text(savedValue);
  if (!saved || saved === was) return null;
  const pick = (kind: RuleKind, pattern: string, value: string): RuleShape | null => (ruleAllowed(field, kind) ? { field, kind, pattern, value } : null);
  if (field === "dueDate") {
    const n = was ? workdayOffset(was, saved.slice(0, 10)) : null;
    return n === null ? null : pick("date-offset", "", String(n));
  }
  // מה שנשמר הוא מה שהקורא שם בשדה אחר
  const from = (["orderNo", "customerPo", "reference"] as const).find((other) => other !== field && readValue(read, other) === saved);
  if (from) return pick("source", from, "");
  return was ? pick("map", was, saved) : pick("constant", "", saved);
}

/** מה שהכלל שם בשדה של הקריאה הזו. null — הכלל לא חל כאן (או שהשדה כבר כך) */
export function ruleValue(order: PulledOrder, rule: Pick<IntakeRule, "field" | "kind" | "pattern" | "value">): string | null {
  if (!ruleAllowed(rule.field, rule.kind)) return null;
  const field = rule.field as RuleField;
  const now = readValue(order, field);
  let next = "";
  if (rule.kind === "constant") next = now ? "" : text(rule.value);
  else if (rule.kind === "map") next = now && now === text(rule.pattern) ? text(rule.value) : "";
  else if (rule.kind === "source") next = isRuleField(rule.pattern) && rule.pattern !== "dueDate" ? readValue(order, rule.pattern) : "";
  else if (rule.kind === "date-offset") next = now ? shiftWorkdays(now, Number(rule.value)) : "";
  return next && next !== now ? next : null;
}

/** המפתח של כלל: אחד לכל לקוח + פורמט + שדה (ובמיפוי: גם לערך שנקרא) */
export const ruleKey = (r: Pick<IntakeRule, "field" | "kind" | "pattern">) => `${r.field}|${r.kind === "map" ? text(r.pattern) : ""}`;
export const sameRule = (a: Pick<IntakeRule, "field" | "kind" | "pattern" | "value">, b: Pick<IntakeRule, "field" | "kind" | "pattern" | "value">) =>
  a.field === b.field && a.kind === b.kind && text(a.pattern) === text(b.pattern) && text(a.value) === text(b.value);

/**
 * הכללים על הקריאה, אחרי הקריאה ולפני שההצעה נכתבת. רק כללים במצב trial / on של אותו לקוח ואותו פורמט; מבוסס קודם לניסיון, אחד לשדה.
 * shadow — רק רושם מה היה משתנה (learned עם shadow), והקריאה נשארת כמו שהיא. כל שדה שנקבע נרשם ב־learned עם מה שנקרא במקור.
 */
export function applyRules(order: PulledOrder, rules: IntakeRule[], opts: { shadow?: boolean } = {}): PulledOrder {
  const customer = text(order.customer);
  const formatKey = order.readBy?.formatKey ?? "";
  const mine = rules
    .filter((r) => (r.state === "trial" || r.state === "on") && customer && text(r.customer) === customer && r.formatKey === formatKey && ruleAllowed(r.field, r.kind))
    .sort((a, b) => Number(b.state === "on") - Number(a.state === "on"));
  let out = order;
  const marks: LearnedMark[] = [];
  const done = new Set<string>();
  for (const rule of mine) {
    if (done.has(rule.field)) continue;
    // כל כלל רואה את הקריאה המקורית: כלל אחד לא נשען על מה שכלל אחר שם
    const value = ruleValue(order, rule);
    if (value === null) continue;
    const field = rule.field as RuleField;
    done.add(field);
    marks.push({ ruleId: rule.id, field, kind: rule.kind, state: rule.state === "on" ? "on" : "trial", read: readValue(order, field), value, ...(opts.shadow ? { shadow: true } : {}) });
    if (!opts.shadow) out = setValue(out, field, value);
  }
  if (!marks.length) return order;
  return { ...out, learned: marks };
}

/** הקריאה כמו שהקורא נתן אותה, לפני הכללים (ללמידה: תיקון נמדד מול מה שנקרא, לא מול מה שכלל שם) */
export function withoutRules(order: PulledOrder): PulledOrder {
  let out = order;
  for (const m of order.learned ?? []) if (!m.shadow && isRuleField(m.field)) out = setValue(out, m.field, m.read);
  return out;
}

/** שורת ראש אחת ביומן של הזמנה קודמת: מה נקרא, מה נשמר, והתוצאה */
export type PastField = { outcome: string; read: string; saved: string };
export type PastOrder = Record<string, PastField | undefined>;

/**
 * בדיקה לאחור לפני שכלל נוצר: על הקריאות השמורות של אותו לקוח ופורמט (שורות הראש ביומן), כמה מהן הכלל היה מקלקל —
 * שדה שהיה נכון (הקורא צדק, או שנשאר ריק) והכלל היה משנה. 0 — מותר ליצור.
 */
export function replayBreaks(rule: RuleShape, past: PastOrder[]): number {
  let breaks = 0;
  for (const order of past) {
    const t = order[rule.field];
    if (!t) continue;
    const right = t.outcome === "same" || t.outcome === "empty";
    let would = "";
    if (rule.kind === "constant") would = t.read ? "" : rule.value;
    else if (rule.kind === "map") would = t.read === rule.pattern ? rule.value : "";
    else if (rule.kind === "source") would = order[rule.pattern]?.read ?? "";
    else if (rule.kind === "date-offset") would = t.read ? shiftWorkdays(t.read, Number(rule.value)) : "";
    if (!would || would === t.read) continue;
    // הכלל היה משנה שדה שהיה נכון. תיקון קודם של המשרד לערך אחר אינו שבירה: התיקון החדש מחליף אותו (ניחוש שגוי עולה הזמנה אחת)
    if (right) breaks += 1;
  }
  return breaks;
}
