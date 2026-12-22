/**
 * שינוי סדר התהליך: חלון "הכנס מספר לשינוי תהליך" (כמו במערכת הישנה) ופס סדר שגוררים בו (גם באצבע).
 * החוקים עצמם — rules/route-order.ts. מקומות נעולים (fixed) לא זזים ולא נכנסים לפניהם.
 */
import { useState, type PointerEvent as ReactPointerEvent } from "react";
import { BarButton } from "@/components/mes-ui";
import { centerName } from "@/lib/mes/catalog";
import { positionError } from "@/lib/mes/rules/route-order";

export type StepAsk = { kind: "move"; at: number } | { kind: "add"; id: string };

/** אותו סידור במסך התהליך ובמסך המאפיינים: לפי המספרים, 1 מימין */
export const STEP_GRID = "grid grid-cols-1 gap-2 sm:grid-cols-3";

/** החלון: מספר מקום → העברה / הוספה; למופע קיים גם "הסרה" (רק המופע הזה) */
export function StepNumberDialog({
  ask,
  route,
  fixed,
  onMove,
  onAdd,
  onRemove,
  onClose,
}: {
  ask: StepAsk;
  route: string[];
  fixed: number;
  onMove: (from: number, pos: number) => void;
  onAdd: (id: string, pos: number) => void;
  onRemove: (at: number) => void;
  onClose: () => void;
}) {
  const adding = ask.kind === "add";
  const id = adding ? ask.id : route[ask.at]!;
  const [value, setValue] = useState(adding ? String(route.length + 1) : String(ask.at + 1));
  const [error, setError] = useState("");
  const pos = Number(value);
  function apply() {
    const why = positionError(route, pos, fixed, adding);
    if (why) return setError(why);
    if (adding) onAdd(id, pos);
    else onMove(ask.at, pos);
    onClose();
  }
  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-3" role="dialog" aria-label="הכנס מספר לשינוי תהליך">
      <form
        className="grid w-full max-w-sm gap-3 rounded-2xl bg-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <h2 className="text-lg font-bold">הכנס מספר לשינוי תהליך</h2>
        <p className="text-sm text-muted">
          {adding ? `${centerName(id)} — באיזה מקום להכניס? (${route.length + 1} = בסוף)` : `${centerName(id)} נמצאת במקום ${ask.at + 1}. לאיזה מקום להעביר?`}
          {fixed ? ` המקומות 1–${fixed} נעולים.` : ""}
        </p>
        <input
          type="number"
          inputMode="numeric"
          autoFocus
          aria-label="מספר מקום"
          className="h-12 rounded-lg border border-line bg-card px-3 text-lg font-semibold"
          value={value}
          onChange={(e) => (setValue(e.target.value), setError(""))}
        />
        {error ? (
          <p className="text-sm font-semibold text-late-ink" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <BarButton type="submit">{adding ? "הוספה" : "העברה"}</BarButton>
          {!adding ? (
            <BarButton
              tone="ghost"
              onClick={() => {
                onRemove(ask.at);
                onClose();
              }}
            >
              הסרה מהתהליך
            </BarButton>
          ) : null}
          <BarButton tone="ghost" onClick={onClose}>
            ביטול
          </BarButton>
        </div>
      </form>
    </div>
  );
}

/**
 * פס הסדר: 1. דפוס ← 2. שטאנץ … — גוררים תחנה למקום אחר (עכבר או אצבע); לחיצה בלי גרירה פותחת את חלון המספר.
 * tail — מה שמוצג בסוף ולא זז (ממתין למשלוח).
 */
export function OrderStrip({
  route,
  fixed,
  locked,
  tail = [],
  onMove,
  onAsk,
}: {
  route: string[];
  fixed: number;
  locked: boolean;
  tail?: string[];
  onMove: (from: number, pos: number) => void;
  onAsk: (at: number) => void;
}) {
  const [drag, setDrag] = useState<{ from: number; over: number } | null>(null);
  const overAt = (e: ReactPointerEvent) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-step]") as HTMLElement | null;
    const n = el ? Number(el.dataset.step) : NaN;
    return Number.isInteger(n) ? n : -1;
  };
  if (!route.length) return null;
  return (
    <ol className="flex flex-wrap items-center gap-1.5" aria-label="סדר התהליך — גוררים כדי לשנות">
      {route.map((id, i) => {
        const fixedHere = locked || i < fixed;
        const target = drag && drag.over === i && drag.from !== i;
        return (
          <li key={`${id}-${i}`} className="flex items-center gap-1.5">
            <button
              type="button"
              data-step={i}
              disabled={fixedHere}
              aria-label={`${i + 1}. ${centerName(id)}${fixedHere ? " (נעול)" : " — גרירה או לחיצה לשינוי מקום"}`}
              className={`flex h-10 touch-none select-none items-center gap-1 rounded-full border px-3 text-sm font-semibold ${
                fixedHere ? "border-line bg-paper text-muted" : drag?.from === i ? "border-action bg-action/20" : target ? "border-action border-dashed" : "cursor-grab border-line bg-card"
              }`}
              onPointerDown={(e) => {
                if (fixedHere) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                setDrag({ from: i, over: i });
              }}
              onPointerMove={(e) => {
                if (!drag) return;
                const at = overAt(e);
                if (at >= 0 && at !== drag.over) setDrag({ ...drag, over: at });
              }}
              onPointerUp={() => {
                if (!drag) return;
                const { from, over } = drag;
                setDrag(null);
                // בלי תזוזה — לחיצה: חלון המספר
                if (over === from) return onAsk(from);
                if (over >= fixed) onMove(from, over + 1);
              }}
              onPointerCancel={() => setDrag(null)}
            >
              <span className="grid size-6 place-items-center rounded-full bg-setup text-xs font-bold text-ink">{i + 1}</span>
              {centerName(id)}
            </button>
            {i < route.length - 1 || tail.length ? <span className="text-muted" aria-hidden>←</span> : null}
          </li>
        );
      })}
      {tail.map((id, n) => (
        <li key={`tail-${id}`} className="flex h-10 items-center gap-1 rounded-full border border-line bg-paper px-3 text-sm text-muted">
          <span className="grid size-6 place-items-center rounded-full bg-paper text-xs font-bold">{route.length + n + 1}</span>
          {centerName(id)}
        </li>
      ))}
    </ol>
  );
}
