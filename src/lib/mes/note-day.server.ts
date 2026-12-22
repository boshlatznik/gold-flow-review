/**
 * LOGIX שלב 0 (הבעלים 19.11, באגים 1 ו־6): תעודה ויום, כלל אחד בשרת לכל מי שמשבץ (הלוח, הבוט, ההנפקה, טיוטה מהנהג).
 *
 * • באג 6, "אותה תעודה בשני ימים": `placeNoteOnDay` הוא הכותב היחיד ל־truck_assignments. שיבוץ ליום מוחק באותה טרנזקציה
 *   את השיבוץ של אותה תעודה בכל יום אחר מהיום והלאה, מסמן את הסידורים שנפגעו לחישוב (טיוטה), ורושם ביומן הפעולות.
 *   ימים שעברו לא נמחקים: הם ההיסטוריה של מה שהנהג קיבל, ומהם נגזר המצב של באג 1. כפילויות קיימות לא מתנקות לבד
 *   (הדוח לקריאה בלבד: week-assignment-conflicts.server.ts, scripts/logix-cross-day-assignments.mjs).
 * • באג 1, "לא ידוע, ממתינה לאישור מסירה": תעודה שהונפקה ולא נחתמה, ששובצה ביום שעבר למשאית שהסידור שלה אושר
 *   (הטלפון רואה רק סידור מאושר), לא חוזרת לרשימת השיבוץ כאילו היא חדשה. יוצאים מהמצב רק בפעולת אדם מתועדת
 *   "הסחורה כאן, לשבץ מחדש" (delivery_actions.action = 'replanHere', אחרי אישור הסידור), חתימה, או "כבר סופקה".
 *   אישור סידור לבד לא מוכיח שהתעודה יצאה, ולכן המצב הוא "לא ידוע" ולא "בדרך".
 */
