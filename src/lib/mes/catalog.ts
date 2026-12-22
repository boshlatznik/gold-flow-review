/**
 * שלבי ייצור (תחנות).
 *
 * השלבים נשמרים לכל מפעל בטבלה plant_stages (מסך ניהול → שלבים): אפשר להוסיף, לשנות שם, לסדר, להסיר.
 * BUILTIN_CENTERS הם השלבים המובנים שנזרעים לכל מפעל חדש.
 *
 * CENTERS הוא הרשימה הפעילה של המפעל הנוכחי, בסדר שהמנהל קבע. בדפדפן היא מתעדכנת במקום
 * (applyPlantStages) מיד כשהפרופיל נטען, כך שכל המסכים שקוראים CENTERS רואים את השלבים של המפעל.
 * בשרת CENTERS נשאר המובנים; קוד שרת שצריך את רשימת המפעל משתמש ב־member.stages.
 *
 * centerName / isCenterId מכירים גם שלבים חדשים ושלבים שהוסרו (לשמות בהיסטוריה), דרך רישום השמות.
 * שמות מוחלפים (שינוי שם לשלב מובנה) נרשמים גם הם. בשרת הרישום משותף לתהליך — המערכת מיועדת למפעל אחד.
 */
import { fmtDate } from "@/lib/mes/rules/dates";
/**
 * סוג התחנה (migration 0353): מה התחנה עושה. ההתנהגות (בלי SETUP, שער מבלט, אריזה בלי SETUP, ממתין למשלוח, הצמדה של צד B, דילוג על אינפורמטיבית)
 * נגזרת מהסוג ולא ממזהה התחנה, כך שתחנה שמפעל מוסיף בשם חדש מתנהגת לפי הסוג שבחר לה.
 *   production — ייצור רגיל · die — שטאנץ עם מבלט (שער DOT ומיקום המבלט) · info — אינפורמטיבית (נייר): בניתוב, הפקע לא עוצרת בה
 *   prepress — קדם דפוס: כפתור אחד, בלי SETUP · pack — אריזה: דיווחים בלבד · ship — ממתין למשלוח: נעול, אחרון, לא נמחק
 *   receiving — קבלה · mount — הצמדה: שם צד B מתחבר לצד A
 */
export const STAGE_KINDS = ["production", "die", "info", "prepress", "pack", "ship", "receiving", "mount"] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

export function isStageKind(v: unknown): v is StageKind {
  return typeof v === "string" && (STAGE_KINDS as readonly string[]).includes(v);
}

export type Center = {
  id: string;
  name: string;
  column: 0 | 1 | 2;
  /** סוג התחנה; חסר = לפי המזהה (BUILTIN_KINDS) */
  kind?: StageKind;
  /** בשלב הזה מדפיסים תוויות מיכל */
  boxLabels?: boolean;
  /** שלב של ספק חיצוני (ext_routes): עבודה שמגיעה אליו מנותבת לספק או למפעל במקום להיכנס לתור */
  outsource?: boolean;
};

/** הסוג של השלבים המובנים: כל מזהה אחר — production. שורה ב־plant_stages בלי סוג (kind = '') מקבלת את זה, ולכן המפעל המקורי לא משתנה */
export const BUILTIN_KINDS: Readonly<Record<string, StageKind>> = {
  die: "die",
  paper: "info",
  prepress: "prepress",
  pack: "pack",
  ship: "ship",
  recv: "receiving",
  mount: "mount",
};

export function builtinKind(id: string): StageKind {
  return BUILTIN_KINDS[id] ?? "production";
}

export const BUILTIN_CENTERS: Center[] = [
  { id: "print", name: "הדפסה", column: 0 },
  { id: "foil", name: "פויל", column: 0 },
  { id: "windows", name: "חלונות", column: 0 },
  { id: "pack", name: "אריזה", column: 0, boxLabels: true },
  { id: "prepress", name: "קדם דפוס", column: 1 },
  { id: "die", name: "שטאנץ", column: 1 },
  { id: "lam", name: "למינציה", column: 1 },
  { id: "glue", name: "הדבקה", column: 1, boxLabels: true },
  { id: "ship", name: "ממתין למשלוח", column: 1 },
  { id: "paper", name: "נייר", column: 2 },
  { id: "cut", name: "חיתוך", column: 2, boxLabels: true },
  { id: "uv", name: "UV", column: 2 },
  { id: "mount", name: "הצמדה", column: 2 },
  { id: "recv", name: "קבלה", column: 2 },
];

/** שלב שאי אפשר להסיר: כל פקע נגמרת בו. הסוג ship שייך רק לו: המזהה נשמר בניתוב של כל פקע ובשאילתות, ולכן אי אפשר להעביר את הסוג לתחנה אחרת */
export const SHIP_STAGE = "ship";

export const CENTERS: Center[] = BUILTIN_CENTERS.map((c) => ({ ...c }));

/** סוג התחנה לפי רשימת המפעל בדפדפן (CENTERS), ואחרת לפי המזהה המובנה. בשרת — kindOfStage ב־plant-stages (לפי המפעל) */
export function kindOfCenter(id: string, centers: readonly Center[] = CENTERS): StageKind {
  return centers.find((c) => c.id === id)?.kind ?? builtinKind(id);
}

const stageNames = new Map<string, string>();

