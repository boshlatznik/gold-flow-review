import { useEffect, useState, type InputHTMLAttributes } from "react";
import { decimalOr } from "@/lib/decimal-text";

/** מספר מהטקסט שהוקלד: ריק — 0, פסיק כמו נקודה, טקסט שאינו מספר — המספר הקודם */
const decimalOf = (text: string, prev = 0): number => decimalOr(text, prev);

/**
 * שדה מספר עשרוני (בעלים, 23.10: "לא ניתן להוסיף נקודה במספרים"). שדה שמחזיק מספר והופך כל הקשה למספר בולע את
 * הנקודה: "0." → 0, ו־"0.78" יוצא 78. כאן הטקסט שהוקלד נשאר כמו שהוא ("0.", "1.50", ריק) והמספר עולה ב־onValue;
 * ערך שהשתנה מבחוץ (המחירון נטען, הטופס אופס) — מוצג. blankZero: 0 מוצג כשדה ריק. onValue מקבל גם את הטקסט — לשדה
 * שבו ריק אומר משהו אחר מ־0 (מחיר ידני: ריק = לפי המחירון).
 */
export function DecimalInput({
  value,
  onValue,
  blankZero,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "inputMode"> & { value: number | null | undefined; onValue: (n: number, text: string) => void; blankZero?: boolean }) {
  const shown = value == null || (blankZero && !value) ? "" : String(value);
  const [text, setText] = useState(shown);
  useEffect(() => {
    // מה שהוקלד שווה לערך — נשאר כמו שהוקלד; אחרת הערך השתנה מבחוץ
    setText((cur) => (decimalOf(cur, value ?? 0) === (value ?? 0) ? cur : shown));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- לפי הערך בלבד
  }, [value]);
  return (
    <input
      {...rest}
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onValue(decimalOf(e.target.value, value ?? 0), e.target.value);
      }}
    />
  );
}
