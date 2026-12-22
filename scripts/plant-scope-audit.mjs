#!/usr/bin/env node
/**
 * Plant scope audit (multi-plant push, 8.12.2026): GOLD FLOW hosts other factories as plants in the same database, so every SQL statement
 * a server path runs on a plant-scoped table must be bound to the caller's plant. This check reads every SQL tagged template in src/
 * (TypeScript AST, not a regex over files) and gives each plant-scoped table it touches a verdict:
 *
 *   ok        the table's alias has a `plant_id` condition (`alias.plant_id`, or bare `plant_id` when it is the only plant table), or it is
 *             joined by an id column (`x.id = y.x_id`, `x_id in (select id from …)`) to a table that has one, or the row's id came from
 *             an earlier statement in the same function that was scoped (same `${param}`, or a variable read from such a statement);
 *   reviewed  none of the above, and `scripts/plant-scope-allow.json` says why that is fine ("file#function#table" → reason);
 *   FIX       none of the above and not reviewed: CI fails (scripts/plant-scope-audit.test.mjs) until the code adds the plant condition at the
 *             source, or the allow-list gets the entry with a real reason.
 *
 * A `plant_id = ${…}` bound to the request body (`data.plantId`, `input.plantId`) is FIX too: the plant comes from the session (the
 * member), never from the browser.
 *
 * Plant-scoped tables are read from migrations/ (`create table … plant_id …`, `alter table … add column plant_id`), plus CHILD tables that
 * have no plant_id of their own and are scoped through their parent.
 *
 *   node scripts/plant-scope-audit.mjs            the table of everything not plainly ok, and the counts; exit 1 on any FIX or stale entry
 *   node scripts/plant-scope-audit.mjs --all      every (file, function, table) with its verdict
 *   node scripts/plant-scope-audit.mjs --json     the same as JSON
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ts = createRequire(import.meta.url)("typescript");

/** tables with no plant_id column, scoped through a parent row: table → the parent id column */
export const CHILD = {
  route_steps: "work_order_id",
  delivery_lines: "delivery_id",
  machine_grants: "machine_id",
  agent_link_uses: "link_id",
  connector_enrollments: "agent_id",
  meal_relay_workers: "worker_id",
  server_commands: "server_id",
};

const SQL_START = /^\s*(?:--[^\n]*\n\s*)*(select|with|insert|update|delete)\b/i;

/** plant-scoped tables from the migrations: every table that has (or gets) a plant_id column */
export function plantTablesFrom(texts) {
  const tables = new Set();
  for (const text of texts) {
    const sql = text.replace(/--[^\n]*/g, "");
    for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)"?\s*\(/gi)) {
      // the body: up to the matching parenthesis
      let depth = 0;
      let i = m.index + m[0].length - 1;
      const start = i;
      for (; i < sql.length; i++) {
        if (sql[i] === "(") depth++;
        else if (sql[i] === ")" && --depth === 0) break;
      }
      if (/(^|[\s,(])plant_id\s/i.test(sql.slice(start, i))) tables.add(m[1].toLowerCase());
    }
    for (const m of sql.matchAll(/alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)"?([^;]*)/gi)) {
      if (/add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?plant_id\b/i.test(m[2])) tables.add(m[1].toLowerCase());
      const renamed = /rename\s+to\s+"?([a-z_][a-z0-9_]*)/i.exec(m[2]);
      if (renamed && tables.has(m[1].toLowerCase())) tables.add(renamed[1].toLowerCase());
    }
    // a view that carries plant_id (people_names)
    for (const m of sql.matchAll(/create\s+(?:or\s+replace\s+)?view\s+"?([a-z_][a-z0-9_]*)"?\s+as([^;]*)/gi)) {
      if (/\bplant_id\b/i.test(m[2])) tables.add(m[1].toLowerCase());
    }
    for (const m of sql.matchAll(/drop\s+table\s+(?:if\s+exists\s+)?([a-z_][a-z0-9_,\s]*)/gi)) {
      for (const t of m[1].split(",")) tables.delete(t.trim().toLowerCase());
    }
  }
  return tables;
}

