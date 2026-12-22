/**
 * ממתין למשלוח מול חשבשבת (the owner 1.12.2026, דרך ה־CTO: "תשווה מול חשבשבת לפי מספרי ההזמנות בתעודות המשלוח או החשבוניות מה סופק.
 * תעשה בדיקה עמוקה, אם יש ספק תשאל. כל מה שבטוח יצא תסמן כנשלח ותוציא מהתחנה").
 *
 * כאן רק החשבון: לכל פקע שעומדת בתחנת המשלוח — האם חשבשבת מראה שהיא כבר יצאה. אין כאן מסד ואין רשת.
 * חשבשבת נקראת דרך הסוכן בשרת (דוח "יתרה לאספקה", balance: הזמנות הפריט ללקוח, התעודות והחשבוניות שעל השורות שלהן, החזרות),
 * ו־GOLD FLOW נותן את הפקעות בתחנה ואת מה שכבר נרשם אצלו (תעודות M, ומסמכי H שהם העתק של תעודות מחשבשבת).
 *
 * הסיווג:
 * • sure — תעודה / חשבונית בחשבשבת יושבת על ההזמנה של הפקע (על השורה שלה, או על ההזמנה כשיש בה שורה אחת), עוד לא נרשמה כאן,
 *   ומכסה לפחות 90% ממה שעומד בתחנה מאותה שורה (סטייה של כ־10% מקובלת בכמויות). רק אלה נסגרות.
 * • partial — יש תעודה כזו, אבל על פחות.
 * • doubt — התאמה רק לפי לקוח, פריט ותאריך; פקע אחות שנסגרה בלי שום תעודה כאן (אולי התעודה שלה); כמה פקעות וכמה תעודות על
 *   אותה שורה; הפקע לא נמצאה באף הזמנה של הפריט; חשבשבת לא ענתה; או מה שהבעלים אמר לא לגעת בו.
 * • none — אין בחשבשבת אספקה שעוד לא נרשמה.
 */
// רק טיפוסים מ־hash-balance: הקובץ נטען גם במסך ובשרת, ובלי קוד משותף לא נוצרים קבצים נוספים להורדה (test:build)
import type { BalanceOrder, BalanceReport, SupplyRow } from "./hash-balance";

/** כמו codeKey (hash-query.ts) ו־jobLine (hash-balance.ts), בלי לייבא אותם */
const codeKey = (code: string) => code.toLowerCase().replace(/[^a-z0-9א-ת]/g, "");
const jobLine = (no: string): number | null => {
  const m = /^\d+/.exec(no.trim());
  return m ? Number(m[0]) : null;
};

/** פקע שעומדת עכשיו בתחנת המשלוח (שלב ship פעיל, הפקע משוחררת) */
export type ShipJob = {
  woId: string;
  woNo: string;
  legacyNo: string;
  orderId: string;
  /** הכמות שבתחנה: work_orders.qty + boxed_here */
  qty: number;
  itemCode: string;
  customer: string;
  /** מספר הלקוח בחשבשבת (customers.customer_no), ריק כשאין */
  customerKey: string;
  /** הזמנת הלקוח */
  orderNo: string;
  /** orders.job_no */
  jobNo?: string;
};

/** מה ש־GOLD FLOW כבר יודע על הזמנה (orders.id) */
export type OrderFacts = {
  orderId: string;
  /** מספרי תעודות בחשבשבת שכבר נרשמו כאן כמסמך H על ההזמנה */
  recorded: number[];
  /** יש על ההזמנה תעודה חיה כאן (M שהונפקה / יצאה, או H) */
  hasNote: boolean;
  /** כמות בטיוטות על ההזמנה: רק לתצוגה, טיוטה אף פעם לא נחשבת כסופק */
  draftQty?: number;
};

export type ShipClass = "sure" | "partial" | "doubt" | "none";

export type ShipReason =
  | "covered"
  | "less"
  | "excluded"
  | "no-report"
  | "choices"
  | "not-on-order"
  | "unlinked-only"
  | "sibling-closed"
  | "many-to-many"
  | "order-level"
  | "over-shared"
  | "over-delivered"
  | "nothing";

export type ShipDoc = { n: string; q: number; d: string };

export type ShipVerdict = {
  woId: string;
  woNo: string;
  cls: ShipClass;
  reason: ShipReason;
  /** מה שעומד בתחנה מאותה שורה / הזמנה (כל הפקעות בקבוצה) */
  need: number;
  /** מה שיצא בחשבשבת ועוד לא נרשם כאן, על השורה / ההזמנה */
  supplied: number;
  /** התעודות שמכסות את הקבוצה */
  docs: ShipDoc[];
  /** הפקעות שחולקות את אותה אספקה */
  group: string[];
  /** sure: מה שנרשם לפקע הזו כיצא (כל פקע את שלה, והאחרונה בקבוצה את השארית) */
  record: number;
  /** בחשבשבת: מספר ההזמנה וסוגה, כשנמצאה */
  hashOrder: string;
};

