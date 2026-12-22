// Hashavshevet part "queries", the customer accounts study (the owner 13.12.2026). GOLD FLOW will open a new customer's account in
// Hashavshevet when the order is opened, by writing it straight into the table, and the owner set the condition: "רק אם אתה בטוח ובדקת איך
// ניראות הטבלאות של לקוחות אחרים, ולא תשבש שום דבר!". This is that check, run by the server software itself ("זה יכול להיפתר היום עם
// תוכנת השרת!"), the same content as public/hashavshevet/hash-accounts-study.ps1 (PR 539). Read only:
//   • every statement is one SELECT through the host (ErpSql.cs: the guard again, READ UNCOMMITTED, always rolled back, a row cap);
//     nothing the site sent goes into SQL but a company name this computer listed itself, checked and bracketed.
//   • personal columns (name, phone, address, tax id, bank, mail, remarks) never leave with a value: only filled / empty and counts.
//   • related tables are compared by counts per account, never by their rows.
// The site's command erp-read { kind: "accounts-study", company } reaches the module through the watch call (watch.mjs); the text goes
// to POST /api/server/erp-study. The log gets the line count only.
import { listCompanies } from "./erp-read.mjs";
import { sqlGuard } from "./sql-guard.mjs";

export const STUDY_KIND = "accounts-study";
export const STUDY_PATH = "/api/server/erp-study";
/** the answer's cap (the site keeps the same) */
export const STUDY_MAX = 200_000;
/** customers in each sample */
export const SAMPLE = 30;
const COMPANY_RE = /^[A-Za-z0-9_]{1,64}$/;
/** a column about a person or a secret: never a value, only whether it is filled */
export const PERSONAL = /name|phone|tel|fax|mail|addr|city|street|zip|post|country|tax|vat|bank|branch|card|pass|pwd|secret|token|remark|note|comment|contact|idnum|license|mobile|cell|web|url|details/i;
const SKIP_TYPES = new Set(["text", "ntext", "image", "xml", "varbinary", "binary", "timestamp", "rowversion", "sql_variant", "geography", "geometry", "hierarchyid"]);
const TEXT_TYPES = new Set(["char", "varchar", "nchar", "nvarchar"]);
const NAME_RE = /^[\p{L}\p{N}_ $#@.-]{1,128}$/u;

/** the statements of the study, by name; {db} is the checked company, [{t}] / [{c}] a table / column name read from that database */
export const STUDY_SQL = Object.freeze({
  customerCount: `select count(*) as n from {db}.dbo.Accounts where SortGroup between 100 and 199`,
  columns: `select c.column_id as id, c.name, t.name as type, c.max_length as len, c.is_nullable as nullable, c.is_identity as ident, c.is_computed as computed, isnull(d.definition, '') as dflt
from {db}.sys.columns c join {db}.sys.types t on t.user_type_id = c.user_type_id left join {db}.sys.default_constraints d on d.object_id = c.default_object_id
where c.object_id = object_id('{dbq}.dbo.Accounts') order by c.column_id`,
  indexes: `select i.name, i.type_desc as type, i.is_primary_key as pk, i.is_unique as uq,
  stuff((select ', ' + c.name from {db}.sys.index_columns ic join {db}.sys.columns c on c.object_id = ic.object_id and c.column_id = ic.column_id where ic.object_id = i.object_id and ic.index_id = i.index_id order by ic.key_ordinal for xml path('')), 1, 2, '') as cols
from {db}.sys.indexes i where i.object_id = object_id('{dbq}.dbo.Accounts') and i.type > 0 order by i.index_id`,
  triggers: `select t.name, t.is_disabled as disabled, t.is_instead_of_trigger as insteadOf, isnull(m.definition, '') as code
from {db}.sys.triggers t left join {db}.sys.sql_modules m on m.object_id = t.object_id where t.parent_id = object_id('{dbq}.dbo.Accounts')`,
  foreignKeys: `select f.name, object_name(f.parent_object_id, db_id('{dbn}')) as child, object_name(f.referenced_object_id, db_id('{dbn}')) as parent, f.is_disabled as disabled
from {db}.sys.foreign_keys f where f.parent_object_id = object_id('{dbq}.dbo.Accounts') or f.referenced_object_id = object_id('{dbq}.dbo.Accounts')`,
  checks: `select name, definition, is_disabled as disabled from {db}.sys.check_constraints where parent_object_id = object_id('{dbq}.dbo.Accounts')`,
  permission: `select suser_sname() as who, has_perms_by_name('{dbn}.dbo.Accounts', 'OBJECT', 'INSERT') as canInsert, has_perms_by_name('{dbn}.dbo.Accounts', 'OBJECT', 'SELECT') as canSelect`,
  related: `select s.name as sch, t.name as tbl, c.name as col, ty.name as type, (select sum(p.rows) from {db}.sys.partitions p where p.object_id = t.object_id and p.index_id in (0, 1)) as n
from {db}.sys.columns c join {db}.sys.tables t on t.object_id = c.object_id join {db}.sys.schemas s on s.schema_id = t.schema_id join {db}.sys.types ty on ty.user_type_id = c.user_type_id
where (c.name like '%AccountKey%' or c.name in ('AccKey', 'Account', 'CustKey', 'CustomerKey', 'AccountID')) and t.name <> 'Accounts' order by t.name, c.name`,
  hasTable: `select count(*) as n from {db}.sys.tables t join {db}.sys.schemas s on s.schema_id = t.schema_id where s.name = 'dbo' and t.name = @t`,
  newest: `select top (@n) a.AccountKey as k from {db}.dbo.Accounts a where a.SortGroup between 100 and 199 order by {order}`,
  idle: `select top (@n) a.AccountKey as k from {db}.dbo.Accounts a where a.SortGroup between 100 and 199{noDocs} order by {order}`,
  perAccount: `select [{c}] as k, count(*) as n from {db}.[{s}].[{t}] where [{c}] in ({keys}) group by [{c}]`,
  groups: `select SortGroup as g, count(*) as n from {db}.dbo.Accounts group by SortGroup order by SortGroup`,
  profile: `select count(*) as n, sum(case when [{c}] is null or ltrim(rtrim(cast([{c}] as nvarchar(4000)))) in ('', '0') then 0 else 1 end) as filled, count(distinct [{c}]) as d from {db}.dbo.Accounts where {where}`,
  values: `select top 6 cast([{c}] as nvarchar(200)) as v, count(*) as n from {db}.dbo.Accounts where {where} group by [{c}] order by count(*) desc`,
  keyRange: `select count(*) as n, min(AccountKey) as lo, max(AccountKey) as hi from {db}.dbo.Accounts where len(AccountKey) = 5 and AccountKey not like '%[^0-9]%' and AccountKey between '10000' and '19999'`,
  keyLengths: `select len(AccountKey) as l, count(*) as n from {db}.dbo.Accounts where SortGroup between 100 and 199 group by len(AccountKey) order by l`,
  topKeys: `select top 20 a.AccountKey as k, a.SortGroup as g, case when exists (select 1 from {db}.dbo.Accounts b where b.AccountKey = cast(cast(a.AccountKey as int) + 1 as varchar(6))) then 'taken' else 'free' end as nextKey
from {db}.dbo.Accounts a where len(a.AccountKey) = 5 and a.AccountKey not like '%[^0-9]%' and a.AccountKey between '10000' and '19999' order by a.AccountKey desc`,
  pick: `select top 1 cast(a.AccountKey as int) + 1 as k from {db}.dbo.Accounts a where len(a.AccountKey) = 5 and a.AccountKey not like '%[^0-9]%' and a.AccountKey between '10000' and '19998'
and not exists (select 1 from {db}.dbo.Accounts b where b.AccountKey = cast(cast(a.AccountKey as int) + 1 as varchar(6))) order by a.AccountKey desc`,
  m00441: `select AccountKey as k, SortGroup as g, FullName as name from {db}.dbo.Accounts where replace(replace(isnull(TaxFileNum, ''), '-', ''), ' ', '') = @tax or FullName like @name`,
  writers: `select o.type_desc as type, s.name + '.' + o.name as name from {db}.sys.sql_modules m join {db}.sys.objects o on o.object_id = m.object_id join {db}.sys.schemas s on s.schema_id = o.schema_id
where m.definition like '%insert%Accounts%' or m.definition like '%update%Accounts%' order by o.type_desc, o.name`,
  sequences: `select name, cast(current_value as varchar(40)) as v from {db}.sys.sequences`,
});

/** a statement with the company and the names put in; every name is checked first, and the result must pass the guard */
export function studySql(name, company, names = {}) {
  const t = STUDY_SQL[name];
  if (!t || !COMPANY_RE.test(company)) throw new Error("not an allowed statement");
  let text = t.replaceAll("{db}", `[${company}]`).replaceAll("{dbq}", `[${company}]`).replaceAll("{dbn}", company);
  for (const [k, v] of Object.entries(names)) {
    if (k === "keys") {
      if (!/^@k\d+(, @k\d+)*$/.test(v)) throw new Error("keys");
    } else if (k === "noDocs" || k === "order" || k === "where") {
      if (!ALLOWED_FRAGMENTS[k](v)) throw new Error(k);
    } else if (!NAME_RE.test(v) || v.includes("]")) throw new Error(`name ${k}`);
    text = text.replaceAll(`{${k}}`, v);
  }
  if (/\{[a-z]+\}/.test(text)) throw new Error("a name was not put in");
  const why = sqlGuard(text);
  if (why) throw new Error(`guard: ${why}`);
  return text;
}

/** the only fragments put into a statement besides names: built here, never from the site */
const ALLOWED_FRAGMENTS = {
  order: (v) => /^(a\.\[[\p{L}\p{N}_]{1,128}\] desc|a\.AccountKey desc)$/u.test(v),
  noDocs: (v) => /^( and not exists \(select 1 from \[[A-Za-z0-9_]{1,64}\]\.dbo\.(Stock|JurnalTransMoves) x where x\.AccountKey = a\.AccountKey\))*$/.test(v),
  where: (v) => v === "SortGroup between 100 and 199" || /^AccountKey in \(@k\d+(, @k\d+)*\)$/.test(v),
};

const msg = (e) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
const show = (v) => (v === null || v === undefined ? "NULL" : String(v));
const mask = (text) => String(text ?? "").replace(/(pass(word)?|pwd|סיסמ[הא]|token|secret|user\s*id)\s*[=:]\s*\S+/gi, "$1=***");
function keyParams(keys) {
  const params = {};
  keys.forEach((k, i) => (params[`k${i}`] = String(k)));
  return { params, list: keys.map((_, i) => `@k${i}`).join(", ") };
}

/** the company to study: the one asked (if this computer has it), else the one with the most customer accounts */
async function pickCompany(q, asked, lines) {
  const list = await listCompanies(q);
  if (asked) return COMPANY_RE.test(asked) && list.includes(asked) ? asked : null;
  let best = null;
  let most = -1;
  for (const c of list) {
    try {
      const n = Number((await q(studySql("customerCount", c), {}))[0]?.n ?? 0);
      lines.push(`company ${c}: ${n} customer accounts`);
      if (n > most) [best, most] = [c, n];
    } catch {
      lines.push(`company ${c}: no dbo.Accounts`);
    }
  }
  return best;
}

/**
 * The study: { id, company } from the site → { id, ok, company, text } or { id, ok: false, error }. `q(sql, params)` is the module's
 * SQL (the host checks and runs it read only). A failed section is written as "! <reason>" and the rest goes on.
 */
export async function runAccountsStudy(req, q, now = () => new Date()) {
  const id = String(req?.id ?? "");
  const lines = [];
  const add = (l) => lines.push(String(l));
  const section = async (title, body) => {
    add("");
    add(`=== ${title} ===`);
    try {
      await body();
    } catch (e) {
      add(`! ${msg(e)}`);
    }
  };
  try {
    const company = await pickCompany(q, String(req?.company ?? ""), lines);
    if (!company) return { id, ok: false, error: "company" };
    const run = (name, params = {}, names = {}) => q(studySql(name, company, names), params);
    lines.unshift(`GOLD FLOW accounts study (read only, GOLD FLOW Server) · ${now().toISOString()} · ${company}`);

    let columns = [];
    await section("A1. dbo.Accounts columns (id · name · type · length · null · identity · computed · default)", async () => {
      const rows = await run("columns");
      columns = rows.map((r) => ({ name: String(r.name), type: String(r.type), ident: Boolean(r.ident), computed: Boolean(r.computed) }));
      for (const r of rows) add(`${r.id} ${r.name} ${r.type} ${r.len} ${r.nullable ? "null" : "NOT NULL"}${r.ident ? " IDENTITY" : ""}${r.computed ? " COMPUTED" : ""} default=${r.dflt}`);
      add(`columns: ${rows.length}`);
    });
    await section("A2. keys and indexes", async () => {
      const rows = await run("indexes");
      for (const r of rows) add(`${r.name} · ${r.type} · pk=${show(r.pk)} unique=${show(r.uq)} · (${r.cols})`);
      if (!rows.length) add("(no index)");
    });
    await section("A3. triggers on dbo.Accounts (with their code)", async () => {
      const rows = await run("triggers");
      if (!rows.length) add("(no trigger)");
      for (const r of rows) {
        add(`--- ${r.name} disabled=${show(r.disabled)} insteadOf=${show(r.insteadOf)}`);
        add(mask(r.code));
      }
    });
    await section("A4. foreign keys and check constraints", async () => {
      const fks = await run("foreignKeys");
      if (!fks.length) add("(no foreign key)");
      for (const r of fks) add(`FK ${r.name}: ${r.child} -> ${r.parent} disabled=${show(r.disabled)}`);
      const chk = await run("checks");
      if (!chk.length) add("(no check constraint)");
      for (const r of chk) add(`CHECK ${r.name} disabled=${show(r.disabled)}: ${r.definition}`);
    });
    await section("A5. INSERT permission on dbo.Accounts for this service's account (asked of SQL, nothing is tried)", async () => {
      const r = (await run("permission"))[0] ?? {};
      add(`user ${show(r.who)}: insert=${show(r.canInsert)} select=${show(r.canSelect)}`);
    });

    const related = [];
    await section("B. tables with an account column (and their row count)", async () => {
      const rows = await run("related");
      for (const r of rows) {
        add(`${r.sch}.${r.tbl}.${r.col} (${r.type}) rows=${show(r.n)}`);
        if (TEXT_TYPES.has(String(r.type)) && NAME_RE.test(String(r.sch)) && NAME_RE.test(String(r.tbl)) && NAME_RE.test(String(r.col))) related.push({ s: String(r.sch), t: String(r.tbl), c: String(r.col) });
      }
      add(`tables: ${rows.length} (compared below: ${related.length} with a text key)`);
    });

    const ident = columns.find((c) => c.ident && NAME_RE.test(c.name) && !c.name.includes("]"));
    const order = ident ? `a.[${ident.name}] desc` : "a.AccountKey desc";
    let noDocs = "";
    for (const t of ["Stock", "JurnalTransMoves"]) {
      try {
        if (Number((await run("hasTable", { t }))[0]?.n ?? 0) > 0) noDocs += ` and not exists (select 1 from [${company}].dbo.${t} x where x.AccountKey = a.AccountKey)`;
      } catch {
        // without the table the sample is only "newest"
      }
    }
    const keysOf = async (name, names) => {
      try {
        return (await run(name, { n: SAMPLE }, names)).map((r) => String(r.k ?? "")).filter(Boolean);
      } catch (e) {
        add(`! ${name}: ${msg(e)}`);
        return [];
      }
    };
    const newest = await keysOf("newest", { order });
    const idle = await keysOf("idle", { order, noDocs });
    await section(`C. rows per related table: the ${newest.length} newest customers (by ${order}) | the ${idle.length} newest with no document and no ledger move`, async () => {
      add(`newest customer keys: ${newest.join(", ")}`);
      add(`newest with no documents: ${idle.join(", ")}`);
      add("table.column : newest - how many have rows (min-max rows each) | no-documents - how many have rows (min-max)");
      for (const rel of related) {
        const parts = [];
        for (const set of [newest, idle]) {
          if (!set.length) {
            parts.push("(none)");
            continue;
          }
          const kp = keyParams(set);
          try {
            const rows = await run("perAccount", kp.params, { s: rel.s, t: rel.t, c: rel.c, keys: kp.list });
            const counts = rows.map((r) => Number(r.n) || 0);
            const min = counts.length === set.length ? Math.min(...counts) : 0;
            const max = counts.length ? Math.max(...counts) : 0;
            parts.push(`${rows.length}/${set.length} (${min}-${max})`);
          } catch (e) {
            parts.push(`! ${msg(e)}`);
          }
        }
        add(`${rel.s}.${rel.t}.${rel.c} : ${parts.join(" | ")}`);
      }
    });

    await section("D. dbo.Accounts column profile: newest | no-documents | all customers (sort group 100-199)", async () => {
      add(`customers in sort group 100-199: ${show((await run("customerCount"))[0]?.n)}`);
      add(`all sort groups: ${(await run("groups")).map((r) => `${r.g}=${r.n}`).join(", ")}`);
      add("column : filled/rows, distinct (values when short and not personal)");
      const sets = [
        { label: "newest", keys: newest },
        { label: "no-docs", keys: idle },
        { label: "all", keys: null },
      ];
      for (const c of columns) {
        if (SKIP_TYPES.has(c.type) || !NAME_RE.test(c.name) || c.name.includes("]")) {
          add(`${c.name} (${c.type}): not compared`);
          continue;
        }
        const parts = [];
        for (const s of sets) {
          if (s.keys && !s.keys.length) {
            parts.push(`${s.label} -`);
            continue;
          }
          const kp = s.keys ? keyParams(s.keys) : { params: {}, list: "" };
          const where = s.keys ? `AccountKey in (${kp.list})` : "SortGroup between 100 and 199";
          try {
            const r = (await run("profile", kp.params, { c: c.name, where }))[0] ?? {};
            let part = `${s.label} ${show(r.filled)}/${show(r.n)} d=${show(r.d)}`;
            const d = Number(r.d) || 0;
            if (d > 0 && d <= 6) {
              if (PERSONAL.test(c.name)) part += " (personal: values not shown)";
              else part += ` [${(await run("values", kp.params, { c: c.name, where })).map((v) => `${v.v === null ? "NULL" : `'${v.v}'`}x${v.n}`).join(" ")}]`;
            }
            parts.push(part);
          } catch (e) {
            parts.push(`${s.label} ! ${msg(e)}`);
          }
        }
        add(`${c.name}: ${parts.join(" | ")}`);
      }
    });

    await section("E. customer keys 10000-19999", async () => {
      const r = (await run("keyRange"))[0] ?? {};
      add(`taken: ${show(r.n)}, lowest ${show(r.lo)}, highest ${show(r.hi)}`);
      add(`customer key lengths: ${(await run("keyLengths")).map((x) => `${x.l} chars=${x.n}`).join(", ")}`);
      for (const t of await run("topKeys")) add(`${t.k} sort=${t.g} next=${t.nextKey}`);
      const p = await run("pick");
      add(`GOLD FLOW would pick (before keys already on GOLD FLOW cards): ${p.length ? show(p[0].k) : "none"}`);
    });
    await section("F. M00441 (tax id 519000012, לקוח לא): an account already?", async () => {
      const rows = await run("m00441", { tax: "519000012", name: "%לקוח לא%" });
      if (!rows.length) add("no account with this tax id or a name with לקוח לא");
      for (const r of rows) add(`${r.k} sort=${r.g} ${r.name}`);
    });
    await section("G. procedures / functions / views / triggers whose code writes dbo.Accounts (names only)", async () => {
      const rows = await run("writers");
      if (!rows.length) add("(none)");
      for (const r of rows) add(`${r.type} ${r.name}`);
      const seq = await run("sequences");
      add(`sequences: ${seq.length ? seq.map((s) => `${s.name}=${s.v}`).join(", ") : "(none)"}`);
    });
    let text = lines.join("\r\n");
    if (text.length > STUDY_MAX) text = `${text.slice(0, STUDY_MAX)}\r\n[...cut...]`;
    return { id, ok: true, company, text };
  } catch (e) {
    return { id, ok: false, error: msg(e) };
  }
}

/** what the study leaves in the log: the line count only */
export const studyLogLine = (r) => (r.ok ? `accounts study of ${r.company}: ${r.text.split("\r\n").length} lines` : `accounts study failed: ${r.error}`);
