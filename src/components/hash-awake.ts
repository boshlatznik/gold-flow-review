/**
 * דוחות חשבשבת: כל עוד הדף מוצג, הסוכן בשרת נשאר ער (בעלים 1.11: "גרוע ממש. חייב להשתפר" על דוח שחיכה 27 שניות).
 * בלי זה, אחרי שתי דקות של קריאה הסוכן חוזר להמתנה הארוכה, והבקשה הבאה צריכה להעיר אותו בפעמון.
 * פנייה אחת בדקה, ומיד כשחוזרים לדף (טלפון שנפתח, לשונית שחזרו אליה). בלי Neon: רק האסימון מ־hashInfo והזיכרון הזמני.
 */
import { useEffect } from "react";

const PING_MS = 60_000;

export function useHashAwake(token: string | null | undefined) {
  useEffect(() => {
    if (!token) return;
    const ping = () => {
      if (document.visibilityState !== "visible") return;
      void fetch("/api/hash-query/awake", { method: "POST", body: JSON.stringify({ token }), keepalive: true }).catch(() => {});
    };
    const timer = window.setInterval(ping, PING_MS);
    document.addEventListener("visibilitychange", ping);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", ping);
    };
  }, [token]);
}
