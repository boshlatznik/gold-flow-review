/**
 * ניהול → ארוחות → פקס למסעדה (בעלים 15.11.2026): הזמנת הצהריים גם בפקס, דרך סוכן ההדפסה ו"משרד ב".
 * מספר המסעדה, קידומת יציאה, המדפסת, פעיל/כבוי, יומן ושליחה שוב. ובדיקות: פקס בדיקה למספר אחר, בדיקה בלי שליחה,
 * ובדיקת המדפסת (הסוכן קורא את דפי הניהול שלה).
 */
import { useEffect, useState } from "react";
import { Printer, Send } from "lucide-react";
import { showToast } from "@/components/toast";
import { mealFax, saveMealFax, sendMealFax, type MealFaxView } from "@/modules/meals/api";
import { fmtDateTime, ymdShort } from "@/lib/mes/rules/dates";
import { FAX_STATUS_LABEL } from "@/modules/meals/rules/fax";

const CARD = "grid gap-3 rounded-xl border border-line bg-card p-4";
const FIELD = "h-11 min-w-0 rounded-lg border border-line bg-card px-3 text-sm";
const GHOST = "inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-paper disabled:opacity-50";
const GOLD = "inline-flex h-11 items-center justify-center gap-1.5 rounded-lg bg-action px-4 text-sm font-semibold text-title hover:bg-action-deep disabled:opacity-50";

const KIND: Record<string, string> = { order: "הזמנה", test: "בדיקה", probe: "בדיקת מדפסת" };

