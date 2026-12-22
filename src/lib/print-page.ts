/**
 * דף A4 בלי שוליים לכל מסמך שמודפס מהדפדפן (תעודת משלוח, C.O.C, אישור הזמנה).
 * העותקים יושבים במיכל ממוקם (absolute), ושם `page: a4-sheet` לא חל — בלי כלל @page כללי הדפדפן מדפיס עם שוליו:
 * הכותרת והתחתית שלו (תאריך, כתובת, "1/2"), והדף נדחף לצד. הכלל מוזרק רק כשמדפיסים ומוסר אחרי.
 * מוזרק גם לפני window.print (הכפתורים) וגם ב־beforeprint (Ctrl+P מהתפריט).
 */
import { useEffect } from "react";

const ID = "a4-page-style";
export const A4_PAGE_CSS = "@page { size: A4; margin: 0; }";

/** מוסיף את כלל הדף; מחזיר פונקציה שמסירה אותו */
export function addA4Page(): () => void {
  if (typeof document === "undefined") return () => {};
  const existing = document.getElementById(ID);
  if (existing) return () => {};
  const style = document.createElement("style");
  style.id = ID;
  style.textContent = A4_PAGE_CSS;
  document.head.appendChild(style);
  return () => style.remove();
}

/** Ctrl+P / תפריט הדפדפן במסך שמדפיס דפי A4: אותו כלל, רק למשך ההדפסה */
export function useA4Print(): void {
  useEffect(() => {
    let remove = () => {};
    const before = () => {
      remove();
      remove = addA4Page();
    };
    const after = () => {
      remove();
      remove = () => {};
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
      after();
    };
  }, []);
}
