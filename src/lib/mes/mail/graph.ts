/**
 * Microsoft Graph בהרשאת אפליקציה (client credentials) — בלי סיסמאות ובלי כניסה לממשק המייל.
 *
 * הגדרה (פעם אחת, ע״י מנהל Microsoft 365 של הארגון):
 *   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET — אפליקציה ב־Entra עם Mail.Read (קריאה),
 *   Mail.Send (שליחת תשובה שמנהל אישר) והסכמת מנהל. מומלץ להגביל אותה לתיבות המחוברות בלבד
 *   (Exchange Application Access Policy). MAIL_DOMAIN (ברירת מחדל plant.example).
 *
 * בבדיקות: globalThis.__netivGraph מחליף את הרשת (Graph מזויף), כדי לבדוק בלי חשבון אמיתי.
 *
 * לא עושה: לא מחליט מה לשלוח — רק מדבר עם Microsoft Graph.
 */

export class GraphError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type GraphInit = { method?: string; body?: unknown; headers?: Record<string, string> };
export type GraphFn = (path: string, init?: GraphInit) => Promise<unknown>;

type GlobalWithGraph = typeof globalThis & { __netivGraph?: GraphFn; __netivGraphToken?: { value: string; expires: number } };
const g = globalThis as GlobalWithGraph;

const env = (name: string) => (typeof process !== "undefined" ? process.env[name]?.trim() ?? "" : "");

export function mailDomain(): string {
  return (env("MAIL_DOMAIN") || "plant.example").toLowerCase();
}

/** האם יש חיבור ל־Graph (הגדרות האפליקציה קיימות, או Graph מזויף בבדיקות) */
export function graphConfigured(): boolean {
  return Boolean(g.__netivGraph) || Boolean(env("MS_TENANT_ID") && env("MS_CLIENT_ID") && env("MS_CLIENT_SECRET"));
}

/** כתובת ציבורית של האתר, לקבלת התראות מ־Graph */
export function publicBaseUrl(): string {
  const explicit = env("PUBLIC_BASE_URL");
  if (explicit) return explicit.replace(/\/$/, "");
  const vercel = env("VERCEL_PROJECT_PRODUCTION_URL");
  return vercel ? `https://${vercel}` : "";
}

async function token(): Promise<string> {
  const cached = g.__netivGraphToken;
  if (cached && cached.expires > Date.now() + 60_000) return cached.value;
  const tenant = env("MS_TENANT_ID");
  const body = new URLSearchParams({
    client_id: env("MS_CLIENT_ID"),
    client_secret: env("MS_CLIENT_SECRET"),
    scope: "https://graph.microsoft.com/.default",
    grant_type: "client_credentials",
  });
  const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!res.ok || !json.access_token) {
    throw new GraphError(res.status, `ההתחברות ל־Microsoft נכשלה: ${(json.error_description ?? "").split("\n")[0] || res.status}`);
  }
  g.__netivGraphToken = { value: json.access_token, expires: Date.now() + Number(json.expires_in ?? 3600) * 1000 };
  return json.access_token;
}

/** קריאה ל־Graph v1.0. path מתחיל ב־/ (או כתובת מלאה של nextLink/deltaLink). */
export async function graph<T = unknown>(path: string, init: GraphInit = {}): Promise<T> {
  if (g.__netivGraph) return (await g.__netivGraph(path, init)) as T;
  if (!graphConfigured()) throw new GraphError(0, "החיבור ל־Microsoft 365 עוד לא הוגדר (MS_TENANT_ID / MS_CLIENT_ID / MS_CLIENT_SECRET)");
  const url = path.startsWith("https://") ? path : `https://graph.microsoft.com/v1.0${path}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${await token()}`,
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 429 && attempt === 0) {
      const wait = Math.min(10, Number(res.headers.get("retry-after") ?? "2")) * 1000;
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (res.status === 202 || res.status === 204) return undefined as T;
    const json = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    if (!res.ok) {
      const code = json.error?.code ?? "";
      const friendly =
        res.status === 401 || res.status === 403
          ? "אין הרשאה לתיבה הזו. בדקו שלאפליקציה יש Mail.Read עם הסכמת מנהל, ושהתיבה כלולה במדיניות הגישה"
          : res.status === 404
            ? "התיבה לא נמצאה ב־Microsoft 365"
            : `שגיאת Microsoft Graph (${res.status}${code ? ` ${code}` : ""})`;
      throw new GraphError(res.status, friendly);
    }
    return json as T;
  }
  throw new GraphError(429, "Microsoft Graph עמוס כרגע. ננסה שוב בסריקה הבאה");
}
