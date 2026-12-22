/**
 * בדיקות חשבשבת כבר בפתיחת ההזמנה (בעלים 25.11.2026, 10:17–10:19: "כבר בזמן פתיחת ההזמנה, כשפותחים הזמנה עם כרטיס פריט שלא קיים בחשבשבת,
 * באותו רגע זה ישאל אותי האם לפתוח כרטיס פריט בחשבשבת"; "כבר בפתיחת ההזמנה כל הדברים האלו צריכים כבר להיות מוגנים"; "מחיר אפס אין בעיה,
 * רק צריך חזרה של מחיר אפס ואישור, זה הכל"). חישוב בלבד, בלי מסד: גם המסך טוען את הקובץ הזה.
 *
 * אותם כללים כמו בדיקת השליחה (rules/hash-guard.ts guardNote) ואותו קובץ (hashavshevet.ts): שום דבר כאן לא משנה את מה שנשלח לחשבשבת.
 * מ־25.11 (החלטת CTO, "הגנה מלאה בפתיחת ההזמנה") שלושת הראשונים חוסמים שמירה — במסך ובשרת (orderHashRefusal, אותו כלל):
 *   • noCode — אין מק״ט (גם "—" של הקליטה, hashItemCode): "חסר מק״ט", לעולם לא כרטיס לפתיחה. חוסם (M00171 / M00172 / M00188)
 *   • longName — תיאור מעל 100 תווים: חוסם עד שמקצרים; ההצעה — 100 התווים הראשונים (מה שחשבשבת תשמור), לעריכה בחלון
 *   • price — מחיר שלא נכנס כמו שהוא לשורה 24 (10 תווים; מ־25.11 כל הספרות שנכנסות בהם, #185): חוסם, עם מה שהיה נשלח ומה להקליד במקומו (fix).
 *     תעודת יצוא נשלחת ב־0 בכל מקרה: המחיר שלה לא נחסם. שורה מאוחדת (סך חלקי יחידות, עד 6 ספרות — בעלים 18.11, D2) לא נחסמת על המחיר:
 *     המחיר שלה מחושב, אין מחיר ב־3 ספרות שנותן את הסך, וההפרש נרשם בשליחה (localPriceLossText). שאלה פתוחה ל־CTO
 *   • zeroPrice — מחיר 0 או ריק: לא שגיאה, רק "מחיר אפס — לאשר?"
 * הפריט עצמו בחשבשבת (קיים / חסר / לא ידוע) נבדק בשרת דרך ממסר השאילתות (order-hash-items.server.ts), ונשמר על השורה ב־spec.hashCard.
 */
import { MAX_ITEM_NAME, MISSING_ITEM, goesAtZero, hashItemCode, longItemName, noItemCode } from "@/lib/mes/rules/hash-guard";
import { hashPrice, priceFitsRow24, row24Text } from "@/lib/mes/hashavshevet";
import { blocksSave } from "@/lib/mes/rules/order-hash-block";

/** המחיר הגבוה ביותר ששורה 24 מחזיקה (6 ספרות, נקודה, 3 ספרות), כמו בבדיקת השליחה */
const MAX_ROW24_PRICE = 999_999.999;

export { MAX_ITEM_NAME };

/** הפריט בחשבשבת: found — יש לו מסמכים שם · missing — הממסר ענה ואין · unknown — לא נבדק / לא ענה בזמן: לא שואלים ולא חוסמים */
export type HashItemState = "found" | "missing" | "unknown";

/**
 * ההחלטה על פריט חסר, ב־orders.spec.hashCard: open — אושר לפתיחת כרטיס אוטומטית · missing — לא אושר, ההזמנה מסומנת "פריט חסר בחשבשבת".
 * ריק — לא נשאל (קיים, לא ידוע, או לפני 25.11)
 */
export const HASH_CARDS = ["open", "missing"] as const;
export type HashCardMark = (typeof HASH_CARDS)[number] | "";
export const hashCardMark = (v: unknown): HashCardMark => (HASH_CARDS.includes(v as (typeof HASH_CARDS)[number]) ? (v as HashCardMark) : "");
/** לרשומה ביומן השינויים של ההזמנה */
export const hashCardText = (code: string, mark: HashCardMark): string => (mark === "open" ? `${code}: אושר לפתוח כרטיס פריט בחשבשבת` : mark === "missing" ? `${code}: ${MISSING_ITEM}` : "");

export type OrderLineHashInput = { itemCode: string; description: string; unitPrice: string | number | null | undefined };

export type OrderLineHashChecks = {
  /** המק״ט כמו שהוא יוצא לחשבשבת; ריק = אין */
  code: string;
  noCode: boolean;
  longName: { length: number; cut: string } | null;
  /** typed — המחיר בהזמנה · sent — מה שנכתב בשורה 24 · fix — מה להקליד במקומו (מה שנכנס בשדה); "" — גדול מהשדה, אין מחיר שנכנס */
  price: { typed: string; sent: string; fix: string } | null;
  zeroPrice: boolean;
};

