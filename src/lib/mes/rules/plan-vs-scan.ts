/**
 * DISPATCH-V2 (the owner 1.12, דרך ה־CTO): משבצים כמות, המשטחים נקבעים בסריקת ההעמסה.
 * - חלק מתוכנן אומר "N משטחים" (plan_pallets) או "N יחידות" (plan_qty) של פקע, למשאית ביום. לא מספרי משטחים.
 * - בהעמסה כל משטח של הפקע שנסרק על המשאית (pallet_loads) נספר, יהיה המספר שלו אשר יהיה.
 * - מתוכנן מול נסרק: פחות או יותר = אזהרה, אף פעם לא חסימה.
 * טהור: לשרת, למסכים ולבדיקות.
 */

export const MAX_PLAN_PALLETS = 999;
export const MAX_PLAN_QTY = 10_000_000;

export type PlanQty = { planPallets: number | null; planQty: number | null };

/** קלט של כמות מתוכננת: מספר שלם חיובי, או ריק. יחידות קודמות למשטחים כשנשלחו שניהם (אחד בלבד נשמר) */
export function readPlanQty(pallets: unknown, qty: unknown): PlanQty | { error: string } {
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  const p = num(pallets);
  const q = num(qty);
  for (const [v, max] of [[p, MAX_PLAN_PALLETS], [q, MAX_PLAN_QTY]] as const) {
    if (v !== null && (!Number.isInteger(v) || v <= 0 || v > max)) return { error: "כמות מתוכננת: מספר שלם חיובי" };
  }
  if (q !== null) return { planPallets: null, planQty: q };
  return { planPallets: p, planQty: null };
}


/**
 * כמה משטחים החלק תופס במשאית (קיבולת, סדר, מסך): הכמות שתוכננה, אחרת המשטחים שנבחרו, אחרת מה שבממתין.
 * חלק לפי יחידות: לפי התכולה הממוצעת של משטח בממתין (לפחות 1). עוד אין משטחים (בייצור) — 1.
 */
export function plannedPallets(p: PlanQty & { woIds: string[]; waiting: number; perPallet?: number }): number {
  if (p.planPallets !== null) return p.planPallets;
  if (p.planQty !== null) return p.perPallet && p.perPallet > 0 ? Math.max(1, Math.ceil(p.planQty / p.perPallet)) : 1;
  return p.woIds.length || p.waiting;
}

/**
 * מוכנות של חלק (תכנון "הזמנה אחת, שני יעדים", the owner 4.12 דרך ה־CTO): "X מוכנים · Y עדיין בייצור". הכלל האחד ללוח, ל־/m/warehouse
 * ולבעלים. המוכנים = משטחי ההזמנה בממתין למשלוח (בלי תעודה ובלי טיוטה), מחולקים בין חלקי ההזמנה:
 *   1. חלק שנבחרו לו משטחים (wo_ids): המשטחים שלו שבממתין;
 *   2. חלק לפי כמות (plan_pallets / plan_qty), לפי יום ואז מספר חלק: עד המתוכנן, ממה שנשאר;
 *   3. חלק "כל השאר" (בלי בחירה ובלי כמות): מה שנשאר. אין לו מתוכנן משלו, ולכן אין לו "עדיין בייצור".
 * עדיין בייצור = המתוכנן פחות המוכנים. קריאה בלבד: השריון לא משתנה.
 */
export type ReadyPart = PlanQty & { part: number; day?: string; woIds: string[] };
export type Readiness = { planned: number; ready: number; inProduction: number };
export function partsReadiness(parts: ReadyPart[], waiting: string[], perPallet?: number): Map<number, Readiness> {
  const out = new Map<number, Readiness>();
  const pool = new Set(waiting);
  for (const p of parts.filter((x) => x.woIds.length)) {
    const ready = p.woIds.filter((w) => pool.has(w)).length;
    out.set(p.part, { planned: p.woIds.length, ready, inProduction: Math.max(0, p.woIds.length - ready) });
  }
  for (const p of parts) for (const w of p.woIds) pool.delete(w);
  let left = pool.size;
  const byDay = (a: ReadyPart, b: ReadyPart) => (a.day ?? "").localeCompare(b.day ?? "") || a.part - b.part;
  for (const p of parts.filter((x) => !x.woIds.length && (x.planPallets !== null || x.planQty !== null)).sort(byDay)) {
    const planned = plannedPallets({ ...p, woIds: [], waiting: 0, perPallet });
    const ready = Math.min(planned, left);
    left -= ready;
    out.set(p.part, { planned, ready, inProduction: planned - ready });
  }
  for (const p of parts.filter((x) => !x.woIds.length && x.planPallets === null && x.planQty === null).sort(byDay)) {
    out.set(p.part, { planned: left, ready: left, inProduction: 0 });
    left = 0;
  }
  return out;
}

/** הטקסט של המוכנות, כמפתח t() ומשתנים: "X מוכנים · Y עדיין בייצור", "X מוכנים", או "בייצור" כשאין עוד משטח */
export function readinessText(r: Pick<Readiness, "ready" | "inProduction">): { key: "rd.split" | "rd.ready" | "rd.none"; vars: { ready: number; left: number } } {
  const vars = { ready: r.ready, left: r.inProduction };
  if (r.inProduction > 0) return { key: "rd.split", vars };
  return { key: r.ready > 0 ? "rd.ready" : "rd.none", vars };
}

