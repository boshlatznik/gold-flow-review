/**
 * תאריך מסמך של תעודת משלוח: ברירת מחדל היום, ואפשר להקדים לחודש הקודם בלבד.
 *
 * • DocDatePicker: בחירה בזמן הפקה (לפני שיש תעודה).
 * • DocDateEditor: שינוי במסך התעודה, רק בטיוטה. אחרת מוצג התאריך עם ההסבר למה אי אפשר.
 * הכללים עצמם ב־docDateProblem (delivery-status.ts), והשרת בודק אותם שוב.
 */
import { CalendarClock } from "lucide-react";
import { useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { setDeliveryDate } from "@/lib/mes/api";
import { docDateProblem, heDateTime, heDay, previousMonth } from "@/lib/mes/rules/delivery-status";
import { israelYmd } from "@/lib/mes/rules/dates";
import { DateInput } from "@/components/date-input";

/** היום לפי שעון ישראל, בדפדפן (השרת מחשב לפי שעון מסד הנתונים) */
export function todayIL(): string {
  return israelYmd();
}

export function DocDatePicker({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const today = todayIL();
  const prev = previousMonth(today);
  const current = value || today;
  const problem = docDateProblem(today, current);
  return (
    <div className="grid gap-1 text-sm">
      <span>תאריך התעודה</span>
      <div className="flex flex-wrap items-center gap-2">
        <DateInput
          value={current}
          min={prev.from}
          max={today}
          onChange={(e) => onChange(e.target.value === today ? "" : e.target.value)}
          aria-describedby="doc-date-hint"
          className="h-11 rounded-lg border border-line bg-card px-2"
        />
        {current !== today ? (
          <button type="button" className="h-11 rounded-lg border border-line px-3 text-sm hover:bg-paper" onClick={() => onChange("")}>
            היום
          </button>
        ) : (
          <button type="button" className="h-11 rounded-lg border border-line px-3 text-sm hover:bg-paper" onClick={() => onChange(prev.to)}>
            סוף {prev.name}
          </button>
        )}
      </div>
      <p id="doc-date-hint" className={`text-xs ${problem ? "font-semibold text-[#b42318]" : "text-muted"}`}>
        {problem || (current === today ? "היום. אפשר להקדים לחודש הקודם בלבד." : `תאריך מוקדם: ${heDay(current)}. מספר התעודה לא משתנה.`)}
      </p>
    </div>
  );
}

export function DocDateEditor({
  id,
  docDate,
  changedBy,
  changedAt,
  block,
  onSaved,
}: {
  id: string;
  docDate: string;
  changedBy: string;
  changedAt: string;
  block: string;
  onSaved: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  // null = לא נגעו; "" = היום; אחרת התאריך שנבחר
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    const picked = value ?? docDate;
    const next = picked || todayIL();
    setBusy(true);
    setError("");
    const res = await setDeliveryDate({ data: { id, date: next } });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setEditing(false);
    onSaved(`תאריך המסמך עודכן ל־${heDay(res.data.docDate)}`);
  }

  return (
    <div className="grid gap-2 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <CalendarClock className="size-4 text-muted" aria-hidden />
        <span className="font-semibold">{heDay(docDate)}</span>
        {changedBy ? (
          <span className="text-xs text-muted">
            נקבע ע״י {changedBy}
            {changedAt ? ` · ${heDateTime(changedAt)}` : ""}
          </span>
        ) : null}
      </p>
      {editing ? (
        <>
          <DocDatePicker value={value ?? (docDate === todayIL() ? "" : docDate)} onChange={setValue} />
          {error ? (
            <p className="text-sm text-[#b42318]" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <BarButton disabled={busy} onClick={() => void save()}>
              שמירת תאריך
            </BarButton>
            <BarButton tone="ghost" onClick={() => {
                setEditing(false);
                setValue(null);
                setError("");
              }}>
              ביטול
            </BarButton>
          </div>
        </>
      ) : block ? (
        <p className="text-xs text-muted">{block}</p>
      ) : (
        <div>
          <button type="button" className="h-10 rounded-lg border border-line px-3 text-sm hover:bg-paper" onClick={() => setEditing(true)}>
            שינוי תאריך המסמך
          </button>
        </div>
      )}
    </div>
  );
}
