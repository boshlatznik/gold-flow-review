/**
 * What runs after a note was issued, outside its transaction (audit 10.12 #11 + #22): the auto mail to the customer's card, and the
 * WhatsApp signing queue. Neither may stop the issue, and neither may fail in silence any more: until 13.12 both calls ended in
 * `.catch(() => "failed")` / `.catch(() => "off")`, so a thrown error left no trace on the note and no report.
 *
 * • a throw here writes a history row on the note (what failed, what to do) and goes to reportServerError (Sentry / support);
 * • returns the auto mail's outcome, so the issuer sees a warning on "failed" / "no-address" (ship.$id, ship-scan).
 *
 * Shared by the office issue (api/delivery.ts issueDeliveryCore) and the scan's "אשר והפק" (api/ship-scan.ts confirmScanCore).
 */
import { getSql } from "@/lib/db";
import type { AutoMailOutcome } from "@/lib/mes/rules/note-mail";

async function trouble(plantId: string, deliveryId: string, by: string, detail: string, error: unknown): Promise<void> {
  console.error(`[note-after-issue] ${detail}`, error);
  try {
    const sql = await getSql();
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${plantId}, ${deliveryId}, 'note', ${detail.slice(0, 500)}, ${by})
    `;
  } catch (e) {
    console.error("[note-after-issue] the history row was not written either", e);
  }
  await import("@/lib/error-report/report.server").then((m) => m.reportServerError(error)).catch(() => undefined);
}

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function afterNoteIssued(member: { plantId: string; displayName: string }, deliveryId: string): Promise<AutoMailOutcome> {
  let autoMail: AutoMailOutcome = "off";
  // בכרטיס הלקוח "שליחה אוטומטית" (בעלים 16.11): מייל עם קישור לחתימה
  try {
    autoMail = await (await import("@/lib/mes/api/note-auto-mail.server")).autoMailIssued(member.plantId, deliveryId, member.displayName);
  } catch (error) {
    autoMail = "failed";
    await trouble(member.plantId, deliveryId, member.displayName, `השליחה האוטומטית במייל נכשלה: ${why(error)}. אפשר לשלוח מ"שליחה במייל"`, error);
  }
  // "חותם בוואטסאפ" (הבעלים 2.12): לתור האיחוד, וההודעה יוצאת אחרי חלון האיחוד (wa-sign.server flushPending). כבוי במפעל — כלום
  try {
    await (await import("@/lib/mes/wa-sign.server")).onNoteIssued(await getSql(), member.plantId, deliveryId);
  } catch (error) {
    await trouble(member.plantId, deliveryId, member.displayName, `הכניסה לתור החתימה בוואטסאפ נכשלה: ${why(error)}. אפשר לשלוח מהמשרד ("שליחה לחתימה בוואטסאפ")`, error);
  }
  return autoMail;
}
