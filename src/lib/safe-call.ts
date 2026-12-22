/**
 * קריאה לפעולת שרת שלא נופלת על תשובה חסרה (Sentry G, H: "Cannot read properties of undefined (reading 'ok')" בכפתור הארוחות וב"התזכורות שלי").
 * פעולת שרת יכולה להחזיר undefined (גרסה ישנה מול חדשה, תשובה שנקטעה), לזרוק (רשת, Unauthorized, 5xx), או להחזיר { ok: false }. כל אלה הופכים
 * לתשובה אחת עם `ok: false` — המסך מראה הודעה ניטרלית (או כלום) ולא נשבר. כל כשל נרשם פעם אחת כ־breadcrumb ל־Sentry (בלי לשלוח תקלה).
 * לא מבלעת: "ok: false" עם הודעה אמיתית מהשרת עוברת כמו שהיא.
 */
import { isUnauthorized } from "@/lib/auth/unauthorized";

export type Reply<T> = { ok: true; data: T } | { ok: false; error: string };
/** למה הקריאה לא הצליחה. "server" — השרת ענה ב־ok:false עם הודעה; האחרים — לא הגיעה תשובה שאפשר לקרוא */
export type FailReason = "server" | "empty" | "network" | "unauthorized";
export type SafeReply<T> = { ok: true; data: T } | { ok: false; error: string; reason: FailReason };

export type SafeCallOptions = { label?: string; breadcrumb?: (label: string, reason: FailReason) => void };

const defaultBreadcrumb = (label: string, reason: FailReason) => {
  if (typeof window === "undefined") return;
  void import("@/lib/error-report/browser").then((m) => m.recordBreadcrumb("server-fn", `${label}: ${reason}`)).catch(() => {});
};

export async function safeCall<T>(call: () => Promise<Reply<T> | undefined | null>, opts: SafeCallOptions = {}): Promise<SafeReply<T>> {
  const label = opts.label ?? "call";
  const note = opts.breadcrumb ?? defaultBreadcrumb;
  let res: Reply<T> | undefined | null;
  try {
    res = await call();
  } catch (error) {
    const reason: FailReason = isUnauthorized(error) ? "unauthorized" : "network";
    note(label, reason);
    return { ok: false, error: "", reason };
  }
  if (!res || typeof res !== "object" || typeof (res as { ok?: unknown }).ok !== "boolean") {
    note(label, "empty");
    return { ok: false, error: "", reason: "empty" };
  }
  if (res.ok) return res;
  return { ok: false, error: typeof res.error === "string" ? res.error : "", reason: "server" };
}
