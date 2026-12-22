/**
 * יומן המקור של כל שדה בהזמנה שנפתחה ממסמך (תוכנית קליטת ההזמנות P3, 18.11.2026): מה הקורא אמר מול מה שנשמר.
 *
 * הבדיקה הידנית של 27 הזמנות מצאה תאריך אספקה שגוי ב־16 מתוך 18, מפרט חסר ב־11, אסמכתה חסרה ב־8, מחיר שגוי ב־3, מק״ט שגוי ב־2.
 * כאן אותה השוואה נעשית לבד בכל שמירה, כדי ששיעור הטעויות לכל לקוח ולכל שדה יחושב מהנתונים.
 *
 * לכל שדה תוצאה אחת:
 * • same — הקורא צדק (מה שנשמר הוא מה שהטופס הציע מהמסמך).
 * • changed — אדם תיקן: שני הערכים נשמרים.
 * • filled — הקורא לא נתן כלום, ואדם הקליד.
 * • empty — הקורא לא נתן כלום, וגם לא הוקלד (בתאריך: נשאר ברירת המחדל של המערכת).
 *
 * תאריך האספקה מושווה למה שהטופס מציע מהמסמך (documentDue): תאריך במסמך שכבר עבר והוחלף לבד אינו תיקון של אדם.
 * שורות: לפי מק״ט, אחר כך לפי תיאור, כמות, ולבסוף לפי הסדר. שורה מאוחדת (הדפסה + גימור, D2) מושווית לסכום השורות שלה במסמך.
 * טהור — בלי מסד. השמירה והסיכום: order-audit.server.ts.
 */
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { documentDue, israelToday } from "@/lib/mes/rules/business-days";
import { headerDue } from "@/lib/mes/rules/intake-dates";
import { PO_SPEC_KEYS } from "@/lib/mes/rules/po-spec";

export type AuditOutcome = "same" | "changed" | "filled" | "empty";

export type AuditRow = {
  /** 0 — ראש ההזמנה; 1… — השורה שנשמרה (לפי הסדר בהזמנה) */
  lineNo: number;
  field: string;
  outcome: AuditOutcome;
  read: string;
  saved: string;
};

/** מה שנשמר, כפי ש־openPurchaseOrder מקבל אותו (אחרי ניקוי הקלט) */
export type SavedOrder = {
  customer: string;
  taxId: string;
  orderNo: string;
  due: string;
  spec: Record<string, string | undefined>;
  lines: {
    itemCode: string;
    description: string;
    qty: number;
    unitPrice: string;
    due: string;
    requested: string;
    customerPo: string;
    mergedFrom: string;
    spec: Record<string, string | undefined>;
    /** the line's details (פרטים) as saved; missing on callers from before INTAKE-E — then the line's details are not compared */
    details?: string;
  }[];
};

/** שדות הראש והשורה ביומן, בסדר ההצגה */
export const AUDIT_HEAD_FIELDS = ["customer", "taxId", "orderNo", "customerPo", "reference", "requestedDate", "dueDate", "deliveryPlace", "notes"] as const;
export const AUDIT_LINE_FIELDS = ["line", "itemCode", "description", "qty", "unitPrice", "due", "customerPo", "spec", "details"] as const;

/**
 * The delivery place, as one value (INTAKE-E step 2: what the draft said vs what the office opened). Name, address and city of the
 * ship-to. The saved address counts only when the document gave one: the form fills the customer's own address into `shipAddress`
 * when there is no ship-to, and that is not a correction of the read.
 */
export function placeOf(p: { name?: string; address?: string; city?: string }): string {
  return [p.name, p.address, p.city].map(text).filter(Boolean).join(" · ");
}

const text = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const codeKey = (v: unknown) => text(v).toLowerCase().replace(/\s+/g, "");
/** מק״ט כמו שנקרא; "—" (אין מק״ט במסמך) הוא ריק */
const codeOf = (v: unknown) => (text(v) === "—" ? "" : text(v));
const numberOf = (v: unknown) => {
  const n = Number(String(v ?? "").replace(/[,\s]/g, ""));
  return Number.isFinite(n) ? n : NaN;
};
const sameNumber = (a: unknown, b: unknown) => {
  const x = numberOf(a);
  const y = numberOf(b);
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(x), Math.abs(y));
};
const cut = (v: string) => v.slice(0, 300);

function outcomeOf(read: string, saved: string, equal: boolean): AuditOutcome {
  if (!read && !saved) return "empty";
  if (!read) return "filled";
  return equal ? "same" : "changed";
}

