/**
 * תבניות קריאה לפי לקוח (תוכנית קליטת ההזמנות P2, 18.11.2026): תבנית קודם, AI רק כשאין תבנית או כשהיא לא עומדת בבדיקות.
 *
 * תבנית של משפחת מסמכים (לקוח, או תוכנה שכמה לקוחות מפיקים ממנה) יודעת שלושה דברים, וכל אחד מהם רשות:
 * • match — המסמך שלה (לפי הטקסט; ח.פ. של הלקוח נבדק בנפרד, ב־taxIds).
 * • parse — קריאה קבועה מהטקסט של ה־PDF. null כשהפריסה אינה מה שהיא מכירה: ממשיכים לקריאה הרגילה ול־AI.
 * • normalize — הכללים של הלקוח על הזמנה שכבר נקראה, מי שלא קרא אותה (תבנית, טקסט, AI): לקוח ג בגיליונות, לקוח ב פקע אחת…
 *
 * טהור (גם לבדיקות). הרישום והבחירה: index.ts · הבדיקות שקובעות אם תוצאה מתקבלת: checks.ts.
 */
import type { PulledOrder } from "@/lib/mes/po-read";

/** המסמך כפי שהתבנית רואה אותו */
export type PoDoc = {
  /** שכבת הטקסט של ה־PDF (ריק בסריקה) */
  text: string;
  /** ח.פ. שמופיעים במסמך, או של הלקוח שכבר זוהה. בלי שלנו */
  taxIds: string[];
  fileName: string;
};

export type PoTemplate = {
  /** מזהה קצר: "custc" */
  id: string;
  /** השם שמוצג למנהל: "לקוח ג" */
  name: string;
  /** ח.פ. של הלקוחות שהתבנית שלהם. ריק — רק match מחליט (משפחה של תוכנה, לקוח מחו״ל) */
  taxIds: string[];
  match?: (doc: PoDoc) => boolean;
  parse?: (doc: PoDoc) => PulledOrder | null;
  normalize?: (order: PulledOrder, doc: PoDoc) => PulledOrder;
};

/** בדיקה אחת של הזמנה שנקראה. ok = null: לא נבדק (אין מול מה) */
export type ReadCheck = { id: "lines" | "qty" | "orderNo" | "customer" | "totals"; ok: boolean | null; note: string };

/** מי קרא את ההזמנה, ומה אמרו הבדיקות. confidence מהבדיקות, לא מהמודל (0–1) */
export type ReadBy = {
  /** template — תבנית הלקוח · layout — לפי מיקום בעמוד (custr) · text — הקורא הכללי מהטקסט · ai — המודל */
  source: "template" | "layout" | "text" | "ai";
  /** מזהה התבנית שקראה, או שהכללים שלה הוחלו על ההזמנה. "" — אין */
  template: string;
  checks: ReadCheck[];
  confidence: number;
  /**
   * מפתח הפורמט של הקריאה, אותו מפתח של order_formats (ai/order-score.ts: tax:… / domain:… / name:… ועוד |text / |scan). נרשם בסוף
   * קריאת הקובץ (order-read.server.ts) כדי שיומן המקור של כל שדה יקבץ תיקונים לפי סוג ההזמנה. חסר — קריאה ישנה, או שלא נמצא מפתח
   */
  formatKey?: string;
};
