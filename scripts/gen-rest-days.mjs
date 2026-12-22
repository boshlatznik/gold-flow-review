#!/usr/bin/env node
/**
 * טבלת ימי המנוחה של לוח העבודה (src/lib/mes/rules/rest-days.ts): חג, חול המועד, פורים, יום העצמאות ותשעה באב, לפי לוח ישראל.
 * מחושבת מראש מ־@hebcal/core, כדי שהספרייה (156KB) לא תרד לדפדפן. _test/db/business-days.test.ts משווה את הטבלה לספרייה בכל יום בטווח.
 * להארכת הטווח: משנים כאן את השנה האחרונה ומריצים npm run gen:rest-days
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HebrewCalendar, flags } from "@hebcal/core";

export const REST_FIRST_YEAR = 2015;
export const REST_LAST_YEAR = 2050;

/** ימי המנוחה של שנה לועזית אחת, בלי כפילויות ובסדר עולה: YYYY-MM-DD */
export function restDatesFor(year) {
  const dates = new Set();
  for (const event of HebrewCalendar.calendar({ year, isHebrewYear: false, il: true, sedrot: false, omer: false })) {
    const mask = event.getFlags();
    const name = event.getDesc();
    const rest = Boolean(mask & flags.CHAG) || Boolean(mask & flags.CHOL_HAMOED) || name === "Yom HaAtzma'ut" || name === "Purim" || name === "Tish'a B'Av";
    if (!rest) continue;
    const day = event.getDate().greg();
    dates.add(`${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`);
  }
  return [...dates].sort();
}

/** שורת הטבלה של שנה: MMDD מופרדים ברווח */
export const restRow = (year) => restDatesFor(year).map((d) => d.slice(5).replace("-", "")).join(" ");

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const rows = [];
  for (let year = REST_FIRST_YEAR; year <= REST_LAST_YEAR; year++) rows.push(`  ${year}: "${restRow(year)}",`);
  const file = fileURLToPath(new URL("../src/lib/mes/rules/rest-days.ts", import.meta.url));
  writeFileSync(file, `// נוצר מ־scripts/gen-rest-days.mjs (npm run gen:rest-days). לא לערוך ביד.\n\n/** ימי המנוחה לכל שנה: MMDD מופרדים ברווח */\nexport const REST_DAYS: Record<number, string> = {\n${rows.join("\n")}\n};\n`);
  console.log(`${rows.length} years: ${file}`);
}
