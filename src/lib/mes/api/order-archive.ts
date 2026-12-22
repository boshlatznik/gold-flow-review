/**
 * הזמנות ישנות (החלטת המשתמש 14.10.2026): מחיקה עד 2019, ארכיון עד 2023, ובשוטף — 18 חודשים אחרונים בלשונית "הזמנות".
 *
 * • orderYears: כמה הזמנות בכל שנה (לפי תאריך האספקה), וכמה מהן בארכיון — לבוחר השנה בלשונית.
 * • previewPurge: מה יימחק עד שנה X — ומה נשאר כי יש לו היסטוריית ייצור (פקע ששוחררה / נסגרה / דווחה / נשלחה).
 * • purgeOldOrders: המחיקה עצמה, רק לבעלים, ורק כשמספר ההזמנות שאושר זהה לתצוגה המקדימה (לא מוחקים "בהפתעה").
 *   טיוטות נמחקות דרך המחיקה המלאה הקיימת (removeDraftCore — כל החסימות שלה), הזמנה בלי פקע — ישירות.
 *   הסנכרון מהמערכת הישנה לא יוצר מחדש פקע שנמחקה כאן (sync.server: ממופה ולא קיימת — מדלגים).
 * מ־25.10 (בעלים: "תאפשר את כל המצבים, יהיה בחירה"): גם עם היסטוריה, גם עם תעודות משלוח, או ארכיון בלבד — PurgeMode למטה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { MesError, num, obj, requireMember, requireRole, settle, type Result } from "./core";
import { removeDraftCore } from "./remove-draft";


export type OrderYear = { year: number; total: number; archived: number };

/**
 * מה עושים בהזמנות עד השנה (בעלים 25.10: "תאפשר את כל המצבים, יהיה בחירה" — אחרי "באג שלא מאפשר למחוק את השנים שלפני":
 * 2017–2020 מהמערכת הישנה, כולן עם פקע סגורה, ולכן "בלי היסטוריה" לא מחק אף אחת):
 * • free    — רק הזמנות בלי היסטוריית ייצור (כמו מ־14.10).
 * • history — גם עם היסטוריה (הפקע, הדיווחים, התנועות והמשטחים שלה), חוץ מהזמנה שיש לה תעודת משלוח (מסמך הנהלת חשבונות).
 * • all     — הכל, גם תעודות המשלוח של ההזמנות האלה. תעודה שיש בה גם הזמנה חדשה יותר — נשארת, וגם ההזמנות שבה.
 * • archive — לא מוחקים: ההזמנות מוסתרות מהלשונית ומהרשימות (archived_at), ואפשר להציג אותן שוב.
 * הזמנה בקומבינציה שהאב שלה לא נמחק — נשארת (לא שוברים קומבינציה שנשארת).
 */
export type PurgeMode = "free" | "history" | "all" | "archive";
export const PURGE_MODES: PurgeMode[] = ["free", "history", "all", "archive"];

export type PurgePreview = {
  through: number;
  mode: PurgeMode;
  /** כמה הזמנות יימחקו (בארכיון — יוסתרו) */
  delete: number;
  keep: number;
  /** תעודות משלוח שיימחקו (רק ב־all) */
  deliveries: number;
  byYear: { year: number; delete: number; keep: number }[];
};

type Candidate = { id: string; year: number; ok: boolean; shipped: boolean; mixed: boolean; archived: boolean; draft: string | null };

/**
 * ok: אין לה פקע ששוחררה / נסגרה / מוחזקת, אין דיווח, ואין תעודת משלוח. shipped: יש לה שורה בתעודת משלוח. mixed: באחת
 * התעודות שלה יש גם הזמנה אחרי השנה (או בלי תאריך)
 */
