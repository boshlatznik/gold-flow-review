/**
 * סוג אספקה של הזמנה (מחסן סופרמרקט, בעלים 22.11.2026: "אני מייצר למלאי ולקוח מושך ממני — אני לא רוצה לראות את זה כמתאים לשיבוץ למשאית
 * ולא כזמין ליום יום"). 'mto' = לפי הזמנה, כמו תמיד. 'stock' = מוצר מוגמר שיוצר למלאי ללקוח, ונמשך לאורך זמן.
 *
 * הכלל של "בשטח היום־יומי" (שיבוץ, אפליקציית הנהג, תכנון שבוע, מונה הבית): הזמנה רגילה, או משטח שלוקט למשיכה פתוחה.
 * הוא כתוב בכמה שאילתות (תבנית SQL לא מורכבת מקטעים), ולכן DAY_TO_DAY_SQL כאן הוא הנוסח היחיד, ובדיקה מוודאת שכל צרכן מכיל אותו.
 * טהור: בלי מסד.
 */

export const SUPPLY_MODES = ["mto", "stock"] as const;
export type SupplyMode = (typeof SUPPLY_MODES)[number];

export const isSupplyMode = (v: unknown): v is SupplyMode => v === "mto" || v === "stock";

/** תנאי SQL: ההזמנה o והמשטח w בשטח היום־יומי. o = orders, w = work_orders (משטח / פקע) */
export const DAY_TO_DAY_SQL =
  "(o.supply_mode = 'mto' or exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where cl.order_id = o.id and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids)))))";

export type ShipBucket = "none" | "noted" | "ready" | "both" | "stock";

/**
 * באיזו קבוצה שורת הזמנה בלשונית "ממתינות למשלוח":
 *   noted — יש תעודה מונפקת פתוחה, ואין מה להנפיק (הופקה)
 *   ready — יש כמות להנפיק, ואין תעודה מונפקת (לא הופקה). טיוטה לא נחשבת "הופקה" (היא ב־ready, עם תג)
 *   both  — גם תעודה מונפקת וגם כמות להנפיק: בשתי הקבוצות
 *   stock — מחסן סופרמרקט בלי משיכה פתוחה: לא בשתיהן
 * limit: מה שאפשר להנפיק עכשיו. calloffOpen: משטח של ההזמנה בשטח היום־יומי (נאסף למשיכה פתוחה). draftOnly: יש טיוטה ואין תעודה מונפקת
 */
export function shipBucket(o: { supplyMode: string; limit: number; issuedNotes: number; calloffOpen?: boolean; draftOnly?: boolean }): ShipBucket {
  const hasNote = o.issuedNotes > 0;
  const hasQty = o.limit > 0;
  // טיוטה פתוחה בלי תעודה מונפקת: "לא הופקה" עם תג "טיוטה", גם כשאין כמות להנפיק וגם בסופרמרקט (היא בעבודה)
  if (o.draftOnly && !hasNote) return "ready";
  if (o.supplyMode === "stock" && !o.calloffOpen) return hasNote ? "noted" : hasQty ? "stock" : "none";
  if (hasNote && hasQty) return "both";
  if (hasNote) return "noted";
  return hasQty ? "ready" : "none";
}

/** שורה מופיעה בשבב: "הופקה" = noted / both. "לא הופקה" = ready / both */
export const inNoted = (b: ShipBucket) => b === "noted" || b === "both";
export const inReady = (b: ShipBucket) => b === "ready" || b === "both";

/** מה חוסם מעבר לסופרמרקט: משטח בטיוטת סריקה פתוחה, או שיבוץ למשאית ליום עתידי / היום. null = מותר */
export function stockMoveBlock(o: { inScanDraft: boolean; plannedTruck: string; plannedDay: string }): string | null {
  if (o.plannedTruck) return `הפקע משובצת ל${o.plannedTruck}${o.plannedDay ? ` ב־${o.plannedDay}` : ""}. מוציאים מהשיבוץ קודם`;
  if (o.inScanDraft) return "יש משטח של הפקע בטיוטת סריקה פתוחה. מסיימים או מסירים אותו קודם";
  return null;
}

/** מקום ברירת מחדל למשטח שעבר לסופרמרקט (בעלים 22.11: "מחסן תוצג"); המחסנאי מאשר או משנה בסריקה */
export const DEFAULT_FG_LOCATION = "תוצג";
