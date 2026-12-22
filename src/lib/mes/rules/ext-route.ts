/**
 * ניתוב עבודה בשלב "ספק חיצוני" (outsource) לספקים ולמפעל (בעלים 23.11). הכללים כאן, בלי מסד:
 * • checkSplit: הסכום של היעדים = הכמות בדיוק, כל יעד כמות שלמה וחיובית, יעד אחד לכל מכונה.
 * • planSplit: איזה יעד נשאר על הפקע עצמה ולאיזה נוצר משטח־בן. כמות לא מעגלים.
 * • קודי סירוב קבועים (המסך מתרגם): sum / int / dup / empty.
 * לא עושה: לא כותב ולא קורא מהמסד.
 */

export type ExtAfter = "return" | "direct";
export type ExtAlloc = { machineId: string; qty: number; after?: ExtAfter };

/** תחנת המשלוח ("ממתין למשלוח") — מזהה קבוע של השלב המובנה */
const SHIP = "ship";

/**
 * ברירת המחדל למה שקורה אחרי הספק (הבעלים, 23.11): הצעד הבא בנתיב של העבודה הוא משלוח / סוף הנתיב → הספק שולח ישר ללקוח ("direct");
 * יש עוד שלבים במפעל → הסחורה חוזרת אלינו ונסרקת בקבלה ("return"). המנהל יכול לשנות לכל יעד בדיאלוג הניתוב.
 * nextCenter: מזהה השלב הבא אחרי שלב הספק (null = אין)
 */
export function defaultAfter(nextCenter: string | null | undefined): ExtAfter {
  return !nextCenter || nextCenter === SHIP ? "direct" : "return";
}

export type SplitProblem = { code: "empty" | "int" | "dup" | "sum"; /** מה חסר (חיובי) או עודף (שלילי) */ remainder: number };

/** null = תקין */
export function checkSplit(total: number, allocs: ExtAlloc[]): SplitProblem | null {
  if (!allocs.length) return { code: "empty", remainder: total };
  for (const a of allocs) if (!Number.isInteger(a.qty) || a.qty <= 0) return { code: "int", remainder: 0 };
  if (new Set(allocs.map((a) => a.machineId)).size !== allocs.length) return { code: "dup", remainder: 0 };
  const sum = allocs.reduce((s, a) => s + a.qty, 0);
  return sum === total ? null : { code: "sum", remainder: total - sum };
}

/** היעד הגדול ביותר נשאר על הפקע (הראשון בשוויון); לכל יעד אחר נחתך משטח־בן. יעד יחיד — כל הפקע, בלי פיצול */
export function planSplit(allocs: ExtAlloc[]): { keep: number; cut: number[] } {
  if (allocs.length <= 1) return { keep: 0, cut: [] };
  let keep = 0;
  allocs.forEach((a, i) => {
    if (a.qty > allocs[keep]!.qty) keep = i;
  });
  return { keep, cut: allocs.map((_, i) => i).filter((i) => i !== keep) };
}

export type ExtRouteStatus = "pending_routing" | "routed" | "done" | "cancelled";
export type ExtAllocStatus = "routed" | "shipped_to_supplier" | "at_supplier" | "returned" | "received" | "done" | "cancelled";

/** ניתוב שאפשר לשנות: כל היעדים שלו עוד לא נסרקו */
export const canReroute = (statuses: ExtAllocStatus[]): boolean => statuses.every((s) => s === "routed" || s === "cancelled");

/**
 * הספק מוציא לעצמו תעודות משלוח: לא (בעלים 26.11: "כרגע ספק חיצוני "ספק טז" אינו מוציא תעודות לעצמו, רק שילוט").
 * המקום האחד שאומר את זה. "כרגע": כשזה ישתנה, משנים כאן (אין מסך הגדרה). המשמעות היום: משטח שנסרק אצלנו בידי עובדי המפעל,
 * בלי שום רישום של הספק עליו, מונפק אצלנו (extReturnScan → extTakeOffSupplier), גם כשהיעד שלו "ישר ללקוח".
 */
export const SUPPLIER_ISSUES_OWN_NOTES = false;

/** תחנת האריזה — מזהה קבוע של השלב המובנה */
const PACK = "pack";

export type RestStep = { centerId: string; status: "done" | "active" | "pending" };

/**
 * משטח שדווח על מכונה של ספק בשלב "ספק חיצוני" ביעד "ישר ללקוח", והשלב הבא בנתיב הוא אריזה: הספק אורז ומדפיס את השלט, אז המשטח הולך ישר
 * לממתין למשלוח, והאריזה נסגרת כ"בוצעה" במשטח הזה — כמו דילוג על נייר (בעלים 6.12, 192380/17: "משטח 17 · דווח 294 יח׳ אל אריזה",
 * והשלט של הספק לא נסרק לתעודה). rest: מזהי השלבים אחרי שלב הספק, לפי הסדר.
 * null = הכלל לא חל: הצעד הבא אינו אריזה, או שאחרי האריזה יש עוד תחנה במפעל (לא משלוח) — אז הסחורה באמת חוזרת אלינו.
 * אחרת: השלבים של תת־הפק״ע — האריזה done, ממתין למשלוח active (נוסף אם אין אותו בנתיב), מה שאחריו pending.
 */
export function supplierPackRest(rest: readonly string[]): RestStep[] | null {
  if (rest[0] !== PACK) return null;
  let head = 0;
  while (rest[head] === PACK) head++;
  if (head < rest.length && rest[head] !== SHIP) return null;
  const out: RestStep[] = rest.map((centerId, i) => ({ centerId, status: i < head ? "done" : i === head ? "active" : "pending" }));
  if (head === rest.length) out.push({ centerId: SHIP, status: "active" });
  return out;
}
