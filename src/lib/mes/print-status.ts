/**
 * במסך: מעקב אחרי עבודת הדפסה עד שהיא יוצאת מהמדפסת.
 * באתר בענן העבודה עוברת דרך סוכן ההדפסה במפעל, אז "נשלח" עוד לא אומר "הודפס".
 */
import { printJobStatus } from "@/lib/mes/print-agent";
import { isWorkTime } from "@/lib/mes/rules/agent-wait";
import { WAITS_FOR_LINE } from "@/lib/mes/rules/print-wait";

/** מחוץ לשעות העבודה הסוכן בודק כל 5.5 דקות (rules/agent-wait), כדי שהמסד יירדם — אומרים לעובד כמה לחכות */
export const NIGHT_QUEUED = "בתור. מחוץ לשעות העבודה סוכן ההדפסה בודק כל כמה דקות: ההדפסה תצא תוך עד 6 דקות";

export async function waitForPrint(jobId: string, onUpdate: (text: string) => void, timeoutMs = 45_000): Promise<boolean> {
  return (await printOutcome(jobId, onUpdate, timeoutMs)) === "printed";
}

/** failed: לא יצא ולא ייצא. waiting: עוד בתור, ואולי ייצא כשהסוכן יתחבר: אם שולחים שוב, זה יודפס פעמיים */
export async function printOutcome(jobId: string, onUpdate: (text: string) => void, timeoutMs = 45_000): Promise<"printed" | "failed" | "waiting" | "cancelled"> {
  const started = Date.now();
  let warned = false;
  while (Date.now() - started < timeoutMs) {
    const res = await printJobStatus({ data: jobId });
    if (!res.ok) {
      onUpdate(res.error);
      return "waiting";
    }
    const job = res.data;
    if (job.status === "done" || job.status === "sent") {
      onUpdate("הודפס ✓");
      return "printed";
    }
    if (job.status === "cancelled") {
      onUpdate("בוטל");
      return "cancelled";
    }
    if (job.status === "failed") {
      onUpdate(`ההדפסה נכשלה: ${job.error || "שגיאה במדפסת"}`);
      return "failed";
    }
    if (job.status === "printing") onUpdate("הסוכן שולח למדפסת…");
    else if (job.waitsForLine) {
      // made while the plant's print computer could not be reached (the owner 13.12): say so at once, and that it prints by itself later.
      // Nothing to watch until the line is back, so the screen stops here; sending it again would print it twice
      onUpdate(WAITS_FOR_LINE);
      return "waiting";
    } else if (!job.agentOnline && !warned && Date.now() - started > 4000) {
      warned = true;
      onUpdate("בתור. סוכן ההדפסה במפעל לא מחובר כרגע: העבודה תודפס כשהוא יתחבר");
    } else if (!warned) onUpdate(isWorkTime(new Date()) ? "בתור להדפסה…" : NIGHT_QUEUED);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  onUpdate(isWorkTime(new Date()) ? "נשלח לתור. אם לא הודפס, בדקו שמחשב ההדפסה במפעל דולק" : NIGHT_QUEUED);
  return "waiting";
}
