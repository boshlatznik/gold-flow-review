/**
 * דיווח תקלות (Sentry) — מה יוצא מהמערכת, בדפדפן ובשרת. בלי JSX ובלי ה־SDK: נבדק בבדיקות השרת.
 *
 * יוצא רק: הודעת התקלה (מנוקה), מחסנית הקריאות, הגרסה, הסביבה, הדפדפן / המכשיר, ושלוש תגיות — מפעל, תפקיד, מסך.
 * לא יוצא: גוף בקשה, עוגיות, כותרות (מלבד סוג הדפדפן), פרמטרים בכתובת, משתמש / IP, הודעות קונסול,
 * טקסט מהמסך (שמות לקוחות, נתוני הזמנה, תוכן מייל). בהודעת התקלה: עברית, מיילים, מספרים ארוכים
 * (פקע, הזמנה, טלפון) ומחרוזות במירכאות שאינן שם טבלה / שדה — מוחלפים.
 */
import type { Breadcrumb, DataCollection, ErrorEvent, Event, TransactionEvent } from "@sentry/core";

/**
 * מה ה־SDK אוסף בעצמו (גרסה 11 — במקום sendDefaultPii: false): לא משתמש / IP, לא עוגיות, לא גוף בקשה, לא פרמטרים בכתובת,
 * מהכותרות רק סוג הדפדפן, לא משתנים מתוך המחסנית ולא שורות קוד מסביב. scrubEvent מנקה שוב, ליתר ביטחון.
 */
export const DATA_COLLECTION: DataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: { allow: ["user-agent"] }, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
};

/** התגיות היחידות שנשלחות */
export const REPORT_TAGS = ["plant", "role", "screen", "kind", "stale_reload"] as const;
export type ReportTags = Partial<Record<(typeof REPORT_TAGS)[number], string>>;

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const HEBREW = /[֐-׿]+(?:[\s"'׳״.,:\-/]+[֐-׿]+)*/g;
const LONG_NUMBER = /\d{6,}/g;
const QUOTED = /"([^"]*)"/g;
const IDENTIFIER = /^[A-Za-z_][\w.]*$/;

/** הודעת תקלה בלי נתונים: עברית → [he], מייל → [email], 6+ ספרות → [n], "טקסט חופשי" → "…" (שם טבלה / שדה נשאר) */
export function redactText(text: string): string {
  return text
    .replace(EMAIL, "[email]")
    .replace(QUOTED, (all, inner: string) => (IDENTIFIER.test(inner) ? all : '"…"'))
    .replace(HEBREW, "[he]")
    .replace(LONG_NUMBER, "[n]");
}

/** חלקי כתובת שאינם מילה קבועה של מסך (מזהה, אסימון קישור לסוכן, מספר) → :x. אחרי assets / _serverFn — נשאר (שם קובץ / גיבוב) */
export function redactPath(path: string): string {
  const parts = path.split("/");
  return parts
    .map((part, i) => {
      if (!part) return part;
      const prev = parts[i - 1] ?? "";
      if (prev === "assets" || prev === "_serverFn") return part;
      if (prev === "p") return ":x";
      return /^[a-z][a-z-]{0,31}$/.test(part) || part === "_serverFn" ? part : ":x";
    })
    .join("/");
}

/** כתובת בלי פרמטרים ובלי # : אותו אתר → רק הנתיב, אתר אחר → המארח והנתיב */
export function redactUrl(url: string, origin = typeof location === "undefined" ? "" : location.origin): string {
  try {
    const u = new URL(url, origin || "http://local");
    const path = redactPath(u.pathname);
    return !origin || u.origin === origin || u.host === "local" ? path : `${u.host}${path}`;
  } catch {
    return ":x";
  }
}

const NOISE = [
  // רשת שנפלה בטאבלט / בטלפון — לא תקלה בקוד
  /^(?:TypeError: )?(?:Failed to fetch|NetworkError when attempting to fetch resource\.?|Load failed|network error)$/i,
  /ResizeObserver loop/,
  // גרסה חדשה עלתה בזמן שהמסך פתוח — נטען מחדש לבד (stale-chunk.ts)
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Unable to preload CSS/i,
];
/** שגיאות שהן חלק מהעבודה ולא תקלה: לא מחובר, בקשה מאתר אחר, מפעל ניסיון, ביטול בקשה */
const EXPECTED_NAMES = new Set(["UnauthorizedError", "CrossSiteRequestError", "AbortError"]);

/** האם לדווח: רק Error אמיתי (לא redirect / notFound של הנתב), לא שגיאה צפויה, לא רעש רשת / גרסה */
export function shouldReport(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (EXPECTED_NAMES.has(error.name) || error.message === "Unauthorized") return false;
  if (/^Not available in the trial/.test(error.message)) return false;
  // site login from the clock: a worker with no permission is a state, not a fault (rules/login-gate.ts)
  if (error.message.startsWith("LoginGate:")) return false;
  const text = `${error.name}: ${error.message}`;
  return !NOISE.some((re) => re.test(error.message) || re.test(text));
}

/**
 * שגיאה שכל מסגרות הקוד שלה (in-app) הן "<anonymous>" — eval, קונסול, תוסף דפדפן או כלי אוטומציה, לא קובץ של האתר (Sentry ARROW-7): לא תקלה בקוד שלנו.
 * אין מסגרות בכלל, או שיש לפחות אחת של קובץ אמיתי — כן מדווחים.
 */
