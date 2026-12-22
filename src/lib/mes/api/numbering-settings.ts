/**
 * מסך "מספור" (CTO 9.12.2026): מפעל שמגיע ממערכת אחרת ממשיך את הסדרות שלו — הזמנות, פקעות, תעודות משלוח (M / P / A) ומק״טים —
 * ולא מקבל מספרים כפולים מול חשבשבת והלקוחות.
 *
 * • getNumbering: לכל סדרה — המספר הבא, הרצפה (הגבוה שכבר קיים + 1), תצוגה מקדימה, והצעה מנתוני חשבשבת שנקלטו.
 * • setNumbering: קובע את המספר הבא (ובמק״ט גם את הפורמט: תחילית, שנה, איפוס שנתי, ספרות, מפריד). לא יורד מתחת לרצפה; שורת המונים נעולה בעסקה, כך ששתי הפקות
 *   באותו רגע לא מקבלות אותו מספר. כל שינוי נרשם ב־numbering_log.
 * • בעלים ואדמיניסטרציה בלבד, והכול במפעל של המשתמש. לא כותב לחשבשבת, ולא נוגע במספרים שכבר הונפקו.
 *
 * לא עושה: לא משנה את הפורמט של הזמנה, פקע ותעודה (הפורמט שלהם נקרא ב־8+ מקומות; עד שיוחלט הוא נשאר המצב הנוכחי), ולא את האותיות M / P / A.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { withTransaction, type Sql } from "@/lib/db";
import { formatProblem, numberPattern, readFormat, sameFormat, type FormatSeries, type NumberFormat } from "@/lib/mes/rules/numbering-format";
import { isNumberingSeries, numberProblem, NUMBERING_SERIES, previewNumber, previewShown, SERIES_MAX, suggestNoteFromHash, type NumberingSeries } from "@/lib/mes/rules/numbering-settings";
import { MesError, obj, requireMember, requireRole, settle, str, type Member, type Result } from "./core";
import { ensureCounter } from "./numbering";

export type NumberingRow = {
  series: NumberingSeries;
  /** המספר שהפעולה הבאה תקבל */
  next: number;
  /** הנמוך ביותר שמותר להגדיר: הגבוה שכבר קיים + 1 */
  floor: number;
  max: number;
  /** הפורמט שבתוקף. רק למק״ט אפשר לשנות אותו כרגע (applies); בשאר זה המצב הנוכחי, ורק המספר ההתחלתי משתנה. תעודה באנגלית וחיוב עזר — בלי פורמט */
  format: NumberFormat | null;
  /** אפשר לבחור פורמט אחר לסדרה הזו */
  applies: boolean;
  /** המספר הבא כמו שיישמר: 26/M00412 */
  preview: string;
  /** כמו שמוצג על המסך: M00412/26 (תעודות בלבד; בשאר זהה ל־preview) */
  shown: string;
  /** מנתוני חשבשבת שנקלטו; null — אין */
  suggested: number | null;
  suggestedFrom: "" | "hash";
};

export type NumberingState = { year: number; rows: NumberingRow[] };

type Counters = {
  next_order: number;
  order_year: number;
  next_job: number;
  next_ship: number;
  ship_year: number;
  next_ship_en: number;
  ship_en_year: number;
  next_ship_aux: number;
  ship_aux_year: number;
  next_item: number;
  item_year: number;
  formats: Partial<Record<FormatSeries, unknown>>;
};

type CounterRow = Omit<Counters, "formats"> & { number_formats: unknown };

/** שנת השעון של ישראל (כמו תעודות המשלוח) */
async function ilYear(sql: Sql): Promise<number> {
  return Number((await sql<{ y: number }>`select extract(year from now() at time zone 'Asia/Jerusalem')::int as y`)[0]?.y);
}

/** הגבוה שקיים בכל סדרה (0 = אין) */
async function topNumbers(sql: Sql, plantId: string, year: number, itemFormat: NumberFormat): Promise<Record<NumberingSeries, number>> {
  const yy = String(year % 100).padStart(2, "0");
  const itemPattern = numberPattern(itemFormat, year);
  const noteTop = async (letter: string) =>
    Number(
      (
        await sql<{ m: number }>`
          select coalesce(max(substring(d.doc_no from ${`/${letter}([0-9]+)$`})::int), 0) as m
          from deliveries d
          where d.plant_id = ${plantId} and d.doc_no like ${`${yy}/${letter}%`}
        `
      )[0]?.m,
    ) || 0;
  const [order, job, note, noteEn, noteAux, item] = await Promise.all([
    sql<{ m: number }>`select coalesce(max(internal_no), 0) as m from orders o where o.plant_id = ${plantId} and o.order_code like ${`${yy}/%`}`,
    sql<{ m: number }>`select coalesce(max(job_no::bigint), 0) as m from orders o where o.plant_id = ${plantId} and job_no ~ '^[0-9]{1,9}$'`,
    noteTop("M"),
    noteTop("P"),
    noteTop("A"),
    sql<{ m: number }>`
      select coalesce(max(substring(upper(i.item_code) from ${itemPattern})::int), 0) as m
      from items i
      where i.plant_id = ${plantId} and upper(i.item_code) ~ ${itemPattern}
    `,
  ]);
  return {
    order: Number(order[0]?.m) || 0,
    job: Number(job[0]?.m) || 0,
    note,
    noteEn,
    noteAux,
    item: Number(item[0]?.m) || 0,
  };
}

