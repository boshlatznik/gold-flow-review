import { createFileRoute } from "@tanstack/react-router";
import { PunchPage } from "@/modules/attendance/ui/punch-page";

// החתמת נוכחות מהטלפון של העובד (מודול attendance): הקישור מה־QR בכניסה — k מזהה השעון, c הקוד, t הצעד של 15 שניות
export const Route = createFileRoute("/_app/punch")({
  validateSearch: (s: Record<string, unknown>): { k?: string; c?: string; t?: string } => ({
    ...(s.k !== undefined ? { k: String(s.k) } : {}),
    ...(s.c !== undefined ? { c: String(s.c) } : {}),
    ...(s.t !== undefined ? { t: String(s.t) } : {}),
  }),
  component: PunchPage,
});
