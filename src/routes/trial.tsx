import { createFileRoute } from "@tanstack/react-router";
import { TrialLayout } from "@/modules/trial_demo/ui/pages/layout-page";

// מודול trial_demo (src/modules/trial_demo): הקובץ הזה הוא רק הכתובת; המסך במודול
export const Route = createFileRoute("/trial")({
  component: TrialLayout,
});
