/**
 * הודעת הסירוב כשמשטח כבר בשיוך אחר (תכנון "הזמנה אחת, שני יעדים", the owner 4.12 דרך ה־CTO): מי מחזיק, מתי, ומה אפשר לפתוח.
 * "‏245360/2 יצא בתעודה M00412/26 (נחתמה 09:20). לא נוסף לטיוטה." / "‏245361/1 בטיוטה פתוחה של אבי (09:41)". טהור: מפתח t() ומשתנים.
 * הרטט: דפוס נפרד לסירוב שיוך, שונה מהצלחה ומסירוב רגיל (בדפדפן; באפליקציה — הטון "bad" של scan.feedback).
 */
import { fmtTime, israelYmd, ymdShort } from "./dates";

export type ClaimKind = "note" | "officeDraft" | "workerDraft";
export type ClaimFacts = { kind: ClaimKind; status: string; docNo: string; holder: string; at: string };
export type ClaimKey = "claim.noteSigned" | "claim.noteIssued" | "claim.officeDraft" | "claim.workerDraft";

/** השעה של השיוך: "09:20" היום, "03.12 09:20" ביום אחר, "" בלי שעה */
export function claimWhen(iso: string, now = new Date()): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const day = israelYmd(at);
  if (day === israelYmd(now)) return fmtTime(at);
  return `${ymdShort(day)} ${fmtTime(at)}`;
}

/** המפתח והמשתנים (pallet נכנס מהמסך, בשם המשטח המתורגם) */
export function claimMessage(c: ClaimFacts, now = new Date()): { key: ClaimKey; vars: { doc: string; who: string; at: string } } {
  const vars = { doc: c.docNo, who: c.holder, at: claimWhen(c.at, now) };
  if (c.kind === "workerDraft") return { key: "claim.workerDraft", vars };
  if (c.kind === "officeDraft") return { key: "claim.officeDraft", vars };
  return { key: c.status === "shipped" ? "claim.noteSigned" : "claim.noteIssued", vars };
}

/** דפוסי רטט (ms): הצלחה, אזהרה, סירוב, וסירוב שיוך — כל אחד שונה, כדי שעובד עם כפפות ירגיש בלי להסתכל */
export const BUZZ = { ok: [60], warn: [60, 60, 60], bad: [120, 60, 120], claimed: [250, 80, 250, 80, 250] } as const;
export type BuzzTone = keyof typeof BUZZ;
export function buzz(tone: BuzzTone): void {
  if (typeof navigator !== "undefined") navigator.vibrate?.([...BUZZ[tone]]);
}