/** הפורמט שבתוקף לסדרה: מה שהמפעל בחר, ואם אין או שאינו תקין — המצב הנוכחי */
const formatOf = (c: Counters, series: FormatSeries): NumberFormat => readFormat(c.formats[series], series);

/** המספר הבא בפועל: מה שהמונה אומר, ולא פחות מהרצפה (כמו ensureCounter ו־takeShipNo) */
function nextOf(series: NumberingSeries, c: Counters, year: number, floor: number): number {
  switch (series) {
    case "order":
      return c.order_year === year ? Math.max(c.next_order, floor) : floor;
    case "job":
      return Math.max(c.next_job, floor);
    case "note":
      return c.ship_year >= year ? Math.max(c.next_ship, floor) : floor;
    case "noteEn":
      return Math.max(c.ship_en_year === year ? c.next_ship_en : 1, floor);
    case "noteAux":
      return Math.max(c.ship_aux_year === year ? c.next_ship_aux : 1, floor);
    case "item": {
      // כמו nextItemCode: המונה עצמו (הוא רק מדלג על קוד שקיים), בלי לקפוץ לגבוה שקיים — כדי שלא להזיז מפעל קיים.
      // פורמט עם איפוס שנתי: בשנה חדשה המספר הבא הוא 1
      const fmt = formatOf(c, "item");
      return fmt.reset && fmt.year !== "none" && c.item_year < year ? 1 : c.next_item;
    }
  }
}

async function readCounters(sql: Sql, plantId: string, lock: boolean): Promise<Counters> {
  const rows = lock
    ? await sql<CounterRow>`select * from plant_counters where plant_id = ${plantId} for update`
    : await sql<CounterRow>`select * from plant_counters where plant_id = ${plantId}`;
  const c = rows[0];
  if (!c) throw new MesError("אין מונים למפעל");
  const n = (v: unknown) => Number(v) || 0;
  return {
    next_order: n(c.next_order),
    order_year: n(c.order_year),
    next_job: n(c.next_job),
    next_ship: n(c.next_ship),
    ship_year: n(c.ship_year),
    next_ship_en: n(c.next_ship_en),
    ship_en_year: n(c.ship_en_year),
    next_ship_aux: n(c.next_ship_aux),
    ship_aux_year: n(c.ship_aux_year),
    next_item: n(c.next_item),
    item_year: n(c.item_year),
    formats: c.number_formats && typeof c.number_formats === "object" ? (c.number_formats as Counters["formats"]) : {},
  };
}

/** מספרי תעודה שנקלטו מחשבשבת (hash_note_no של מסמכי H; מסמך H בלי מספר תעודה הוא מספר פקע, ולא נספר): ההצעה לסדרה M */
async function hashNoteNos(sql: Sql, plantId: string): Promise<string[]> {
  const rows = await sql<{ n: string }>`select distinct hash_note_no as n from deliveries where plant_id = ${plantId} and hash_note_no <> '' limit 5000`;
  return rows.map((r) => r.n);
}

export async function readNumbering(sql: Sql, plantId: string): Promise<NumberingState> {
  await ensureCounter(sql, plantId);
  const [year, c] = await Promise.all([ilYear(sql), readCounters(sql, plantId, false)]);
  const [top, hashNos] = await Promise.all([topNumbers(sql, plantId, year, formatOf(c, "item")), hashNoteNos(sql, plantId)]);
  const hashNote = suggestNoteFromHash(hashNos, year);
  const rows = NUMBERING_SERIES.map((series): NumberingRow => {
    const floor = top[series] + 1;
    const next = nextOf(series, c, year, floor);
    const stored = previewNumber(series, next, year, formatOf(c, "item"));
    const format = series === "noteEn" || series === "noteAux" ? null : formatOf(c, series);
    const suggested = series === "note" && hashNote !== null && hashNote >= floor && hashNote !== next ? hashNote : null;
    return { series, next, floor, max: SERIES_MAX[series], format, applies: series === "item", preview: stored, shown: previewShown(stored), suggested, suggestedFrom: suggested === null ? "" : "hash" };
  });
  return { year, rows };
}

/** format: הפורמט הרצוי (null = בלי שינוי). כרגע אפשר לשנות אותו רק למק״ט; לשאר הסדרות הפורמט נשאר המצב הנוכחי */
export type SetNumberingInput = { series: NumberingSeries; next: number; format: NumberFormat | null };

