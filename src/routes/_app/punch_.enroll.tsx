import { createFileRoute } from "@tanstack/react-router";
import { EnrollPage } from "@/modules/attendance/ui/enroll-page";

// רישום הטלפון של העובד לנוכחות (מודול attendance): הקישור החד־פעמי שמנהל יצר בכרטיס העובד, נפתח בטלפון של העובד
export const Route = createFileRoute("/_app/punch_/enroll")({
  validateSearch: (s: Record<string, unknown>): { token?: string } => (s.token !== undefined ? { token: String(s.token) } : {}),
  component: EnrollPage,
});
