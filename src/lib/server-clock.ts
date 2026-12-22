/**
 * שעון השרת בדפדפן (9.12.2026, תחנת KBA: שעון ה־PC היה 20 יום קדימה והמסך הראה "זמן פעולה 480:09:45", ו"ממתי בעבודה" נדחה כ"השעה בעתיד").
 * כל זמן שמוצג כמשך או נשלח לשרת נמדד לפי serverNow() = שעון ה־PC + הפרש שנאמד משדה Date של תשובת השרת.
 * ES2019, בלי תלות ב־React: בדיקות ב־server-clock.test.ts.
 */

/** הפרש מעל זה (באבסולוט) מציג אזהרה על שעון המחשב: 2 דקות */
export const SKEW_WARN_MS = 120_000;
/** רענון ההפרש: כל 5 דקות */
export const REFRESH_MS = 5 * 60_000;
/** משך פעולה מעל 24 שעות (או שלילי) מסומן ⚠ */
export const RUN_MAX_MS = 24 * 3_600_000;

let offset = 0;
const listeners = new Set<() => void>();

/** הפרש = שעון השרת פחות שעון הלקוח. Date של HTTP מדויק לשנייה: האמצע של השנייה, ו־RTT/2 לאורך הדרך */
export function estimateOffset(clientBefore: number, clientAfter: number, serverDateMs: number): number {
  const rtt = Math.max(0, clientAfter - clientBefore);
  return serverDateMs + 500 - (clientBefore + rtt / 2);
}

export function setOffset(ms: number): void {
  offset = Number.isFinite(ms) ? ms : 0;
  listeners.forEach((fn) => fn());
}

export function getOffset(): number {
  return offset;
}

/** הרגע לפי השרת, באלפיות שנייה. לפני המדידה הראשונה — שעון המחשב (הפרש 0) */
export function serverNow(): number {
  return Date.now() + offset;
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function skewWarn(offsetMs: number): boolean {
  return Math.abs(offsetMs) > SKEW_WARN_MS;
}

/** "20 ימים" / "3 שעות" / "7 דק׳" — לאזהרה; ללא סימן. יחידות במספרים בלבד (המסגרת מתורגמת ב־t()) */
export function skewParts(offsetMs: number): { n: number; unit: "d" | "h" | "m" } {
  const m = Math.round(Math.abs(offsetMs) / 60_000);
  if (m >= 1440) return { n: Math.round(m / 1440), unit: "d" };
  if (m >= 60) return { n: Math.round(m / 60), unit: "h" };
  return { n: Math.max(1, m), unit: "m" };
}

/** משך ריצה: h:mm:ss. odd = שלילי או מעל 24 שעות (סימון ⚠ במקום מספר גדול גולמי) */
export function runElapsed(startMs: number, nowMs: number): { text: string; odd: boolean } {
  const raw = nowMs - startMs;
  const odd = Number.isNaN(raw) || raw < 0 || raw > RUN_MAX_MS;
  const s = Math.max(0, Math.floor((Number.isNaN(raw) ? 0 : raw) / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  return { text: `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`, odd };
}

/** מדידה אחת מול השרת. נכשלה — ההפרש הקודם נשמר */
export async function syncServerClock(fetcher: typeof fetch = (i, o) => fetch(i, o), clock: () => number = Date.now): Promise<boolean> {
  try {
    const before = clock();
    const res = await fetcher("/api/version", { cache: "no-store", credentials: "omit" });
    const after = clock();
    const header = res.headers.get("date");
    const serverMs = header ? new Date(header).getTime() : NaN;
    if (!res.ok || Number.isNaN(serverMs)) return false;
    setOffset(estimateOffset(before, after, serverMs));
    return true;
  } catch {
    return false;
  }
}

let timer: number | undefined;
let users = 0;

/** מתחילים למדוד (פעם אחת לכל המסכים) ומרעננים כל REFRESH_MS. מחזיר פונקציית עצירה */
export function startServerClock(): () => void {
  users += 1;
  if (users === 1) {
    void syncServerClock();
    timer = window.setInterval(() => void syncServerClock(), REFRESH_MS);
  }
  return () => {
    users -= 1;
    if (users === 0 && timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    }
  };
}

/** לבדיקות */
export function resetServerClock(): void {
  offset = 0;
  listeners.clear();
}
