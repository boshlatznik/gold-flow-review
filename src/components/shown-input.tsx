import { useLayoutEffect, useRef, useState, type InputHTMLAttributes } from "react";

/** שדה מספר: בזמן העריכה הערך המלא, ובלי פוקוס מה שמוצג (מחיר ליחידה — 3 ספרות, unitPriceShown). הערך עצמו לא משתנה בלי הקלדה */
export function ShownInput({ value, shown, onValue, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & { value: string; shown: string; onValue: (value: string) => void }) {
  const [editing, setEditing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // הטקסט מתחלף בכניסה לשדה, והבחירה של הדפדפן אובדת. בלי זה הקלדה הייתה מתווספת לערך במקום להחליף אותו (12.5 ואז 2 = 12.52)
  useLayoutEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);
  return <input {...rest} ref={input} inputMode="decimal" value={editing ? value : shown} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} onChange={(e) => onValue(e.target.value)} />;
}
