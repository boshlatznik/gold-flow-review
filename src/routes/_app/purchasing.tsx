import { createFileRoute } from "@tanstack/react-router";
import { PurchasingPage } from "@/modules/purchasing/ui/today-page";

// מודול הרכש (src/modules/purchasing): המסך נפתח רק כשהמודול דולק במפעל (rules/roles canOpen)
export const Route = createFileRoute("/_app/purchasing")({
  component: PurchasingPage,
});
