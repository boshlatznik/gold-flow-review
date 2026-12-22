/**
 * בקשות שינוי מסלול מהנהגים (בעלים 17.11: "אם מחליף מסלול יתקבל בקשה אוטומטית"). אצל הנהג השינוי כבר חל;
 * כאן מאשרים (הסידור מתעדכן) או דוחים (הטלפון חוזר לסדר המקורי, עם הודעה לנהג).
 */
import { useState } from "react";
import { decideRouteRequest, type RequestView } from "@/lib/mes/api";
import { fmtTime } from "@/lib/mes/rules/dates";

function Order({ list, other, label }: { list: string[]; other: string[]; label: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs font-semibold text-muted">{label}</p>
      <ol className="mt-1 flex flex-wrap items-center gap-1 text-sm">
        {list.map((c, i) => (
          <li key={`${c}-${i}`} className="flex items-center gap-1">
            {i > 0 ? <span aria-hidden className="text-muted">←</span> : null}
            <span className={`rounded-md px-1.5 py-0.5 ${other[i] !== c ? "bg-[#FBF5E6] font-bold text-[#7D5C12]" : "bg-soft"}`}>
              {i + 1}. {c}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function RequestsPanel({ requests, colorOf, onChange }: { requests: RequestView[]; colorOf: (deviceId: string) => string; onChange: () => Promise<void> }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const pending = requests.filter((r) => r.status === "pending");
  const decided = requests.filter((r) => r.status !== "pending");
  if (!requests.length) return null;
  const decide = async (id: string, approve: boolean) => {
    setBusy(id);
    setError("");
    const r = await decideRouteRequest({ data: { id, approve } });
    if (!r.ok) setError(r.error);
    await onChange();
    setBusy("");
  };
  return (
    <section className="grid gap-3" aria-label="בקשות מהנהגים">
      {pending.map((r) => (
        <article key={r.id} className="grid gap-3 rounded-2xl border-2 border-[#D9AD4B] bg-[#FBF5E6]/60 p-4" aria-label={`בקשה של ${r.truck}`}>
          <div className="flex flex-wrap items-center gap-2">
            <i className="inline-block size-3 rounded-full" style={{ background: colorOf(r.deviceId) }} />
            <b className="text-lg text-title">{r.truck}</b>
            <span className="font-semibold">{r.kindLabel}</span>
            <span className="text-sm text-muted">· {fmtTime(r.createdAt)}</span>
            {r.reason ? <span className="rounded-full bg-card px-2.5 py-0.5 text-sm font-semibold">{r.reason}</span> : null}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Order list={r.before} other={r.after} label="לפי הסידור" />
            <Order list={r.after} other={r.before} label="מה שהנהג עושה" />
          </div>
          <p className="text-xs text-muted">אצל הנהג הסדר החדש כבר חל. אישור מעדכן את הסידור; דחייה מחזירה לטלפון את הסדר המקורי.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy !== ""} className="min-h-11 rounded-lg bg-action px-5 text-sm font-bold text-action-on disabled:opacity-50" onClick={() => void decide(r.id, true)}>
              אישור השינוי
            </button>
            <button type="button" disabled={busy !== ""} className="min-h-11 rounded-lg border border-line bg-card px-5 text-sm font-semibold disabled:opacity-50" onClick={() => void decide(r.id, false)}>
              דחייה, להמשיך לפי הסידור
            </button>
          </div>
        </article>
      ))}
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
      {decided.length ? (
        <details className="rounded-xl border border-line bg-card px-4 py-2 text-sm">
          <summary className="cursor-pointer font-semibold">בקשות שהוחלט עליהן היום ({decided.length})</summary>
          <ul className="mt-2 grid gap-1">
            {decided.map((r) => (
              <li key={r.id}>
                {fmtTime(r.createdAt)} · {r.truck}: {r.kindLabel} · <b>{r.status === "approved" ? "אושר" : "נדחה"}</b>{r.decidedBy ? ` ע״י ${r.decidedBy}` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
