/**
 * Delivery notes stuck in "sent" to Hashavshevet (audit 10.12.2026 #15; the owner's yes 13.12.2026 16:54 on the audit card: "מאשר הכל, למזג כשירוק").
 * A note is marked sent when the agent takes it (markNotesSent); the agent's result sets imported / failed. When the agent stops in the
 * middle, the note stays "sent" for ever: no alert and no new try.
 * • sent more than STUCK_ALERT_MINUTES ago, no result → an incident per plant (high), cleared when none is left.
 * • sent more than STUCK_RESET_MINUTES ago → back to the queue, exactly like "שליחה חוזרת" (hash-resend.server.ts): the same update, the
 *   same line in the note's log (so the same daily limit, HASH_RESEND_PER_NOTE), and the agent is woken. Safe for the same reason as the
 *   manual resend: hash-sync.ps1 looks in Hashavshevet for an issued document with the note's number before it imports anything, and
 *   buildHashFiles stops a note that is already there. No new kind of write to Hashavshevet: the same path with the same guard.
 * A note past the daily limit is not reset again; the incident stays open for a person.
 */
import type { Sql } from "@/lib/db";
import { HASH_RESEND_PER_NOTE } from "@/lib/mes/rules/hash-resend";
import { wantHashSync } from "@/lib/mes/hash-sync-flag";
import { clearIncident, reportIncident } from "@/lib/incidents/incidents.server";

export const STUCK_ALERT_MINUTES = 120;
export const STUCK_RESET_MINUTES = 180;
/** the line in the note's log; it starts like the manual resend so both count toward HASH_RESEND_PER_NOTE */
export const AUTO_RESEND_TEXT = "שליחה חוזרת לחשבשבת (אוטומטית): נשלחה לפני יותר מ־3 שעות ולא חזרה תשובה מהסוכן. הסוכן בודק שאין כבר מסמך כזה בחשבשבת לפני השליחה";
const BY = "GOLD FLOW";

type Stuck = { plant_id: string; id: string; doc_no: string; minutes: number; resends: number };

export async function stuckSentTick(sql: Sql, now: Date): Promise<string[]> {
  const at = now.toISOString();
  const rows = await sql<Stuck>`
    select d.plant_id, d.id, d.doc_no, floor(extract(epoch from (${at}::timestamptz - d.hash_sent_at)) / 60)::int as minutes,
      (select count(*)::int from delivery_events e where e.plant_id = d.plant_id and e.delivery_id = d.id and e.action = 'חשבשבת'
         and e.detail like 'שליחה חוזרת לחשבשבת%' and e.created_at > ${at}::timestamptz - interval '1 day') as resends
    from deliveries d
    where d.hash_status = 'sent' and d.hash_doc_id is null and d.hash_sent_at < ${new Date(now.getTime() - STUCK_ALERT_MINUTES * 60_000).toISOString()}::timestamptz
    order by d.plant_id, d.hash_sent_at
  `;
  const out: string[] = [];
  const byPlant = new Map<string, Stuck[]>();
  for (const r of rows) byPlant.set(r.plant_id, [...(byPlant.get(r.plant_id) ?? []), r]);
  for (const [plantId, notes] of byPlant) {
    const reset: string[] = [];
    for (const n of notes) {
      if (n.minutes < STUCK_RESET_MINUTES || n.resends >= HASH_RESEND_PER_NOTE) continue;
      const done = await sql<{ id: string }>`
        update deliveries set hash_sent_at = null, hash_sent_by = '', hash_batch = '', hash_status = '', hash_error = '', hash_guard = '', hash_check = ''
        where plant_id = ${plantId} and id = ${n.id} and hash_status = 'sent' and hash_doc_id is null
        returning id
      `;
      if (!done[0]) continue;
      // the note's log, as logDeliveryEvent writes it (not imported: delivery-desk pulls half the app into the incidents' import graph)
      await sql`
        insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${plantId}, ${n.id}, 'חשבשבת', ${AUTO_RESEND_TEXT.slice(0, 500)}, ${BY})
      `;
      reset.push(n.doc_no);
    }
    if (reset.length) await wantHashSync(plantId);
    const left = notes.length - reset.length;
    const list = notes.slice(0, 8).map((n) => n.doc_no).join(", ");
    await reportIncident(
      {
        plantId,
        area: "hash",
        kind: "stuck-sent",
        severity: "high",
        key: "hash:stuck-sent",
        message: `${notes.length} תעודות נשלחו לחשבשבת לפני יותר משעתיים ולא חזרה תשובה מהסוכן (${list})${reset.length ? `. ${reset.length} הוחזרו לתור אוטומטית` : ""}${left ? `. ${left} מחכות` : ""}`,
        fixHint: "בדקו שהמשימה המתוזמנת hash-sync רצה במחשב של חשבשבת; תעודה שחוזרת לתור נבדקת בחשבשבת לפני שליחה",
        detail: { notes: notes.map((n) => ({ doc: n.doc_no, minutes: n.minutes, resends: n.resends })), reset },
      },
      { sql, now },
    );
    out.push(`${plantId}:${notes.length}${reset.length ? `/reset ${reset.length}` : ""}`);
  }
  // a plant whose notes all came back: the incident is over
  const open = await sql<{ plant_id: string }>`select plant_id from incidents where key = 'hash:stuck-sent' and status <> 'resolved' and plant_id is not null`;
  for (const o of open) if (!byPlant.has(o.plant_id) && (await clearIncident(sql, o.plant_id, "hash:stuck-sent", now, "no note is stuck in sent"))) out.push(`${o.plant_id}:clear`);
  return out;
}