async function candidates(sql: Sql, plantId: string, through: number): Promise<Candidate[]> {
  return sql<Candidate>`
    select o.id, extract(year from o.due_date)::int as year,
           (not exists (select 1 from work_orders w where w.order_id = o.id and w.status in ('released', 'done', 'held'))
            and not exists (select 1 from runs r join work_orders w on w.id = r.work_order_id where w.order_id = o.id)
            and not exists (select 1 from delivery_lines d where d.order_id = o.id)
            and o.aux_delivery_id is null
            -- חומר עזר הולך עם ההזמנה: לא נמחק לבד מהזמנה שנשארת
            and not (o.aux and exists (select 1 from orders s where s.plant_id = o.plant_id and s.order_code = o.order_code and s.id <> o.id and not s.aux
                     and (exists (select 1 from work_orders w where w.order_id = s.id and w.status in ('released', 'done', 'held')) or exists (select 1 from delivery_lines d where d.order_id = s.id))))
            and not exists (select 1 from wo_parts p join work_orders pw on pw.id = p.parent_wo_id where p.order_id = o.id and pw.status <> 'draft')) as ok,
           (exists (select 1 from delivery_lines d where d.order_id = o.id) or o.aux_delivery_id is not null) as shipped,
           exists (select 1 from delivery_lines d join delivery_lines d2 on d2.delivery_id = d.delivery_id join orders o2 on o2.id = d2.order_id
                   where d.order_id = o.id and (o2.due_date is null or o2.due_date >= make_date(${through + 1}, 1, 1))) as mixed,
           o.archived_at is not null as archived,
           (select w.id from work_orders w where w.order_id = o.id and w.status = 'draft' limit 1) as draft
    from orders o
    where o.plant_id = ${plantId} and o.due_date < make_date(${through + 1}, 1, 1)
  `;
}

const list = (ids: string[]) => JSON.stringify(ids);

/** ההזמנות שהמצב פועל עליהן. history / all: בלי הזמנה שהיא חלק מקומבינציה שהאב שלה (ההזמנה של פקע האב) לא נמחק */
async function chosen(sql: Sql, plantId: string, rows: Candidate[], mode: PurgeMode): Promise<Set<string>> {
  const pick = new Set(
    rows
      .filter((r) => (mode === "free" ? r.ok : mode === "history" ? !r.shipped : mode === "all" ? !r.mixed : !r.archived))
      .map((r) => r.id),
  );
  if (mode === "history" || mode === "all") {
    const parts = await sql<{ order_id: string; parent_order: string }>`
      select p.order_id, pw.order_id as parent_order
      from wo_parts p join work_orders pw on pw.id = p.parent_wo_id
      where p.plant_id = ${plantId}
    `;
    // עד שאין שינוי: חלק שהאב שלו נשאר — נשאר; אב שאחד החלקים שלו נשאר — גם הוא נשאר (הקומבינציה שלמה או בכלל לא)
    for (let changed = true; changed; ) {
      changed = false;
      for (const p of parts) {
        const a = pick.has(p.order_id);
        const b = pick.has(p.parent_order);
        if (a !== b && (a || b)) {
          pick.delete(p.order_id);
          pick.delete(p.parent_order);
          changed = true;
        }
      }
    }
  }
  // חומר עזר הולך עם ההזמנה, בכל מצב: נבחר רק אם כל שורות הייצור שלה נבחרו (בארכיון: או כבר בארכיון). כך גם תעודה שנושאת אותו נשארת כששורת הייצור שעליה נשארת
  const aux = await sql<{ id: string; sibling: string; sibling_archived: boolean }>`
    select a.id, s.id as sibling, s.archived_at is not null as sibling_archived from orders a
    join orders s on s.plant_id = a.plant_id and s.order_code = a.order_code and s.id <> a.id and not s.aux
    where a.plant_id = ${plantId} and a.aux
  `;
  for (const row of aux) if (!pick.has(row.sibling) && !(mode === "archive" && row.sibling_archived)) pick.delete(row.id);
  return pick;
}

/** התעודות שנמחקות עם ההזמנות: של השורות שלהן, וחיובי חומר עזר בלי תעודה */
function docsOfOrders(sql: Sql, plantId: string, idsJson: string) {
  return sql<{ id: string }>`
    select l.delivery_id as id from delivery_lines l
    where l.order_id in (select jsonb_array_elements_text(${idsJson}::jsonb)) and l.delivery_id in (select d.id from deliveries d where d.plant_id = ${plantId})
    union
    select o.aux_delivery_id from orders o where o.plant_id = ${plantId} and o.id in (select jsonb_array_elements_text(${idsJson}::jsonb)) and o.aux_delivery_id is not null
  `;
}

