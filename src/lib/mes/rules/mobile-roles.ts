/**
 * DISPATCH-V2 — האפליקציה לפי תפקיד (the owner 1.12, אושר: "אפליקציה אחת, התפקיד קובע את מסך הבית"). הנהג נשאר באפליקציית הטלפון המצומד
 * (/api/driver); כאן — המחסנאי, הסדרן והבעלים ב־/m. מי שיש לו כמה תפקידים מקבל מתג בין הבתים. טהור.
 */
import { moveKey } from "./board-v2";
import { canOpen, canScanPallets, hasRole, isPartner, type Who } from "./roles";

export type MobileRole = "warehouse" | "dispatcher" | "owner" | "office";

/** הבתים שמותר לפתוח, הראשון = בית ברירת המחדל */
export function mobileRoles(who: Who, machines: { centerId: string }[]): MobileRole[] {
  if (isPartner(who) || who.trial) return [];
  const out: MobileRole[] = [];
  if (hasRole(who, "owner")) out.push("owner");
  // סדרן: מי שפותח את סידור המשלוחים (כמו /dispatch: אדמיניסטרציה / ייצור, והבעלים)
  if (hasRole(who, "admin", "production")) out.push("dispatcher");
  // מחסנאי: מי שסורק משטחים (מנהל אדמיניסטרציה / ייצור, או עובד בתחנת ממתין למשלוח)
  if (canScanPallets(who, machines)) out.push("warehouse");
  // המשרד (האפליקציה האחת, the owner 2.12; one-app.md §3): אדמיניסטרציה, מכירות, קדם דפוס — משימות, אישורים, תעודות, שאילתא
  if (hasRole(who, "admin", "sales", "prepress")) out.push("office");
  return out;
}

/**
 * "הפקת תעודה" בבית של כל תפקיד בטלפון (the owner 6.12: "אני הבעלים, למה לא נותן לי להוציא תעודה?"): הכניסה לסריקה (/ship-scan: סורקים או מקלידים
 * משטח → טיוטה → «אשר והפק») הייתה רק בבית של המחסנאי. הבעלים והמשרד לא ראו אותה. מי שמותר לו לסרוק (canScanPallets, גם בשרת) מקבל כרטיס בכל בית.
 */
export const canIssueFromPhone = (who: Who, machines: { centerId: string }[]): boolean => !isPartner(who) && !who.trial && canScanPallets(who, machines);

/**
 * "איפה המשאיות" from the screens the warehouse already works in (the owner 15.12: "מוטי (מחסנאי) לא רואה את מיקום הנהג"): the truck's
 * location is on the warehouse home /m/warehouse (PR 545), but Moti works on the site (ship queue, pallet scan) and never opened it.
 * The link shows to whoever has the warehouse home and may open it (module new_app on).
 */
export const showTrucksWhere = (who: Who, machines: { centerId: string }[]): boolean => mobileRoles(who, machines).includes("warehouse") && canOpen(who, "/m/warehouse");

export const homeRole = (who: Who, machines: { centerId: string }[], wanted?: string): MobileRole | null => {
  const allowed = mobileRoles(who, machines);
  return allowed.includes(wanted as MobileRole) ? (wanted as MobileRole) : (allowed[0] ?? null);
};

/**
 * הסדרן בטלפון: מה כל פעולה קוראת לשרת, בסדר. אותו רצף כמו בלוח (assign ואז computeDayPlan):
 * - הזזה (earlier / later) = שינוי סדר (saveStopOrder);
 * - העברה למשאית אחרת = שיבוץ ואז חישוב של המשאית שקיבלה, אחרת התחנה נשארת "לא בסידור המחושב" וגם נהג שכבר קיבל את הסידור לא רואה אותה;
 * - הוצאה = שיבוץ ל"" (התחנה יוצאת מהמסלול החי בלי חישוב).
 * סידור שהנהג כבר קיבל מחזיר REASON_NEEDED כשהמתג logix_blocks דולק: הסיבה נשאלת פעם אחת ונשלחת בכל השלבים.
 */
export type DispatcherMove = { kind: "earlier" | "later"; key: string } | { kind: "transfer"; ids: string[]; to: string } | { kind: "takeOff"; ids: string[] };
export type DispatcherStep = { call: "order"; keys: string[] } | { call: "assign"; ids: string[]; deviceId: string } | { call: "compute"; deviceId: string };
export function dispatcherSteps(move: DispatcherMove, keys: string[]): DispatcherStep[] {
  if ("key" in move) {
    const at = keys.indexOf(move.key);
    if (at < 0) return [];
    const next = moveKey(keys, move.key, at + (move.kind === "earlier" ? -1 : 1));
    return next.join("|") === keys.join("|") ? [] : [{ call: "order", keys: next }];
  }
  if (!move.ids.length) return [];
  if (move.kind === "takeOff") return [{ call: "assign", ids: move.ids, deviceId: "" }];
  return [{ call: "assign", ids: move.ids, deviceId: move.to }, { call: "compute", deviceId: move.to }];
}