export function MealFaxPanel() {
  const [view, setView] = useState<MealFaxView | null>(null);
  const [form, setForm] = useState<{ enabled: boolean; number: string; prefix: string; printerId: string; pjl: string; mode: "pcl" | "ps" | "driver" }>({ enabled: false, number: "", prefix: "", printerId: "", pjl: "", mode: "pcl" });
  const [testNumber, setTestNumber] = useState("095550002");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState("");

  function take(v: MealFaxView) {
    setView(v);
    setForm({ enabled: v.enabled, number: v.number, prefix: v.prefix, printerId: v.printerId, pjl: v.pjl, mode: v.mode });
  }
  useEffect(() => {
    void mealFax().then((res) => (res.ok ? take(res.data) : setError(res.error)));
  }, []);

  async function run(call: Promise<{ ok: true; data: MealFaxView } | { ok: false; error: string }>, done: string) {
    setBusy(true);
    setError("");
    const res = await call.catch(() => null);
    setBusy(false);
    if (!res) return setError("אין קשר לאתר. נסו שוב");
    if (!res.ok) return setError(res.error);
    take(res.data);
    showToast(done);
  }

  if (!view) return <section className={CARD}>{error || "טוען…"}</section>;
  const changed = form.enabled !== view.enabled || form.number !== view.number || form.prefix !== view.prefix || form.printerId !== view.printerId || form.pjl !== view.pjl || form.mode !== view.mode;
  return (
    <section className={CARD} aria-label="פקס למסעדה">
      <div>
        <h2 className="flex items-center gap-2 text-base font-bold text-title">
          <Printer className="size-4" aria-hidden />
          פקס למסעדה
        </h2>
        <p className="text-sm text-muted">
          ההזמנה של היום (אותו PDF, עם שורת הבוט למעלה) נשלחת בפקס דרך המדפסת ו־gold-server, אחרי שהבוט שולח אותה לווטסאפ. רק א'–ה' וכשיש הזמנה. כישלון — עד 3 ניסיונות, כל 3 דקות.
        </p>
        <p className={`mt-1 text-sm font-semibold ${view.agentOnline ? "text-run-ink" : "text-late-ink"}`}>{view.agentOnline ? "סוכן ההדפסה מחובר" : "סוכן ההדפסה (gold-server) לא מחובר עכשיו"}</p>
      </div>
      {error ? <p role="alert" className="rounded-lg bg-late px-3 py-2 text-sm font-semibold text-late-ink">{error}</p> : null}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="size-5" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
          שליחת פקס פעילה
        </label>
        <label className="grid gap-1 text-xs text-muted">
          מספר הפקס של המסעדה
          <input dir="ltr" inputMode="tel" value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} className={`${FIELD} text-ink`} />
        </label>
        <label className="grid gap-1 text-xs text-muted">
          קידומת יציאה (ריק = בלי)
          <input dir="ltr" inputMode="numeric" value={form.prefix} onChange={(e) => setForm({ ...form, prefix: e.target.value })} className={`${FIELD} w-24 text-ink`} />
        </label>
        <label className="grid gap-1 text-xs text-muted">
          המדפסת
          <select value={form.printerId} onChange={(e) => setForm({ ...form, printerId: e.target.value })} className={`${FIELD} max-w-full text-ink`}>
            <option value="">משרד איש ה־IT לשעבר (ברירת מחדל)</option>
            {view.printers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.fax ? " · פקס" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted">מתקדם: פקודות ה־PJL לפקס (Lexmark)</summary>
        <label className="mt-2 grid max-w-md gap-1 text-xs text-muted">
          צורת השליחה
          <select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value === "driver" || e.target.value === "ps" ? e.target.value : "pcl" })} className={`${FIELD} text-ink`}>
            <option value="driver">דרך הדרייבר Lexmark Universal Fax (הדרך שעבדה, 15.11)</option>
            <option value="pcl">PCL 5 שהסוכן בונה (הודפס במקום פקס)</option>
            <option value="ps">PostScript שהסוכן בונה — חסום (מאות פקסים שנכשלו ודפי שגיאה)</option>
          </select>
        </label>
        <p className="mt-1 text-xs text-muted">דרך הדרייבר: הסוכן מדפיס לתור "Lexmark Universal Fax" ב־gold-server (אותה מדפסת כמו משרד ב). הדרייבר כותב את שורת הפקס בעצמו, והסוכן מחליף בה רק את המספר. השורות כאן נכנסות רק בדרייבר שאין לו שורת פקס.</p>
        <p className="mt-1 text-xs text-muted">שורה לכל פקודה. {"{number}"} = המספר לחיוג. ריק = ברירת המחדל. משנים רק אחרי בדיקה מול המדפסת.</p>
        <textarea dir="ltr" rows={5} value={form.pjl} placeholder={view.defaultPjl} onChange={(e) => setForm({ ...form, pjl: e.target.value })} className="mt-1 w-full rounded-lg border border-line bg-card p-2 font-mono text-xs" />
      </details>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || !changed} onClick={() => void run(saveMealFax({ data: form }), "הגדרות הפקס נשמרו")} className={GOLD}>
          שמירה
        </button>
        <button type="button" disabled={busy || changed || !view.enabled} onClick={() => void run(sendMealFax({ data: { kind: "order", resend: true } }), "הפקס בתור")} className={GHOST}>
          <Send className="size-4" aria-hidden />
          שלח פקס שוב (הזמנת היום)
        </button>
      </div>
      <div className="grid gap-2 rounded-lg bg-paper p-3">
        <p className="text-sm font-semibold">בדיקות (לא למסעדה)</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs text-muted">
            מספר לבדיקה
            <input dir="ltr" inputMode="tel" value={testNumber} onChange={(e) => setTestNumber(e.target.value)} className={`${FIELD} w-40 text-ink`} />
          </label>
          <button type="button" disabled={busy || changed} onClick={() => void run(sendMealFax({ data: { kind: "test", number: testNumber, dryRun: true } }), "בדיקה בלי שליחה בתור")} className={GHOST}>
            בדיקה בלי שליחה
          </button>
          <button type="button" disabled={busy || changed} onClick={() => void run(sendMealFax({ data: { kind: "test", number: testNumber } }), "פקס בדיקה בתור")} className={GHOST}>
            פקס בדיקה
          </button>
          <button type="button" disabled={busy || changed} onClick={() => void run(sendMealFax({ data: { kind: "probe" } }), "בדיקת המדפסת בתור")} className={GHOST}>
            בדיקת המדפסת
          </button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-b border-line text-muted">
              <th className="py-2 pe-3 text-start font-semibold">מתי</th>
              <th className="py-2 pe-3 text-start font-semibold">סוג</th>
              <th className="py-2 pe-3 text-start font-semibold">מספר</th>
              <th className="py-2 pe-3 text-start font-semibold">מצב</th>
              <th className="py-2 text-start font-semibold">פירוט</th>
            </tr>
          </thead>
          <tbody>
            {view.log.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-2 text-muted">עוד לא נשלח פקס.</td>
              </tr>
            ) : null}
            {view.log.map((r) => (
              <tr key={r.id} className="border-b border-line align-top">
                <td className="py-2 pe-3 whitespace-nowrap">{fmtDateTime(r.createdAt)}</td>
                <td className="py-2 pe-3">
                  {KIND[r.kind] ?? r.kind}
                  {r.dryRun ? " · בלי שליחה" : ""} · {ymdShort(r.day)}
                </td>
                <td className="py-2 pe-3" dir="ltr">{r.number || "—"}</td>
                <td className={`py-2 pe-3 font-semibold ${/failed/.test(r.status) ? "text-late-ink" : ""}`}>
                  {FAX_STATUS_LABEL[r.status] ?? r.status}
                  {r.attempts > 1 ? ` · ניסיון ${r.attempts}` : ""}
                </td>
                <td className="py-2 text-muted">
                  {r.error ? <span className="block text-late-ink">{r.error}</span> : null}
                  {r.detail ? (
                    <button type="button" className="text-action-ink underline" onClick={() => setOpen(open === r.id ? "" : r.id)}>
                      {open === r.id ? "הסתרה" : "פירוט"}
                    </button>
                  ) : null}
                  {open === r.id ? <pre dir="ltr" className="mt-1 max-h-64 overflow-auto rounded bg-paper p-2 text-xs whitespace-pre-wrap">{r.detail}</pre> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
