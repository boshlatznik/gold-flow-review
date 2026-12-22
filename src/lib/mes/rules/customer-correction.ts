/**
 * A customer correction by delete + reopen (the owner 8.12.2026: the automatic opening took the wrong customer, the order was deleted and opened
 * again with the right one — "תוודא גם שהטעות של הפתיחה האוטומטית לומדת מהתיקון"). Pure: which earlier opening of the same order number
 * was wrong. The server side (mail/customer-correction.server.ts) finds the evidence and writes what is learned.
 *
 * A correction is an earlier opening of this order number — a line the office cancelled, or a mail proposal whose order was opened and is
 * gone — whose customer is not the customer it was opened with now. The same customer (any spelling the name match accepts) is no correction.
 */
import { sameCustomer } from "@/lib/mes/rules/customer-intake";

export type EarlierOpening = {
  /** how we know: a cancelled line of that number, or the mail read whose opened order is gone */
  via: "cancelled" | "removed";
  /** the customer that opening had (the line's, or what the reader gave) */
  customer: string;
  taxId?: string;
};

export type CustomerCorrection = { wrong: string; via: EarlierOpening["via"] };

/** the first earlier opening that had another customer than the one used now; null when there is none (nothing to learn) */
export function customerCorrection(now: { customer: string; taxId?: string }, earlier: EarlierOpening[]): CustomerCorrection | null {
  const fresh = { name: now.customer.trim(), taxId: now.taxId ?? "" };
  if (!fresh.name) return null;
  for (const e of earlier) {
    const name = e.customer.trim();
    if (!name) continue;
    if (sameCustomer(fresh, { name, taxId: e.taxId ?? "" })) continue;
    return { wrong: name, via: e.via };
  }
  return null;
}
