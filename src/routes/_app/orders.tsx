import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mes-ui";
import { OrdersTable } from "@/components/orders-table";
import { useT } from "@/lib/i18n";

// הזמנות (הבעלים 14.12.2026, חלופה A שלב 4): עבודה שוטפת, לא הגדרה — יצאה מהגדרות ← "הזמנות" למסך משלה, בתפריט «היום» ליד "פתיחת הזמנה".
// מעטפת דקה לאותו רכיב. מי פותח: rules/roles SCREENS "/orders" = MANAGE_TABS.orders (אדמיניסטרציה ובעלים). ‎/manage?tab=orders‎ מפנה לכאן
export const Route = createFileRoute("/_app/orders")({ component: OrdersPage });

function OrdersPage() {
  const { t } = useT();
  return (
    <Shell title={t("ordl.title")} backTo="/floor" hint={t("ordl.hint")}>
      <div className="orders-page flex flex-1 flex-col gap-3 p-3 sm:p-4">
        <OrdersTable />
      </div>
    </Shell>
  );
}
