/**
 * זיהוי מתמונה שנכשל בגלל ה־AI עצמו (בעלים, 23.10: "תבדוק למה לא ניתן להשלים את הפעולה"). יתרת ה־AI Gateway נגמרה
 * (402), מודל התמונות (Claude) לא זמין דרך xAI, והמסך הראה רק "לא הצלחתי להשלים את הפעולה" — לא הסוכן ולא הבעלים
 * ידעו למה. כאן: סוג התקלה, הודעה ברורה לפי מי שרואה אותה, ומשימה אחת פתוחה לבעלים כשנגמר הקרדיט.
 */
import { randomUUID } from "node:crypto";
import { getSql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { israelYmd } from "@/lib/mes/rules/dates";

export type PhotoAiTrouble = "credit" | "access" | "timeout" | null;

/** 402 / "credit balance" — נגמר הקרדיט; 401/403 או "לא זמין עכשיו" — ה־Gateway סירב; פסק זמן; אחרת — לא תקלת AI */
export function photoAiTrouble(e: unknown): PhotoAiTrouble {
  const text = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  if (/\b402\b|credit balance/i.test(text)) return "credit";
  if (/\b40[13]\b|לא זמין עכשיו/.test(text)) return "access";
  if (/TimeoutError|AbortError|timed? ?out/i.test(text)) return "timeout";
  return null;
}

export const AI_CREDIT_TASK = "נגמר הקרדיט ב־AI Gateway — זיהוי מתמונה לא עובד";

/** משימה לבעלים — אחת פתוחה בכל פעם (לא משימה לכל צילום) */
export async function noteAiCredit(plantId: string): Promise<void> {
  const sql = await getSql();
  const today = israelYmd();
  const description = [
    "ה־AI Gateway של Vercel מחזיר 402: אין יתרה. להוסיף קרדיט: Vercel → AI Gateway → Credits.",
    "עד אז: זיהוי קופסה מתמונה עובר למודל הגיבוי של xAI (grok, ישירות — פחות מדויק בתמונות; בלי מפתח xAI — לא עובד, והסוכן מתבקש לבחור מהאטלס); קריאת הזמנות עוברת ל־xAI ישירות.",
  ].join("\n");
  await sql`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
    select ${randomUUID()}, ${plantId}, ${AI_CREDIT_TASK}, ${description}, 'todo', 'high', 'owner', ${today}::date, ${today}::date, 'GOLD FLOW'
    where not exists (select 1 from tasks where plant_id = ${plantId} and title = ${AI_CREDIT_TASK} and status <> 'done')
  `;
}

/**
 * מודל הגיבוי לתמונות כשה־Gateway מסרב (בעלים, 23.10: "אם נגמר הקרדיט אתה יכול לפנות ישירות ל xai לא דרך vercel"):
 * grok 4.1 המהיר — המודל של xAI שבהשוואת המודלים (grok 4.5 נתקע בתמונות). ישירות ל־xAI עם המפתח שלו.
 */
export const XAI_PHOTO_MODEL = "spacexai/grok-4.1-fast-non-reasoning";
export const BACKUP_NOTE = "זוהה במודל הגיבוי (grok) — כדאי לבדוק את המידות.";

type Nest = typeof import("@/lib/nest/nest.server");
type PhotoImage = { bytes: Buffer; mediaType: string };

/**
 * זיהוי מתמונה עם גיבוי: המודל של המפעל (בדרך כלל Claude דרך ה־Gateway); ה־Gateway מסרב (אין קרדיט / הרשאה) ויש
 * מפתח ל־xAI — אותן תמונות שוב במודל של xAI, עם ה־SKILL שלו (התיקון במידות של Claude לא מתאים ל־grok). backup — שם
 * מודל הגיבוי כשהוא ענה. נכשל גם הגיבוי (או אין מפתח) — השגיאה הברורה של photoFailure.
 */
export async function photoWithBackup(
  n: Nest,
  images: PhotoImage[],
  plantId: string,
  model: string,
  skill: Awaited<ReturnType<typeof import("@/lib/mes/ai/photo-bench.server").getSkill>>,
  who: "agent" | "staff",
): Promise<{ reply: Awaited<ReturnType<Nest["photoSuggest"]>>; backup: string }> {
  try {
    return { reply: await n.photoSuggest(images, undefined, model, undefined, skill), backup: "" };
  } catch (e) {
    const trouble = photoAiTrouble(e);
    const { modelId, xaiAvailable } = await import("@/lib/mes/ai/client");
    if ((trouble === "credit" || trouble === "access") && !modelId(model).startsWith("spacexai/") && xaiAvailable()) {
      console.error("[photo-ai]", trouble, "→ xAI backup", e instanceof Error ? e.message : e);
      if (trouble === "credit") await noteAiCredit(plantId).catch((err) => console.error("[photo-ai] owner task", err));
      const { getSkill } = await import("@/lib/mes/ai/photo-bench.server");
      try {
        return { reply: await n.photoSuggest(images, undefined, XAI_PHOTO_MODEL, undefined, await getSkill(plantId, XAI_PHOTO_MODEL)), backup: XAI_PHOTO_MODEL };
      } catch (e2) {
        throw await photoFailure(e2, plantId, who);
      }
    }
    throw await photoFailure(e, plantId, who);
  }
}

/**
 * השגיאה שהמשתמש רואה: agent — סוכן שטח (בלי פרטי חיוב, עם הדרך להמשיך: האטלס); staff — עובדי המפעל (מה קרה ואיפה
 * מתקנים). תקלה שאינה של ה־AI — חוזרת כמו שהיא (ההודעה הכללית).
 */
export async function photoFailure(e: unknown, plantId: string, who: "agent" | "staff"): Promise<unknown> {
  const trouble = photoAiTrouble(e);
  if (!trouble) return e;
  console.error("[photo-ai]", trouble, e instanceof Error ? e.message : e);
  if (trouble === "credit") await noteAiCredit(plantId).catch((err) => console.error("[photo-ai] owner task", err));
  if (who === "agent")
    return new MesError(
      trouble === "timeout"
        ? "הזיהוי מהתמונה לקח יותר מדי זמן. נסו שוב, או בחרו את סוג הקופסה מהאטלס והזינו את המידות"
        : "זיהוי מהתמונה לא זמין כרגע. בחרו את סוג הקופסה מהאטלס והזינו את המידות",
    );
  return new MesError(
    trouble === "credit"
      ? "זיהוי מתמונה לא זמין: נגמר הקרדיט ב־AI Gateway (Vercel → AI Gateway → Credits). בינתיים — ממידות או מקובץ סכין"
      : trouble === "access"
        ? "זיהוי מתמונה לא זמין עכשיו: ה־AI Gateway סירב. בינתיים — ממידות או מקובץ סכין"
        : "הזיהוי מהתמונה לקח יותר מדי זמן — נסו שוב",
  );
}
