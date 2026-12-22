/**
 * שינוי ניתוב לפקע שכבר ברצפה: רק קדימה.
 * התחנות שהפקע כבר עברה, והתחנה שהיא נמצאת בה עכשיו, נעולות. משנים רק את מה שאחריהן.
 * פקע שממתינה למשלוח (או שכל התחנות שלה עברו, או שנסגרה) — הניתוב נעול כולו.
 *
 * לא עושה: לא שומר (release.ts → saveRoute) ולא מזיז פקע בין תחנות (station.ts).
 */

export type RouteLock = {
  /** התחנות הנעולות, לפי הסדר: מה שעבר ועד התחנה הנוכחית כולל */
  fixed: string[];
  /** הניתוב נעול כולו */
  frozen: boolean;
  /** הסבר למשתמש כשיש נעילה */
  why: string;
};

export function routeLock(status: string, steps: { seq: number; centerId: string; status: string }[], activeStarted = true): RouteLock {
  if (status === "draft" || steps.length === 0) return { fixed: [], frozen: false, why: "" };
  if (status === "done" || status === "cancelled") return { fixed: steps.map((s) => s.centerId), frozen: true, why: "הפקע סגורה. אי אפשר לשנות לה ניתוב" };
  const sorted = [...steps].sort((a, b) => a.seq - b.seq);
  const at = sorted.findIndex((s) => s.status === "active");
  if (at < 0) {
    const passed = sorted.some((s) => s.status === "done");
    return passed
      ? { fixed: sorted.map((s) => s.centerId), frozen: true, why: "כל התחנות של הפקע כבר עברו. אי אפשר לשנות לה ניתוב" }
      : { fixed: [], frozen: false, why: "" };
  }
  // התחנה הנוכחית נעולה רק אם כבר עבדו בה. אחרת אפשר להחליף גם אותה (והתחנה הראשונה שאחרי הנעולות נהיית הנוכחית)
  const fixed = sorted.slice(0, activeStarted ? at + 1 : at).map((s) => s.centerId);
  if (sorted[at]!.centerId === "ship") {
    return { fixed, frozen: true, why: "הפקע ממתינה למשלוח: כל התחנות כבר עברו. אי אפשר לשנות לה ניתוב" };
  }
  return {
    fixed,
    frozen: false,
    why: fixed.length ? (activeStarted ? "התחנות שהפקע כבר עברה, והתחנה שעובדים בה עכשיו, נעולות. משנים רק את מה שאחריהן" : "התחנות שהפקע כבר עברה נעולות. משנים רק את מה שאחריהן") : "",
  };
}

/** הניתוב החדש שומר את התחנות הנעולות, באותו סדר ובראש הניתוב */
export function keepsFixed(centers: string[], fixed: string[]): boolean {
  return fixed.every((id, i) => centers[i] === id);
}
