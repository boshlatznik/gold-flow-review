/**
 * שדות התחנות במפעל חדש (אשף ההקמה, the owner 9.12: "אתה תציע את מה שאצלי היום, אבל יש אופציה להוספה או הסרה").
 * ההצעה = ההגדרות של מפעל הייחוס (תוויות, סוגים, אפשרויות, "עובד יכול לשנות", סדר) — רק הגדרות, אף פעם ערכים של פקעות.
 * טהור: בלי מסד.
 */
import type { TraitControl, TraitField, TraitStore } from "@/lib/mes/traits";

/** הסוגים שהמשתמש בוחר באשף: טקסט / מספר / רשימה / כן־לא / מחסן */
export type SetupKind = "text" | "number" | "list" | "yesno" | "store";

export const YES_NO = ["לא", "כן"];

/** העתק של ההגדרה בלבד: רק המאפיינים של TraitField, בלי שום דבר אחר שהגיע מהשורה */
export function definitionOf(f: TraitField): TraitField {
  return {
    key: f.key,
    label: f.label,
    control: f.control,
    ...(f.options?.length ? { options: [...f.options] } : {}),
    ...(f.spec ? { spec: f.spec } : {}),
    ...(f.control === "store" && f.store ? { store: f.store } : {}),
    workerEdit: Boolean(f.workerEdit),
  };
}

export function kindOf(f: Pick<TraitField, "control" | "options">): SetupKind {
  if (f.control === "store") return "store";
  if (f.control === "number") return "number";
  if (f.control === "combo") {
    const o = f.options ?? [];
    return o.length === 2 && o[0] === YES_NO[0] && o[1] === YES_NO[1] ? "yesno" : "list";
  }
  return "text";
}

/** סוג מהמסך → מה ש־saveTraitFields מקבל */
export function controlOf(kind: SetupKind, options: string[], store: TraitStore | undefined): { control: TraitControl; options: string[]; store?: TraitStore } {
  if (kind === "yesno") return { control: "combo", options: [...YES_NO] };
  if (kind === "list") return { control: "combo", options };
  if (kind === "store") return { control: "store", options: [], store: store ?? "pantone" };
  return { control: kind, options: [] };
}
