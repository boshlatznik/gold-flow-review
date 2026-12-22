import { createFileRoute } from "@tanstack/react-router";
import { TrialHome } from "@/modules/trial_demo/ui/pages/home-page";

// מודול trial_demo (src/modules/trial_demo): הקובץ הזה הוא רק הכתובת; המסך במודול
export const Route = createFileRoute("/trial/")({
  component: TrialHome,
});
