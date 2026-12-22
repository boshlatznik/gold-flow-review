/**
 * בקרה סביב הקליטה לחשבשבת (בעלים 2.11.2026: "מערכת שתמנע שגיאות"). חישוב בלבד, בלי מסד.
 * • guardNote — לפני השליחה. stop: מה שהקליטה תדחה (Stock.0xx, הנוסח נקרא מהשרת 2.11), או מה שהקובץ היה חותך בלי שגיאה ומכניס
 *   נתון שגוי. warn: לא שגיאה, אבל כדאי לדעת.
 * • compareImported — אחרי הקליטה: המסמך שנוצר מול מה שנשלח.
 * • hashBackupWarnings — מה דורש טיפול בגיבוי חברת החשבשבת.
 */
import { fit, isForeign, type HashLine } from "@/lib/mes/hashavshevet";
import { clean, DOC_NO_MAX, fileLength, IMOVEIN, ITEMIN, keyIssue, lostChars, priceIssue, QTY_MAX, RATE_MAX } from "@/lib/mes/rules/hash-limits";
import type { HashItemCard } from "@/lib/mes/hash-cards";
import { itemKey, sameItem } from "@/lib/mes/rules/item-key";
import { ZERO_PRICE } from "@/lib/mes/rules/hash-zero-price";

/**
 * stop — מה שעוצר את התעודה. hard — מה שעוצר בכל מצב של הבדיקה (guard_mode). מ־24.11.2026 (CTO, תוכנית A: "Hold a note only when there is truly
 * no way to send it") מה שהקובץ היה כותב כנתון אחר הוא hard: מפתח שחיתוך היה רושם על פריט / חשבון אחר, כמות או מחיר שהשדה היה כותב כמספר
 * אחר, מסמך שכבר בחשבשבת. עד אז, במצב warn (ברירת המחדל), אלה יצאו לחשבשבת חתוכים או שגויים. מה שאפשר לתקן תוקן לפני הבדיקה
 * (rules/hash-fit prepareNote) ונרשם כהערה. stop בלבד (נעצר רק במצב block): השער של מטבע ההזמנה — שדות השער לא נכתבים לקובץ מאז 24.11 23:31.
 * warn — הערה בלבד: מחיר 0, תיאור מעל 100 (נכתב מקוצר, CTO 25.11), וטקסט שייחתך בשורה שלא עברה את prepareNote. ההודעות אומרות מה לתקן
 */
export type GuardResult = { stop: string[]; warn: string[]; hard?: string[] };

/** אורך תיאור הפריט בקובץ (שורה 28, ושם כרטיס פריט חדש ב־ITEMIN). ארוך מזה נכתב מקוצר ל־100 התווים הראשונים */
export const MAX_ITEM_NAME = IMOVEIN.itemName.len;
/** תחילת האזהרה על תיאור שנכתב מקוצר בחשבשבת */
export const NAME_CUT = "תיאור ארוך מ־100 תווים, נחתך בחשבשבת: ";
/**
 * הסיבה לעצירה כשמחיר יצוא לא נכנס לשורה 24: הטקסט מופיע בהודעה, בלוג ובדיווח (last_report.priceHeld). מ־24.11 23:31 תעודת יצוא נכתבת
 * בש"ח ובמחיר 0 (the owner; hashavshevet.ts slots), ולכן שום תעודה לא נעצרת בגלל אורך המחיר
 */
export const PRICE_DOES_NOT_FIT = "price does not fit row 24";

/**
 * פריט שאין לו כרטיס בחשבשבת (CTO 25.11, תיקון קבוע לתעודות תקועות): התעודה לא נשלחת — היא הייתה נכשלת — ונעצרת בכל מצב עם המק״ט.
 * שלב כרטיסי הפריט האוטומטי (HASH_ITEM_CARDS_AUTO=1) פותח את הכרטיס לפני התעודה; כבוי — התעודה מחכה עד שהכרטיס קיים, ויוצאת בריצה שאחריו
 */
