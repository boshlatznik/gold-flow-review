import { createFileRoute } from "@tanstack/react-router";
import { TrialPack } from "@/modules/trial_demo/ui/pages/pack-page";

// מודול trial_demo (src/modules/trial_demo): הקובץ הזה הוא רק הכתובת; המסך במודול
export const Route = createFileRoute("/trial/pack")({
  validateSearch: (s: Record<string, unknown>): { quote?: string } => (typeof s.quote === "string" && s.quote ? { quote: s.quote } : {}),
  component: TrialPack,
});
