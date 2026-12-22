// Hashavshevet part "queries", the import read (stage 14 slice, the owner 9.12: a new plant imports its customers and items from
// Hashavshevet). The site's command erp-read { kind, page, company } reaches this module through the watch call (watch.mjs); the
// module answers it with one page of one of two fixed SELECTs and sends the rows to the site (POST /api/server/erp-rows). Read only:
//   • exactly the texts of ERP_READ_SQL (and LIST_COMPANIES): each one SELECT, parameterised by @offset / @limit only, checked by
//     sql-guard.mjs here and again by the host (ErpSql.cs SqlGuard), run inside a transaction at READ UNCOMMITTED that is rolled back.
//   • the columns are the ones hash-query.ps1 already reads (customers: $AccCols and the "customer" kind's email and address; items:
//     the item columns of its search / balance kinds and the line's price and currency).
//   • the company is a database name this computer listed itself (LIST_COMPANIES), checked by name, bracketed; nothing the site sent
//     is ever put into SQL text but that checked name.
//   • rows never reach a log: the log gets the kind, the page and the count only (readLogLine).
import { sqlGuard } from "./sql-guard.mjs";

export const ERP_READ_PATH = "/api/server/erp-rows";
/** rows per page: the site asks page after page until a page comes back short */
export const PAGE_SIZE = 500;
/** at most this many pages for one import (500 × 200 = 100,000 rows) */
export const MAX_PAGE = 199;

/** the company databases on this instance (names only) */
export const LIST_COMPANIES = `select name from sys.databases where database_id > 4 and state = 0 order by name`;

const CUSTOMERS = `select a.AccountKey as [key], a.FullName as name, a.TaxFileNum as taxId, a.Address as address, a.City as city,
  a.Phone as phone, a.EMail as email, a.Agent as agent, ag.Name as agentName, ct.Details as terms
from {db}.dbo.Accounts a
  left join {db}.dbo.AgentWarehouseNames ag on ag.Sort = 1 and ag.NameID = a.Agent
  outer apply (select top 1 Details from {db}.dbo.CreditTerms where CreditTermsCode = a.CreditTermsCode) ct
where a.SortGroup >= 100 and a.SortGroup < 200
order by a.AccountKey
offset @offset rows fetch next @limit rows only`;

const ITEMS = `select m.ItemKey as [key], max(m.ItemName) as name, max(m.AlterNum) as alterNum,
  (select top 1 p.CurrencyCode from {db}.dbo.StockMoves p where p.ItemKey = m.ItemKey order by p.ID desc) as currency,
  (select top 1 p.Price from {db}.dbo.StockMoves p where p.ItemKey = m.ItemKey order by p.ID desc) as price
from {db}.dbo.StockMoves m
where m.ItemKey is not null and m.ItemKey <> ''
group by m.ItemKey
order by m.ItemKey
offset @offset rows fetch next @limit rows only`;

/** the import reads, by kind: with LIST_COMPANIES, every SQL text of this file */
export const ERP_READ_SQL = Object.freeze({ customers: CUSTOMERS, items: ITEMS });
export const ERP_READ_KINDS = Object.freeze(["customers", "items"]);
/** the columns each kind sends, in order (the site's default mapping is built on these names) */
export const ERP_READ_COLUMNS = Object.freeze({
  customers: Object.freeze(["key", "name", "taxId", "address", "city", "phone", "email", "agent", "agentName", "terms"]),
  items: Object.freeze(["key", "name", "alterNum", "currency", "price"]),
});

const COMPANY_RE = /^[A-Za-z0-9_]{1,64}$/;

/** the statement for a kind and a company that was checked: the only thing put into the text is "[<company>]" */
export function readSql(kind, company) {
  const t = ERP_READ_SQL[kind];
  if (!t || !COMPANY_RE.test(company)) throw new Error("not an allowed read");
  return t.replaceAll("{db}", `[${company}]`);
}

/**
 * The read the site asked for, rebuilt from the allowed fields only. company must be one of the databases this computer listed; with
 * one there and none asked, that one. Anything else: { error } (and the list, so the screen can offer it).
 */
export function checkRead(args, companies) {
  const a = args && typeof args === "object" ? args : {};
  const kind = String(a.kind ?? "");
  if (!ERP_READ_KINDS.includes(kind)) return { error: "kind" };
  const page = Number(a.page ?? 0);
  if (!Number.isInteger(page) || page < 0 || page > MAX_PAGE) return { error: "page" };
  const list = (Array.isArray(companies) ? companies : []).map(String).filter((c) => COMPANY_RE.test(c));
  let company = String(a.company ?? "");
  if (!company) {
    if (list.length !== 1) return { error: list.length ? "choose-company" : "no-company", companies: list };
    company = list[0];
  }
  if (!COMPANY_RE.test(company) || !list.includes(company)) return { error: "company", companies: list };
  return { kind, page, company };
}

/** a value as it may leave this computer: text, trimmed and capped; "" for nothing */
function cell(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  return String(v).trim().slice(0, 200);
}

/** a row with exactly its kind's columns, every value a string */
export function shapeRow(kind, row) {
  const out = {};
  for (const c of ERP_READ_COLUMNS[kind]) out[c] = cell(row?.[c]);
  return out;
}

/** the company databases, through the module's q (the host's read-only SQL) */
export async function listCompanies(q) {
  const rows = await q(LIST_COMPANIES, {});
  return rows.map((r) => String(r?.name ?? "")).filter((n) => COMPANY_RE.test(n));
}

/**
 * One read: { id, kind, page, company } from the site → { id, ok, kind, page, company, rows, done } or { id, ok: false, error }.
 * `q(sql, params)` is the module's SQL (the host checks and runs it read only).
 */
export async function runRead(req, q) {
  const id = String(req?.id ?? "");
  try {
    const read = checkRead(req, await listCompanies(q));
    if ("error" in read) return { id, ok: false, error: read.error, ...(read.companies ? { companies: read.companies } : {}) };
    const text = readSql(read.kind, read.company);
    const why = sqlGuard(text);
    if (why) throw new Error(`guard: ${why}`);
    const rows = await q(text, { offset: read.page * PAGE_SIZE, limit: PAGE_SIZE });
    const shaped = (Array.isArray(rows) ? rows : []).slice(0, PAGE_SIZE).map((r) => shapeRow(read.kind, r));
    return { id, ok: true, kind: read.kind, page: read.page, company: read.company, rows: shaped, done: shaped.length < PAGE_SIZE };
  } catch (e) {
    return { id, ok: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 160) };
  }
}

/** what a read leaves in the log: never a row, a name or a number from one */
export const readLogLine = (r) => (r.ok ? `${r.kind} page ${r.page}: ${r.rows.length} rows${r.done ? " (last)" : ""}` : `read failed: ${r.error}`);
