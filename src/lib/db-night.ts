/**
 * מי מעיר את המסד בלילה (מפרט 03a, 22.11.2026): Neon נרדם אחרי 5 דקות בלי שאילתה, ולכן כל פנייה מחוץ לשעות העבודה חשובה.
 * ביומן של Vercel נחפש `[db-night]` ונקבל את רשימת הנתיבים שעדיין פונים למסד בלילה.
 *
 * שורה אחת לכל בקשה (WeakSet על ה־Request), עם הנתיב בלבד: בלי פרמטרים, ובלי מזהים או אסימונים (redactPath). בלי בקשה
 * (משימה ברקע) — "(no-request)" לכל היותר פעם בדקה. בשעות העבודה לא כותב כלום ולא עולה כמעט כלום.
 */
import { redactPath } from "@/lib/error-report/scrub";
import { isWorkTime } from "@/lib/mes/rules/agent-wait";

/** הנתיב של הבקשה כפי שנרשם ביומן */
export function nightRoute(url: string): string {
  try {
    return redactPath(new URL(url, "http://local").pathname);
  } catch {
    return "(unreadable)";
  }
}

/** isWorkTime בונה פורמטר תאריך בכל קריאה: כאן פעם בדקה */
function workTimeCache() {
  let minute = -1;
  let value = true;
  return (now: Date) => {
    const m = Math.floor(now.getTime() / 60_000);
    if (m !== minute) {
      minute = m;
      value = isWorkTime(now);
    }
    return value;
  };
}

export function createNightLogger(emit: (...args: unknown[]) => void = console.info) {
  const seen = new WeakSet<object>();
  let lastNoRequest = 0;
  const working = workTimeCache();
  return (now: Date, request: { url: string } | null): void => {
    if (working(now)) return;
    if (request) {
      if (seen.has(request)) return;
      seen.add(request);
      emit("[db-night]", nightRoute(request.url));
      return;
    }
    if (now.getTime() - lastNoRequest < 60_000) return;
    lastNoRequest = now.getTime();
    emit("[db-night]", "(no-request)");
  };
}

const log = createNightLogger();

/** נקרא לפני כל שאילתה ל־Neon. לא ממתין ולא זורק לעולם */
export function noteNightQuery(): void {
  const now = new Date();
  if (isWorkTimeNow(now)) return;
  void (async () => {
    try {
      let request: Request | null = null;
      try {
        const { getRequest } = await import("@tanstack/react-start/server");
        request = getRequest();
      } catch {
        // מחוץ לבקשה (משימה ברקע, סקריפט)
      }
      log(now, request);
    } catch {
      // יומן בלבד — לעולם לא מפיל שאילתה
    }
  })();
}

const cached = workTimeCache();
const isWorkTimeNow = (now: Date) => cached(now);
