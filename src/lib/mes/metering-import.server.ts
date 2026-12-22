/**
 * מייבאים אופציונליים של החשבון האמיתי מהספקים (מיגרציה 0361, provider_usage_imports). עובדים רק כשיש מפתח בהגדרות Vercel —
 * המפתח לא נשמר במסד, לא נרשם ביומן ולא חוזר למסך. בלי מפתח: "לא מוגדר", והמסך מציג רק את האומדן מהמדידה.
 *
 * ⚠️ לא נבדק מול הספק האמיתי (9.12.2026): אין מפתחות. הכתובות והשדות לפי התיעוד הציבורי; הפענוח סלחני (שדה חסר — 0), והבדיקות
 * רצות מול שרת מזויף (_test/db/plant-costs.test.ts). לפני שסומכים על המספר: להשוות פעם אחת לחשבונית של הספק.
 *
 *   vercel — VERCEL_USAGE_TOKEN (+ VERCEL_TEAM_ID): GET https://api.vercel.com/v1/billing/charges?from&to (FOCUS) — סכום BilledCost.
 *   neon   — NEON_API_KEY + NEON_PROJECT_ID: GET https://console.neon.tech/api/v2/consumption_history/projects?project_ids&from&to&granularity=monthly
 *            — מחזיר כמויות (שניות מחשוב, בתים·שעה), לא כסף: הכמויות × המחיר ליחידה במסך.
 *   github — GITHUB_BILLING_TOKEN + GITHUB_BILLING_ORG: GET https://api.github.com/orgs/<org>/settings/billing/usage?year&month — סכום netAmount.
 */
import { monthRange } from "@/lib/mes/rules/cost";

export const PROVIDERS = ["vercel", "neon", "github"] as const;
export type Provider = (typeof PROVIDERS)[number];

export type ImportResult = { total: number; currency: string; detail: Record<string, number> };

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
let fetcher: Fetcher = (url, init) => fetch(url, init);
/** בדיקות בלבד */
export function useProviderFetch(f: Fetcher | null): void {
  fetcher = f ?? ((url, init) => fetch(url, init));
}

const env = (k: string) => process.env[k]?.trim() ?? "";

export function providerConfigured(p: Provider): boolean {
  if (p === "vercel") return Boolean(env("VERCEL_USAGE_TOKEN"));
  if (p === "neon") return Boolean(env("NEON_API_KEY") && env("NEON_PROJECT_ID"));
  return Boolean(env("GITHUB_BILLING_TOKEN") && env("GITHUB_BILLING_ORG"));
}

const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
};

async function getJson(url: string, token: string): Promise<unknown> {
  const res = await fetcher(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  const text = await res.text();
  // FOCUS של Vercel: JSON בשורות (JSONL); השאר — JSON רגיל
  try {
    return JSON.parse(text);
  } catch {
    return text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  }
}

export async function importProvider(p: Provider, month: string, prices: { db_ms?: number; db_bytes?: number } = {}): Promise<ImportResult> {
  if (!providerConfigured(p)) throw new Error("not-configured");
  const { from, to } = monthRange(month);
  if (p === "vercel") {
    const team = env("VERCEL_TEAM_ID");
    const url = `https://api.vercel.com/v1/billing/charges?from=${from}T00:00:00Z&to=${to}T00:00:00Z${team ? `&teamId=${encodeURIComponent(team)}` : ""}`;
    const rows = await getJson(url, env("VERCEL_USAGE_TOKEN"));
    const list = Array.isArray(rows) ? rows : ((rows as { charges?: unknown[] })?.charges ?? []);
    const detail: Record<string, number> = {};
    let total = 0;
    for (const r of list as Record<string, unknown>[]) {
      const cost = num(r.BilledCost ?? r.billedCost);
      total += cost;
      const key = String(r.ServiceName ?? r.serviceName ?? "other");
      detail[key] = (detail[key] ?? 0) + cost;
    }
    return { total, currency: "USD", detail };
  }
  if (p === "neon") {
    const url = `https://console.neon.tech/api/v2/consumption_history/projects?project_ids=${encodeURIComponent(env("NEON_PROJECT_ID"))}&from=${from}T00:00:00Z&to=${to}T00:00:00Z&granularity=monthly`;
    const body = (await getJson(url, env("NEON_API_KEY"))) as { projects?: { periods?: { consumption?: Record<string, unknown>[] }[] }[] };
    let computeSeconds = 0;
    let storageByteHours = 0;
    for (const proj of body?.projects ?? [])
      for (const per of proj.periods ?? [])
        for (const c of per.consumption ?? []) {
          computeSeconds += num(c.compute_time_seconds);
          storageByteHours += num(c.data_storage_bytes_hour);
        }
    const computeHours = computeSeconds / 3600;
    const gbMonths = storageByteHours / 1e9 / 730;
    // הכמויות × המחיר במסך (לשעה של db_ms, ל־GB־חודש של db_bytes)
    const total = computeHours * (prices.db_ms ?? 0) + gbMonths * (prices.db_bytes ?? 0);
    return { total, currency: "USD", detail: { compute_hours: computeHours, storage_gb_months: gbMonths } };
  }
  const [y, m] = month.split("-");
  const url = `https://api.github.com/orgs/${encodeURIComponent(env("GITHUB_BILLING_ORG"))}/settings/billing/usage?year=${y}&month=${Number(m)}`;
  const body = (await getJson(url, env("GITHUB_BILLING_TOKEN"))) as { usageItems?: Record<string, unknown>[] };
  let total = 0;
  let minutes = 0;
  for (const it of body?.usageItems ?? []) {
    if (String(it.product ?? "").toLowerCase() !== "actions") continue;
    total += num(it.netAmount);
    if (String(it.unitType ?? "").toLowerCase() === "minutes") minutes += num(it.quantity);
  }
  return { total, currency: "USD", detail: { minutes } };
}