export const MISSING_ITEM = "פריט חסר בחשבשבת";
/**
 * מק״ט של שורה כפי שיוצא לחשבשבת. "—" הוא סימן של הקליטה מהמייל / הסריקה כשלא נמצא מק״ט (mail/ingest, scan-read), לא מק״ט: הוא נחשב
 * שורה בלי מק״ט (עצירה עם "השלימו מק״ט"), ולעולם לא כרטיס פריט "—" (M00171 / M00172 / M00188 של לקוח ב, 25.11)
 */
export const hashItemCode = (code: string | null | undefined): string => ((code ?? "").trim() === "—" ? "" : (code ?? ""));
/**
 * תעודת יצוא (מסמך 135) לא נשלחת (CTO 25.11 09:3x, אחרי 26/P00005): Masofon2 דוחה אותה גם בש״ח ("Stock.100 מטבע המסמך חייב להיות זהה
 * למטבע המוביל בחברה", לקוח 12009). עד שהסיבה תוסדר היא נעצרת בכל מצב, ושליחה חוזרת שלה מסורבת. HASH_EXPORT_SEND=1 משחרר
 * 25.11 (the owner): בסיס הנתונים של חשבשבת עודכן, והעצירה שוחררה — HASH_EXPORT_SEND=1 בייצור. בלי המשתנה (פיתוח, בדיקות) היא עדיין עוצרת
 */
export const EXPORT_HELD = "תעודת יצוא מוחזקת: חשבשבת דוחה מסמך יצוא (Stock.100, מטבע המסמך) — לא נשלחת עד שהסיבה תוסדר";
export const exportSendOn = () => process.env.HASH_EXPORT_SEND === "1";
export const itemCardsAutoOn = () => process.env.HASH_ITEM_CARDS_AUTO === "1";
/**
 * מספר הפקע ב"מס' הזמנה פנימי" (סכום נוסף 2 כותרת, שורה 51; the owner 25.11). השדה מאריך את הרשומה (854 → 867), והקליטה האוטומטית מחילה עד היום את
 * H:\rep\imovein.prm הישן (854; כל מבנה אחר נכשל שם — SKILL.md, Stock.100). לכן כבוי עד שהסוכן עם Mirror-Prm (#208) מותקן ב־MAIN_SERVER
 * (אישור של the owner) ותעודה אחת נקלטה בו: אז HASH_INTERNAL_ORDER=1. בלעדיו הקובץ בדיוק כמו קודם, חוץ מעמודת "פרטים" (שורה 71) שבאותו מקום
 */
export const internalOrderOn = () => process.env.HASH_INTERNAL_ORDER === "1";

/** רוחב השדות בקובץ: מקור אחד ב־rules/hash-limits.ts */
const MAX_ITEM = IMOVEIN.itemCode.len;
const MAX_KEY = IMOVEIN.customerKey.len;

/** תווים שאין להם ייצוג בקידוד הקובץ הופכים לרווח (rules/hash-limits lostChars: אותה טבלת Windows-1255 שהקובץ נכתב בה) */
const lostInFile = (text: string) => lostChars(text).length > 0;
const allZeros = (text: string) => /^0+$/.test(text);

/**
 * הכללים של השורה, אחד לבדיקת השליחה (guardNote) ולפתיחת ההזמנה (rules/order-hash-checks.ts, בעלים 25.11: "כבר בפתיחת ההזמנה כל
 * הדברים האלו צריכים כבר להיות מוגנים"). כאן רק התנאי; מה עושים איתו — אצל מי שקורא.
 * • noItemCode — שורה בלי מק״ט (ריק או אפסים). ה־"—" של הקליטה מתורגם קודם ב־hashItemCode
 * • longItemName — תיאור שחשבשבת שומרת מקוצר: האורך, ומה שנכתב בפועל (fit: 100 התווים הראשונים, תו אחד = בית אחד)
 * • goesAtZero — מחיר שנשלח במחיר 0
 */
export const noItemCode = (code: string): boolean => {
  const item = code.trim();
  return !item || allZeros(item);
};
export function longItemName(name: string): { length: number; cut: string } | null {
  const length = name.trim().length;
  return length > MAX_ITEM_NAME ? { length, cut: fit(name, MAX_ITEM_NAME, "left").trimEnd() } : null;
}
export const goesAtZero = (price: number): boolean => price === 0;

