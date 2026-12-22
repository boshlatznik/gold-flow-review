/**
 * The morning AI credit check (13.12.2026: xAI's credit ran out, the menu photo was refused with 403 and the owner heard only by mail, after the
 * fact). Once a meal day, before the menu photo usually arrives: the Gateway's balance (GET /v1/credits) and a one-token call to xAI
 * with the menu model. Low or
 * refused = one alert to the owner (alertTom: WhatsApp at once). Never a key or a token in a message or a log line.
 * For the tests: useAiCreditProbe.
 */
import { aiFetch, gatewayAnyKey, xaiAvailable } from "@/lib/mes/ai/client";
import { MENU_MODEL } from "@/modules/meals/server/vision.server";

export type CreditProbe = {
  /** the Gateway's balance in USD; null = no token; a string = why it could not be read */
  gateway: number | null | string;
  /** xAI: "ok", null = no key, or the refusal (status + start of the answer) */
  xai: "ok" | null | string;
};

/** below this many USD on the Gateway, the owner is told. MEALS_AI_CREDIT_MIN overrides */
export const creditMin = (): number => {
  const n = Number(process.env.MEALS_AI_CREDIT_MIN);
  return Number.isFinite(n) && n >= 0 ? n : 5;
};

/** where the owner tops up: the team's AI Gateway page on Vercel, and xAI's billing console */
export const GATEWAY_CREDIT_LINK = "https://vercel.com/4-0f71/~/ai";
export const XAI_BILLING_LINK = "https://console.x.ai/";

/** what is wrong, in Hebrew lines; [] = nothing to say */
export function creditTrouble(p: CreditProbe, min = creditMin()): string[] {
  const out: string[] = [];
  if (typeof p.gateway === "number" && p.gateway < min)
    out.push(`יתרת הקרדיט ב־Vercel AI Gateway נמוכה: $${p.gateway.toFixed(2)} (סף $${min}). להטענה: ${GATEWAY_CREDIT_LINK}`);
  if (typeof p.gateway === "string") out.push(`לא הצלחתי לקרוא את יתרת ה־AI Gateway: ${p.gateway}. ${GATEWAY_CREDIT_LINK}`);
  if (typeof p.xai === "string" && p.xai !== "ok") out.push(`xAI (Grok) מסרב לקריאות: ${p.xai}. להטענה: ${XAI_BILLING_LINK}`);
  // nothing configured at all (a new plant, the tests) is not news every morning: a photo then says "אין מפתח AI באתר" itself
  if (p.gateway === null && typeof p.xai === "string" && p.xai !== "ok") out.push("ואין מפתח Gateway לגיבוי: תמונת התפריט לא תיקרא עד שתהיה הטענה.");
  return out;
}

const clip = (t: string) => t.replace(/\s+/g, " ").slice(0, 160);

const real = async (fetcher: typeof fetch = fetch): Promise<CreditProbe> => {
  const key = gatewayAnyKey();
  let gateway: CreditProbe["gateway"] = null;
  if (key) {
    try {
      const res = await fetcher("https://ai-gateway.vercel.sh/v1/credits", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) gateway = `${res.status} ${clip(await res.text().catch(() => ""))}`.trim();
      else {
        const j = (await res.json()) as { balance?: unknown };
        const n = Number(j.balance);
        gateway = Number.isFinite(n) ? n : "תשובה בלי balance";
      }
    } catch (e) {
      gateway = clip(e instanceof Error ? e.message : String(e));
    }
  }
  let xai: CreditProbe["xai"] = null;
  if (xaiAvailable()) {
    try {
      const res = await aiFetch(
        { model: MENU_MODEL(), max_tokens: 1, messages: [{ role: "user", content: "ok" }] },
        { direct: true, fallbacks: [], fetcher, signal: AbortSignal.timeout(15_000) },
      );
      xai = res.ok ? "ok" : `${res.status} ${clip(await res.text().catch(() => ""))}`.trim();
    } catch (e) {
      xai = clip(e instanceof Error ? e.message : String(e));
    }
  }
  return { gateway, xai };
};

let forced: (() => Promise<CreditProbe>) | null = null;
/** for the tests: a fixed probe */
export function useAiCreditProbe(p: (() => Promise<CreditProbe>) | null) {
  forced = p;
}
export const probeAiCredit = (): Promise<CreditProbe> => (forced ? forced() : real());
