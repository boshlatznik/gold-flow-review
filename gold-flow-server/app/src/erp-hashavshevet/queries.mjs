// Hashavshevet queries, stage 14 (docs/specs/gold-flow-server.md §4, §10): a read-only port of public/hashavshevet/hash-query.ps1
// 1.15.0, `Run-Query` and its helpers, line for line. The SQL text is the old script's own, byte for byte where it can be; the values
// always go as parameters (never text that came from outside), and every statement passes the read-only guard (sql-guard.mjs).
//
// This file builds the statements and puts the answer together. It does not connect to anything: `q(sql, params)` is given by the
// caller. In the GoldFlowErp service that is the host (host/src/Erp/ErpSql.cs: SqlClient, a read-only guard, a transaction that is
// always rolled back, READ UNCOMMITTED); in the tests, a stand-in with made-up rows.
//
// The PowerShell conversions the old script relies on are kept, so both give the same answer for the same request:
//   [int]x  → psInt (null and "" are 0, a number rounds half to even, anything else throws as PowerShell does)
//   [string]x → psStr (null is "", true is "True")
//   if ($x) → psTrue
//   a hashtable lookup ($Groups[...]) is case-insensitive
import { sqlGuard } from "./sql-guard.mjs";

/** the company's document types (DocumentsDef), as DOC_GROUPS in src/lib/mes/rules/hash-query.ts */
export const GROUPS = {
  orders: "6,11,36,96",
  notes: "4,10,119,135",
  invoices: "1,2,8,9,35,37,57,62,87",
  credits: "3,73,120,136",
  returns: "5,74,133,134",
  quotes: "7,93,94",
};
// the old script joins $Groups.Values, in the hashtable's own order: only the set counts (it is only ever used inside "in (...)")
const ALL_TYPES = Object.values(GROUPS).join(",");
const NOTES_INV = `${GROUPS.notes},${GROUPS.invoices}`;
// dates for SQL always yyyyMMdd: with Hebrew or British settings "2020-01-12" reads as 1 December
export const FROM = "20200101";
// a document in the temporary store (Stock.Status = 0) is a draft, not a document: not shown, not counted
const ISSUED = "(select * from Stock where isnull(Status, 1) <> 0)";
const TEMP_DOCS = "(select ID from Stock where Status = 0)";

const DOC_COLS = `s.ID as id, s.DocumentID as type, d.DocName as typeName, s.DocNumber as number, s.ValueDate as date, s.DueDate as due,
  s.AccountKey as accountKey, s.AccountName as accountName, s.ExtraText1 as customerPo, s.Reference as reference,
  s.TFtal as total, s.TFtalVat as net, s.TFtalVatFree as vatFree, s.Currency as currency, s.Agent as agent, s.DocCancel as cancelled, cast(s.Remarks as nvarchar(400)) as remarks`;
const DOC_FROM = `${ISSUED} s left join DocumentsDef d on d.DocumentID = s.DocumentID`;
const LINE_COLS = `m.ID as id, m.StockID as docId, m.LineNum as line, m.ItemKey as itemKey, m.ItemName as itemName, m.Quantity as qty,
  m.Price as price, m.TFtal as total, m.CurrencyCode as currency, cast(m.Details as nvarchar(200)) as details, m.AlterNum as alterNum, m.BaseMoveID as baseId,
  m.DueDate as due, m.CancelBalQuant as closedQty, isnull(sup.q, 0) - isnull(ret.q, 0) as supplied, isnull(invd.q, 0) + isnull(invn.q, 0) as invoiced`;
// a return sits on the note's line and takes off what was supplied
const LINE_JOINS = `left join (select BaseMoveID, sum(Quantity) as q from StockMoves where BaseMoveID > 0 and StockID not in ${TEMP_DOCS} and DocumentID in (${NOTES_INV}) group by BaseMoveID) sup on sup.BaseMoveID = m.ID
  left join (select n.BaseMoveID, sum(r.Quantity) as q from StockMoves n join StockMoves r on r.BaseMoveID = n.ID
             where n.BaseMoveID > 0 and n.StockID not in ${TEMP_DOCS} and r.StockID not in ${TEMP_DOCS} and n.DocumentID in (${GROUPS.notes}) and r.DocumentID in (${GROUPS.returns}) group by n.BaseMoveID) ret on ret.BaseMoveID = m.ID
  left join (select BaseMoveID, sum(Quantity) as q from StockMoves where BaseMoveID > 0 and StockID not in ${TEMP_DOCS} and DocumentID in (${GROUPS.invoices}) group by BaseMoveID) invd on invd.BaseMoveID = m.ID
  left join (select n.BaseMoveID, sum(i.Quantity) as q from StockMoves n join StockMoves i on i.BaseMoveID = n.ID
             where n.BaseMoveID > 0 and n.StockID not in ${TEMP_DOCS} and i.StockID not in ${TEMP_DOCS} and n.DocumentID in (${GROUPS.notes}) and i.DocumentID in (${GROUPS.invoices}) group by n.BaseMoveID) invn on invn.BaseMoveID = m.ID`;
