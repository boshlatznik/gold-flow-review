import { createFileRoute } from "@tanstack/react-router";
import { TrialOrder } from "@/modules/trial_demo/ui/pages/order-page";

// מודול trial_demo (src/modules/trial_demo): הקובץ הזה הוא רק הכתובת; המסך במודול
export const Route = createFileRoute("/trial/order")({
  validateSearch: (s: Record<string, unknown>): { order?: string } => (typeof s.order === "string" && s.order ? { order: s.order } : {}),
  component: TrialOrder,
});
