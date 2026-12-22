/**
 * מספרי חברה (ח.פ. / ע.מ. / עוסק מורשה / מספר שותפות) שמודפסים במסמך — לפיהם מזהים את הלקוח (בעלים 18.11, D4):
 * רוב ההזמנות מגיעות כ־FW מאיש ה־IT לשעבר / מהמשרד / מסוכנת ב, ולכן השולח לא אומר מי הלקוח; הח.פ. שעל המסמך כן.
 *
 * • labeledTaxIds — מספר שליד תווית ("ח.פ. 519000053", "ע.מ: 51-115577-2", "519000061 ח.פ"), לפי סדר ההופעה:
 *   המנפיק מודפס ראשון (ראש המסמך), ולכן הראשון הוא המועמד למנפיק.
 * • looseTaxIds — 9 ספרות בלי תווית שעוברות את ספרת הביקורת. חלש: טלפון בלי מקף יכול לעבור. משמש רק מול כרטיס לקוח קיים.
 * • אף פעם לא אנחנו (519000038), ולא "ח.פ. ספק" (במסמך של לקוח — אנחנו; בהזמנת רכש שלנו — הספק).
 *
 * לא עושה: לא ניגש למסד ולא מחליט מי הלקוח (mail/customer-resolve.server.ts).
 */
import { validIsraeliId } from "@/lib/mes/ai/order-score";

/** התוויות. בע"מ ומע"מ אינן "ע.מ" (מה שלפני ה־ע) */
const LABEL = [
  "ח\\s?[.\"״'׳]\\s?פ\\.?",
  "ח\\s?[.\"״'׳]\\s?צ\\.?",
  "(?<![במ])ע\\s?[.\"״'׳]\\s?מ\\.?",
  "עוסק(?:\\s+מורשה)?",
  "באיחוד\\s+עוסקים",
  "(?:מספר|מס['׳.]?)\\s*(?:ה?חברה|ה?שותפות|ה?עמותה|ה?תאגיד|זיהוי)",
  "שותפות\\s*(?:מספר|מס['׳.]?)",
  "company\\s*(?:id|no\\.?|number|reg(?:istration)?\\.?(?:\\s*(?:no\\.?|number))?)",
  "(?:vat|tax)\\s*(?:reg(?:istration)?\\.?)?\\s*(?:id|no\\.?|number|#)",
  "reg(?:istration)?\\.?\\s*(?:no\\.?|number)",
  "(?<![a-z])(?:h\\.\\s?p|p\\.\\s?c)\\.?(?![a-z])",
].join("|");

/** 9 ספרות, או כמו שמודפס עם מקפים (51-115577-2), או 8 (האפס המוביל נשמט) */
const NUMBER = "\\d{9}|\\d{2}[- ]?\\d{6}[- ]?\\d|\\d{8}";
const END = "(?![\\d/]|[-.,]\\d)";
/** תווית ואחריה המספר (עד 20 תווים שאינם ספרה ביניהם, באותה שורה) */
const AFTER = new RegExp(`(?:${LABEL})([^\\d\\n]{0,20})(?<![\\d.,/])(${NUMBER})${END}`, "gi");
/** המספר ואחריו התווית ("519000061 ח.פ") — רק כשאחרי התווית אין מספר משלה */
const BEFORE = new RegExp(`(?<![\\d.,/-])(${NUMBER})${END}[^\\d\\n]{0,6}?(?:${LABEL})(?![^\\d\\n]{0,20}(?:${NUMBER}))`, "gi");
/** מה שבין התווית למספר אומר שזה מספר הספק ולא המנפיק */
const SUPPLIER = /ספק|supplier|vendor/i;

/** ספרות בלבד, 9 תווים: 8 ספרות מקבלות אפס מוביל. לא מספר — "" */
export function normTaxId(value: string | null | undefined): string {
  const d = String(value ?? "").replace(/\D/g, "");
  if (d.length === 8) return `0${d}`;
  return d.length === 9 ? d : "";
}

/** מפתח להשוואה מול כרטיס לקוח: בלי אפסים מובילים (בכרטיס כתוב לפעמים 52761863 ולפעמים 519000079) */
export function taxIdKey(value: string | null | undefined): string {
  return String(value ?? "").replace(/\D/g, "").replace(/^0+/, "");
}

/** מספרים שליד תווית של מספר חברה, לפי סדר ההופעה בטקסט. תקינים (ספרת ביקורת), לא שלנו, לא "ח.פ. ספק" */
export function labeledTaxIds(text: string | null | undefined): string[] {
  const t = String(text ?? "");
  const found: { at: number; id: string }[] = [];
  for (const m of t.matchAll(AFTER)) {
    if (SUPPLIER.test(m[1] ?? "")) continue;
    const id = normTaxId(m[2]);
    if (id && validIsraeliId(id)) found.push({ at: m.index ?? 0, id });
  }
  for (const m of t.matchAll(BEFORE)) {
    const id = normTaxId(m[1]);
    if (id && validIsraeliId(id)) found.push({ at: m.index ?? 0, id });
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map((f) => f.id))];
}

/** 9 ספרות בלי תווית שעוברות את ספרת הביקורת (לא שלנו, ולא כאלה שכבר נמצאו ליד תווית) */
export function looseTaxIds(text: string | null | undefined, skip: string[] = []): string[] {
  const out = new Set<string>();
  for (const m of String(text ?? "").matchAll(/(?<![\d.,/-])(\d{9})(?![\d/-]|[.,]\d)/g)) {
    if (validIsraeliId(m[1]!) && !skip.includes(m[1]!)) out.add(m[1]!);
  }
  return [...out];
}

/** כל מספרי החברה שבמסמך (אחד או כמה טקסטים, לפי הסדר): ליד תווית, ובלי תווית */
export function documentTaxIds(texts: string | (string | null | undefined)[]): { labeled: string[]; loose: string[] } {
  const list = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t ?? "")).filter(Boolean);
  const labeled = [...new Set(list.flatMap((t) => labeledTaxIds(t)))];
  const loose = [...new Set(list.flatMap((t) => looseTaxIds(t, labeled)))];
  return { labeled, loose };
}

/** הח.פ. של המנפיק: הראשון שמודפס ליד תווית. אין — "" */
export function issuerTaxId(text: string | null | undefined): string {
  return labeledTaxIds(text)[0] ?? "";
}

/**
 * הח.פ. היחיד שמודפס ליד תווית (חוץ משלנו). כמה מספרים שונים — "": בלי כרטיס לקוח שמכריע לא מנחשים מי מהם המנפיק,
 * כי רשם החברות היה מחליף את שם הלקוח בשם של החברה האחרת.
 */
export function soleTaxId(text: string | null | undefined): string {
  const ids = labeledTaxIds(text);
  return ids.length === 1 ? ids[0]! : "";
}
