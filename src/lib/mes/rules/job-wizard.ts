/**
 * אשף פתיחת פקע (רשימת המשימות של הבעלים: "אשף בנייה — פתיחת פקע שלב אחר שלב").
 *
 * אחריות: השלבים, הבדיקה של כל שלב, הכמויות לתצוגה, וסדר הקריאות לשרת. הכלל: האשף יוצר בדיוק מה שהמסלול הקיים
 * יוצר, באותן פונקציות — מסך הפתיחה (advanceOrder: פקע בטיוטה, עם העתקה מפקע קודמת), ומסך השחרור
 * (saveReleaseLine: יח׳ במבלט, חיתוך, גיליונות; saveRoute: התהליך). אין כאן נוסחה שנייה: הגיליונות מ־qtyForPerSheet
 * ו־sheetsToPull, המקומות מ־placesForCut — אותם כללים כמו מסך השחרור והדף הטכני.
 *
 * לא עושה: לא פותח שורת הזמנה (זה מסך ההזמנה), לא משחרר לרצפה (הפקע נשארת בטיוטה במסך השחרור, כמו אחרי
 * "העבר לשחרור"), לא כותב לחשבשבת ולא פותח הזמנת רכש (רק קישור למסך "נייר לפקעות" כשמודול הרכש דלוק).
 */
import { MAX_CUT, CUT_CENTER, SPLIT_CENTER } from "./rework";
import { qtyForPerSheet } from "./release-qty";
import { sheetsToPull } from "./tech-sheet";
import { SHIP_STAGE, type OrderRow } from "@/lib/mes/catalog";
import type { MessageKey } from "@/lib/i18n/he";

export const WIZARD_STEPS = ["line", "spec", "qty", "route", "materials", "review"] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

/** שורת ההזמנה שנבחרה (מתוך listOpenOrders): רק מה שהאשף מציג ומחשב */
export type WizardLine = {
  id: string;
  jobNo: string;
  orderNo: string;
  customer: string;
  itemCode: string;
  description: string;
  lot: string;
  qtyOrdered: number;
  qtyForWo: number;
  grossQty: number;
  perSheet: number;
  dueDate: string;
  jobType: string;
  aux: boolean;
  spec: Partial<Record<WizardSpecKey, string>>;
};

/** שדות המפרט שהאשף מראה בשלב "פריט ומפרט" (מההזמנה, לא נערכים כאן: המפרט שייך להזמנה) */
export const WIZARD_SPEC_KEYS = ["productKind", "dieTool", "die", "material", "gsm", "sheetW", "sheetL", "lengthMm", "widthMm", "heightMm", "colorsFace", "wastePct"] as const;
export type WizardSpecKey = (typeof WIZARD_SPEC_KEYS)[number];

/** פקע קודמת להעתקה (suggestCopyJobs) */
export type WizardSource = { woId: string; jobNo: string; route: string[]; perSheet: number; jobType: string; combo: boolean; why: string };

export type WizardDraft = {
  v: 1;
  step: WizardStep;
  customer: string;
  line: WizardLine | null;
  /** העתקה מפקע קודמת (תהליך ומאפיינים), כמו "העתק בהעברה לשחרור" במסך הפתיחה */
  copy: boolean;
  source: WizardSource | null;
  /** כמות לייצור (יחידות) וברוטו (עם הפחת), כמו בשורת מסך הפתיחה */
  qty: number;
  gross: number;
  /** יח׳ במבלט (בלי חיתוך) וחיתוך הגיליון: המקומות בגיליון = מבלט × חיתוך, כמו במסך השחרור */
  knife: number;
  cut: number;
  jobType: string;
  /** התהליך, בלי ממתין למשלוח (הוא תמיד אחרון) */
  centers: string[];
};

/** שורה ממתינה (listOpenOrders) → מה שהאשף צריך */
export function lineFromRow(r: OrderRow): WizardLine {
  const spec: WizardLine["spec"] = {};
  for (const k of WIZARD_SPEC_KEYS) if (r.spec?.[k]) spec[k] = String(r.spec[k]);
  return {
    id: r.id,
    jobNo: r.jobNo,
    orderNo: r.orderNo,
    customer: r.customer,
    itemCode: r.itemCode,
    description: r.description,
    lot: r.lot,
    qtyOrdered: r.qtyOrdered,
    qtyForWo: r.qtyForWo,
    grossQty: r.grossQty,
    perSheet: r.perSheet,
    dueDate: r.dueDate,
    jobType: r.jobType,
    aux: Boolean(r.aux),
    spec,
  };
}

