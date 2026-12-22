/**
 * החלקים המשותפים של מחסן המבלטים (dies / die-locations / dot-defaults / die-fill): בלי יבוא מהם, כדי שלא יהיה מעגל.
 * (audit 2026-12, PR-10)
 */
import { parseSpec } from "@/lib/mes/catalog";
import { canWriteDies } from "@/lib/mes/rules/die-access";
import type { LocPlace } from "@/lib/mes/rules/die-locations";
import { dieInText, dotKey, dotOfItemCode, dotsInText } from "@/lib/mes/rules/dies";
import { MesError, parseCenterTraits, requireManager, type Member } from "./core";

/** שינוי במחסן: ייצור / קדם דפוס / בעלים בלבד (dies.read לא נותנת כתיבה) */
export function requireDieWrite(member: Member): void {
  requireManager(member);
  if (!canWriteDies(member)) throw new MesError("הפעולה הזו לא בתפקיד שלך");
}

export type LocationQuestion = { die: LocPlace[]; strip: LocPlace[] };
export function parseQuestion(raw: string | null): LocationQuestion | null {
  if (!raw) return null;
  try {
    const q = JSON.parse(raw) as Partial<LocationQuestion>;
    const out = { die: Array.isArray(q.die) ? q.die : [], strip: Array.isArray(q.strip) ? q.strip : [] };
    return out.die.length || out.strip.length ? out : null;
  } catch {
    return null;
  }
}

/**
 * כל ה־DOT של הזמנה (מפתחות): מאפיין השטאנץ / המפרט, DOT שכתוב בתיאור או בפרטים, ומק״ט שהוא DOT ("DOT68997").
 * לזיהוי "חוזר" ולהצעת העתקה גם כשהמק״ט החדש שונה מהישן.
 */
export function jobDotKeys(row: { item_code?: string | null; description?: string | null; details?: string | null; center_traits?: string | null; spec?: string | null }): string[] {
  const keys = new Set<string>();
  const own = dotKey(jobDot(row.center_traits ?? null, row.spec ?? null));
  if (own) keys.add(own);
  for (const k of dotsInText(`${row.description ?? ""} ${row.details ?? ""}`)) keys.add(k);
  // "מבלט: DGLW6583" — מבלט בלי DOT לפני המספר
  for (const text of [row.description, row.details]) {
    const k = dotKey(dieInText(text));
    if (k) keys.add(k);
  }
  const fromCode = dotOfItemCode(row.item_code);
  if (fromCode) keys.add(fromCode);
  return [...keys];
}

/** ה־DOT של פקע: מאפיין השטאנץ, ואם אין — מהמפרט */
export function jobDot(traits: string | null, spec: string | null): string {
  const dot = (parseCenterTraits(traits).die?.dot ?? "").trim();
  return dot || (parseSpec(spec ?? "").dieTool ?? "").trim();
}
