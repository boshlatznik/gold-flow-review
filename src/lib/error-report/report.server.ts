/**
 * דיווח תקלות מהשרת (Sentry): תקלה בפעולת שרת — גם כזו ש־settle תופס ומחליף ב"לא הצלחתי…" — נשמרת עם מחסנית וגרסה.
 *
 * • בלי SENTRY_DSN (או מחוץ לבנייה של production — dev, בדיקות) — לא עושה כלום, וה־SDK לא נטען בכלל.
 * • ה־SDK (@sentry/node) נטען רק בתקלה הראשונה, לא בכל הפעלה של הפונקציה; בלי OpenTelemetry, בלי traces, בלי breadcrumbs.
 *   ב־Vercel השליחה רצה אחרי התשובה (waitUntil) — המסך לא מחכה.
 * • MesError (הודעה למשתמש), "לא מחובר", בקשה מאתר אחר — לא תקלה, לא נשלחים.
 * • תגיות: מפעל + תפקיד (requireMember רושם אותם לבקשה), מסך (מה־Referer, בלי מזהים ופרמטרים). הניקוי: scrub.ts.
 */
import { getRequest } from "@tanstack/react-start/server";
import { MesError } from "@/lib/mes/api/core";
import type { Profile } from "@/lib/mes/catalog";
import { isSkewMessage } from "@/lib/skew";
import { DATA_COLLECTION, redactPath, redactUrl, roleTag, scrubEvent, shouldReport, type ReportTags } from "./scrub";

type Config = { dsn: string; release?: string; environment: string };

function config(): Config | null {
  const dsn = (process.env.SENTRY_DSN || process.env.VITE_SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN || "").trim();
  if (!dsn || process.env.NODE_ENV !== "production") return null;
  return { dsn, release: process.env.VERCEL_GIT_COMMIT_SHA || undefined, environment: process.env.VERCEL_ENV || "production" };
}

let sdk: Promise<typeof import("@sentry/node")> | null = null;

function loadSdk(cfg: Config) {
  sdk ??= import("@sentry/node").then((S) => {
    S.init({
      dsn: cfg.dsn,
      release: cfg.release,
      environment: cfg.environment,
      dataCollection: DATA_COLLECTION,
      enableOpenTelemetrySetup: false,
      defaultIntegrations: false,
      integrations: [S.linkedErrorsIntegration(), S.dedupeIntegration()],
      maxBreadcrumbs: 0,
      beforeSend: (event) => scrubEvent(event),
    });
    return S;
  });
  return sdk;
}

const members = new WeakMap<Request, ReportTags>();
const seen = new WeakSet<object>();

/** requireMember: המפעל והתפקיד של מי ששלח את הבקשה, לתגיות אם תהיה תקלה */
export function noteMember(member: Pick<Profile, "plantId" | "role" | "roles">): void {
  try {
    members.set(getRequest(), { plant: member.plantId, role: roleTag(member) });
  } catch {
    // מחוץ לבקשה (בדיקות, סקריפט) — אין לאן לרשום
  }
}

function requestTags(): ReportTags {
  try {
    const req = getRequest();
    const origin = new URL(req.url).origin;
    const referer = req.headers.get("referer");
    return { ...members.get(req), screen: referer ? redactUrl(referer, origin) : redactPath(new URL(req.url).pathname) };
  } catch {
    return {};
  }
}

/** מזהה המפעל של הבקשה הנוכחית (אם requireMember רשם אותו), ליומן הפעולות האיטיות */
export function requestPlant(): string {
  try {
    return members.get(getRequest())?.plant ?? "";
  } catch {
    return "";
  }
}

