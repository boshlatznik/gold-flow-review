/**
 * הדופק השני של תיבת ההזמנות: Vercel Cron כל 10 דקות (/api/control/mail-pull, vercel.json).
 * עד 18.11.2026 המשיכה רצה רק מהפנייה של סוכן המערכת הישנה ב־GOLD-SERVER. הוא הפסיק לפנות ב־7.11, ושום מייל לא נקלט 10 ימים בלי התראה.
 * הסוכן עדיין מושך כשהוא פונה; שתי הדרכים לא מתנגשות: pullGmail תופסת את התיבה (pull_started_at) ומושכת רק כשהמשיכה בשלה.
 *
 * כל הרצה כותבת שורת יומן אחת מובנית (tickLine): not-due (ולמה) / pulled (כמה) / error (מה) / no-mailbox — כך אפשר להבדיל "עוד לא בשלה"
 * מ"תקועה" ביומני הייצור (22.11.2026: אחרי 18:10 לא נראתה שום פעילות ולא היה אפשר לדעת). בלי סודות ובלי תוכן מיילים.
 */
import { getSql } from "@/lib/db";
import { pullGmailIfDue } from "@/lib/mes/mail/gmail.server";
import { cronPullDueAfterMin } from "@/lib/mes/rules/cron-gate";
import { checkStaleMailboxes } from "@/lib/mes/mail/stale-alert.server";

/** aiDown: the pull stopped because the AI does not answer — that is the incident mail:ai-down (gmail.server.ts), not mail:pull */
export type CronPlant = { plantId: string; ran: boolean; saved: number; error: string; alerts: number; aiDown: boolean };

export type TickOutcome = "not-due" | "pulled" | "error" | "no-mailbox";
export type TickPlant = {
  plant: string;
  outcome: TickOutcome;
  /** not-due: running (משיכה אחרת רצה) / interval (עוד לא עברה שעה). error: ההודעה, עד 200 תווים */
  why: string;
  read: number;
  saved: number;
  notOrders: number;
  duplicates: number;
  failed: number;
  ms: number;
  alerts: number;
  /** כמה דקות מאז המשיכה המוצלחת האחרונה (null — עוד לא הייתה) */
  lastOkMinutes: number | null;
};

/** שורת היומן של ההרצה: JSON אחד, בלי שורות חדשות */
export function tickLine(now: Date, plants: TickPlant[]): string {
  return `[mail-pull] ${JSON.stringify({ at: now.toISOString(), plants: plants.filter((p) => p.plant).length, results: plants })}`;
}

export async function cronMailPull(now = new Date()): Promise<CronPlant[]> {
  const sql = await getSql();
  const plants = await sql<{ plant_id: string }>`
    select distinct plant_id from mailboxes where source = 'gmail' and status = 'connected' and secret_enc <> ''
  `;
  const out: CronPlant[] = [];
  const ticks: TickPlant[] = [];
  for (const p of plants) {
    const failure = { message: "" };
    const started = Date.now();
    const res = await pullGmailIfDue(p.plant_id, failure, { dueAfterMinutes: cronPullDueAfterMin(now) });
    const ms = Date.now() - started;
    let alerts = 0;
    try {
      alerts = await checkStaleMailboxes(sql, p.plant_id, { force: true, now });
    } catch (error) {
      console.error(`mail stale check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    let lastOk: string | null | undefined = null;
    try {
      lastOk = (
        await sql<{ at: string | null }>`
          select max(last_ok_pull_at)::text as at from mailboxes where plant_id = ${p.plant_id} and source = 'gmail' and status = 'connected' and secret_enc <> ''
        `
      )[0]?.at;
    } catch {
      lastOk = null;
    }
    const error = res ? res.error : failure.message || "pull failed";
    const outcome: TickOutcome = !res || (res.ran && res.error) ? "error" : res.ran ? "pulled" : res.skipped === "no-mailbox" ? "no-mailbox" : "not-due";
    ticks.push({
      plant: p.plant_id,
      outcome,
      why: outcome === "error" ? error.replace(/\s+/g, " ").slice(0, 200) : outcome === "not-due" ? (res?.skipped === "running" ? "running" : "interval") : "",
      read: res?.read ?? 0,
      saved: res?.saved ?? 0,
      notOrders: res?.notOrders ?? 0,
      duplicates: res?.duplicates ?? 0,
      failed: res?.failed ?? 0,
      ms,
      alerts,
      lastOkMinutes: lastOk ? Math.max(0, Math.round((now.getTime() - new Date(lastOk).getTime()) / 60_000)) : null,
    });
    out.push({ plantId: p.plant_id, ran: Boolean(res?.ran), saved: res?.saved ?? 0, error, alerts, aiDown: Boolean(res?.aiDown) });
  }
  // בלי תיבה מחוברת בשום מפעל: שורה אחת בכל זאת, שלא ייראה כמו "ה־cron לא רץ"
  if (!ticks.length) ticks.push({ plant: "", outcome: "no-mailbox", why: "", read: 0, saved: 0, notOrders: 0, duplicates: 0, failed: 0, ms: 0, alerts: 0, lastOkMinutes: null });
  console.log(tickLine(now, ticks));
  return out;
}
