#!/usr/bin/env node
/**
 * READ-ONLY query on the production database (the owner 29.11.2026: "כלי קבוען").
 *
 * Run only by `.github/workflows/db-read.yml`, by the CTO, on a query file that is committed in `scripts/db-read/`:
 *   node scripts/db-read.mjs <query-name> [max_rows]
 *
 * Layers, each tested (scripts/db-read.test.mjs, _test/db/db-read.test.ts):
 *   1. `checkStatement` refuses, before any connection, anything that is not one plain read.
 *   2. The runner wraps it (`select * from (<query>) q limit <max_rows + 1>`), so the row cap is not the author's.
 *   3. `executeReadOnly` runs it inside `begin transaction read only`, with timeouts the runner sets itself, and always rolls back.
 *      This is the layer that holds even if layer 1 had a hole: Postgres itself refuses a write in a read-only transaction.
 *   4. `checkColumns` refuses the result when a column name looks like a secret. Refused, never trimmed.
 *   5. Best of all is the database role: with DATABASE_URL_READONLY (a read-only Neon role) layers 1–4 sit on top of a role that cannot write.
 *
 * Output: a markdown table (job summary) and a CSV (1-day artifact). The log prints the name, the row count and the timings only.
 * Never prints a connection string.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readConnection } from "./read-connection.mjs";

export const DEFAULT_MAX_ROWS = 200;
export const HARD_MAX_ROWS = 2000;
export const NAME_RE = /^[a-z0-9][a-z0-9-]{1,60}$/;
/** set by the runner on the connection, never read from the query file */
export const TIMEOUTS = { statement_timeout: "30s", lock_timeout: "2s", idle_in_transaction_session_timeout: "60s" };

/** words that write, change the session, or leave the database; as whole words outside string literals and comments */
export const BANNED_WORDS = new Set([
  "insert", "update", "delete", "merge", "truncate", "drop", "alter", "create", "grant", "revoke", "copy", "call", "do",
  "vacuum", "analyze", "refresh", "lock", "set", "reset", "listen", "notify", "unlisten", "comment", "security", "into",
  "share", "begin", "start", "commit", "rollback", "abort", "savepoint", "release", "prepare", "execute", "deallocate",
  "declare", "fetch", "move", "discard", "load", "checkpoint", "cluster", "reindex", "import", "explain", "show", "listen",
  "nextval", "setval", "pg_sleep", "pg_read_file", "pg_ls_dir", "set_config", "pg_terminate_backend", "pg_cancel_backend",
  "pg_authid", "pg_shadow", "pg_user_mapping", "pg_notify", "query_to_xml", "table_to_xml", "cursor_to_xml", "xmlparse",
  // the tables of sign-in (Better Auth): refused as sources
  "user", "session", "account", "verification",
]);
/** function families refused by prefix */
export const BANNED_PREFIXES = [/^lo_/, /^dblink/, /^pg_sleep/, /^pg_read_/, /^pg_ls_/, /^pg_advisory/, /^pg_logical/, /^pg_replication/, /^pg_stat_file/, /^pg_switch/, /^pg_reload/, /^pg_rotate/, /^pg_promote/, /^pg_create_/, /^pg_drop_/, /^pg_file_/, /^query_to_xml/, /^query_to_json/];
/** a column (or any identifier) that must never leave the database */
export const SECRET_NAME_RE = /password|token|secret|hash|api_key|cookie|session/i;

/**
 * Strips comments and string contents, keeping identifiers. Returns the statement to run (comments removed, strings kept)
 * and `code` (strings emptied, quoted identifiers opened) for the keyword checks. Refuses what it cannot read safely.
 * @returns {{ ok: true, text: string, code: string } | { ok: false, reason: string }}
 */