export function guardNote(lines: HashLine[], context: { exists?: string }): GuardResult {
  const stop = new Set<string>();
  const hard = new Set<string>();
  const warn = new Set<string>();
  const hold = (text: string) => {
    stop.add(text);
    hard.add(text);
  };
  // תעודה שכבר קיימת בחשבשבת (מספר + לקוח + סוג, סטטוס שאינו זמני) לעולם לא נשלחת שוב (M00007 נקלטה פעמיים ב־30.10)
  if (context.exists) hold(`כבר קיימת בחשבשבת (${context.exists}) — לא נשלחת שוב`);
  if (!lines.length) hold("תעודה בלי שורות לשליחה");
  for (const l of lines) {
    const key = clean(l.customerKey);
    const item = clean(l.itemCode);
    const keyProblem = keyIssue("customerKey", key);
    if (keyProblem === "empty") hold("חסר מס׳ לקוח בחשבשבת");
    else if (keyProblem === "long") hold(`מס׳ לקוח ארוך מ־${MAX_KEY} תווים: ${key} — חיתוך היה רושם את התעודה על חשבון אחר`);
    else if (keyProblem === "chars") hold(`מס׳ לקוח עם תווים שאין בקובץ: ${key}`);
    if (!(l.docNo > 0) || l.docNo > DOC_NO_MAX) hold(`מספר תעודה לא תקין לקובץ: ${l.docNo}`);
    const itemProblem = keyIssue("itemCode", item);
    if (itemProblem === "empty") {
      // M00171 / M00172 / M00188: שורה בלי מק״ט הפיקה קובץ שנכשל. "—" (hashItemCode) הוא מה שנשמר בשורה בלי מק״ט: גם הוא בלי מק״ט, ולעולם
      // לא כרטיס פריט "—". מק״ט שמשלימים בשורת ההזמנה נכנס לתעודה בריצה הבאה (hashLinesFor)
      const name = clean(l.itemName);
      hold(`שורה בלי מק״ט${name ? ` (${name.slice(0, 40)})` : ""} — השלימו מק״ט בשורת ההזמנה (שינוי הזמנה), והתעודה תישלח איתו בריצה הבאה`);
    } else if (itemProblem === "long") hold(`מק״ט ארוך מ־${MAX_ITEM} תווים: ${item} — חיתוך היה פותח פריט אחר בחשבשבת; מתקנים את המק״ט בשורת ההזמנה`);
    else if (itemProblem === "chars") hold(`מק״ט עם תווים שאין בקובץ: ${item} — רווח במקומם היה פותח פריט אחר; מתקנים את המק״ט בשורת ההזמנה`);
    if (!Number.isFinite(l.qty) || l.qty <= 0) hold(`כמות לא תקינה: ${l.qty} (${item})`);
    else if (l.qty > QTY_MAX) hold(`כמות גדולה ממה שהקובץ מקבל: ${l.qty} (${item})`);
    if (priceIssue(l.price)) hold(`מחיר לא תקין לקובץ: ${l.price} (${item})`);
    // שורה בלי מחיר נשלחת במחיר 0 ולא עוצרת את התעודה, בשום מצב של הבדיקה (בעלים 24.11.2026; עד אז, מ־23.11, היא עצרה במצב block).
    // מחיר מההזמנה בחשבשבת כבר מולא לפני הבדיקה (buildHashFiles), אז 0 כאן הוא מה שייכנס לקובץ. נרשמת כהערה עם המק״ט, והמסך מסמן את השורה.
    // 0 שהוקלד הוא מחיר (CTO 24.11, M00199): בלי הערה
    else if (goesAtZero(l.price) && l.priceMissing !== false) warn.add(`${ZERO_PRICE}${item || "בלי מק״ט"}`);
    // תעודת יצוא נכתבת במטבע ההזמנה ובמחיר 0, עם שער בנק ישראל (hashavshevet.ts slots, 25.11). Masofon2 דוחה מסמך יצוא במטבע המוביל (Stock.023)
    // ומסמך במט"ח בלי שער: תעודה כזו נעצרת בכל מצב של הבדיקה (hard) — לא נשלחת כדי להיכשל, ולעולם לא בשער 1
    if (l.foreign) {
      if ((l.currency ?? "ILS") === "ILS") hold("תעודת יצוא במטבע שקל: חשבשבת לא מקבלת מסמך יצוא במטבע המוביל (Stock.023) — קבעו מטבע בהזמנה או בכרטיס הלקוח");
      else if (!(Number(l.rate) > 0)) hold(`אין שער ל־${l.currency}`);
      else if (Number(l.rate) > RATE_MAX) hold(`שער גדול ממה שהקובץ מקבל: ${l.rate}`);
    }
    // תעודת ייצוא בלי שורת הזמנת יצוא: בחשבשבת ההזמנה לא תתעדכן כמסופקת והחשבון שאיש ה־IT לשעבר יפיק לא יהיה מקושר לה. אזהרה בלבד, לא עצירה (בעלים, 23.11 13:49: "Send it with a warning")
    if (l.foreign && !l.aux && !(Number(l.baseMoveId) > 0)) warn.add(`לא קושרה להזמנת יצוא בחשבשבת: ${item}`);
    // שורה שלא עברה את prepareNote (קריאה ישירה): מה שהקובץ יחתוך
    if (fileLength(l.customerOrder) > IMOVEIN.customerOrder.len) warn.add(`הזמנת לקוח ארוכה מ־${IMOVEIN.customerOrder.len} תווים, תיחתך בחשבשבת`);
    // תיאור מעל 100 תווים (M00171 / M00172 / M00188, לקוח ב): נכתב בחשבשבת מקוצר ל־100 התווים הראשונים (fit, תו אחד = בית אחד, כך ששום שדה אחריו
    // לא זז); ב־GOLD FLOW נשאר התיאור המלא. אזהרה, לא עצירה (CTO 25.11: "truncate safely to 100 chars at export")
    const long = longItemName(l.itemName);
    if (long) warn.add(`${NAME_CUT}${item || "בלי מק״ט"} (${long.length} תווים) — בחשבשבת ייכתבו ${MAX_ITEM_NAME} התווים הראשונים, ב־GOLD FLOW נשאר המלא`);
    if (fileLength(l.altKey) > IMOVEIN.altKey.len) warn.add(`מספר מבלט ארוך מ־${IMOVEIN.altKey.len} תווים, ייחתך בחשבשבת: ${clean(l.altKey)}`);
  }
  return { stop: [...stop], warn: [...warn], hard: [...hard] };
}

