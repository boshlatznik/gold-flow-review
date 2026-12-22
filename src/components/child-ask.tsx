/**
 * העתקה לקומבינציה מקומבינציה של המערכת החדשה: בנים שלא זוהו מול בן במקור (לפי תיאור / פרטים).
 * לכל אחד בוחרים ממי להעתיק את המאפיינים והמשך התהליך, או "ילך אחרי האב". ברירת המחדל — אחרי האב.
 */
import { useState } from "react";
import { BarButton } from "@/components/mes-ui";

export type ChildAsk = {
  unclear: { orderId: string; label: string }[];
  sources: { id: string; label: string }[];
};

export function ChildAskDialog({ ask, busy, onCancel, onConfirm }: { ask: ChildAsk; busy: boolean; onCancel: () => void; onConfirm: (choice: Record<string, string>) => void }) {
  const [choice, setChoice] = useState<Record<string, string>>(() => Object.fromEntries(ask.unclear.map((u) => [u.orderId, ""])));
  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-label="ממי להעתיק לבנים">
      <section className="grid max-h-[85vh] w-full max-w-2xl gap-3 overflow-auto rounded-xl border border-line bg-card p-4">
        <h2 className="text-lg font-bold">ממי להעתיק לבנים שלא זוהו?</h2>
        <p className="text-sm text-muted">
          הבנים במקור שונים זה מזה, ולא ברור מי מקביל לבנים האלה (לפי התיאור והפרטים). לכל אחד — ממי לקחת את המאפיינים והמשך התהליך, או שילך אחרי האב (הקומבינציה).
        </p>
        <ul className="grid gap-2">
          {ask.unclear.map((u) => (
            <li key={u.orderId} className="grid gap-1 rounded-lg border border-line p-2">
              <span className="text-sm font-semibold">{u.label}</span>
              <select
                id={`child-ask-${u.orderId}`}
                aria-label={`ממי להעתיק ל־${u.label}`}
                className="h-11 rounded-lg border border-line bg-card px-2 text-sm"
                value={choice[u.orderId] ?? ""}
                onChange={(e) => setChoice((cur) => ({ ...cur, [u.orderId]: e.target.value }))}
              >
                <option value="">ילך אחרי האב</option>
                {ask.sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <BarButton disabled={busy} onClick={() => onConfirm(choice)}>
            העתקה
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={onCancel}>
            ביטול
          </BarButton>
        </div>
      </section>
    </div>
  );
}
