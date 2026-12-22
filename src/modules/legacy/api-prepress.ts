/**
 * מחיקת פקעות קדם ייצור מהישנה (בעלים 1.11.2026: "אם הן קדם ייצור הן לא E - אפשר למחוק את פקעות קדם הייצור - אין בהם שימוש היום").
 * מה נחשב קדם ייצור: rules/legacy-prepress.ts. הייבוא כבר לא מביא חדשות כאלה (src/modules/legacy/server/sync.server.ts).
 *
 * • previewLegacyPrepress: כמה יימחקו, דוגמאות, וכמה נשארות ולמה. לא מוחק כלום.
 * • deleteLegacyPrepress: מוחק — בעלים בלבד, אחרי הקלדת מספר הפקעות שבתצוגה.
 * נמחקת רק פקע שנסגרה, בלי דיווחים, משטחים ואספקה. פקע שעוד פתוחה בתחנה נשארת עד שתיסגר.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { PREPRESS_SERIES } from "@/lib/mes/rules/legacy-prepress";
import { MesError, num, obj, requireMember, requireModule, requireRole, settle, type Result } from "@/lib/mes/api/core";

type Sql = Awaited<ReturnType<typeof getSql>>;

export type PrepressPreview = { deletable: number; sample: string[]; open: number; withWork: number };

type Row = { id: string; order_id: string; wo_no: string; status: string; busy: boolean };

/** כל פקעות קדם הייצור המיובאות. עסוקה = יש לה דיווח, משטח, אספקה, או שהיא חלק מקומבינציה */
async function prepressJobs(sql: Sql, plantId: string): Promise<Row[]> {
  return sql<Row>`
    select w.id, w.order_id, w.wo_no, w.status,
           (exists (select 1 from runs r where r.work_order_id = w.id)
            or exists (select 1 from pallets p where p.source_wo_id = w.id or p.dest_wo_id = w.id)
            or exists (select 1 from delivery_stock_moves d where d.order_id = w.order_id)
            or exists (select 1 from wo_parts p where p.child_wo_id = w.id or p.parent_wo_id = w.id)) as busy
    from work_orders w
    where w.plant_id = ${plantId} and coalesce(w.legacy_no, '') <> ''
      and (w.legacy_no ~ ${PREPRESS_SERIES}
           or not exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id not in ('prepress', 'ship')))
    order by w.wo_no
  `;
}

const closed = (r: Row) => r.status === "done" || r.status === "cancelled";

function previewOf(rows: Row[]): PrepressPreview {
  const deletable = rows.filter((r) => closed(r) && !r.busy);
  return { deletable: deletable.length, sample: deletable.slice(0, 12).map((r) => r.wo_no), open: rows.filter((r) => !closed(r)).length, withWork: rows.filter((r) => closed(r) && r.busy).length };
}

export const previewLegacyPrepress = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PrepressPreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireRole(member, "owner");
      return previewOf(await prepressJobs(await getSql(), member.plantId));
    });
  });

export const deleteLegacyPrepress = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ confirm: num(obj(input).confirm, -1) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PrepressPreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireRole(member, "owner");
      const plantId = member.plantId;
      const rows = (await prepressJobs(await getSql(), plantId)).filter((r) => closed(r) && !r.busy);
      if (data.confirm !== rows.length) throw new MesError(`לאישור הקלידו את מספר הפקעות שיימחקו: ${rows.length}`);
      await withTransaction(async (tx) => {
        const woIds = JSON.stringify(rows.map((r) => r.id));
        const orderIds = JSON.stringify([...new Set(rows.map((r) => r.order_id))]);
        await tx`delete from work_orders where plant_id = ${plantId} and id in (select jsonb_array_elements_text(${woIds}::jsonb))`;
        // ההזמנה של פקע כזאת: בלי פקע אחרת היא נמחקת איתה, ולא חוזרת למסך הפתיחה
        await tx`
          delete from orders where plant_id = ${plantId} and id in (select jsonb_array_elements_text(${orderIds}::jsonb))
            and not exists (select 1 from work_orders x where x.order_id = orders.id)
        `;
      });
      return previewOf(await prepressJobs(await getSql(), plantId));
    });
  });