/**
 * כרטיס פריט חדש לפני ITEMIN (תיקון חירום 23.11, B): מה שבמבנה של הקובץ (hash-cards.ts: מפתח 20 תווים, שם 100, קוד מיון 9 ספרות, יחידה 5):
 * ערך ארוך יותר נחתך בשקט ושם ריק נדחה, וכרטיס שנדחה גורר איתו את התעודה שלו (22 מקטים חדשים לא הופיעו בשום מסמך בחשבשבת).
 * המבנה במאגר קובע אורכים בלבד, בלי רשימת תווים מותרים: נבדקים תווים שאין בקידוד Windows-1255 (הופכים לרווח), תווי בקרה, ורווח בקצה
 * המפתח (נחתך ומשנה אותו). הסיבה האמיתית של דחייה אחרת תגיע מיומן Masofon2, שהסוכן מחזיר.
 * מחזיר את מה שיש לתקן, בעברית; ריק = הכרטיס תקין
 */
export function guardCard(card: HashItemCard): string[] {
  const out: string[] = [];
  const key = card.key;
  const name = card.name.trim();
  if (!key.trim()) out.push("מפתח הפריט ריק");
  else {
    if (key !== key.trim()) out.push(`מפתח הפריט עם רווח בקצה: "${key}"`);
    if ([...key].length > ITEMIN.key.len) out.push(`מפתח הפריט ארוך מ־${ITEMIN.key.len} תווים (${[...key].length}): ${key}`);
    if ([...key].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) out.push(`מפתח הפריט עם תו בקרה: ${JSON.stringify(key)}`);
    else if (lostChars(key).length) out.push(`מפתח הפריט עם תווים שאין בקובץ: ${key}`);
  }
  if (!name) out.push("שם הפריט ריק");
  else if (lostInFile(name)) out.push(`שם הפריט עם תווים שאין בקובץ: ${name}`);
  if (!Number.isInteger(card.sortCode) || card.sortCode < 0 || card.sortCode > 999_999_999) out.push(`קוד המיון של הפריט לא תקין: ${card.sortCode}`);
  if ([...card.unit].length > ITEMIN.unit.len) out.push(`יחידת הפריט ארוכה מ־${ITEMIN.unit.len} תווים: ${card.unit}`);
  return out;
}

