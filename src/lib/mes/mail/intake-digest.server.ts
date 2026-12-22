/**
 * סיכום יומי של קליטת ההזמנות מהמייל (תוכנית קליטת ההזמנות P3, 18.11.2026): מסך פנימי, בלי מייל.
 * 5–18.11.2026 שום מייל לא נקלט ואף אחד לא ראה; כאן רואים לכל יום כמה נמשך, מה נכנס לתור, מה סונן ולמה, מה נכשל, וכמה זמן התור מחכה.
 *
 * הכל מחושב בזמן הקריאה ממה שכבר נשמר — mail_events (משיכות, כפילויות, התראות), mail_messages (מה נקלט ומה סונן),
 * mail_proposals (ההצעות בתור ומה הוחלט), mail_catalog (סוג המייל שסונן). אין טבלה חדשה ואין עבודת רקע.
 * הימים לפי לוח ישראל. ארבע שאילתות במקביל, פעם אחת כשפותחים את הסיכום.
 *
 * מספר המיילים שנכשלו בכל משיכה נקרא משורת היומן של המשיכה ("… · N נכשלו", gmail.server.ts pullGmail). משנים שם — משנים כאן;
 * בדיקה מריצה משיכה אמיתית ומשווה.
 */
import { getSql } from "@/lib/db";
import { addDaysYmd, israelInstant, israelYmd } from "@/lib/mes/rules/dates";

export type DigestDay = {
  /** YYYY-MM-DD לפי לוח ישראל */
  day: string;
  /** משיכות מהתיבה, ומתוכן כאלה שנכשלו כולן או שה־AI לא היה זמין בהן */
  pulls: number;
  pullsFailed: number;
  aiDownPulls: number;
  /** מיילים שנרשמו (נקלטו לתור או סוננו) */
  mails: number;
  /** נכנסו לתור האישורים */
  ordersIn: number;
  /** סוננו כ"לא הזמנה" אחרי בדיקה */
  notOrders: number;
  /** נרשמו "לא נבדק — לבדיקה ידנית" (נכשלו כמה פעמים) */
  unchecked: number;
  /** אותו מייל שהגיע שוב / תגובה בשרשור */
  duplicates: number;
  /** מיילים שנכשלו במשיכות של היום (מייל שנכשל בכמה משיכות נספר בכל אחת) */
  failed: number;
  /** התראות שנפתחו או נסגרו (AI לא זמין, תיבה שלא נמשכת) */
  alerts: number;
  /** ההצעות שנוצרו ביום הזה, לפי סוג (new_order / update / already_open / status …) */
  proposals: Record<string, number>;
  /** מה שהוחלט ביום הזה */
  approved: number;
  rejected: number;
  /** מה שסונן, לפי סוג המייל בקטלוג (mail_catalog); בלי שורה בקטלוג — other */
  notOrderBy: Record<string, number>;
};

export type DigestQueue = {
  pending: number;
  blocked: number;
  byKind: Record<string, number>;
  /** מתי הגיע המייל הוותיק ביותר שעדיין מחכה; "" — התור ריק */
  oldestAt: string;
  oldestDays: number | null;
};

export type IntakeDigest = { today: string; days: DigestDay[]; queue: DigestQueue };

/** N הימים האחרונים לפי לוח ישראל, מהיום אחורה */
export function lastDays(count: number, now = new Date()): string[] {
  const today = israelYmd(now);
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(addDaysYmd(today, -i));
  return out;
}

const blankDay = (day: string): DigestDay => ({
  day, pulls: 0, pullsFailed: 0, aiDownPulls: 0, mails: 0, ordersIn: 0, notOrders: 0, unchecked: 0, duplicates: 0, failed: 0, alerts: 0,
  proposals: {}, approved: 0, rejected: 0, notOrderBy: {},
});

