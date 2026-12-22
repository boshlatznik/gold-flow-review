/**
 * פתיחת מפעל עצמאית (/start, הבעלים 8.12.2026; docs/platform/22-self-service-onboarding.md) — הכללים, טהורים (דפדפן, שרת ובדיקות).
 *
 * • START_STEPS: 11 שלבים (הבעלים 9.12; 13.12 — סגירת פערי הסקירה): 1 חשבון, 2 המפעל, 3 תחנות ומכונות, 4 שדות לכל תחנה, 5 התקנת
 *   GOLD FLOW Server (חובה), 6 מדפסות ומדבקות, 7 ייבוא לקוחות ופריטים (מחשבשבת או מקובץ), 8 המפעל במסמכים (plant_profile: ח.פ., כתובת,
 *   טלפון, חתימה, נמענים — בלעדיו כל מסמך מודפס ריק), 9 מספור (ממשיכים את הסדרות מהמערכת הקודמת, לפני המסמך הראשון), 10 צוות,
 *   11 מודולים ופתיחה. המפעל נוצר בסוף שלב 3 (ממתין — לא נפתח לשימוש עד "פתיחת המפעל"), כי שלבים 4–9 כותבים אליו.
 * • serverGate: שלב 5 מומלץ בחום ומוצג ראשון (הבעלים 9.12: "חובה"). ממשיכים כששרת של המפעל אמר hello, או כשהמשתמש בחר במפורש
 *   "להמשיך בלי שרת, בינתיים" (serverLater; "אין לי מחשב Windows" — serverNoPc, גם הוא "בלי שרת"): הדפסת A4 מהדפדפן וייבוא מקובץ.
 *   הצעד לא נחסם, והוא מסומן "חסר" ברשימה במסך הבית של הבעלים עד שהשרת מתחבר (CTO 9.12 — החלטה לאישור: ראו דוח ה־PR).
 * • StartDraft: מה שנבחר באשף (שלב 2 מפעל, 3 תחנות ומכונות, 5 serverLater, 8 צוות, 9 מודולים). נשמר בשרת אחרי כל שלב (onboarding_journeys.draft),
 *   כך שאשף שנעצר באמצע ממשיך מאותה נקודה. אין בו סיסמאות.
 * • readDraft: מנקה טיוטה שהגיעה מהדפדפן (אורכים, רשימות, ערכים מותרים). מה שלא מוכר — נזרק.
 * • stepProblems / draftProblems: מה חסר בשלב / לפני הפתיחה — מפתחות t() ("start.err.*"), אותן בדיקות בדפדפן ובשרת.
 * • START_STAGE_ORDER / catalogueStages: שלב 3 בלי תבניות (הבעלים 9.12: "אני לא רוצה בחירה או ריק או כל האופציות המוכרות. מוחקים את שלא
 *   רלוונטי. מכונות צריך להיות אופציה לנוספות לכל תחנה") — כל התחנות שהמערכת מכירה, בסדר הייצור, מכונה אחת לכל תחנה; מוחקים, משנים שם,
 *   מוסיפים מכונות ותחנות, ומסמנים "אצל ספק". "ממתין למשלוח" לא נמחק ונשאר אחרון: כל פקע נגמרת בו (כמו בניהול ← שלבים).
 * • memberRoleOf: התפקיד באשף (בעלים / אדמיניסטרציה / מנהל / עובד / סוכן מכירות) → members.role + members.roles.
 * • START_MODULES: המודולים שבטוח להדליק במפעל חדש (בלי חשבשבת, בלי מערכת ישנה, בלי שולח וואטסאפ, בלי אישור של הבעלים).
 * • START_EDITION: 'pilot' — plants.edition של מפעל שנפתח כאן (בונה D קורא אותה).
 *
 * לא עושה: לא כותב למסד ולא שולח כלום — api/onboarding.ts.
 */

import { countrySelectable } from "@/lib/mes/rules/plant-locale";
import { isDateFormat, type DateFormat } from "@/lib/mes/rules/dates";

