import { createFileRoute } from "@tanstack/react-router";
import { SuppliersPage } from "@/modules/purchasing/ui/suppliers-page";

// מודול הרכש (PURCHASING-V2): הספקים, עם הפריטים, ההזמנות הפתוחות והביצועים שלהם
export const Route = createFileRoute("/_app/purchasing_/suppliers")({
  component: SuppliersPage,
});