/** נכנס ליומן הפקע והתעודה של כל סגירה מהבדיקה הזו */
export const SHIP_RECON_REASON = "התאמת ממתין למשלוח מול חשבשבת (the owner 1.12)";

/** הסף: עד 10% פחות ממה שבתחנה עדיין נחשב "יצא במלואו" */
export const COVER_MIN = 0.9;
/** יותר מזה, כשעל אותה שורה יש עוד פקעות שלא בתחנה: לא ברור של מי התעודה */
export const OVER_SHARED = 1.1;

/** מה שהבעלים אמר לא לגעת בו (CTO 1.12: "Do not touch order א. לקוח יא item 85681") */
/** חוק קשיח (CTO 1.12): לעולם לא sure ולעולם לא נסגר — גם בשרת (api/hash-reconcile.ts) */
export const EXCLUDED_JOB = "190453";
export function excludedJob(j: { customer: string; itemCode: string; woNo?: string; jobNo?: string }): boolean {
  if ([j.woNo, j.jobNo].some((n) => n !== undefined && jobLine(n) === Number(EXCLUDED_JOB))) return true;
  return /לקוח יא/.test(j.customer) && codeKey(j.itemCode).includes("85681");
}

export const pairKey = (j: Pick<ShipJob, "itemCode" | "customerKey">) => `${j.itemCode.trim()}|${j.customerKey.trim()}`;

/** yyyyMMdd מתאריך בכל צורה (2026-11-03 / 2026-11-03T…) */
const ymd8 = (d: string) => d.replace(/\D/g, "").slice(0, 8);

type Row = { s: SupplyRow; net: number };