export const START_EDITION = "pilot";
/** מספר השלבים באשף, והשלב שבסופו המפעל נוצר (ממתין) */
export const START_STEPS = 11;
export const FLOOR_STEP = 3;
export const SERVER_STEP = 5;
/** שלב 8: פרטי המפעל במסמכים (PlantProfileStep) — שומרים בכפתור של הטופס, או ממשיכים וממלאים אחר כך מהרשימה במסך הבית */
export const DOCS_STEP = 8;
/** שלב 9: מספור (NumberingStep) — כל סדרה נשמרת בכפתור שלה; "המשך" בלי שמירה = מתחילים מ־1, והפריט נשאר ברשימה */
export const NUMBERING_STEP = 9;
export const TEAM_STEP = 10;

/**
 * שלב 5: מעבר הלאה מותר כששרת של המפעל אמר hello, או כשאין איך להתקין עדיין (אין גרסה מפורסמת / חיבור השרתים לא מוגדר באתר)
 * והמשתמש בחר "השלמה מאוחר יותר". "" — מותר; אחרת מפתח השגיאה
 */
export function serverGate(f: { helloed: boolean; later: boolean }): "" | "start.err.serverFirst" {
  if (f.helloed) return "";
  if (f.later) return "";
  return "start.err.serverFirst";
}

/** שלב 5: שואלים את האתר כל 20 שניות; אחרי 5 דקות בלי hello — רשימת בדיקות לאיש ה־IT */
export const SERVER_POLL_SECONDS = 20;
export const SERVER_TROUBLE_AFTER_SECONDS = 5 * 60;
/** קוד החיבור שנשלח לאיש ה־IT (המייל): 24 שעות, לשימוש אחד (כמו כל קוד חיבור — 5 ניסיונות והוא נשרף) */
export const IT_CODE_HOURS = 24;
/** "שלחו לאיש ה־IT": מייל אחד בדקה, ולא יותר משלושה ביום לכל מפעל — המייל יוצא מהמערכת לכתובת שהוקלדה */
export const IT_INVITE_GAP_SECONDS = 60;
export const IT_INVITES_PER_DAY = 3;

export type ServerWait = "connected" | "waiting" | "trouble";
/** מה מציג שלב 5: ירוק, "מחכה לשרת…", או (אחרי 5 דקות) רשימת הבדיקות */
export function serverWait(f: { helloed: boolean; waitedSeconds: number }): ServerWait {
  if (f.helloed) return "connected";
  return f.waitedSeconds >= SERVER_TROUBLE_AFTER_SECONDS ? "trouble" : "waiting";
}
/** השעון של מסמך 22 §1: 30 דקות מהרגע שהאשף נפתח */
export const START_DEADLINE_MINUTES = 30;
/** פתיחות לכתובת IP אחת ביום, ובכל האתר ביום (כמו מפעלי הניסיון) */
export const START_PER_IP_DAY = 3;
export const START_PER_DAY = 40;
/** קישור אישור המייל: 48 שעות, עד 5 שליחות, לא יותר מאחת בדקה */
export const START_VERIFY_HOURS = 48;
export const START_VERIFY_MAX_SENDS = 5;
export const START_VERIFY_GAP_SECONDS = 60;

export const START_LANGS = ["he", "en", "th", "hi"] as const;
export type StartLang = (typeof START_LANGS)[number];
export const startLangOf = (v: unknown): StartLang => (START_LANGS as readonly string[]).includes(String(v)) ? (v as StartLang) : "he";

export const START_CURRENCIES = ["ILS", "USD", "EUR", "GBP", "THB", "INR"] as const;

/** מדינות באשף: מטבע, אזור זמן ושפה שמוצעים כשבוחרים אותה (אפשר לשנות) */
export const START_COUNTRIES: { id: string; currency: string; timeZone: string; lang: StartLang }[] = [
  { id: "IL", currency: "ILS", timeZone: "Asia/Jerusalem", lang: "he" },
  { id: "US", currency: "USD", timeZone: "America/New_York", lang: "en" },
  { id: "GB", currency: "GBP", timeZone: "Europe/London", lang: "en" },
  { id: "DE", currency: "EUR", timeZone: "Europe/Berlin", lang: "en" },
  { id: "CY", currency: "EUR", timeZone: "Asia/Nicosia", lang: "en" },
  { id: "GR", currency: "EUR", timeZone: "Europe/Athens", lang: "en" },
  { id: "TH", currency: "THB", timeZone: "Asia/Bangkok", lang: "th" },
  { id: "IN", currency: "INR", timeZone: "Asia/Kolkata", lang: "hi" },
];
/* רק ישראל נבחרת באשף כרגע ("מדינות נוספות בקרוב", CTO 9.12): ראו rules/plant-locale.ts SELECTABLE_COUNTRIES. השאר מוצגות אך לא נבחרות, והשרת דוחה אותן */
export const START_TIME_ZONES = [...new Set(START_COUNTRIES.map((c) => c.timeZone)), "UTC"];

