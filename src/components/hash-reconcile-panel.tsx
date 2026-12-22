/**
 * הגדרות → חשבשבת → התאמת כמויות מול חשבשבת (עד 14.12.2026 בלשונית "מערכת ישנה") (בעלים 1.11.2026: "תתאים את הכמויות", "מאשר הכל"). מעלים את קובץ ההתאמה,
 * רואים מה ישתנה בכל פקע, ומחילים. הרצה חוזרת לא רושמת פעמיים (api/hash-reconcile.ts). בעלים בלבד.
 */
import { useState } from "react";
import { hashReconcile, type ReconcileInput, type ReconcileLine } from "@/lib/mes/api";

// ממתין למשלוח מול חשבשבת: נטען באותו קובץ עם ההתאמה (הגדרות ← חשבשבת)
export { ShipHashReconPanel } from "./ship-hash-recon-panel";

const ACTION: Record<ReconcileLine["action"], string> = { close: "נסגרת", update: "כמות מתעדכנת", missing: "לא נמצאה", done: "כבר נרשם", nodoc: "בלי תעודה, לבדוק ביד", changed: "השתנתה מאז הבדיקה, לא נרשם", excluded: "לא לגעת (הנחיית הבעלים)" };

export function HashReconcilePanel() {
  const [rows, setRows] = useState<ReconcileInput[] | null>(null);
  const [lines, setLines] = useState<ReconcileLine[]>([]);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function check(f: File | undefined) {
    if (!f) return;
    setMsg(null);
    setRows(null);
    setLines([]);
    let parsed: ReconcileInput[];
    try {
      parsed = JSON.parse((await f.text()).replace(/^\uFEFF/, "")) as ReconcileInput[];
    } catch {
      return setMsg({ ok: false, text: "זה לא קובץ התאמה" });
    }
    setBusy("בודק…");
    const res = await hashReconcile({ data: { apply: false, rows: parsed } });
    setBusy("");
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    setRows(parsed);
    setLines(res.data.lines);
  }

  async function apply() {
    if (!rows) return;
    setBusy("מחיל…");
    const res = await hashReconcile({ data: { apply: true, rows } });
    setBusy("");
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    const count = (a: ReconcileLine["action"]) => res.data.lines.filter((l) => l.action === a).length;
    setMsg({ ok: true, text: `נסגרו ${count("close")} פקעות, עודכנה הכמות ב־${count("update")}. דולגו: ${count("done")} שכבר נרשמו, ${count("missing")} שלא נמצאו, ${count("nodoc")} בלי תעודה משלהן (לבדוק ביד).` });
    setLines(res.data.lines);
    setRows(null);
  }

  const todo = lines.filter((l) => l.action === "close" || l.action === "update").length;

  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3" aria-label="התאמת כמויות מול חשבשבת">
      <h2 className="text-lg font-bold text-title">התאמת כמויות מול חשבשבת</h2>
      <p className="text-sm text-muted">
        מעלים את קובץ ההתאמה ורואים מה ישתנה. לכל פקע נרשמת אספקה לפי התעודות בחשבשבת, מסומנת שהיא כבר שם ולא תישלח שוב. פקע שיצאה במלואה נסגרת.
      </p>
      <input type="file" accept=".json,application/json" aria-label="קובץ התאמה" onChange={(e) => void check(e.target.files?.[0])} />
      {busy ? <p className="text-sm text-muted">{busy}</p> : null}
      {msg ? <p className={msg.ok ? "text-sm font-semibold text-emerald-700" : "text-sm font-semibold text-red-700"}>{msg.text}</p> : null}
      {lines.length ? (
        <div className="max-h-96 overflow-auto rounded-lg border border-line">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="p-2 text-start">פקע</th>
                <th className="p-2 text-start">לקוח</th>
                <th className="p-2 text-start">מק״ט</th>
                <th className="p-2 text-start">יצא</th>
                <th className="p-2 text-start">במחסן</th>
                <th className="p-2 text-start">נותר לספק</th>
                <th className="p-2 text-start">מה קורה</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.job} className="border-t border-line">
                  <td className="p-2 font-semibold">{l.job}</td>
                  <td className="p-2">{l.customer}</td>
                  <td className="p-2">{l.item}</td>
                  <td className="p-2">{l.qty.toLocaleString("he-IL")}</td>
                  <td className="p-2">
                    {l.before.available.toLocaleString("he-IL")} ← {l.after.available.toLocaleString("he-IL")}
                  </td>
                  <td className="p-2">
                    {l.before.remaining.toLocaleString("he-IL")} ← {l.after.remaining.toLocaleString("he-IL")}
                  </td>
                  <td className="p-2">{ACTION[l.action]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {rows && todo ? (
        <button type="button" className="h-10 justify-self-start rounded-md bg-action px-4 text-sm font-bold text-header disabled:opacity-50" disabled={Boolean(busy)} onClick={() => void apply()}>
          החלה על {todo} פקעות
        </button>
      ) : null}
    </section>
  );
}
