/**
 * ניסוח ההתראה היומית בעזרת AI (Grok), עם נפילה לניסוח לפי כללים כשאין מפתח או שהקריאה נכשלה.
 *
 * לא עושה: לא מחליט מי מאחר — הציון מגיע מ־brief.ts, וה־AI רק מנסח ומסדר.
 */
import { aiFetch, aiKeyPresent } from "@/lib/mes/ai/client";
import { applyAiCalls, localSummary, type AlertJob } from "@/lib/mes/brief";

export async function writeBrief(jobs: AlertJob[], openCount: number): Promise<{ summary: string; jobs: AlertJob[]; source: "ai" | "rules" }> {
  const apiKey = aiKeyPresent();
  if (!apiKey || jobs.length === 0) return { summary: localSummary(jobs, openCount), jobs, source: "rules" };
  try {
    const res = await aiFetch(
      {
        model: "grok-4.5",
        temperature: 0,
        max_tokens: 700,
        messages: [
          {
            role: "system",
            content:
              "You are the planner of a Hebrew packaging print plant. " +
              "Review open jobs against their promised delivery date. " +
              "A job that may miss the date must be an alert. " +
              "Do not invent jobs and do not lower a job already marked late. " +
              "You may raise watch to risk when the remaining stations cannot fit in the days left. " +
              "Write the summary in Hebrew, 3 or 4 short sentences, for a manager's morning email. " +
              'Reply with JSON only: {"summary":"...","calls":[{"woNo":"12","level":"risk","why":"..."}]}',
          },
          {
            role: "user",
            content: JSON.stringify(
              jobs.map((job) => ({
                woNo: job.woNo,
                customer: job.customer,
                description: job.description,
                due: job.dueDate,
                daysLeft: job.daysLeft,
                station: job.station,
                stepsLeft: job.stepsLeft,
                level: job.level,
                why: job.why,
              })),
            ),
          },
        ],
      },
      { signal: AbortSignal.timeout(8000) },
    );
    if (!res.ok) return { summary: localSummary(jobs, openCount), jobs, source: "rules" };
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = body.choices?.[0]?.message?.content ?? "";
    const start = content.indexOf("{");
    const end = content.lastIndexOf("}");
    if (start < 0 || end <= start) return { summary: localSummary(jobs, openCount), jobs, source: "rules" };
    const parsed = JSON.parse(content.slice(start, end + 1)) as { summary?: unknown; calls?: unknown };
    const summary = typeof parsed.summary === "string" && parsed.summary.trim() ? parsed.summary.trim() : localSummary(jobs, openCount);
    const calls = Array.isArray(parsed.calls)
      ? parsed.calls.flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          const row = item as Record<string, unknown>;
          // המודל לפעמים מחזיר את מספר הפקע כמספר ולא כמחרוזת
          const woNo = typeof row.woNo === "string" ? row.woNo.trim() : typeof row.woNo === "number" ? String(row.woNo) : "";
          const level = typeof row.level === "string" ? row.level : "";
          const why = typeof row.why === "string" ? row.why.slice(0, 240) : "";
          return woNo ? [{ woNo, level, why }] : [];
        })
      : [];
    return { summary, jobs: applyAiCalls(jobs, calls), source: "ai" };
  } catch {
    return { summary: localSummary(jobs, openCount), jobs, source: "rules" };
  }
}
