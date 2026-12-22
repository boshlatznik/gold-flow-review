// מחליף את "@/lib/db": PostgreSQL אמיתי (PGlite, בתוך התהליך) עם אותו ממשק tagged-template.
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import { migrate, validSnapshot } from "./pglite-snapshot.mjs";
import { noteQuery, rlsPlant, rlsPrelude } from "@/lib/db-scope";

const state = (globalThis.__netiv ??= { userId: "", spoolFail: false, qlFail: false, log: false });

// date נשאר מחרוזת YYYY-MM-DD (הקוד עושה String(x).slice(0,10) על due_date)
const parsers = { 1082: (v) => v };
// המסד אחרי כל המיגרציות האמיתיות (0001…), באותו סדר שבו האתר מריץ אותן. scripts/run-db-tests.mjs מכין אותו פעם אחת (pglite-snapshot.mjs):
// טעינה ~0.9 s במקום ~3 s של PGlite חדש ו־300 מיגרציות בכל קובץ. בלי תמונה תקפה (מיגרציה השתנתה, הרצה ישירה) — מיגרציות מאפס כמו קודם
const snapshot = validSnapshot();
const db = snapshot ? new PGlite({ loadDataDir: new Blob([fs.readFileSync(snapshot)]), parsers }) : new PGlite({ parsers });
const ready = snapshot ? db.waitReady : migrate(db);

function norm(v) {
  if (v === undefined) return null;
  if (typeof v === "bigint") return Number(v);
  return v;
}

// כמו ב־src/lib/db.ts: כשהמתג DB_RLS=on ובקשה של מפעל לקוח — כל שאילתה בטרנזקציה קצרה בתפקיד gold_app עם המפעל (מיגרציה 0360)
function query(text, params) {
  const plant = rlsPlant();
  const started = Date.now();
  const run = plant
    ? db.transaction(async (t) => {
        await t.exec(rlsPrelude(plant));
        return t.query(text, params);
      })
    : db.query(text, params);
  return run.finally(() => noteQuery(Date.now() - started));
}

function sql(strings, ...values) {
  let text = strings[0];
  for (let i = 0; i < values.length; i++) text += `$${i + 1}` + strings[i + 1];
  return ready.then(() => query(text, values.map(norm))).then((r) => {
    if (state.log) console.log(text.replace(/\s+/g, " ").slice(0, 160));
    // a test may hold the caller here (a promise back from onRows): "another request runs right after this query answered"
    const hold = state.onRows?.(text, r.rows);
    return hold && typeof hold.then === "function" ? hold.then(() => r.rows) : r.rows;
  });
}

// כמו ב־src/lib/db.ts: גם sql.query(text, params) לשאילתות שנבנות דינמית
sql.query = (text, params = []) =>
  ready.then(() => query(text, params.map(norm))).then((r) => {
    state.onRows?.(text, r.rows);
    return r.rows;
  });

export const dbSource = "pglite";

export async function getSql() {
  await ready;
  return sql;
}

/** לבדיקות: הרצת SQL חופשי (הזרקת תקלות, בדיקת מצב) */
export async function raw(text, params = []) {
  await ready;
  return (await db.query(text, params)).rows;
}

/** לבדיקות: קובץ SQL שלם (כמה פקודות, כמו מיגרציה) */
export async function execSql(text) {
  await ready;
  await db.exec(text);
}

export function asUser(userId) {
  state.userId = userId;
}

export const control = state;

/** כמו withTransaction ב־src/lib/db.ts: הכל בטרנזקציה אחת של PGlite */
export async function withTransaction(fn) {
  await ready;
  // בדיקה של "באותו רגע": פעולה אחרת רצה בדיוק לפני הנעילה
  const before = state.beforeTransaction;
  if (before) {
    state.beforeTransaction = null;
    await before();
  }
  return db.transaction(async (t) => {
    const plant = rlsPlant();
    if (plant) await t.exec(rlsPrelude(plant));
    const tx = (strings, ...values) => {
      let text = strings[0];
      for (let i = 0; i < values.length; i++) text += `$${i + 1}` + strings[i + 1];
      return t.query(text, values.map(norm)).then((r) => r.rows);
    };
    tx.query = (text, params = []) => t.query(text, params.map(norm)).then((r) => r.rows);
    return fn(tx);
  });
}
