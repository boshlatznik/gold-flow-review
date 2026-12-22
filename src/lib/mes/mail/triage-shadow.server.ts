/**
 * מיון אוטומטי של תור הקליטה — מצב צל (CTO, 24.11.2026). כשהמתג של המפעל (plants.intake_auto_triage) הוא shadow, כל הצעת
 * "הזמנה חדשה" שנשמרת עוברת בכלל (rules/intake-triage.ts) על מה ששמור איתה, וההחלטה נרשמת — בלי לפעול:
 * payload.triage = { decision, category, score, reasons, version, at, mode }, ושורה אחת ביומן (mail_events, 'triage').
 * הסטטוס והסוג של ההצעה לא משתנים, שום דבר לא נסגר ושום טיוטה לא נפתחת. off — כלום, כמו היום.
 * on (שלב 3) — אותה החלטה נרשמת, ואז מבוצעת (triage-act.server.ts): כפילות / לא רלוונטי / טיוטה / לבדיקה.
 *
 * כשל במיון לא עוצר את הקליטה: הקורא תופס ורושם ליומן השרת. ההחלטה מחושבת מאותן שורות שמורות כמו בבדיקה לאחור (triage-backtest.ts),
 * כך שהמספרים בצל ובבדיקה לאחור משווים את אותו דבר.
 */
import { getSql, type Sql } from "@/lib/db";
import { triageRow, type BacktestRow } from "@/lib/mes/mail/triage-backtest";
import type { Triage } from "@/lib/mes/rules/intake-triage";
import { TRIAGE_BY } from "@/lib/mes/rules/triage-by";

export type TriageMode = "off" | "shadow" | "on";
export const TRIAGE_MODES: TriageMode[] = ["off", "shadow", "on"];
/** מי רשם (ביומן) */
export const TRIAGE_SHADOW_BY = "מיון אוטומטי (צל)";
/** במצב פעיל (כמו triage-act.server.ts TRIAGE_BY) */
export const TRIAGE_ON_BY = TRIAGE_BY;

export async function triageMode(sql: Sql, plantId: string): Promise<TriageMode> {
  const mode = (await sql<{ mode: string }>`select intake_auto_triage as mode from plants where id = ${plantId}`)[0]?.mode;
  return mode === "shadow" || mode === "on" ? mode : "off";
}

type Row = BacktestRow & { message_id: string; mailbox_id: string };

/** ההחלטה על הצעה אחת, נרשמת עם ההצעה וביומן. null — אין הצעה כזו, או שאינה "הזמנה חדשה". mode on — ההחלטה מבוצעת מיד אחר כך */
export async function recordTriage(sql: Sql, plantId: string, proposalId: string, now = new Date(), mode: "shadow" | "on" = "shadow"): Promise<Triage | null> {
  const row = (
    await sql<Row>`
      select p.id, p.kind, p.status, p.payload, p.decided_by_name, p.reason, m.subject, m.from_address, m.excerpt, m.attachments, r.role,
             m.id as message_id, m.mailbox_id
      from mail_proposals p
      join mail_messages m on m.id = p.message_id
      left join mail_routes r on r.plant_id = p.plant_id and r.message_key = m.internet_message_id
      where p.id = ${proposalId} and p.plant_id = ${plantId}
    `
  )[0];
  if (!row || row.kind !== "new_order") return null;
  const t = triageRow(row);
  const triage = { decision: t.decision, category: t.category, score: t.score, reasons: t.reasons.slice(0, 6), version: t.version, at: now.toISOString(), mode, ...(mode === "on" ? { acted: true } : {}) };
  await sql`
    update mail_proposals set payload = (coalesce(nullif(payload, ''), '{}')::jsonb || jsonb_build_object('triage', ${JSON.stringify(triage)}::jsonb))::text
    where id = ${proposalId} and plant_id = ${plantId}
  `;
  // ביומן: ההחלטה בלבד — בלי נושא, שולח או תוכן
  await sql`
    insert into mail_events (id, plant_id, mailbox_id, message_id, proposal_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${plantId}, ${row.mailbox_id}, ${row.message_id}, ${proposalId}, 'triage',
            ${`${mode === "on" ? "מיון" : "מיון (צל, לא בוצע)"}: ${t.decision}${t.category ? ` · ${t.category}` : ""} · ציון ${Math.round(t.score * 100)}% · כלל v${t.version}`}, ${mode === "on" ? TRIAGE_ON_BY : TRIAGE_SHADOW_BY})
  `;
  return t;
}

/**
 * אחרי שהצעות נשמרו (gmail.server.ts ingestOne): צל — ההחלטה לכל אחת; פעיל — ההחלטה ומה שהיא אומרת (triage-act.server.ts).
 * off — שאילתה אחת על המתג, ושום כתיבה. לא זורק: כשל נרשם ליומן השרת, והקליטה ממשיכה.
 */
export async function shadowTriage(plantId: string, proposalIds: string[]): Promise<number> {
  if (!proposalIds.length) return 0;
  try {
    const sql = await getSql();
    const mode = await triageMode(sql, plantId);
    if (mode === "off") return 0;
    const act = mode === "on" ? (await import("@/lib/mes/mail/triage-act.server")).actOn : null;
    let done = 0;
    for (const id of proposalIds) {
      try {
        if (act) {
          if ((await act(plantId, id)) !== "none") done += 1;
        } else if (await recordTriage(sql, plantId, id)) done += 1;
      } catch (error) {
        console.error(`intake triage (${mode}) failed for a proposal: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return done;
  } catch (error) {
    console.error(`intake triage failed: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}

/**
 * הסריקה של התור (בכל משיכה): הצעות "הזמנה חדשה" שממתינות ועוד אין להן החלטה — עד limit בכל פעם. off — כלום.
 * כך גם מה שנכנס לפני שהמתג הודלק נמדד. במצב פעיל: קודם מה שההזמנה שלו נפתחה ביד מאז נסגר ככפילות (closeOpenedDuplicates),
 * ואחר כך גם מה שנמדד בצל ועוד לא בוצע — מבוצע. מה שמנהל החזיר לתור — לא נוגעים.
 */
export async function shadowSweep(plantId: string, mailboxId: string, limit = 20): Promise<number> {
  try {
    const sql = await getSql();
    const mode = await triageMode(sql, plantId);
    if (mode === "off") return 0;
    let closed = 0;
    if (mode === "on") {
      const { closeOpenedDuplicates } = await import("@/lib/mes/mail/triage-act.server");
      closed = await closeOpenedDuplicates(plantId, mailboxId);
    }
    const rows = await sql<{ id: string }>`
      select p.id from mail_proposals p join mail_messages m on m.id = p.message_id
      where p.plant_id = ${plantId} and m.mailbox_id = ${mailboxId} and p.kind = 'new_order' and p.status in ('pending', 'blocked')
        and coalesce(((p.payload::jsonb) ->> 'triageReleased')::boolean, false) = false
        and (coalesce((p.payload::jsonb) -> 'triage', 'null'::jsonb) = 'null'::jsonb
             or (${mode} = 'on' and coalesce(((p.payload::jsonb) -> 'triage' ->> 'acted')::boolean, false) = false))
      order by p.created_at
      limit ${limit}
    `;
    return closed + (await shadowTriage(plantId, rows.map((r) => r.id)));
  } catch (error) {
    console.error(`intake triage sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}