export function classifyShipJobs(jobs: ShipJob[], reports: Map<string, BalanceReport | null>, facts: OrderFacts[]): ShipVerdict[] {
  const factOf = new Map(facts.map((f) => [f.orderId, f]));
  const shipIds = new Set(jobs.map((j) => j.woId));
  const out = new Map<string, ShipVerdict>();
  const base = (j: ShipJob, cls: ShipClass, reason: ShipReason, extra: Partial<ShipVerdict> = {}): ShipVerdict => ({
    woId: j.woId,
    woNo: j.woNo,
    cls,
    reason,
    need: j.qty,
    supplied: 0,
    docs: [],
    group: [j.woNo],
    record: 0,
    hashOrder: "",
    ...extra,
  });

  for (const j of jobs) {
    if (out.has(j.woId)) continue;
    if (excludedJob(j)) {
      out.set(j.woId, base(j, "doubt", "excluded"));
      continue;
    }
    const report = reports.get(pairKey(j));
    if (!report) {
      out.set(j.woId, base(j, "doubt", "no-report"));
      continue;
    }
    const orders = [report.last, ...report.earlier].filter((o): o is BalanceOrder => Boolean(o));
    const order = orders.find((o) => o.jobs.some((x) => x.woId === j.woId));
    if (!order) {
      out.set(j.woId, base(j, "doubt", report.choices.length ? "choices" : "not-on-order"));
      continue;
    }
    const hashOrder = order.source === "hash" ? order.number : "";
    // כבר נרשם כאן: מסמך H על אחת ההזמנות של הפקעות בהזמנה הזו בחשבשבת
    const recorded = new Set(order.jobs.flatMap((x) => factOf.get(x.orderId)?.recorded ?? []));
    const fresh = order.supply.filter((s) => s.source === "hash" && s.net > 0 && !recorded.has(Number(s.label)));
    const linked = fresh.filter((s) => !s.unlinked && order.source === "hash");
    const unlinked = fresh.filter((s) => s.unlinked || order.source !== "hash");

    // הקבוצה: הפקעות בתחנה שחולקות את האספקה. לפי השורה בהזמנה כשהאספקה יושבת על שורות, אחרת כל ההזמנה
    const lineIds = new Set(order.lines.map((l) => l.id));
    const lineOf = (x: { legacyNo: string; woNo: string }) => {
      const n = jobLine(x.legacyNo || x.woNo);
      return n !== null && lineIds.has(n) ? n : null;
    };
    const myLine = lineOf(j);
    const allOnLines = linked.length > 0 && linked.every((s) => s.onLines.length > 0);
    const byLine = allOnLines && myLine !== null && lineIds.size > 1;
    const inGroup = (x: { legacyNo: string; woNo: string }) => !byLine || lineOf(x) === myLine;
    const groupJobs = jobs.filter((x) => shipIds.has(x.woId) && order.jobs.some((o) => o.woId === x.woId) && inGroup(x)).sort((a, b) => a.woNo.localeCompare(b.woNo));
    const others = order.jobs.filter((x) => !shipIds.has(x.woId) && x.status !== "cancelled" && inGroup(x));
    const need = groupJobs.reduce((n, x) => n + x.qty, 0);
    const rows: Row[] = linked
      .map((s) => ({ s, net: byLine ? s.onLines.filter((l) => l.lineId === myLine).reduce((n, l) => n + l.net, 0) : s.net }))
      .filter((r) => r.net > 0);
    const supplied = rows.reduce((n, r) => n + r.net, 0);
    const docs = rows.map((r) => ({ n: r.s.label, q: r.net, d: ymd8(r.s.date) }));
    const group = groupJobs.map((x) => x.woNo);
    const common = { need, supplied, docs, group, hashOrder };
    const setAll = (v: (x: ShipJob) => ShipVerdict) => {
      for (const x of groupJobs) out.set(x.woId, v(x));
    };

    // ההזמנה כבר סופקה במלואה לפני האספקה החדשה (191598/1, 191599/1): מה שנשאר בתחנה אולי מלאי עודף — ספק
    const orderedQty = order.source === "hash" ? order.lines.reduce((n, l) => n + (byLine && l.id !== myLine ? 0 : l.qty), 0) : order.ordered;
    const freshKeys = new Set(rows.map((r) => r.s.key));
    const accounted = order.supply.filter((s) => !freshKeys.has(s.key) && s.source !== "gold" && (!byLine || s.onLines.some((l) => l.lineId === myLine) || s.onLines.length === 0)).reduce((n, s) => n + s.net, 0)
      + order.supply.filter((s) => s.source === "gold").reduce((n, s) => n + s.net, 0);
    if (orderedQty > 0 && accounted >= orderedQty) {
      setAll((x) => base(x, "doubt", "over-delivered", common));
      continue;
    }
    if (supplied <= 0) {
      setAll((x) => base(x, unlinked.length ? "doubt" : "none", unlinked.length ? "unlinked-only" : "nothing", { ...common, docs: unlinked.map((s) => ({ n: s.label, q: s.net, d: ymd8(s.date) })) }));
      continue;
    }
    // אספקה על ההזמנה, לא על שורה, וההזמנה מחזיקה כמה שורות עם פקעות בתחנה: לא ברור של מי
    if (!byLine && lineIds.size > 1 && new Set(groupJobs.map(lineOf)).size > 1) {
      setAll((x) => base(x, "doubt", "order-level", common));
      continue;
    }
    // פקע אחות שנסגרה כאן בלי שום תעודה: התעודה בחשבשבת אולי שלה
    if (others.some((x) => x.status === "done" && !factOf.get(x.orderId)?.hasNote)) {
      setAll((x) => base(x, "doubt", "sibling-closed", common));
      continue;
    }
    if (groupJobs.length > 1 && rows.length > 1) {
      setAll((x) => base(x, "doubt", "many-to-many", common));
      continue;
    }
    if (supplied < need * COVER_MIN) {
      setAll((x) => base(x, "partial", "less", common));
      continue;
    }
    if (others.length && supplied > need * OVER_SHARED) {
      setAll((x) => base(x, "doubt", "over-shared", common));
      continue;
    }
    // כל פקע את שלה, והאחרונה את השארית (כמו בהתאמה של 1.11: נרשם מה שיצא)
    let left = supplied;
    groupJobs.forEach((x, i) => {
      const record = i === groupJobs.length - 1 ? left : Math.min(x.qty, left);
      left -= record;
      const myDocs = groupJobs.length > 1 ? docs.map((d) => ({ ...d, q: record })) : docs;
      out.set(x.woId, base(x, record > 0 ? "sure" : "partial", record > 0 ? "covered" : "less", { ...common, docs: myDocs, record }));
    });
  }
  return jobs.map((j) => out.get(j.woId)!);
}

/** שורות לקובץ ההתאמה (api/hash-reconcile.ts) — רק sure, עם השמירה: הפקע עדיין בתחנת המשלוח ועם אותה כמות */
export function reconcileRowsOf(jobs: ShipJob[], verdicts: ShipVerdict[]) {
  const jobOf = new Map(jobs.map((j) => [j.woId, j]));
  return verdicts
    .filter((v) => v.cls === "sure" && v.record > 0)
    .map((v) => {
      const j = jobOf.get(v.woId)!;
      return { job: j.woNo, cat: "full" as const, qty: v.record, docs: v.docs, expect: { center: "ship", qty: j.qty } };
    });
}

