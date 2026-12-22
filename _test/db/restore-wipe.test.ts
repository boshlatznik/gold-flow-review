// השחזור (restore.yml) מוחק בענף החדש את מה שהאתר יצר ב־public (scripts/backup/wipe-public.sql) ובונה מחדש מהגיבוי. הריצה הראשונה עם מפתח
// Neon תקף (25.11) נפלה כאן: מחיקת טבלה ב־cascade מחקה איתה תצוגה, והלולאה הגיעה אחר כך לתצוגה שכבר לא קיימת — השם שלה יצא כמספר
// ("drop view if exists 33154") ו־psql עצר. על מסד עם כל המיגרציות: הסקריפט רץ בלי שגיאה, ולא נשאר ב־public שום טבלה, תצוגה, רצף, פונקציה או טיפוס.
// (הקובץ הזה מוחק את כל הסכמה של התהליך שלו — הוא לבד בקובץ.)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw } from "@/lib/db";

test("the restore's wipe runs on a database with every migration and oddly named objects (a view named 33154, quotes, spaces, a keyword), views a cascade already dropped included, and leaves public empty", async () => {
  const count = async (q: string) => Number(((await raw(q)) as { n: number }[])[0]!.n);
  const views = await count(`select count(*)::int as n from pg_views where schemaname = 'public'`);
  assert.ok(views > 0, "the migrations make views, so the cascade case is real");
  // names a plain drop would break on: a view named like an oid, spaces, quotes, upper case, a keyword; a view on a table (the cascade
  // drops it before the loop reaches it), an enum, a sequence and a function with arguments
  await raw(`create table "My Table" (id int)`);
  await raw(`create view "33154" as select id from "My Table"`);
  await raw(`create view "odd ""quoted"" view" as select 1 as x`);
  await raw(`create view "select" as select 1 as x`);
  await raw(`create type "Odd Enum" as enum ('a', 'b')`);
  await raw(`create sequence "odd seq"`);
  await raw(`create function "odd fn"(a int, b text) returns int language sql as 'select a'`);
  await raw(readFileSync("scripts/backup/wipe-public.sql", "utf8"));
  assert.equal(await count(`select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')`), 0);
  assert.equal(await count(`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`), 0);
});

test("every drop in the wipe quotes its names with format %I, built from the catalog's stored names before the first drop", () => {
  // the code only, not the comment that tells why
  const sql = readFileSync("scripts/backup/wipe-public.sql", "utf8").replace(/--.*$/gm, "");
  assert.doesNotMatch(sql, /::regclass|::regprocedure|::regtype/, "no name from an oid: after a cascade it comes out as a number");
  assert.equal((sql.match(/format\('drop [^']*%I\.%I/g) ?? []).length, 4, "tables/views, sequences, functions and types");
  assert.equal((sql.match(/foreach stmt in array stmts loop/g) ?? []).length, 4);
});
