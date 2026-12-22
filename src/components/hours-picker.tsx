/**
 * שעות קבלה בשעון (בעלים 4.11: "עדיף לבחור בשעון"): ימים, משעה, עד שעה. נשמר אותו טקסט שמודפס בתעודה.
 * טקסט ישן שלא נקרא נשאר כמו שהוא ומסומן, עד שמישהו בוחר שעות במקומו.
 */
import { useEffect, useRef, useState } from "react";
import { DAY_LETTERS, clockInput, formatHours, fromClockInput, readHours, type HoursWindow } from "@/lib/mes/rules/receiving-hours";
import { TimeInput } from "@/components/date-input";

const DAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const NEW_WINDOW: HoursWindow = { days: [0, 1, 2, 3, 4], from: 7 * 60, to: 14 * 60 };
const TIME = "h-11 rounded-lg border border-line bg-card px-2 text-sm";

export function HoursPicker({ value, onChange, name = "שעות קבלה" }: { value: string; onChange: (text: string) => void; name?: string }) {
  const read = readHours(value);
  const [rows, setRows] = useState<HoursWindow[]>(read.ok ? read.windows : []);
  const emitted = useRef(value);
  useEffect(() => {
    if (value === emitted.current) return;
    emitted.current = value;
    const next = readHours(value);
    setRows(next.ok ? next.windows : []);
  }, [value]);
  const change = (next: HoursWindow[]) => {
    setRows(next);
    const text = formatHours(next.filter((w) => w.from < w.to));
    emitted.current = text;
    onChange(text);
  };
  const patch = (i: number, p: Partial<HoursWindow>) => change(rows.map((w, n) => (n === i ? { ...w, ...p } : w)));
  const unread = !read.ok && rows.length === 0;
  return (
    <div className="grid gap-2" role="group" aria-label={name}>
      {unread ? (
        <p className="rounded-lg bg-soft p-2 text-sm" data-testid="hours-unread">
          <b>לא הצלחנו לקרוא את השעות:</b> <bdi>{value}</bdi>. הן נשארות כך עד שבוחרים ימים ושעות.
        </p>
      ) : null}
      {rows.map((w, i) => (
        <div key={i} className="grid gap-2 rounded-lg border border-line p-2">
          <div className="flex flex-wrap gap-1">
            {DAY_LETTERS.map((letter, d) => (
              <button
                key={letter}
                type="button"
                aria-pressed={w.days.includes(d)}
                aria-label={DAY_NAMES[d]}
                className={`h-11 w-11 rounded-lg border border-line text-sm font-semibold ${w.days.includes(d) ? "bg-action text-action-on" : "bg-card"}`}
                onClick={() => patch(i, { days: w.days.includes(d) ? w.days.filter((x) => x !== d) : [...w.days, d].sort((a, b) => a - b) })}
              >
                {letter}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>משעה</span>
            <TimeInput step={300} className={TIME} aria-label={`משעה, חלון ${i + 1}`} value={clockInput(w.from)} onChange={(e) => e.target.value && patch(i, { from: fromClockInput(e.target.value) })} />
            <span>עד</span>
            <TimeInput step={300} className={TIME} aria-label={`עד שעה, חלון ${i + 1}`} value={clockInput(w.to)} onChange={(e) => e.target.value && patch(i, { to: fromClockInput(e.target.value) })} />
            <button type="button" className="min-h-11 px-1 font-semibold text-late-ink" onClick={() => change(rows.filter((_, n) => n !== i))}>
              הסרה
            </button>
          </div>
          {w.days.length === 0 ? <p className="text-xs text-muted">בלי ימים מסומנים: כל יום.</p> : null}
          {w.from >= w.to ? <p className="text-xs font-semibold text-late-ink" role="alert">שעת הסיום צריכה להיות אחרי שעת ההתחלה. החלון הזה לא יישמר.</p> : null}
        </div>
      ))}
      <button type="button" className="min-h-11 justify-self-start text-sm font-semibold text-action-ink" onClick={() => change([...rows, NEW_WINDOW])}>
        {rows.length === 0 ? "+ בחירת שעות" : "+ עוד חלון שעות"}
      </button>
    </div>
  );
}
