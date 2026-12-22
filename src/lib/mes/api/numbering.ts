/**
 * מספור: הזמנות, פקעות, קודי קומבינציה ותעודות משלוח.
 *
 * כל המונים בטבלה plant_counters, שורה אחת למפעל. כל מספר נלקח ב־update ... returning אחד,
 * כך ששתי פעולות במקביל לא יקבלו את אותו מספר.
 *
 * • ensureCounter: יוצר את שורת המונים אם חסרה, מאפס את מספור ההזמנות בתחילת שנה, ומוודא שהמונה לא נמוך ממה שכבר קיים במסד.
 * • takeOrderNo: מספר הזמנה פנימי הבא (26/00012).
 * • takeJobNos / allocateJobNos / bumpJobCounter: מספרי פקע. אפשר לקבל אוטומטית, או להתחיל ממספר שהמשתמש בחר בלי להתנגש במספרים קיימים.
 * • takeCombCode: קוד לפקע קומבינציה (COMB/0007).
 * • takeShipNo: מספר תעודת משלוח (26/M00003), סדרה שמתחילה מחדש בכל שנה.
 * • peekNumbers: מה יהיו המספרים הבאים, לתצוגה במסך פתיחת הזמנה (בלי לתפוס אותם).
 *
 * לא עושה: לא יוצר הזמנות, פקעות או תעודות — רק נותן את המספר הבא.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, formatOrderCode, orderYear, requireManager, requireMember, settle } from "./core";
import type { Result } from "./core";

export async function ensureCounter(sql: Awaited<ReturnType<typeof getSql>>, plantId: string) {
  const year = orderYear();
  const prefix = `${String(year % 100).padStart(2, "0")}/%`;
  await sql`
    insert into plant_counters (plant_id, next_order, next_job, order_year)
    values (${plantId}, 1, 1, ${year})
    on conflict (plant_id) do nothing
  `;
  await sql`
    update plant_counters c
    set
      order_year = ${year},
      next_order = case
        when c.order_year = ${year} then greatest(
          c.next_order,
          coalesce((
            select max(internal_no) from orders o
            where o.plant_id = c.plant_id and o.order_code like ${prefix}
          ), 0) + 1
        )
        else coalesce((
          select max(internal_no) from orders o
          where o.plant_id = c.plant_id and o.order_code like ${prefix}
        ), 0) + 1
      end,
      next_job = greatest(
        c.next_job,
        coalesce((
          select max(job_no::int) from orders o
          where o.plant_id = c.plant_id and job_no ~ '^[0-9]{1,9}$'
        ), 0) + 1
      )
    where c.plant_id = ${plantId}
  `;
}

export async function takeOrderNo(sql: Awaited<ReturnType<typeof getSql>>, plantId: string) {
  await ensureCounter(sql, plantId);
  const rows = await sql<{ n: number }>`
    update plant_counters
    set next_order = next_order + 1
    where plant_id = ${plantId}
    returning (next_order - 1) as n
  `;
  const seq = Number(rows[0]?.n);
  if (!seq) throw new MesError("לא הצלחתי למספר את ההזמנה");
  return { seq, code: formatOrderCode(seq) };
}

export async function takeJobNos(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, count: number) {
  await ensureCounter(sql, plantId);
  const rows = await sql<{ n: number }>`
    update plant_counters
    set next_job = next_job + ${count}
    where plant_id = ${plantId}
    returning (next_job - ${count}) as n
  `;
  const start = Number(rows[0]?.n);
  if (!start) throw new MesError("לא הצלחתי למספר את הפקעות");
  return Array.from({ length: count }, (_, i) => start + i);
}

export async function bumpJobCounter(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, jobNos: string[]) {
  const numeric = jobNos.map((job) => Number(job)).filter((n) => Number.isInteger(n) && n > 0);
  const top = numeric.length ? Math.max(...numeric) + 1 : 1;
  await ensureCounter(sql, plantId);
  await sql`
    update plant_counters
    set next_job = greatest(next_job, ${top})
    where plant_id = ${plantId}
  `;
}

export const peekNumbers = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ nextOrder: string; nextJob: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      await ensureCounter(sql, member.plantId);
      const rows = await sql<{ next_order: number; next_job: number }>`
        select next_order, next_job from plant_counters where plant_id = ${member.plantId}
      `;
      const row = rows[0];
      const seq = Number(row?.next_order) || 1;
      return { nextOrder: formatOrderCode(seq), nextJob: Number(row?.next_job) || 1 };
    });
  });

export function allocateJobNos(taken: Set<string>, start: string, count: number): string[] {
  const out: string[] = [];
  if (start && !/^\d+$/.test(start)) {
    if (taken.has(start)) throw new MesError("מספר הפקע כבר קיים במפעל");
    out.push(start);
    let n = 2;
    while (out.length < count) {
      const candidate = `${start}-${n}`;
      if (!taken.has(candidate)) out.push(candidate);
      n += 1;
    }
    return out;
  }
  let n = /^\d+$/.test(start) ? Number(start) : 0;
  if (!n) {
    for (const job of taken) {
      if (/^\d+$/.test(job)) n = Math.max(n, Number(job));
    }
    n += 1;
  }
  while (out.length < count) {
    const candidate = String(n);
    if (!taken.has(candidate)) out.push(candidate);
    n += 1;
  }
  return out;
}

export async function takeCombCode(sql: Awaited<ReturnType<typeof getSql>>, plantId: string): Promise<string> {
  await ensureCounter(sql, plantId);
  const rows = await sql<{ n: number }>`
    update plant_counters
    set next_comb = next_comb + 1
    where plant_id = ${plantId}
    returning (next_comb - 1) as n
  `;
  const n = Number(rows[0]?.n) || 1;
  return `COMB/${String(n).padStart(4, "0")}`;
}

/**
 * מספר תעודת משלוח: 26/M00001 (במסך: M00001/26). מונה רץ בכל שנה, מתאפס ב־1 בינואר.
 *
 * • השנה נקבעת לפי שעון ישראל של מסד הנתונים ברגע ההפקה — לא לפי שעון השרת (UTC) ולא לפי תאריך המסמך,
 *   כך שתעודה מינואר עם תאריך מסמך מדצמבר עדיין מקבלת את הסיומת של השנה השוטפת.
 * • פקודה אחת שנועלת את שורת המונה: שתי הפקות במקביל, גם סביב חצות של 31 בדצמבר, לא מקבלות אותו מספר.
 *   אם בקשה "מאחרת" עם שנה ישנה מגיעה אחרי שהמונה כבר עבר לשנה חדשה, היא מקבלת את השנה החדשה.
 * • אם כבר קיימות תעודות של השנה (למשל אחרי שחזור), המונה ממשיך אחרי המספר הגבוה ביותר.
 * • unique (plant_id, doc_no) בטבלה הוא רשת ביטחון נוספת.
 */
