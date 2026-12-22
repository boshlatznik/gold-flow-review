/**
 * LOGIX שלבים 4–5 (תוכנית audit/LOGIX-plan-for-GPT.md): מצב נסיעה מחושב מהנתונים הקיימים, ו־OTIF. טהור, גם לדפדפן וגם לבדיקות.
 * נסיעה: טיוטה → מאושר → אצל הנהג (הנהג משך את הסידור המאושר) → יצא → הסתיים.
 */
import { addDaysYmd } from "@/lib/mes/rules/dates";

export type TripState = "none" | "draft" | "approved" | "with_driver" | "out" | "done";

export const TRIP_LABEL: Record<TripState, string> = {
  none: "אין סידור",
  draft: "טיוטה",
  approved: "מאושר",
  with_driver: "אצל הנהג",
  out: "יצא",
  done: "הסתיים",
};

export type TripFacts = {
  status: string;
  stops: number;
  receivedAt: string | null;
  /** הנקודה הראשונה רחוק מהמפעל (departedAt), או "" */
  departedAt: string;
  /** תעודות אמיתיות בסידור (בלי order:…) וכמה מהן נחתמו */
  notes: number;
  shipped: number;
};

/**
 * יצא = יצא מהמפעל לפי הנקודות, או שתעודה בסידור כבר נמסרה (מוביל חיצוני בלי מעקב). הסתיים = כל התעודות שבסידור נמסרו.
 * סידור שהמשרד החזיר לטיוטה הוא טיוטה, גם אם הנהג כבר בדרך: אדם צריך לאשר שוב.
 */
export function tripState(f: TripFacts): TripState {
  if (f.stops === 0) return "none";
  if (f.status !== "approved") return "draft";
  if (f.notes > 0 && f.shipped >= f.notes) return "done";
  if (f.departedAt || f.shipped > 0) return "out";
  if (f.receivedAt) return "with_driver";
  return "approved";
}

/** אחרי "אצל הנהג" שינוי של המשרד צריך סיבה */
export const lockedState = (s: TripState) => s === "with_driver" || s === "out" || s === "done";

/** ההודעה שהמסך מזהה כדי לבקש סיבה ולשלוח שוב */
export const REASON_NEEDED = "הנהג כבר קיבל את הסידור. שינוי רק עם סיבה";
export const BOT_LOCKED = "הנהג כבר קיבל את הסידור. הבוט לא משנה סידור שהנהג קיבל; המשרד משנה במסך, עם סיבה";

// ───────────── OTIF ─────────────

export type OtifOrder = {
  orderId: string;
  jobNo: string;
  customer: string;
  ordered: number;
  /** מובטח (promised_dates) אחרת תאריך האספקה של ההזמנה; "" = אין */
  promised: string;
  promisedFrom: "promised" | "due" | "";
  /** התעודות שנמסרו, לפי סדר: יום (ישראל) וכמות */
  deliveries: { day: string; qty: number }[];
};

export type OtifLine = OtifOrder & {
  delivered: number;
  /** היום שבו ההזמנה הגיעה למלוא הכמות, אחרת היום של המסירה האחרונה */
  deliveredDay: string;
  onTime: boolean | null;
  inFull: boolean;
};

/**
 * בזמן: יום המסירה (היום שבו הושלמה הכמות, ובלי השלמה — המסירה האחרונה) ≤ המובטח; בלי תאריך — לא נספר בזמן/באיחור (null).
 * במלואה: נמסר ≥ הוזמן × (1 − סבולת). הסבולת לבחירת המנהל במסך (ברירת מחדל 0).
 */
export function otifLine(o: OtifOrder, tolerance = 0): OtifLine {
  const list = [...o.deliveries].sort((a, b) => a.day.localeCompare(b.day));
  const need = Math.max(0, o.ordered * (1 - tolerance));
  let sum = 0;
  let fullDay = "";
  for (const d of list) {
    sum += d.qty;
    if (!fullDay && o.ordered > 0 && sum >= need) fullDay = d.day;
  }
  const deliveredDay = fullDay || list.at(-1)?.day || "";
  return {
    ...o,
    deliveries: list,
    delivered: sum,
    deliveredDay,
    onTime: o.promised && deliveredDay ? deliveredDay <= o.promised : null,
    inFull: o.ordered > 0 && sum >= need,
  };
}

/** תחילת השבוע (יום ראשון) של יום YYYY-MM-DD */
export function weekOf(day: string): string {
  return addDaysYmd(day, -new Date(`${day}T12:00:00Z`).getUTCDay());
}

export type OtifGroupBy = "customer" | "week" | "month";

export type OtifRow = { key: string; orders: number; onTime: number; dated: number; inFull: number; otif: number; pctOnTime: number | null; pctInFull: number | null; pctOtif: number | null };

const pct = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 1000) / 10 : null);

/** סיכום לפי לקוח, שבוע או חודש (של יום המסירה). OTIF = בזמן וגם במלואה, מתוך ההזמנות שיש להן תאריך */
export function otifSummary(lines: OtifLine[], by: OtifGroupBy): OtifRow[] {
  const keyOf = (l: OtifLine) => (by === "customer" ? l.customer : by === "week" ? weekOf(l.deliveredDay) : l.deliveredDay.slice(0, 7));
  const groups = new Map<string, OtifLine[]>();
  for (const l of lines) {
    if (!l.deliveredDay) continue;
    const k = keyOf(l);
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  const rows = [...groups.entries()].map(([key, ls]) => {
    const dated = ls.filter((l) => l.onTime !== null);
    const onTime = dated.filter((l) => l.onTime).length;
    const inFull = ls.filter((l) => l.inFull).length;
    const otif = dated.filter((l) => l.onTime && l.inFull).length;
    return { key, orders: ls.length, onTime, dated: dated.length, inFull, otif, pctOnTime: pct(onTime, dated.length), pctInFull: pct(inFull, ls.length), pctOtif: pct(otif, dated.length) };
  });
  return by === "customer" ? rows.sort((a, b) => b.orders - a.orders || a.key.localeCompare(b.key)) : rows.sort((a, b) => a.key.localeCompare(b.key));
}
