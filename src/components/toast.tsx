/**
 * הודעת אישור קצרה (משתמש, 20.10.2026: "לחיצה על כל אחד מכפתורי למטה — תקפיץ אישור לפעולה, לתצוגה בלבד, למשך זמן קצר").
 * showToast מכל מקום; ToastHost במבנה האפליקציה (_app) מציג אותה מעל פס הכפתורים, כך שהיא נשארת גם במעבר למסך אחר
 * (פתיחת הזמנה → פתיחת פקע). בלי כפתורים ובלי סגירה — נעלמת לבד. לא מודפסת.
 */
import { useEffect, useState } from "react";

const EVENT = "gf-toast";
/** כמה זמן ההודעה מוצגת */
export const TOAST_MS = 2600;

export type ToastTone = "ok" | "error";

export function showToast(text: string, tone: ToastTone = "ok") {
  if (typeof window === "undefined" || !text) return;
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { text, tone, at: Date.now() } }));
}

export function ToastHost() {
  const [toast, setToast] = useState<{ text: string; tone: ToastTone; at: number } | null>(null);
  useEffect(() => {
    const on = (e: Event) => setToast((e as CustomEvent<{ text: string; tone: ToastTone; at: number }>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => window.clearTimeout(t);
  }, [toast]);
  if (!toast) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-toast={toast.tone}
      className={`no-print pointer-events-none fixed inset-x-0 bottom-24 z-50 mx-auto w-fit max-w-[calc(100vw-2rem)] rounded-lg px-4 py-2 text-center text-sm font-semibold shadow-lg ${toast.tone === "ok" ? "bg-header text-card" : "bg-late-ink text-card"}`}
    >
      {toast.tone === "ok" ? "✓ " : ""}
      {toast.text}
    </div>
  );
}
