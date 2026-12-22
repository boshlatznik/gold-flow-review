/**
 * הוראות השטאנץ של פקע — מה חסר ומאיפה משלימים (בלי לדרוס ערך שקיים):
 * • מהמבלט במחסן: מיקום המבלט, פירוק ומיקום הפירוק. מבלט שרשום בכתיב אחר (MY171593 בפקעות, 171593 בקובץ) — אותו מבלט.
 * • מהפקע המקשרת (linked), ואם אין לה הוראות שטאנץ — מהפקע האחרונה עם אותו מבלט (מהישנה או מהחדשה):
 *   מידה סכין, פירוק, מיקום הפירוק, עבודה חוזרת, גובה משטח, הבלטה, סוג משטח, הערות.
 * • מיקום המבלט: מהמחסן; אין שם — המיקום שנרשם בפקע המקשרת / הקודמת עם אותו מבלט.
 * planDieFill מחשב בלבד (גם לבדיקה); fillJobDefaults (dot-defaults) כותב — וגם מוצא את המבלט לבד כשאין DOT בהוראות.
 */
import type { Sql } from "@/lib/db";
import { DIE_STATUS, dieDigits, dotKey, isDieStatus, sameDie } from "@/lib/mes/rules/dies";
import { jobDot } from "./die-common";
import { parseCenterTraits } from "./core";

/** השדות שעוברים מהפקע המקשרת / הקודמת עם אותו מבלט (מיקום המבלט — מהמחסן, לא מפקע אחרת) */
export const DIE_COPY = ["knife", "strip", "stripPlace", "repeat", "palletHeight", "emboss", "pallet", "note"] as const;
export const DIE_COPY_LABEL: Record<(typeof DIE_COPY)[number], string> = {
  knife: "מידה סכין",
  strip: "פירוק",
  stripPlace: "מיקום הפירוק",
  repeat: "עבודה חוזרת",
  palletHeight: "גובה משטח",
  emboss: "הבלטה",
  pallet: "סוג משטח",
  note: "הערות",
};

export type DieRecord = { dot: string; key: string; status: string; location: string; strip: string; stripLocation: string; knife: string; alias: string };

const has = (v: unknown) => typeof v === "string" && v.trim() !== "";

/** המבלט במחסן (לא נזרק), כולל כתיב אחר של אותו מספר: מה שחסר ברשומה אחת נלקח מהשנייה */
export async function dieRecordFor(sql: Sql, plantId: string, key: string): Promise<DieRecord | null> {
  if (!key) return null;
  const digits = dieDigits(key);
  const rows = await sql<{ dot: string; dot_key: string; status: string; location: string; strip: string; strip_location: string; knife: string }>`
    select dot, dot_key, status, location, strip, strip_location, knife from dies
    where plant_id = ${plantId} and status <> 'scrapped' and (dot_key = ${key} or (${digits} <> '' and dot_key like '%' || ${digits}))
  `;
  const exact = rows.find((r) => r.dot_key === key);
  const aliases = rows.filter((r) => r.dot_key !== key && sameDie(r.dot_key, key));
  const base = exact ?? aliases[0];
  if (!base) return null;
  const pick = (f: (r: (typeof rows)[number]) => string) => [base, ...aliases].map(f).find(has) ?? "";
  const withPlace = [base, ...aliases].find((r) => has(r.location));
  return {
    dot: base.dot,
    key: base.dot_key,
    status: (withPlace ?? base).status,
    location: pick((r) => r.location),
    strip: pick((r) => r.strip),
    stripLocation: pick((r) => r.strip_location),
    knife: pick((r) => r.knife),
    alias: aliases.map((r) => r.dot).join(", "),
  };
}

export function dieStatusLabel(status: string): string {
  return isDieStatus(status) ? DIE_STATUS[status] : status;
}

export type DieSource = { woNo: string; why: "linked" | "same-die"; values: Record<string, string> };

/** מאיפה משלימים: הפקע המקשרת (אם יש לה הוראות שטאנץ), אחרת הפקע האחרונה עם אותו מבלט */
export async function dieSourceFor(sql: Sql, plantId: string, woId: string, key: string, linked: string): Promise<DieSource | null> {
  const pickValues = (raw: string | null) => {
    const die = parseCenterTraits(raw).die ?? {};
    const out: Record<string, string> = {};
    for (const f of DIE_COPY) if (has(die[f])) out[f] = String(die[f]).trim();
    // מיקום המבלט בפקע הקודמת — רק לגיבוי, כשבמחסן אין מיקום (planDieFill)
    if (has(die.diePlace)) out.diePlace = String(die.diePlace).trim();
    return out;
  };
  if (linked.trim()) {
    const l = (await sql<{ wo_no: string; center_traits: string | null }>`
      select w.wo_no, o.center_traits from work_orders w join orders o on o.id = w.order_id
      where w.plant_id = ${plantId} and w.wo_no = ${linked.trim()} and w.id <> ${woId} limit 1
    `)[0];
    const values = l ? pickValues(l.center_traits) : {};
    if (l && Object.keys(values).length) return { woNo: l.wo_no, why: "linked", values };
  }
  if (!key) return null;
  const digits = dieDigits(key) || key;
  const rows = await sql<{ wo_no: string; center_traits: string | null; spec: string | null }>`
    select w.wo_no, o.center_traits, o.spec from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.id <> ${woId} and w.status <> 'cancelled'
      and (o.center_traits ilike '%' || ${digits} || '%' or o.spec ilike '%' || ${digits} || '%')
    order by w.created_at desc limit 200
  `;
  for (const r of rows) {
    if (!sameDie(dotKey(jobDot(r.center_traits, r.spec)), key)) continue;
    const values = pickValues(r.center_traits);
    if (Object.keys(values).length) return { woNo: r.wo_no, why: "same-die", values };
  }
  return null;
}

export type DieFill = { die: DieRecord | null; source: DieSource | null; set: Record<string, string> };

/** מה ייכנס להוראות השטאנץ של הפקע (רק שדות ריקים) */
export async function planDieFill(sql: Sql, plantId: string, woId: string, die: Record<string, unknown>, key: string, linked: string): Promise<DieFill> {
  const rec = await dieRecordFor(sql, plantId, key);
  const set: Record<string, string> = {};
  const empty = (f: string) => !has(die[f]) && !has(set[f]);
  if (rec) {
    if (empty("diePlace") && rec.location) set.diePlace = rec.location;
    if (empty("strip") && rec.strip) set.strip = rec.strip;
    if (empty("stripPlace") && rec.stripLocation) set.stripPlace = rec.stripLocation;
  }
  const source = await dieSourceFor(sql, plantId, woId, key, linked);
  if (source) for (const f of DIE_COPY) if (empty(f) && source.values[f]) set[f] = source.values[f];
  // במחסן אין מיקום (או המבלט לא רשום) — המיקום שנרשם בפקע הקודמת עם המבלט (משתמש, 18.10.2026: "צריך להציג את מיקום המבלט אם קיים")
  if (empty("diePlace") && !rec?.location && source?.values.diePlace) set.diePlace = source.values.diePlace;
  return { die: rec, source, set };
}
