import { createFileRoute } from "@tanstack/react-router";
import { SupplierPage } from "@/modules/purchasing/ui/supplier-page";

// מודול הרכש (PURCHASING-V2): כרטיס ספק — מפתח בחשבשבת, או card:<id> לספק חדש שעוד לא נפתח שם
export const Route = createFileRoute("/_app/purchasing_/suppliers_/$ref")({
  component: SupplierPage,
});