/** רישום שמות שלבים (כולל שהוסרו), כדי ש־centerName ו־isCenterId יכירו אותם */
export function registerStageNames(list: { id: string; name: string }[]) {
  for (const stage of list) stageNames.set(stage.id, stage.name);
}

/** בדפדפן: הרשימה הפעילה של המפעל במקום המובנים */
export function applyPlantStages(active: Center[], all: { id: string; name: string }[]) {
  registerStageNames(all);
  if (active.length) CENTERS.splice(0, CENTERS.length, ...active.map((c) => ({ ...c })));
}

export const JOB_TYPES = ["רגיל", "דו צדדי"] as const;

export function centerName(id: string): string {
  return stageNames.get(id) ?? CENTERS.find((c) => c.id === id)?.name ?? BUILTIN_CENTERS.find((c) => c.id === id)?.name ?? id;
}

/** כל פקע נגמרת בממתין למשלוח, גם אם לא סימנו את התחנה בניתוב. */
export function endAtShip(centers: string[]): string[] {
  return [...centers.filter((id) => id !== SHIP_STAGE), SHIP_STAGE];
}

export function isCenterId(id: string): boolean {
  return stageNames.has(id) || CENTERS.some((c) => c.id === id) || BUILTIN_CENTERS.some((c) => c.id === id);
}

/** תוויות מיכל בשלב (לפי הגדרת המפעל בדפדפן, או המובנים) */
export function stageHasBoxLabels(id: string): boolean {
  return Boolean((CENTERS.find((c) => c.id === id) ?? BUILTIN_CENTERS.find((c) => c.id === id))?.boxLabels);
}

export const WO_STATUS: Record<string, string> = {
  /** הזמנה במסך הפתיחה, עוד בלי פקע (בחיפוש פקעות) */
  open: "ממתינה לפתיחה",
  draft: "טיוטה",
  released: "ברצפה",
  done: "הסתיימה",
  cancelled: "בוטלה",
  held: "ממתינה לפיצול",
};

export const PHASE_LABEL: Record<string, string> = {
  setup: "סטאפ",
  run: "ריצה",
  done: "הסתיים",
  cleared: "שוחרר",
};

/** במסך העובד: שלב בלי מכונות נבחר כ־"stage:<שלב>", ובשמירה נוצרת לו מכונה בשם השלב (בעלים 1.11) */
export const STAGE_PICK = "stage:";

export type MachineRef = {
  id: string;
  name: string;
  centerId: string;
};

export type Profile = {
  userId: string;
  plantId: string;
  plantName: string;
  displayName: string;
  role: "manager" | "operator";
  /** תפקידי ניהול (בעלים, מכירות, הדפסה, ייצור, אדמיניסטרטיבי — rules/roles). עובד: ריק */
  roles: import("@/lib/mes/rules/roles").ManagerRole[];
  /** שפת מסכי העובד (he / en / th / hi), נשמרת למשתמש */
  lang: string;
  email: string;
  machines: MachineRef[];
  /** שלבים פעילים של המפעל, בסדר שהמנהל קבע */
  stages: Center[];
  /** כל השלבים (גם שהוסרו), לשמות בהיסטוריה */
  stageNames: { id: string; name: string }[];
  /** עובד או מנהל שסומן סוכן מכירות (members.sales_agent, api/sales-agents.ts) */
  salesAgent?: boolean;
  /** מספר הסוכן בחשבשבת (members.hash_agent_no) — דוחות חשבשבת של סוכן מסוננים לפיו */
  hashAgentNo?: number | null;
  /** מפעל ניסיון (קונה מבחוץ — api/trial.ts): עד מתי פתוח, קריאות שנוצלו. null / חסר — מפעל רגיל */
  trial?: TrialInfo | null;
  /** משתמש של ספק חיצוני (members.partner_id, בעלים 10.11): רואה רק את התחנה שלו, סריקת משטחים ותעודות שלו. "" / חסר — משתמש של המפעל */
  partnerId?: string;
  partnerName?: string;
  /** מודולים שדולקים במפעל (plant_modules, src/modules/registry.ts). חסר / ריק — אף מודול */
  modules?: string[];
  /**
   * מודולים שהבעלים כיבה (שורה enabled = false ב־plant_modules). חשוב למודול שדולק כברירת מחדל (registry defaultOn: תחום שיצא מהליבה):
   * הוא פעיל אלא אם הוא כאן. חסר / ריק — אף מודול לא כובה (src/lib/platform/module-registry.ts moduleActive)
   */
  modulesOff?: string[];
  /** הרשאות של מודולים לאדם הזה (member_grants), למשל "purchasing.receive" */
  grants?: string[];
  /** פרטי המפעל במסמכים (plant_profile, מיגרציה 0351) — רק מ־bootstrap. חסר — המסמכים ריקים בשדות האלה */
  docProfile?: import("@/lib/mes/rules/plant-profile").PlantDocProfile;
  /** מדינה, מע״מ, מטבע ואזור זמן של המפעל (plants, מיגרציה 0354; rules/plant-locale.ts). חסר — אות הזהב: 0.18 / ILS / Asia/Jerusalem */
  locale?: import("@/lib/mes/rules/plant-locale").PlantLocale;
  /** punches on the GOLD FLOW clock (members.punch_source = 'goldflow', migration 0342): the header shows the clock-scan button (the owner 13.12) */
  clockPunch?: boolean;
  /** site login from the clock (the owner 14.12.2026, migration 0374, rules/login-gate.ts): the plant's switch and this member's permission */
  clockGate?: import("@/lib/mes/rules/login-gate").ClockGate | null;
  /** this session's state, from bootstrap only: "ok", "revoked" (asks "להישאר מחובר?") or "notIn" (only /punch opens) */
  loginGate?: import("@/lib/mes/rules/login-gate").GateState;
};

