/**
 * מאפייני פקע מהמערכת הישנה (tbl_d_PO, 78 התגים שבשימוש) → מאפייני התחנות במערכת החדשה.
 * המיפוי אושר בתחנות (2026-10-04): כל תג לתחנה שלו; ערך כמו שנכתב; "לא" וריק לא נכנסים;
 * שדה טקסט חופשי (*_NOTE, PK_OTH, CU_SIZE, WI_WID, GL_PLN) הופך להוראה לתחנה; תג בלי מאפיין מקביל — מאפיין חדש
 * בתחנה (traits.ts), ובלי תווית בישנה — שם התג עצמו.
 *
 * לא עושה: לא כותב למסד (sync.server.ts) ולא מתרגם ערכים.
 */
import { CENTER_TRAITS } from "@/lib/mes/traits";
import { MAX_CUT } from "@/lib/mes/rules/rework";
import type { OrderSpec, SpecKey } from "@/lib/mes/catalog";
import type { StationNote } from "@/lib/mes/note-ai";

/** hidden — נשמר בהזמנה (ערך מהישנה) אבל השדה לא מוצג בהוראות */
type Target = { center: string; key?: string; note?: true; hidden?: true };

/** תג → תחנה ומאפיין (או הוראה לתחנה) */
export const TAG_MAP: Record<string, Target> = {
  // נייר (PT_PP)
  PP_GRM: { center: "paper", key: "gsm" },
  PP_BUL: { center: "paper", key: "material" },
  PP_DIR: { center: "paper", key: "grain" },
  PP_SAPAK: { center: "paper", key: "vendor" },
  PP_SIZE: { center: "paper", key: "sheetSize" },
  PP_SZ: { center: "paper", key: "specialSize" },
  PP_NOTE: { center: "paper", note: true },
  // קדם דפוס (PT_KODAK)
  PT_REPT: { center: "prepress", key: "repeatPlates" },
  // הדפסה (PT_PRINT)
  PR_CLR: { center: "print", key: "pantones" },
  PR_LAC: { center: "print", key: "varnish" },
  PR_DOU: { center: "print", key: "double" },
  PR_PRC: { center: "print", key: "process" },
  PR_DRY: { center: "print", key: "dry" },
  PR_SUR: { center: "print", key: "pallet" },
  PR_HEG: { center: "print", key: "palletHeight" },
  PR_NOTE: { center: "print", note: true },
  // פויל (PT_FOL)
  FO_CLR: { center: "foil", key: "type" },
  FO_COLOR: { center: "foil", key: "shade" },
  FO_PRM: { center: "foil", key: "press" },
  FO_JUM: { center: "foil", key: "block" },
  FO_WID: { center: "foil", key: "width" },
  FO_GLL: { center: "foil", key: "FO_GLL" },
  FO_GLU: { center: "foil", key: "FO_GLU" },
  FO_RWK: { center: "foil", key: "repeat" },
  FO_NOTE: { center: "foil", note: true },
  // UV (PT_UV)
  UV_TYP: { center: "uv", key: "type" },
  UV_HEG: { center: "uv", key: "raised" },
  UV_GLU: { center: "uv", key: "film" },
  UV_URG: { center: "uv", key: "urgency" },
  // למינציה (PT_LM)
  LM_TYP: { center: "lam", key: "type" },
  LM_WID: { center: "lam", key: "width" },
  // שטאנץ (PT_ST)
  ST_DOT: { center: "die", key: "dot" },
  ST_KNF: { center: "die", key: "knife" },
  ST_DIS: { center: "die", key: "strip" },
  ST_RWK: { center: "die", key: "repeat" },
  ST_HEG: { center: "die", key: "palletHeight" },
  ST_PRM: { center: "die", key: "emboss" },
  ST_SUR: { center: "die", key: "pallet" },
  ST_LCT_PI: { center: "die", key: "diePlace" },
  ST_LCT_SH: { center: "die", key: "stripPlace" },
  // "מיקום" ו"מיקום המבלט" — שדה אחד בחדשה: ST_LCT רק כשאין ST_LCT_PI
  ST_LCT: { center: "die", key: "diePlace" },
  ST_NOTE: { center: "die", note: true },
  // חיתוך (PT_CUT)
  CU_SIZ: { center: "cut", key: "size" },
  CU_PLN: { center: "cut", key: "CU_PLN" },
  CU_SIZE: { center: "cut", note: true },
  // חלונות (PT_WI)
  WI_TYP: { center: "windows", key: "type" },
  WI_STC: { center: "windows", key: "WI_STC" },
  PR_LAC2: { center: "windows", key: "PR_LAC2" },
  WI_WID: { center: "windows", note: true },
  // הצמדה (PT_JO)
  JO_TYP: { center: "mount", key: "type" },
  JO_GAL: { center: "mount", key: "flute" },
  JO_TWO: { center: "mount", key: "backToBack" },
  JO_SIZ: { center: "mount", key: "size" },
  JO_HEG: { center: "mount", key: "palletHeight" },
  JO_NOTE: { center: "mount", note: true },
  // הדבקה (PT_GL)
  GL_TYP: { center: "glue", key: "type" },
  // GL_SYR / GL_MGR / GL_FOL: הערכים נשמרים, השדות מוסתרים (13.10.2026)
  GL_SYR: { center: "glue", key: "GL_SYR", hidden: true },
  GL_MGR: { center: "glue", key: "GL_MGR", hidden: true },
  GL_FOL: { center: "glue", key: "GL_FOL", hidden: true },
  GL_SUR: { center: "glue", key: "pallet" },
  GL_PLN: { center: "glue", note: true },
  // אריזה (PT_PK)
  PK_NUM: { center: "pack", key: "carton" },
  PK_CNM: { center: "pack", key: "perCarton" },
  PK_PNM: { center: "pack", key: "bundling" },
  PK_SUR: { center: "pack", key: "pallet" },
  PK_HEG: { center: "pack", key: "palletHeight" },
  PK_OTH: { center: "pack", note: true },
};

