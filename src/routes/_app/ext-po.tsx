import { createFileRoute } from "@tanstack/react-router";
import { ExtPoListPage } from "@/modules/ext_po/ui/pages";

// עבודה אצל ספקים (src/modules/ext_po): המסך נפתח רק כשהמודול דולק במפעל (rules/roles canOpen)
export const Route = createFileRoute("/_app/ext-po")({
  component: ExtPoListPage,
});