export type TrialInfo = {
  locksAt: string;
  /** אחרי 30 יום — קריאה בלבד */
  locked: boolean;
  readings: number;
  limit: number;
};

export type OrderRow = {
  /** חומר עזר: לא נכנס לייצור, מחויב עם האספקה */
  aux?: boolean;
  /** סופרמרקט (0304): ייצור למלאי בלי מספר הזמנה של לקוח */
  stockBuild?: boolean;
  id: string;
  jobNo: string;
  orderNo: string;
  internalNo: number;
  orderCode: string;
  customer: string;
  itemCode: string;
  description: string;
  details: string;
  /** "פרטים" מהמערכת הישנה (LOT): טעם / גרסה / סניף — מוצג בכל המסכים */
  lot: string;
  qtyOrdered: number;
  perSheet: number;
  qtyForWo: number;
  grossQty: number;
  dueDate: string;
  /** "ממתין ללא תאריך" (orders.due_waiting): מוצג במקום dueDate, בלי התראות איחור */
  dueWaiting: boolean;
  /** תאריך האספקה שנקבע בפתיחה (ננעל). מוצג ליד dueDate כשהתאריך שונה */
  originalDueDate: string;
  /** מתי השורה נפתחה (פתיחת ההזמנה) — מסך פתיחת הפקע; ריק כשלא נשלף */
  openedAt?: string;
  jobType: string;
  unitsPerHour: number;
  spec: OrderSpec;
  stationNotes: { centerId: string; text: string }[];
  repeat?: boolean;
  /** בארכיון (הזמנה ישנה שהוסתרה) */
  archived?: boolean;
};

/** שורה ברשימת ההזמנות במסך הניהול: רק מה שהטבלה וחלון התאריך מציגים. עם המפרט המלא, 4,186 הזמנות היו 14MB בכל פתיחה */
export type OrderListRow = Pick<OrderRow, "id" | "jobNo" | "customer" | "itemCode" | "description" | "qtyOrdered" | "dueDate" | "dueWaiting" | "originalDueDate" | "archived" | "aux"> & {
  spec: Pick<OrderSpec, "productKind" | "material">;
};

export type StepRow = {
  id: string;
  seq: number;
  centerId: string;
  status: string;
  /** מעבר חוזר באותה תחנה (Rework) */
  rework?: boolean;
  /** כאן מתבצע הפיצול (שטאנץ), כשיש יותר ממעבר אחד בשטאנץ */
  split?: boolean;
  /** כאן הכמות מוכפלת בחיתוך, כשיש יותר ממעבר אחד בחיתוך */
  cutMult?: boolean;
};

export type WoPart = {
  id: string;
  itemCode: string;
  description: string;
  qty: number;
  ups: number;
  after: string[];
  /** עמודת "פרטים" של השורה בהזמנה: מה שמבדיל בין פקעות עם אותו תיאור */
  details: string;
  /** פקע הבן ומה שנשאר בה: לפיהם מתחלק המשטח הבא מהגיליון */
  childNo: string;
  childQty: number;
};

export type WoDetail = {
  id: string;
  /** סופרמרקט (0304): ייצור למלאי בלי מספר הזמנה */
  stockBuild?: boolean;
  woNo: string;
  qty: number;
  grossQty: number;
  jobType: string;
  linked: string;
  sheetUps: number;
  /** פקע מאוחדת: השלבים שנבחרו אחרי השטאנץ (עוברים לכל פקעות הבנים) */
  afterRoute: string[];
  /** דו צדדי (the owner 7.12): צד B נבחר להישלח ללקוח בעצמו, לא מוצמד לצד A — בצד B ובצד A שלו */
  sideBShips?: boolean;
  combCode: string;
  status: string;
  customer: string;
  orderNo: string;
  orderId: string;
  itemCode: string;
  description: string;
  details: string;
  /** "פרטים" מהמערכת הישנה (LOT): טעם / גרסה / סניף — מוצג בכל המסכים */
  lot: string;
  dueDate: string;
  /** "ממתין ללא תאריך" (orders.due_waiting): מוצג במקום dueDate, בלי התראות איחור */
  dueWaiting: boolean;
  /** תאריך האספקה שנקבע בפתיחה (ננעל). מוצג ליד dueDate כשהתאריך שונה */
  originalDueDate: string;
  unitsPerHour: number;
  qtyOrdered: number;
  perSheet: number;
  /** הכמות בגיליונות (נשמר במסך השחרור עם יחידות במבלט > 1). עד שלב הפיצול בשטאנץ */
  qtyInSheets: boolean;
  /** קיבל תווית מיכל בתחנה הנוכחית ועוד לא יצא ממנה: ירד מהיתרה (qty), אבל הסחורה כאן, ויוצאת במשטח או ב"קידום יתרה" */
  boxedHere: number;
  /** חיתוך הגיליון (מסך השחרור): ביציאה מתחנת החיתוך הכמות × חיתוך, והיחידות במבלט ÷ חיתוך */
  sheetCut: number;
  /** שלב החיתוך שבו הכמות כבר הוכפלה; ריק = עוד לא */
  cutStepId: string | null;
  spec: OrderSpec;
  centerTraits: Record<string, Record<string, string>>;
  stationNotes: { centerId: string; text: string }[];
  parts: WoPart[];
  steps: StepRow[];
  locked: boolean;
  /** כבר עבדו בתחנה שהפקע נמצאת בה עכשיו */
  activeStarted: boolean;
  activeRun: {
    id: string;
    phase: string;
    machineId: string;
    machineName: string;
    goodQty: number;
    scrapQty: number;
    startedAt: string;
    operatorName: string;
  } | null;
};