function scan(src) {
  let text = "";
  let code = "";
  let i = 0;
  const n = src.length;
  const word = (c) => c !== undefined && /[\p{L}\p{N}_$]/u.test(c);
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "-" && d === "-") {
      while (i < n && src[i] !== "\n") i += 1;
      text += " ";
      code += " ";
      continue;
    }
    if (c === "/" && d === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (src[i] === "/" && src[i + 1] === "*") { depth += 1; i += 2; }
        else if (src[i] === "*" && src[i + 1] === "/") { depth -= 1; i += 2; }
        else i += 1;
      }
      if (depth > 0) return { ok: false, reason: "unterminated block comment" };
      text += " ";
      code += " ";
      continue;
    }
    if (c === "'") {
      const prev = src[i - 1];
      if ((prev === "e" || prev === "E") && !word(src[i - 2])) return { ok: false, reason: "E'...' strings are not allowed" };
      let j = i + 1;
      for (;;) {
        if (j >= n) return { ok: false, reason: "unterminated string literal" };
        if (src[j] === "'" && src[j + 1] === "'") { j += 2; continue; }
        if (src[j] === "'") break;
        j += 1;
      }
      text += src.slice(i, j + 1);
      code += "''";
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let name = "";
      for (;;) {
        if (j >= n) return { ok: false, reason: "unterminated quoted identifier" };
        if (src[j] === '"' && src[j + 1] === '"') { name += '"'; j += 2; continue; }
        if (src[j] === '"') break;
        name += src[j];
        j += 1;
      }
      text += src.slice(i, j + 1);
      code += ` ${name} `;
      i = j + 1;
      continue;
    }
    if (c === "$") return { ok: false, reason: "$ (dollar quoting or a parameter) is not allowed" };
    text += c;
    code += c;
    i += 1;
  }
  return { ok: true, text, code };
}

/**
 * @param {string} sqlText the content of a query file
 * @returns {{ ok: true, statement: string } | { ok: false, reason: string }} the statement is without a trailing `;` and without comments
 */
export function checkStatement(sqlText) {
  if (typeof sqlText !== "string" || !sqlText.trim()) return { ok: false, reason: "empty query" };
  const s = scan(sqlText);
  if (!s.ok) return s;
  const strip = (v) => v.trim().replace(/;\s*$/, "").trim();
  const code = strip(s.code);
  const statement = strip(s.text);
  if (!code) return { ok: false, reason: "empty query" };
  if (code.includes(";")) return { ok: false, reason: "more than one statement (a ; outside a string)" };
  const tokens = code.toLowerCase().match(/[\p{L}_][\p{L}\p{N}_$]*/gu) ?? [];
  if (tokens[0] !== "select" && tokens[0] !== "with") return { ok: false, reason: "a query must start with select or with" };
  if (!/^(select|with)\b/i.test(code)) return { ok: false, reason: "a query must start with select or with" };
  for (const t of tokens) {
    if (BANNED_WORDS.has(t)) return { ok: false, reason: `the word "${t}" is not allowed in a read query` };
    if (BANNED_PREFIXES.some((re) => re.test(t))) return { ok: false, reason: `the function "${t}" is not allowed in a read query` };
    if (SECRET_NAME_RE.test(t)) return { ok: false, reason: `"${t}" looks like a secret column and may not be named in a query` };
  }
  return { ok: true, statement };
}

/** @param {unknown} v @returns {{ maxRows: number, clamped: boolean }} */
export function parseMaxRows(v) {
  if (v === undefined || v === null || v === "") return { maxRows: DEFAULT_MAX_ROWS, clamped: false };
  const s = String(v).trim();
  if (!/^[0-9]{1,9}$/.test(s) || Number(s) < 1) throw new Error("max_rows must be a whole number from 1 to " + HARD_MAX_ROWS);
  const n = Number(s);
  return n > HARD_MAX_ROWS ? { maxRows: HARD_MAX_ROWS, clamped: true } : { maxRows: n, clamped: false };
}

/** the runner, not the author, decides how many rows leave: one extra row tells whether the result was cut */
export function wrapQuery(statement, maxRows) {
  return `select * from (${statement}\n) q limit ${maxRows + 1}`;
}

/** result column names that must never leave the database; the query is refused, not trimmed */
export function checkColumns(names) {
  const bad = names.filter((x) => SECRET_NAME_RE.test(String(x)));
  return bad.length ? { ok: false, reason: `the result has column(s) that may not leave the database: ${bad.join(", ")}` } : { ok: true };
}

/**
 * Runs one statement as a read: read-only transaction, timeouts set here, and always a rollback.
 * No guard here on purpose: the test proves a write fails even when `checkStatement` is bypassed.
 * @param {{ query: (text: string) => Promise<{ rows: any[], fields?: { name: string }[] }> }} client
 */
export async function executeReadOnly(client, text) {
  await client.query("begin transaction read only");
  try {
    for (const [k, v] of Object.entries(TIMEOUTS)) await client.query(`set local ${k} = '${v}'`);
    const res = await client.query(text);
    return res;
  } finally {
    await client.query("rollback").catch(() => {});
  }
}

