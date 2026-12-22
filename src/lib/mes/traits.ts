/**
 * שדות המאפיינים של כל תחנה: הקמה, צבע, שטאנץ, הדבקה וכדומה.
 * CENTER_TRAITS — ברירת המחדל. מפעל יכול לנהל את השדות לכל שלב מהמסך (trait_fields, api/trait-fields.ts);
 * מי שקורא הוראות של פקע מקבל את השדות של המפעל (fieldsFor), לא את הרשימה הזו ישירות.
 */
import type { OrderSpec, SpecKey } from "@/lib/mes/catalog";

/** store — בחירה ממחסן (פנטונים / מבלטים) במקום טקסט חופשי */
export type TraitControl = "text" | "combo" | "number" | "store";
export type TraitStore = "pantone" | "die" | "place";

export type TraitField = {
  key: string;
  label: string;
  control: TraitControl;
  options?: string[];
  spec?: SpecKey;
  store?: TraitStore;
  /** עובד שמורשה לתחנה יכול לשנות (מנהל וקדם־דפוס — תמיד) */
  workerEdit?: boolean;
};

export type TraitFieldMap = Record<string, TraitField[]>;

const YN = ["לא", "כן"];

export const CENTER_TRAITS: Record<string, TraitField[]> = {
  paper: [
    { key: "material", label: "סוג הנייר", control: "combo", options: ["דופלקס גב לבן", "דופלקס גב אפור", "בריסטול", "כרומו", "קרטון GC", "נטול עץ", "קרטון דו-גלי לבן"], spec: "material" },
    { key: "grain", label: "כיוון הנייר", control: "combo", options: ["עבר", "לאורך", "לרוחב"], spec: "grain" },
    { key: "gsm", label: "משקל הנייר", control: "number", spec: "gsm" },
    { key: "sheetSize", label: "גודל גיליון", control: "combo", options: ["72/102", "70/100", "50/70", "51/72", "62/85", "34/72", "35/50", "36/51"] },
    { key: "note", label: "הערות מיוחדות", control: "text", spec: "materialNote" },
    { key: "supplier", label: "ספק הנייר", control: "combo", options: ["לא", "מלאי", "להזמנה"], spec: "supplier" },
    // מי סיפק את הנייר (בישנה נרשם כ"מכונה" בתחנת הנייר, למשל ספק יד)
    { key: "vendor", label: "שם ספק הנייר", control: "text" },
    { key: "sheetPrint", label: "גודל גליון להדפסה", control: "combo", options: ["לא", "גיליון סטנדרטי", "מידה מיוחדת"] },
    { key: "specialSize", label: "מידה מיוחדת", control: "text" },
    { key: "knife", label: "מידה סכין", control: "text" },
  ],
  // DOT ומיקום המבלט ברצף (שורה אחת בתצוגה). "מיקום" הישן (ST_LCT) אוחד לתוך "מיקום המבלט" — שדה אחד
  die: [
    { key: "dot", label: "DOT", control: "text", spec: "dieTool" },
    { key: "diePlace", label: "מיקום המבלט", control: "text" },
    { key: "strip", label: "פירוק", control: "combo", options: YN },
    { key: "stripPlace", label: "מיקום מערכת הפירוק", control: "text" },
    // בלי spec: "die" בהזמנה הוא כן/לא של שלב השטאנץ, לא מידה — ממנו הגיע "לא" במידה סכין (בעלים 16.11, 1003352)
    { key: "knife", label: "מידה סכין", control: "text" },
    { key: "note", label: "הערות מיוחדות / תקלות", control: "text" },
    { key: "repeat", label: "עבודה חוזרת", control: "combo", options: YN },
    { key: "palletHeight", label: "גובה משטח", control: "combo", options: YN },
    { key: "emboss", label: "הבלטה", control: "combo", options: YN },
    { key: "pallet", label: "סוג משטח", control: "combo", options: YN },
  ],
  prepress: [
    { key: "approval", label: "אישור גרפי", control: "combo", options: ["ממתין", "אושר", "לתיקון"] },
    { key: "edition", label: "מהדורה", control: "text", spec: "edition" },
    { key: "barcode", label: "ברקוד", control: "text", spec: "barcode" },
    { key: "repeatPlates", label: "לוחות חוזרים", control: "combo", options: YN },
    { key: "note", label: "הערות מיוחדות", control: "text" },
  ],
  print: [
    { key: "face", label: "צבעי פנים", control: "text", spec: "colorsFace" },
    { key: "back", label: "צבעי גב", control: "text", spec: "colorsBack" },
    { key: "pantones", label: "פנטונים", control: "text", spec: "pantones" },
    // הערכת הדפס: כמה קילו ל־1000 גיליון לכל פנטון ("186: 1.5 · 485 C: 0.5") — נשאל בתחנה
    { key: "pantoneKg", label: "צריכת פנטון (ק״ג ל־1000 גיליון)", control: "text" },
    { key: "varnish", label: "לכה", control: "combo", options: ["לא", "לכה מים", "לכה UV", "מט", "מבריק"], spec: "varnish" },
    { key: "double", label: "דו״צ / הדפסה נוספת", control: "combo", options: ["לא", "דו\"צ", "הדפסה נוספת"] },
    { key: "process", label: "פרוצס", control: "combo", options: ["כן", "לא"] },
    { key: "dry", label: "ייבוש", control: "combo", options: YN },
    { key: "pallet", label: "סוג משטח", control: "combo", options: ["לא", "50/70", "80/120", "יורו", "בגודל הנייר"] },
    { key: "palletHeight", label: "גובה משטח / מכונה", control: "combo", options: ["לא", "120 - למינציה", "140 - 102E", "180 - מכונה מוגבהת"] },
    { key: "note", label: "הערות מיוחדות", control: "text", spec: "printNote" },
  ],
  foil: [
    { key: "type", label: "פויל", control: "combo", options: ["לא", "זהב", "כסף", "צבעוני"], spec: "foil" },
    { key: "shade", label: "גוון", control: "text" },
    { key: "press", label: "הטבעה / הבלטה", control: "combo", options: ["הטבעה", "הבלטה"] },
    { key: "block", label: "גלופה", control: "text" },
    // קדם־דפוס רושם: גלופות חדשות הוזמנו / הגיעו (במלאי)
    { key: "blockState", label: "גלופות (קדם־דפוס)", control: "combo", options: ["הוזמנו", "במלאי"] },
    { key: "width", label: "רוחב", control: "text" },
    { key: "repeat", label: "עבודה חוזרת", control: "combo", options: YN },
    { key: "FO_GLL", label: "FO_GLL", control: "text" },
    { key: "FO_GLU", label: "FO_GLU", control: "text" },
    { key: "note", label: "הערות מיוחדות", control: "text", spec: "foilNote" },
  ],
  windows: [
    { key: "window", label: "חלון", control: "combo", options: YN, spec: "window" },
    { key: "type", label: "סוג חלון", control: "text", spec: "windowType" },
    { key: "WI_STC", label: "WI_STC", control: "combo", options: ["כן", "לא"] },
    { key: "PR_LAC2", label: "PR_LAC2", control: "text" },
    { key: "note", label: "הערות מיוחדות", control: "text" },
  ],
  pack: [
    { key: "units", label: "יח׳ בצרור", control: "number", spec: "packUnits" },
    { key: "bundles", label: "צרורות בקרטון", control: "number", spec: "packBundles" },
    { key: "type", label: "סוג אריזה", control: "combo", options: ["שרינק", "קרטון", "שקית", "מעורב"], spec: "packType" },
    { key: "carton", label: "סוג קרטון", control: "combo", options: ["3X", "N", "NX", "F0", "F1", "D", "2580 לקוח ד", "100L"] },
    { key: "perCarton", label: "יח׳ בקרטון", control: "text" },
    // אריזת מאסטר (נבדקת בהדבקה ובאריזה מול הפקע האחרונה עם אותו DOT ואותו נייר)
    { key: "cartonsPerPallet", label: "קרטונים במשטח", control: "text" },
    // משטח לפי קומות (בעלים 6.11): קרטונים בקומה × קומות. מדבקות המיכל יוצאות משטח אחרי משטח (rules/pallet-run.ts)
    { key: "perLayer", label: "קרטונים בקומה", control: "number" },
    { key: "layers", label: "קומות במשטח", control: "number" },
    { key: "marking", label: "סימון קרטון", control: "text" },
    // בקשת לקוח לאריזה שונה — נשמרת על הפקע ולא משנה את ברירת המחדל של ה־DOT
    { key: "customerRequest", label: "בקשת לקוח לאריזה", control: "text" },
    { key: "bundling", label: "צירור / חבק", control: "text" },
    { key: "pallet", label: "סוג משטח", control: "combo", options: ["לא", "100/120", "יורו", "70/100", "50/70", "100/100"] },
    { key: "palletHeight", label: "גובה משטח", control: "combo", options: ["לא", "120", "140", "160"] },
    { key: "note", label: "הערות מיוחדות", control: "text", spec: "finishNote" },
  ],
  lam: [
    { key: "type", label: "סוג למינציה", control: "combo", options: ["לא", "מט", "מבריק", "סאטן", "רך"], spec: "lamination" },
    { key: "width", label: "רוחב", control: "text" },
    { key: "note", label: "הערות מיוחדות", control: "text" },
  ],
  glue: [
    { key: "glue", label: "הדבקה", control: "combo", options: ["לא", "כן", "נקודתית", "מלאה"], spec: "glue" },
    { key: "type", label: "סוג הדבקה", control: "combo", options: ["ישרה", "תחתית", "4 פינות", "הדבקה ישרה + 4 פינות", "הקמה"] },
    // קדם־דפוס רושם: ראש הקמה חדש הוזמן / הגיע (במלאי)
    { key: "headState", label: "ראש הקמה (קדם־דפוס)", control: "combo", options: ["הוזמנו", "במלאי"] },
    { key: "pallet", label: "סוג משטח", control: "combo", options: ["לא", "80/120", "יורו", "70/100", "50/70"] },
    // GL_SYR / GL_MGR / GL_FOL מהמערכת הישנה: מוסתרים (13.10.2026). הערכים נשמרים בהזמנה, רק לא מוצגים
    { key: "note", label: "הערות מיוחדות", control: "text" },
  ],
  cut: [
    { key: "cut", label: "חיתוך", control: "combo", options: ["לא", "גיליוטינה", "חיתוך סופי"], spec: "cut" },
    { key: "size", label: "מידת חיתוך", control: "combo", options: ["50/70", "51/72", "35/50", "36/51", "34/72", "36/102", "62/85", "60/90"] },
    { key: "CU_PLN", label: "CU_PLN", control: "text" },
    { key: "note", label: "הערות מיוחדות", control: "text" },
  ],
  uv: [
    { key: "type", label: "סוג UV", control: "combo", options: ["לא", "ספוט", "מלא", "מט"] },
    { key: "raised", label: "מתנפח / רגיל", control: "combo", options: ["רגיל", "מתנפח"] },
    { key: "film", label: "חדשה / חוזרת", control: "combo", options: ["חדשה", "חוזרת"] },
    { key: "urgency", label: "דחיפות", control: "combo", options: ["רגיל", "דחוף"] },
    { key: "note", label: "הערות מיוחדות", control: "text" },
  ],
  mount: [
    { key: "type", label: "הצמדה", control: "combo", options: ["לא", "כן", "ח\"צ לבן", "ח\"צ חום", "קרטון דחוס", "לוח"], spec: "mount" },
    { key: "flute", label: "כיוון גל", control: "combo", options: ["ארוך", "קצר"] },
    { key: "backToBack", label: "גב אל גב", control: "combo", options: ["לא", "כן", "גב אל גב"] },
    { key: "size", label: "מידה", control: "text" },
    { key: "palletHeight", label: "גובה משטח", control: "combo", options: ["לא", "120", "140", "160", "180"] },
    { key: "note", label: "הערות מיוחדות", control: "text" },
  ],
  ship: [
    { key: "address", label: "כתובת למשלוח", control: "text", spec: "shipAddress" },
    { key: "note", label: "הערות מיוחדות", control: "text", spec: "shipNote" },
  ],
  recv: [{ key: "note", label: "הערות מיוחדות", control: "text" }],
};