export async function takeShipNo(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, series: "M" | "P" | "A" = "M") {
  await ensureCounter(sql, plantId);
  if (series !== "M") return takeOwnSeriesNo(sql, plantId, series);
  const rows = await sql<{ year: number; n: number }>`
    with now_il as (
      select extract(year from now() at time zone 'Asia/Jerusalem')::int as y
    ),
    taken as (
      select coalesce(max(substring(d.doc_no from '/M([0-9]+)$')::int), 0) as m
      from deliveries d, now_il
      where d.plant_id = ${plantId} and d.doc_no like lpad((now_il.y % 100)::text, 2, '0') || '/M%'
    )
    update plant_counters c
    set next_ship = case
          when c.ship_year < now_il.y then greatest(1, taken.m + 1) + 1
          else greatest(c.next_ship, taken.m + 1) + 1
        end,
        ship_year = greatest(c.ship_year, now_il.y)
    from now_il, taken
    where c.plant_id = ${plantId}
    returning c.ship_year as year, (c.next_ship - 1) as n
  `;
  const seq = Number(rows[0]?.n);
  const year = Number(rows[0]?.year);
  if (!seq || !year) throw new MesError("לא הצלחתי למספר את תעודת המשלוח");
  return `${String(year % 100).padStart(2, "0")}/M${String(seq).padStart(5, "0")}`;
}

