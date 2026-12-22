import { createFileRoute } from "@tanstack/react-router";
import { TrialJobPage } from "@/modules/trial_demo/ui/pages/job-page";

// מודול trial_demo (src/modules/trial_demo): הקובץ הזה הוא רק הכתובת; המסך במודול
export const Route = createFileRoute("/trial/job/$woId")({
  component: TrialJobPage,
});
