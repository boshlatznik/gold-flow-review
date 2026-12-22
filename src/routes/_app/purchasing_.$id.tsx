import { createFileRoute } from "@tanstack/react-router";
import { OrderEditPage } from "@/modules/purchasing/ui/order-page";

// מודול הרכש (src/modules/purchasing): הזמנה אחת. נפתח רק כשהמודול דולק במפעל (rules/roles canOpen)
export const Route = createFileRoute("/_app/purchasing_/$id")({
  component: OrderRoute,
});

function OrderRoute() {
  const { id } = Route.useParams();
  return <OrderEditPage id={id} />;
}
