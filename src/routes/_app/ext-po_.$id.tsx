import { createFileRoute } from "@tanstack/react-router";
import { ExtPoOrderPage } from "@/modules/ext_po/ui/pages";

// עבודה אצל ספקים (src/modules/ext_po): הזמנת עבודה אחת לספק — דף A4. נפתח רק כשהמודול דולק במפעל
export const Route = createFileRoute("/_app/ext-po_/$id")({
  component: OrderRoute,
});

function OrderRoute() {
  const { id } = Route.useParams();
  return <ExtPoOrderPage id={id} />;
}
