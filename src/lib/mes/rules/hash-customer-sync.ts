/**
 * לקוחות שנפתחו בחשבשבת ולא קיימים ב־GOLD FLOW (בעלים 25.11, 11717 "פיצה המשולש": "הלקוח לא מופיע. תתקן ותבדוק אם חסרים לקוחות נוספים").
 * עד עכשיו לקוח נוצר כאן רק מהמערכת הישנה, מהזמנה או מהקליטה; כרטיס שנפתח בחשבשבת לא הגיע. הסוכן בשרת (hash-query, הבקשה "names")
 * מחזיר את כל כרטיסי הלקוחות (מפתח, שם, עיר, המסמך האחרון), והכלל כאן מחליט מה חסר.
 *
 * • לקוח שהמפתח שלו כבר בכרטיס כאן — קיים.
 * • אותו שם (אחרי ניקוי סימנים ורווחים, normName) — קיים. כרטיס אחד כזה בלי מספר לקוח — מקבל את המפתח (רק אם אף כרטיס אחר לא מחזיק בו).
 * • אחרת — נוצר: חדש (בלי מסמך בכלל, כמו 11717) או עם מסמך בשלוש השנים האחרונות. לקוח רדום יותר מזה לא נפתח — לא ממלאים את הרשימות.
 *
 * לא עושה: לא ניגש למסד ולא לחשבשבת (hash-customers-sync.server.ts).
 */
import { normName } from "@/lib/mes/rules/hash-index";

export type HashName = { key: string; name: string; city: string; last: string | null };
export type OurCustomer = { id: string; name: string; customerNo: string };
export type CustomerSyncPlan = {
  create: HashName[];
  /** כרטיס קיים לפי השם, בלי מספר לקוח: מקבל את המפתח מחשבשבת */
  fillKey: { id: string; name: string; key: string }[];
};

/** לקוח עם מסמך אחרון לפני זה — רדום, לא נפתח */
export const SYNC_ACTIVE_YEARS = 3;

export function planCustomerSync(ours: OurCustomer[], accounts: HashName[], today: string): CustomerSyncPlan {
  const since = `${Number(today.slice(0, 4)) - SYNC_ACTIVE_YEARS}${today.slice(4, 10)}`;
  const keys = new Set(ours.map((c) => c.customerNo.trim()).filter(Boolean));
  const byName = new Map<string, OurCustomer[]>();
  for (const c of ours) {
    const n = normName(c.name);
    if (n) byName.set(n, [...(byName.get(n) ?? []), c]);
  }
  const plan: CustomerSyncPlan = { create: [], fillKey: [] };
  const taken = new Set<string>();
  for (const a of accounts) {
    const key = a.key.trim();
    const name = a.name.trim();
    const n = normName(name);
    if (!key || !name || n.length < 2 || keys.has(key)) continue;
    const same = byName.get(n) ?? [];
    if (same.length) {
      const blank = same.filter((c) => !c.customerNo.trim());
      if (same.length === 1 && blank.length === 1 && !plan.fillKey.some((f) => f.id === blank[0]!.id)) {
        plan.fillKey.push({ id: blank[0]!.id, name: blank[0]!.name, key });
        keys.add(key);
      }
      continue;
    }
    if (a.last && a.last < since) continue;
    // שני כרטיסים בחשבשבת באותו שם: נפתח הראשון (הפעיל ביותר — כך הסוכן ממיין)
    if (taken.has(n)) continue;
    taken.add(n);
    plan.create.push({ key, name, city: a.city.trim(), last: a.last });
  }
  return plan;
}
