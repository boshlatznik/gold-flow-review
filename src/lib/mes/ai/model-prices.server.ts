/**
 * מחירי מודלים מ־Vercel AI Gateway, ועלות לקריאה (בעלים 22.11.2026: "מחירי מודלים מ־Vercel AI Gateway, בלי מספרים מומצאים").
 *
 * המקור: הקטלוג הציבורי של ה־Gateway, באותו בסיס כמו הקריאות עצמן (https://ai-gateway.vercel.sh/v1/models). לכל מודל: id, ו־pricing
 * בדולרים לטוקן, כמחרוזות ("0.00000125"): input, output, input_cache_read, ולפעמים מדרגות לפי אורך הקלט (input_tiers / output_tiers /
 * input_cache_read_tiers: [{ cost, min, max? }]). הקוד לא מכיל אף מחיר. מחיר שחסר, לא תקין או שהקטלוג לא ענה = לא ידוע (null),
 * לעולם לא אפס ולא ניחוש.
 *
 * הנחות שלא נבדקו מול תשובה חיה (השרת שבו נכתב הקוד לא הגיע ל־Gateway): (1) prompt_tokens כולל את מה שנקרא מהמטמון, כמו ב־OpenAI;
 * (2) המדרגה נבחרת לפי מספר טוקני הקלט של הבקשה, וחלה על כל הבקשה. אם אחת מהן שגויה — העלות במדרגות / במטמון מוטה, ולכן מדווחת
 * כ"הערכה". המטמון: בזיכרון, 24 שעות; כשל בקריאה לא זורק, ולא מנסים שוב לפני 10 דקות.
 *
 * לא משנה שום החלטה באיזה מודל משתמשים.
 */
import { gatewayToken } from "@/lib/mes/ai/client";
import type { TokenUsage } from "@/lib/mes/ai/usage";

const CATALOG_URL = "https://ai-gateway.vercel.sh/v1/models";
export const PRICE_TTL_MS = 24 * 60 * 60 * 1000;
const RETRY_AFTER_FAIL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

export type Tier = { min: number; max: number | null; cost: number };
export type ModelPrice = { input: number; output: number; cacheRead: number | null; inputTiers: Tier[]; outputTiers: Tier[]; cacheReadTiers: Tier[] };

/** מחרוזת / מספר חיובי או אפס (בקטלוג "0" הוא מחיר אמיתי — מודל חינמי); אחרת null */
const price = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};

function tiers(raw: unknown): Tier[] {
  if (!Array.isArray(raw)) return [];
  const out: Tier[] = [];
  for (const t of raw) {
    const o = (t ?? {}) as Record<string, unknown>;
    const cost = price(o.cost);
    const min = price(o.min) ?? 0;
    const open = o.max === undefined || o.max === null;
    const max = open ? null : price(o.max);
    if (cost !== null && (open || max !== null)) out.push({ min, max, cost });
  }
  return out.sort((a, b) => a.min - b.min);
}

/** הקטלוג כפי שהוא: { data: [...] } (בפורמט OpenAI), { models: [...] }, או מערך. ערך בלי id או בלי מחיר קלט / פלט — לא נכנס */
export function parseCatalog(body: unknown): Map<string, ModelPrice> {
  const out = new Map<string, ModelPrice>();
  const b = body as { data?: unknown; models?: unknown } | unknown[] | null;
  const list = Array.isArray(b) ? b : Array.isArray(b?.data) ? b.data : Array.isArray(b?.models) ? b.models : [];
  for (const entry of list) {
    const m = (entry ?? {}) as { id?: unknown; pricing?: Record<string, unknown> | null };
    const p = m.pricing;
    if (typeof m.id !== "string" || !m.id || !p) continue;
    const input = price(p.input);
    const output = price(p.output);
    if (input === null || output === null) continue;
    out.set(m.id, { input, output, cacheRead: price(p.input_cache_read), inputTiers: tiers(p.input_tiers), outputTiers: tiers(p.output_tiers), cacheReadTiers: tiers(p.input_cache_read_tiers) });
  }
  return out;
}

const tierPrice = (flat: number, list: Tier[], promptTokens: number): number => list.find((t) => promptTokens >= t.min && (t.max === null || promptTokens < t.max))?.cost ?? flat;

/** עלות בדולרים: קלט שלא ממטמון במחיר הקלט, קלט ממטמון במחיר המטמון (אם יש; אחרת במחיר הקלט), ופלט במחיר הפלט */
export function costFromPrice(p: ModelPrice, usage: TokenUsage): number {
  const input = tierPrice(p.input, p.inputTiers, usage.prompt);
  const output = tierPrice(p.output, p.outputTiers, usage.prompt);
  const cacheRead = p.cacheRead === null ? input : tierPrice(p.cacheRead, p.cacheReadTiers, usage.prompt);
  const fresh = Math.max(0, usage.prompt - usage.cached);
  return fresh * input + usage.cached * cacheRead + usage.completion * output;
}

let cache: { at: number; prices: Map<string, ModelPrice> } | null = null;
let failedAt = 0;
let fetcherOverride: typeof fetch | null = null;
let clock: () => number = Date.now;

/** לבדיקות: קטלוג מדומה ושעון */
export function setPriceSource(source: { fetcher?: typeof fetch | null; now?: (() => number) | null } = {}) {
  fetcherOverride = source.fetcher ?? null;
  clock = source.now ?? Date.now;
  cache = null;
  failedAt = 0;
}

/** כל המחירים. null — הקטלוג לא זמין עכשיו (ואין עותק קודם) */
export async function loadPrices(): Promise<Map<string, ModelPrice> | null> {
  const now = clock();
  if (cache && now - cache.at < PRICE_TTL_MS) return cache.prices;
  if (failedAt && now - failedAt < RETRY_AFTER_FAIL_MS) return cache?.prices ?? null;
  try {
    const token = gatewayToken();
    const res = await (fetcherOverride ?? fetch)(CATALOG_URL, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error(`catalog ${res.status}`);
    const prices = parseCatalog(await res.json());
    if (!prices.size) throw new Error("catalog without prices");
    cache = { at: now, prices };
    failedAt = 0;
    return prices;
  } catch {
    failedAt = now;
    // עותק ישן עדיף על כלום: עלות מוערכת במחיר של אתמול, ולא "לא ידוע"
    return cache?.prices ?? null;
  }
}

export async function priceOf(modelId: string): Promise<ModelPrice | null> {
  return (await loadPrices())?.get(modelId) ?? null;
}

/** עלות הקריאה בדולרים, או null: אין שימוש בטוקנים, אין מחיר למודל, או שהקטלוג לא זמין */
export async function costOf(modelId: string, usage: TokenUsage | null): Promise<number | null> {
  if (!usage) return null;
  const p = await priceOf(modelId);
  return p ? costFromPrice(p, usage) : null;
}