export const countryOf = (id: string) => START_COUNTRIES.find((c) => c.id === id) ?? null;

/** אזור זמן שהמערכת מכירה (IANA) */
export function validTimeZone(tz: string): boolean {
  if (!tz || tz.length > 60) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * כל התחנות המובנות (catalog BUILTIN_CENTERS) בסדר הייצור: קבלה, נייר וקדם דפוס קודם (workRoute), אחר כך סדר הרצפה של הניסיון
 * (rules/trial.ts ROUTE_ORDER: הדפסה, פויל, UV, למינציה, חלונות, שטאנץ, חיתוך, הדבקה, אריזה), הצמדה אחרי הלמינציה, וממתין למשלוח בסוף
 */
export const START_STAGE_ORDER = ["recv", "paper", "prepress", "print", "foil", "uv", "lam", "mount", "windows", "die", "cut", "glue", "pack", "ship"] as const;
export const SHIP = "ship";

export type StageDraft = {
  key: string;
  /** מזהה מובנה (print, die…), או "" לשלב חדש — השרת נותן לו מזהה */
  id: string;
  name: string;
  machines: { key: string; name: string }[];
  /** "אצל ספק": plant_stages.outsource (מיגרציה 0300) — עבודה בשלב מנותבת לספק או למפעל */
  outsource: boolean;
  /** "מדפיסה מדבקות" (הבעלים 9.12): plant_stages.box_labels — בשלב מדפיסים מדבקות קרטון (stageHasBoxLabels); שלב 6 שואל על מדפסת מדבקות רק לאלה */
  boxLabels: boolean;
  /** הספק של תחנה "אצל ספק" (plant_stages.default_partner_id): שם, טלפון, מייל. name "" — לא נבחר. אותו שם בכמה תחנות = אותו ספק */
  supplier: SupplierDraft;
};

export type SupplierDraft = { name: string; phone: string; email: string };
export const NO_SUPPLIER: SupplierDraft = { name: "", phone: "", email: "" };

/** הספקים שכבר הוקלדו בתחנות (לבחירה בתחנה אחרת), בלי כפילות לפי שם */
export function draftSuppliers(stages: StageDraft[]): SupplierDraft[] {
  const out = new Map<string, SupplierDraft>();
  for (const st of stages) if (st.outsource && st.supplier.name) out.set(st.supplier.name.toLowerCase(), out.get(st.supplier.name.toLowerCase()) ?? st.supplier);
  return [...out.values()];
}

/** ברירת המחדל של "מדפיסה מדבקות" (הבעלים 9.12): הדבקה ואריזה — כן, השאר — לא */
export const LABEL_STAGES: readonly string[] = ["glue", "pack"];

/** התפקידים באשף (13.12: נוספו מנהל הדפסה ומנהל קדם דפוס — rules/roles.ts MANAGER_ROLES "print" / "prepress") */
export const TEAM_ROLES = ["owner", "admin", "manager", "print", "prepress", "sales", "worker"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];
/**
 * lang — שפת המסכים של חבר הצוות (members.lang; "" = שפת המפעל). מסכי העובד מדברים גם תאית והינדית (13.12).
 * phone — members.phone (התראות, ארוחות, וואטסאפ); לא חובה
 */
export type TeamDraft = { key: string; name: string; email: string; role: TeamRole; lang: StartLang | ""; phone: string };
const PHONE = /^[+0-9][0-9 ()-]{5,38}$/;
export const isPhone = (s: string) => PHONE.test(s);

/**
 * הנהלת החשבונות (פער 8, 13.12): איזו מערכת, מספר תיק ואיש קשר — רק נרשם, ונפתחת פנייה אלינו בפתיחת המפעל (support_issues,
 * help_request). שום כתיבה לחשבשבת: חיבור וכתיבה דורשים תמיד את האישור של הבעלים. system "" — לא נבחר
 */
export const FINANCE_SYSTEMS = ["hash", "other", "none"] as const;
export type FinanceDraft = { system: (typeof FINANCE_SYSTEMS)[number] | ""; fileNo: string; contact: string };
export const NO_FINANCE: FinanceDraft = { system: "", fileNo: "", contact: "" };

/** dateFormat: פורמט התאריך של המפעל (מיגרציה 0378). "" = לפי המדינה (rules/plant-locale.ts dateFormatOf) */
export type FactoryDraft = { name: string; country: string; lang: StartLang; currency: string; timeZone: string; dateFormat: DateFormat | ""; logo: string };

export type StartDraft = {
  factory: FactoryDraft;
  stages: StageDraft[];
  team: TeamDraft[];
  modules: string[];
  /** שלב 5: "להמשיך בלי שרת, בינתיים" — הצעד מסומן "חסר" ברשימה במסך הבית */
  serverLater: boolean;
  /** שלב 5: "אין לי מחשב Windows" — הדפסת A4 מהדפדפן וייבוא מקובץ. מרמז serverLater */
  serverNoPc: boolean;
  /** שלב 11: הנהלת החשבונות (רישום בלבד) */
  finance: FinanceDraft;
};

/** המודולים שבטוח להתחיל איתם במפעל חדש, ומה מסומן מראש */
/**
 * supplier_work — "עבודה אצל ספקים" (הבעלים 9.12, במקום "רכש וקבלת סחורה" באשף): תחנה "אצל ספק" מקבלת אוטומטית הזמנת עבודה לספק עם
 * ההוראות של התחנה. כאן רק ההגדרה (שורה ב־plant_modules); בונה K בונה את המודול וקורא אותה. "מבלטים" לא באשף כרגע.
 */
/**
 * quotes — הצעות מחיר (הבעלים 13.12.2026: "הצעות מחיר צריכות להיות מודול נפרד. ואינם חלק מהליבה. ולכן מחירון אינו נדרש בשלב זה"):
 * לא מסומן מראש. בלי סימון — שורה כבויה, והמפעל נפתח בלי מסך הצעות ובלי מחירון.
 */
export const START_MODULES: { id: "supplier_work" | "gantt" | "ops_center" | "meals" | "attendance" | "quotes"; on: boolean }[] = [
  { id: "supplier_work", on: true },
  { id: "gantt", on: true },
  { id: "ops_center", on: true },
  // ארוחות ונוכחות (13.12): כבויים מראש; מי שמדליק מקבל פריט חובה ברשימת הבית עד שההגדרות שלהם מוכנות (checklist)
  { id: "meals", on: false },
  { id: "attendance", on: false },
  { id: "quotes", on: false },
];
const MODULE_IDS = START_MODULES.map((m) => m.id) as string[];

export const MAX_STAGES = 30;
export const MAX_MACHINES = 20;
export const MAX_TEAM = 50;
export const NAME_MAX = 40;
/** לוגו: data URL של PNG / JPG / WEBP, עד ~450KB (כמו חותמת המפעל) */
export const LOGO_MAX = 600_000;
const LOGO = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/;
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

export const isEmail = (s: string) => EMAIL.test(s) && s.length <= 120;

export function emptyDraft(lang: StartLang = "he"): StartDraft {
  const country = START_COUNTRIES.find((c) => c.lang === lang) ?? START_COUNTRIES[0]!;
  return {
    factory: { name: "", country: country.id, lang, currency: country.currency, timeZone: country.timeZone, dateFormat: "", logo: "" },
    stages: [],
    team: [],
    modules: START_MODULES.filter((m) => m.on).map((m) => m.id),
    serverLater: false,
    serverNoPc: false,
    finance: { ...NO_FINANCE },
  };
}

let keySeq = 0;
/** מפתח לשורה במסך (לא נשמר כמזהה במסד) */
export function rowKey(): string {
  keySeq += 1;
  return `k${Date.now().toString(36)}${keySeq.toString(36)}`;
}

const s = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const o = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);

