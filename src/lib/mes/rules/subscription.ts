/**
 * מנוי המפעל (הבעלים 8.12.2026, D-7/D-8): מנוי אחד למפעל, חבילות לפי מספר משתמשים, פיילוט של 30 יום, הפעלה ידנית על ידי בעל הפלטפורמה.
 * כאן הכללים בלבד (טהורים, גם לבדיקות): מה המצב של מפעל, ואילו פעולות נחסמות. הטעינה מהמסד: api/plan-limits.ts.
 *
 * • מפעל פנימי (edition 'internal', אות הזהב; עמודה חסרה = פנימי): בלי הגבלה ובלי פיילוט.
 * • מפעל ניסיון (/trial) — לא כאן: יש לו מכסות משלו (rules/trial.ts).
 * • פיילוט: ממשיך 30 יום (billing_settings.pilot_days) מפתיחת המפעל. אחרי זה — קריאה בלבד לפעולות שברשימה, עד הפעלה.
 * • הרשימה של מה שנחסם קטנה ומפורשת: REFUSED_WHEN_READ_ONLY. כל השאר (קריאה, דיווח בתחנה, משלוחים) ממשיך לעבוד.
 * • מכסת משתמשים: חברים במפעל (בלי משתמשי ספק חיצוני — UNKNOWN-25 פתוחה) מול max_users של החבילה. ריק = ללא הגבלה.
 */

export type PlanAction = "create_order" | "create_work_order" | "add_member";

/** הפעולות היחידות שנחסמות כשהפיילוט נגמר או המנוי מושהה */
export const REFUSED_WHEN_READ_ONLY: readonly PlanAction[] = ["create_order", "create_work_order", "add_member"];

export const INTERNAL_EDITION = "internal";
export const DEFAULT_PILOT_DAYS = 30;

export type SubStatus = "pilot" | "active" | "suspended";
export type SubRow = { packageId: string | null; status: SubStatus; pilotEndsAt: Date | null } | null;

export type SubInput = {
  edition: string | null | undefined;
  /** מפעל ניסיון של /trial — מחוץ למנגנון הזה */
  isTrial: boolean;
  row: SubRow;
  plantCreatedAt: Date;
  pilotDays: number;
  /** max_users של החבילה שחלה על המפעל (ריק = ללא הגבלה) */
  maxUsers: number | null;
  used: number;
  now: Date;
};

export type SubState = {
  /** פנימי / ניסיון: אין מכסה ואין נעילה */
  exempt: boolean;
  status: SubStatus | "internal";
  maxUsers: number | null;
  used: number;
  pilotEndsAt: Date | null;
  pilotExpired: boolean;
  readOnly: boolean;
  readOnlyReason: "" | "pilot_expired" | "suspended";
};

/** מה שמצוין במפעל בלי עמודת edition (לפני מיגרציה 0343): פנימי */
export const editionOf = (raw: string | null | undefined): string => (raw && raw.trim() ? raw.trim() : INTERNAL_EDITION);

export function judge(i: SubInput): SubState {
  const edition = editionOf(i.edition);
  if (edition === INTERNAL_EDITION || i.isTrial) {
    return { exempt: true, status: "internal", maxUsers: null, used: i.used, pilotEndsAt: null, pilotExpired: false, readOnly: false, readOnlyReason: "" };
  }
  const status: SubStatus = i.row?.status ?? "pilot";
  const pilotEndsAt = status === "pilot" ? (i.row?.pilotEndsAt ?? new Date(i.plantCreatedAt.getTime() + i.pilotDays * 86_400_000)) : (i.row?.pilotEndsAt ?? null);
  const pilotExpired = status === "pilot" && pilotEndsAt !== null && pilotEndsAt.getTime() <= i.now.getTime();
  const readOnlyReason = status === "suspended" ? "suspended" : pilotExpired ? "pilot_expired" : "";
  return { exempt: false, status, maxUsers: i.maxUsers, used: i.used, pilotEndsAt, pilotExpired, readOnly: readOnlyReason !== "", readOnlyReason };
}

/** כתובת מסך "המנוי שלי" שההודעות מפנות אליה */
export const UPGRADE_PATH = "/manage?tab=subscription";

/** null — מותר. אחרת הודעת סירוב (עברית · אנגלית, כמו שאר סירובי המערכת) עם הפניה ל"שדרוג חבילה" */
export function refusal(state: SubState, action: PlanAction): string | null {
  if (state.exempt) return null;
  if (state.readOnly && REFUSED_WHEN_READ_ONLY.includes(action)) {
    return state.readOnlyReason === "suspended"
      ? `המנוי של המפעל מושהה: אפשר לקרוא ולדווח, לא להוסיף. שדרוג חבילה: ${UPGRADE_PATH} · The plant's subscription is suspended: read-only. Upgrade package: ${UPGRADE_PATH}`
      : `תקופת הפיילוט הסתיימה: המפעל לקריאה בלבד עד הפעלת חבילה. שדרוג חבילה: ${UPGRADE_PATH} · The pilot has ended: the plant is read-only until a package is activated. Upgrade package: ${UPGRADE_PATH}`;
  }
  if (action === "add_member" && state.maxUsers !== null && state.used >= state.maxUsers) {
    return `החבילה מאפשרת עד ${state.maxUsers} משתמשים, ויש ${state.used}. שדרוג חבילה: ${UPGRADE_PATH} · Your package allows up to ${state.maxUsers} users and you have ${state.used}. Upgrade package: ${UPGRADE_PATH}`;
  }
  return null;
}

export const REASON_MIN = 3;