// an agent sees the customers on his card, and the documents he is on (owner 1.11: "יופיע משניהם")
const SCOPE_DOC = "(@agent = 0 or s.Agent = @agent or s.AccountKey in (select AccountKey from Accounts where Agent = @agent))";
const SCOPE_ACC = `(@agent = 0 or a.Agent = @agent or exists (select 1 from ${ISSUED} x where x.AccountKey = a.AccountKey and x.Agent = @agent and x.ValueDate >= '${FROM}'))`;
const CUSTOMERS = "a.SortGroup >= 100 and a.SortGroup < 200";
const ACC_COLS = `a.AccountKey as [key], a.FullName as name, a.City as city, a.Phone as phone, a.TaxFileNum as taxId, a.Agent as agent,
  ag.Name as agentName, a.Balance as balance, ct.Details as terms, ld.lastDate as lastDate, a.DocCurr as docCurr, a.MatchCurr as matchCurr, fb.d as balanceCur, fb.n as curMoves`;
const ACC_BASE = `Accounts a
  left join AgentWarehouseNames ag on ag.Sort = 1 and ag.NameID = a.Agent
  outer apply (select top 1 Details from CreditTerms where CreditTermsCode = a.CreditTermsCode) ct
  left join (select AccountKey, max(ValueDate) as lastDate from ${ISSUED} z where DocumentID in (${ALL_TYPES}) group by AccountKey) ld on ld.AccountKey = a.AccountKey`;
// shekel in Hashavshevet's code (ש"ח), in letters that do not depend on the file's encoding
const NIS = "(nchar(1513)+char(34)+nchar(1495))";
// a customer in a foreign currency: SuF is shekels at the document's rate, the amount in his currency is SuFDlr
const ACC_FROM = `${ACC_BASE}
  left join (select m.AccountKey, sum(case when m.DebitCredit = 1 then -m.SuFDlr else m.SuFDlr end) as d, sum(case when m.SuFDlr <> 0 then 1 else 0 end) as n from JurnalTransMoves m
    where m.AccountKey in (select AccountKey from Accounts where isnull(DocCurr, '') not in ('', ${NIS}) or isnull(MatchCurr, '') not in ('', ${NIS})) group by m.AccountKey) fb on fb.AccountKey = a.AccountKey`;
// a line in a note, an invoice or a return: what went out or came back against another line
const MOVE_COLS = `c.ID as id, c.BaseMoveID as baseId, c.StockID as docId, c.ItemKey as itemKey, c.Quantity as qty, s.DocumentID as type, d.DocName as typeName, s.DocNumber as number,
  s.ValueDate as date, s.DocCancel as cancelled, s.ExtraText1 as customerPo, s.Reference as reference, s.AccountKey as accountKey, s.AccountName as accountName`;
const MOVE_FROM = `StockMoves c join ${ISSUED} s on s.ID = c.StockID left join DocumentsDef d on d.DocumentID = s.DocumentID`;

/** the request kinds the old script answers, in its order */
export const KINDS = ["search", "customers", "names", "customer", "docs", "doc", "docfull", "item", "supply", "balance", "ledger", "debts", "agents", "purchased", "purchasing", "lines", "itemfull"];

// ── PowerShell's conversions ──

/** [int]x: null / "" → 0; a number or a numeric string rounds half to even (PowerShell's [int]); anything else throws */
export function psInt(v) {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  let n;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(v)) n = Number(v);
  else if (Array.isArray(v) && v.length === 1) return psInt(v[0]);
  else throw new Error(`Cannot convert value "${String(v)}" to type "System.Int32".`);
  if (!Number.isFinite(n)) throw new Error(`Cannot convert value "${String(v)}" to type "System.Int32".`);
  const f = Math.floor(n);
  const r = n - f === 0.5 ? (f % 2 === 0 ? f : f + 1) : Math.round(n);
  if (r > 2147483647 || r < -2147483648) throw new Error(`Cannot convert value "${String(v)}" to type "System.Int32". Value was either too large or too small for an Int32.`);
  return r;
}

/** [string]x */
export function psStr(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (Array.isArray(v)) return v.map(psStr).join(" ");
  return String(v);
}

/** PowerShell's truth: $null, "", 0, $false and an empty array are false */
export function psTrue(v) {
  if (v === null || v === undefined || v === false || v === "" || v === 0) return false;
  if (Array.isArray(v)) return v.length > 1 || (v.length === 1 && psTrue(v[0]));
  return true;
}

/** [int]::TryParse(q): an Int32 with optional sign and surrounding white space */
export function tryInt(q) {
  if (!/^\s*[-+]?\d+\s*$/.test(q)) return null;
  const n = Number(q.trim());
  return n >= -2147483648 && n <= 2147483647 ? n : null;
}

/** a row's field the way an [ordered] dictionary answers: the key in any case */
function field(row, name) {
  if (!row || typeof row !== "object") return undefined;
  if (name in row) return row[name];
  const k = Object.keys(row).find((x) => x.toLowerCase() === name.toLowerCase());
  return k === undefined ? undefined : row[k];
}

// ── the old script's helpers ──

/** IdList: the distinct [int] ids in order, joined by commas; none → "0" */
export function idList(rows, name = "id") {
  const ids = [];
  for (const r of rows ?? []) {
    const n = psInt(field(r, name));
    if (!ids.includes(n)) ids.push(n);
  }
  return ids.length ? ids.join(",") : "0";
}

