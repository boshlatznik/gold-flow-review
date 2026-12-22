/**
 * ניקוי מערכת הניסוי לפני הייבוא מהמערכת הישנה: מוחק את ההזמנות והפקעות שנפתחו בניסוי — לא את מה שיובא מהישנה.
 *
 * • previewTrialWipe: בדיוק מה יימחק, בספירה לכל סוג. לא מוחק כלום.
 * • runTrialWipe: מוחק, רק אחרי אישור מנהל שמקליד את מספר ההזמנות שבתצוגה (כך לא נמחק משהו שלא נראה).
 *
 * נמחק: הזמנות שאין להן פקע מהישנה, ואיתן הפקעות, הניתוב, הדיווחים, התנועות, המשטחים, תוויות המיכל, דחיות האספקה,
 *   התכנון בגאנט, הערכות האספקה וההתראות; תעודות משלוח שיש בהן הזמנה כזו; חיובי חומר עזר בלי תעודה; חלקי קומבינציה; קבצי ההזמנה; צילומי הלוח.
 * נשאר: לקוחות, פריטים, עובדים, מכונות, תחנות, הצעות מחיר (הקישור להזמנה מתנתק), הגדרות, וכל מה שיובא מהישנה.
 * לא עושה: לא מאפס את מספור הפקעות וההזמנות (המספור של החדשה ממשיך).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, num, obj, requireManager, requireMember, settle } from "./core";
import { LEGACY_STANDALONE, STANDALONE_REFUSED } from "@/lib/mes/legacy/mapping";
import type { Result } from "./core";

export type WipePreview = { label: string; count: number }[];

/** ההזמנות של הניסוי: כל הזמנה שאין לה פקע שיובאה מהמערכת הישנה */
async function trialOrders(sql: Sql, plantId: string): Promise<string[]> {
  const rows = await sql<{ id: string }>`
    select o.id from orders o
    where o.plant_id = ${plantId}
      and not exists (select 1 from work_orders w where w.order_id = o.id and coalesce(w.legacy_no, '') <> '')
  `;
  return rows.map((r) => r.id);
}

async function counts(sql: Sql, plantId: string): Promise<WipePreview> {
  const orders = await trialOrders(sql, plantId);
  const set = new Set(orders);
  const n = async (label: string, rows: { n: number }[]) => ({ label, count: Number(rows[0]?.n ?? 0) });
  const wos = (await sql<{ id: string; order_id: string }>`select id, order_id from work_orders where plant_id = ${plantId}`).filter((w) => set.has(w.order_id));
  const woSet = new Set(wos.map((w) => w.id));
  const countBy = async (label: string, rows: { key: string }[], keys: Set<string>) => ({ label, count: rows.filter((r) => keys.has(r.key)).length });
  return [
    { label: "הזמנות", count: orders.length },
    { label: "פקעות", count: wos.length },
    await countBy("דיווחים בתחנות", await sql<{ key: string }>`select work_order_id as key from runs where plant_id = ${plantId}`, woSet),
    await countBy("תנועות", await sql<{ key: string }>`select work_order_id as key from movements where plant_id = ${plantId}`, woSet),
    {
      label: "תעודות משלוח",
      count: new Set((await sql<{ d: string; o: string }>`select l.delivery_id as d, l.order_id as o from delivery_lines l join deliveries d on d.id = l.delivery_id where d.plant_id = ${plantId}`).filter((r) => set.has(r.o)).map((r) => r.d)).size + Number((await sql<{ n: number }>`select count(*)::int as n from deliveries where plant_id = ${plantId} and kind = 'charge'`)[0]?.n ?? 0),
    },
    await countBy("משטחים", await sql<{ key: string }>`select source_wo_id as key from pallets where plant_id = ${plantId}`, woSet),
    {
      label: "חלקי קומבינציה",
      count: (await sql<{ o: string; p: string }>`select order_id as o, parent_wo_id as p from wo_parts where plant_id = ${plantId}`).filter((r) => set.has(r.o) || woSet.has(r.p)).length,
    },
    await countBy("דחיות אספקה", await sql<{ key: string }>`select order_id as key from delivery_slips where plant_id = ${plantId}`, set),
    await n(
      "קבצי הזמנה",
      await sql<{ n: number }>`
        select count(*)::int as n from order_files f where f.plant_id = ${plantId}
          and f.order_no in (select o.order_no from orders o where o.plant_id = ${plantId}
            and not exists (select 1 from work_orders w where w.order_id = o.id and coalesce(w.legacy_no, '') <> ''))
      `,
    ),
  ];
}

export const previewTrialWipe = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<WipePreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return counts(await getSql(), member.plantId);
    });
  });

export const runTrialWipe = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ confirm: num(obj(input).confirm, -1) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<WipePreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      // "ניסוי" = כל מה שלא הגיע מהישנה, שזו מהיום כל העבודה האמיתית
      if ((await sql<{ mode: string }>`select mode from legacy_sync where plant_id = ${member.plantId}`)[0]?.mode === LEGACY_STANDALONE) throw new MesError(STANDALONE_REFUSED);
      const before = await counts(sql, member.plantId);
      const orders = before[0]!.count;
      if (data.confirm !== orders) throw new MesError(`לאישור הקלידו את מספר ההזמנות שיימחקו: ${orders}`);
      const plantId = member.plantId;
      await withTransaction(async (tx) => {
        await tx`delete from deliveries where plant_id = ${plantId} and kind = 'charge'`;
        await tx`
          delete from deliveries where plant_id = ${plantId} and id in (
            select l.delivery_id from delivery_lines l join orders o on o.id = l.order_id
            where o.plant_id = ${plantId} and not exists (select 1 from work_orders w where w.order_id = o.id and coalesce(w.legacy_no, '') <> ''))
        `;
        await tx`
          delete from wo_parts where plant_id = ${plantId} and (
            order_id in (select o.id from orders o where o.plant_id = ${plantId} and not exists (select 1 from work_orders w where w.order_id = o.id and coalesce(w.legacy_no, '') <> ''))
            or parent_wo_id in (select w2.id from work_orders w2 join orders o on o.id = w2.order_id where o.plant_id = ${plantId}
              and not exists (select 1 from work_orders w where w.order_id = o.id and coalesce(w.legacy_no, '') <> '')))
        `;
        await tx`
          delete from order_files where plant_id = ${plantId} and order_no in (
            select o.order_no from orders o where o.plant_id = ${plantId} and not exists (select 1 from work_orders w where w.order_id = o.id and coalesce(w.legacy_no, '') <> ''))
        `;
        await tx`
          update quotes set order_id = null where plant_id = ${plantId} and order_id in (
            select o.id from orders o where o.plant_id = ${plantId} and not exists (select 1 from work_orders w where w.order_id = o.id and coalesce(w.legacy_no, '') <> ''))
        `;
        await tx`
          delete from orders o where o.plant_id = ${plantId} and not exists (select 1 from work_orders w where w.order_id = o.id and coalesce(w.legacy_no, '') <> '')
        `;
        // צילומי הלוח של תקופת הניסוי
        await tx`delete from station_daily where plant_id = ${plantId}`;
        await tx`delete from floor_daily where plant_id = ${plantId}`;
      });
      return counts(sql, plantId);
    });
  });
