/**
 * לבדיקות: שערי מטבע בלי בנק ישראל — לקובץ ביד ולשידור דרך הסוכן (server/hash-send.server.ts poRates).
 * קובץ בלי .server: api.ts מייבא אותו גם מחוץ לפונקציות השרת (usePoRates), ושם קובץ שרת אסור.
 */
export type RateSource = (currencies: string[], date: string) => Promise<Record<string, number>>;

let override: RateSource | null = null;

export function setRateSource(fn: RateSource | null) {
  override = fn;
}

export function rateSource(): RateSource | null {
  return override;
}
