/**
 * קודם ציור, אחר כך העבודה: מה שנלחץ כבר נראה על המסך כשמתחילה עבודה כבדה או חלון שעוצר את הדף.
 * בלי זה הלחיצה נמדדת כתקועה כל הזמן הזה (חלון ההדפסה: 6–25 שניות ב־Speed Insights של האתר החי, 2.11), והכפתור לא מגיב עד שהחלון נסגר.
 * לשונית ברקע או חלון ממוזער לא מציירים: לא מחכים להם יותר מ־200ms.
 */
export function afterPaint(): Promise<void> {
  return new Promise((done) => {
    if (document.visibilityState !== "visible") return void setTimeout(done, 0);
    const timer = setTimeout(done, 200);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      setTimeout(done, 0);
    });
  });
}

export function printAfterPaint(): void {
  void afterPaint().then(() => window.print());
}
