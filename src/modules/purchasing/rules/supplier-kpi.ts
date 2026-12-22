/**
 * PURCHASING-V2: ביצועי ספק מהנתונים שכבר יש (שורות ההזמנה שנקראו מחשבשבת, ההזמנות שלנו, הקבלות). בלי מסד.
 * • בזמן: השורה הגיעה (הקבלה האחרונה עליה) עד התאריך שהספק אישר, ואם אין — עד התאריך שביקשנו (כמו rules/status.ts lateDue).
 *   שורה שעוד לא הגיעה ותאריכה עבר — באיחור; שורה בלי תאריך — לא נספרת.
 * • זמן אספקה בפועל: חציון הימים מתאריך ההזמנה עד הקבלה.
 * • שינוי מחיר: לכל פריט, המחיר האחרון מול הראשון בחלון, ממוצע משוקלל בכמות.
 */
import { daysBetweenYmd } from "@/lib/mes/rules/dates";

export type KpiLine = { itemKey: string; date: string | null; due: string | null; confirmed?: string | null; receivedAt: string | null; qty: number; open: number; received: number; price: number };

const day = (s: string) => Date.parse(`${s.slice(0, 10)}T12:00:00Z`);
const days = (a: string, b: string) => daysBetweenYmd(a.slice(0, 10), b.slice(0, 10));

/** התאריך שמולו נמדד איחור: מה שהספק אישר, ואם אין — מה שביקשנו */
export const promised = (l: Pick<KpiLine, "due" | "confirmed">) => (l.confirmed || l.due || null);

export function onTime(lines: KpiLine[], today: string): { onTime: number; total: number; pct: number | null; late: number } {
  let ok = 0;
  let total = 0;
  let late = 0;
  for (const l of lines) {
    const p = promised(l);
    if (!p) continue;
    const done = l.open <= 0 && l.received > 0 && l.receivedAt;
    if (done) {
      total++;
      if (day(l.receivedAt!) <= day(p)) ok++;
    } else if (l.open > 0 && day(today) > day(p)) {
      total++;
      late++;
    }
  }
  return { onTime: ok, total, pct: total ? Math.round((ok / total) * 100) : null, late };
}

/** חציון ימי האספקה (תאריך ההזמנה → קבלה), רק שורות שהגיעו */
export function leadDays(lines: KpiLine[]): number | null {
  const d = lines
    .filter((l) => l.date && l.receivedAt && l.received > 0)
    .map((l) => days(l.date!, l.receivedAt!))
    .filter((n) => n >= 0)
    .sort((a, b) => a - b);
  if (!d.length) return null;
  const m = Math.floor(d.length / 2);
  return d.length % 2 ? d[m]! : Math.round(((d[m - 1]! + d[m]!) / 2) * 10) / 10;
}

/** שינוי מחיר באחוזים בחלון (מ־since): לכל פריט האחרון מול הראשון, משוקלל בכמות. null — אין שני מחירים לאותו פריט */
export function priceChange(lines: KpiLine[], since: string): number | null {
  const by = new Map<string, KpiLine[]>();
  for (const l of lines) {
    if (!l.date || l.date < since || !(l.price > 0)) continue;
    const a = by.get(l.itemKey) ?? [];
    a.push(l);
    by.set(l.itemKey, a);
  }
  let w = 0;
  let sum = 0;
  for (const a of by.values()) {
    if (a.length < 2) continue;
    a.sort((x, y) => x.date!.localeCompare(y.date!));
    const first = a[0]!.price;
    const last = a[a.length - 1]!.price;
    const q = a.reduce((s, l) => s + Math.max(0, l.qty), 0) || 1;
    sum += ((last - first) / first) * q;
    w += q;
  }
  return w ? Math.round((sum / w) * 1000) / 10 : null;
}

/** כמות מדויקת בקבלה: שורות שנסגרו בדיוק בכמות שהוזמנה, מתוך השורות שנסגרו */
export function qtyAccuracy(lines: KpiLine[]): number | null {
  const done = lines.filter((l) => l.open <= 0 && l.received > 0);
  if (!done.length) return null;
  const exact = done.filter((l) => Math.abs(l.received - l.qty) < 1e-6).length;
  return Math.round((exact / done.length) * 1000) / 10;
}