function row(lineNo: number, field: string, read: string, saved: string, equal = read === saved): AuditRow {
  return { lineNo, field, outcome: outcomeOf(read, saved, equal), read: cut(read), saved: cut(saved) };
}

/**
 * תאריך: מול מה שהטופס הציע. בלי תאריך במסמך — ברירת המחדל שנשארה היא "empty", תאריך אחר הוא "filled".
 * days — הימים שבהם הטופס יכול היה להציע (מיום הקריאה עד יום השמירה): טיוטה שנשמרה אחרי כמה ימים עדיין נושאת את ההצעה של יום הקריאה.
 */
function dueRow(lineNo: number, field: string, lineDue: string, head: string, saved: string, days: Date[]): AuditRow {
  const proposals = days.map((day) => documentDue(lineDue, head, day));
  const read = proposals[0]!.documentDate;
  const kept = proposals.some((p) => p.due === saved);
  const outcome: AuditOutcome = read ? (kept ? "same" : "changed") : saved && !kept ? "filled" : "empty";
  return { lineNo, field, outcome, read, saved };
}

/** המפרט של שורה: תוצאה אחת לכל המפתחות. תיקון גובר על מילוי, מילוי על "צדק" */
function specRow(lineNo: number, read: Record<string, string | undefined> | undefined, saved: Record<string, string | undefined>): AuditRow {
  const changed: string[] = [];
  const filled: string[] = [];
  const kept: string[] = [];
  for (const key of PO_SPEC_KEYS) {
    const r = text(read?.[key]);
    const s = text(saved[key]);
    if (!r && !s) continue;
    if (!r) filled.push(`${key}: ${s}`);
    else if (r === s) kept.push(`${key}: ${r}`);
    else changed.push(`${key}: ${r} → ${s || "—"}`);
  }
  const outcome: AuditOutcome = changed.length ? "changed" : filled.length ? "filled" : kept.length ? "same" : "empty";
  return { lineNo, field: "spec", outcome, read: cut(kept.concat(changed.map((c) => c.split(" → ")[0]!)).join(" · ")), saved: cut([...changed, ...filled].join(" · ")) };
}

/** השורות שבמסמך של שורה שנשמרה: לפי מק״ט (כל השורות שלו כשהשורה מאוחדת), אחרת הבאה בתור */
function matchLines(read: PulledLine[], saved: SavedOrder["lines"]): { groups: PulledLine[][]; unused: PulledLine[] } {
  const free = read.map((line, index) => ({ line, index, used: false }));
  const groups: PulledLine[][] = saved.map(() => []);
  saved.forEach((s, i) => {
    const key = codeKey(s.itemCode);
    if (!key || key === "—") return;
    const same = free.filter((f) => !f.used && codeKey(f.line.itemCode) === key);
    const take = s.mergedFrom ? same : same.slice(0, 1);
    for (const f of take) f.used = true;
    groups[i] = take.map((f) => f.line);
  });
  // בלי מק״ט תואם (המק״ט תוקן, או שבמסמך לא היה): אותו תיאור, אחר כך אותה כמות, ורק אז הבאה בתור
  const rest = (pick: (f: (typeof free)[number], s: SavedOrder["lines"][number]) => boolean) =>
    saved.forEach((s, i) => {
      if (groups[i]!.length) return;
      const next = free.find((f) => !f.used && pick(f, s));
      if (!next) return;
      next.used = true;
      groups[i] = [next.line];
    });
  rest((f, s) => Boolean(text(s.description)) && text(f.line.description) === text(s.description));
  rest((f, s) => sameNumber(f.line.qty, s.qty));
  rest(() => true);
  return { groups, unused: free.filter((f) => !f.used).map((f) => f.line) };
}

/** הימים מיום הקריאה עד היום (עד 45), לפי לוח ישראל */
export function daysSince(readAt: Date | null, today: Date = israelToday()): Date[] {
  const out: Date[] = [today];
  if (!readAt) return out;
  const start = new Date(readAt.getFullYear(), readAt.getMonth(), readAt.getDate());
  for (let d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1), n = 0; d >= start && n < 45; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1), n++) out.push(d);
  return out;
}

/**
 * ההשוואה: מה שהקורא נתן (ההזמנה שנקראה מהמסמך) מול מה שנשמר. days — הימים שבהם הטופס יכול היה להציע את התאריכים (daysSince).
 */
