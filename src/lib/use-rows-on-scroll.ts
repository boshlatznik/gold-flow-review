import { useEffect, useRef, useState } from "react";

/**
 * רשימה ארוכה בדף: מציירים את ההתחלה, ועוד כשמתקרבים לסוף. 4,186 הזמנות היו 54,000 רכיבים בדף: מסך שנפתח בשניות ולחיצה שנתקעת.
 * נראה אותו דבר: אין כפתור "עוד", המניין נשאר הכל, וחיפוש הדפדפן (Ctrl+F) מצייר את כל השורות כדי למצוא גם בהן.
 * `end` הולך על אלמנט אחרי הטבלה. `reset` משתנה כשהרשימה מתחלפת (שנה אחרת) — חוזרים להתחלה.
 */
export function useRowsOnScroll(total: number, reset: unknown, step = 200) {
  const [shown, setShown] = useState(step);
  const end = useRef<HTMLDivElement>(null);
  const more = shown < total;
  useEffect(() => setShown(step), [reset, step]);
  useEffect(() => {
    if (!more || !end.current) return;
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setShown((n) => n + step);
    }, { rootMargin: "1500px 0px" });
    seen.observe(end.current);
    return () => seen.disconnect();
  }, [more, shown, step]);
  useEffect(() => {
    if (!more) return;
    const onKey = (e: KeyboardEvent) => {
      // לפי המקש ולא לפי האות: במקלדת עברית e.key הוא "כ"
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyF") setShown(total);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [more, total]);
  return { shown, end };
}

/** הטקסט הארוך ביותר בעמודה: לשורה נסתרת שמחזיקה את רוחב העמודות, כדי ששורות שנוספות בגלילה לא יזיזו את הטבלה */
export function longest<T>(rows: T[], pick: (row: T) => string): string {
  let out = "";
  for (const row of rows) {
    const text = pick(row);
    if (text.length > out.length) out = text;
  }
  return out;
}
