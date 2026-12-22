/**
 * שקע למודול המערכת הישנה (src/modules/registry.ts — הליבה לא מייבאת מודול חוץ משקעים מתועדים).
 * הכתובת של סוכן הסנכרון: /api/legacy-sync/hello · batch · verify (src/routes/api/legacy-sync/$.ts). הכתובת והתשובות לא משתנות למפעל
 * שהמודול דולק בו. כאן רק: מי המפעל (לפי המפתח), האם המודול דולק, ורק אז נטען המודול (server/sync.server.ts).
 *
 * מודול כבוי במפעל = 403 {"error":"module off"}: שום דבר לא נקלט, לא נכתב ולא נטען. דבר אחד נשאר, והוא של הליבה ולא של המודול:
 * הפנייה hello היא הדופק של משיכת תיבת ההזמנות ב־Gmail (אין cron שעתי), ולכן גם כשהמודול כבוי היא מושכת מיילים כשהגיע הזמן.
 * בלי זה כיבוי של המודול היה עוצר את קליטת ההזמנות מהמייל.
 */
import { getSql } from "@/lib/db";
import { hashToken } from "@/lib/mes/print-agent";
import { plantHasModule } from "@/lib/mes/api/core";

export type LegacySyncKey = { plant_id: string; mode: string; token_hash: string };

/** המפעל של המפתח שהסוכן שלח (Bearer nls_…). null = אין מפתח כזה */
export async function legacySyncFrom(request: Request): Promise<LegacySyncKey | null> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!/^nls_[0-9a-f]{48}$/.test(token)) return null;
  const sql = await getSql();
  return (await sql<LegacySyncKey>`select plant_id, mode, token_hash from legacy_sync where token_hash = ${await hashToken(token)}`)[0] ?? null;
}

const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export async function legacySyncRoute(request: Request, action: string): Promise<Response> {
  const sync = await legacySyncFrom(request);
  if (!sync) return json({ error: "unauthorized" }, 401);
  if (!(await plantHasModule(sync.plant_id, "legacy"))) {
    if (action === "hello" && request.method === "POST") {
      try {
        const { pullGmailIfDue } = await import("@/lib/mes/mail/gmail.server");
        await pullGmailIfDue(sync.plant_id);
      } catch (e) {
        console.error("[legacy-sync-hook] mail pull", e instanceof Error ? e.message : e);
      }
    }
    return json({ error: "module off", module: "legacy" }, 403);
  }
  const { handleLegacySync } = await import("@/modules/legacy/server/sync.server");
  return handleLegacySync(request, action);
}
