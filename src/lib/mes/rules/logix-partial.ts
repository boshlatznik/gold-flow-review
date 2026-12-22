/**
 * LOGIX שלב 3 (תוכנית LOGIX, צעד ז: "מסירה חלקית וקליטת נייר, קודם במשאית אחת לשבוע"). כללים טהורים, גם לדפדפן וגם לבדיקות.
 *
 * - המתג במפעל (truck_settings.logix_partial): off (ברירת מחדל, כמו היום) · trial (רק משאית שבניסיון, driver_devices.logix_trial_until) · on.
 * - מסירה חלקית: לכל שורה כמה נמסר ולמה. היתרה חוזרת למלאי (תיקון מלאי שאפשר לבטל). qty של השורה לא משתנה.
 * - שער חשבשבת (החלטת בעלים 3): תעודה עוברת לחשבשבת רק אחרי חתימה, או אישור מנהל בלי חתימה. מתג נפרד (logix_hash_gate).
 *   "סומנה כנמסרה" ביד (manual) ו"סופק לפי חשבשבת" (hash) הם לא חתימה (Codex: pod_signed_at לבד לא נחשב חתימה).
 */

export type LogixMode = "off" | "trial" | "on";
export const LOGIX_MODES: LogixMode[] = ["off", "trial", "on"];
export const isLogixMode = (v: unknown): v is LogixMode => typeof v === "string" && (LOGIX_MODES as string[]).includes(v);

/** החלטת בעלים 8 (22.11): תעודה לא חתומה היא חריג אחרי 72 שעות */
export const PAPER_HOURS_DEFAULT = 72;
/** "קודם במשאית אחת לשבוע" */
export const TRIAL_DAYS = 7;

export const PARTIAL_REASONS = ["הלקוח קיבל פחות", "חסר במשאית", "פגום", "הלקוח החזיר", "אחר"] as const;
export const isPartialReason = (v: unknown): boolean => typeof v === "string" && (PARTIAL_REASONS as readonly string[]).includes(v);

/** המתג דולק למשאית הזו היום? trial = רק עד התאריך של המשאית (כולל) */
export function partialOn(mode: LogixMode, trialUntil: string | null | undefined, today: string): boolean {
  if (mode === "on") return true;
  if (mode !== "trial" || !trialUntil) return false;
  return String(trialUntil).slice(0, 10) >= today;
}

export type PartialLineIn = { lineId: string; delivered: number; reason: string };
export type NoteLine = { id: string; qty: number };

/**
 * מה הנהג הקליד, מול שורות התעודה. מחזיר רק שורות שנמסר בהן פחות מהשורה, או שגיאה בעברית.
 * שורה שלא נשלחה = נמסרה במלואה. כמות שלמה, בין 0 לכמות בשורה. 0 בכל השורות = לא נמסר (זה "לא נמסר", לא מסירה חלקית).
 */
export function readPartial(input: unknown, lines: NoteLine[]): { ok: true; lines: PartialLineIn[] } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: "חסרות השורות" };
  const byId = new Map(lines.map((l) => [l.id, l]));
  const out: PartialLineIn[] = [];
  const seen = new Set<string>();
  for (const raw of (input as Record<string, unknown>[]).slice(0, 60)) {
    const lineId = typeof raw?.lineId === "string" ? raw.lineId : "";
    const line = byId.get(lineId);
    if (!line) return { ok: false, error: "שורה שלא בתעודה" };
    if (seen.has(lineId)) return { ok: false, error: "אותה שורה פעמיים" };
    seen.add(lineId);
    const delivered = raw.delivered;
    if (typeof delivered !== "number" || !Number.isInteger(delivered) || delivered < 0 || delivered > line.qty) return { ok: false, error: `כמות לא תקינה: בין 0 ל־${line.qty}` };
    if (delivered === line.qty) continue;
    if (!isPartialReason(raw.reason)) return { ok: false, error: "בוחרים סיבה לכל שורה שנמסרה חלקית" };
    out.push({ lineId, delivered, reason: String(raw.reason) });
  }
  if (out.length && lines.every((l) => out.find((o) => o.lineId === l.id)?.delivered === 0)) return { ok: false, error: "לא נמסר כלום: זה \"לא נמסר\", לא מסירה חלקית" };
  return { ok: true, lines: out };
}

/** שיטות POD שאינן חתימה: סימון ביד ו"סופק לפי חשבשבת" */
export const NOT_A_SIGNATURE = ["manual", "hash"] as const;

export type GateNote = { kind: string; status: string; podName: string; podMethod: string; hashReleaseAt: string | null };

/**
 * שער חשבשבת: למה התעודה עוד לא עוברת, או null. אותו כלל כמו התנאי ב־SQL (gateSql בשרת; בדיקה שומרת ששניהם מסכימים).
 * חיוב (charge) הוא לא מסירה, ולא נעצר כאן.
 */
export function hashGateBlock(n: GateNote): string | null {
  if (n.kind !== "note") return null;
  if (n.hashReleaseAt) return null;
  if (n.status === "shipped" && n.podName !== "" && !(NOT_A_SIGNATURE as readonly string[]).includes(n.podMethod)) return null;
  if (n.status === "shipped") return "סומנה כנמסרה בלי חתימה: צריך אישור מנהל לשליחה";
  return "עוד לא נחתמה";
}
