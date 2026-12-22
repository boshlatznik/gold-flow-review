/**
 * מחסן סופרמרקט, שלב ב׳ (בעלים 22.11.2026): כללי ההצעה לסיווג, אות החידוש, הגיל והקצאת משיכה. טהור: בלי מסד.
 * הספים כאן בלבד (קבועים עם בדיקות), לא בקוד מפוזר. זמן אספקה ומינימום לכל לקוח+מק״ט נשמרים ב־stock_programs.
 */

/** "ישן": ימים אחרי תאריך האספקה שההזמנה עוד במלאי */
export const OLD_DAYS = 14;
/** "גדול": יחידות במלאי, או מספר משטחים פתוחים */
export const BIG_UNITS = 20_000;
export const BIG_PALLETS = 3;
/** "נמשך חלקית": לפחות 10% מההזמנה או משטח אחד נשארו */
export const PARTIAL_SHARE = 0.1;
/** זמן אספקה כשאין תכנית מלאי ללקוח+מק״ט */
export const DEFAULT_LEAD_DAYS = 14;
/** הצעה שנדחתה לא חוזרת */
export const DISMISS_DAYS = 30;
/** "תקוע": איש ה־IT לשעבר משטח, או ימים בלי משיכה */
export const STUCK_AGE_DAYS = 180;
export const NO_PULL_DAYS = 90;
/** חלון קצב המשיכה, ומינימום משיכות לחישובו */
export const RATE_WINDOW_DAYS = 90;
export const RATE_MIN_PULLS = 2;
export const SUGGEST_MIN_SCORE = 2;

export type SignCode = "P" | "O" | "B" | "R" | "S";

export type SuggestInput = {
  issuedNotes: number; // תעודות issued/shipped על ההזמנה
  available: number;
  qtyOrdered: number;
  taken: number;
  /** ימים מאז תאריך האספקה (חיובי = עבר). null = ממתין ללא תאריך */
  daysPastDue: number | null;
  openPallets: number;
  /** יחידות במשטח אחד (ממוצע המשטחים הפתוחים), 0 אם לא ידוע */
  palletQty: number;
  hasProgram: boolean;
  priorStock: boolean;
};

export function suggestionSigns(i: SuggestInput): SignCode[] {
  if (i.available <= 0) return [];
  const out: SignCode[] = [];
  if (i.issuedNotes >= 1 && i.available >= Math.max(Math.ceil(i.qtyOrdered * PARTIAL_SHARE), i.palletQty)) out.push("P");
  if (i.daysPastDue !== null && i.daysPastDue > OLD_DAYS) out.push("O");
  if (i.available >= BIG_UNITS || i.openPallets >= BIG_PALLETS) out.push("B");
  if (i.hasProgram || i.priorStock) out.push("R");
  if (i.qtyOrdered > 0 && i.taken >= i.qtyOrdered) out.push("S");
  return out;
}

/** הצעה כשיש לפחות שני סימנים, או סימן S לבד (עודף) */
export function shouldSuggest(signs: SignCode[]): boolean {
  return signs.length >= SUGGEST_MIN_SCORE || (signs.length === 1 && signs[0] === "S");
}

/** הצעה שנדחתה: לא מוצעת שוב DISMISS_DAYS ימים */
export const dismissedRecently = (decidedAt: Date | string | null, now: Date): boolean =>
  decidedAt !== null && now.getTime() - new Date(decidedAt).getTime() < DISMISS_DAYS * 86_400_000;

export type Pull = { day: string; qty: number };

/**
 * קצב משיכה שבועי: סכום המשיכות ב־90 הימים האחרונים ÷ שבועות מהמשיכה הראשונה בחלון עד היום. פחות משתי משיכות: null ("אין מספיק נתונים")
 */
export function weeklyRate(pulls: Pull[], today: string): number | null {
  const t = Date.parse(`${today}T12:00:00Z`);
  const inWindow = pulls.filter((p) => {
    const age = (t - Date.parse(`${p.day}T12:00:00Z`)) / 86_400_000;
    return age >= 0 && age <= RATE_WINDOW_DAYS;
  });
  if (inWindow.length < RATE_MIN_PULLS) return null;
  const first = Math.min(...inWindow.map((p) => Date.parse(`${p.day}T12:00:00Z`)));
  const weeks = Math.max(1, (t - first) / (7 * 86_400_000));
  return inWindow.reduce((s, p) => s + p.qty, 0) / weeks;
}