// ───────────── הבדיקה בקבוצות (the owner 2.12: "Failed to fetch" על 257 פקעות) ─────────────
// במקום ריצה אחת ארוכה: קבוצה לכל לקוח (ולקוח עם הרבה פריטים — כמה קבוצות), הלקוח של המסך מריץ אותן אחת אחרי השנייה,
// וקבוצה שנכשלה לא מפילה את האחרות ונשארת לניסיון חוזר.

/** כמה פריטים (שאלות לסוכן) לכל היותר בקבוצה אחת: כל שאלה עד כמה שניות, והקבוצה צריכה להישאר הרבה מתחת לדקה */
export const MAX_PAIRS_PER_BATCH = 6;

export type ShipBatch = {
  id: string;
  /** מספר הלקוח בסדר הבדיקה (מ־1), מתוך customers — לפס ההתקדמות "לקוח 5 מתוך 42" */
  customerNo: number;
  customers: number;
  customer: string;
  /** פקע אחת מכל זוג פריט-לקוח, בסדר הבדיקה */
  pairs: ShipJob[];
  /** כל הפקעות של הקבוצה */
  jobs: ShipJob[];
};

export function shipBatches(jobs: ShipJob[], maxPairs = MAX_PAIRS_PER_BATCH): ShipBatch[] {
  const size = Math.max(1, Math.floor(maxPairs));
  const pairs = [...new Map(jobs.map((j) => [pairKey(j), j])).values()].sort((a, b) => a.customerKey.localeCompare(b.customerKey) || a.itemCode.localeCompare(b.itemCode));
  const byCustomer = new Map<string, ShipJob[]>();
  for (const p of pairs) byCustomer.set(p.customerKey.trim(), [...(byCustomer.get(p.customerKey.trim()) ?? []), p]);
  const out: ShipBatch[] = [];
  let no = 0;
  for (const [key, list] of byCustomer) {
    no++;
    for (let i = 0; i < list.length; i += size) {
      const chunk = list.slice(i, i + size);
      const keys = new Set(chunk.map(pairKey));
      out.push({ id: `${key}#${i / size}`, customerNo: no, customers: byCustomer.size, customer: chunk[0]!.customer, pairs: chunk, jobs: jobs.filter((j) => keys.has(pairKey(j))) });
    }
  }
  return out;
}

export type BatchFailure = { batch: ShipBatch; error: string };

/**
 * מריץ את הקבוצות בסדר. קבוצה שנכשלה נרשמת ב־failed וההמשך ממשיך; מה שכבר נבדק נשמר ב־reports.
 * שגיאה ש־isFatal מזהה (האתר עודכן / אין רשת) עוצרת את ההמשך: כל קבוצה אחריה תיכשל באותה דרך.
 * שום קריאה כאן לא כותבת: ask שואל שאלת קריאה בלבד.
 */
export async function driveShipBatches(opts: {
  batches: ShipBatch[];
  ask: (pair: ShipJob) => Promise<BalanceReport | null>;
  pause?: (ms: number) => Promise<void>;
  isFatal?: (e: unknown) => boolean;
  onProgress?: (b: ShipBatch) => void;
  onBatchDone?: (b: ShipBatch, reports: Map<string, BalanceReport | null>) => void;
  askGapMs?: number;
  customerGapMs?: number;
}): Promise<{ reports: Map<string, BalanceReport | null>; done: ShipBatch[]; failed: BatchFailure[]; fatal: boolean }> {
  const { batches, ask, pause = async () => {}, isFatal = () => false, askGapMs = 0, customerGapMs = 0 } = opts;
  const reports = new Map<string, BalanceReport | null>();
  const done: ShipBatch[] = [];
  const failed: BatchFailure[] = [];
  let fatal = false;
  let prev: ShipBatch | undefined;
  for (const b of batches) {
    opts.onProgress?.(b);
    if (prev) await pause(prev.customerNo === b.customerNo ? askGapMs : customerGapMs);
    prev = b;
    const got = new Map<string, BalanceReport | null>();
    try {
      for (const [i, p] of b.pairs.entries()) {
        if (i > 0) await pause(askGapMs);
        got.set(pairKey(p), p.itemCode.trim().length >= 2 ? await ask(p) : null);
      }
    } catch (e) {
      failed.push({ batch: b, error: e instanceof Error ? e.message : String(e) });
      if (isFatal(e)) {
        fatal = true;
        break;
      }
      continue;
    }
    for (const [k, v] of got) reports.set(k, v);
    done.push(b);
    opts.onBatchDone?.(b, got);
  }
  return { reports, done, failed, fatal };
}