export const previewPurge = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { through: num(o.through), mode: modeOf(o.mode) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PurgePreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      // למסך — רק המספרים (לא רשימת ההזמנות)
      const { ids: _ids, rows: _rows, ...shown } = await previewCore(await getSql(), member.plantId, data.through, data.mode);
      return shown;
    });
  });

function modeOf(v: unknown): PurgeMode {
  return PURGE_MODES.includes(v as PurgeMode) ? (v as PurgeMode) : "free";
}

async function previewCore(sql: Sql, plantId: string, through: number, mode: PurgeMode): Promise<PurgePreview & { ids: string[]; rows: Candidate[] }> {
  if (!(through >= 2000 && through <= new Date().getFullYear() - 2)) throw new MesError("בוחרים שנה — לפחות שנתיים אחורה");
  const rows = await candidates(sql, plantId, through);
  const pick = await chosen(sql, plantId, rows, mode);
  const docs = mode === "all" && pick.size ? (await docsOfOrders(sql, plantId, list([...pick]))).map((d) => d.id) : [];
  // חומר עזר שחויב על תעודה שנמחקת נמחק איתה (purgeWithHistory), גם אם הזמנתו נשארת: נספר עם מה שנמחק
  const known = new Set(rows.map((r) => r.id));
  const later: { id: string; year: number }[] = [];
  if (docs.length) {
    const charged = await sql<{ id: string; year: number }>`select id, coalesce(extract(year from due_date)::int, ${through}) as year from orders where plant_id = ${plantId} and aux and aux_delivery_id in (select jsonb_array_elements_text(${list(docs)}::jsonb))`;
    for (const row of charged) {
      pick.add(row.id);
      if (!known.has(row.id)) later.push(row);
    }
  }
  const years = new Map<number, { delete: number; keep: number }>();
  const count = (year: number, gone: boolean) => {
    const y = years.get(year) ?? { delete: 0, keep: 0 };
    if (gone) y.delete += 1;
    else y.keep += 1;
    years.set(year, y);
  };
  for (const r of rows) count(r.year, pick.has(r.id));
  // מבלט שנמחק עם התעודה ותאריכו מאוחר יותר: בטבלה כמו בסיכום
  for (const row of later) count(Number(row.year), true);
  const ids = [...pick];
  const deliveries = docs.length;
  const byYear = [...years.entries()].sort((a, b) => a[0] - b[0]).map(([year, v]) => ({ year, ...v }));
  return { through, mode, delete: ids.length, keep: rows.filter((r) => !pick.has(r.id)).length, deliveries, byYear, ids, rows };
}

export const purgeOldOrders = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { through: num(o.through), mode: modeOf(o.mode), confirm: num(o.confirm) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ deleted: number; kept: number; deliveries: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const sql = await getSql();
      const preview = await previewCore(sql, member.plantId, data.through, data.mode);
      if (preview.delete !== data.confirm) throw new MesError(`המספר השתנה מאז התצוגה המקדימה (${preview.delete} במקום ${data.confirm}) — בודקים שוב ומאשרים`);
      if (data.mode === "archive") {
        for (let i = 0; i < preview.ids.length; i += 500) {
          await sql`update orders set archived_at = now() where plant_id = ${member.plantId} and archived_at is null and id in (select jsonb_array_elements_text(${list(preview.ids.slice(i, i + 500))}::jsonb))`;
        }
        return { deleted: preview.delete, kept: preview.keep, deliveries: 0 };
      }
      if (data.mode === "history" || data.mode === "all") return purgeWithHistory(sql, member.plantId, preview.ids, preview.keep, data.mode === "all");
      return purgeFree(sql, member, preview);
    });
  });

