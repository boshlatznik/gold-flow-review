/**
 * לחיצה מחוץ לחלון (על הרקע הכהה מאחוריו) = סגירה — בכל חלונות המערכת, בלי לגעת בכל חלון:
 * הרקע הוא האלמנט "fixed inset-0" של החלון; הלחיצה צריכה להתחיל ולהיגמר עליו (גרירה מתוך החלון החוצה — לא סוגרת).
 * הסגירה = לחיצה על כפתור הסגירה של החלון עצמו (X "סגירה", "סגור", "ביטול", "חזרה"), כך שכל חלון נסגר בדרך שלו
 * (כולל מה שקורה בסגירה). כפתור כבוי (באמצע הדפסה / שמירה) — לא נסגר. אין כפתור כזה — לא קורה כלום.
 */
const CLOSE_LABELS = ["סגירה", "close", "Close", "बंद करें", "ปิด"];
const CLOSE_TEXTS = [["סגור", "סגירה", "close", "Close", "बंद करें", "ปิด"], ["ביטול", "Cancel", "cancel", "रद्द करें", "ยกเลิก"], ["חזרה"]];

function isBackdrop(el: Element | null): el is HTMLElement {
  return el instanceof HTMLElement && el.classList.contains("fixed") && el.classList.contains("inset-0");
}

/** כפתור הסגירה של החלון שעל הרקע (הקרוב לרקע — לא של חלון פנימי), או null */
export function closeControl(backdrop: HTMLElement): HTMLElement | null {
  const buttons = [...backdrop.querySelectorAll<HTMLElement>("button, a[role='button']")].filter(
    // חלון בתוך חלון: רק הכפתורים של החלון הזה
    (b) => b.closest(".fixed.inset-0") === backdrop && !(b as HTMLButtonElement).disabled,
  );
  const byLabel = buttons.find((b) => CLOSE_LABELS.includes((b.getAttribute("aria-label") ?? "").trim()));
  if (byLabel) return byLabel;
  for (const group of CLOSE_TEXTS) {
    const hit = buttons.find((b) => group.includes((b.textContent ?? "").trim()));
    if (hit) return hit;
  }
  return null;
}

export function installBackdropClose(doc: Document = document): () => void {
  let downOn: EventTarget | null = null;
  const down = (e: PointerEvent) => {
    downOn = e.target;
  };
  const click = (e: MouseEvent) => {
    const target = e.target as Element | null;
    const started = downOn;
    downOn = null;
    if (!isBackdrop(target) || started !== target) return;
    closeControl(target)?.click();
  };
  doc.addEventListener("pointerdown", down, true);
  doc.addEventListener("click", click);
  return () => {
    doc.removeEventListener("pointerdown", down, true);
    doc.removeEventListener("click", click);
  };
}