export function auditFields(read: PulledOrder, saved: SavedOrder, days: Date[] = [israelToday()]): AuditRow[] {
  const out: AuditRow[] = [];
  const today = days.length ? days : [israelToday()];
  const head = headerDue(read);
  out.push(row(0, "customer", text(read.customer), text(saved.customer)));
  out.push(row(0, "taxId", digits(read.taxId), digits(saved.taxId)));
  out.push(row(0, "orderNo", text(read.orderNo), text(saved.orderNo), codeKey(read.orderNo) === codeKey(saved.orderNo)));
  out.push(row(0, "customerPo", text(read.customerPo), text(saved.spec.customerPo)));
  out.push(row(0, "reference", text(read.reference), text(saved.spec.reference)));
  out.push(row(0, "requestedDate", head, text(saved.spec.requestedDate)));
  out.push(dueRow(0, "dueDate", "", head, saved.due, today));
  // INTAKE-E step 2: the delivery place and the order's notes, so a draft's every head field is measured
  const readPlace = placeOf({ name: read.shipToName, address: read.shipToAddress, city: read.shipToCity });
  const savedPlace = placeOf({ name: saved.spec.shipToName, address: text(read.shipToAddress) ? saved.spec.shipAddress : "", city: saved.spec.shipToCity });
  out.push(row(0, "deliveryPlace", readPlace, savedPlace, codeKey(readPlace) === codeKey(savedPlace)));
  out.push(row(0, "notes", text(read.notes), text(saved.spec.sourceRef), codeKey(read.notes) === codeKey(saved.spec.sourceRef)));

  const { groups, unused } = matchLines(read.lines ?? [], saved.lines);
  saved.lines.forEach((s, i) => {
    const lineNo = i + 1;
    const group = groups[i]!;
    const r = group[0];
    if (!r) {
      // שורה שאדם הוסיף: לא הייתה במסמך שנקרא
      out.push({ lineNo, field: "line", outcome: "filled", read: "", saved: cut(text(s.itemCode) || text(s.description)) });
      return;
    }
    out.push({ lineNo, field: "line", outcome: "same", read: cut(codeOf(r.itemCode) || text(r.description)), saved: cut(text(s.itemCode) || text(s.description)) });
    out.push(row(lineNo, "itemCode", codeOf(r.itemCode), text(s.itemCode), codeKey(r.itemCode) === codeKey(s.itemCode)));
    out.push(row(lineNo, "description", text(r.description), text(s.description)));
    out.push(row(lineNo, "qty", text(r.qty), String(s.qty), sameNumber(r.qty, s.qty)));
    // שורה מאוחדת: המחיר שנשמר הוא סכום השורות במסמך חלקי היחידות
    const total = group.reduce((sum, g) => sum + (numberOf(g.qty) || 0) * (numberOf(g.unitPrice) || 0), 0);
    const merged = s.mergedFrom && group.length > 1 && s.qty > 0 && group.every((g) => text(g.unitPrice));
    const readPrice = merged ? String(Number((total / s.qty).toFixed(6))) : text(r.unitPrice);
    out.push(row(lineNo, "unitPrice", readPrice, text(s.unitPrice), sameNumber(readPrice, s.unitPrice)));
    out.push(dueRow(lineNo, "due", text(r.due).slice(0, 10), head, s.due, today));
    if (text(r.customerPo) || text(s.customerPo)) out.push(row(lineNo, "customerPo", text(r.customerPo), text(s.customerPo)));
    // מה שהוקלד בראש הטופס חל על כל השורות (fillSpec): המפרט של השורה הוא שלה, והחסר מהראש
    const effective: Record<string, string | undefined> = {};
    for (const key of PO_SPEC_KEYS) effective[key] = text(s.spec[key]) || text(saved.spec[key]);
    out.push(specRow(lineNo, r.spec, effective));
    if (s.details !== undefined) out.push(row(lineNo, "details", text(r.details), text(s.details), codeKey(r.details) === codeKey(s.details)));
  });
  // שורות שהיו במסמך ולא נשמרו: אדם הסיר אותן (או שהקורא קרא שורה שאינה פריט)
  for (const gone of unused) out.push({ lineNo: 0, field: "line", outcome: "changed", read: cut(codeOf(gone.itemCode) || text(gone.description)), saved: "" });
  return out;
}

export type FieldTally = { same: number; changed: number; filled: number; empty: number };

export const emptyTally = (): FieldTally => ({ same: 0, changed: 0, filled: 0, empty: 0 });

/** כמה פעמים הקורא צדק, מתוך הפעמים שנתן ערך (same + changed). null — לא נתן ערך אף פעם */
export function rightPct(t: FieldTally): number | null {
  const given = t.same + t.changed;
  return given ? Math.round((t.same / given) * 100) : null;
}
