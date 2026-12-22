/**
 * דיווח תקלות (Sentry) מהדפדפן: מתחיל פעם אחת מהשורש, ומעדכן את המפעל והתפקיד של המשתמש המחובר.
 * בלי DSN בבנייה — לא עושה כלום. הכללים: lib/error-report.
 */
import { useEffect } from "react";
import { usePlantState } from "@/components/mes-ui";
import { setReportTags, startErrorReporting } from "@/lib/error-report/browser";
import { roleTag } from "@/lib/error-report/scrub";

export function ErrorReporting() {
  const { profile } = usePlantState();
  const plant = profile?.plantId ?? "";
  const role = roleTag(profile);
  useEffect(() => {
    startErrorReporting();
  }, []);
  useEffect(() => {
    setReportTags({ plant, role });
  }, [plant, role]);
  return null;
}