export function onlyAnonymousFrames(event: Event): boolean {
  const frames = (event.exception?.values ?? []).flatMap((ex) => ex.stacktrace?.frames ?? []).filter((f) => f.in_app !== false);
  return frames.length > 0 && frames.every((f) => /(^|[\s/])<anonymous>$/.test(String(f.filename ?? f.abs_path ?? "")));
}

const KEEP_CONTEXTS = new Set(["os", "browser", "device", "runtime", "app", "culture", "trace"]);

/** beforeBreadcrumb: קונסול — לא נשלח; לחיצה — רק התגית והמחלקה (בלי aria-label / title / טקסט); בקשה / ניווט — נתיב בלי פרמטרים */
export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  const category = crumb.category ?? "";
  if (category === "console") return null;
  const data = crumb.data ?? {};
  if (category.startsWith("ui.")) {
    return { ...crumb, message: crumb.message?.replace(/\[[^\]]*\]/g, "").replace(/#[^\s.>]+/g, ""), data: undefined };
  }
  if (category === "fetch" || category === "xhr") {
    return {
      ...crumb,
      message: undefined,
      data: { method: data.method, status_code: data.status_code, url: typeof data.url === "string" ? redactUrl(data.url) : undefined },
    };
  }
  if (category === "navigation") {
    return {
      ...crumb,
      data: { from: typeof data.from === "string" ? redactUrl(data.from) : undefined, to: typeof data.to === "string" ? redactUrl(data.to) : undefined },
    };
  }
  return { ...crumb, message: crumb.message ? redactText(crumb.message) : crumb.message, data: undefined };
}

/** beforeSend: מנקה את האירוע כולו ומוסיף את שלוש התגיות (גובר על כל תגית אחרת) */
export function scrubEvent<T extends Event | ErrorEvent>(event: T, tags: ReportTags = {}): T {
  if (event.message) event.message = redactText(event.message);
  if (event.logentry?.message) event.logentry = { message: redactText(event.logentry.message) };
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = redactText(ex.value);
    for (const frame of ex.stacktrace?.frames ?? []) delete frame.vars;
  }
  const ua = event.request?.headers?.["User-Agent"] ?? event.request?.headers?.["user-agent"];
  event.request = ua ? { headers: { "User-Agent": ua } } : undefined;
  delete event.user;
  delete event.extra;
  delete event.server_name;
  if (event.transaction) event.transaction = redactPath(event.transaction);
  if (event.contexts) {
    for (const key of Object.keys(event.contexts)) if (!KEEP_CONTEXTS.has(key)) delete event.contexts[key];
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb).filter((c): c is Breadcrumb => c !== null);
  }
  const kept: Record<string, string> = {};
  for (const key of REPORT_TAGS) {
    const value = tags[key] ?? event.tags?.[key];
    if (typeof value === "string" && value) kept[key] = value;
  }
  event.tags = kept;
  return event;
}

/** תפקיד לתגית: עובד / מנהל (+ תפקידי הניהול) — בלי שם */
export function roleTag(profile: { role: string; roles?: readonly string[] } | null | undefined): string {
  if (!profile) return "";
  return profile.role === "manager" && profile.roles?.length ? `manager:${[...profile.roles].sort().join(",")}` : profile.role;
}


/** מה נשאר בנתוני טווח (span) ובהקשר ה־trace של מעקב ביצועים: שיטה, סטטוס וסוג בלבד. כתובות מלאות, פרמטרים ושמות אלמנטים — לא */
const SPAN_DATA_KEEP = new Set(["http.method", "http.request.method", "http.response.status_code", "sentry.op", "sentry.origin", "sentry.source"]);

type SpanAttrs = Record<string, string | number | boolean | undefined>;

function keepSpanData(data: unknown): SpanAttrs | undefined {
  if (!data || typeof data !== "object") return undefined;
  const out: SpanAttrs = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (SPAN_DATA_KEEP.has(key) && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")) out[key] = value;
  }
  return out;
}

/** "GET /_serverFn/abc?payload=…" → "GET /_serverFn/abc"; כל תיאור אחר עובר את ניקוי הטקסט */
export function redactSpanDescription(description: string): string {
  const m = /^([A-Z]+)\s+(\S+)/.exec(description);
  return m ? `${m[1]} ${redactUrl(m[2]!)}` : redactText(description);
}

/**
 * beforeSend של מעקב ביצועים בדפדפן (מפרט 05A, 5% מההפעלות): אותו ניקוי של scrubEvent, ובנוסף כתובות הטווחים בלי פרמטרים.
 * פעולת שרת שנקראת ב־GET נושאת את הנתונים שלה בכתובת (?payload=…), ולכן הם לא יוצאים.
 */
export function scrubTransaction<T extends TransactionEvent>(event: T, tags: ReportTags = {}): T {
  scrubEvent(event, tags);
  if (event.transaction) event.transaction = redactPath(event.transaction);
  event.spans = (event.spans ?? []).map((span) => ({
    ...span,
    description: span.description ? redactSpanDescription(span.description) : span.description,
    data: keepSpanData(span.data) ?? {},
  }));
  const trace = event.contexts?.trace;
  if (trace) trace.data = keepSpanData(trace.data);
  return event;
}