/** בברירת המחדל: הפנטונים בהדפסה נבחרים ממחסן הצבע, ה־DOT בשטאנץ ממחסן המבלטים */
const DEFAULT_STORE: Record<string, Record<string, TraitStore>> = { print: { pantones: "pantone" }, die: { dot: "die", diePlace: "place", stripPlace: "place" } };
/** בברירת המחדל עובד התחנה משנה רק: הערכת צריכת הפנטון (הדפסה) והערות / תקלות (שטאנץ) */
const DEFAULT_WORKER: Record<string, string[]> = { print: ["pantoneKg"], die: ["note"] };

/** השדות של שלב כפי שהם בקוד, עם ברירות המחדל של מחסן והרשאת עובד */
export function defaultFields(centerId: string): TraitField[] {
  return (CENTER_TRAITS[centerId] ?? []).map((field) => {
    const store = DEFAULT_STORE[centerId]?.[field.key];
    return { ...field, ...(store ? { control: "store" as const, store } : {}), workerEdit: (DEFAULT_WORKER[centerId] ?? []).includes(field.key) };
  });
}

/** כל השלבים: מה שהמפעל ערך (custom), ולשאר — ברירת המחדל */
export function fieldsFor(custom: TraitFieldMap, centers: string[] = Object.keys(CENTER_TRAITS)): TraitFieldMap {
  const out: TraitFieldMap = {};
  for (const centerId of new Set([...Object.keys(CENTER_TRAITS), ...centers, ...Object.keys(custom)])) {
    out[centerId] = custom[centerId] ?? defaultFields(centerId);
  }
  return out;
}

