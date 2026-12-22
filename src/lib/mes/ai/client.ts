/**
 * לקוח אחד לכל קריאות ה־AI באתר (קליטת הזמנה, צילום פורמולה, מיון מיילים, הערות לתחנות, סיכון, תקציר, פריסת custr).
 *
 * • יש מפתח Vercel AI Gateway (AI_GATEWAY_API_KEY, או VERCEL_OIDC_TOKEN באתר) — דרך ה־Gateway, עם מודלים לגיבוי
 *   כשהראשון לא עונה (models). אפשר גם מודלים של ספקים אחרים (Claude, Gemini) — להשוואה ולפורמטים שנלמדו.
 * • אין — ישירות ל־xAI כמו קודם (XAI_API_KEY), בלי גיבוי. מודל שאינו xAI — רק דרך ה־Gateway.
 * גוף הבקשה בפורמט Chat Completions של OpenAI בשני המסלולים. התשובה: response.model — המודל שענה בפועל.
 */
const GATEWAY_URL = "https://ai-gateway.vercel.sh/v1/chat/completions";
const XAI_URL = "https://api.x.ai/v1/chat/completions";

/** השם הישיר ב־xAI ↔ השם ב־Gateway */
const XAI_TO_GATEWAY: Record<string, string> = {
  "grok-4.5": "spacexai/grok-4.5",
  "grok-4-1-fast-non-reasoning": "spacexai/grok-4.1-fast-non-reasoning",
  "grok-4-1-fast-reasoning": "spacexai/grok-4.1-fast-reasoning",
};

/** מודלים לגיבוי כשהראשון נכשל (רק דרך ה־Gateway). AI_FALLBACK_MODELS — רשימה מופרדת בפסיקים */
export function fallbackModels(): string[] {
  const env = process.env.AI_FALLBACK_MODELS?.trim();
  if (env) return env.split(",").map((m) => m.trim()).filter(Boolean);
  return ["anthropic/claude-sonnet-5.5", "google/gemini-3.5-flash"];
}

function xaiKey(): string {
  const fromEnv = process.env.XAI_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  try {
    // בלי import של node:fs — הקובץ נטען גם בדפדפן
    const nodeFs = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule?.("node:fs") as
      | typeof import("node:fs")
      | undefined;
    return nodeFs?.readFileSync("/tmp/xai.key", "utf8").trim() ?? "";
  } catch {
    return "";
  }
}

/** ה־Gateway סירב (אין קרדיט / הרשאה) — עד מתי לא מנסים שוב (ישירות ל־xAI בינתיים) */
let gatewayDownUntil = 0;
/** הסירוב האחרון של ה־Gateway (סטטוס + תחילת התשובה) — מוצג בהשוואת המודלים */
let gatewayRefusal = "";

/** מצב ה־Gateway לתצוגה: הסירוב האחרון ועד מתי עוקפים אותו */
export function gatewayState(): { refusal: string; downUntil: number } {
  return { refusal: gatewayRefusal, downUntil: gatewayDownUntil > Date.now() ? gatewayDownUntil : 0 };
}

/** מפתח ה־Gateway: AI_GATEWAY_API_KEY, אחרת אסימון ה־OIDC של הפרויקט ב־Vercel (בלי מפתח בכלל) */
function gatewayKey(): string {
  const key = process.env.AI_GATEWAY_API_KEY?.trim();
  if (key) return key;
  if (gatewayDownUntil > Date.now()) return "";
  return oidcToken();
}

/** האסימון האחרון שהגיע בבקשה לאתר (Vercel שולח אותו בכותרת x-vercel-oidc-token בכל בקשה). שעה לכל היותר */
let seenOidc = { token: "", at: 0 };

/** נקרא בשרת לכל בקשה (authMiddleware) — שומר את אסימון ה־OIDC שבכותרת */
export function noteOidcToken(token: string | null | undefined) {
  const t = token?.trim();
  if (t) seenOidc = { token: t, at: Date.now() };
}

/**
 * אסימון ה־OIDC של הפרויקט ב־Vercel: מהקשר הבקשה (אם קיים), מהבקשה האחרונה שהגיעה, אחרת VERCEL_OIDC_TOKEN.
 * בלי לייבא את @vercel/oidc — הוא מושך node:fs לקוד הדפדפן.
 */