/** תאריך להצגה: 04.10.2026 (rules/dates.ts) */
export function heDate(iso: string): string {
  return fmtDate(iso);
}

export function heNum(n: number): string {
  return new Intl.NumberFormat("he-IL").format(n);
}

/** סכום. מטבע זר בכתיב שלו ($5,232.00); digits — מחיר ליחידה של חו״ל הוא 0.0872 */
export function heMoney(n: number, currency = "ILS", digits = 2): string {
  return new Intl.NumberFormat(currency === "ILS" ? "he-IL" : "en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: digits,
  }).format(n);
}

/** מחיר ליחידה עם סימן המטבע: 3 ספרות מעוגל בתצוגה, בכל מטבע (unitPriceShown) */
export function heUnitPrice(n: number, currency = "ILS"): string {
  return new Intl.NumberFormat(currency === "ILS" ? "he-IL" : "en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  }).format(n);
}

export function sheetCount(qty: number, perSheet: number): number {
  if (perSheet < 1 || qty < 1) return 0;
  return Math.ceil(qty / perSheet);
}

export function grossFromWaste(qty: number, wastePct: number): number {
  if (qty < 1) return 0;
  const waste = Number.isFinite(wastePct) ? Math.max(0, wastePct) : 0;
  return Math.max(qty, Math.round(qty * (1 + waste / 100)));
}

export function wasteFromGross(qty: number, gross: number): string {
  if (qty < 1) return "0";
  const pct = ((Math.max(gross, qty) - qty) / qty) * 100;
  return String(Math.round(pct * 10) / 10);
}

/**
 * מחיר ליחידה (בעלים 1.11.2026): "אין סוף למספרים אחרי הנקודה - התצוגה בלבד היא 3 ספרות מעוגל. בכל מטבע".
 * הערך נשמר במלואו; רק מה שרואים מעוגל. טקסט שאינו מספר מוצג כמו שהוקלד, כדי שהטעות תיראה.
 */
export function unitPriceShown(price: string | number): string {
  const text = String(price).trim();
  if (!text) return "";
  const n = Number(text.replace(",", "."));
  if (!Number.isFinite(n)) return text;
  return new Intl.NumberFormat("he-IL", { minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(n);
}

/** מחיר כללי + כמות → מחיר ליחידה, בלי עיגול. עוד אין כמות או סכום תקינים — ריק */
export function unitFromTotal(total: string, qty: string): string {
  const sum = Number(total.replace(",", "."));
  const q = Number(qty);
  if (!total.trim() || !Number.isFinite(sum) || sum < 0 || !Number.isFinite(q) || q <= 0) return "";
  return String(sum / q);
}

export function lineTotal(qty: number, unitPrice: string, discountPct: string): number {
  const unit = Number(unitPrice);
  if (!Number.isFinite(unit) || unit < 0) return 0;
  const discount = Number(discountPct);
  const cut = Number.isFinite(discount) ? Math.min(100, Math.max(0, discount)) : 0;
  return qty * unit * (1 - cut / 100);
}

export const PRIORITIES = ["רגילה", "גבוהה", "דחוף"] as const;
export const PRODUCT_KINDS = ["קופסה", "מארז", "תווית", "שקית", "פולדר", "עלון", "אחר"] as const;
export const VARNISHES = ["אין", "לכה מים", "UV", "UV סלקטיבי", "מט"] as const;
export const FOILS = ["אין", "זהב", "כסף", "נחושת", "הולוגרפי"] as const;
export const LAMINATIONS = ["אין", "מט", "מבריק", "סאטן", "סקראץ"] as const;
export const GRAINS = ["לאורך", "לרוחב", "ללא"] as const;
export const MATERIAL_SOURCES = ["מלאי", "להזמנה", "לקוח מספק"] as const;
export const YES_NO = ["לא", "כן"] as const;
export const ORDER_SOURCES = ["הזמנת רכש", "אישור לקוח", "הוראה במייל"] as const;

export type CustomerCard = {
  id: string;
  name: string;
  customerNo: string;
  taxId: string;
  contact: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  /** סוכן המכירות של הלקוח (נרשם בפתיחה ובניהול) */
  agentUserId?: string;
  agentName?: string;
  /** לקוח חו״ל (כרטיס לקוח): הזמנה חדשה שלו נפתחת בלי מע״מ */
  foreign?: boolean;
  /** מטבע לקוח חו״ל מהכרטיס ('' — לא נקבע) */
  currency?: string;
  /** מקומות האספקה מהכרטיס: בהזמנה בוחרים מהרשימה, וכשההזמנה מזכירה אחד מהם הוא נבחר לבד */
  sites?: { label: string; address: string; contact: string; phone: string; hours: string; needsCoord: boolean }[];
  /** שפת המסמכים שנבחרה בכרטיס ('' — לפי חו״ל / ישראל) */
  docLang?: string;
  /** תנאי תשלום מהכרטיס ('' — לא נקבעו) */
  paymentTerms?: string;
};

export type ItemCard = {
  id: string;
  itemCode: string;
  barcode: string;
  description: string;
  /** פרטים (LOT) של הפריט — ממלא את "פרטים" בשורת ההזמנה כשהיא ריקה */
  details: string;
  /** חומר עזר: לא נכנס לייצור, מחויב עם האספקה (בעלים 2.11) */
  aux?: boolean;
};

export const SPEC_FIELDS = [
  /** השורה אוחדה משורות של הלקוח: הפירוט המקורי (rules/order-line-merge) */
  "mergedFrom",
  "foreign",
  /** מטבע הזמנה מחו״ל (rules/order-currency). ריק בהזמנה מקומית */
  "currency",
  /** שפת המסמכים של ההזמנה: "en" — אנגלית (שלטים, תוויות, אישור הזמנה, מייל, תעודה); ריק — עברית */
  "docLang",
  "customerPo",
  "reference",
  "openedOn",
  "promisedDate",
  "requestedDate",
  "priority",
  "salesperson",
  "poRef",
  "orderSource",
  "sourceRef",
  "docTitle",
  "endCustomer",
  "supplierNo",
  "customerNo",
  "taxId",
  "city",
  "barcode",
  "contact",
  "phone",
  "email",
  "shipAddress",
  "shipNote",
  "shipToName",
  "shipToContact",
  "shipToCity",
  "shipToPhone",
  "shipPlaceKind",
  "shipHours",
  "shipUnload",
  "shipCoordinate",
  "deliveryMethod",
  "supplierContact",
  "supplierEmail",
  "productKind",
  "lengthMm",
  "widthMm",
  "heightMm",
  "edition",
  "wastePct",
  "material",
  "gsm",
  "sheetW",
  "sheetL",
  "grain",
  "materialColor",
  "supplier",
  "materialSource",
  "materialNote",
  "colorsFace",
  "colorsBack",
  "pantones",
  "varnish",
  "foil",
  "foilNote",
  "lamination",
  "printNote",
  "die",
  "dieTool",
  "window",
  "windowType",
  "glue",
  "cut",
  "mount",
  "packUnits",
  "packBundles",
  "packType",
  "finishNote",
  "unitPrice",
  "discountPct",
  "paymentTerms",
  "internalNote",
  /**
   * פריט שלא נמצא בחשבשבת בפתיחת ההזמנה (בעלים 25.11, rules/order-hash-checks.ts): "open" — אושר לפתיחת כרטיס פריט אוטומטית ·
   * "missing" — לא אושר, השורה מסומנת "פריט חסר בחשבשבת". ריק — לא נשאל
   */
  "hashCard",
  /** "פרטים" לחשבשבת (עד 20) שנקבעו בפתיחת ההזמנה, ולאילו "פרטים" של השורה (טביעה) — the owner 16.12, rules/order-hash.ts hashDetailsChoice */
  "hashDetails",
  "hashDetailsOf",
] as const;

export type SpecKey = (typeof SPEC_FIELDS)[number];
export type OrderSpec = Record<SpecKey, string>;

export function emptySpec(): OrderSpec {
  const spec = {} as OrderSpec;
  for (const key of SPEC_FIELDS) spec[key] = "";
  return spec;
}

export function parseSpec(raw: unknown): OrderSpec {
  const spec = emptySpec();
  let value = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return spec;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return spec;
    }
  }
  if (!value || typeof value !== "object") return spec;
  const record = value as Record<string, unknown>;
  for (const key of SPEC_FIELDS) {
    const item = record[key];
    if (typeof item === "string") spec[key] = item.trim().slice(0, 800);
    else if (typeof item === "number" && Number.isFinite(item)) spec[key] = String(item);
  }
  return spec;
}

export const SPEC_GROUPS: { title: string; rows: { key: SpecKey; label: string }[] }[] = [
  {
    title: "תיאום",
    rows: [
      { key: "openedOn", label: "תאריך פתיחה" },
      { key: "docTitle", label: "כותרת" },
      { key: "promisedDate", label: "מועד אספקה צפוי" },
      { key: "requestedDate", label: "תאריך אספקה מבוקש" },
      { key: "priority", label: "עדיפות" },
      { key: "salesperson", label: "איש מכירות" },
      { key: "poRef", label: "הזמנת הלקוח" },
      { key: "orderSource", label: "מקור" },
      { key: "sourceRef", label: "אסמכתא" },
      { key: "foreign", label: "הזמנה מחו״ל (בלי מע״מ)" },
      { key: "currency", label: "מטבע" },
      { key: "customerPo", label: "CUSTOMER PO#" },
      { key: "reference", label: "אסמכתה מהמסמך" },
    ],
  },
  {
    title: "לקוח ומשלוח",
    rows: [
      { key: "contact", label: "איש קשר" },
      { key: "phone", label: "טלפון" },
      { key: "email", label: "אימייל" },
      { key: "customerNo", label: "מספר לקוח" },
      { key: "taxId", label: "ח.פ." },
      { key: "city", label: "עיר" },
      { key: "endCustomer", label: "לקוח סופי" },
      { key: "supplierNo", label: "מספר ספק אצל הלקוח" },
      { key: "shipAddress", label: "כתובת למשלוח" },
      { key: "shipToName", label: "מקום אספקה" },
      { key: "shipToContact", label: "איש קשר באספקה" },
      { key: "shipToCity", label: "עיר אספקה" },
      { key: "shipToPhone", label: "טלפון באספקה" },
      { key: "shipPlaceKind", label: "סוג מקום האספקה" },
      { key: "shipHours", label: "שעות קבלה" },
      { key: "shipUnload", label: "אמצעי פריקה במקום" },
      { key: "shipCoordinate", label: "תיאום מוקדם לאספקה" },
      { key: "shipNote", label: "הערת משלוח" },
      { key: "supplierContact", label: "איש קשר ספק" },
      { key: "supplierEmail", label: "אימייל ספק" },
    ],
  },
  {
    title: "מוצר",
    rows: [
      { key: "barcode", label: "ברקוד" },
      { key: "productKind", label: "סוג מוצר" },
      { key: "lengthMm", label: "אורך" },
      { key: "widthMm", label: "רוחב" },
      { key: "heightMm", label: "גובה" },
      { key: "edition", label: "מהדורה" },
      { key: "wastePct", label: "פחת" },
    ],
  },
  {
    title: "חומר",
    rows: [
      { key: "material", label: "סוג חומר" },
      { key: "gsm", label: "גרם" },
      { key: "sheetW", label: "רוחב גיליון" },
      { key: "sheetL", label: "אורך גיליון" },
      { key: "grain", label: "כיוון סיבים" },
      { key: "materialColor", label: "צבע חומר" },
      { key: "supplier", label: "ספק" },
      { key: "materialSource", label: "מקור" },
      { key: "materialNote", label: "הערת חומר" },
    ],
  },
  {
    title: "הדפסה",
    rows: [
      { key: "colorsFace", label: "צבעי פנים" },
      { key: "colorsBack", label: "צבעי גב" },
      { key: "pantones", label: "פנטונים" },
      { key: "varnish", label: "לכה" },
      { key: "foil", label: "פויל" },
      { key: "foilNote", label: "הערת פויל" },
      { key: "lamination", label: "למינציה" },
      { key: "printNote", label: "הערת הדפסה" },
    ],
  },
  {
    title: "גימור ואריזה",
    rows: [
      { key: "die", label: "שטאנץ" },
      { key: "dieTool", label: "מספר כלי" },
      { key: "window", label: "חלון" },
      { key: "windowType", label: "סוג חלון" },
      { key: "glue", label: "הדבקה" },
      { key: "cut", label: "חיתוך" },
      { key: "mount", label: "הצמדה" },
      { key: "packUnits", label: "יח׳ בצרור" },
      { key: "packBundles", label: "צרורות בקרטון" },
      { key: "packType", label: "סוג אריזה" },
      { key: "finishNote", label: "הערת גימור" },
    ],
  },
  {
    title: "כספים",
    rows: [
      { key: "unitPrice", label: "מחיר ליחידה" },
      { key: "discountPct", label: "הנחה" },
      { key: "paymentTerms", label: "תנאי תשלום" },
      { key: "internalNote", label: "הערה פנימית" },
    ],
  },
];

const DEMO_SPECS: Record<string, Partial<OrderSpec>> = {
  "241101": {
    openedOn: "2026-09-18",
    promisedDate: "2026-10-10",
    priority: "גבוהה",
    salesperson: "מיכל אברהם",
    poRef: "PO-4401",
    contact: "יוסי כרמל",
    phone: "04-5550003",
    email: "user8@example.com",
    shipAddress: "אזור תעשייה כרמיאל, מבנה 4",
    shipNote: "פריקה עם מלגזה, משטח עץ בלבד",
    productKind: "קופסה",
    lengthMm: "220",
    widthMm: "160",
    heightMm: "80",
    edition: "מהדורה 3",
    wastePct: "4",
    material: "קרטון דו-גלי לבן",
    gsm: "450",
    sheetW: "700",
    sheetL: "1000",
    grain: "לאורך",
    materialColor: "לבן",
    supplier: "ספק יד",
    materialSource: "מלאי",
    materialNote: "ציפוי לבן פנימי, בלי כתמי סיבים",
    colorsFace: "4",
    colorsBack: "0",
    pantones: "PMS 186 C בלוגו",
    varnish: "לכה מים",
    foil: "אין",
    lamination: "אין",
    printNote: "הדפסה מלאה, בלי ברקוד בצד הפנימי",
    die: "כן",
    dieTool: "D-440",
    window: "לא",
    glue: "הדבקת צד חמה",
    cut: "לא",
    mount: "לא",
    packUnits: "25",
    packBundles: "8",
    packType: "קרטון מאסטר על משטח",
    finishNote: "לבדוק התאמה למכסה הטלסקופי",
    unitPrice: "1.85",
    discountPct: "0",
    paymentTerms: "שוטף + 30",
    internalNote: "לקוח חוזר. לא לשנות את יחס הלוגו.",
  },
  "241102": {
    openedOn: "2026-09-19",
    promisedDate: "2026-10-04",
    priority: "דחוף",
    salesperson: "דני לוי",
    poRef: "TG-220",
    contact: "נועה ברק",
    phone: "03-5550004",
    email: "user9@example.com",
    shipAddress: "החרש 12, חולון",
    shipNote: "משלוח בוקר, קומה 2 בלי מעלית",
    productKind: "תווית",
    lengthMm: "90",
    widthMm: "210",
    heightMm: "",
    edition: "קמפיין חורף",
    wastePct: "5",
    material: "כרומו מצופה",
    gsm: "170",
    sheetW: "640",
    sheetL: "900",
    grain: "לרוחב",
    materialColor: "לבן מבריק",
    supplier: "ספק טו",
    materialSource: "מלאי",
    colorsFace: "4",
    colorsBack: "0",
    pantones: "כסף מטאלי",
    varnish: "אין",
    foil: "כסף",
    foilNote: "הטבעה קרה על שם המותג בלבד",
    lamination: "אין",
    printNote: "8 יחידות במבלט, סימני חיתוך חיצוניים",
    die: "כן",
    dieTool: "LBL-12",
    window: "לא",
    glue: "לא",
    cut: "חיתוך לשרוול",
    packUnits: "500",
    packBundles: "4",
    packType: "שרוול ניילון בקרטון",
    unitPrice: "0.42",
    discountPct: "5",
    paymentTerms: "שוטף + 45",
    internalNote: "אישור צבע כסף מהדוגמה בחדר הישיבות.",
  },
  "241103": {
    openedOn: "2026-09-21",
    promisedDate: "2026-10-18",
    priority: "רגילה",
    salesperson: "מיכל אברהם",
    poRef: "NF-18",
    contact: "אורן דפוס",
    phone: "09-5550005",
    email: "user10@example.com",
    shipAddress: "היוזמה 3, נתניה",
    productKind: "מארז",
    lengthMm: "300",
    widthMm: "200",
    heightMm: "40",
    edition: "חדש",
    wastePct: "5",
    material: "קרטון חד-גלי",
    gsm: "350",
    sheetW: "720",
    sheetL: "1020",
    grain: "לאורך",
    materialColor: "קראפט לבן",
    supplier: "ספק יד",
    materialSource: "להזמנה",
    materialNote: "חלון PET שקוף 0.3 מ״מ",
    colorsFace: "2",
    colorsBack: "0",
    pantones: "PMS 4625",
    varnish: "מט",
    foil: "אין",
    lamination: "אין",
    printNote: "הדפסה רק על המכסה",
    die: "כן",
    dieTool: "W-18",
    window: "כן",
    windowType: "PET מודבק בחלון קדמי",
    glue: "ארבע נקודות",
    cut: "לא",
    mount: "לא",
    packUnits: "20",
    packBundles: "5",
    packType: "שטוח, בלי קיפול סופי",
    finishNote: "סוג עבודה כיסוי — לא לגעת בלוח הקיים",
    unitPrice: "3.40",
    discountPct: "0",
    paymentTerms: "מזומן",
  },
  "241104": {
    openedOn: "2026-09-22",
    promisedDate: "2026-10-26",
    priority: "רגילה",
    salesperson: "דני לוי",
    poRef: "GL-90",
    contact: "הילה גל",
    phone: "04-5550006",
    email: "user11@example.com",
    shipAddress: "פארק התעשייה צח״ר",
    shipNote: "לתאם פריקה יום לפני",
    productKind: "קופסה",
    lengthMm: "350",
    widthMm: "250",
    heightMm: "120",
    edition: "ורוד 2026",
    wastePct: "5",
    material: "קרטון GC1",
    gsm: "400",
    sheetW: "700",
    sheetL: "1000",
    grain: "לאורך",
    materialColor: "לבן",
    supplier: "ספק טו",
    materialSource: "מלאי",
    colorsFace: "4",
    colorsBack: "1",
    pantones: "פנטון ורוד 211",
    varnish: "UV",
    foil: "אין",
    lamination: "מבריק",
    printNote: "הדפסה מלאה כולל שפת הדבק",
    die: "כן",
    dieTool: "SHP-90",
    window: "לא",
    glue: "קו ישר",
    packUnits: "15",
    packBundles: "6",
    packType: "משטח מעורב לפי צבע",
    unitPrice: "2.10",
    discountPct: "3",
    paymentTerms: "שוטף + 60",
    internalNote: "הלכה אחרי הלמינציה, לא לפני.",
  },
  "241105": {
    openedOn: "2026-09-17",
    promisedDate: "2026-10-08",
    priority: "גבוהה",
    salesperson: "רונית שמש",
    poRef: "BK-2",
    contact: "אבי מאפיות",
    phone: "09-5550007",
    email: "user12@example.com",
    shipAddress: "האלון 8, כפר סבא",
    shipNote: "אספקה לפני 07:00",
    productKind: "שקית",
    lengthMm: "180",
    widthMm: "80",
    heightMm: "280",
    edition: "פרי העונה",
    wastePct: "4",
    material: "נייר חום",
    gsm: "90",
    sheetW: "640",
    sheetL: "880",
    grain: "לרוחב",
    materialColor: "חום טבעי",
    supplier: "הנייר המקומי",
    materialSource: "מלאי",
    materialNote: "חלון זכוכית 40×80",
    colorsFace: "2",
    colorsBack: "0",
    pantones: "ירוק 348",
    varnish: "אין",
    foil: "אין",
    lamination: "אין",
    printNote: "לוגו מאפייה + שם הפרי משתנה",
    die: "לא",
    window: "כן",
    windowType: "חלון זכוכית מודבק",
    glue: "תחתית שקית",
    cut: "גיליוטינה לרוחב",
    packUnits: "100",
    packBundles: "10",
    packType: "חבילות עם סרט נייר",
    unitPrice: "0.68",
    discountPct: "0",
    paymentTerms: "שוטף + 30",
    internalNote: "4 יחידות במבלט. לא לערבב עם שקית הלבן.",
  },
  "241106": {
    openedOn: "2026-09-24",
    promisedDate: "2026-10-30",
    priority: "רגילה",
    salesperson: "רונית שמש",
    poRef: "OR-7",
    contact: "תמר אור",
    phone: "058-0000003",
    email: "user13@example.com",
    shipAddress: "אלנבי 96, תל אביב",
    shipNote: "איסוף עצמי מהמשרד",
    productKind: "פולדר",
    lengthMm: "230",
    widthMm: "320",
    heightMm: "",
    edition: "C — כריכה רכה",
    wastePct: "5",
    material: "בריסטול",
    gsm: "300",
    sheetW: "500",
    sheetL: "700",
    grain: "לאורך",
    materialColor: "שמנת",
    supplier: "ספק טו",
    materialSource: "להזמנה",
    colorsFace: "4",
    colorsBack: "4",
    pantones: "",
    varnish: "UV סלקטיבי",
    foil: "אין",
    lamination: "מט",
    printNote: "לכה סלקטיבית על שם הסטודיו בלבד",
    die: "כן",
    dieTool: "FLD-7",
    window: "לא",
    glue: "לא",
    cut: "ביג אחרי שטאנץ",
    mount: "לא",
    packUnits: "50",
    packBundles: "2",
    packType: "עטיפת נייר משי",
    finishNote: "סוג C. לשמור גיליון חתימה.",
    unitPrice: "6.90",
    discountPct: "10",
    paymentTerms: "מקדמה 50%",
    internalNote: "הלקוחה מאשרת צבע במקום.",
  },
  "241107": {
    openedOn: "2026-09-20",
    promisedDate: "2026-10-13",
    priority: "גבוהה",
    salesperson: "דני לוי",
    poRef: "YN-6",
    contact: "עמית כרם",
    phone: "04-5550008",
    email: "user14@example.com",
    shipAddress: "יקב הכרם, זכרון יעקב",
    shipNote: "לא להשאיר בשמש",
    productKind: "מארז",
    lengthMm: "340",
    widthMm: "90",
    heightMm: "90",
    edition: "בציר 2024",
    wastePct: "6",
    material: "קרטון קשיח מצופה",
    gsm: "600",
    sheetW: "700",
    sheetL: "1000",
    grain: "לאורך",
    materialColor: "שחור",
    supplier: "ספק יד",
    materialSource: "מלאי",
    colorsFace: "1",
    colorsBack: "0",
    pantones: "שחור עשיר",
    varnish: "אין",
    foil: "זהב",
    foilNote: "פויל סלקטיבי על סמל הגפן",
    lamination: "מט",
    printNote: "בלי לכה על אזור הפויל",
    die: "כן",
    dieTool: "W6-BOTTLE",
    window: "לא",
    glue: "הצמדה כפולה",
    mount: "כן, קרטון אל בד",
    packUnits: "6",
    packBundles: "4",
    packType: "מחיצה פנימית לכל בקבוק",
    unitPrice: "14.50",
    discountPct: "0",
    paymentTerms: "שוטף + 30",
    internalNote: "הפויל לפני השטאנץ. לא הפוך.",
  },
  "241108": {
    openedOn: "2026-09-23",
    promisedDate: "2026-10-20",
    priority: "רגילה",
    salesperson: "מיכל אברהם",
    poRef: "PH-30",
    contact: "ד״ר ליאת מור",
    phone: "04-5550009",
    email: "user15@example.com",
    shipAddress: "התרופה 2, חיפה",
    shipNote: "כניסה דרך מחסן תרופות, לא לובי",
    productKind: "קופסה",
    lengthMm: "120",
    widthMm: "50",
    heightMm: "30",
    edition: "אצווה ב",
    wastePct: "4",
    material: "קרטון פרמצבטי",
    gsm: "300",
    sheetW: "640",
    sheetL: "900",
    grain: "לאורך",
    materialColor: "לבן",
    supplier: "ספק טו",
    materialSource: "מלאי",
    materialNote: "נייר מתאים להדפסת ברקוד GS1",
    colorsFace: "2",
    colorsBack: "1",
    pantones: "כחול 286",
    varnish: "לכה מים",
    foil: "אין",
    lamination: "אין",
    printNote: "ברקוד בצד הצר, שטח שקט 3 מ״מ",
    die: "כן",
    dieTool: "CTN-30",
    window: "לא",
    glue: "הדבקת סגירה עם לשונית",
    cut: "לא",
    packUnits: "200",
    packBundles: "10",
    packType: "שרוול כיווץ",
    finishNote: "6 יחידות במבלט. בקרת ברקוד חובה.",
    unitPrice: "0.37",
    discountPct: "2",
    paymentTerms: "שוטף + 60",
    internalNote: "לא לשחרר בלי סריקת ברקוד לדוגמה.",
  },
};

export function demoSpec(jobNo: string): OrderSpec | null {
  const partial = DEMO_SPECS[jobNo];
  if (!partial) return null;
  return { ...emptySpec(), ...partial };
}