/**
 * מי משנה מה: מנהל וקדם־דפוס — הכל; עובד שמורשה לתחנה (מכונה בה) — רק שדות "עובד יכול לשנות"; אחרת — צפייה בלבד.
 * מחזיר את מפתחות השדות שמותר לשנות בשלב.
 */
export function editableKeys(fields: TraitField[], who: { all: boolean; centers: ReadonlySet<string> }, centerId: string): string[] {
  if (who.all) return fields.map((f) => f.key);
  if (!who.centers.has(centerId)) return [];
  return fields.filter((f) => f.workerEdit).map((f) => f.key);
}

export function seedTraits(spec: OrderSpec, saved: Record<string, Record<string, string>>, map: TraitFieldMap = CENTER_TRAITS): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [centerId, fields] of Object.entries(map)) {
    const row: Record<string, string> = {};
    for (const field of fields) {
      const stored = saved[centerId]?.[field.key];
      row[field.key] = stored ?? (field.spec ? spec[field.spec] : "") ?? "";
    }
    out[centerId] = row;
  }
  const knife = jobKnife(saved);
  for (const centerId of KNIFE_CENTERS) if (out[centerId] && "knife" in out[centerId]!) out[centerId]!.knife = knife;
  return out;
}

/**
 * מידה סכין — ערך אחד לפקע, בתחנת הנייר ובשטאנץ (בעלים 16.11, 1003352: "מידה סכין הוא פרמטר זהה מתחנת הנייר").
 * מה שבנייר קודם; אין שם — מה שבשטאנץ. "כן"/"לא" בשטאנץ הם מה שנכתב שם מהשאלה "שטאנץ" בהזמנה, לא מידה.
 */
export const KNIFE_CENTERS = ["paper", "die"] as const;
export function jobKnife(saved: Record<string, Record<string, string> | undefined>): string {
  const paper = String(saved.paper?.knife ?? "").trim();
  if (paper) return paper;
  const die = String(saved.die?.knife ?? "").trim();
  return die === "כן" || die === "לא" ? "" : die;
}

/** שמירה של מידה סכין בתחנה אחת — נכתבת בשתיהן */
export function withJobKnife(saved: Record<string, Record<string, string>>, knife: string): Record<string, Record<string, string>> {
  const out = { ...saved };
  for (const centerId of KNIFE_CENTERS) out[centerId] = { ...(out[centerId] ?? {}), knife };
  return out;
}

export function applyTraits(spec: OrderSpec, centerId: string, values: Record<string, string>, map: TraitFieldMap = CENTER_TRAITS): OrderSpec {
  const next = { ...spec };
  for (const field of map[centerId] ?? []) {
    if (field.spec) next[field.spec] = values[field.key] ?? "";
  }
  return next;
}