export const guardText = (g: GuardResult) => [...g.stop, ...g.warn].join(" · ");

export type HashImportedDoc = {
  /** כמה מסמכים נמצאו בחשבשבת עם המספר הזה ללקוח הזה */
  count: number;
  /** Stock.Status: 1 הופק, 0 מאגר זמני */
  status: number;
  documentId: number;
  /** price — אחרי הנחת השורה */
  lines: { item: string; qty: number; price: number }[];
  /** מלאי לפני ואחרי, רק לפריטים שלא נגעו בהם מסמכים אחרים באותו זמן */
  balance?: { item: string; before: number; after: number; expected: number }[];
  /** תעודת חו״ל: הפוטר כמו שנשמר בחשבשבת — משקל (ExtraText2), משטחים (ExtraText5), קרטונים (ExtraNum1), יח׳ בקרטון (ExtraNum2). סוכן ישן לא שולח */
  extra?: { weight: string; pallets: string; boxes: number; perBox: number } | null;
};

const QTY_TOLERANCE = 0.001;
/** המחיר בקובץ: כל הספרות ששורה 24 מקבלת (the owner 25.11), בלי הנחה. חשבשבת שומרת לפי ההגדרה שלה — ההשוואה מול המחיר המדויק */
const PRICE_TOLERANCE = 0.001;
const BALANCE_TOLERANCE = 0.01;

export function compareImported(sent: HashLine[], doc: HashImportedDoc): string[] {
  const out: string[] = [];
  if (doc.count > 1) out.push(`נמצאו בחשבשבת ${doc.count} מסמכים עם המספר הזה`);
  if (Number(doc.status) !== 1) out.push(`התעודה לא הופקה בחשבשבת (סטטוס ${doc.status})`);
  const foreign = sent.some((l) => l.foreign);
  const wanted = foreign ? 135 : 10;
  if (sent.length && Number(doc.documentId) !== wanted) out.push(`סוג מסמך ${doc.documentId} במקום ${wanted}`);
  type Sum = { code: string; qty: number; price: number };
  const add = (rows: { code: string; qty: number; price: number }[]) => {
    const list: Sum[] = [];
    for (const row of rows) {
      const hit = list.find((x) => sameItem(x.code, row.code) || itemKey(x.code) === itemKey(row.code));
      if (hit) hit.qty += row.qty;
      else list.push({ ...row });
    }
    return list;
  };
  // תעודת יצוא נכתבת במחיר 0 (the owner 24.11): אין מחיר שלנו להשוות, כמו שורה בלי מחיר
  const ours = add(sent.map((l) => ({ code: l.itemCode.trim(), qty: l.qty, price: isForeign(l) ? 0 : l.price })));
  const theirs = add((doc.lines ?? []).map((l) => ({ code: String(l.item).trim(), qty: Number(l.qty), price: Number(l.price) })));
  const same = (a: Sum, b: Sum) => sameItem(a.code, b.code) || itemKey(a.code) === itemKey(b.code);
  for (const o of ours) {
    const t = theirs.find((x) => same(x, o));
    if (!t) out.push(`חסר בחשבשבת: ${o.code}`);
    else {
      if (Math.abs(t.qty - o.qty) > QTY_TOLERANCE) out.push(`כמות ${t.qty} במקום ${o.qty}: ${o.code}`);
      // שורה בלי מחיר אצלנו: המחיר בא מההזמנה בחשבשבת
      if (o.price > 0 && Math.abs(t.price - o.price) > PRICE_TOLERANCE) out.push(`מחיר ${t.price} במקום ${o.price}: ${o.code}`);
    }
  }
  for (const t of theirs) if (!ours.some((o) => same(o, t))) out.push(`בחשבשבת פריט שלא נשלח: ${t.code}`);
  // הפוטר של תעודת חו״ל, כדי שלא ייעלם בדרך לחשבונית: מה שנשלח מול מה שנשמר בחשבשבת. רק שדה שנשלח נבדק
  const footer = sent.find((l) => l.foreign && l.footer)?.footer;
  const weight = Number(sent.find((l) => l.foreign && (l.weight ?? "") !== "")?.weight ?? 0);
  if (doc.extra && sent.some((l) => l.foreign)) {
    if (weight > 0 && Math.abs(Number(doc.extra.weight) - weight) > 0.001) out.push(`משקל ${doc.extra.weight || "ריק"} במקום ${weight}`);
    if (footer && footer.boxes > 0) {
      if (Math.abs(Number(doc.extra.boxes) - footer.boxes) > 0.001) out.push(`קרטונים בפוטר ${doc.extra.boxes} במקום ${footer.boxes}`);
      // שורה 82 שנשלחה ריקה (perBoxBlank): אין ערך שלנו להשוות
      if (!footer.perBoxBlank && Math.abs(Number(doc.extra.perBox) - footer.perBox) > 0.001) out.push(`יח׳ בקרטון בפוטר ${doc.extra.perBox} במקום ${footer.perBox}`);
    }
    if (footer && footer.pallets > 0 && Number(doc.extra.pallets) !== footer.pallets) out.push(`משטחים בפוטר ${doc.extra.pallets || "ריק"} במקום ${footer.pallets}`);
  }
  for (const b of doc.balance ?? []) {
    if (Math.abs(Number(b.after) - Number(b.expected)) > BALANCE_TOLERANCE) out.push(`מלאי ${b.after} במקום ${b.expected}: ${b.item} (לבדוק)`);
  }
  return out;
}

