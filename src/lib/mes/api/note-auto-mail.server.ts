/**
 * שליחה אוטומטית של תעודת משלוח במייל, עם קישור לחתימה (בעלים 16.11: "אני צריך להוסיף אפשרות שליחת תעודה אוטומטית למייל, בכרטיס הלקוח
 * יהיה אפשרות בחירת המייל והאם שליחה אוטומטית - בשליחה אוטומטית הוא יקבל קישור לחתימה").
 *
 * • autoMailIssued: אחרי שתעודה הונפקה (מהמשרד או מסריקה). בכרטיס הלקוח מסומן "שליחה אוטומטית" ויש מיילים לתעודות משלוח —
 *   נשלח מייל מתיבת המפעל עם קישור החתימה (72 שעות, api/sign-link-batch.server). בלי PDF: אין דפדפן שמצייר אותו, והקישור מציג את התעודה.
 *   נרשם בהיסטוריה כמו שליחה ידנית ("mail"), ולכן "שליחה במייל" במסך התעודה יודע שכבר נשלחה.
 * • בזמן השליחה השורה בהיסטוריה היא AUTO_MAIL_SENDING ("נשלחת"), עם הזמן שלה; רק אחרי שהשרת קיבל היא נהיית 'mail' (audit 10.12 #11).
 *   שורה שנשארה "נשלחת" יותר מ־10 דקות (הבקשה מתה באמצע) נחשבת כשל: settleStaleAutoMail כשקוראים את התעודה.
 * • מחזיר למנפיק מה קרה (AutoMailOutcome): failed / no-address מוצגים לו כאזהרה, ונרשמים בהיסטוריה של התעודה.
 *
 * לא עושה: לא מכשיל את ההנפקה — שליחה שנכשלה נרשמת בהיסטוריה ("השליחה האוטומטית נכשלה: …"), והקישור נמחק. לא שולח פעמיים.
 */
import { getSql, type Sql } from "@/lib/db";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { AUTO_MAIL_SENDING, AUTO_MAIL_STALE_MINUTES, autoNoteMailContent, parseMails, type AutoMailOutcome } from "@/lib/mes/rules/note-mail";
import { createBatchLink } from "@/lib/mes/api/sign-link-batch.server";

async function siteOrigin(): Promise<string> {
  try {
    const { getRequestUrl } = await import("@tanstack/react-start/server");
    return getRequestUrl().origin;
  } catch {
    // מחוץ לבקשה (בדיקות) — הכתובת הקבועה
    return "https://gold-mes.vercel.app";
  }
}

export const STALE_AUTO_MAIL_TEXT = `השליחה האוטומטית במייל לא הסתיימה תוך ${AUTO_MAIL_STALE_MINUTES} דקות ונחשבת כנכשלה. לא ידוע אם המייל יצא: אפשר לשלוח שוב מ"שליחה במייל"`;

/** "נשלחת" שעבר עליה יותר מ־10 דקות: כשל (הבקשה מתה באמצע השליחה). לתעודות שנקראות עכשיו */
export async function settleStaleAutoMail(sql: Sql, plantId: string, deliveryIds: string[]): Promise<void> {
  if (!deliveryIds.length) return;
  await sql`
    update delivery_events set action = 'note', detail = ${STALE_AUTO_MAIL_TEXT}
    where plant_id = ${plantId} and delivery_id = any(${deliveryIds}::text[]) and action = ${AUTO_MAIL_SENDING}
      and created_at < now() - make_interval(mins => ${AUTO_MAIL_STALE_MINUTES})
  `;
}

export async function autoMailIssued(plantId: string, deliveryId: string, by: string): Promise<AutoMailOutcome> {
  const sql = await getSql();
  const doc = (await sql<{ id: string; doc_no: string; customer: string; status: string; lang: string; kind: string }>`
    select id, doc_no, customer, status, lang, coalesce(kind, '') as kind from deliveries where id = ${deliveryId} and plant_id = ${plantId}
  `)[0];
  if (!doc || doc.status !== "issued") return "off";
  const card = (await sql<{ docs_emails: string; notes_auto_mail: boolean }>`
    select docs_emails, notes_auto_mail from customers where plant_id = ${plantId} and name = ${doc.customer} limit 1
  `)[0];
  if (!card?.notes_auto_mail) return "off";
  const eventId = `auto-mail-${doc.id}`;
  const to = parseMails(card.docs_emails ?? "").mails;
  if (!to.length) {
    // הכרטיס מבקש שליחה ואין בו כתובת תקינה: לא שקט — בהיסטוריה, ואזהרה למנפיק
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${eventId}, ${plantId}, ${doc.id}, 'note', ${"השליחה האוטומטית במייל לא יצאה: בכרטיס הלקוח מסומנת שליחה אוטומטית, אבל אין בו כתובת מייל תקינה לתעודות משלוח"}, ${by})
      on conflict (id) do nothing
    `;
    return "no-address";
  }
  // כבר נשלחה (שתי קריאות יחד, או ידנית לפני): לא שולחים שוב
  const sent = await sql`select id from delivery_events where delivery_id = ${doc.id} and action = 'mail' limit 1`;
  if (sent.length) return "off";
  const claimed = await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${eventId}, ${plantId}, ${doc.id}, ${AUTO_MAIL_SENDING}, ${`נשלחת אוטומטית במייל אל ${to.join(", ")} עם קישור לחתימה`.slice(0, 500)}, ${by})
    on conflict (id) do nothing returning id
  `;
  if (!claimed.length) return "off";
  let link: { token: string; hash: string; eventIds: string[] } | null = null;
  try {
    link = await createBatchLink(sql, plantId, [doc.id], to.join(", "), by);
    const url = link.token ? `${await siteOrigin()}/s/${link.token}` : "";
    const lang = doc.lang === "en" ? "en" : "he";
    const { loadDocProfile } = await import("@/lib/mes/plant-profile.server");
    const { mailBrandOf } = await import("@/lib/mes/rules/plant-profile");
    const brand = mailBrandOf(await loadDocProfile(sql, plantId));
    const { subject, text } = autoNoteMailContent(docLabel(doc.doc_no), doc.customer, lang, url, brand);
    const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
    const { rejected } = await sendPlantMail(plantId, { to, subject, text, fromName: (lang === "en" ? brand.shortEn : brand.shortHe) || undefined });
    const sentTo = to.filter((m) => !rejected.includes(m)).join(", ");
    await sql`update delivery_events set action = 'mail', detail = ${`נשלחה אוטומטית במייל אל ${sentTo} עם קישור לחתימה${rejected.length ? ` · השרת סירב ל־${rejected.join(", ")}` : ""}`.slice(0, 500)} where id = ${eventId}`;
    return "sent";
  } catch (error) {
    if (link?.hash) await sql`delete from delivery_sign_links where batch_hash = ${link.hash}`.catch(() => []);
    if (link?.eventIds.length) await sql`delete from delivery_events where id = any(${link.eventIds}::text[])`.catch(() => []);
    await sql`
      update delivery_events set action = 'note', detail = ${`השליחה האוטומטית במייל נכשלה: ${error instanceof Error ? error.message : "שגיאה לא ידועה"}`.slice(0, 500)}
      where id = ${eventId}
    `;
    return "failed";
  }
}
