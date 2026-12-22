import { createFileRoute } from "@tanstack/react-router";
import { GanttPage } from "@/modules/gantt/ui/gantt-page";

// מודול הגאנט (src/modules/gantt): המסך נפתח רק כשהמודול פעיל במפעל (rules/roles canOpen). דולק כברירת מחדל: היה חלק מהליבה
export const Route = createFileRoute("/_app/gantt")({
  // תחנה אחת בלבד (קדם דפוס / שטאנץ...). ריק = כל התחנות. נשמר בכתובת, כך שאפשר לשמור קישור לתחנה
  validateSearch: (search: Record<string, unknown>): { station?: string } => (typeof search.station === "string" ? { station: search.station } : {}),
  component: GanttPage,
});