/** LikeOf: a space catches punctuation too ("קליית חממה 1993" finds "קליית חממה (1993) בע""מ") */
export const likeOf = (q) => `%${q.trim().replace(/([[%_])/g, "[$1]").replace(/\s+/g, "%")}%`;

/** ItemNorm: an item key without punctuation, lower case, and without the DOT before digits (Dot166067 = DOT 166067 = 166067) */
export const itemNorm = (s) => psStr(s).toLowerCase().replace(/[^a-z0-9א-ת]/g, "").replace(/^dot(?=\d)/, "");

/** ItemLike: a space, a dash and a change between letters and digits catch any punctuation (BOX1640 finds BOX 1640) */
export function itemLike(q) {
  const core = itemNorm(q).replace(/([[%_])/g, "[$1]");
  return `%${core.replace(/(?<=[a-zא-ת])(?=\d)|(?<=\d)(?=[a-zא-ת])/g, "%")}%`;
}

/** Pick-ItemKeys: the item asked for (the same key, or an alternative key), or the one item found; else none */
export function pickItemKeys(q, items) {
  const want = itemNorm(q);
  const hit = (items ?? []).filter((it) => itemNorm(field(it, "itemKey")) === want || (psTrue(field(it, "alterNum")) && itemNorm(field(it, "alterNum")) === want)).map((it) => psStr(field(it, "itemKey")));
  if (hit.length) return hit;
  if ((items ?? []).length === 1) return [psStr(field(items[0], "itemKey"))];
  return [];
}

/** yyyyMMdd of a local date */
const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
/** (Get-Date).AddYears(-1): 29 February → 28 February */
function yearBefore(now) {
  const d = new Date(now.getFullYear() - 1, now.getMonth(), 1, now.getHours(), now.getMinutes(), now.getSeconds());
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(now.getDate(), last));
  return d;
}
/** [datetime]::ParseExact(x, "yyyy-MM-dd").ToString("yyyyMMdd"), which throws on anything else */
function exactDay(x) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(x);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  if (!m || !d || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) throw new Error(`String was not recognized as a valid DateTime.`);
  return `${m[1]}${m[2]}${m[3]}`;
}
/** ",6,11,36,96," -like "*,$type,*" */
const inList = (list, v) => `,${list},`.includes(`,${psStr(v)},`);

/**
 * One request, as the old script's Run-Query answers it.
 * @param {string} kind
 * @param {Record<string, unknown>} params the request's params, as the site sent them
 * @param {number} agent 0 = the whole plant; else the agent's number, which every scope check uses
 * @param {{ q: (sql: string, params?: Record<string, string | number>) => Promise<Record<string, unknown>[]>, now?: () => Date, cache?: { dcLow?: number } }} db
 */
