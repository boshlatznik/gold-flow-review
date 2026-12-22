// A stand-in for the `pg` package (scripts/db-timeout.test.mjs): records the pool config and every query, and answers
// "select pg_sleep…" the way pg does when `query_timeout` fires.
export const seen = { poolConfig: null, queries: [], released: [] };
const timeoutErr = () => new Error("Query read timeout");
class Client {
  async query(q, values) {
    const text = typeof q === "string" ? q : q.text;
    const cfg = typeof q === "string" ? {} : q;
    seen.queries.push({ text, query_timeout: cfg.query_timeout ?? null, values: cfg.values ?? values ?? [] });
    if (/pg_sleep/.test(text)) throw timeoutErr();
    if (/fail_here/.test(text)) throw new Error("syntax error");
    return { rows: [{ ok: 1 }] };
  }
  release(err) {
    seen.released.push(err === undefined ? "reused" : "destroyed");
  }
}
export class Pool {
  constructor(config) {
    seen.poolConfig = config;
  }
  async connect() {
    return new Client();
  }
  async query(text) {
    seen.queries.push({ text, query_timeout: seen.poolConfig?.query_timeout ?? null });
    if (/pg_sleep/.test(text)) throw timeoutErr();
    return { rows: [{ ok: 1 }] };
  }
  on() {}
}
export const types = { setTypeParser() {} };
export default { Pool, types };
