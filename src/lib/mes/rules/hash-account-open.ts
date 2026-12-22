/**
 * Opening a customer's Hashavshevet account when the order is opened (the owner 13.12.2026: "מנגנון שפותח את הלקוח בפתיחת ההזמנה אם הוא לא
 * קיים ומקבל את מספר הלקוח מהמספר הפנוי האחרון בחשבשבת").
 *
 * The agent on MAIN_SERVER reads the customer accounts (sort group 100-199: key, name, tax id, last document) and sends them; this file
 * decides, for each waiting customer, one of:
 *   link  — the account already exists: its key goes on the card, nothing is written to Hashavshevet
 *   open  — no account: a new key (after the last taken one, nextAccountKeys) and the agent writes the account
 *   hold  — not sure (several accounts with the tax id, the same name twice, a similar name): nothing is written, the office decides
 * Never two accounts for one customer: a tax id or an exact name links; a similar name holds.
 */
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { nameKey } from "@/lib/mes/rules/data-import";

export type HashAccountRow = { key: string; name: string; taxId: string; last: string | null };
export type AccountCustomer = { name: string; taxId: string; foreign: boolean };
export type AccountDecision =
  | { kind: "link"; key: string; by: "tax" | "name" }
  | { kind: "open"; warn: string }
  | { kind: "hold"; why: string; candidates: HashAccountRow[] };

/** digits only; an Israeli company / person number has 8-9 digits, under 7 is not a tax id */
export function taxDigits(taxId: string): string {
  const d = String(taxId ?? "").replace(/\D/g, "");
  return d.length >= 7 ? d : "";
}

const sameTax = (a: string, b: string) => {
  const x = taxDigits(a);
  const y = taxDigits(b);
  return x !== "" && x.padStart(9, "0") === y.padStart(9, "0");
};

/** several accounts for one customer: the only one with a document in the last year, when all the others had none for two years */
export function activeOf(rows: HashAccountRow[], today = israelYmd()): HashAccountRow | null {
  if (rows.length === 1) return rows[0]!;
  const recent = rows.filter((r) => r.last && r.last >= addDaysYmd(today, -365));
  const dormant = rows.filter((r) => !r.last || r.last < addDaysYmd(today, -730));
  return recent.length === 1 && recent.length + dormant.length === rows.length ? recent[0]! : null;
}

/** the reasons are t() keys (src/lib/i18n): the office screen shows them in its language */
export const HOLD_TAX_MANY = "hashAcct.hold.taxMany";
export const HOLD_NAME_MANY = "hashAcct.hold.nameMany";
export const HOLD_NAME_OTHER_TAX = "hashAcct.hold.nameOtherTax";
export const HOLD_SIMILAR = "hashAcct.hold.similar";
export const WARN_NO_TAX = "hashAcct.warn.noTax";

export function decideAccount(customer: AccountCustomer, accounts: HashAccountRow[], today = israelYmd()): AccountDecision {
  const tax = taxDigits(customer.taxId);
  if (tax) {
    const byTax = accounts.filter((a) => sameTax(a.taxId, tax));
    if (byTax.length) {
      const one = activeOf(byTax, today);
      return one ? { kind: "link", key: one.key, by: "tax" } : { kind: "hold", why: HOLD_TAX_MANY, candidates: byTax.slice(0, 8) };
    }
  }
  const name = customer.name.replace(/\s+/g, " ").trim();
  const byName = accounts.filter((a) => a.name.replace(/\s+/g, " ").trim() === name);
  if (byName.length === 1) {
    const other = byName[0]!;
    // the same name with another tax id is another company (or a typo): never linked by name alone
    if (tax && taxDigits(other.taxId) && !sameTax(other.taxId, tax)) return { kind: "hold", why: HOLD_NAME_OTHER_TAX, candidates: byName };
    return { kind: "link", key: other.key, by: "name" };
  }
  if (byName.length > 1) return { kind: "hold", why: HOLD_NAME_MANY, candidates: byName.slice(0, 8) };
  const key = nameKey(name);
  const similar = key ? accounts.filter((a) => {
    const k = nameKey(a.name);
    return k !== "" && (k === key || (Math.min(k.length, key.length) >= 4 && (k.startsWith(key) || key.startsWith(k))));
  }) : [];
  if (similar.length) return { kind: "hold", why: HOLD_SIMILAR, candidates: similar.slice(0, 8) };
  return { kind: "open", warn: !tax && !customer.foreign ? WARN_NO_TAX : "" };
}