export const JOB_TYPES = ["רגיל", "דו צדדי"] as const;

export function emptyDraft(): WizardDraft {
  return { v: 1, step: "line", customer: "", line: null, copy: false, source: null, qty: 0, gross: 0, knife: 1, cut: 1, jobType: "רגיל", centers: [] };
}

/** בחירת שורה: הכמויות מתמלאות ממנה, כמו בשורה של מסך הפתיחה (qtyForWo, grossQty, יח׳ במבלט, סוג) */
export function withLine(d: WizardDraft, line: WizardLine): WizardDraft {
  const knife = Math.max(1, Math.round(line.perSheet) || 1);
  return {
    ...d,
    customer: line.customer,
    line,
    copy: false,
    source: null,
    qty: line.qtyForWo,
    gross: Math.max(line.qtyForWo, line.grossQty),
    knife,
    cut: 1,
    jobType: (JOB_TYPES as readonly string[]).includes(line.jobType) ? line.jobType : "רגיל",
    centers: [],
  };
}

/** בחירת פקע קודמת: יח׳ במבלט והתהליך שלה מוצעים (העתקה בשרת כותבת אותם ממילא; האשף שולח את מה שבמסך) */
export function withSource(d: WizardDraft, source: WizardSource | null): WizardDraft {
  if (!source) return { ...d, copy: false, source: null };
  return {
    ...d,
    copy: true,
    source,
    knife: source.perSheet > 0 ? Math.round(source.perSheet) : d.knife,
    centers: source.route.filter((c) => c !== SHIP_STAGE),
  };
}

/** המספרים שהאשף מציג ושולח. כל אחד ממקור אחד */
export type WizardQty = {
  /** מקומות בגיליון (יח׳ במבלט × חיתוך) — saveReleaseLine.perSheet */
  places: number;
  /** כמות בפקע אחרי השחרור: גיליונות כשיש יותר ממקום אחד, אחרת יחידות (qtyForPerSheet, כמו מסך השחרור) */
  releaseQty: number;
  /** גיליונות לשליפה, כולל הפחת (sheetsToPull, כמו הדף הטכני) */
  sheetsGross: number;
  /** אחוז הפחת (ברוטו ÷ נטו − 1), לתצוגה */
  wastePct: number;
  inSheets: boolean;
};

export function wizardQty(d: Pick<WizardDraft, "qty" | "gross" | "knife" | "cut">): WizardQty {
  const knife = Math.max(1, Math.round(d.knife) || 1);
  const cut = Math.max(1, Math.round(d.cut) || 1);
  const places = knife * cut;
  const qty = Math.max(0, d.qty);
  const inSheets = places > 1;
  const releaseQty = inSheets ? qtyForPerSheet({ qty, qtyOrdered: qty, sheetUps: 0 }, String(places), String(qty)) : qty;
  // אותו יחס פחת שהשרת שומר בשמירת השורה (saveReleaseLine): ברוטו ÷ נטו מהפתיחה
  const ratio = qty > 0 && d.gross > qty ? d.gross / qty : 1;
  const releaseGross = Math.max(releaseQty, Math.round(releaseQty * ratio));
  const sheetsGross = qty > 0 ? sheetsToPull({ qty: releaseQty, grossQty: releaseGross, sheetUps: 0, perSheet: places, qtyInSheets: inSheets, sheetCut: cut, cutStepId: null }) : 0;
  const wastePct = qty > 0 ? Math.round(((Math.max(d.gross, qty) - qty) / qty) * 1000) / 10 : 0;
  return { places, releaseQty, sheetsGross, wastePct, inSheets };
}

/** ברוטו מאחוז פחת שהוקלד */
export function grossFromWaste(qty: number, pct: number): number {
  const p = Math.max(0, Number(pct) || 0);
  return Math.max(qty, Math.round(qty * (1 + p / 100)));
}

const MAX_WASTE_PCT = 50;
const MAX_KNIFE = 500;