import { PICKUP_NO_TRUCK } from "@/lib/mes/rules/delivery-method";
import type { Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { isBot, logUserAction, type DeliveryActor } from "@/lib/mes/delivery-actions.server";
import { fmtDate, israelYmd } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";

import { UNCONFIRMED_LABEL, UNCONFIRMED_NOTES } from "@/lib/mes/rules/unconfirmed-notes";
export { UNCONFIRMED_LABEL, UNCONFIRMED_NOTES };

export type UnconfirmedNote = { deliveryId: string; docNo: string; day: string; deviceId: string; truck: string };

/** תעודות במצב "לא ידוע" במפעל (או רק מתוך ids). today לבדיקות */
export async function unconfirmedNotes(sql: Sql, plantId: string, ids: string[] | null = null, today = israelYmd()): Promise<Map<string, UnconfirmedNote>> {
  if (ids && !ids.length) return new Map();
  const rows = await sql<{ delivery_id: string; day: string; device_id: string; truck: string; doc_no: string }>`
    with last as (
      select distinct on (a.delivery_id) a.delivery_id, a.day, a.device_id, p.approved_at
      from truck_assignments a
      join truck_day_plans p on p.plant_id = a.plant_id and p.device_id = a.device_id and p.day = a.day and p.status = 'approved'
      where a.plant_id = ${plantId} and a.day < ${today}::date and a.day >= ${today}::date - 60
        and (${ids === null} or a.delivery_id = any(${ids ?? []}::text[]))
      order by a.delivery_id, a.day desc
    )
    select l.delivery_id, l.day::text as day, l.device_id, coalesce(v.name, '') as truck, d.doc_no
    from last l
    join deliveries d on d.id = l.delivery_id and d.plant_id = ${plantId}
    left join driver_devices v on v.id = l.device_id and v.plant_id = ${plantId}
    where d.status = 'issued' and d.pod_name = ''
      and not exists (
        select 1 from delivery_actions x
        where x.plant_id = ${plantId} and x.action = 'replanHere' and x.ok and x.actor_kind = 'user'
          and x.ids @> jsonb_build_array(l.delivery_id) and x.at > coalesce(l.approved_at, l.day::timestamptz)
      )
  `;
  return new Map(rows.map((r) => [r.delivery_id, { deliveryId: r.delivery_id, docNo: docLabel(r.doc_no), day: r.day, deviceId: r.device_id, truck: r.truck }]));
}

/** ההודעה כשמשבצים תעודה במצב "לא ידוע" */
export function unconfirmedMessage(u: UnconfirmedNote): string {
  return `תעודה ${u.docNo} יצאה ב־${fmtDate(u.day)}${u.truck ? ` ב${u.truck}` : ""} ולא נחתמה: ${UNCONFIRMED_LABEL}. אם הסחורה כאן, לוחצים "הסחורה כאן, לשבץ מחדש"; אם סופקה, "כבר סופקה…"`;
}

/**
 * האם מותר לשבץ את התעודות: הבוט נדחה תמיד על תעודה במצב "לא ידוע"; אדם נדחה רק כשהמתג block דלוק.
 */
export async function assertAssignable(sql: Sql, actor: DeliveryActor, ids: string[]): Promise<void> {
  if (!isBot(actor) && !UNCONFIRMED_NOTES.block) return;
  const open = await unconfirmedNotes(sql, actor.plantId, ids);
  const first = [...open.values()][0];
  if (first) throw new MesError(unconfirmedMessage(first));
}

/**
 * הכותב היחיד לשיבוץ תעודה (truck_assignments). deviceId "" = הוצאה מהמשאית ביום הזה בלבד.
 * עם משאית: התעודה נכנסת ליום ולמשאית, ויוצאת מכל יום אחר מהיום והלאה, באותה טרנזקציה (sql צריך להיות טרנזקציה).
 * mode "keep": אם כבר משובצת ביום הזה, לא משנים את המשאית (הנפקה מתכנון מוקדם).
 * מחזיר את המשאיות והימים שהתעודה יצאה מהם (חוץ מהיום הזה), אחרי שסומנו לחישוב.
 */
export async function placeNoteOnDay(
  sql: Sql,
  actor: DeliveryActor,
  deliveryId: string,
  day: string,
  deviceId: string,
  mode: "update" | "keep" = "update",
  /** משרד/בוט (שיבוץ מהלוח): undefined = בלי בדיקה (הנפקה, טיוטת נהג) */
  reason?: string,
): Promise<{ placed: boolean; otherDays: { deviceId: string; day: string }[] }> {
  // נעילת התעודה: שני שיבוצים בו זמנית לאותה תעודה לא משאירים אותה בשני ימים
  const doc = (await sql<{ id: string; delivery_method: string }>`select id, delivery_method from deliveries where id = ${deliveryId} and plant_id = ${actor.plantId} for update`)[0];
  if (!doc) return { placed: false, otherDays: [] };
  if (!deviceId) {
    await sql`delete from truck_assignments where plant_id = ${actor.plantId} and day = ${day}::date and delivery_id = ${deliveryId}`;
    return { placed: false, otherDays: [] };
  }
  // איסוף עצמי (rules/delivery-method): תעודה כזו לא עולה על משאית, מכל דרך
  if (doc.delivery_method === "pickup") throw new MesError(PICKUP_NO_TRUCK);
  const placed =
    mode === "keep"
      ? (await sql`
          insert into truck_assignments (plant_id, day, delivery_id, device_id) values (${actor.plantId}, ${day}::date, ${deliveryId}, ${deviceId})
          on conflict (day, delivery_id) do nothing returning delivery_id
        `).length > 0
      : (await sql`
          insert into truck_assignments (plant_id, day, delivery_id, device_id) values (${actor.plantId}, ${day}::date, ${deliveryId}, ${deviceId})
          on conflict (day, delivery_id) do update set device_id = excluded.device_id returning delivery_id
        `).length > 0;
  // ימים אחרים שהתעודה יוצאת מהם: גם שם סידור שהנהג קיבל דורש סיבה / נחסם לבוט (מתג logix_blocks)
  const others = await sql<{ device_id: string; day: string }>`
    select device_id, day::text as day from truck_assignments where plant_id = ${actor.plantId} and delivery_id = ${deliveryId} and day <> ${day}::date and day >= ${israelYmd()}::date
  `;
  if (reason !== undefined && others.length) {
    const { guardLockedChange } = await import("@/lib/mes/logix.server");
    await guardLockedChange(sql, actor, "moveNoteDay", others.map((o) => ({ day: o.day, deviceId: o.device_id })), reason);
  }
  const gone = await sql<{ device_id: string; day: string }>`
    delete from truck_assignments where plant_id = ${actor.plantId} and delivery_id = ${deliveryId} and day <> ${day}::date and day >= ${israelYmd()}::date
    returning device_id, day::text as day
  `;
  for (const g of gone) {
    await sql`
      update truck_day_plans set stale = true, status = case when status = 'approved' and received_at is not null then status else 'draft' end, approved_at = case when status = 'approved' and received_at is not null then approved_at else null end, approved_by_name = case when status = 'approved' and received_at is not null then approved_by_name else '' end
      where plant_id = ${actor.plantId} and day = ${g.day}::date and device_id = ${g.device_id} and jsonb_array_length(stops) > 0
    `;
  }
  if (gone.length) {
    await logUserAction(sql, actor, "moveNoteDay", { deliveryId, to: { day, deviceId }, from: gone.map((g) => ({ day: g.day, deviceId: g.device_id })) }, [deliveryId], { strict: true });
  }
  return { placed, otherDays: gone.map((g) => ({ deviceId: g.device_id, day: g.day })) };
}
