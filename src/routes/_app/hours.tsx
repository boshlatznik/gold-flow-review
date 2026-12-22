import { createFileRoute } from "@tanstack/react-router";
import { HoursPage } from "@/modules/attendance/ui/hours-page";

// ניהול שעות (מודול attendance, הבעלים 9.12.2026): היום, החריגים, החודש של עובד, הייצוא לעדכנית. רק כשהמודול פעיל, לאדמיניסטרציה ולבעלים
type View = "day" | "alerts" | "worker" | "export";
export const Route = createFileRoute("/_app/hours")({
  validateSearch: (s: Record<string, unknown>): { view?: View; date?: string; month?: string; u?: string } => ({
    ...(s.view === "day" || s.view === "alerts" || s.view === "worker" || s.view === "export" ? { view: s.view } : {}),
    ...(typeof s.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.date) ? { date: s.date } : {}),
    ...(typeof s.month === "string" && /^\d{4}-\d{2}$/.test(s.month) ? { month: s.month } : {}),
    ...(typeof s.u === "string" && s.u.length <= 80 ? { u: s.u } : {}),
  }),
  component: HoursPage,
});