/** טיוטה מהדפדפן / מהמסד → טיוטה נקייה (אורכים, ערכים מותרים). לוגו לא תקין — נזרק */
export function readDraft(raw: unknown): StartDraft {
  const d = o(raw);
  const f = o(d.factory);
  const logo = typeof f.logo === "string" && f.logo.length <= LOGO_MAX && LOGO.test(f.logo) ? f.logo : "";
  const stages: StageDraft[] = list(d.stages, MAX_STAGES + 1).map((x) => {
    const st = o(x);
    const id = (START_STAGE_ORDER as readonly string[]).includes(String(st.id)) ? String(st.id) : "";
    return {
      key: s(st.key, 40) || rowKey(),
      id,
      name: s(st.name, NAME_MAX),
      outsource: id !== SHIP && st.outsource === true,
      boxLabels: typeof st.boxLabels === "boolean" ? st.boxLabels : LABEL_STAGES.includes(id),
      supplier: (() => {
        const sp = o(st.supplier);
        const email = s(sp.email, 120).toLowerCase();
        return id !== SHIP && st.outsource === true ? { name: s(sp.name, 120), phone: s(sp.phone, 40), email: isEmail(email) ? email : "" } : { ...NO_SUPPLIER };
      })(),
      machines: list(st.machines, MAX_MACHINES + 1).map((m) => ({ key: s(o(m).key, 40) || rowKey(), name: s(o(m).name, NAME_MAX) })),
    };
  });
  const team: TeamDraft[] = list(d.team, MAX_TEAM + 1).map((x) => {
    const m = o(x);
    const role = (TEAM_ROLES as readonly string[]).includes(String(m.role)) ? (m.role as TeamRole) : "worker";
    const lang = (START_LANGS as readonly string[]).includes(String(m.lang)) ? (m.lang as StartLang) : "";
    return { key: s(m.key, 40) || rowKey(), name: s(m.name, 80), email: s(m.email, 120).toLowerCase(), role, lang, phone: s(m.phone, 40) };
  });
  return {
    factory: {
      name: s(f.name, 80),
      country: s(f.country, 8),
      lang: startLangOf(f.lang),
      currency: (START_CURRENCIES as readonly string[]).includes(String(f.currency)) ? String(f.currency) : "",
      timeZone: s(f.timeZone, 60),
      dateFormat: isDateFormat(f.dateFormat) ? f.dateFormat : "",
      logo,
    },
    stages,
    team,
    modules: [...new Set(list(d.modules, 20).map(String).filter((id) => MODULE_IDS.includes(id)))],
    serverLater: d.serverLater === true || d.serverNoPc === true,
    serverNoPc: d.serverNoPc === true,
    finance: (() => {
      const fin = o(d.finance);
      const system = (FINANCE_SYSTEMS as readonly string[]).includes(String(fin.system)) ? (fin.system as FinanceDraft["system"]) : "";
      return system === "" || system === "none" ? { system, fileNo: "", contact: "" } : { system, fileNo: s(fin.fileNo, 40), contact: s(fin.contact, 120) };
    })(),
  };
}