/**
 * תעודה באנגלית (Packing List): סדרה P משלה — 26/P00001, מתאפסת בכל שנה (שעון ישראל). חיוב חומר עזר בלי תעודה: סדרה A, באותו אופן.
 * נועלים את שורת המונים של המפעל (כמו בסדרה M) ולוקחים את הגבוה ביותר של השנה + 1 (ולא פחות ממספר ההתחלה שהוגדר): תעודה מבוטלת נשארת בטבלה,
 * כך שמספר לא חוזר. unique (plant_id, doc_no) — רשת ביטחון.
 */
async function takeOwnSeriesNo(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, series: "P" | "A") {
  await sql`select plant_id from plant_counters where plant_id = ${plantId} for update`;
  const rows = await sql<{ y: number; n: number }>`
    with now_il as (select extract(year from now() at time zone 'Asia/Jerusalem')::int as y)
    select now_il.y as y,
           greatest(
             coalesce((
               select max(substring(d.doc_no from ${`/${series}([0-9]+)$`})::int) from deliveries d
               where d.plant_id = ${plantId} and d.doc_no like lpad((now_il.y % 100)::text, 2, '0') || ${`/${series}%`}
             ), 0) + 1,
             -- מספר התחלה של המפעל לשנה הנוכחית (מסך המספור): בלי הגדרה — 1, וזה לא משנה כלום
             (select case when ${series}::text = 'P' then (case when c.ship_en_year = now_il.y then c.next_ship_en else 1 end)
                          else (case when c.ship_aux_year = now_il.y then c.next_ship_aux else 1 end) end
              from plant_counters c where c.plant_id = ${plantId})
           ) as n
    from now_il
  `;
  const seq = Number(rows[0]?.n);
  const year = Number(rows[0]?.y);
  if (!seq || !year) throw new MesError("לא הצלחתי למספר את תעודת המשלוח");
  return `${String(year % 100).padStart(2, "0")}/${series}${String(seq).padStart(5, "0")}`;
}

/** אורך מספר פקע מאוחדת, עם מקום לסיומת ("-2") ולצד ב׳ ("D") */
const MERGED_NO_MAX = 34;

/** מספר פקע מאוחדת מהמספרים של החלקים (245439+245440…): מספרים שלמים בלבד; מה שלא נכנס — "…+N" */
export function mergedNoBase(jobNos: string[]): string {
  const all = jobNos.filter(Boolean);
  const joined = all.join("+");
  if (joined.length <= MERGED_NO_MAX) return joined;
  const shown: string[] = [];
  for (const no of all) {
    const tail = `…+${all.length - shown.length - 1}`;
    if ([...shown, no].join("+").length + tail.length > MERGED_NO_MAX) break;
    shown.push(no);
  }
  return `${shown.join("+")}…+${all.length - shown.length}`;
}

/**
 * מספר פנוי לפקע מאוחדת: הבסיס, ואם תפוס (איחוד קודם של אותן שורות שבוטל ונשאר בהיסטוריה) — "-2", "-3"…
 * גם המספר עם D (צד ב׳ של דו צדדית) חייב להיות פנוי. except — הפקע עצמה וצד ב׳ שלה (חישוב מחדש של איחוד קיים).
 */
export async function freeMergedNo(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, jobNos: string[], except: string[] = []): Promise<string> {
  const base = mergedNoBase(jobNos);
  const taken = new Set(
    (
      await sql<{ wo_no: string }>`
        select wo_no from work_orders where plant_id = ${plantId} and not (id = any(${except}))
          and (wo_no like ${`${base}%`})
      `
    ).map((r) => r.wo_no),
  );
  for (let n = 1; n < 1000; n++) {
    const no = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(no) && !taken.has(`${no}D`)) return no;
  }
  throw new Error("אין מספר פנוי לפקע המאוחדת");
}
