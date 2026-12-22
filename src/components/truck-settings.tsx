/**
 * ניהול → משאית: הגדרות החישוב (בעלים 17.11: "כל ההגדרות צריכות להיות באיזור של הגדרות המפעל, תחת טאב משותף - משאית").
 * שעת היציאה כאן היא ברירת המחדל; ליום מסוים משנים אותה בסידור, והיום עצמו לא מתחיל לפני עכשיו.
 */
import { useEffect, useState } from "react";
import { dayPlanView, saveTruckSettings, type TruckSettings } from "@/lib/mes/api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { clockInput, fromClockInput } from "@/lib/mes/rules/receiving-hours";
import { TimeInput } from "@/components/date-input";

const INPUT = "h-11 rounded-lg border border-line bg-card px-3 text-sm";

export function TruckSettingsForm() {
  const [value, setValue] = useState<TruckSettings | null>(null);
  const [form, setForm] = useState({ depot: "", startMinute: 450, endMinute: 1020, unloadMinutes: 20, extraNoteMinutes: 5, officePhone: "" });
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void dayPlanView({ data: { day: israelYmd() } }).then((r) => {
      if (!r.ok) return setError(r.error);
      const s = r.data.settings;
      setValue(s);
      setForm({ depot: s.depotAddress, startMinute: s.startMinute, endMinute: s.endMinute, unloadMinutes: s.unloadMinutes, extraNoteMinutes: s.extraNoteMinutes, officePhone: s.officePhone });
    });
  }, []);
  const set = (p: Partial<typeof form>) => {
    setSaved(false);
    setForm((f) => ({ ...f, ...p }));
  };
  return (
    <section className="grid gap-4 rounded-2xl border border-line bg-card p-4 sm:p-5" aria-label="הגדרות החישוב">
      <div>
        <h3 className="text-lg font-bold text-title">הגדרות הסידור</h3>
        <p className="text-sm text-muted">ברירות המחדל לכל המשאיות. שעת יציאה של יום מסוים משנים במסך סידור משלוחים, והיום לא מתחיל לפני השעה עכשיו.</p>
      </div>
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
      {value === null && !error ? <p className="text-sm text-muted">טוען…</p> : null}
      {value ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-semibold sm:col-span-2">
              כתובת המפעל, או מיקום מהמפה
              <input className={INPUT} value={form.depot} onChange={(e) => set({ depot: e.target.value })} />
              {value.depotLat === null ? <span className="text-xs font-normal text-late-ink">בלי כתובת מפעל אין חישוב מסלול</span> : null}
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              יציאה מהמפעל (ברירת מחדל)
              <TimeInput className={INPUT} value={clockInput(form.startMinute)} onChange={(e) => e.target.value && set({ startMinute: fromClockInput(e.target.value) })} />
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              חזרה עד
              <TimeInput className={INPUT} value={clockInput(form.endMinute)} onChange={(e) => e.target.value && set({ endMinute: fromClockInput(e.target.value) })} />
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              פריקה בתחנה, בדקות
              <input type="number" min={0} className={INPUT} value={form.unloadMinutes} onChange={(e) => set({ unloadMinutes: Number(e.target.value) || 0 })} />
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              תוספת לכל תעודה נוספת, בדקות
              <input type="number" min={0} className={INPUT} value={form.extraNoteMinutes} onChange={(e) => set({ extraNoteMinutes: Number(e.target.value) || 0 })} />
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              טלפון המשרד לנהגים ("צריך עזרה?" באפליקציה)
              <input type="tel" dir="ltr" className={INPUT} value={form.officePhone} onChange={(e) => set({ officePhone: e.target.value })} placeholder="08-1234567" />
            </label>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="h-11 rounded-lg bg-action px-5 text-sm font-bold text-action-on hover:bg-action-deep"
              onClick={async () => {
                setError("");
                const r = await saveTruckSettings({ data: form });
                if (!r.ok) return setError(r.error);
                setSaved(true);
              }}
            >
              שמירה
            </button>
            {saved ? <span className="text-sm font-semibold text-ok-ink">נשמר</span> : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