/** שלב 3 נפתח עם כל התחנות, בשמות בשפת המסך (name), ומכונה אחת לכל תחנה (machine) */
export function catalogueStages(name: (id: string) => string, machine: (id: string) => string): StageDraft[] {
  return START_STAGE_ORDER.map((id) => ({ key: rowKey(), id, name: name(id), machines: [{ key: rowKey(), name: machine(id) }], outsource: false, boxLabels: LABEL_STAGES.includes(id), supplier: { ...NO_SUPPLIER } }));
}

export type StartError =
  | "start.err.factoryName"
  | "start.err.country"
  | "start.err.countrySoon"
  | "start.err.currency"
  | "start.err.timeZone"
  | "start.err.noStages"
  | "start.err.stageName"
  | "start.err.stageDup"
  | "start.err.stagesMax"
  | "start.err.machineName"
  | "start.err.machineDup"
  | "start.err.machinesMax"
  | "start.err.noShip"
  | "start.err.teamName"
  | "start.err.teamEmail"
  | "start.err.teamDup"
  | "start.err.teamMax"
  | "start.err.teamPhone";

/** מה חסר בשלב (2 מפעל, 3 תחנות, 8 צוות; 4–7 — רכיבים שכותבים למפעל עצמו, שלב 5 נבדק בשרת — serverGate; 9 — מודולים). ownerEmail — המייל של מי שפותח (לא מוזמן שוב) */
export function stepProblems(step: number, d: StartDraft, ownerEmail = ""): StartError[] {
  const out: StartError[] = [];
  if (step === 2) {
    if (d.factory.name.length < 2) out.push("start.err.factoryName");
    if (!countryOf(d.factory.country)) out.push("start.err.country");
    else if (!countrySelectable(d.factory.country)) out.push("start.err.countrySoon");
    if (!d.factory.currency) out.push("start.err.currency");
    if (!validTimeZone(d.factory.timeZone)) out.push("start.err.timeZone");
  }
  if (step === 3) {
    if (d.stages.length === 0) out.push("start.err.noStages");
    if (d.stages.length > MAX_STAGES) out.push("start.err.stagesMax");
    if (!d.stages.some((st) => st.id === SHIP)) out.push("start.err.noShip");
    const names = d.stages.map((st) => st.name.toLowerCase());
    if (d.stages.some((st) => st.name.length < 1)) out.push("start.err.stageName");
    const ids = d.stages.map((st) => st.id).filter(Boolean);
    if (new Set(names).size !== names.length || new Set(ids).size !== ids.length) out.push("start.err.stageDup");
    const machines = d.stages.flatMap((st) => st.machines);
    if (d.stages.some((st) => st.machines.length > MAX_MACHINES)) out.push("start.err.machinesMax");
    if (machines.some((m) => m.name.length < 1)) out.push("start.err.machineName");
    const mNames = machines.map((m) => m.name.toLowerCase());
    if (new Set(mNames).size !== mNames.length) out.push("start.err.machineDup");
  }
  if (step === TEAM_STEP) {
    if (d.team.length > MAX_TEAM) out.push("start.err.teamMax");
    if (d.team.some((m) => m.name.length < 2)) out.push("start.err.teamName");
    if (d.team.some((m) => m.role !== "worker" && !isEmail(m.email))) out.push("start.err.teamEmail");
    if (d.team.some((m) => m.phone && !isPhone(m.phone))) out.push("start.err.teamPhone");
    const emails = d.team.filter((m) => m.role !== "worker").map((m) => m.email);
    if (new Set(emails).size !== emails.length || (ownerEmail && emails.includes(ownerEmail.toLowerCase()))) out.push("start.err.teamDup");
  }
  return [...new Set(out)];
}

