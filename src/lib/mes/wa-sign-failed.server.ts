/**
 * A WhatsApp signature link (meal_wa_jobs idem "wsign:<link id>", wa-sign.server.ts) that the worker could not send, after its one retry,
 * or that expired in the queue (audit 10.12.2026 #9). Before: the failure went to the MEALS bot's owner ("ההודעה ל… לא יצאה") and the
 * office never knew the customer got nothing. Now it goes back to the office: a line on every note of the link (the same "note" log as
 * "נשלח לחתימה בוואטסאפ"), an event on the link, and one office task per link (closed by a person after sending again). Never throws.
 */
import type { Sql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";

export const WSIGN_PREFIX = "wsign:";
export const isWsignIdem = (idem: string) => idem.startsWith(WSIGN_PREFIX);
export const WSIGN_FAILED_RULE = (linkId: string) => `wsign-failed:${linkId}`;
const BY = "GOLD FLOW";

export async function waSignSendFailed(sql: Sql, plantId: string, idem: string, why: string, now: Date): Promise<number> {
  const linkId = idem.slice(WSIGN_PREFIX.length);
  try {
    const link = (await sql<{ customer: string; signer_name: string }>`
      select customer, signer_name from wa_sign_links where plant_id = ${plantId} and id = ${linkId}
    `)[0];
    if (!link) return 0;
    const sent = (await sql<{ notes: unknown }>`
      select detail->'notes' as notes from wa_sign_events where plant_id = ${plantId} and link_id = ${linkId} and action = 'send' order by created_at limit 1
    `)[0];
    const noteIds = (Array.isArray(sent?.notes) ? sent.notes : []).map(String).filter(Boolean).slice(0, 100);
    const reason = why.replace(/\s+/g, " ").trim().slice(0, 200) || "לא ידוע";
    await sql`
      insert into wa_sign_events (id, plant_id, link_id, action, detail)
      values (${crypto.randomUUID()}, ${plantId}, ${linkId}, 'send_failed', ${JSON.stringify({ why: reason })}::jsonb)
    `;
    const line = `הקישור לחתימה בוואטסאפ לא נשלח ל־${link.signer_name}: ${reason}. שלחו שוב מהתעודה`;
    const docs = noteIds.length
      ? await sql<{ id: string; doc_no: string }>`
          select id, doc_no from deliveries where plant_id = ${plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(noteIds)}::jsonb))
        `
      : [];
    for (const d of docs) {
      await sql`
        insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${plantId}, ${d.id}, 'note', ${line.slice(0, 500)}, ${BY})
      `;
    }
    const rule = WSIGN_FAILED_RULE(linkId);
    const open = await sql`select 1 from tasks where plant_id = ${plantId} and rule_id = ${rule} and status <> 'done' limit 1`;
    if (!open.length) {
      const today = israelYmd(now);
      const list = docs.map((d) => d.doc_no).join(", ");
      await sql`
        insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, rule_id, customer)
        values (${crypto.randomUUID()}, ${plantId}, ${`קישור החתימה בוואטסאפ ל־${link.customer} לא נשלח`.slice(0, 200)},
                ${`${line}${list ? `\nתעודות: ${list}` : ""}`.slice(0, 2000)}, 'todo', 'high', 'admin', ${today}::date, ${today}::date, ${rule}, ${link.customer})
      `;
    }
    return docs.length;
  } catch (e) {
    console.error(`[wa-sign] send_failed record for ${linkId} failed: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
    return 0;
  }
}