export async function intakeDigest(plantId: string, days = 14, now = new Date()): Promise<IntakeDigest> {
  const span = Math.min(Math.max(Math.round(days) || 14, 1), 60);
  const list = lastDays(span, now);
  // תחילת היום הראשון בסיכום, לפי שעון ישראל
  const since = israelInstant(list[list.length - 1]!, 0).toISOString();
  const sql = await getSql();
  const [events, mails, proposals, queue] = await Promise.all([
    sql<{ day: string; pulls: number; pulls_failed: number; ai_down: number; failed: number; duplicates: number; alerts: number }>`
      select ((e.created_at at time zone 'Asia/Jerusalem')::date)::text as day,
             count(*) filter (where e.detail like 'משיכה מ־Gmail%' and e.action in ('pull', 'error'))::int as pulls,
             count(*) filter (where e.detail like 'משיכה מ־Gmail%' and e.action = 'error')::int as pulls_failed,
             count(*) filter (where e.detail like 'משיכה מ־Gmail%' and e.detail like '%ה־AI לא זמין%')::int as ai_down,
             coalesce(sum(coalesce(substring(e.detail from '([0-9]+) נכשלו'), '0')::int) filter (where e.detail like 'משיכה מ־Gmail:%'), 0)::int as failed,
             count(*) filter (where e.action = 'duplicate')::int as duplicates,
             count(*) filter (where e.action = 'alert')::int as alerts
      from mail_events e
      where e.plant_id = ${plantId} and e.created_at >= ${since}::timestamptz
      group by 1
    `,
    sql<{ day: string; state: string; unchecked: boolean; category: string; n: number }>`
      select ((m.created_at at time zone 'Asia/Jerusalem')::date)::text as day, m.state,
             (m.skip_reason like 'not_order: לא נבדק%') as unchecked,
             coalesce(nullif(c.corrected, ''), c.category, 'other') as category, count(*)::int as n
      from mail_messages m
      join mailboxes b on b.id = m.mailbox_id and b.source = 'gmail'
      left join mail_catalog c on c.plant_id = m.plant_id and c.message_key = m.internet_message_id
      where m.plant_id = ${plantId} and m.created_at >= ${since}::timestamptz
      group by 1, 2, 3, 4
    `,
    sql<{ day: string; what: string; kind: string; n: number }>`
      select ((p.created_at at time zone 'Asia/Jerusalem')::date)::text as day, 'created' as what, p.kind, count(*)::int as n
      from mail_proposals p
      where p.plant_id = ${plantId} and p.created_at >= ${since}::timestamptz
      group by 1, 3
      union all
      select ((p.decided_at at time zone 'Asia/Jerusalem')::date)::text as day, p.status as what, '' as kind, count(*)::int as n
      from mail_proposals p
      where p.plant_id = ${plantId} and p.status in ('approved', 'rejected') and p.decided_at is not null
        and p.decided_at >= ${since}::timestamptz
      group by 1, 2
    `,
    sql<{ status: string; kind: string; n: number; oldest: string | null }>`
      select p.status, p.kind, count(*)::int as n, min(coalesce(m.received_at, p.created_at))::text as oldest
      from mail_proposals p join mail_messages m on m.id = p.message_id
      where p.plant_id = ${plantId} and p.status in ('pending', 'blocked')
      group by 1, 2
    `,
  ]);
  const byDay = new Map(list.map((day) => [day, blankDay(day)]));
  for (const e of events) {
    const d = byDay.get(e.day);
    if (!d) continue;
    Object.assign(d, { pulls: Number(e.pulls), pullsFailed: Number(e.pulls_failed), aiDownPulls: Number(e.ai_down), failed: Number(e.failed), duplicates: Number(e.duplicates), alerts: Number(e.alerts) });
  }
  for (const m of mails) {
    const d = byDay.get(m.day);
    if (!d) continue;
    const n = Number(m.n);
    d.mails += n;
    if (m.state !== "skipped") d.ordersIn += n;
    else if (m.unchecked) d.unchecked += n;
    else {
      d.notOrders += n;
      d.notOrderBy[m.category] = (d.notOrderBy[m.category] ?? 0) + n;
    }
  }
  for (const p of proposals) {
    const d = byDay.get(p.day);
    if (!d) continue;
    const n = Number(p.n);
    if (p.what === "created") d.proposals[p.kind] = (d.proposals[p.kind] ?? 0) + n;
    else if (p.what === "approved") d.approved += n;
    else d.rejected += n;
  }
  const q: DigestQueue = { pending: 0, blocked: 0, byKind: {}, oldestAt: "", oldestDays: null };
  for (const r of queue) {
    const n = Number(r.n);
    if (r.status === "blocked") q.blocked += n;
    else q.pending += n;
    q.byKind[r.kind] = (q.byKind[r.kind] ?? 0) + n;
    if (r.oldest && (!q.oldestAt || new Date(r.oldest).getTime() < new Date(q.oldestAt).getTime())) q.oldestAt = new Date(r.oldest).toISOString();
  }
  if (q.oldestAt) q.oldestDays = Math.max(0, Math.floor((now.getTime() - new Date(q.oldestAt).getTime()) / 86_400_000));
  return { today: list[0]!, days: list.map((day) => byDay.get(day)!), queue: q };
}