function oidcToken(): string {
  const ctx = (globalThis as Record<symbol, { get?: () => { headers?: Record<string, string | undefined> } } | undefined>)[
    Symbol.for("@vercel/request-context")
  ];
  const fromRequest = ctx?.get?.()?.headers?.["x-vercel-oidc-token"]?.trim();
  if (fromRequest) return fromRequest;
  if (seenOidc.token && Date.now() - seenOidc.at < 60 * 60_000) return seenOidc.token;
  return process.env.VERCEL_OIDC_TOKEN?.trim() || "";
}

/** a Gateway token whether or not the Gateway refused lately: the second try after xAI itself refused (no credit at xAI, 13.12.2026) */
export function gatewayAnyKey(): string {
  return process.env.AI_GATEWAY_API_KEY?.trim() || oidcToken();
}

/** statuses that say "this provider can't serve now" (no credit, no permission, rate limit, outage): worth the other provider */
export function providerRefused(status: number): boolean {
  return [401, 402, 403, 408, 429].includes(status) || status >= 500;
}

/** מפתח ה־Gateway לקריאה ב־SDK של ספק (בקשה חופשית בדוחות חשבשבת — Anthropic SDK דרך ה־Gateway). "" — אין */
export function gatewayToken(): string {
  return gatewayKey();
}

/** דרך ה־Gateway (יש מפתח) או ישירות ל־xAI */
export function aiRoute(): "gateway" | "xai" | "" {
  if (gatewayKey()) return "gateway";
  if (xaiKey()) return "xai";
  return "";
}

/** יש מפתח ישיר ל־xAI — גיבוי כשה־Gateway מסרב (אין קרדיט) */
export function xaiAvailable(): boolean {
  return Boolean(xaiKey());
}
export function aiConfigured(): boolean {
  return aiRoute() !== "";
}

/** שם המודל במסלול: ב־Gateway — עם הספק (spacexai/grok-4.5); ישירות — השם של xAI */
export function modelFor(model: string, route: "gateway" | "xai"): string {
  if (route === "gateway") return model.includes("/") ? model : (XAI_TO_GATEWAY[model] ?? `spacexai/${model}`);
  if (!model.includes("/")) return model;
  const direct = Object.entries(XAI_TO_GATEWAY).find(([, id]) => id === model)?.[0];
  if (direct) return direct;
  if (model.startsWith("spacexai/")) return model.slice("spacexai/".length);
  throw new Error(`המודל ${model} זמין רק דרך Vercel AI Gateway (חסר AI_GATEWAY_API_KEY)`);
}

/** שם קצר למודל (לתצוגה ולשמירה): spacexai/grok-4.5, anthropic/claude-sonnet-5.5 */
export function modelId(model: string): string {
  return model.includes("/") ? model : (XAI_TO_GATEWAY[model] ?? `spacexai/${model}`);
}

export type AiOptions = {
  /** stops the call; none given = AI_TIMEOUT_MS (audit 10.12 #20: a call with no signal could hang until the function's own limit) */
  signal?: AbortSignal;
  fetcher?: typeof fetch;
  /** מודלים לגיבוי (ב־Gateway). ברירת מחדל — fallbackModels(); [] — בלי גיבוי (למשל בהשוואה בין מודלים) */
  fallbacks?: string[];
  /** ישירות ל־xAI, בלי לנסות את ה־Gateway קודם */
  direct?: boolean;
};

/** כמה קריאות יצאו מהתהליך הזה למודל (כל בקשה ל־Gateway / xAI). תקרת העלות של הקליטה (mail/intake-ai-budget.server.ts) מודדת את ההפרש בכל משיכה */
let aiCalls = 0;
export function aiCallCount(): number {
  return aiCalls;
}

/**
 * מדידת העלות לכל מפעל (lib/metering.server.ts): קריאה אחת והטוקנים מהתשובה, למפעל של הבקשה. תשובה בזרם (stream) — רק הקריאה נספרת.
 * דרך globalThis, כדי שהקובץ הזה לא ייבא קוד שרת. לא נוגע בתשובה עצמה (עותק), ותקלה כאן לא מורגשת
 */
function meterAi(body: Record<string, unknown>, res: Response): Response {
  const hook = (globalThis as { __gfMeterAi__?: (prompt: number, completion: number) => void }).__gfMeterAi__;
  if (!hook) return res;
  if (body.stream || !res.ok) {
    hook(0, 0);
    return res;
  }
  void res
    .clone()
    .json()
    .then((j: { usage?: Record<string, unknown> }) => {
      const u = j?.usage ?? {};
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
      hook(num(u.prompt_tokens) || num(u.input_tokens), num(u.completion_tokens) || num(u.output_tokens));
    })
    .catch(() => hook(0, 0));
  return res;
}

