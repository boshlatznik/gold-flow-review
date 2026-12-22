import { createFileRoute } from "@tanstack/react-router";
import { RequisitionsPage } from "@/modules/purchasing/ui/requisitions-page";

// מודול הרכש (PURCHASING-V2): דרישות רכש מהפקעות, הטיוטות שנפתחו מהן, והכרטיסים שממתינים לפתיחה בחשבשבת
export const Route = createFileRoute("/_app/purchasing_/requisitions")({
  component: RequisitionsPage,
});