/** guard → wrap → run → column check → cut at max_rows. Throws a message starting "refused:" when a guard says no. */
export async function runQuery(client, sqlText, maxRows) {
  const verdict = checkStatement(sqlText);
  if (!verdict.ok) throw new Error(`refused: ${verdict.reason}`);
  const res = await executeReadOnly(client, wrapQuery(verdict.statement, maxRows));
  const columns = (res.fields ?? []).map((f) => f.name);
  const cols = checkColumns(columns);
  if (!cols.ok) throw new Error(`refused: ${cols.reason}`);
  const truncated = res.rows.length > maxRows;
  return { columns, rows: truncated ? res.rows.slice(0, maxRows) : res.rows, truncated };
}

const cell = (v) => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v));

export function toCsv(columns, rows) {
  const q = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [columns.map(q).join(","), ...rows.map((r) => columns.map((c) => q(cell(r[c]))).join(","))].join("\r\n") + "\r\n";
}

export function toMarkdown(columns, rows, limitBytes = 900_000) {
  const esc = (v) => cell(v).replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 300);
  const head = `| ${columns.join(" | ")} |\n| ${columns.map(() => "---").join(" | ")} |\n`;
  let out = head;
  let shown = 0;
  for (const r of rows) {
    const line = `| ${columns.map((c) => esc(r[c])).join(" | ")} |\n`;
    if (out.length + line.length > limitBytes) break;
    out += line;
    shown += 1;
  }
  return { markdown: out, shown };
}

async function main() {
  const [name, maxArg] = process.argv.slice(2);
  if (!name || !NAME_RE.test(name)) throw new Error("refused: bad query name");
  const { maxRows, clamped } = parseMaxRows(maxArg);
  const dir = dirname(fileURLToPath(import.meta.url));
  const sqlText = readFileSync(join(dir, "db-read", `${name}.sql`), "utf8");

  // the statement is judged before any connection is made
  const verdict = checkStatement(sqlText);
  if (!verdict.ok) throw new Error(`refused: ${verdict.reason}`);

  const { url, source: kind } = readConnection(process.env);
  const readonlyUrl = kind === "readonly";
  if (!url) throw new Error("no connection secret (DATABASE_URL_READONLY or DATABASE_URL_BACKUP)");
  const source = readonlyUrl ? "DATABASE_URL_READONLY (read-only role)" : "DATABASE_URL_BACKUP (the migration secret: a role that CAN write; the guards and the read-only transaction are what hold)";

  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
  const t0 = Date.now();
  await client.connect();
  const t1 = Date.now();
  let result;
  try {
    result = await runQuery(client, sqlText, maxRows);
  } finally {
    await client.end().catch(() => {});
  }
  const t2 = Date.now();

  mkdirSync("out", { recursive: true });
  writeFileSync("out/result.csv", toCsv(result.columns, result.rows));
  const { markdown, shown } = toMarkdown(result.columns, result.rows);
  const notes = [
    `- connection: ${source}`,
    `- rows: ${result.rows.length}${result.truncated ? ` (CUT at ${maxRows}: the query has more rows)` : ""}${clamped ? ` (max_rows lowered to the hard cap ${HARD_MAX_ROWS})` : ""}`,
    shown < result.rows.length ? `- the table below shows ${shown} of ${result.rows.length} rows (summary size); all rows are in the CSV artifact` : "",
    `- timings: connect ${t1 - t0} ms, query ${t2 - t1} ms; transaction read only, rolled back`,
  ].filter(Boolean);
  writeFileSync("out/summary.md", `${notes.join("\n")}\n\n${result.rows.length ? markdown : "_no rows_\n"}`);

  // the log: name, count, timings. Never the rows, never the connection string.
  console.log(`[db-read] query=${name} rows=${result.rows.length} truncated=${result.truncated} connect_ms=${t1 - t0} query_ms=${t2 - t1} connection=${readonlyUrl ? "readonly" : "fallback"}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    // pg's message can quote a value (invalid input syntax …): the code and the first line are enough to fix a query
    const msg = String(err?.message || err).split("\n")[0].slice(0, 200);
    console.error(`[db-read] failed${err?.code ? ` (${err.code})` : ""}: ${msg}`);
    process.exit(1);
  });
}
