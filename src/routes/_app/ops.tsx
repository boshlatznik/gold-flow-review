import { createFileRoute } from "@tanstack/react-router";
import { OpsPage } from "@/modules/ops_center/ui/ops-page";

// מודול מרכז התפעול (src/modules/ops_center): המסך נפתח רק כשהמודול פעיל במפעל (rules/roles canOpen). דולק כברירת מחדל: היה חלק מהליבה
export const Route = createFileRoute("/_app/ops")({ component: OpsPage });
