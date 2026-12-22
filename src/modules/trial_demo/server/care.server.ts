/**
 * מחיקת מפעלי ניסיון ותזכורות לפניה (משתמש, 20.10.2026: "מדיניות מחיקה"). הריצה הלילית (routes/api/control) קוראת
 * ל־trialHousekeeping; הקונה יכול למחוק בעצמו (api/trial.ts deleteMyTrial).
 *
 * • 3 ימים לפני הנעילה — מייל "הניסיון מסתיים בקרוב"; 7 ימים לפני המחיקה — מייל "מפעל הניסיון יימחק". פעם אחת כל אחד,
 *   רק למייל שאומת (מייל שלא אומת אולי של מישהו אחר), ב־OUT של GOLD FLOW (mail/trial-mail.server.ts).
 *   לא נשלח (אין תיבה מחוברת) — לא מסומן, וננסה בלילה הבא.
 * • 60 יום אחרי הנעילה — deleteTrialPlant: המפעל וכל מה שבו.
 *
 * deleteTrialPlant מוחק רק מפעל שרשום ב־trial_plants ושהמשתמש שלו "trial-…" — מפעל רגיל (אות הזהב) נדחה תמיד.
 * המחיקה: plants (רוב הטבלאות נמחקות איתו ב־on delete cascade), ואחריה כל טבלה עם plant_id — כך שגם טבלה חדשה בלי
 * cascade לא משאירה שאריות; בסוף המשתמש (התחברויות, חשבון), אסימוני better-auth שלו, וקבצי Blob של המפעל.
 */
import { getSql, withTransaction } from "@/lib/db";
import { isTrialUserId } from "@/lib/auth/trial-user";
import { TRIAL_DELETE_AFTER_DAYS, TRIAL_DELETE_MAIL_DAYS, TRIAL_LOCK_MAIL_DAYS } from "@/modules/trial_demo/rules/trial";
import { sendTrialDeleteMail, sendTrialLockMail, trialContact } from "@/modules/trial_demo/server/mail.server";

export class NotTrialPlant extends Error {
  constructor() {
    super("not a trial plant");
  }
}

/** מוחק מפעל ניסיון וכל מה שבו. מפעל שאינו מפעל ניסיון — NotTrialPlant, ושום דבר לא נמחק */
export async function deleteTrialPlant(plantId: string): Promise<void> {
  const sql = await getSql();
  const row = (await sql<{ user_id: string }>`select user_id from trial_plants where plant_id = ${plantId}`)[0];
  if (!row || !isTrialUserId(row.user_id)) throw new NotTrialPlant();
  const userId = row.user_id;
  // טבלאות בלבד (לא תצוגות כמו people_names)
  const tables = (await sql<{ table_name: string }>`
    select c.table_name from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
    where c.table_schema = 'public' and c.column_name = 'plant_id'
    order by c.table_name
  `).map((r) => r.table_name);
  await withTransaction(async (tx) => {
    // המשתמש לא חבר במפעל רגיל (שמירה כפולה: מזהה "trial-…" נוצר רק בדלת)
    const elsewhere = await tx<{ n: number }>`
      select count(*)::int as n from members m
      where m.user_id = ${userId} and m.plant_id <> ${plantId}
        and not exists (select 1 from trial_plants t where t.plant_id = m.plant_id)
    `;
    if (Number(elsewhere[0]?.n) > 0) throw new NotTrialPlant();
    await tx`delete from plants where id = ${plantId}`;
    for (const table of tables) await tx.query(`delete from "${table.replace(/"/g, '""')}" where plant_id = $1`, [plantId]);
    await tx`delete from "verification" where "value" = ${userId}`;
    await tx`delete from "user" where id = ${userId}`;
  });
  // קבצים ב־Blob (plants/<מפעל>/…). היום מפעל ניסיון לא כותב ל־Blob (כל הכותבים מאחורי authMiddleware) — שמירה לעתיד.
  // נכשל — נרשם; המסד כבר נמחק, והקבצים בלי מפעל לא נגישים (api/files בודק מפעל)
  const { removePlantBlobs } = await import("@/lib/mes/files/blob.server");
  await removePlantBlobs(plantId).catch((error) => console.error("trial delete: blob cleanup failed", plantId, error instanceof Error ? error.message : error));
}

export type TrialCareResult = { lockMails: number; deleteMails: number; deleted: number };

/** הריצה הלילית: תזכורות לפני הנעילה ולפני המחיקה, ומחיקת מפעלי ניסיון שעברו 60 יום מהנעילה */
export async function trialHousekeeping(now = new Date(), origin?: string): Promise<TrialCareResult> {
  const sql = await getSql();
  const at = now.toISOString();
  const result: TrialCareResult = { lockMails: 0, deleteMails: 0, deleted: 0 };

  const lockSoon = await sql<{ plant_id: string }>`
    select plant_id from trial_plants
    where email_verified_at is not null and lock_mail_at is null
      and locks_at > ${at}::timestamptz and locks_at <= ${at}::timestamptz + make_interval(days => ${TRIAL_LOCK_MAIL_DAYS})
    limit 200
  `;
  for (const { plant_id } of lockSoon) {
    const c = await trialContact(plant_id);
    if (c && (await sendTrialLockMail(c, origin))) {
      await sql`update trial_plants set lock_mail_at = ${at}::timestamptz where plant_id = ${plant_id}`;
      result.lockMails += 1;
    }
  }

  const deleteSoon = await sql<{ plant_id: string }>`
    select plant_id from trial_plants
    where email_verified_at is not null and delete_mail_at is null
      and locks_at + make_interval(days => ${TRIAL_DELETE_AFTER_DAYS}) > ${at}::timestamptz
      and locks_at + make_interval(days => ${TRIAL_DELETE_AFTER_DAYS}) <= ${at}::timestamptz + make_interval(days => ${TRIAL_DELETE_MAIL_DAYS})
    limit 200
  `;
  for (const { plant_id } of deleteSoon) {
    const c = await trialContact(plant_id);
    if (c && (await sendTrialDeleteMail(c, origin))) {
      await sql`update trial_plants set delete_mail_at = ${at}::timestamptz where plant_id = ${plant_id}`;
      result.deleteMails += 1;
    }
  }

  const expired = await sql<{ plant_id: string }>`
    select plant_id from trial_plants
    where locks_at + make_interval(days => ${TRIAL_DELETE_AFTER_DAYS}) <= ${at}::timestamptz
    order by locks_at limit 50
  `;
  for (const { plant_id } of expired) {
    try {
      await deleteTrialPlant(plant_id);
      result.deleted += 1;
    } catch (error) {
      console.error("trial delete failed", plant_id, error instanceof Error ? error.message : error);
    }
  }
  return result;
}
