import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Note, Shell, useProfile } from "@/components/mes-ui";
import { customerBoard, listAgents, setCustomerAgent } from "@/lib/mes/api";
import { hasRole } from "@/lib/mes/rules/roles";
import { CustomerSitesDialog } from "@/components/customer-sites";

export const Route = createFileRoute("/_app/customers")({
  component: CustomersPage,
});

type Row = { id: string; name: string; city: string; agentUserId: string; agentName: string; hashAgentName: string; openJobs: number; quotes: number };

/**
 * לקוחות: הסוכן של כל לקוח, עבודות פתוחות והצעות. מנהל מכירות רואה רק לקוחות שהוא הסוכן שלהם;
 * בעלים / אדמיניסטרטיבי משייכים סוכן. לחיצה על לקוח — עריכת הכרטיס שלו; על מספר העבודות — העבודות בשאילתא.
 */
function CustomersPage() {
  const profile = useProfile();
  const navigate = useNavigate();
  const assign = hasRole(profile, "admin");
  const [rows, setRows] = useState<Row[]>([]);
  const [agents, setAgents] = useState<{ userId: string; name: string }[]>([]);
  const [q, setQ] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  /** כרטיס לקוח פתוח: מקומות אספקה וכתובת מסמכים */
  const [cardFor, setCardFor] = useState("");

  const load = useCallback(async () => {
    const res = await customerBoard();
    if (!res.ok) return setError(res.error);
    setRows(res.data);
  }, []);
  useEffect(() => {
    void load();
    if (assign) void listAgents().then((res) => res.ok && setAgents(res.data));
  }, [load, assign]);

  async function setAgent(row: Row, agentUserId: string) {
    const res = await setCustomerAgent({ data: { customerId: row.id, agentUserId } });
    if (!res.ok) return setError(res.error);
    setInfo(`הסוכן של ${row.name}: ${agents.find((a) => a.userId === agentUserId)?.name ?? "בלי סוכן"}`);
    void load();
  }

  const shown = rows.filter((r) => !q.trim() || r.name.includes(q.trim()) || r.city.includes(q.trim()) || r.agentName.includes(q.trim()));
  return (
    <Shell title={assign ? "לקוחות" : "הלקוחות שלי"} backTo="/" hint="סוכן המכירות נרשם בפתיחת הלקוח ובניהולו. מנהל מכירות רואה רק את הלקוחות שהוא הסוכן שלהם.">
      <div className="grid flex-1 content-start gap-2 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <input className="h-10 min-w-0 max-w-md flex-1 rounded-md border border-line bg-card px-2" placeholder="חיפוש: לקוח, עיר, סוכן" value={q} onChange={(e) => setQ(e.target.value)} aria-label="חיפוש לקוח" />
          <button type="button" className="ms-auto h-10 rounded-md bg-ink px-4 text-sm font-semibold text-white" onClick={() => void navigate({ to: "/customers/new", search: q.trim() ? { name: q.trim() } : {} })}>
            + לקוח חדש
          </button>
        </div>
        <Note text={error || info} />
        {/* טבלה רחבה גוללת בתוך עצמה — בטלפון שמות לקוחות ארוכים דחפו את כל המסך הצידה (בעלים 25.10, סקירה) */}
        <div className="min-w-0 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-paper text-muted">
              <th className="px-2 py-1.5 text-right">לקוח</th>
              <th className="px-2 py-1.5 text-right">עיר</th>
              <th className="px-2 py-1.5 text-right">סוכן</th>
              <th className="px-2 py-1.5 text-right">עבודות פתוחות</th>
              <th className="px-2 py-1.5 text-right">הצעות</th>
              <th className="px-2 py-1.5 text-right">מקומות אספקה</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className="border-b border-line">
                <td className="px-2 py-1.5">
                  {/* בעלים 31.10: לחיצה על לקוח — עריכה עם כל המידע של לקוח חדש. העבודות שלו — מהמספר בעמודה "עבודות פתוחות" */}
                  <button type="button" className="font-semibold text-action-ink" aria-label={`עריכת ${r.name}`} onClick={() => void navigate({ to: "/customers/$id", params: { id: r.id } })}>
                    {r.name}
                  </button>
                </td>
                <td className="px-2 py-1.5">{r.city || "—"}</td>
                <td className="px-2 py-1.5">
                  {assign ? (
                    <select className="h-9 rounded-md border border-line bg-card px-1" value={r.agentUserId} onChange={(e) => void setAgent(r, e.target.value)} aria-label={`סוכן של ${r.name}`}>
                      <option value="">בלי סוכן</option>
                      {agents.map((a) => (
                        <option key={a.userId} value={a.userId}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    r.agentName || "—"
                  )}
                  {/* הסוכן בחשבשבת — כשאין לו משתמש כאן, או כשנבחר כאן סוכן אחר (סוכנת ב ← "סוכנת ב" לא חוזר) */}
                  {r.hashAgentName && !(r.agentName && r.hashAgentName.split(/\s+/).includes(r.agentName.split(/\s+/)[0]!)) ? (
                    <span className="block text-xs text-muted">בחשבשבת: {r.hashAgentName}</span>
                  ) : null}
                </td>
                <td className="px-2 py-1.5">
                  <button type="button" className="font-semibold text-action-ink underline-offset-2 hover:underline" aria-label={`העבודות של ${r.name}`} onClick={() => void navigate({ to: "/lookup", search: { customer: r.name } as never })}>
                    {r.openJobs.toLocaleString("he-IL")}
                  </button>
                </td>
                <td className="px-2 py-1.5">{r.quotes.toLocaleString("he-IL")}</td>
                <td className="px-2 py-1.5">
                  <button type="button" className="h-9 rounded-md border border-line px-2 text-xs font-semibold hover:bg-paper" onClick={() => setCardFor(r.id)} aria-label={`כרטיס לקוח ${r.name}`}>
                    כרטיס
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {!shown.length ? <p className="text-sm text-muted">{rows.length ? "לא נמצאו לקוחות" : "אין לקוחות"}</p> : null}
        {cardFor ? <CustomerSitesDialog customerId={cardFor} canRemove={assign} onClose={() => setCardFor("")} onSaved={(text) => (setCardFor(""), setInfo(text))} onRemoved={(text) => (setCardFor(""), setInfo(text), void load())} /> : null}
      </div>
    </Shell>
  );
}
