/**
 * The mail-pull cron's incidents (moved here from routes/api/control/$.ts on 14.12.2026 so it can be tested): a mailbox whose pull failed
 * this run → mail:pull for its plant; a clean pull clears it. A pull that stopped because the AI does not answer is NOT mail:pull: that is
 * mail:ai-down (gmail.server.ts), cleared when the AI answers a mail again.
 */
import type { Sql } from "@/lib/db";
import { getSql } from "@/lib/db";

/** mailboxes whose pull failed this run → an incident per plant; a clean pull clears it. Never throws */
export async function mailPullIncidents(plants: unknown, opts: { sql?: Sql; now?: Date } = {}): Promise<void> {
  try {
    const { reportIncident, clearIncident } = await import("@/lib/incidents/incidents.server");
    const sql = opts.sql ?? (await getSql());
    const now = opts.now ?? new Date();
    const rows = Array.isArray(plants) ? (plants as Record<string, unknown>[]) : [];
    for (const r of rows) {
      const plantId = typeof r.plantId === "string" ? r.plantId : typeof r.plant === "string" ? r.plant : "";
      if (!plantId) continue;
      const err = typeof r.error === "string" ? r.error : "";
      // the AI is out (no credit, 403): gmail.server.ts already holds that as mail:ai-down. Reporting it here too sent two alerts for one
      // cause, and a later pull with no new mail (no AI call, no error) cleared mail:pull: "נפתר" at 07:30 and back at the next mail (14.12.2026)
      if (r.aiDown === true) continue;
      if (err) await reportIncident({ plantId, area: "mail", kind: "mail-pull", severity: "high", key: "mail:pull", message: `משיכת המייל של תיבת ההזמנות נכשלה: ${err}`, fixHint: "ניהול ← תיבת הזמנות: בדקו שהתיבה מחוברת; אם החיבור פג — חברו מחדש", detail: { error: err } }, { sql, now });
      else if (r.ran === true) await clearIncident(sql, plantId, "mail:pull", now, "the mailbox pulled again");
    }
  } catch (e) {
    console.log(`[incidents] mail pull: ${e instanceof Error ? e.message : String(e)}`);
  }
}
