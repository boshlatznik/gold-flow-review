/**
 * הגדרות → חשבשבת → פרטי לקוחות מחשבשבת (בעלים, 20.10.2026): מעלים את אלפון הלקוחות (RTF מחשבשבת), רואים לכל לקוח
 * שנמצא בו (מ־1.11 — כולם, הפעילים ב־3 השנים ראשונים) מה יתמלא — רק שדות ריקים — ומאשרים. שדה שכבר מלא ושונה בחשבשבת מוצג ולא נדרס.
 */
import { useState } from "react";
import { asBase64 } from "@/components/die-layout-tool";
import { applyCustomerIndex, previewCustomerIndex, type IndexPreview, type IndexRow } from "@/lib/mes/api/customer-index";
import { fmtDate } from "@/lib/mes/rules/dates";

const LABEL: Record<string, string> = { customerNo: "מס׳ לקוח", taxId: "ח.פ.", phone: "טלפון", address: "כתובת", city: "עיר", email: "אימייל", paymentTerms: "תנאי תשלום" };
const HOW: Record<IndexRow["how"], string> = { key: "מס׳ לקוח", tax: "ח.פ.", name: "שם" };

export function CustomerIndexPanel() {
  const [preview, setPreview] = useState<IndexPreview | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function check(f: File | undefined) {
    if (!f) return;
    setMsg(null);
    setPreview(null);
    setBusy("קורא את האלפון…");
    const res = await previewCustomerIndex({ data: { data: await asBase64(f) } });
    setBusy("");
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    setPreview(res.data);
    setSkip(new Set());
  }

  const toFill = preview?.rows.filter((r) => Object.keys(r.fills).length || r.agent) ?? [];
  const chosen = toFill.filter((r) => !skip.has(r.id));

  async function apply() {
    setBusy("מעדכן…");
    const res = await applyCustomerIndex({ data: { changes: chosen.map((r) => ({ id: r.id, fills: r.fills, agent: r.agent ?? undefined })) } });
    setBusy("");
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    setMsg({ ok: true, text: `עודכנו ${res.data.customers} לקוחות (${res.data.fields} שדות).` });
    setPreview(null);
  }

  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3" aria-label="פרטי לקוחות מחשבשבת">
      <h2 className="text-lg font-bold text-title">פרטי לקוחות מחשבשבת</h2>
      <p className="text-sm text-muted">
        מעלים את הקובץ שנמשך מחשבשבת (gold-flow-hash-customers.csv — מס׳ לקוח, ח.פ., טלפון, אימייל, כתובת, עיר, תנאי תשלום וסוכן), או את אלפון הלקוחות (RTF — בלי אימייל, תנאים וסוכן). לכל לקוח שנמצא ממלאים את מה שחסר. הלקוחות הפעילים (הזמנה, הצעת מחיר או משלוח ב־3 השנים האחרונות) — ראשונים. מה שכבר מלא לא משתנה.
      </p>
      <label className="grid max-w-md gap-0.5 text-xs text-muted">
        קובץ הלקוחות מחשבשבת (CSV) או אלפון (RTF)
        <input type="file" accept=".rtf,.csv,application/rtf,text/rtf,text/csv" className="text-sm" aria-label="אלפון לקוחות מחשבשבת" disabled={Boolean(busy)} onChange={(e) => void check(e.target.files?.[0])} />
      </label>
      {busy ? (
        <p className="text-sm text-muted" role="status">
          {busy}
        </p>
      ) : null}
      {msg ? (
        <p className={`text-sm font-semibold ${msg.ok ? "text-run-ink" : "text-late-ink"}`} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      ) : null}
      {preview ? (
        <div className="grid gap-2" aria-label="בדיקת האלפון">
          <p className="text-sm">
            באלפון {preview.customerAccounts} כרטיסי לקוחות. במערכת {preview.customers} לקוחות; נמצאו באלפון: {preview.rows.length} (פעילים מאז {fmtDate(preview.since)}: {preview.rows.filter((r) => r.active).length}), מהם <b>{toFill.length} עם פרטים חסרים</b>.
            {preview.dataFrom ? ` (הפעילות במערכת מתחילה ב־${fmtDate(preview.dataFrom)}.)` : ""}
          </p>
          {toFill.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="text-xs text-muted">
                    <th className="p-1" />
                    <th className="p-1 text-start">לקוח</th>
                    <th className="p-1 text-start">בחשבשבת</th>
                    <th className="p-1 text-start">פעילות אחרונה</th>
                    <th className="p-1 text-start">יתמלא</th>
                  </tr>
                </thead>
                <tbody>
                  {toFill.map((r) => (
                    <tr key={r.id} className="border-t border-line align-top">
                      <td className="p-1">
                        <input
                          type="checkbox"
                          aria-label={`לעדכן את ${r.name}`}
                          checked={!skip.has(r.id)}
                          onChange={(e) =>
                            setSkip((cur) => {
                              const next = new Set(cur);
                              if (e.target.checked) next.delete(r.id);
                              else next.add(r.id);
                              return next;
                            })
                          }
                        />
                      </td>
                      <td className="p-1 font-semibold">{r.name}</td>
                      <td className="p-1 text-xs">
                        {r.accountKey} · {r.accountName}
                        <span className="block text-muted">לפי {HOW[r.how]}</span>
                      </td>
                      <td className="p-1 text-xs tabular-nums">{r.lastActivity ? fmtDate(r.lastActivity) : "—"}</td>
                      <td className="p-1 text-xs">
                        {Object.entries(r.fills).map(([k, v]) => (
                          <span key={k} className="block">
                            {LABEL[k]}: <b>{v}</b>
                          </span>
                        ))}
                        {r.agent ? (
                          <span className="block">
                            סוכן: <b>{r.agent.name || r.agent.no}</b>
                            {r.agent.userName ? ` · ב־GOLD FLOW: ${r.agent.userName}` : ""}
                          </span>
                        ) : null}
                        {Object.entries(r.differs).map(([k, v]) => (
                          <span key={k} className="block text-muted">
                            {LABEL[k]} שונה בחשבשבת: {v?.[1]} (נשאר {v?.[0]})
                          </span>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted">אין מה להשלים — לכל הלקוחות שנמצאו כבר יש את הפרטים.</p>
          )}
          {preview.unmatchedActive.length ? (
            <details className="text-sm">
              <summary className="cursor-pointer">{preview.unmatchedActive.length} לקוחות פעילים שלא נמצאו באלפון (שם אחר, בלי מס׳ לקוח וח.פ.)</summary>
              <p className="mt-1 text-xs text-muted">{preview.unmatchedActive.map((u) => u.name).join(" · ")}</p>
            </details>
          ) : null}
          {toFill.length ? (
            <div>
              <button type="button" className="h-10 rounded-md bg-action px-4 text-sm font-bold text-header disabled:opacity-50" disabled={!chosen.length || Boolean(busy)} onClick={() => void apply()}>
                עדכן {chosen.length} לקוחות
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
