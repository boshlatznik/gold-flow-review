/**
 * קטלוג הפעולות של קבלני משנה (CTO + הבעלים 29.11, END166): בהזמנה לקבלן משנה המק"ט הוא הפעולה (למשל 'הקמה'), והתיאור הוא
 * "מק"ט המוצר · שם המוצר · פקע N" — בלי שם הלקוח שלנו. הקטלוג מיובא מהיסטוריית הרכש בחשבשבת (קריאה בלבד) לספקים שברשימה.
 * לא עושה: לא קורא מהמסד ולא כותב לחשבשבת.
 */
import { currencyOf } from "./order";
import { sameKey, type PurchaseLine } from "./status";

export type PurchaseOperation = {
  id: string;
  code: string;
  name: string;
  supplierKeys: string[];
  centerId: string;
  lastPrice: number;
  currency: string;
  lastOrder: string;
  source: "manual" | "import";
  active: boolean;
};

/** הפעולה לשורה: פעילה, של הספק (או של כל הספקים ברשימה), והשלב המדויק קודם לפעולה בלי שלב */
export function pickOperation(ops: PurchaseOperation[], supplierKey: string, centerId: string, catalogSuppliers: string[]): PurchaseOperation | null {
  if (!supplierKey || !catalogSuppliers.some((k) => sameKey(k, supplierKey))) return null;
  const mine = ops.filter((o) => o.active && (o.supplierKeys.length === 0 || o.supplierKeys.some((k) => sameKey(k, supplierKey))));
  return mine.find((o) => o.centerId && o.centerId === centerId) ?? mine.find((o) => !o.centerId) ?? null;
}

/** התיאור בשורה של פעולה: מק"ט המוצר · שם · פקע N (בלי הלקוח) */
export function operationDetails(wo: { itemCode: string | null; description: string | null; woNo: string }): string {
  return [wo.itemCode?.trim(), wo.description?.trim(), `פקע ${wo.woNo}`].filter(Boolean).join(" · ").slice(0, 200);
}

export type OperationCandidate = { code: string; name: string; supplierKeys: string[]; lastPrice: number; currency: string; lastOrder: string; times: number; known: boolean };

/**
 * מה אפשר לייבא: שורות הרכש בחשבשבת של הספקים שברשימה, לפי מק"ט — השם והמחיר מההזמנה האחרונה, ומספר הפעמים.
 * known = כבר בקטלוג (לא מסומן לייבוא כברירת מחדל).
 */
export function operationCandidates(lines: PurchaseLine[], supplierKeys: string[], existingCodes: string[], dayText: (ymd: string) => string = (d) => d): OperationCandidate[] {
  const by = new Map<string, { code: string; name: string; keys: Set<string>; last: PurchaseLine; times: number }>();
  for (const l of lines) {
    const code = l.itemKey.trim();
    if (!code || !supplierKeys.some((k) => sameKey(k, l.accountKey))) continue;
    const k = code.toUpperCase();
    const cur = by.get(k);
    const newer = !cur || (l.date ?? "") > (cur.last.date ?? "") || ((l.date ?? "") === (cur.last.date ?? "") && l.number > cur.last.number);
    if (!cur) by.set(k, { code, name: l.itemName.trim(), keys: new Set([l.accountKey.trim()]), last: l, times: 1 });
    else {
      cur.keys.add(l.accountKey.trim());
      cur.times++;
      if (newer) {
        cur.last = l;
        cur.name = l.itemName.trim() || cur.name;
      }
    }
  }
  return [...by.values()]
    .map((c) => ({
      code: c.code,
      name: c.name,
      supplierKeys: [...c.keys].sort(),
      lastPrice: c.last.price > 0 ? c.last.price : 0,
      currency: currencyOf(c.last.currency),
      lastOrder: `${c.last.number}${c.last.date ? ` · ${dayText(c.last.date)}` : ""}`,
      times: c.times,
      known: existingCodes.some((e) => sameKey(e, c.code)),
    }))
    .sort((a, b) => Number(a.known) - Number(b.known) || b.times - a.times || a.code.localeCompare(b.code, "he"));
}