/** לפני "פתיחת המפעל": כל השלבים */
export function draftProblems(d: StartDraft, ownerEmail = ""): StartError[] {
  return [2, FLOOR_STEP, TEAM_STEP].flatMap((n) => stepProblems(n, d, ownerEmail));
}

/** התפקיד באשף → members.role + members.roles (rules/roles.ts) */
export function memberRoleOf(role: TeamRole): { role: "manager" | "operator"; roles: string } {
  if (role === "worker") return { role: "operator", roles: "" };
  if (role === "manager") return { role: "manager", roles: "production" };
  return { role: "manager", roles: role };
}

/** שם משתמש לעובד מהשם שלו: אותיות קטנות, רווח → נקודה, רק התווים ששם משתמש מקבל (rules/worker-login.ts) */
export function usernameFrom(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ".")
    .replace(/[^a-z0-9֐-׿._-]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 24);
  return base.length >= 2 ? base : `worker${base}`;
}

/** השלב שממנו ממשיכים: השלב הראשון שעוד יש בו מה לתקן (עד השלב שנשמר) */
export function resumeStep(saved: number, d: StartDraft, ownerEmail = ""): number {
  const top = Math.min(START_STEPS, Math.max(2, Math.trunc(saved) || 2));
  for (let n = 2; n < top; n += 1) if (stepProblems(n, d, ownerEmail).length) return n;
  return top;
}

/** הרשימה במסך הבית של מפעל חדש */
export type ChecklistItem = {
  id: "server" | "company" | "numbering" | "firstJob" | "customers" | "printers" | "stationScreens" | "meals" | "attendance" | "directPrint" | "finance";
  done: boolean;
  to: string;
  optional?: boolean;
  urgent?: boolean;
  /** "חסר": השרת לא מחובר ובחרו להמשיך בלי (שלב 5). note — למה ("noPc" — אין מחשב Windows, "later" — בינתיים) */
  missing?: boolean;
  note?: "noPc" | "later";
};