export type Signal = "red" | "orange" | "green";

/**
 * אות חידוש (לא שולח הודעות): 🔴 להציע ייצור נוסף: במלאי ≤ min_qty (אם הוגדר), אחרת שבועות כיסוי < זמן אספקה בשבועות + 1.
 * 🟠 תקוע: איש ה־IT לשעבר > 180 או בלי משיכה 90 יום. 🟢 תקין.
 */
export function stockSignal(o: { onHand: number; minQty: number; rate: number | null; leadDays: number; ageDays: number; daysSincePull: number | null }): { signal: Signal; cover: number | null } {
  const cover = o.rate && o.rate > 0 ? o.onHand / o.rate : null;
  const low = o.minQty > 0 ? o.onHand <= o.minQty : cover !== null && cover < o.leadDays / 7 + 1;
  if (low) return { signal: "red", cover };
  // בלי משיכה עדיין: סופרים מאז שהמלאי הגיע (הגיל), לא תמיד "תקוע": מלאי חדש שעוד לא נמשך תקין
  const idle = o.daysSincePull ?? o.ageDays;
  if (o.ageDays > STUCK_AGE_DAYS || idle > NO_PULL_DAYS) return { signal: "orange", cover };
  return { signal: "green", cover };
}

export function ageBucket(days: number): "0-30" | "31-90" | "91-180" | ">180" {
  if (days <= 30) return "0-30";
  if (days <= 90) return "31-90";
  if (days <= 180) return "91-180";
  return ">180";
}

export type FreePallet = { woId: string; orderId: string; qty: number };
export type CalloffAllocation = { lines: { orderId: string; qty: number; woIds: string[] }[]; collected: number; short: number };

/**
 * הקצאת משיכה FIFO: המשטחים הוותיקים קודם, משטח שלם אם נכנס. עוצרים במשטח הראשון שלא נכנס: את השארית לא חותכים ביצירה אלא בליקוט
 * (סריקת קרטונים, cutCartons), והיא נרשמת לשורה של ההזמנה של אותו משטח. short = מה שלא נמצא (אסור שיקרה אחרי בדיקת המלאי).
 */
export function allocateFifo(pallets: FreePallet[], want: number): CalloffAllocation {
  const lines = new Map<string, { orderId: string; qty: number; woIds: string[] }>();
  const line = (orderId: string) => {
    if (!lines.has(orderId)) lines.set(orderId, { orderId, qty: 0, woIds: [] });
    return lines.get(orderId)!;
  };
  let left = want;
  let collected = 0;
  for (const p of pallets) {
    if (left <= 0) break;
    if (p.qty <= 0) continue;
    if (p.qty <= left) {
      const l = line(p.orderId);
      l.qty += p.qty;
      l.woIds.push(p.woId);
      collected += p.qty;
      left -= p.qty;
      continue;
    }
    line(p.orderId).qty += left;
    left = 0;
    break;
  }
  return { lines: [...lines.values()], collected, short: left };
}

/** כמות בתעודה מול משיכה: עד קרטון אחד ללא שאלה (עיגול), מעבר לזה צריך אישור */
export const withinCarton = (qty: number, calloffQty: number, perCarton: number): boolean => Math.abs(qty - calloffQty) <= Math.max(0, perCarton);

/**
 * עודף (סימן S, תג "עודף"): הכמות הפיזית שבמלאי מעבר למה שנשאר מהכמות שהוזמנה. available נשארת הכמות הפיזית (ספירת מלאי ו־CSV שומרים את כולה);
 * התקרה להנפקה היא qty_ordered − taken בלבד. פקע מהמערכת הישנה יכולה להחזיק יותר ממה שהוזמן (190453: 108,800 מול 100,000).
 */
export function surplusOf(o: { available: number; qtyOrdered: number; taken: number }): number {
  return Math.max(0, o.available - Math.max(0, o.qtyOrdered - o.taken));
}
