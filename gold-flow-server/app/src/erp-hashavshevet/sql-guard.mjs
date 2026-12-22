// What a statement of the ERP module may be (stage 14): one SELECT or WITH, no ";" and no comment, and outside string literals no word
// that writes, runs, changes a setting or reaches outside the database. The host checks the same again before it runs anything
// (host/src/Erp/ErpSql.cs SqlGuard); a test holds every statement of the port to both.
export const GUARD_WORDS = [
  "insert", "update", "delete", "merge", "drop", "alter", "create", "truncate", "exec", "execute", "grant", "revoke", "deny",
  "into", "openrowset", "opendatasource", "openquery", "openxml", "bulk", "backup", "restore", "dbcc", "shutdown", "kill",
  "reconfigure", "waitfor", "use", "declare", "set", "begin", "commit", "rollback", "save", "go", "readtext", "writetext", "updatetext",
];
const WORD = new RegExp(`(?<![\\p{L}\\p{N}_])(${GUARD_WORDS.join("|")}|xp_[\\p{L}\\p{N}_]*|sp_[\\p{L}\\p{N}_]*)(?![\\p{L}\\p{N}_])`, "iu");

/** null when the statement may run, else why not */
export function sqlGuard(sql) {
  if (typeof sql !== "string" || !sql.trim()) return "empty";
  if (sql.length > 20000) return "too long";
  if (!/^\s*(select|with)\b/i.test(sql)) return "only SELECT";
  const outside = sql.replace(/N?'(?:[^']|'')*'/g, "0");
  if (outside.includes("'")) return "an open string";
  if (outside.includes(";")) return "more than one statement";
  if (outside.includes("--") || outside.includes("/*")) return "a comment";
  const m = WORD.exec(outside);
  return m ? `the word ${m[1].toLowerCase()}` : null;
}
