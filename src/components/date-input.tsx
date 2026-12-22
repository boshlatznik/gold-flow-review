/**
 * שדות תאריך ושעה שתמיד בפורמט של המפעל (הבעלים 16.12.2026: "בישראל קוראים תאריך יום/חודש/שנה"), לא לפי הדפדפן.
 *
 * <input type="date"> / type="time" מציגים לפי השפה והאזור של הדפדפן: Chrome באנגלית הציג 12/16/2026 ו־02:30 PM במסכי GOLD FLOW.
 * כאן השדה הוא טקסט: מציג ומקבל את פורמט המפעל (rules/dates.ts getDateFormat, ישראל DD/MM/YYYY), ושעה תמיד 24 שעות (HH:MM).
 * • DateInput: הערך נשאר YYYY-MM-DD (כמו השדה הרגיל, כך שקוד המסך והשרת לא משתנים). מקבל 16/12/2026, 16.12.26, 16122026 וגם 2026-12-16.
 *   כפתור לוח שנה פותח את בוחר התאריכים של הדפדפן (showPicker) — טבלת ימים, בלי סדר טקסט שאפשר לבלבל.
 * • TimeInput: הערך HH:MM. מקבל 8:30, 0830, 08.30.
 * onChange מקבל { target: { value } } כמו אירוע של שדה רגיל, כדי שהחלפה במסך תהיה רק שם הרכיב. ערך שעוד לא שלם לא נשלח; ביציאה מהשדה
 * טקסט לא תקין חוזר לערך האחרון.
 */
import { CalendarDays } from "lucide-react";
import { useEffect, useRef, useState, type InputHTMLAttributes } from "react";
import { useT } from "@/lib/i18n";
import { datePattern, getDateFormat, parseShownDate, parseTime24, ymdShown } from "@/lib/mes/rules/dates";

export type FieldChange = { target: { value: string }; currentTarget: { value: string } };
type Base = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "defaultValue" | "onChange" | "step"> & {
  value: string | null | undefined;
  onChange?: (e: FieldChange) => void;
  step?: number | string;
  /** נפתח עם לוח השנה (חלון תאריך האספקה שנפתח מלחיצה על התאריך) */
  autoOpen?: boolean;
};

const change = (value: string): FieldChange => ({ target: { value }, currentTarget: { value } });

/** רוחב מהמחלקה עובר לעטיפה (w-36, w-full, min-w-0, flex-1...), והשדה ממלא אותה */
const WIDTH = /^(?:[a-z]+:)?(?:w-|min-w-|max-w-|flex-1$|grow$|shrink-0$|basis-)/;
function splitWidth(className: string | undefined): { wrap: string; field: string } {
  const all = (className ?? "").split(/\s+/).filter(Boolean);
  return { wrap: all.filter((c) => WIDTH.test(c)).join(" "), field: all.filter((c) => !WIDTH.test(c)).join(" ") };
}

/** תאריך בפורמט המפעל. value / onChange ב־YYYY-MM-DD */
export function DateInput({ value, onChange, onBlur, className, min, max, disabled, readOnly, step: _step, autoOpen, ...rest }: Base) {
  const { t } = useT();
  const ymd = value ?? "";
  const format = getDateFormat();
  const [text, setText] = useState(() => ymdShown(ymd, format));
  const picker = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLInputElement>(null);
  // ערך שהשתנה מבחוץ (בוחר, איפוס טופס, פורמט שנטען): מציגים אותו, אלא אם מה שמוקלד כבר אומר את אותו יום
  useEffect(() => {
    setText((cur) => (parseShownDate(cur, format) === ymd && cur.trim() !== "" ? cur : ymdShown(ymd, format)));
  }, [ymd, format]);
  const { wrap, field } = splitWidth(className);
  function typed(raw: string) {
    setText(raw);
    // שנה בשתי ספרות (16/12/26) נשלחת ביציאה מהשדה: באמצע הקלדה של 2026 היא עוד לא השנה
    const next = /\d{4}/.test(raw) ? parseShownDate(raw, format) : "";
    if (raw.trim() === "") onChange?.(change(""));
    else if (next && next !== ymd) onChange?.(change(next));
  }
  useEffect(() => {
    if (!autoOpen) return;
    box.current?.focus();
    // הלחיצה שפתחה את החלון עוד בתוקף; דפדפן שלא מאפשר — השדה כבר בפוקוס
    try {
      picker.current?.showPicker();
    } catch {
      /* ignore */
    }
  }, [autoOpen]);
  function openPicker() {
    const el = picker.current;
    if (!el || disabled || readOnly) return;
    try {
      el.showPicker();
    } catch {
      el.focus();
      el.click();
    }
  }
  return (
    <span className={`relative inline-flex min-w-0 align-middle ${wrap || "w-auto"}`}>
      <input
        {...rest}
        ref={box}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        dir="ltr"
        placeholder={rest.placeholder ?? datePattern(format)}
        className={`${field} w-full min-w-[8.5rem] pe-10 text-start tabular-nums`}
        value={text}
        disabled={disabled}
        readOnly={readOnly}
        data-date-input=""
        onChange={(e) => typed(e.target.value)}
        onBlur={(e) => {
          const next = parseShownDate(text, format);
          if (next) {
            setText(ymdShown(next, format));
            if (next !== ymd) onChange?.(change(next));
          } else if (text.trim() !== "") setText(ymdShown(ymd, format));
          onBlur?.(e);
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        disabled={disabled || readOnly}
        onClick={openPicker}
        aria-label={t("date.pick")}
        title={t("date.pick")}
        className="absolute inset-y-0 end-0 inline-flex w-10 items-center justify-center text-muted disabled:opacity-40"
      >
        <CalendarDays className="size-4" aria-hidden />
      </button>
      <input
        ref={picker}
        type="date"
        tabIndex={-1}
        aria-hidden
        className="pointer-events-none absolute bottom-0 end-0 h-0 w-0 opacity-0"
        value={ymd}
        min={min}
        max={max}
        onChange={(e) => {
          setText(ymdShown(e.target.value, format));
          onChange?.(change(e.target.value));
        }}
      />
    </span>
  );
}

/** שעה, תמיד 24 שעות. value / onChange ב־HH:MM */
export function TimeInput({ value, onChange, onBlur, className, step: _step, min: _min, max: _max, autoOpen: _autoOpen, ...rest }: Base) {
  const hhmm = value ?? "";
  const [text, setText] = useState(hhmm);
  useEffect(() => {
    setText((cur) => (parseTime24(cur) === hhmm && cur.trim() !== "" ? cur : hhmm));
  }, [hhmm]);
  return (
    <input
      {...rest}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      dir="ltr"
      maxLength={5}
      placeholder={rest.placeholder ?? "HH:MM"}
      className={`${className ?? ""} min-w-[4.5rem] text-start tabular-nums`}
      value={text}
      data-time-input=""
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        const next = parseTime24(raw);
        // "8" או "830" באמצע הקלדה הם כבר שעה חוקית — נשלחים רק כשהשעה שלמה (08:30 / 8:30 / 0830) או ביציאה
        if (raw.trim() === "") onChange?.(change(""));
        else if (next && /^(\d{1,2}[:.]\d{2}|\d{4})$/.test(raw.trim()) && next !== hhmm) onChange?.(change(next));
      }}
      onBlur={(e) => {
        const next = parseTime24(text);
        if (next) {
          setText(next);
          if (next !== hhmm) onChange?.(change(next));
        } else if (text.trim() !== "") setText(hhmm);
        onBlur?.(e);
      }}
    />
  );
}