/** שגיאות של שלב אחד (מפתחות t()). ריק — אפשר להמשיך */
export function stepErrors(step: WizardStep, d: WizardDraft): MessageKey[] {
  const out: MessageKey[] = [];
  if (step === "line") {
    if (!d.customer.trim()) out.push("wiz.err.customer");
    if (!d.line) out.push("wiz.err.line");
    else if (d.line.aux) out.push("wiz.err.aux");
  }
  if (step === "spec") {
    if (d.copy && !d.source) out.push("wiz.err.source");
  }
  if (step === "qty") {
    if (!Number.isInteger(d.qty) || d.qty <= 0) out.push("wiz.err.qty");
    if (!Number.isInteger(d.gross) || d.gross < d.qty) out.push("wiz.err.gross");
    else if (d.qty > 0 && wizardQty(d).wastePct > MAX_WASTE_PCT) out.push("wiz.err.waste");
    if (!Number.isInteger(d.knife) || d.knife < 1 || d.knife > MAX_KNIFE) out.push("wiz.err.knife");
    if (!Number.isInteger(d.cut) || d.cut < 1 || d.cut > MAX_CUT) out.push("wiz.err.cut");
    if (!(JOB_TYPES as readonly string[]).includes(d.jobType)) out.push("wiz.err.jobType");
  }
  if (step === "route") {
    const work = d.centers.filter((c) => c !== SHIP_STAGE);
    if (work.length === 0) out.push("wiz.err.route");
    // אותם תנאים כמו בשחרור לרצפה (releaseWork): מקומות בגיליון בלי שטאנץ, חיתוך בלי גיליוטינה
    if (work.length && wizardQty(d).places > 1 && !work.includes(SPLIT_CENTER)) out.push("wiz.err.routeDie");
    if (work.length && d.cut > 1 && !work.includes(CUT_CENTER)) out.push("wiz.err.routeCut");
  }
  if (step === "review") {
    for (const s of WIZARD_STEPS) if (s !== "review") out.push(...stepErrors(s, d));
  }
  return out;
}

/** השלב הראשון שעוד לא תקין (לא מדלגים קדימה מעליו) */
export function firstInvalid(d: WizardDraft): WizardStep | null {
  for (const s of WIZARD_STEPS) if (s !== "review" && stepErrors(s, d).length) return s;
  return null;
}

/** אפשר לפתוח את השלב: כל השלבים שלפניו תקינים */
export function canReach(d: WizardDraft, step: WizardStep): boolean {
  const idx = WIZARD_STEPS.indexOf(step);
  return WIZARD_STEPS.slice(0, idx).every((s) => stepErrors(s, d).length === 0);
}

export function nextStep(step: WizardStep): WizardStep {
  return WIZARD_STEPS[Math.min(WIZARD_STEPS.length - 1, WIZARD_STEPS.indexOf(step) + 1)]!;
}
export function prevStep(step: WizardStep): WizardStep {
  return WIZARD_STEPS[Math.max(0, WIZARD_STEPS.indexOf(step) - 1)]!;
}

/** הקריאות לשרת, בדיוק הקלט שמסכי הפתיחה והשחרור שולחים */
export type WizardCalls = {
  advance: { orderId: string; qty: number; gross: number; jobType: string; linked: string; sourceWoId: string; sourceQuoteId: string };
  /** saveReleaseLine — רק כשהמקומות או החיתוך שונים ממה שהשורה כבר שומרת (מסך השחרור לא נשמר כשלא נגעו בו) */
  release: { qty: number; perSheet: number; cut: number } | null;
  route: { centers: string[] };
};

export function wizardCalls(d: WizardDraft): WizardCalls {
  if (!d.line) throw new Error("no line");
  const q = wizardQty(d);
  const untouched = !d.copy && q.places === Math.max(1, Math.round(d.line.perSheet) || 1) && d.cut === 1;
  return {
    advance: { orderId: d.line.id, qty: d.qty, gross: d.gross, jobType: d.jobType, linked: "", sourceWoId: d.copy && d.source ? d.source.woId : "", sourceQuoteId: "" },
    release: untouched ? null : { qty: q.releaseQty, perSheet: q.places, cut: Math.max(1, d.cut) },
    route: { centers: [...d.centers.filter((c) => c !== SHIP_STAGE), SHIP_STAGE] },
  };
}

type Res<T> = { ok: true; data: T } | { ok: false; error: string };
export type WizardApi = {
  advanceOrder: (data: WizardCalls["advance"]) => Promise<Res<{ id: string }>>;
  saveReleaseLine: (data: WizardCalls["release"] & { woId: string }) => Promise<Res<boolean>>;
  saveRoute: (data: WizardCalls["route"] & { woId: string }) => Promise<Res<unknown>>;
};

