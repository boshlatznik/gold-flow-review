/** לחיצה מחוץ לחלון = סגירה, בכל המערכת (מותקן פעם אחת בשורש) — ראו lib/backdrop-close */
import { useEffect } from "react";
import { installBackdropClose } from "@/lib/backdrop-close";

export function BackdropClose() {
  useEffect(() => installBackdropClose(), []);
  return null;
}