const priceOf = (v: OrderLineHashInput["unitPrice"]): number => {
  const text = String(v ?? "").trim().replace(",", ".");
  if (!text) return 0;
  const n = Number(text);
  return Number.isFinite(n) ? n : 0;
};

/** הבדיקות של שורה אחת. foreign — הזמנה מחו״ל: התעודה נשלחת ב־0 (hashavshevet.ts slots), ולכן אין אזהרת שורה 24 */
export function orderLineHashChecks(line: OrderLineHashInput, foreign = false): OrderLineHashChecks {
  const code = hashItemCode(line.itemCode).trim();
  const noCode = noItemCode(code);
  // התיאור שנשמר כשהשדה ריק הוא המק״ט (openPurchaseOrder): אותו טקסט שיגיע לשורה 28
  const longName = longItemName(line.description || line.itemCode || "");
  const price = priceOf(line.unitPrice);
  const sent = row24Text(price).trim();
  const exact = priceFitsRow24(price) && Number(sent) === price;
  return {
    code: noCode ? "" : code,
    noCode,
    longName,
    price: !foreign && price > 0 && !exact ? { typed: String(line.unitPrice ?? "").trim(), sent, fix: price <= MAX_ROW24_PRICE ? String(hashPrice(price)) : "" } : null,
    zeroPrice: goesAtZero(price),
  };
}

export type OrderLineFinding = OrderLineHashChecks & { item: HashItemState | "" };

/** יש מה להראות על השורה (אזהרה, שאלה או סימון) */
export const hasFinding = (c: OrderLineFinding): boolean => c.noCode || Boolean(c.longName) || Boolean(c.price) || c.zeroPrice || c.item === "missing";

/** מה שחוסם שמירה (CTO 25.11): חסר מק״ט, תיאור מעל 100, מחיר שלא נכנס לשורה 24. מחיר אפס ופריט חסר — שאלות, לא חסימה */
export { blocksSave };

/** הסיבות של שורה אחת, בעברית, כמו שהשרת מסרב (ההודעה של MesError) */
export function blockReasons(c: OrderLineHashChecks): string[] {
  const out: string[] = [];
  if (c.noCode) out.push("חסר מק״ט — משלימים מק״ט בשורה");
  if (c.longName) out.push(`תיאור ארוך מ־${MAX_ITEM_NAME} תווים (${c.longName.length}) — מקצרים ל־${MAX_ITEM_NAME} תווים לכל היותר`);
  if (c.price) {
    out.push(
      c.price.fix
        ? `המחיר ${c.price.typed} לא נכנס לשדה המחיר בחשבשבת (10 תווים) — היה נשלח ${c.price.sent}; מקלידים ${c.price.fix}`
        : `המחיר ${c.price.typed} גדול משדה המחיר בחשבשבת (עד ${MAX_ROW24_PRICE}) — היה נשלח ${c.price.sent}; מתקנים את המחיר או מפצלים את השורה`,
    );
  }
  return out;
}

/**
 * הסירוב של השרת לשמירת הזמנה (CTO 25.11): פתיחת הזמנה, שינוי הזמנה, הזמנה מהקליטה. label — איך לקרוא לשורה ("שורה 2", "פקע 660123").
 * "" — אין מה לחסום. foreign — הזמנה מחו״ל: המחיר לא נבדק (נשלחת ב־0). merged — שורה מאוחדת: המחיר המחושב שלה לא נבדק (D2)
 */
export function orderHashRefusal(lines: { label: string; line: OrderLineHashInput; merged?: boolean }[], foreign = false): string {
  const parts = lines.flatMap(({ label, line, merged }) => {
    const c = orderLineHashChecks(line, foreign || Boolean(merged));
    const why = blockReasons(c);
    return why.length ? [`${label}${c.code ? ` (${c.code})` : ""}: ${why.join("; ")}`] : [];
  });
  return parts.length ? `ההזמנה לא נשמרה — לא תעבור לחשבשבת כמו שהיא. ${parts.join(" · ")}` : "";
}

/** המק״טים לבדיקה בחשבשבת: כל מק״ט אמיתי פעם אחת (בלי "—" ובלי ריק), עד max */
export function codesToCheck(lines: OrderLineHashInput[], max = 20): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of lines) {
    const c = orderLineHashChecks(l);
    if (c.noCode || seen.has(c.code.toLowerCase())) continue;
    seen.add(c.code.toLowerCase());
    out.push(c.code);
  }
  return out.slice(0, max);
}

/** מצב הפריט של שורה מתוך התשובה לכל המק״טים (לפי אותיות קטנות) */
export function itemStateOf(c: OrderLineHashChecks, states: Record<string, HashItemState>): HashItemState | "" {
  if (c.noCode) return "";
  return states[c.code.toLowerCase()] ?? "unknown";
}

/** "לכולם" בחלון שלפני השמירה (בעלים 16.12: "נדרשת בחירה מרוכזת וי לכולם"): אותה תשובה לכל המפתחות, השאר נשארים */
export function setAll<V>(map: Record<string, V>, keys: string[], value: V): Record<string, V> {
  const out = { ...map };
  for (const k of keys) out[k] = value;
  return out;
}