/** שורה אחת: הגבלות, רצפה, עדכון ויומן — בעסקה אחת, עם נעילה על שורת המונים של המפעל */
export async function runSetNumbering(member: Member, input: SetNumberingInput): Promise<NumberingState> {
  requireRole(member, "admin");
  const { series } = input;
  return withTransaction(async (sql) => {
    await ensureCounter(sql, member.plantId);
    const year = await ilYear(sql);
    const before = await readCounters(sql, member.plantId, true);
    const isFormatSeries = series === "order" || series === "job" || series === "note" || series === "item";
    const oldFormat = isFormatSeries ? formatOf(before, series) : null;
    const newFormat = input.format ?? oldFormat;
    if (input.format) {
      if (!isFormatSeries) throw new MesError("לסדרה הזו אין פורמט לבחירה");
      const bad = formatProblem(input.format);
      if (bad === "reset") throw new MesError("איפוס שנתי דורש חלק שנה במספר");
      if (bad) throw new MesError("הפורמט לא תקין: תחילית עד 6 תווים (אותיות לטיניות, ספרות ומקף), עד 9 ספרות");
      if (series !== "item" && !sameFormat(input.format, oldFormat!)) throw new MesError("אפשר לשנות כרגע רק את הפורמט של המק״ט; לסדרה הזו הפורמט הנוכחי נשאר, ורק המספר ההתחלתי משתנה");
    }
    // הרצפה לפי הפורמט החדש: מק״טים שלא בפורמט הזה לא חוסמים
    const top = await topNumbers(sql, member.plantId, year, series === "item" ? newFormat! : formatOf(before, "item"));
    const floor = top[series] + 1;
    const problem = numberProblem(series, input.next, floor);
    if (problem === "whole") throw new MesError("המספר הבא חייב להיות מספר שלם, 1 ומעלה");
    if (problem === "below") throw new MesError(`כבר קיים מספר גבוה יותר: המספר הבא לא יכול להיות נמוך מ־${floor}`);
    if (problem === "above") throw new MesError(`המספר הגדול ביותר בסדרה הזו הוא ${SERIES_MAX[series]}`);
    const oldNext = nextOf(series, before, year, floor);
    const next = input.next;
    switch (series) {
      case "order":
        await sql`update plant_counters set next_order = ${next}, order_year = ${year} where plant_id = ${member.plantId}`;
        break;
      case "job":
        await sql`update plant_counters set next_job = ${next} where plant_id = ${member.plantId}`;
        break;
      case "note":
        await sql`update plant_counters set next_ship = ${next}, ship_year = ${year} where plant_id = ${member.plantId}`;
        break;
      case "noteEn":
        await sql`update plant_counters set next_ship_en = ${next}, ship_en_year = ${year} where plant_id = ${member.plantId}`;
        break;
      case "noteAux":
        await sql`update plant_counters set next_ship_aux = ${next}, ship_aux_year = ${year} where plant_id = ${member.plantId}`;
        break;
      case "item":
        await sql`
          update plant_counters
          set next_item = ${next}, item_year = ${year},
              number_formats = jsonb_set(number_formats, '{item}', ${JSON.stringify(newFormat)}::jsonb, true)
          where plant_id = ${member.plantId}
        `;
        break;
    }
    await sql`
      insert into numbering_log (id, plant_id, series, old_next, new_next, old_format, new_format, changed_by_name)
      values (${crypto.randomUUID()}, ${member.plantId}, ${series}, ${oldNext}, ${next}, ${oldFormat ? JSON.stringify(oldFormat) : ""}, ${newFormat ? JSON.stringify(newFormat) : ""}, ${member.displayName})
    `;
    return readNumbering(sql, member.plantId);
  });
}

export const getNumbering = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<NumberingState>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      return withTransaction((sql) => readNumbering(sql, member.plantId));
    }, "לא הצלחתי לקרוא את המספור");
  });

export const setNumbering = createServerFn({ method: "POST" })
  .validator((input: unknown): SetNumberingInput => {
    const o = obj(input);
    if (!isNumberingSeries(o.series)) throw new MesError("סדרה לא מוכרת");
    const raw = o.format && typeof o.format === "object" ? obj(o.format) : null;
    const format: NumberFormat | null = raw
      ? { prefix: str(raw.prefix, 12).trim(), year: raw.year === "yy" || raw.year === "yyyy" ? raw.year : "none", sep: str(raw.sep, 2), digits: Math.trunc(Number(raw.digits)), reset: raw.reset === true, yearFirst: raw.yearFirst === true }
      : null;
    return { series: o.series, next: Math.trunc(Number(o.next)), format };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<NumberingState>> => {
    return settle(async () => runSetNumbering(await requireMember(context.userId), data), "לא הצלחתי לשמור את המספור");
  });