export function repoPlantTables(dir = "migrations") {
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  return plantTablesFrom(files.map((f) => readFileSync(join(dir, f), "utf8")));
}

const NOT_ALIAS = new Set(
  "where on set using left right inner outer full cross join order group limit offset values select returning natural lateral as union except intersect having window for into default do and or not when then else end with".split(" "),
);

/** the SQL text of a tagged template, each `${expr}` as `$(expr)` */
function templateText(tpl, sf) {
  if (ts.isNoSubstitutionTemplateLiteral(tpl)) return { text: tpl.text, params: [] };
  let text = tpl.head.text;
  const params = [];
  for (const span of tpl.templateSpans) {
    const e = span.expression.getText(sf);
    params.push(e);
    text += `$(${e})` + span.literal.text;
  }
  return { text, params };
}

/** strip comments and string literals (so 'plant_id' in a string is not a condition) */
function clean(sql) {
  return sql.replace(/--[^\n]*/g, " ").replace(/'(?:[^']|'')*'/g, "''");
}

/**
 * Each plant-scoped table a statement touches, and whether it is covered.
 * @returns {{ table: string, alias: string, covered: boolean, fromInput: boolean }[]}
 */
export function analyseSql(sqlText, plantTables) {
  const sql = clean(sqlText).toLowerCase();
  const ctes = new Set([...sql.matchAll(/(?:with|,)\s*(?:recursive\s+)?([a-z_][a-z0-9_]*)\s+as\s+(?:materialized\s+|not\s+materialized\s+)?\(/g)].map((m) => m[1]));
  const occ = [];
  const re = /\b(from|join|update|into|delete\s+from)\s+(?:only\s+)?"?([a-z_][a-z0-9_]*)"?(?:\s+(?:as\s+)?([a-z_][a-z0-9_]*))?/g;
  for (const m of sql.matchAll(re)) {
    const table = m[2];
    if (ctes.has(table)) continue;
    if (!plantTables.has(table) && !(table in CHILD)) continue;
    // `from x(…)` is a function call, not a table
    if (sql[m.index + m[0].length] === "(" && !m[3]) continue;
    const alias = m[3] && !NOT_ALIAS.has(m[3]) ? m[3] : table;
    occ.push({ table, alias, kw: m[1], at: m.index, end: m.index + m[0].length });
  }
  if (!occ.length) return [];
  // a plant condition binds plant_id to a value: a parameter `$(…)`, `any($(…))`, or a subquery (`in (select plant_id from members …)`).
  // Only mentioning the column (in the select list) is not one, and `a.plant_id = b.plant_id` only carries a bound side to the other.
  const BOUND = String.raw`(?:\$\(|any\s*\(|\(\s*select\b)`;
  const boundCol = (prefix) =>
    new RegExp(String.raw`${prefix}plant_id\s*(?:=|\bin\b)\s*${BOUND}`).test(sql) || new RegExp(String.raw`\$\([^()]*(?:\([^()]*\)[^()]*)*\)\s*=\s*${prefix}plant_id\b`).test(sql);
  // the innermost parenthesis group of each position: a bare condition belongs to the tables of its own (sub)query
  const group = [];
  for (let i = 0, stack = [-1]; i < sql.length; i++) {
    if (sql[i] === "(") stack.push(i);
    group[i] = stack[stack.length - 1];
    if (sql[i] === ")" && stack.length > 1) stack.pop();
  }
  const bareRe = new RegExp(String.raw`(?:^|[^a-z0-9_."])plant_id\s*(?:=|\bin\b)\s*${BOUND}|\$\([^()]*(?:\([^()]*\)[^()]*)*\)\s*=\s*plant_id\b`, "g");
  const bareGroups = new Set([...sql.matchAll(bareRe)].map((m) => group[m.index + m[0].indexOf("plant_id")]));
  const bareBound = bareGroups.size > 0;
  const plantTableCount = occ.filter((o) => plantTables.has(o.table)).length;
  /** plant tables of the same (sub)query as a bare condition: when it is the only one there, the condition is its */
  const bareOwn = (o) => bareGroups.has(group[o.at]) && occ.filter((x) => plantTables.has(x.table) && group[x.at] === group[o.at]).length === 1;
  const covered = new Set();
  for (const o of occ) {
    if (!plantTables.has(o.table)) continue;
    const names = o.alias !== o.table ? [o.alias, o.table] : [o.alias];
    if (names.some((n) => boundCol(String.raw`\b${n}\.`))) covered.add(o.alias);
    // an insert's own column list
    else if (o.kw === "into" && /^\s*\(([^)]*)\)/.exec(sql.slice(o.end))?.[1].split(",").some((c) => c.trim().replace(/"/g, "") === "plant_id")) covered.add(o.alias);
    // a bare condition: the only plant table of the statement, or an update's / delete's own where
    else if (bareBound && (plantTableCount === 1 || o.kw === "update" || o.kw.startsWith("delete") || bareOwn(o))) covered.add(o.alias);
  }
  // a.plant_id = b.plant_id: the plant goes from a bound side to the other
  const plantEdges = [...sql.matchAll(/\b([a-z_][a-z0-9_]*)\.plant_id\s*=\s*([a-z_][a-z0-9_]*)\.plant_id\b/g)].map((m) => [m[1], m[2]]);
  // id joins: a.id = b.x_id / a.x_id = b.id / a.x_id = b.x_id
  const edges = [];
  for (const m of sql.matchAll(/\b([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*=\s*([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)/g)) {
    const [, a, ca, b, cb] = m;
    const idish = (c) => c === "id" || c.endsWith("_id") || c === "wo_no" || c === "order_code";
    if ((idish(ca) || idish(cb)) && ca !== "plant_id" && cb !== "plant_id") edges.push([a, b]);
  }
  // x_id in (select id from t …) / x_id = any(select …) / exists (… where t.id = x.y_id) is caught above
  for (const m of sql.matchAll(/(?:\b([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*_id|id)\s*(?:=\s*any\s*\(|=|in)\s*\(\s*select\s+(?:distinct\s+)?(?:[a-z_][a-z0-9_]*\.)?[a-z_]*id\s+from\s+"?([a-z_][a-z0-9_]*)"?(?:\s+(?:as\s+)?([a-z_][a-z0-9_]*))?/g)) {
    const outer = m[1] ?? occ.find((o) => o.at < m.index)?.alias ?? occ[0].alias;
    const innerAlias = m[4] && !NOT_ALIAS.has(m[4]) ? m[4] : m[3];
    edges.push([outer, innerAlias]);
  }
  // an insert … select: the inserted rows come from the select
  const insert = occ.find((o) => o.kw === "into");
  if (insert && /\)\s*(?:select|with)\b/.test(sql.slice(insert.end))) for (const o of occ) if (o !== insert) edges.push([insert.alias, o.alias]);
  // a child table with no plant_id: covered by its parent id joined to a covered row (an edge), or by an `in (select id …)` subquery
  let grew = true;
  while (grew) {
    grew = false;
    for (const [a, b] of [...edges, ...plantEdges]) {
      if (covered.has(a) && !covered.has(b) && occ.some((o) => o.alias === b)) {
        covered.add(b);
        grew = true;
      }
      if (covered.has(b) && !covered.has(a) && occ.some((o) => o.alias === a)) {
        covered.add(a);
        grew = true;
      }
    }
  }
  const fromInput = /plant_id\s*(?:=|in)\s*\$\((?:data|input|body|payload|req|args|params|query)\b/.test(sql);
  const seen = new Set();
  const out = [];
  for (const o of occ) {
    const key = `${o.table}|${o.alias}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ table: o.table, alias: o.alias, covered: covered.has(o.alias) && !fromInput, fromInput });
  }
  return out;
}

/** the name a statement is reported under: the top-level declaration (server function, exported function, const) that holds it */
function ownerOf(node, sf) {
  let top = node;
  let inner = "";
  for (let n = node; n; n = n.parent) {
    if (!inner && (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) inner = n.name.getText(sf);
    if (n.parent && ts.isSourceFile(n.parent)) top = n;
  }
  let name = "(top)";
  if (ts.isFunctionDeclaration(top) && top.name) name = top.name.text;
  else if (ts.isVariableStatement(top)) name = top.declarationList.declarations.map((d) => d.name.getText(sf)).join(",");
  else if (ts.isExportAssignment(top)) name = "default";
  else if (ts.isClassDeclaration(top) && top.name) name = top.name.text;
  return { name, inner, top };
}

/** the nearest function body around a node (where "earlier in the same function" is looked for) */
function scopeOf(node) {
  for (let n = node.parent; n; n = n.parent) if (ts.isFunctionLike(n) && n.body) return n;
  return node.getSourceFile();
}

/** the root identifier of a parameter expression: `wo.id` → wo, `row[0].id` → row, `String(x)` → x */
function rootOf(expr) {
  const m = /^\s*(?:[A-Za-z_$][\w$]*\()?\s*([A-Za-z_$][\w$]*)/.exec(expr);
  return m ? m[1] : "";
}

/**
 * Every plant-scoped table touched in one source file.
 * @returns {{ file: string, fn: string, line: number, table: string, verdict: "ok" | "resolved" | "FIX", why: string }[]}
 */
export function auditSource(file, text, plantTables) {
  if (!SQL_START.test(text) && !/`\s*(select|with|insert|update|delete)\b/i.test(text)) return [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  /** statements per function scope, in source order: { node, params, covered: boolean (every plant table covered), vars } */
  const stmts = [];
  const visit = (n) => {
    if (ts.isTaggedTemplateExpression(n)) {
      const { text: sqlText, params } = templateText(n.template, sf);
      if (SQL_START.test(sqlText)) stmts.push({ node: n, sqlText, params, tables: analyseSql(sqlText, plantTables) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!stmts.length) return [];
  // identifiers that hold a scoped result: declared from a statement with a plant_id condition (const x = await sql`…`, const [x] = …),
  // or derived from one (const ids = rows.map((r) => r.id), for (const r of rows), rows.map((r) => …) callback parameters). Per scope.
  const scoped = new Set();
  const namesOf = (b, out = []) => {
    if (ts.isIdentifier(b)) out.push(b.text);
    else if (ts.isObjectBindingPattern(b) || ts.isArrayBindingPattern(b)) for (const el of b.elements) if (!ts.isOmittedExpression(el)) namesOf(el.name, out);
    return out;
  };
  const isScopedName = (name, at) => {
    for (let sc = scopeOf(at); sc; sc = ts.isSourceFile(sc) ? null : scopeOf(sc)) if (scoped.has(`${sc.pos}:${name}`)) return true;
    return false;
  };
  const mentionsScoped = (expr) => {
    let hit = false;
    const walk = (n) => {
      if (hit) return;
      if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && isScopedName(n.text, n)) hit = true;
      else if (ts.isTaggedTemplateExpression(n)) {
        const st = stmts.find((x) => x.node === n);
        if (st && st.tables.some((t) => t.covered)) hit = true;
      }
      ts.forEachChild(n, walk);
    };
    walk(expr);
    return hit;
  };
  /** [declaring node (for its scope), names, source expression] */
  const decls = [];
  const collectDecls = (n) => {
    if (ts.isVariableDeclaration(n) && n.initializer) decls.push([n, namesOf(n.name), n.initializer]);
    else if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && ts.isVariableDeclarationList(n.initializer)) {
      for (const d of n.initializer.declarations) decls.push([n.statement, namesOf(d.name), n.expression]);
    } else if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isCallExpression(n.parent) && ts.isPropertyAccessExpression(n.parent.expression)) {
      // rows.map((r) => …), rows.forEach(…), rows.filter(…): the callback's parameters come from rows
      const names = n.parameters.flatMap((p) => namesOf(p.name));
      if (names.length && n.body) decls.push([n.body, names, n.parent.expression.expression]);
    } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) decls.push([n, [n.left.text], n.right]);
    ts.forEachChild(n, collectDecls);
  };
  collectDecls(sf);
  for (let pass = 0, grew = true; grew && pass < 6; pass++) {
    grew = false;
    for (const [at, names, src] of decls) {
      if (!mentionsScoped(src)) continue;
      // a callback's parameters live in the callback; everything else in the function around the declaration
      const scopeNode = ts.isFunctionLike(at.parent) && at.parent.body === at ? at.parent : scopeOf(at);
      for (const name of names) {
        const key = `${scopeNode.pos}:${name}`;
        if (!scoped.has(key)) {
          scoped.add(key);
          grew = true;
        }
      }
    }
  }
  const out = [];
  stmts.forEach((s, i) => {
    if (!s.tables.length) return;
    const { name, inner } = ownerOf(s.node, sf);
    const scope = scopeOf(s.node);
    const line = sf.getLineAndCharacterOfPosition(s.node.getStart(sf)).line + 1;
    const scopedBeforeAny = stmts.slice(0, i).filter((p) => p.tables.some((t) => t.covered) && isInside(p.node, scope));
    for (const t of s.tables) {
      let verdict = "ok";
      let why = t.covered ? "plant_id condition" : "";
      if (!t.covered) {
        verdict = "FIX";
        why = t.fromInput ? "plant_id bound to the request body" : "no plant_id condition";
        if (!t.fromInput) {
          // the id came from an earlier scoped statement in the same function: same parameter, or a variable read from one
          const sameParam = s.params.find((p) => scopedBeforeAny.some((b) => b.params.includes(p)) && !/plant/i.test(p));
          const fromVar = s.params.find((p) => {
            const root = rootOf(p);
            return Boolean(root) && isScopedName(root, s.node);
          });
          if (sameParam || fromVar) {
            verdict = "resolved";
            why = `id resolved by a scoped statement earlier in the function (${sameParam ?? fromVar})`;
          }
        }
      }
      out.push({ file, fn: inner && inner !== name ? `${name}>${inner}` : name, line, table: t.table, verdict, why });
    }
  });
  return out;
}

function isInside(node, scope) {
  for (let n = node; n; n = n.parent) if (n === scope) return true;
  return false;
}

export function siteFiles() {
  return execFileSync("git", ["ls-files", "src"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) && !/\.check\.ts$/.test(f));
}

export function loadAllow(path = "scripts/plant-scope-allow.json") {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** the key of a finding in the allow-list */
export const keyOf = (f) => `${f.file}#${f.fn}#${f.table}`;

/**
 * The whole audit: every finding with its final verdict, the FIX list (not ok, not reviewed) and the stale allow-list entries.
 */
export function audit({ files = siteFiles(), read = (f) => readFileSync(f, "utf8"), plantTables = repoPlantTables(), allow = loadAllow() } = {}) {
  const findings = [];
  for (const f of files) findings.push(...auditSource(f, read(f), plantTables));
  const used = new Set();
  for (const f of findings) {
    if (f.verdict !== "FIX") continue;
    const reason = allow[keyOf(f)];
    if (reason) {
      f.verdict = "reviewed";
      f.why = reason;
      used.add(keyOf(f));
    }
  }
  const fix = findings.filter((f) => f.verdict === "FIX");
  const stale = Object.keys(allow).filter((k) => !k.startsWith("_") && !used.has(k));
  return { findings, fix, stale };
}

function table(rows) {
  const lines = ["| file | function | table | verdict | reason |", "|---|---|---|---|---|"];
  for (const r of rows) lines.push(`| ${r.file}:${r.line} | ${r.fn} | ${r.table} | ${r.verdict} | ${r.why.replace(/\|/g, "\\|")} |`);
  return lines.join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { findings, fix, stale } = audit();
  const count = (v) => findings.filter((f) => f.verdict === v).length;
  if (process.argv.includes("--json")) console.log(JSON.stringify({ findings, fix, stale }, null, 1));
  else {
    const rows = process.argv.includes("--all") ? findings : findings.filter((f) => f.verdict !== "ok" && f.verdict !== "resolved");
    console.log(table(rows));
    for (const k of stale) console.log(`stale allow-list entry (no such finding any more, remove it): ${k}`);
  }
  console.error(
    `[plant-scope-audit] ${findings.length} plant-table uses: ${count("ok")} ok, ${count("resolved")} resolved, ${count("reviewed")} reviewed, ${fix.length} FIX, ${stale.length} stale`,
  );
  process.exit(fix.length || stale.length ? 1 : 0);
}
