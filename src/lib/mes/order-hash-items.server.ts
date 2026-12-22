/**
 * הפריטים של הזמנה מול חשבשבת, בפתיחת הזמנה / שינוי הזמנה / בדיקת הזמנה מהמייל (בעלים 25.11.2026, rules/order-hash-checks.ts).
 *
 * קריאה בלבד, דרך ממסר השאילתות הקיים (hash-query.server.ts, הסוג "item" — אותה שאילתה של מסך חשבשבת, בלי שינוי בסוכן בשרת):
 *   • found — הסוכן ענה ויש לפריט מסמכים בחשבשבת, או שתעודה עם המק״ט כבר נקלטה שם ונבדקה (deliveries.hash_check = 'ok')
 *   • missing — הסוכן ענה, ואין לפריט אף מסמך
 *   • unknown — המפעל לא מחובר, הסוכן לא פנה לאחרונה, לא ענה בזמן או ענה בשגיאה. "לא ידוע" לא שואל ולא חוסם (תמיד אפשר לשמור)
 * הסוכן בשרת בודק במסמכי ההזמנות (מ־2020). פריט שכרטיס שלו נפתח בחשבשבת בלי שום הזמנה עליו ייראה "חסר": השאלה רק מציעה, ומה שנפתח בפועל
 * נקבע בשליחת התעודה (hash-sync.server.ts) לפי רשימת הפריטים שהסוכן קורא שם.
 */
import { getSql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { hashAgentOnline, shapeHashAnswer, type HashAnswers } from "@/lib/mes/rules/hash-query";
import type { HashItemState } from "@/lib/mes/rules/order-hash-checks";

/** כמה מחכים לתשובה בשמירת הזמנה: מי ששומר לא נתקע על חשבשבת. לא ענתה — "לא ידוע" */
const WAIT_MS = 8_000;
let waitMs: number | null = null;
/** לבדיקות: כמה מחכים לסוכן. null — ברירת המחדל */
export function useItemCheckWait(ms: number | null) {
  waitMs = ms;
}

/** מצב כל מק״ט (המפתח באותיות קטנות). אותו מק״ט פעמיים — שאלה אחת */
export async function hashItemStates(plantId: string, userId: string, codes: string[], opts: { waitMs?: number } = {}): Promise<Record<string, HashItemState>> {
  const keys = [...new Map(codes.map((c) => [c.trim().toLowerCase(), c.trim()])).entries()].filter(([k]) => k);
  const out: Record<string, HashItemState> = Object.fromEntries(keys.map(([k]) => [k, "unknown" as HashItemState]));
  if (!keys.length) return out;
  const sql = await getSql();
  const connected = (await sql<{ on: boolean }>`select exists (select 1 from hash_sync where plant_id = ${plantId} and token_hash <> '') as on`)[0]?.on;
  if (!connected) return out;
  // תעודה עם המק״ט שכבר נקלטה בחשבשבת ונבדקה שם: הכרטיס קיים, בלי לשאול
  const sent = await sql<{ code: string }>`
    select distinct lower(trim(l.item_code)) as code from delivery_lines l join deliveries d on d.id = l.delivery_id
    where d.plant_id = ${plantId} and d.hash_check = 'ok'
      and lower(trim(l.item_code)) in (select jsonb_array_elements_text(${JSON.stringify(keys.map(([k]) => k))}::jsonb))
  `;
  for (const r of sent) out[r.code] = "found";
  const ask = keys.filter(([k]) => out[k] !== "found");
  if (!ask.length) return out;
  const hq = await import("@/lib/mes/hash-query.server");
  const seen = await hq.hashAgentSeen(plantId);
  if (!hashAgentOnline(new Date(), seen?.at ?? null)) return out;
  const wait = opts.waitMs ?? waitMs ?? WAIT_MS;
  // לתור אחד אחרי השני (אין כתיבה אטומית בזיכרון הזמני: שתי בקשות באותו רגע דורסות זו את זו), ואז מחכים לכל התשובות יחד
  const queued: { k: string; id: string; params: { kind: "item"; key: string } }[] = [];
  for (const [k, code] of ask) {
    // קיום פריט בלבד, לא נתונים: ההיקף הוא כל המפעל (גם לסוכן מכירות), והמסך מקבל רק קיים / חסר
    const params = { kind: "item", key: code } as const;
    try {
      queued.push({ k, id: await hq.enqueueHashQuery(plantId, userId, params, { all: true }), params });
    } catch {
      // תקלה בממסר: לא ידוע
    }
  }
  await Promise.all(
    queued.map(async ({ k, id, params }) => {
      try {
        const { answer } = await hq.awaitHashAnswer(id, userId, wait);
        if (!answer || !answer.ok) return;
        const item = shapeHashAnswer(params, answer.data, israelYmd()) as HashAnswers["item"];
        out[k] = item.rows.length ? "found" : "missing";
      } catch {
        // תקלה בממסר: לא ידוע
      }
    }),
  );
  return out;
}