/** נשמרים כמקור לקריאה בלבד (לא שדה עבודה): סוג הפקע והעדיפות בישנה */
const READ_ONLY = { PO_Type: "סוג פקע", OrderPriority: "עדיפות" } as const;
/** לא מיובאים: קדם דפוס עבר להצעת המחיר, Remark תמיד ריק. (CU_SPLIT_GILION — "פ.גיליון" = החיתוך — מיובא: cut) */
export const NOT_IMPORTED = ["PO_PRE_PRESS", "PO_PRE_PRESS_CHILDS", "PO_PRE_PRS_PRODUCE", "PO_REL", "Remark", "Customer_Order_Number"];

/** "לא" וריק — ערך ברירת מחדל, לא נכנס */
export function isDefault(value: string): boolean {
  const v = value.trim();
  return !v || v === "לא";
}

export type MappedTags = {
  traits: Record<string, Record<string, string>>;
  notes: StationNote[];
  spec: Partial<OrderSpec>;
  /** "יח.לגיליון" בישנה (PO_ITEMS_IN_SHEET) — יחידות במבלט; בקומבינציה סך המקומות בגיליון */
  perSheet: number | null;
  /** "פ.גיליון" בישנה (CU_SPLIT_GILION) — החיתוך: לכמה חלקים חותכים את הגיליון (1 = בלי) */
  cut: number | null;
  originalQty: number | null;
  readOnly: string;
  /** תגים שאין להם מיפוי — מדווחים, לא נזרקים בשקט */
  unknown: string[];
};

/** הפרדה בין תגים / בין שם לערך, כמו שהסוכן שולח (תווים שלא מופיעים בנתונים) */
export const TAG_SEP = "‖";
export const KV_SEP = "⇒";

export function parseTagString(raw: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(raw ?? "").split(TAG_SEP)) {
    const at = part.indexOf(KV_SEP);
    if (at <= 0) continue;
    const tag = part.slice(0, at).trim();
    // בישנה השם מופיע גם כ־PO_TYPE (SQL לא מבדיל): שם אחד כאן
    out[tag.toUpperCase() === "PO_TYPE" ? "PO_Type" : tag] = part.slice(at + 1).trim();
  }
  return out;
}

