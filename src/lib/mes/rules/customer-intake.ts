/**
 * קליטת לקוח חדש (בעלים 25.10.2026): דף עם פרטים מלאים, איתור אוטומטי ברשם, ולא לפתוח לקוח פעמיים.
 * רשות המסים אינה מפרסמת ממשק פתוח לבירור עוסק — האיתור ברשם החברות והשותפויות (data.gov.il);
 * עוסק מורשה (אדם פרטי) ממלאים ידנית, וספרת הביקורת של המספר נבדקת.
 *
 * לא עושה: לא כותב למסד (api/customer-intake.ts) ולא פונה לרשם (company-lookup.ts).
 */
import { foreignCardProblem } from "@/lib/mes/rules/delivery-pack";
import { mailsProblem } from "@/lib/mes/rules/note-mail";

/**
 * ספרת ביקורת של מספר זהות / ח.פ. / שותפות (9 ספרות, משקלות 1-2 לסירוגין). מספר קצר מושלם באפסים משמאל.
 */
export function validIsraeliId(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (!digits || digits.length > 9) return false;
  const padded = digits.padStart(9, "0");
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const n = Number(padded[i]) * ((i % 2) + 1);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
}

/** שם להשוואה: בלי בע״מ / Ltd, סימנים, רווחים ואותיות גדולות — "לקוח יב בע״מ" = "יקב-1848" */
export function customerNameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\s*(בע["״']?מ|בערבון מוגבל|ltd\.?|limited|inc\.?)\s*$/i, "")
    .replace(/[^a-z0-9א-ת]/g, "");
}

/** לקוח קיים שדומה לחדש: אותו ח.פ., אותו שם (בלי בע״מ וסימנים), או שם שמכיל את השני (מ־4 תווים) */
export function sameCustomer(fresh: { name: string; taxId: string }, old: { name: string; taxId: string }): "taxId" | "name" | "" {
  const a = fresh.taxId.replace(/\D/g, "");
  if (a && a === old.taxId.replace(/\D/g, "")) return "taxId";
  const x = customerNameKey(fresh.name);
  const y = customerNameKey(old.name);
  if (!x || !y) return "";
  if (x === y) return "name";
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 4 && long.includes(short) ? "name" : "";
}

export type IntakeContact = { name: string; role: string; phone: string; email: string };

export type IntakeCard = {
  name: string;
  taxId: string;
  customerNo: string;
  address: string;
  city: string;
  phone: string;
  email: string;
  /** מיילים לקבלת תעודות משלוח. חסר (לשונית שנפתחה לפני העדכון): נשאר מה שבכרטיס */
  noteEmails?: string;
  /** כל תעודה שמונפקת נשלחת לבד למיילים האלה עם קישור לחתימה (בעלים 16.11). חסר: נשאר מה שבכרטיס */
  autoMail?: boolean;
  contacts: IntakeContact[];
  paymentTerms: string;
  agentUserId: string;
  docLang: string;
  foreign: boolean;
  currency: string;
  incoterms: string;
  hsCode: string;
  ship: { address: string; hours: string; needsCoord: boolean; coordHours: number };
  /**
   * כל מקומות האספקה של הלקוח, טאב לכל מקום (הבעלים 15.12: "טאבים נוספים לכתובות אספקה נוספות"). הראשון = ברירת המחדל.
   * חסר (ייבוא, לשונית ישנה): רק המקום הראשון מתעדכן מ־ship, והשאר נשארים כמו שהם.
   */
  places?: IntakePlace[];
};

/** מקום אספקה בכרטיס. id ריק = מקום חדש. פרטי הפריקה (מלגזה, רמפה...) נשארים כמו שהם אם לא נשלחו */
export type IntakePlace = {
  id: string;
  label: string;
  address: string;
  contactName: string;
  contactPhone: string;
  hours: string;
  needsCoord: boolean;
  coordHours: number;
  customerDoc: boolean;
  unloadEquipment?: string;
  ramp?: string;
  /** נבחר בחיפוש מקום: נשלח לשמירה בלבד */
  lat?: number;
  lng?: number;
};

export const MAX_CONTACTS = 6;
/** כמו MAX_SHIP_LOCATIONS בכרטיס (api/customer-sites) */
export const MAX_PLACES = 9;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** מה חסר / שגוי בכרטיס לפני שמירה. ריק = אפשר לשמור */
export function intakeProblem(c: IntakeCard): string {
  if (!c.name.trim()) return "חסר שם לקוח";
  if (!c.foreign && c.taxId.trim() && !validIsraeliId(c.taxId)) return "ח.פ. / עוסק מורשה לא תקין — ספרת הביקורת לא מתאימה";
  if (c.email.trim() && !EMAIL.test(c.email.trim())) return "מייל למסמכים לא תקין";
  const noteMails = mailsProblem(c.noteEmails ?? "");
  if (noteMails) return `מיילים לתעודות משלוח: ${noteMails}`;
  if (c.autoMail && !(c.noteEmails ?? "").trim()) return "שליחה אוטומטית: חסר מייל לקבלת תעודות משלוח";
  const bad = c.contacts.find((p) => p.email.trim() && !EMAIL.test(p.email.trim()));
  if (bad) return `המייל של ${bad.name || "איש הקשר"} לא תקין`;
  if (c.contacts.length > MAX_CONTACTS) return `עד ${MAX_CONTACTS} אנשי קשר בקליטה`;
  if (!c.paymentTerms.trim()) return "בוחרים תנאי תשלום ללקוח החדש";
  if (c.ship.needsCoord && !c.ship.coordHours) return "באספקה בתיאום — רושמים כמה שעות לפני ההגעה";
  if (c.places) {
    const used = c.places.filter((p, i) => i === 0 || p.address.trim());
    if (used.length > MAX_PLACES) return `עד ${MAX_PLACES} מקומות אספקה ללקוח — מוחקים מקום לפני שמוסיפים`;
    const late = c.places.findIndex((p) => p.needsCoord && !p.coordHours);
    if (late >= 0) return `במקום האספקה „${c.places[late]!.label.trim() || late + 1}” נדרש תיאום — רושמים כמה שעות לפני ההגעה`;
    const blank = c.places.findIndex((p, i) => i > 0 && !p.address.trim() && (p.label.trim() || p.contactName.trim() || p.contactPhone.trim()));
    if (blank >= 0) return `במקום האספקה „${c.places[blank]!.label.trim() || blank + 1}” חסרה כתובת — ממלאים כתובת או מוחקים את המקום`;
  }
  return foreignCardProblem({ foreign: c.foreign, hsCode: c.hsCode });
}

/** חזרה למסך שפתח את הקליטה — רק נתיב פנימי באתר */
export function safeBack(back: unknown): string {
  return typeof back === "string" && /^\/(?![/\\])/.test(back) ? back.slice(0, 300) : "";
}