export async function runQuery(kind, params, agent, db) {
  const prm = params ?? {};
  const now = (db.now ?? (() => new Date()))();
  const cache = db.cache ?? {};
  const Q = async (sql, p = {}) => {
    const why = sqlGuard(sql);
    if (why) throw new Error(why === "only SELECT" ? "only SELECT" : `refused: ${why}`, { cause: sql });
    return db.q(sql, p);
  };
  const scalar = async (sql) => {
    const r = await Q(sql);
    if (!r.length) return null;
    const vals = Object.values(r[0]);
    return vals.length ? vals[0] : null;
  };
  const dcLow = async () => {
    if (cache.dcLow === undefined) cache.dcLow = psInt(await scalar("select isnull(min(DebitCredit), 0) as v from JurnalTransMoves"));
    return cache.dcLow;
  };
  const p = { agent };
  switch (kind) {
    case "search": {
      const q = psStr(prm.q);
      p.q = q;
      p.like = likeOf(q);
      const num = tryInt(q);
      p.num = num === null ? -1 : num;
      p.from = psTrue(prm.all) ? FROM : ymd(yearBefore(now));
      const accounts = await Q(`select top 20 ${ACC_COLS} from ${ACC_FROM} where ${CUSTOMERS} and ${SCOPE_ACC} and (a.FullName like @like or a.AccountKey = @q or a.TaxFileNum = @q or a.Phone like @like) order by ld.lastDate desc`, p);
      const docs = await Q(`select top 40 ${DOC_COLS} from ${DOC_FROM} where s.DocumentID in (${ALL_TYPES}) and s.ValueDate >= @from and ${SCOPE_DOC}
        and (s.DocNumber = @num or s.Reference = @num or s.ExtraText1 like @like or s.AccountName like @like or s.AccountKey = @q) order by s.ValueDate desc, s.ID desc`, p);
      const lines = await Q(`select ${LINE_COLS} from StockMoves m ${LINE_JOINS} where m.StockID in (${idList(docs)})`, {});
      const items = await Q(`select top 20 m.ItemKey as itemKey, max(m.ItemName) as itemName, max(m.AlterNum) as alterNum, count(distinct m.StockID) as orders, max(s.ValueDate) as lastDate
        from StockMoves m join ${ISSUED} s on s.ID = m.StockID
        where s.DocumentID in (${GROUPS.orders}) and s.ValueDate >= '${FROM}' and ${SCOPE_DOC} and (m.ItemKey like @like or m.ItemName like @like or m.AlterNum like @like)
        group by m.ItemKey order by max(s.ValueDate) desc`, p);
      return { accounts, docs, lines, items };
    }
    case "customers": {
      const q = psStr(prm.q);
      p.like = likeOf(q);
      p.q = q;
      const accounts = await Q(`select top 400 ${ACC_COLS} from ${ACC_FROM} where ${CUSTOMERS} and ${SCOPE_ACC} and (@q = '' or a.FullName like @like or a.AccountKey = @q or a.City like @like)
        order by case when ld.lastDate is null then 1 else 0 end, ld.lastDate desc`, p);
      return { accounts };
    }
    case "names": {
      // every customer the user sees, the most active first: the list the free-text request finds names in
      const accounts = await Q(`select top 3000 a.AccountKey as [key], a.FullName as name, a.City as city, ld.lastDate as lastDate from ${ACC_BASE} where ${CUSTOMERS} and ${SCOPE_ACC}
        order by case when ld.lastDate is null then 1 else 0 end, ld.lastDate desc`, p);
      return { accounts };
    }
    case "customer": {
      p.key = psStr(prm.key);
      const accounts = await Q(`select ${ACC_COLS}, a.EMail as email, a.Address as address from ${ACC_FROM} where a.AccountKey = @key and ${SCOPE_ACC}`, p);
      if (!accounts.length) return { accounts: [], docs: [], lines: [], scope: [{ full: 0 }] };
      const full = agent === 0 || psInt(field(accounts[0], "agent")) === agent ? 1 : 0;
      p.full = full;
      const docs = await Q(`select top 400 ${DOC_COLS} from ${DOC_FROM} where s.AccountKey = @key and s.DocumentID in (${ALL_TYPES}) and s.ValueDate >= '${FROM}'
        and (@full = 1 or s.Agent = @agent) order by s.ValueDate desc, s.ID desc`, p);
      const ids = idList(docs.filter((d) => inList(`${GROUPS.orders},${GROUPS.notes}`, field(d, "type"))));
      const lines = await Q(`select top 2500 ${LINE_COLS} from StockMoves m ${LINE_JOINS} where m.StockID in (${ids})`, {});
      if (full === 0) {
        accounts[0].balance = null;
        accounts[0].balanceCur = null;
      }
      return { accounts, docs, lines, scope: [{ full }] };
    }
    case "docs": {
      const g = psStr(prm.group).toLowerCase();
      const key = Object.keys(GROUPS).find((k) => k === g);
      const types = key ? GROUPS[key] : "";
      if (!types) throw new Error("unknown group");
      p.from = psStr(prm.from).replace(/-/g, "");
      p.to = psStr(prm.to).replace(/-/g, "");
      p.key = psStr(prm.key);
      const docs = await Q(`select top 1500 ${DOC_COLS} from ${DOC_FROM} where s.DocumentID in (${types}) and s.ValueDate >= @from and s.ValueDate < dateadd(day, 1, cast(@to as date))
        and (@key = '' or s.AccountKey = @key) and ${SCOPE_DOC} order by s.ValueDate desc, s.DocNumber desc`, p);
      const lines = await Q(`select top 6000 ${LINE_COLS} from StockMoves m ${LINE_JOINS} where m.StockID in (${idList(docs)})`, {});
      return { docs, lines };
    }
    case "doc": {
      p.id = psInt(prm.id);
      const doc = await Q(`select ${DOC_COLS}, s.Address as address, s.City as city, s.Phone as phone, cast(s.Details as nvarchar(400)) as details, s.ExtraText2 as weight
        from ${DOC_FROM} where s.ID = @id and s.DocumentID in (${ALL_TYPES}) and ${SCOPE_DOC}`, p);
      if (!doc.length) return { doc: [], lines: [], parents: [], children: [] };
      const lines = await Q(`select ${LINE_COLS} from StockMoves m ${LINE_JOINS} where m.StockID = @id order by m.LineNum, m.ID`, { id: p.id });
      const parents = await Q(`select ${DOC_COLS} from ${DOC_FROM} where s.ID in (select b.StockID from StockMoves b where b.ID in (select BaseMoveID from StockMoves where StockID = @id and BaseMoveID > 0)) and s.ID <> @id order by s.ValueDate`, { id: p.id });
      const children = await Q(`select ${DOC_COLS} from ${DOC_FROM} where s.ID in (select c.StockID from StockMoves c where c.BaseMoveID in (select ID from StockMoves where StockID = @id)) and s.ID <> @id order by s.ValueDate`, { id: p.id });
      return { doc, lines, parents, children };
    }
    case "docfull": {
      // read-only discovery of one document's every column (owner only: the site stops anyone else before the request gets here)
      p.id = psInt(prm.id);
      const errors = [];
      const header = await Q(`select s.*, d.DocName as typeName from ${DOC_FROM} where s.ID = @id and s.DocumentID in (${ALL_TYPES}) and ${SCOPE_DOC}`, p);
      if (!header.length) return { header: [], lines: [], definitions: [], exportAddress: [], columns: [], errors: [] };
      const lines = await Q("select m.* from StockMoves m where m.StockID = @id order by m.LineNum, m.ID", { id: p.id });
      let definitions = [];
      try {
        definitions = await Q("select * from DocumentsDef where DocumentID in (35, 36, 119, 120, 135)", {});
      } catch (e) {
        errors.push(`DocumentsDef: ${message(e)}`);
      }
      let exportAddress = [];
      const ea = psStr(field(header[0], "ExportAddr"));
      if (ea && ea !== "0") {
        for (const col of ["ID", "ExportAddr", "ExpAddressID"]) {
          try {
            exportAddress = await Q(`select top 3 e.* from ExportAdress e where e.${col} = @ea`, { ea });
            if (exportAddress.length) break;
          } catch (e) {
            errors.push(`ExportAdress.${col}: ${message(e)}`);
          }
        }
      }
      let columns = [];
      try {
        columns = await Q("select TABLE_NAME as tbl, COLUMN_NAME as col, DATA_TYPE as typ, CHARACTER_MAXIMUM_LENGTH as len from INFORMATION_SCHEMA.COLUMNS where TABLE_NAME in ('Stock', 'StockMoves', 'DocumentsDef', 'ExportAdress') or COLUMN_NAME like '%Extra%' order by TABLE_NAME, ORDINAL_POSITION", {});
      } catch (e) {
        errors.push(`INFORMATION_SCHEMA: ${message(e)}`);
      }
      return { header, lines, definitions, exportAddress, columns, errors };
    }
    case "itemfull": {
      // read-only discovery of up to 10 item cards' every column (owner only: the site stops anyone else before the request gets here)
      const raw = Array.isArray(prm.codes) ? prm.codes : prm.codes === undefined || prm.codes === null ? [] : [prm.codes];
      const codes = [...new Set(raw.map((c) => psStr(c).trim()).filter(Boolean))].slice(0, 10);
      if (!codes.length) return { items: [], columns: [], barcode: [], errors: [] };
      const errors = [];
      const kp = Object.fromEntries(codes.map((c, i) => [`k${i}`, c]));
      let items = [];
      try {
        items = await Q(`select i.* from Items i where i.ItemKey in (${codes.map((_, i) => `@k${i}`).join(",")}) order by i.ID`, kp);
      } catch (e) {
        errors.push(`Items: ${message(e)}`);
      }
      let columns = [];
      try {
        columns = await Q("select COLUMN_NAME as col, DATA_TYPE as typ, CHARACTER_MAXIMUM_LENGTH as len, IS_NULLABLE as nullable, COLUMN_DEFAULT as def from INFORMATION_SCHEMA.COLUMNS where TABLE_NAME = 'Items' order by ORDINAL_POSITION", {});
      } catch (e) {
        errors.push(`INFORMATION_SCHEMA: ${message(e)}`);
      }
      let barcode = [];
      try {
        barcode = await Q("select count(*) as total, sum(case when i.BarCode is null then 1 else 0 end) as nulls, sum(case when i.BarCode = '' then 1 else 0 end) as empties from Items i", {});
      } catch (e) {
        errors.push(`BarCode: ${message(e)}`);
      }
      return { items, columns, barcode, errors };
    }
    case "item": {
      p.key = psStr(prm.key);
      const docs = await Q(`select top 800 ${DOC_COLS} from ${DOC_FROM} where s.DocumentID in (${GROUPS.orders}) and s.ValueDate >= '${FROM}' and ${SCOPE_DOC}
        and s.ID in (select StockID from StockMoves where ItemKey = @key) order by s.ValueDate desc`, p);
      const lines = await Q(`select ${LINE_COLS} from StockMoves m ${LINE_JOINS} where m.ItemKey = @key and m.StockID in (${idList(docs)})`, { key: p.key });
      return { docs, lines };
    }
    case "supply": {
      // ordered against supplied: every order of the customer, its lines, what went out and came back, and his notes not on the lines
      p.key = psStr(prm.key);
      const accounts = await Q(`select a.AccountKey as [key], a.FullName as name, a.City as city, a.Agent as agent, ag.Name as agentName
        from Accounts a left join AgentWarehouseNames ag on ag.Sort = 1 and ag.NameID = a.Agent where a.AccountKey = @key and ${CUSTOMERS} and ${SCOPE_ACC}`, p);
      if (!accounts.length) return { accounts: [], scope: [{ full: 0 }], docs: [], lines: [], children: [], returns: [], loose: [] };
      const full = agent === 0 || psInt(field(accounts[0], "agent")) === agent ? 1 : 0;
      p.full = full;
      const docs = await Q(`select top 1500 s.ID as id, s.DocumentID as type, d.DocName as typeName, s.DocNumber as number, s.ValueDate as date, s.AccountKey as accountKey, s.AccountName as accountName,
          s.ExtraText1 as customerPo, s.Reference as reference, s.Agent as agent, s.DocCancel as cancelled
        from ${DOC_FROM} where s.AccountKey = @key and s.DocumentID in (${GROUPS.orders}) and s.ValueDate >= '${FROM}' and (@full = 1 or s.Agent = @agent) order by s.ValueDate desc, s.ID desc`, p);
      if (!docs.length) return { accounts, scope: [{ full }], docs: [], lines: [], children: [], returns: [], loose: [] };
      const docIds = idList(docs);
      const lines = await Q(`select top 8000 m.ID as id, m.StockID as docId, m.LineNum as line, m.ItemKey as itemKey, m.ItemName as itemName, m.Quantity as qty, cast(m.Details as nvarchar(200)) as details,
          m.AlterNum as alterNum, m.BaseMoveID as baseId, m.DueDate as due, m.ExpireDate as expire, m.CancelBalQuant as closedQty
        from StockMoves m where m.StockID in (${docIds})`, {});
      const children = await Q(`select ${MOVE_COLS} from ${MOVE_FROM} where c.BaseMoveID in (${idList(lines)}) and s.DocumentID in (${NOTES_INV})`, {});
      const loose = await Q(`select top 2000 ${MOVE_COLS} from ${MOVE_FROM} where s.AccountKey = @key and s.DocumentID in (${GROUPS.notes}) and (@full = 1 or s.Agent = @agent)
        and s.ValueDate >= (select min(ValueDate) from Stock where ID in (${docIds})) and c.ID not in (${idList(children)}) order by s.ValueDate desc, c.ID desc`, p);
      const returns = await Q(`select ${MOVE_COLS} from ${MOVE_FROM} where s.DocumentID in (${GROUPS.returns}) and c.BaseMoveID in (${idList([...children, ...loose])})`, {});
      return { accounts, scope: [{ full }], docs, lines, children, returns, loose };
    }
    case "balance": {
      // the balance to supply: the item's last orders, what went out on their lines, what came back, and its notes not on the lines
      const q = psStr(prm.key);
      p.like = itemLike(q);
      p.account = psStr(prm.account);
      const items = await Q(`select top 30 m.ItemKey as itemKey, max(m.ItemName) as itemName, max(m.AlterNum) as alterNum, count(distinct s.ID) as orders, max(s.ValueDate) as lastDate
        from StockMoves m join ${ISSUED} s on s.ID = m.StockID
        where s.DocumentID in (${GROUPS.orders}) and s.ValueDate >= '${FROM}' and ${SCOPE_DOC} and (@account = '' or s.AccountKey = @account) and (m.ItemKey like @like or m.AlterNum like @like)
        group by m.ItemKey order by max(s.ValueDate) desc`, p);
      const keys = pickItemKeys(q, items);
      const none = { items, keys: [], docs: [], lines: [], children: [], returns: [], loose: [] };
      if (!keys.length) return none;
      const kp = {};
      const names = [];
      keys.forEach((k, i) => {
        kp[`k${i}`] = k;
        names.push(`@k${i}`);
      });
      const inKeys = names.join(",");
      Object.assign(p, kp);
      const docs = await Q(`select top 12 ${DOC_COLS} from ${DOC_FROM} where s.DocumentID in (${GROUPS.orders}) and s.ValueDate >= '${FROM}' and ${SCOPE_DOC} and (@account = '' or s.AccountKey = @account)
        and s.ID in (select StockID from StockMoves where ItemKey in (${inKeys})) order by s.ValueDate desc, s.ID desc`, p);
      if (!docs.length) return none;
      const docIds = idList(docs);
      const lines = await Q(`select ${LINE_COLS} from StockMoves m ${LINE_JOINS} where m.ItemKey in (${inKeys}) and m.StockID in (${docIds})`, kp);
      const children = await Q(`select ${MOVE_COLS} from ${MOVE_FROM} where c.BaseMoveID in (${idList(lines)}) and s.DocumentID in (${NOTES_INV})`, {});
      const loose = await Q(`select top 200 ${MOVE_COLS} from ${MOVE_FROM} where c.ItemKey in (${inKeys}) and s.DocumentID in (${GROUPS.notes})
        and s.AccountKey in (select AccountKey from Stock where ID in (${docIds})) and s.ValueDate >= (select min(ValueDate) from Stock where ID in (${docIds}))
        and c.ID not in (${idList(children)}) order by s.ValueDate desc, c.ID desc`, kp);
      const returns = await Q(`select ${MOVE_COLS} from ${MOVE_FROM} where s.DocumentID in (${GROUPS.returns}) and c.BaseMoveID in (${idList([...children, ...loose])})`, {});
      return { items, keys: keys.map((key) => ({ key })), docs, lines, children, returns, loose };
    }
    case "ledger": {
      p.key = psStr(prm.key);
      // a debt: only for a customer the agent is on the card of
      const accounts = await Q(`select ${ACC_COLS} from ${ACC_FROM} where a.AccountKey = @key and (@agent = 0 or a.Agent = @agent)`, p);
      if (!accounts.length) return { accounts: [], totals: [], moves: [] };
      p.dc = await dcLow();
      const totals = await Q(`select sum(case when m.DebitCredit = @dc then m.SuF else 0 end) as sum0, sum(case when m.DebitCredit <> @dc then m.SuF else 0 end) as sum1,
        sum(case when m.DebitCredit = @dc and t.ValueDate < '${FROM}' then m.SuF else 0 end) as open0, sum(case when m.DebitCredit <> @dc and t.ValueDate < '${FROM}' then m.SuF else 0 end) as open1,
        sum(case when m.DebitCredit = @dc and t.ValueDate < '${FROM}' then m.SuFDlr else 0 end) as curOpen0, sum(case when m.DebitCredit <> @dc and t.ValueDate < '${FROM}' then m.SuFDlr else 0 end) as curOpen1
        from JurnalTransMoves m join JurnalTrans t on t.TransID = m.TransID where m.AccountKey = @key`, p);
      const moves = await Q(`select top 3000 t.ValueDate as date, t.DueDate as due, cast(isnull(t.Details, t.Description) as nvarchar(200)) as details, t.Referance as ref, t.DocumentID as docType,
        case when m.DebitCredit = @dc then 0 else 1 end as dc, m.SuF as amount, m.SuFDlr as amountCur, case when m.FullMatch <> 0 then 1 else 0 end as matched
        from JurnalTransMoves m join JurnalTrans t on t.TransID = m.TransID where m.AccountKey = @key and t.ValueDate >= '${FROM}' order by t.ValueDate, t.TransID`, p);
      return { accounts, totals, moves };
    }
    case "debts": {
      p.dc = await dcLow();
      p.today = ymd(now);
      const debts = await Q(`select a.AccountKey as [key], a.FullName as name, ag.Name as agentName, ct.Details as terms, a.Balance as balance, a.DocCurr as docCurr, a.MatchCurr as matchCurr,
          x.sum0, x.sum1, x.overdue0, x.overdue1, x.oldest0, x.oldest1, x.cur0, x.cur1, x.curOverdue1, x.curMoves
        from Accounts a
        left join AgentWarehouseNames ag on ag.Sort = 1 and ag.NameID = a.Agent
        outer apply (select top 1 Details from CreditTerms where CreditTermsCode = a.CreditTermsCode) ct
        left join (select m.AccountKey,
            sum(case when m.DebitCredit = @dc then m.SuF else 0 end) as sum0,
            sum(case when m.DebitCredit <> @dc then m.SuF else 0 end) as sum1,
            sum(case when m.DebitCredit = @dc and m.FullMatch = 0 and isnull(t.DueDate, t.ValueDate) < @today then m.SuF else 0 end) as overdue0,
            sum(case when m.DebitCredit <> @dc and m.FullMatch = 0 and isnull(t.DueDate, t.ValueDate) < @today then m.SuF else 0 end) as overdue1,
            min(case when m.DebitCredit = @dc and m.FullMatch = 0 then isnull(t.DueDate, t.ValueDate) end) as oldest0,
            min(case when m.DebitCredit <> @dc and m.FullMatch = 0 then isnull(t.DueDate, t.ValueDate) end) as oldest1,
            sum(case when m.DebitCredit = @dc then m.SuFDlr else 0 end) as cur0,
            sum(case when m.DebitCredit <> @dc then m.SuFDlr else 0 end) as cur1,
            sum(case when m.DebitCredit <> @dc and m.FullMatch = 0 and isnull(t.DueDate, t.ValueDate) < @today then m.SuFDlr else 0 end) as curOverdue1,
            sum(case when m.SuFDlr <> 0 then 1 else 0 end) as curMoves
          from JurnalTransMoves m join JurnalTrans t on t.TransID = m.TransID group by m.AccountKey) x on x.AccountKey = a.AccountKey
        where ${CUSTOMERS} and a.Balance <> 0 and (@agent = 0 or a.Agent = @agent)`, p);
      return { debts };
    }
    case "agents": {
      if (agent !== 0) throw new Error("agents: all scope only");
      return { agents: await Q("select NameID as no, Name as name, Active as active from AgentWarehouseNames where Sort = 1 order by NameID", {}) };
    }
    case "purchased": {
      // auxiliary items (owner 3.11): without key, the items ordered from suppliers in the last half year, each with its last order;
      // with key, its last purchase at any age. The only supplier data on this channel
      if (agent !== 0) throw new Error("purchased: all scope only");
      const types = (await Q("select DocumentID as id from DocumentsDef where DocName like N'%הזמנ%רכש%' or DocName like N'%הזמנ%ספק%'", {})).map((r) => psInt(field(r, "id")));
      if (!types.length) throw new Error("purchased: no purchase order type in DocumentsDef");
      p.key = psStr(prm.key);
      const items = await Q(`select top 1500 l.itemKey, l.itemName, l.alterNum, l.orders, l.details, l.docId, l.number, l.date, l.lineDue, l.expire, l.extra1, l.extra2, l.baseDate, l.docDue, l.payDate, l.accountKey, l.accountName, l.qty, l.price, l.currency from (
          select m.ItemKey as itemKey, m.ItemName as itemName, m.AlterNum as alterNum, cast(m.Details as nvarchar(200)) as details, s.ID as docId, s.DocNumber as number, s.ValueDate as date, m.DueDate as lineDue, m.ExpireDate as expire, m.ExtraDate1 as extra1, m.ExtraDate2 as extra2, m.BaseDate as baseDate, s.DueDate as docDue, s.PayDate as payDate,
            s.AccountKey as accountKey, s.AccountName as accountName, m.Quantity as qty, m.Price as price, m.CurrencyCode as currency,
            row_number() over (partition by m.ItemKey order by s.ValueDate desc, s.ID desc, m.ID desc) as rn, count(*) over (partition by m.ItemKey) as orders
          from StockMoves m join ${ISSUED} s on s.ID = m.StockID
          where s.DocumentID in (${types.join(",")}) and ((@key = '' and s.ValueDate >= dateadd(month, -6, getdate())) or m.ItemKey = @key) and isnull(s.DocCancel, 0) = 0 and isnull(m.ItemKey, '') <> '') l
        where l.rn = 1 order by l.date desc`, p);
      return { items };
    }
    case "purchasing": {
      // purchasing, part 1: purchase-order lines (code 34) from `from` and every line still open from the last year, with what the
      // receipts (code 23) and the purchase invoices (code 7) took on each. Whole-plant scope only
      if (agent !== 0) throw new Error("purchasing: all scope only");
      const ids = async (code) => (await Q(`select AgentDocComrade as id from DocumentsDefV6 where Version6Code = ${code}`, {})).map((r) => psInt(field(r, "id"))).filter((n) => n > 0);
      const po = await ids(34);
      let rc = await ids(23);
      let iv = await ids(7);
      if (!po.length) throw new Error("purchasing: no purchase order type in DocumentsDefV6");
      if (!rc.length) rc = [0];
      if (!iv.length) iv = [0];
      const inTypes = [...rc, ...iv];
      p.from = exactDay(psStr(prm.from));
      const lines = await Q(`select top 2000 m.ID as lineId, s.ID as docId, s.DocNumber as number, s.ValueDate as date, s.AccountKey as accountKey, s.AccountName as accountName,
          m.LineNum as line, m.ItemKey as itemKey, m.ItemName as itemName, cast(m.Details as nvarchar(200)) as details, m.Quantity as qty, m.SupplyQuantity as openQty,
          m.CancelBalQuant as closedQty, isnull(rc.q, 0) as received, rc.lastDate as receivedAt, m.ExpireDate as expire, m.DueDate as lineDue,
          m.Price as price, m.CurrencyCode as currency, s.CloseType as closeType
        from StockMoves m join ${ISSUED} s on s.ID = m.StockID
        left join (select r.BaseMoveID, sum(r.Quantity) as q, max(rs.ValueDate) as lastDate from StockMoves r join ${ISSUED} rs on rs.ID = r.StockID
                   where r.BaseMoveID > 0 and isnull(rs.DocCancel, 0) = 0 and rs.DocumentID in (${inTypes.join(",")})
                   group by r.BaseMoveID) rc on rc.BaseMoveID = m.ID
        where s.DocumentID in (${po.join(",")}) and isnull(s.DocCancel, 0) = 0 and isnull(m.ItemKey, '') <> ''
          and (s.ValueDate >= @from or (m.SupplyQuantity > 0 and s.ValueDate >= dateadd(year, -1, getdate())))
        order by s.ValueDate desc, s.ID desc, m.LineNum`, p);
      const receipts = await Q(`select top 2000 r.ID as lineId, rs.ID as docId, rs.DocNumber as number, rs.ValueDate as date, rs.AccountKey as accountKey,
          r.BaseMoveID as baseId, r.ItemKey as itemKey, r.Quantity as qty, r.LineNum as line, r.ItemName as itemName, r.Price as price, r.CurrencyCode as currency
        from StockMoves r join ${ISSUED} rs on rs.ID = r.StockID
        where rs.DocumentID in (${rc.join(",")}) and isnull(rs.DocCancel, 0) = 0 and rs.ValueDate >= @from
        order by rs.ValueDate desc, rs.ID desc, r.LineNum`, p);
      const invoices = await Q(`select top 2000 r.ID as lineId, rs.ID as docId, rs.DocNumber as number, rs.ValueDate as date, rs.AccountKey as accountKey,
          r.BaseMoveID as baseId, r.ItemKey as itemKey, r.Quantity as qty, r.LineNum as line, r.Price as price, r.CurrencyCode as currency
        from StockMoves r join ${ISSUED} rs on rs.ID = r.StockID
        where rs.DocumentID in (${iv.join(",")}) and isnull(rs.DocCancel, 0) = 0 and rs.ValueDate >= @from
        order by rs.ValueDate desc, rs.ID desc, r.LineNum`, p);
      return { lines, receipts, invoices };
    }
    case "lines": {
      const raw = Array.isArray(prm.ids) ? prm.ids : prm.ids === undefined || prm.ids === null ? [] : [prm.ids];
      const ids = raw.map(psInt).filter((n) => n > 0).slice(0, 40);
      if (!ids.length) return { lines: [] };
      const lines = await Q(`select ${LINE_COLS}, s.DocNumber as docNumber, s.ValueDate as docDate, s.AccountKey as accountKey, s.AccountName as accountName, s.Currency as docCurrency
        from StockMoves m join ${ISSUED} s on s.ID = m.StockID ${LINE_JOINS} where m.ID in (${ids.join(",")}) and s.DocumentID in (${ALL_TYPES}) and ${SCOPE_DOC}`, p);
      return { lines };
    }
    default:
      throw new Error(`unknown kind ${kind}`);
  }
}

const message = (e) => (e instanceof Error ? e.message : String(e));
