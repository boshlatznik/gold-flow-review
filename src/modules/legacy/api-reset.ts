/**
 * מחיקה לפני הייבוא המלא מהמערכת הישנה (בעלים 31.10.2026, יום לפני המעבר: "תמחק את כל מסד הנתונים באתר ותשאב את כל מסד
 * הנתונים של המערכת הישנה מתחילת 2022"; ההיקף שאושר: כל נתוני הייצור, "ובנוסף גם הצעות מחיר פריטים שנוצרו במערכת החדשה").
 *
 * • previewLegacyReset: בדיוק מה יימחק, בספירה לכל סוג. לא מוחק כלום.
 * • runLegacyReset: מוחק — בעלים בלבד, אחרי הקלדת מספר הפקעות שבתצוגה. קודם הסנכרון עובר ל"כבוי" (אצווה מהסוכן לא נכנסת
 *   באמצע). אחרי שהסוכן ב־GOLD-SERVER מאופס לתאריך החדש (reimport-2022.cmd) מחזירים ל"כתיבה", והריצה המלאה מייבאת הכל מחדש.
 *
 * נמחק: כל ההזמנות והפקעות (מהישנה ושנפתחו כאן) וכל מה שתלוי בהן — ניתוב, דיווחים, תנועות, משטחים, תוויות, קומבינציות,
 *   תעודות משלוח (עם סריקות המשלוח ותעודות ההתאמה שלהן), דחיות ואומדני אספקה, גאנט, התראות, משימות ותזכורות של פקעות,
 *   הדפסות בתור, קבצי הזמנה, שינויים וטיוטות של הזמנות, צילומי הלוח; הצעות המחיר; פריטים שנוצרו כאן (לא מ־tbl_Catalog
 *   בישנה) עם ההיסטוריה והאריזה שלהם; הרישום של הייבוא (מיפוי הפקעות, המסכים, שאלות פתוחות) — כדי שהייבוא יתחיל נקי.
 * נשאר: משתמשים והרשאות, הגדרות, תחנות ומכונות, לקוחות וספקים, מבלטים (מיקומים והיסטוריה), פנטונים ומלאי, פריטים מהישנה,
 *   המחירון, הדואר, המפתחות של הסוכנים, ההחלטות של הייבוא, הגיבויים.
 * מספור: מספרי הפקע יהיו כמו בישנה, ופקע חדשה ממשיכה מהגבוה שבהם (ensureCounter); הזמנות, תעודות משלוח, קומבינציות
 *   והצעות — ממשיכים, כך שאף מספר שכבר יצא (למשל תעודה בחשבשבת) לא חוזר.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, num, obj, requireMember, requireModule, requireRole, settle } from "@/lib/mes/api/core";
import { LEGACY_STANDALONE, STANDALONE_REFUSED } from "@/lib/mes/legacy/mapping";
import type { Result } from "@/lib/mes/api/core";
import type { WipePreview } from "@/lib/mes/api/trial-wipe";

/** הייבוא מחדש — מתחילת 2022 (בעלים 31.10.2026) */
export const REIMPORT_FROM = "2022-01-01";

async function counts(sql: Sql, plantId: string): Promise<WipePreview> {
  const n = async (label: string, rows: Promise<{ n: number }[]>) => ({ label, count: Number((await rows)[0]?.n ?? 0) });
  return [
    await n("פקעות", sql`select count(*)::int as n from work_orders where plant_id = ${plantId}`),
    await n("הזמנות", sql`select count(*)::int as n from orders where plant_id = ${plantId}`),
    await n("דיווחים בתחנות", sql`select count(*)::int as n from runs where plant_id = ${plantId}`),
    await n("תנועות", sql`select count(*)::int as n from movements where plant_id = ${plantId}`),
    await n("משטחים", sql`select count(*)::int as n from pallets where plant_id = ${plantId}`),
    await n("תעודות משלוח", sql`select count(*)::int as n from deliveries where plant_id = ${plantId}`),
    await n("הצעות מחיר", sql`select count(*)::int as n from quotes where plant_id = ${plantId}`),
    // פריט שלא הגיע מ־tbl_Catalog בישנה = נוצר כאן
    await n("פריטים שנוצרו ב־GOLD FLOW", sql`select count(*)::int as n from items i where i.plant_id = ${plantId} and not exists (select 1 from legacy_map m where m.plant_id = i.plant_id and m.source_table = 'tbl_Catalog' and m.new_id = i.id)`),
    await n("משימות של פקעות", sql`select count(*)::int as n from tasks where plant_id = ${plantId} and work_order_id is not null`),
  ];
}

export const previewLegacyReset = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<WipePreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireRole(member, "owner");
      return counts(await getSql(), member.plantId);
    });
  });

