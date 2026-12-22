/**
 * LOGIX שלב 1 (audit/LOGIX-plan-for-GPT.md, "מודל הנתונים"): מצב אחד לכל משטח, מחושב מהנתונים הקיימים. טהור — לשרת, למסך ולבדיקות.
 *
 * יוצר → ממתין QA → מוכן → משוריין → על המשאית → בדרך → נמסר / חזר, ועוד "לא ידוע, ממתין לאישור מסירה".
 * - "בדרך" רק עם הוכחה שהמשטח הזה יצא: סריקת טעינה (pallet_loads) או סידור שהנהג קיבל ושהתעודה ברשימה שלו, וגם המשאית יצאה
 *   מהמפעל. אישור סידור לבד, או GPS של המשאית לבד, לא מוכיחים.
 * - תעודה שלא נחתמה מיום שעבר: "לא ידוע". יוצאים ממנו רק בפעולת אדם (חתימה, צילום נייר, אישור מנהל, "הסחורה כאן, לשבץ מחדש" = "חזר").
 * - "נמסר" נושא את אופן האישור (deliveries.pod_method). pod_signed_at לבד לא נחשב חתימה.
 * - שיבוץ מותנה של פקע שעוד בייצור הוא כוונה: המשטח נשאר "יוצר" גם אם יש לו חלק בלוח.
 */

export const PALLET_STATES = ["producing", "qa", "ready", "reserved", "loaded", "on_way", "delivered", "returned", "unknown"] as const;
export type PalletState = (typeof PALLET_STATES)[number];

export const PALLET_STATE_LABEL: Record<PalletState, string> = {
  producing: "יוצר",
  qa: "ממתין QA",
  ready: "מוכן",
  reserved: "משוריין",
  loaded: "על המשאית",
  on_way: "בדרך",
  delivered: "נמסר",
  returned: "חזר",
  unknown: "לא ידוע, ממתין לאישור מסירה",
};

/** אופן אישור המסירה, לפי deliveries.pod_method. ריק = לא ידוע (נחתם לפני שהשדה נשמר) */
export type PodKind = "signature" | "paper" | "manager" | "accounting" | "warehouse" | "";

export function podKind(method: string): PodKind {
  const m = (method || "").trim();
  if (m === "manual") return "manager";
  if (m === "hash") return "accounting";
  if (m === "paper" || m === "photo") return "paper";
  if (m === "warehouse") return "warehouse";
  return m ? "signature" : "";
}

export type PalletFacts = {
  /** איפה המשטח במסלול: עוד בתחנות, בממתין למשלוח (השלב הפעיל = ship), או שאין לו שלב פעיל */
  stage: "production" | "ship" | "gone";
  /** אישור QA (rules/pallet-qa.ts, בעלים 22.11). "none" = אין QA במפעל (truck_settings.logix_qa ריק) — לא עוצר */
  qa: "ok" | "pending" | "none";
  /** תביעה פעילה: חלק בלוח (part) או תעודה (note). null = לא משוריין */
  claim: "part" | "note" | null;
  /** התעודה האחרונה שלא בוטלה שהמשטח בה */
  note: { status: "draft" | "issued" | "shipped"; podMethod: string; day: string } | null;
  /** המשטח נסרק בטעינה ביום התעודה */
  loaded: boolean;
  /** הסידור שהנהג קיבל כולל את התעודה */
  driverHasPlan: boolean;
  /** המשאית של התעודה יצאה מהמפעל באותו יום */
  departed: boolean;
  /** רישום קיים אומר שהמשטח חזר למפעל: "הסחורה כאן, לשבץ מחדש" על תעודה מיום שעבר, או תעודה שנחתמה כשמההזמנה שלו לא נמסר כלום */
  returned: boolean;
  today: string;
};

export type PalletStateResult = { state: PalletState; label: string; pod?: PodKind };

export function palletState(f: PalletFacts): PalletStateResult {
  const out = (state: PalletState, pod?: PodKind): PalletStateResult => ({ state, label: PALLET_STATE_LABEL[state], ...(pod === undefined ? {} : { pod }) });
  // חזר קודם ל"נמסר" ול"לא ידוע": תעודה שנחתמה בלי שנמסר ממנה כלום לא נמסרה, ואדם שרשם שהסחורה כאן הוציא אותה מ"לא ידוע"
  if (f.returned) return out("returned");
  if (f.note?.status === "shipped") return out("delivered", podKind(f.note.podMethod));
  if (f.note?.status === "issued") {
    // תעודה מיום שעבר שלא נחתמה: אין הוכחה מה קרה איתה
    if (f.note.day && f.note.day < f.today) return out("unknown");
    const proof = f.loaded || f.driverHasPlan;
    if (proof && f.departed) return out("on_way");
    if (f.loaded) return out("loaded");
    return out("reserved");
  }
  // טיוטה או סריקה מחזיקות את המשטח
  if (f.note?.status === "draft") return out("reserved");
  if (f.stage === "production") return out("producing");
  if (f.stage === "gone") return out("unknown");
  if (f.qa === "pending") return out("qa");
  if (f.claim) return out("reserved");
  return out("ready");
}