/**
 * פתיחה: הסדר של המשתמש במסכים הקיימים — העבר לשחרור (advanceOrder), שמירת השורה בשחרור, ותהליך.
 * כשל באמצע: הפקע כבר בטיוטה במסך השחרור (כמו אחרי "העבר לשחרור"), והשגיאה אומרת איפה נעצר.
 */
export async function runWizard(api: WizardApi, d: WizardDraft): Promise<Res<{ woId: string; at: "done" | "release" | "route" }>> {
  const errs = stepErrors("review", d);
  if (errs.length) return { ok: false, error: errs[0]! };
  const calls = wizardCalls(d);
  const a = await api.advanceOrder(calls.advance);
  if (!a.ok) return a;
  const woId = a.data.id;
  if (calls.release) {
    const r = await api.saveReleaseLine({ ...calls.release, woId });
    if (!r.ok) return { ok: false, error: r.error };
  }
  const s = await api.saveRoute({ ...calls.route, woId });
  if (!s.ok) return { ok: false, error: s.error };
  return { ok: true, data: { woId, at: "done" } };
}

/** שורה בסקירה: מה, הערך, ומאיפה הוא בא */
export type ReviewRow = { label: MessageKey; value: string; source: MessageKey };

export function reviewRows(d: WizardDraft, fmt: (n: number) => string = (n) => n.toLocaleString("he-IL")): ReviewRow[] {
  if (!d.line) return [];
  const q = wizardQty(d);
  const typed = (changed: boolean, from: MessageKey): MessageKey => (changed ? "wiz.src.typed" : from);
  const fromSource = d.copy && d.source;
  return [
    { label: "wiz.f.customer", value: d.line.customer, source: "wiz.src.order" },
    { label: "wiz.f.job", value: d.line.jobNo, source: "wiz.src.order" },
    { label: "wiz.f.item", value: [d.line.itemCode, d.line.description].filter(Boolean).join(" · "), source: "wiz.src.order" },
    { label: "wiz.f.copy", value: fromSource ? d.source!.jobNo : "—", source: fromSource ? "wiz.src.history" : "wiz.src.none" },
    { label: "wiz.f.qtyOrdered", value: fmt(d.line.qtyOrdered), source: "wiz.src.order" },
    { label: "wiz.f.qty", value: fmt(d.qty), source: typed(d.qty !== d.line.qtyForWo, "wiz.src.order") },
    { label: "wiz.f.gross", value: `${fmt(d.gross)} (${q.wastePct}%)`, source: typed(d.gross !== Math.max(d.line.qtyForWo, d.line.grossQty), "wiz.src.order") },
    { label: "wiz.f.knife", value: fmt(d.knife), source: fromSource && d.knife === Math.round(d.source!.perSheet) ? "wiz.src.history" : typed(d.knife !== Math.max(1, Math.round(d.line.perSheet) || 1), "wiz.src.order") },
    { label: "wiz.f.cut", value: fmt(d.cut), source: typed(d.cut !== 1, "wiz.src.default") },
    { label: "wiz.f.places", value: fmt(q.places), source: "wiz.src.rule" },
    { label: q.inSheets ? "wiz.f.sheets" : "wiz.f.units", value: fmt(q.releaseQty), source: "wiz.src.rule" },
    { label: "wiz.f.sheetsGross", value: fmt(q.sheetsGross), source: "wiz.src.rule" },
    { label: "wiz.f.route", value: String(d.centers.length + 1), source: fromSource && sameList(d.centers, d.source!.route.filter((c) => c !== SHIP_STAGE)) ? "wiz.src.history" : "wiz.src.typed" },
  ];
}

function sameList(a: string[], b: string[]) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** הטיוטה נשמרת בדפדפן (לכל משתמש). מה שנקרא בחזרה נבדק לפני שמשתמשים בו */
export function parseDraft(text: string | null): WizardDraft | null {
  if (!text) return null;
  try {
    const o = JSON.parse(text) as Partial<WizardDraft>;
    if (!o || o.v !== 1 || !(WIZARD_STEPS as readonly string[]).includes(String(o.step))) return null;
    const base = emptyDraft();
    return {
      ...base,
      ...o,
      centers: Array.isArray(o.centers) ? o.centers.filter((c) => typeof c === "string") : [],
      qty: Number(o.qty) || 0,
      gross: Number(o.gross) || 0,
      knife: Number(o.knife) || 1,
      cut: Number(o.cut) || 1,
    } as WizardDraft;
  } catch {
    return null;
  }
}

export const draftKey = (userId: string) => `job-wizard:${userId}`;
