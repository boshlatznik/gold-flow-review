/**
 * ה־fetch של פעולות שרת בדפדפן (createStart serverFns.fetch): תשובת "גרסה ישנה" מהשרת (409 / x-gf-skew: 1, lib/skew.ts) הופכת לשגיאה
 * "Server function info not found" ולטעינה מחדש אחת לכל גרסה — ולא ל"תשובה" ריקה שהמסכים קוראים עליה r.ok. לעולם לא מחזיר undefined.
 * הטעינה מחדש נרשמת פעם אחת לכל מזהה גרסה (stale-chunk.ts), כך שגם כמה קריאות במקביל לא יוצרות לולאה.
 */
import { SKEW_HEADER, SERVER_FN_PATH } from "@/lib/skew";
import { reloadOnceForNewVersion } from "@/lib/stale-chunk";

export const SKEW_ERROR_MESSAGE = "Server function info not found";

const urlOf = (input: unknown): string => (typeof input === "string" ? input : input instanceof URL ? input.href : typeof (input as { url?: unknown })?.url === "string" ? (input as { url: string }).url : "");

export function isSkewResponse(res: { status: number; headers: { get(name: string): string | null } }): boolean {
  return res.headers.get(SKEW_HEADER) === "1" || res.status === 409;
}

export async function skewAwareFetch(input: RequestInfo | URL, init?: RequestInit, base: typeof fetch = (i, o) => fetch(i, o), onSkew: () => void = () => void reloadOnceForNewVersion("server-fn")): Promise<Response> {
  const res = await base(input, init);
  if (urlOf(input).includes(SERVER_FN_PATH) && isSkewResponse(res)) {
    onSkew();
    throw new Error(SKEW_ERROR_MESSAGE);
  }
  return res;
}
