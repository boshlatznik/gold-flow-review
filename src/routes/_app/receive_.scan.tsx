import { createFileRoute } from "@tanstack/react-router";
import { ReceiveScanPage } from "@/modules/purchasing/ui/receive-scan-page";

// מודול הרכש (PURCHASING-V2): קבלה בסריקה בטלפון — ה־QR של ההזמנה ותוויות המשטחים. נפתח כמו /receive (מחסנאי, אדמיניסטרציה, ייצור)
export const Route = createFileRoute("/_app/receive_/scan")({
  component: ReceiveScanPage,
});
