// בדיקת טיפוסים בלבד (R6): sql לא מקבל Promise. חסר await על todayInIsrael() שלח "{}" כתאריך למסד ב־1.11.2026.
// tsc רץ בבדיקות הפריסה: אם הטיפוס ייפתח שוב, ה־@ts-expect-error יישאר בלי שגיאה וה־tsc ייכשל.
// אף קובץ לא מייבא את הקובץ הזה והייבוא הוא של טיפוס בלבד, אז הוא לא נכנס לחבילה. הפונקציה לא נקראת לעולם.
import type { Sql } from "./db";

export async function sqlRefusesPromiseTypeCheck(sql: Sql, day: Promise<string>) {
  // @ts-expect-error Promise בלי await בתוך sql
  await sql`select ${day}`;
  // כל מה שמותר נשאר מותר
  await sql`select ${"a"}, ${1}, ${true}, ${null}, ${undefined}, ${new Date()}, ${[1, 2]}, ${{ a: 1 }}, ${await day}`;
}