/**
 * server — GOLD FLOW Server (שלב 5): אם עוד לא התחבר (נדחה ל"מאוחר יותר") — ראשון ובאדום; printers — מדפסות ומדבקות (שלב 6);
 * directPrint — הדפסה ישירה בלי חלון הדפסה (GOLD FLOW Server), לא חובה.
 * company — המפעל במסמכים (שלב 8): סגור רק כשיש שורת plant_profile עם ח.פ. וכתובת (companyReady). עד 13.12 נבדקו מדינה / מטבע / אזור זמן,
 * ששלב 2 כבר מחייב — כלומר הפריט היה תמיד ירוק. numbering — מספור (שלב 9): סגור אחרי שמירה ראשונה (numbering_log)
 */
export type ChecklistFacts = {
  server: boolean;
  company: boolean;
  numbering: boolean;
  firstJob: boolean;
  customers: boolean;
  printers: boolean;
  directPrint: boolean;
  serverSkipped?: "" | "noPc" | "later";
  /** מסכי התחנות (פער 9): יש דיווח ראשון מתחנה (runs) — מסך בתחנה עובד */
  stationScreens?: boolean;
  /** ארוחות (פער 10): undefined — המודול כבוי, הפריט לא מוצג; אחרת — יש תפריט ושעת סגירה */
  meals?: boolean;
  /** נוכחות (פער 11): undefined — המודול כבוי; אחרת — מכשיר כניסה פעיל ולפחות עובד אחד רשום (passkey) */
  attendance?: boolean;
  /** הנהלת חשבונות (פער 8): נבחרה מערכת בשלב 11 (או "אין") */
  finance?: boolean;
};

/**
 * stationScreens — טאבלט / מסך לכל תחנה (ניהול ← טאבלטים); meals / attendance — רק כשהמודול דולק, ואז חובה עד שהוגדר (תפריט + שעת
 * סגירה; מכשיר כניסה + רישום עובד); finance — נסגר כשנבחרה מערכת באשף (חשבשבת / אחרת — נפתחה פנייה; "אין")
 */
export function checklist(f: ChecklistFacts): ChecklistItem[] {
  return [
    ...(f.server ? [] : [{ id: "server" as const, done: false, to: "/downloads", urgent: true, missing: true, ...(f.serverSkipped ? { note: f.serverSkipped } : {}) }]),
    { id: "company", done: f.company, to: "/manage?tab=identity" },
    { id: "numbering", done: f.numbering, to: "/setup/numbering" },
    { id: "firstJob", done: f.firstJob, to: "/wizard" },
    { id: "customers", done: f.customers, to: "/setup/import" },
    { id: "printers", done: f.printers, to: "/manage?tab=printers" },
    { id: "stationScreens", done: Boolean(f.stationScreens), to: "/manage?tab=tablets" },
    ...(f.meals === undefined ? [] : [{ id: "meals" as const, done: f.meals, to: "/manage?tab=meals" }]),
    ...(f.attendance === undefined ? [] : [{ id: "attendance" as const, done: f.attendance, to: "/manage?tab=attendance" }]),
    { id: "directPrint", done: f.directPrint, to: "/downloads", optional: true },
    { id: "finance", done: Boolean(f.finance), to: "" },
  ];
}

/** שורת הפנייה על הנהלת החשבונות (נפתחת בפתיחת המפעל); "" — אין מה לפתוח (לא נבחר / "אין") */
export function financeRequest(f: FinanceDraft): string {
  if (f.system !== "hash" && f.system !== "other") return "";
  return [`accounting: ${f.system === "hash" ? "Hashavshevet" : "other"}`, f.fileNo ? `file: ${f.fileNo}` : "", f.contact ? `contact: ${f.contact}` : ""].filter(Boolean).join(" · ");
}

/** פרטי המפעל במסמכים מספיקים למסמך ראשון: ח.פ. וכתובת (בעברית או באנגלית). שם — יש תמיד (plants.name), השאר רשות */
export function companyReady(p: { tax_id?: string | null; address_he?: string | null; address_en?: string | null } | null | undefined): boolean {
  return Boolean(p && (p.tax_id ?? "").trim() && ((p.address_he ?? "").trim() || (p.address_en ?? "").trim()));
}
