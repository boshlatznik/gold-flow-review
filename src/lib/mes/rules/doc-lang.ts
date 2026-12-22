/**
 * שפת המסמכים (משתמש, 20.10.2026: "וורסיה באנגלית שנבחרת עם פתיחת הלקוח וההזמנה, ונוסעת לכל אורך חיי העבודה").
 * הלקוח: doc_lang ('' = לפי הכרטיס — לקוח חו״ל באנגלית, אחרת עברית). ההזמנה: spec.docLang ("en" — אנגלית), נקבע בפתיחה
 * מהלקוח ואפשר לשנות; ממנה — השלטים, תוויות המיכל, אישור ההזמנה, המייל לאישור ותעודת המשלוח. מה שבשביל העובדים (כרטיס
 * העבודה, מסכי התחנות) — בשפת העובד, לא של הלקוח.
 */
export type DocLang = "he" | "en";

/** השפה של לקוח: מה שנבחר בכרטיס, אחרת לקוח חו״ל — אנגלית */
export function customerLang(c: { docLang?: string | null; foreign?: boolean | null } | null | undefined): DocLang {
  if (c?.docLang === "en" || c?.docLang === "he") return c.docLang;
  return c?.foreign ? "en" : "he";
}

/** השפה של הזמנה (מה שנשמר בה) */
export function orderLang(spec: { docLang?: string | null; foreign?: string | null } | null | undefined): DocLang {
  if (spec?.docLang === "en" || spec?.docLang === "he") return spec.docLang;
  // טופס של לקוח חו״ל בשפה שלו (בעלים 1.11), גם בהזמנה שנפתחה אוטומטית או לפני הכלל הזה. בחר עברית בפירוש — נשמר "he"
  return spec?.foreign === "כן" ? "en" : "he";
}

/** שמות התחנות המובנות באנגלית (לשלט באנגלית); תחנה של המפעל בלי תרגום — השם כמו שהוא */
export const STATION_EN: Record<string, string> = {
  print: "Printing",
  foil: "Foil",
  windows: "Windows",
  pack: "Packing",
  prepress: "Prepress",
  die: "Die-cut",
  lam: "Lamination",
  glue: "Gluing",
  ship: "Awaiting shipment",
  paper: "Paper",
  cut: "Cutting",
  uv: "UV",
  mount: "Mounting",
  recv: "Receiving",
};
const BY_HE: Record<string, string> = {
  הדפסה: "Printing",
  פויל: "Foil",
  חלונות: "Windows",
  אריזה: "Packing",
  "קדם דפוס": "Prepress",
  שטאנץ: "Die-cut",
  למינציה: "Lamination",
  הדבקה: "Gluing",
  "ממתין למשלוח": "Awaiting shipment",
  מחסן: "Warehouse",
  נייר: "Paper",
  חיתוך: "Cutting",
  הצמדה: "Mounting",
  קבלה: "Receiving",
};

/** שם תחנה באנגלית — לפי המזהה או השם העברי; אחרת כמו שהוא */
export function stationEn(idOrName: string): string {
  const v = idOrName.trim();
  return STATION_EN[v] ?? BY_HE[v] ?? v;
}