export type PlannedLine = PlanQty & { orderId: string; part: number; deviceId: string; woIds: string[]; waiting: number; ready?: Readiness };
/** משטח שנסרק על משאית ביום (pallet_loads), עם ההזמנה שלו והתכולה שלו */
export type LoadedPallet = { woId: string; woNo: string; orderId: string; deviceId: string; qty: number };
export type PlanScanState = "ok" | "under" | "over" | "none";
export type PlanScanRow = {
  deviceId: string;
  orderId: string;
  /** "pallets" או "qty": במה נמדד המתוכנן */
  unit: "pallets" | "qty";
  planned: number;
  scanned: number;
  scannedPallets: number;
  scannedQty: number;
  pallets: string[];
  state: PlanScanState;
  /** מוכנות (partsReadiness), במשטחים: כמה מוכנים בממתין, כמה עדיין בייצור. בלי נתון — 0 / 0 */
  ready: number;
  inProduction: number;
};

/**
 * מתוכנן מול נסרק, לכל משאית והזמנה. כמה חלקים של אותה הזמנה על אותה משאית מתחברים.
 * none = עוד לא נסרק דבר; under / over = אזהרה בלבד.
 */
export function planVsScan(parts: PlannedLine[], loads: LoadedPallet[]): PlanScanRow[] {
  const rows = new Map<string, PlanScanRow>();
  for (const p of parts) {
    const key = `${p.deviceId}|${p.orderId}`;
    const unit = p.planQty !== null ? "qty" : "pallets";
    const planned = unit === "qty" ? p.planQty! : plannedPallets(p);
    const cur = rows.get(key);
    if (cur) {
      // הזמנה אחת, שתי יחידות מידה: נמדד במשטחים (המכנה המשותף)
      if (cur.unit !== unit) {
        cur.unit = "pallets";
        cur.planned = parts.filter((x) => x.deviceId === p.deviceId && x.orderId === p.orderId).reduce((a, x) => a + plannedPallets(x), 0);
      } else cur.planned += planned;
      cur.ready += p.ready?.ready ?? 0;
      cur.inProduction += p.ready?.inProduction ?? 0;
      continue;
    }
    rows.set(key, { deviceId: p.deviceId, orderId: p.orderId, unit, planned, scanned: 0, scannedPallets: 0, scannedQty: 0, pallets: [], state: "none", ready: p.ready?.ready ?? 0, inProduction: p.ready?.inProduction ?? 0 });
  }
  for (const l of loads) {
    const row = rows.get(`${l.deviceId}|${l.orderId}`);
    if (!row) continue;
    row.scannedPallets += 1;
    row.scannedQty += Math.max(0, l.qty);
    row.pallets.push(l.woNo);
  }
  for (const r of rows.values()) {
    r.pallets.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    r.scanned = r.unit === "qty" ? r.scannedQty : r.scannedPallets;
    r.state = r.scannedPallets === 0 ? "none" : r.scanned < r.planned ? "under" : r.scanned > r.planned ? "over" : "ok";
  }
  return [...rows.values()].sort((a, b) => a.deviceId.localeCompare(b.deviceId) || a.orderId.localeCompare(b.orderId));
}

/** מה שתוכנן ולא עלה חוזר לממתינות: כמה נשאר אחרי הסריקה (0 כשעלה הכול או יותר) */
export const leftAfterLoad = (r: Pick<PlanScanRow, "planned" | "scanned">) => Math.max(0, r.planned - r.scanned);

/**
 * שריון לפי כמות (the owner 1.12, דרך ה־CTO): N משטחים / יחידות של פקע שמורים למשאית ביום (qty_reservations), במקום תביעה על משטח מסוים.
 * רצוי = כל חלק משובץ לפי כמות, עם משאית, מהיום והלאה. מה שפעיל ולא רצוי (או השתנה) משתחרר; מה שחסר נכתב.
 */
export type QtyHold = { part: number; day: string; deviceId: string | null; pallets: number | null; qty: number | null };
export type QtyHoldRow = QtyHold & { id: string };
export function wantedHolds(parts: (PlanQty & { part: number; day: string; deviceId: string | null })[], today: string): QtyHold[] {
  return parts
    .filter((p) => (p.planPallets !== null || p.planQty !== null) && p.deviceId && p.day >= today)
    .map((p) => ({ part: p.part, day: p.day, deviceId: p.deviceId, pallets: p.planPallets, qty: p.planQty }));
}
const sameHold = (a: QtyHold, b: QtyHold) => a.part === b.part && a.day === b.day && (a.deviceId ?? null) === (b.deviceId ?? null) && (a.pallets ?? null) === (b.pallets ?? null) && (a.qty ?? null) === (b.qty ?? null);
/** מה לשחרר (עם הסיבה) ומה לכתוב */
export function holdsDiff(active: QtyHoldRow[], wanted: QtyHold[], today: string): { release: { id: string; reason: string }[]; insert: QtyHold[] } {
  const release = active
    .filter((a) => !wanted.some((w) => sameHold(a, w)))
    .map((a) => ({
      id: a.id,
      reason: a.day < today ? "היום עבר" : wanted.some((w) => w.part === a.part) ? "השיבוץ השתנה" : "החלק יצא מהסידור (הוצא, או נלקח לתעודה)",
    }));
  const insert = wanted.filter((w) => !active.some((a) => sameHold(a, w)));
  return { release, insert };
}
