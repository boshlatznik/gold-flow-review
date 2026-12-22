// Hashavshevet part "accounts": a new customer's account, opened when the order is opened (the owner 13.12.2026: "מנגנון שפותח את הלקוח
// בפתיחת ההזמנה אם הוא לא קיים ומקבל את מספר הלקוח מהמספר הפנוי האחרון בחשבשבת"; path B, a row in dbo.Accounts, after the accounts
// study showed that this is one INSERT and nothing else).
//
// One round, when the site's watch answer says customers wait (watch.mjs, res.accounts > 0):
//   1. read the customer accounts (sort group 100-199: key, name, tax id, last document) and every taken key 10000-19999, read only;
//   2. POST /api/server/hash-account/decide with them: the site decides each waiting customer (rules/hash-account-open.ts: link to an
//      account that is there, hold when unsure, or open with the next key after the office's sequence) and answers the ones to open;
//   3. each one to the host (ErpAccounts.cs): its own fixed INSERT, which checks again in one transaction (tax id, exact name, key free)
//      and answers opened / exists / taken / refused / failed;
//   4. POST /api/server/hash-account/result with the answers. The log gets counts and keys, never a name or a tax id.
export const ACCOUNTS_DECIDE_PATH = "/api/server/hash-account/decide";
export const ACCOUNTS_RESULT_PATH = "/api/server/hash-account/result";
/** accounts written per round at most: a new customer is a few a day, more than this is a reason to look first */
export const MAX_OPEN = 5;
const ERROR_TEXT = 160;

export const ACCOUNTS_SQL = Object.freeze({
  customers: `select a.AccountKey as [key], a.FullName as name, a.TaxFileNum as taxId, convert(varchar(10), ld.lastDate, 23) as last
from Accounts a
  left join (select AccountKey, max(ValueDate) as lastDate from Stock where isnull(Status, 1) <> 0 group by AccountKey) ld on ld.AccountKey = a.AccountKey
where a.SortGroup between 100 and 199
order by a.AccountKey`,
  taken: `select AccountKey as k from Accounts where len(AccountKey) = 5 and AccountKey not like '%[^0-9]%' and AccountKey between '10000' and '19999'`,
});

const text = (v) => (v === null || v === undefined ? "" : String(v).trim());

/** the live accounts as the site's decision takes them */
export async function readAccounts(q) {
  const rows = await q(ACCOUNTS_SQL.customers);
  const taken = await q(ACCOUNTS_SQL.taken);
  return {
    accounts: rows.map((r) => ({ key: text(r.key), name: text(r.name), taxId: text(r.taxId), last: r.last ? text(r.last) : null })).filter((r) => r.key),
    taken: taken.map((r) => text(r.k)).filter(Boolean),
  };
}

/** the card as the host takes it: only these fields, as text */
export function hostCard(c) {
  return { key: text(c?.key), name: text(c?.name), address: text(c?.address), city: text(c?.city), phone: text(c?.phone), email: text(c?.email), taxId: text(c?.taxId) };
}

/**
 * One round. deps: call(path, body) → site answer; q(sql) → rows; write(card) → the host's answer { outcome, key, id?, by?, why? }.
 * Returns what to count and log.
 */
export async function openAccounts({ call, q, write }) {
  const live = await readAccounts(q);
  const plan = await call(ACCOUNTS_DECIDE_PATH, { accounts: live.accounts, taken: live.taken });
  const results = [];
  for (const o of (Array.isArray(plan?.open) ? plan.open : []).slice(0, MAX_OPEN)) {
    const card = hostCard(o?.card);
    const customerId = text(o?.customerId);
    if (!customerId || !card.key) continue;
    try {
      const a = await write(card);
      results.push({ customerId, key: card.key, outcome: text(a?.outcome) || "failed", id: Number(a?.id) || null, existing: a?.outcome === "exists" ? text(a?.key) : "", by: text(a?.by), why: text(a?.why).slice(0, ERROR_TEXT) });
    } catch (e) {
      results.push({ customerId, key: card.key, outcome: "failed", id: null, existing: "", by: "", why: (e instanceof Error ? e.message : String(e)).slice(0, ERROR_TEXT) });
    }
  }
  if (results.length) await call(ACCOUNTS_RESULT_PATH, { results });
  return { decided: Number(plan?.decided) || 0, results };
}

export const accountsLogLine = (r) =>
  `customer accounts: ${r.decided} decided, ${r.results.length} to open` + (r.results.length ? ` (${r.results.map((x) => `${x.key} ${x.outcome}`).join(", ")})` : "");