export const runLegacyReset = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ confirm: num(obj(input).confirm, -1) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<WipePreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "legacy");
      requireRole(member, "owner");
      const sql = await getSql();
      const plantId = member.plantId;
      if ((await sql<{ mode: string }>`select mode from legacy_sync where plant_id = ${plantId}`)[0]?.mode === LEGACY_STANDALONE) throw new MesError(STANDALONE_REFUSED);
      const jobs = (await counts(sql, plantId))[0]!.count;
      if (data.confirm !== jobs) throw new MesError(`לאישור הקלידו את מספר הפקעות שיימחקו: ${jobs}`);
      // הסנכרון נעצר לפני המחיקה: אצווה מהסוכן לא נכנסת באמצע
      await sql`update legacy_sync set mode = 'off' where plant_id = ${plantId}`;
      await withTransaction(async (tx) => {
        await tx`select set_config('statement_timeout', '280s', true)`;
        // תעודות משלוח וכל מה שתלוי בהן (שורות, משטחים, אירועים, תעודות התאמה — בהמשך מחיקה)
        await tx`delete from delivery_stock_moves where plant_id = ${plantId}`;
        await tx`delete from ship_scans where plant_id = ${plantId}`;
        await tx`delete from deliveries where plant_id = ${plantId}`;
        await tx`delete from print_jobs where plant_id = ${plantId}`;
        // הפקעות: מהילדים להורים, כל טבלה במשפט אחד
        await tx`delete from wo_parts where plant_id = ${plantId}`;
        await tx`delete from die_cuts where plant_id = ${plantId}`;
        await tx`delete from runs where plant_id = ${plantId}`;
        await tx`delete from route_steps where work_order_id in (select id from work_orders where plant_id = ${plantId})`;
        await tx`delete from movements where plant_id = ${plantId}`;
        await tx`delete from pallets where plant_id = ${plantId}`;
        await tx`delete from box_labels where plant_id = ${plantId}`;
        await tx`delete from control_alerts where plant_id = ${plantId}`;
        await tx`delete from delivery_estimates where plant_id = ${plantId}`;
        await tx`delete from delivery_slips where plant_id = ${plantId}`;
        await tx`delete from plan_changes where plant_id = ${plantId}`;
        await tx`delete from reminders where plant_id = ${plantId}`;
        await tx`delete from tasks where plant_id = ${plantId} and work_order_id is not null`;
        await tx`delete from work_orders where plant_id = ${plantId}`;
        await tx`delete from order_files where plant_id = ${plantId}`;
        await tx`delete from order_changes where plant_id = ${plantId}`;
        await tx`delete from order_drafts where plant_id = ${plantId}`;
        await tx`delete from orders where plant_id = ${plantId}`;
        // הצעות המחיר
        await tx`delete from agent_quotes where plant_id = ${plantId}`;
        await tx`delete from quotes where plant_id = ${plantId}`;
        // פריטים שנוצרו כאן, עם ההיסטוריה והאריזה שלהם
        await tx`delete from item_changes c where c.plant_id = ${plantId} and exists (select 1 from items i where i.id = c.item_id and i.plant_id = c.plant_id and not exists (select 1 from legacy_map m where m.plant_id = i.plant_id and m.source_table = 'tbl_Catalog' and m.new_id = i.id))`;
        await tx`delete from items i where i.plant_id = ${plantId} and not exists (select 1 from legacy_map m where m.plant_id = i.plant_id and m.source_table = 'tbl_Catalog' and m.new_id = i.id)`;
        await tx`delete from item_pack p where p.plant_id = ${plantId} and not exists (select 1 from items i where i.plant_id = p.plant_id and lower(i.item_code) = lower(p.item_code))`;
        await tx`delete from pack_weights p where p.plant_id = ${plantId} and not exists (select 1 from items i where i.plant_id = p.plant_id and lower(i.item_code) = lower(p.item_code))`;
        // צילומי הלוח והסיכומים היומיים של הפקעות שנמחקו
        await tx`delete from station_daily where plant_id = ${plantId}`;
        await tx`delete from floor_daily where plant_id = ${plantId}`;
        await tx`delete from daily_briefs where plant_id = ${plantId}`;
        // הרישום של הייבוא מתחיל נקי — אחרת פקע שכבר יובאה נחשבת "נמחקה כאן" ולא נוצרת מחדש. ההחלטות נשארות
        await tx`delete from legacy_map where plant_id = ${plantId} and (source_table = 'tbl_PO' or new_table in ('work_orders', 'orders'))`;
        await tx`delete from legacy_screens where plant_id = ${plantId}`;
        await tx`delete from legacy_dry_seen where plant_id = ${plantId}`;
        await tx`delete from legacy_refresh where plant_id = ${plantId}`;
        await tx`delete from legacy_keep where plant_id = ${plantId}`;
        await tx`delete from legacy_issues where plant_id = ${plantId} and status = 'open'`;
        // הסוכן מאפס את עצמו בפנייה הבאה: מ־1.1.2022 וריצה מלאה (בלי לגעת בקבצים בשרת)
        await tx`update legacy_sync set last_report = '{}', current_run = '', last_error = '', reset_id = ${crypto.randomUUID()}, reset_cutoff = ${REIMPORT_FROM} where plant_id = ${plantId}`;
        // מספרי הפקע: ensureCounter מעלה מעל המספר הגבוה שייובא — כמו בישנה
        await tx`update plant_counters set next_job = 1 where plant_id = ${plantId}`;
      }, { timeoutMs: 290_000 });
      return counts(sql, plantId);
    });
  });
