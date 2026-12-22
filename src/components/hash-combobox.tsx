/**
 * שדה עם השלמה אוטומטית (ARIA combobox) לדפי /hash: לקוח לפי שם או מפתח, פריט לפי שם או מק״ט (rules/hash-suggest.ts).
 * מקלדת: חצים, Enter, Escape; מגע ועכבר: הבחירה ב־click (mousedown לא מוריד את הפוקוס), כך שנגיעה לגלילת הרשימה לא בוחרת. דחייה של 200ms, עד 20 הצעות.
 * במובייל: מקלדת טקסט רגילה (type=text, inputMode=search, לא number), ו־autoComplete=off כדי שהדפדפן לא יכסה את הרשימה שלנו.
 */
import { useEffect, useId, useRef, useState } from "react";
import { useT } from "@/lib/i18n";
import { SUGGEST_DEBOUNCE_MS, SUGGEST_MAX, type Suggestion } from "@/lib/mes/rules/hash-suggest";

export function HashCombobox({
  label,
  value,
  onChange,
  suggest,
  onPick,
  placeholder,
  error,
  className = "",
  disabled,
  listVersion,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  /** ההצעות לטקסט (סינכרוני, מרשימה בזיכרון) */
  suggest: (query: string) => Suggestion[];
  onPick: (s: Suggestion) => void;
  placeholder?: string;
  /** הודעה מתחת לשדה (למשל "בחרו לקוח מהרשימה") */
  error?: string;
  className?: string;
  disabled?: boolean;
  /** משתנה כשהרשימה שההצעות באות ממנה נטענת / מתחלפת: טקסט שהוקלד לפני הטעינה מקבל הצעות */
  listVersion?: number | string;
}) {
  const { t } = useT();
  const uid = useId();
  const listId = `${uid}-list`;
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const typed = useRef(false);
  // דחייה: ההצעות מתעדכנות 200ms אחרי ההקלדה האחרונה, ולא בכל תו
  useEffect(() => {
    if (!typed.current) return;
    const timer = window.setTimeout(() => {
      const found = value.trim() ? suggest(value).slice(0, SUGGEST_MAX) : [];
      setOptions(found);
      setActive(-1);
      // הרשימה נטענה אחרי שהמשתמש עבר לשדה אחר: לא פותחים אותה מעל המסך
      setOpen(found.length > 0 && document.activeElement?.id === `${uid}-input`);
    }, SUGGEST_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // suggest משתנה בכל רינדור של ההורה; מה שקובע הוא הטקסט והרשימה (listVersion)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, listVersion]);
  const pick = (s: Suggestion) => {
    typed.current = false;
    setOpen(false);
    setOptions([]);
    onPick(s);
  };
  const optionId = (i: number) => `${uid}-opt-${i}`;
  return (
    <div className={`relative grid gap-1 text-xs text-muted ${className}`}>
      <label htmlFor={`${uid}-input`}>{label}</label>
      <input
        id={`${uid}-input`}
        type="text"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${uid}-err` : undefined}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          typed.current = true;
          onChange(e.target.value);
        }}
        onFocus={() => options.length && setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (!options.length) return;
            e.preventDefault();
            setOpen(true);
            setActive((cur) => (e.key === "ArrowDown" ? (cur + 1) % options.length : (cur - 1 + options.length) % options.length));
          } else if (e.key === "Enter" && open && active >= 0) {
            e.preventDefault();
            pick(options[active]!);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            setOpen(false);
          }
        }}
        className="h-11 rounded-lg border border-line bg-card px-3 text-sm text-title"
      />
      <ul id={listId} role="listbox" aria-label={label} hidden={!open} className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-auto rounded-lg border border-line bg-card shadow-lg">
        {options.map((s, i) => (
          <li
            key={s.id}
            id={optionId(i)}
            role="option"
            aria-selected={i === active}
            // mousedown לא מוריד את הפוקוס מהשדה, והבחירה ב־click: במגע, נגיעה לגלילת הרשימה לא בוחרת לקוח (pointerdown בחר ברגע הנגיעה)
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(s)}
            onPointerEnter={() => setActive(i)}
            className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm text-title ${i === active ? "bg-action-tint" : ""}`}
          >
            <span className="min-w-0 truncate">{s.label}</span>
            <bdi dir="ltr" className="shrink-0 text-xs text-muted">
              {s.sub}
            </bdi>
          </li>
        ))}
      </ul>
      <span role="status" aria-live="polite" className="sr-only">
        {open ? t("hash.cb.count", { n: options.length }) : ""}
      </span>
      {error ? (
        <p id={`${uid}-err`} role="alert" className="rounded-md bg-hold px-2 py-1 text-xs font-semibold text-hold-ink">
          {error}
        </p>
      ) : null}
    </div>
  );
}