export type HashBackupReport = {
  at: string;
  computer: string;
  file: string;
  bytes: number;
  seconds: number;
  kept: number;
  totalBytes: number;
  freeBytes: number;
  error: string;
  /** שחזור הניסיון האחרון לעותק נפרד */
  restoreTest: { at: string; ok: boolean; note: string } | null;
  /** העותק במחשב אחר (hash-backup-copy.ps1): מה הוא השאיר בתיקיית הגיבוי כשהעתיק */
  secondCopy: { at: string; computer: string; file: string; kept: number; totalBytes: number; freeBytes: number; error: string } | null;
};

/** גיבוי בכל שעת עבודה ובלילה: יותר מ־26 שעות בלי דיווח זה לא חג */
const STALE_HOURS = 26;
/** העותק השני רץ פעם בלילה: לילה אחד שהוחמץ עוד לא אזעקה */
const COPY_STALE_HOURS = 50;
const LOW_DISK_GB = 30;

export function hashBackupWarnings(report: HashBackupReport | null, now: Date): string[] {
  if (!report) return ["גיבוי חשבשבת עוד לא דיווח"];
  const out: string[] = [];
  const hours = (now.getTime() - new Date(report.at).getTime()) / 3_600_000;
  if (hours > STALE_HOURS) out.push(`גיבוי חשבשבת: אין דיווח כבר ${Math.round(hours)} שעות`);
  if (report.error) out.push(`גיבוי חשבשבת נכשל: ${report.error}`);
  if (!report.restoreTest) out.push("גיבוי חשבשבת: עוד לא נעשה שחזור ניסיון");
  else if (!report.restoreTest.ok) out.push(`גיבוי חשבשבת: שחזור הניסיון נכשל: ${report.restoreTest.note}`);
  const free = report.freeBytes / 1024 ** 3;
  if (report.freeBytes > 0 && free < LOW_DISK_GB) out.push(`גיבוי חשבשבת: נשארו ${free.toFixed(0)}GB פנויים בכונן`);
  const copy = report.secondCopy;
  if (!copy) out.push("גיבוי חשבשבת: עוד אין עותק במחשב אחר");
  else {
    const copyHours = (now.getTime() - new Date(copy.at).getTime()) / 3_600_000;
    if (copy.error) out.push(`גיבוי חשבשבת: העותק ב־${copy.computer} נכשל: ${copy.error}`);
    if (copyHours > COPY_STALE_HOURS) out.push(`גיבוי חשבשבת: העותק ב־${copy.computer} לא התעדכן ${Math.round(copyHours)} שעות`);
  }
  return out;
}
