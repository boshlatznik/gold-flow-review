/**
 * Middleware של פעולות שרת: מודד כמה כל פעולה לקחה (מפרט 05A). איטית (3 שניות ומעלה) — שורת יומן; איטית מאוד (15 שניות ומעלה) ולא
 * ברשימת ההמתנה — אזהרה ל־Sentry, אחת לפעולה ב־10 דקות. ה־SDK נטען רק כשצריך לשלוח (כמו דיווח תקלות), לא בכל פעולה.
 * נרשם ב־start.ts לפני דיווח התקלות. לא משנה תשובה, לא משנה זמן, ולא זורק לעולם.
 */
import { createMiddleware } from "@tanstack/react-start";
import { approxBytes, approxRows, createByteTally } from "./fn-bytes";
import { classifySlow, createReportLimiter, fnLabel, slowLogLine } from "./slow";

const mayReport = createReportLimiter();
/** מפרט 06: שורות וגודל תשובה לכל פעולה (דגימה), שורת יומן אחת לכל 5 דקות למופע */
const tally = createByteTally();

/** מדידת התשובה (שורות, בתים) — דגימה, לא זורק, ולא נוגע בתשובה */
function measure(label: string, out: unknown) {
  try {
    let sample: { rows: number; bytes: number } | null = null;
    if (tally.shouldSample(label)) {
      const value = (out as { result?: unknown } | null)?.result;
      const bytes = approxBytes(value);
      if (bytes !== null) sample = { rows: approxRows(value), bytes };
    }
    const line = tally.record(label, sample);
    if (line) console.log(line);
  } catch {
    // מדידה בלבד
  }
}

export const timeServerFns = createMiddleware({ type: "function" }).server(async ({ next, serverFnMeta }) => {
  const started = performance.now();
  let status: "ok" | "error" = "ok";
  try {
    const out = await next();
    measure(fnLabel(serverFnMeta), out);
    return out;
  } catch (error) {
    status = "error";
    throw error;
  } finally {
    const ms = performance.now() - started;
    const label = fnLabel(serverFnMeta);
    const level = classifySlow(label, ms);
    if (level !== "none") {
      void (async () => {
        try {
          const { requestPlant, reportSlow } = await import("./report.server");
          console.warn(slowLogLine({ id: serverFnMeta.id, label, ms, plant: requestPlant(), status }));
          if (level === "report" && mayReport(label)) await reportSlow(label, ms);
        } catch {
          // מדידה בלבד
        }
      })();
    }
  }
});