export function mapTags(tags: Record<string, string>): MappedTags {
  const traits: Record<string, Record<string, string>> = {};
  const notes: StationNote[] = [];
  const spec: Partial<OrderSpec> = {};
  const readOnly: string[] = [];
  const unknown: string[] = [];
  let perSheet: number | null = null;
  let cut: number | null = null;
  let originalQty: number | null = null;
  for (const [tag, rawValue] of Object.entries(tags)) {
    const value = rawValue.replace(/\s+/g, " ").trim();
    if (tag === "PO_ITEMS_IN_SHEET") {
      const n = Math.round(Number(value));
      if (n > 0) perSheet = n;
      continue;
    }
    if (tag === "CU_SPLIT_GILION") {
      const n = Math.round(Number(value));
      if (n > 0) cut = Math.min(MAX_CUT, n);
      continue;
    }
    if (tag === "PO_ORIGINAL_QTY") {
      const n = Math.round(Number(value));
      if (n > 0) originalQty = n;
      continue;
    }
    if (tag in READ_ONLY) {
      if (value) readOnly.push(`${READ_ONLY[tag as keyof typeof READ_ONLY]}: ${value}`);
      continue;
    }
    if (NOT_IMPORTED.includes(tag)) continue;
    const target = TAG_MAP[tag];
    if (!target) {
      if (!isDefault(value)) unknown.push(tag);
      continue;
    }
    if (isDefault(value)) continue;
    if (target.note) {
      notes.push({ centerId: target.center, text: value.slice(0, 400) });
      continue;
    }
    const key = target.key!;
    // ST_LCT (מיקום) לא דורס את ST_LCT_PI (מיקום המבלט)
    if (tag === "ST_LCT" && traits[target.center]?.[key]) continue;
    (traits[target.center] ??= {})[key] = value;
    // מאפיין שמקביל לשדה במפרט (חומר, גרמז׳, פויל, למינציה...) — גם במפרט, כדי שיופיע בכל המסכים
    const field = CENTER_TRAITS[target.center]?.find((f) => f.key === key);
    if (field?.spec) spec[field.spec as SpecKey] = value;
  }
  return { traits, notes, spec, perSheet, cut, originalQty, readOnly: readOnly.join(" · "), unknown };
}

/** תחילת ההערה לתחנה של תג בלי מקום (כך בדיקת ההתאמה מבדילה אותה מהוראה רגילה) */
export const LEGACY_NOTE = "מהמערכת הישנה · ";

/** קידומת של תג ישן → התחנה שלו (כמו בכל המיפוי למעלה: GL_ הדבקה, PK_ אריזה…) */
const PREFIX_CENTER: Record<string, string> = { PP: "paper", PT: "prepress", PR: "print", FO: "foil", UV: "uv", LM: "lam", ST: "die", CU: "cut", WI: "windows", JO: "mount", GL: "glue", PK: "pack" };

/**
 * מאפיין מהישנה שאין לו שדה בחדשה (בעלים 31.10.2026: "אם יש מידע שאין לו מיקום טבעי — תשים אותו בהערות של התחנה"):
 * הוראה לתחנה של הקידומת שלו, ובלי קידומת מוכרת — לכל תחנה בניתוב של הפקע (בלי ניתוב — קדם דפוס). הערך כמו שנכתב בישנה.
 */
export function unknownTagNotes(unknown: string[], values: Record<string, string>, route: string[]): StationNote[] {
  const out: StationNote[] = [];
  for (const tag of unknown) {
    const value = (values[tag] ?? "").replace(/\s+/g, " ").trim();
    if (isDefault(value)) continue;
    const text = `${LEGACY_NOTE}${tag}: ${value}`.slice(0, 400);
    const center = PREFIX_CENTER[(tag.split("_")[0] ?? "").toUpperCase()];
    const stations = [...new Set(route.filter((id) => id && id !== "ship"))];
    for (const centerId of center ? [center] : stations.length ? stations : ["prepress"]) out.push({ centerId, text });
  }
  return out;
}
