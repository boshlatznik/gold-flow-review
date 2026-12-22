import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mes-ui";
import { HashReports, type HashSearch, type HashView } from "@/components/hash-reports";
import { DOC_GROUP_IDS, type DocGroup } from "@/lib/mes/rules/hash-query";

const VIEWS: HashView[] = ["home", "ask", "search", "customers", "customer", "doc", "item", "balance", "supply", "reports", "debts", "agentSales"];
const s = (v: unknown, max = 80) => (typeof v === "string" && v ? v.slice(0, max) : undefined);

// דוחות חשבשבת (בעלים 1.11.2026): ניהול ← חשבשבת, ובטלפון של הסוכן. המצב בכתובת — חזרה וקישור עובדים
export const Route = createFileRoute("/_app/hash")({
  validateSearch: (q: Record<string, unknown>): HashSearch => ({
    ...(VIEWS.includes(q.v as HashView) ? { v: q.v as HashView } : {}),
    ...(s(q.q, 60) ? { q: s(q.q, 60) } : {}),
    ...(s(q.key, 20) ? { key: s(q.key, 20) } : {}),
    ...(s(q.id, 12) ? { id: s(q.id, 12) } : {}),
    ...(s(q.item, 40) ? { item: s(q.item, 40) } : {}),
    ...(DOC_GROUP_IDS.includes(q.group as DocGroup) ? { group: q.group as DocGroup } : {}),
    ...(s(q.from, 10) ? { from: s(q.from, 10) } : {}),
    ...(s(q.to, 10) ? { to: s(q.to, 10) } : {}),
    ...(s(q.tab, 12) ? { tab: s(q.tab, 12) } : {}),
    ...(q.all === "1" ? { all: "1" } : {}),
    ...(q.open === "1" ? { open: "1" } : {}),
    // קישור ישיר ?agent=8: הראוטר קורא אותו כמספר
    ...(s(q.agent == null ? q.agent : String(q.agent), 6) ? { agent: String(q.agent).slice(0, 6) } : {}),
    ...(s(q.name, 60) ? { name: s(q.name, 60) } : {}),
  }),
  component: HashPage,
});

function HashPage() {
  const search = Route.useSearch();
  return (
    <Shell title="חשבשבת" backTo={!search.v || search.v === "home" ? "/" : "/hash"} hint="דוחות מחשבשבת — קריאה בלבד: לקוחות, הזמנות, תעודות משלוח, חשבוניות וחוב. כל בקשה נשלחת לחשבשבת באותו רגע. סוכן רואה רק את הלקוחות שלו.">
      <HashReports search={search} />
    </Shell>
  );
}