/** a call with no signal of its own stops after this long (audit 10.12 #20). Callers that need longer pass their own signal */
export const AI_TIMEOUT_MS = 60_000;

/** קריאת Chat Completions במסלול הנכון. body.model — שם xAI ("grok-4.5") או מזהה Gateway ("anthropic/…") */
export async function aiFetch(body: Record<string, unknown> & { model: string }, opts: AiOptions = {}): Promise<Response> {
  const withSignal = opts.signal ? opts : { ...opts, signal: AbortSignal.timeout(AI_TIMEOUT_MS) };
  return meterAi(body, await aiFetchRaw(body, withSignal));
}

async function aiFetchRaw(body: Record<string, unknown> & { model: string }, opts: AiOptions = {}): Promise<Response> {
  const route = opts.direct && xaiKey() ? "xai" : aiRoute();
  if (!route) throw new Error("קריאה בעזרת AI לא מחוברת באתר: חסר מפתח (AI_GATEWAY_API_KEY או XAI_API_KEY) בהגדרות Vercel");
  // ה־Gateway סירב לאחרונה ועוקפים אותו: מודל שאינו של xAI לא זמין — אומרים למה
  if (route === "xai" && gatewayRefusal && body.model.includes("/") && !body.model.startsWith("spacexai/"))
    throw new Error(`${body.model} לא זמין עכשיו · Gateway: ${gatewayRefusal}`);
  const model = modelFor(body.model, route);
  const payload: Record<string, unknown> = { ...body, model };
  if (route === "gateway") {
    const fallbacks = (opts.fallbacks ?? fallbackModels()).filter((m) => m !== model);
    if (fallbacks.length && !("models" in payload)) payload.models = fallbacks;
  }
  aiCalls += 1;
  const res = await (opts.fetcher ?? fetch)(route === "gateway" ? GATEWAY_URL : XAI_URL, {
    method: "POST",
    signal: opts.signal,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${route === "gateway" ? gatewayKey() : xaiKey()}` },
    body: JSON.stringify(payload),
  });
  // ה־Gateway סירב (אין קרדיט — 402, או הרשאה): עשר דקות ישירות ל־xAI, ומודל של xAI נשלח עכשיו לשם
  if (route === "gateway" && [401, 402, 403].includes(res.status) && xaiKey()) {
    gatewayRefusal = `${res.status} ${(await res.clone().text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200)}`.trim();
    if (!process.env.AI_GATEWAY_API_KEY?.trim()) gatewayDownUntil = Date.now() + 10 * 60_000;
    console.warn(`[ai] gateway refused ${gatewayRefusal.slice(0, 160)}; trying xAI directly`);
    let direct = "";
    try {
      direct = modelFor(model, "xai");
    } catch {
      return res;
    }
    aiCalls += 1;
    return (opts.fetcher ?? fetch)(XAI_URL, {
      method: "POST",
      signal: opts.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${xaiKey()}` },
      body: JSON.stringify({ ...body, model: direct }),
    });
  }
  // xAI itself refused (13.12.2026: the xAI team's credit ran out and the menu photo was not read while the Gateway had credit):
  // the same request once through the Gateway, with its fallback models, when there is any Gateway token. Not for `direct` (owner 2.11: Grok only)
  if (route === "xai" && !opts.direct && providerRefused(res.status)) {
    const key = gatewayAnyKey();
    if (!key) {
      console.warn(`[ai] xAI refused ${res.status} and there is no Gateway token (AI_GATEWAY_API_KEY / OIDC): no second provider`);
      return res;
    }
    console.warn(`[ai] xAI refused ${res.status}; trying the Gateway`);
    const viaGateway: Record<string, unknown> = { ...body, model: modelId(body.model) };
    const fallbacks = (opts.fallbacks ?? fallbackModels()).filter((m) => m !== viaGateway.model);
    if (fallbacks.length && !("models" in viaGateway)) viaGateway.models = fallbacks;
    aiCalls += 1;
    const second = await (opts.fetcher ?? fetch)(GATEWAY_URL, {
      method: "POST",
      signal: opts.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(viaGateway),
    });
    if (second.ok) {
      gatewayDownUntil = 0;
      gatewayRefusal = "";
      return second;
    }
    console.warn(`[ai] the Gateway refused too: ${second.status}`);
    return res;
  }
  return res;
}

/** "יש AI" כמחרוזת (במקום המפתח עצמו, בקוד שבודק `if (!key)`): "on" או "" */
export function aiKeyPresent(): string {
  return aiConfigured() ? "on" : "";
}