/**
 * מחיקה עם ההיסטוריה: (all) תעודות המשלוח של ההזמנות — השורות, תנועות המלאי והמשטחים שבהן נמחקים איתן; חלקי הקומבינציות;
 * ואז ההזמנות — הפקעות, השלבים, הדיווחים, התנועות והמשטחים שלהן נמחקים איתן (on delete cascade)
 */
async function purgeWithHistory(sql: Sql, plantId: string, ids: string[], keep: number, withDeliveries: boolean): Promise<{ deleted: number; kept: number; deliveries: number }> {
  let deleted = 0;
  let deliveries = 0;
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = list(ids.slice(i, i + 500));
    if (withDeliveries) {
      const docIds = list((await docsOfOrders(sql, plantId, chunk)).map((d) => d.id));
      // חומר עזר שחויב על תעודה שנמחקת נמחק איתה: אחרת הוא נראה כאילו לא חויב, ויחויב שוב
      const auxGone = await sql<{ id: string }>`delete from orders o where o.plant_id = ${plantId} and o.aux and o.aux_delivery_id in (select jsonb_array_elements_text(${docIds}::jsonb)) returning o.id`;
      deleted += auxGone.filter((row) => ids.includes(row.id)).length;
      const gone = await sql<{ id: string }>`
        delete from deliveries d where d.plant_id = ${plantId} and d.id in (select jsonb_array_elements_text(${docIds}::jsonb))
        returning d.id
      `;
      deliveries += gone.length;
    }
    await sql`
      delete from wo_parts where plant_id = ${plantId}
        and (order_id in (select jsonb_array_elements_text(${chunk}::jsonb))
             or parent_wo_id in (select w.id from work_orders w where w.order_id in (select jsonb_array_elements_text(${chunk}::jsonb))))
    `;
    const res = await sql<{ id: string }>`
      delete from orders o where o.plant_id = ${plantId} and o.id in (select jsonb_array_elements_text(${chunk}::jsonb))
        and not exists (select 1 from delivery_lines d where d.order_id = o.id)
      returning o.id
    `;
    deleted += res.length;
  }
  return { deleted, kept: keep + (ids.length - deleted), deliveries };
}

/** בלי היסטוריה (מ־14.10): טיוטות דרך המחיקה המלאה הקיימת (removeDraftCore — כל החסימות שלה), הזמנה בלי פקע — ישירות */
async function purgeFree(sql: Sql, member: Awaited<ReturnType<typeof requireMember>>, preview: { ids: string[]; rows: Candidate[]; keep: number }): Promise<{ deleted: number; kept: number; deliveries: number }> {
  const pick = new Set(preview.ids);
  const rows = preview.rows.filter((r) => pick.has(r.id));
  let deleted = 0;
  let kept = preview.keep;
  const done = new Set<string>();
  for (const r of rows) {
    if (done.has(r.id)) continue;
    try {
      if (r.draft) {
        // טיוטה (גם קומבינציה — כל ההזמנות שבה): המחיקה המלאה הקיימת
        const gone = await removeDraftCore(member, { woId: r.draft, mode: "delete" });
        deleted += Math.max(1, gone.rows.length);
        done.add(r.id);
      } else {
        const res = await sql<{ id: string }>`
          delete from orders o where o.id = ${r.id} and o.plant_id = ${member.plantId}
            and not exists (select 1 from work_orders w where w.order_id = o.id and w.status <> 'cancelled')
            and not exists (select 1 from wo_parts p where p.order_id = o.id)
          returning o.id
        `;
        if (res[0]) deleted += 1;
        else kept += 1;
        done.add(r.id);
      }
    } catch {
      kept += 1;
    }
  }
  return { deleted, kept, deliveries: 0 };
}

export const orderYears = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<OrderYear[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production");
      const sql = await getSql();
      const rows = await sql<{ year: number; total: number; archived: number }>`
        select extract(year from due_date)::int as year, count(*)::int as total, count(*) filter (where archived_at is not null)::int as archived
        from orders where plant_id = ${member.plantId} group by 1 order by 1 desc
      `;
      return rows.map((r) => ({ year: Number(r.year), total: Number(r.total), archived: Number(r.archived) }));
    });
  });
