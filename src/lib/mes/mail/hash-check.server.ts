/**
 * בדיקת חשבשבת להזמנה שממתינה בתור האישורים — הצד של השרת (הכללים: hash-check.ts).
 *
 * • hashConnected — המפעל מחובר לחשבשבת: יש לו מפתח של הסוכן בשרת (hash_sync). מפעל בלי חיבור (מפעל ניסיון, מפעל חדש) —
 *   אין בדיקה ואין חובה, והכל כמו שהיה.
 * • runHashCheck — שואל את הסוכן בשרת (קריאה בלבד, סוג "search" הקיים) על כל מספר, ומחזיר מה נמצא.
 *   הסוכן לא פנה לאחרונה — "לא ענתה" מיד, בלי לחכות. פנה — מחכים לו כמו כל דוח (עד כדקה וחצי כשהוא מתעורר).
 *
 * לא עושה: לא כותב לחשבשבת, לא רץ בזמן משיכת המייל ולא רץ לבד בטעינת הדף — רק כשמנהל מבקש (api/mail.ts hashCheckProposal).
 */
import { getSql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { hashAgentOnline, shapeHashAnswer, type HashAnswers } from "@/lib/mes/rules/hash-query";
import { checkNumbers, HASH_SEARCH_CAP, hashCheckState, matchDocs, searchText, type HashCheck, type SearchDoc } from "@/lib/mes/mail/hash-check";

export async function hashConnected(plantId: string): Promise<boolean> {
  const sql = await getSql();
  const rows = await sql<{ on: boolean }>`select exists (select 1 from hash_sync where plant_id = ${plantId} and token_hash <> '') as on`;
  return Boolean(rows[0]?.on);
}

let waitMs: number | null = null;
/** לבדיקות: כמה מחכים לסוכן. null — כמו כל דוח (answerWaitMs) */
export function useHashCheckWait(ms: number | null) {
  waitMs = ms;
}

const OFFLINE = "השרת של חשבשבת לא מחובר כרגע";

export async function runHashCheck(
  plantId: string,
  userId: string,
  by: string,
  order: { orderNo?: string | null; customerPo?: string | null } | null | undefined,
  customer: { name: string; accountKey?: string },
  opts: { waitMs?: number } = {},
): Promise<HashCheck> {
  const base = { at: new Date().toISOString(), by, docs: [] };
  const orderNos = checkNumbers(order);
  if (!orderNos.length) return { ...base, orderNos, state: "no_number" };
  const hq = await import("@/lib/mes/hash-query.server");
  const seen = await hq.hashAgentSeen(plantId);
  if (!hashAgentOnline(new Date(), seen?.at ?? null)) return { ...base, orderNos, state: "unreachable", note: OFFLINE };
  const found: SearchDoc[] = [];
  let capped = false;
  for (const no of orderNos) {
    const q = searchText(no);
    if (q.length < 2) continue;
    const params = { kind: "search", q, all: true } as const;
    const id = await hq.enqueueHashQuery(plantId, userId, params, { all: true });
    const { answer } = await hq.awaitHashAnswer(id, userId, opts.waitMs ?? waitMs ?? (await hq.answerWaitMs(plantId)));
    if (!answer) return { ...base, orderNos, state: "unreachable", note: "חשבשבת לא ענתה בזמן" };
    if (!answer.ok) return { ...base, orderNos, state: "unreachable", note: String(answer.error).slice(0, 160) };
    const docs = (shapeHashAnswer(params, answer.data, israelYmd()) as HashAnswers["search"]).docs;
    if (docs.length >= HASH_SEARCH_CAP) capped = true;
    for (const d of docs) found.push({ typeName: d.typeName, number: d.number, date: d.date, accountKey: d.accountKey, accountName: d.accountName, customerPo: d.customerPo, cancelled: d.cancelled });
  }
  const docs = matchDocs(orderNos, found, customer);
  const state = hashCheckState(docs);
  return { ...base, orderNos, state, docs, ...(capped && state === "none" ? { capped: true } : {}) };
}