/** פעולת שרת איטית מאוד (מפרט 05A): הודעה ברמת warning, מקובצת לפי הפעולה. בלי DSN — כלום. לא זורק לעולם */
export async function reportSlow(label: string, ms: number): Promise<void> {
  const cfg = config();
  if (!cfg) return;
  const tags = requestTags();
  const run = async () => {
    try {
      const S = await loadSdk(cfg);
      S.withScope((scope) => {
        scope.setTags({ ...tags, kind: "slow-fn" });
        scope.setFingerprint(["slow-fn", label]);
        scope.setLevel("warning");
        S.captureMessage(`slow-fn ${label} ${Math.round(ms / 1000)}s`);
      });
      await S.flush(2000);
    } catch (e) {
      console.error("[error-report]", e);
    }
  };
  if (process.env.VERCEL === "1") {
    const { waitUntil } = await import("@vercel/functions");
    waitUntil(run());
  } else await run();
}

/**
 * תקלת שרת של מפעל לקוח (edition שאינו internal) → פנייה לתמיכה (support.server.ts captureServerError), גם בלי Sentry.
 * מפעל פנימי — בדיקה אחת בזיכרון ושום דבר לא נשמר. ב־Vercel אחרי התשובה. לא זורק לעולם
 */
async function noteForSupport(error: unknown): Promise<void> {
  if (error instanceof MesError || !shouldReport(error)) return;
  const tags = requestTags();
  if (!tags.plant) return;
  const run = () => import("@/lib/mes/support.server").then((m) => m.captureServerError(error, tags)).catch(() => undefined);
  if (process.env.VERCEL === "1") {
    const { waitUntil } = await import("@vercel/functions");
    waitUntil(run());
  } else await run();
}

/**
 * תקלת שרת שאינה MesError → תקלה בצינור התקלות (src/lib/incidents, הבעלים 10.12.2026), בכל מפעל וגם בלי Sentry. אותה תקלה (אותו סוג
 * והודעה, ספרות → #) — שורה אחת שהמונה שלה עולה. לקוח ישן שקרא לפעולה שכבר לא קיימת — לא תקלה. לא זורק לעולם
 */
async function noteForIncidents(error: unknown): Promise<void> {
  if (error instanceof MesError || !shouldReport(error) || isSkewMessage(error)) return;
  // the caller already reported its own incident with a better key (e.g. the meals fax): Sentry only
  if ((error as { incident?: unknown }).incident === true) return;
  const tags = requestTags();
  const e = error as Error;
  const shape = `${e.name}: ${e.message}`.replace(/\d+/g, "#").replace(/\s+/g, " ").slice(0, 120);
  const run = () =>
    import("@/lib/incidents/incidents.server")
      .then((m) =>
        m.reportIncident({
          plantId: tags.plant || null,
          area: "server",
          kind: "server-fn",
          severity: "high",
          key: `server:${shape}`,
          message: `${e.name}: ${e.message}`,
          detail: { screen: tags.screen ?? "", role: tags.role ?? "", stack: (e.stack ?? "").split("\n").slice(1, 6).map((l) => l.trim()) },
        }),
      )
      .catch(() => undefined);
  if (process.env.VERCEL === "1") {
    const { waitUntil } = await import("@vercel/functions");
    waitUntil(run());
  } else await run();
}

/** תקלה בשרת → Sentry (אם מוגדר), פנייה לתמיכה (מפעל לקוח) ותקלה בצינור התקלות. לא זורק לעולם */
export async function reportServerError(error: unknown): Promise<void> {
  await noteForSupport(error);
  await noteForIncidents(error);
  const cfg = config();
  if (!cfg || error instanceof MesError || !shouldReport(error)) return;
  if (seen.has(error as object)) return;
  seen.add(error as object);
  const tags = requestTags();
  const run = async () => {
    try {
      const S = await loadSdk(cfg);
      S.withScope((scope) => {
        scope.setTags(tags);
        // לקוח ישן קרא לפעולת שרת שכבר לא קיימת (מפרט 01): נראה, אבל לא כתקלה
        if (isSkewMessage(error)) {
          scope.setLevel("warning");
          scope.setTag("kind", "skew");
        }
        S.captureException(error);
      });
      await S.flush(2000);
    } catch (e) {
      console.error("[error-report]", e);
    }
  };
  if (process.env.VERCEL === "1") {
    const { waitUntil } = await import("@vercel/functions");
    waitUntil(run());
  } else await run();
}
