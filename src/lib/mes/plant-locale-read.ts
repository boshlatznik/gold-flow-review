/**
 * הגדרות המדינה של מפעל מהמסד (plants.vat_rate / currency / time_zone / country, מיגרציה 0354) — לקוד שרת שאין לו את הפרופיל
 * (דף הסוכן הציבורי, הזמנה בשם מפעל לפי plant_id). הכללים עצמם — rules/plant-locale.ts.
 * עמודה שאין (המיגרציה עוד לא רצה, תצוגה מקדימה) או מפעל לא קיים — אות הזהב (0.18 / ILS / Asia/Jerusalem), כמו לפני השינוי.
 */
import { getSql } from "@/lib/db";
import { localeOf, REFERENCE_LOCALE, type PlantLocale } from "@/lib/mes/rules/plant-locale";

export async function plantLocale(plantId: string): Promise<PlantLocale> {
  try {
    const sql = await getSql();
    const row = (await sql<{ country: string; vat_rate: string; currency: string; time_zone: string; date_format: string | null }>`
      select country, vat_rate, currency, time_zone, to_jsonb(plants) ->> 'date_format' as date_format from plants where id = ${plantId}
    `)[0];
    return row ? localeOf(row) : REFERENCE_LOCALE;
  } catch {
    return REFERENCE_LOCALE;
  }
}
