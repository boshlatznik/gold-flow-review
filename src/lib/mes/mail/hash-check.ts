/**
 * בדיקת חשבשבת לפני שהזמנה מהמייל נפתחת כהזמנה חדשה (בעלים 18.11.2026, פריט 3c6a8295: "אין פקע ב־GOLD FLOW להזמנה הזו" לא מספיק).
 * הזמנה שנפתחה במערכת הישנה, או שאיש ה־IT לשעבר הקליד ישר בחשבשבת, לא תמיד קיימת כאן — אבל יש לה שם הזמנה, תעודת משלוח או חשבונית
 * עם מספר ההזמנה של הלקוח (Stock.ExtraText1, "הזמנת לקוח:").
 *
 * כאן רק הכללים, בלי מסד ובלי הסוכן:
 *   • checkNumbers — לפי אילו מספרים מחפשים (מספר ההזמנה, וההזמנה של הלקוח של הלקוח כשהיא אחרת).
 *   • searchText — מה נשלח לחיפוש בחשבשבת: הספרות והאותיות של המספר, בלי קידומת ובלי סימן, כך ש־"73/051335" נמצא גם כשנכתב אחרת.
 *   • matchDocs — אילו מהמסמכים שחזרו הם באמת של המספר הזה (לא מבוטלים), ומי מהם אצל אותו לקוח.
 *   • hashCheckState / approveGate — מה יצא, ומה חוסם פתיחה בלי אישור מפורש.
 * השאלה לסוכן והשמירה: hash-check.server.ts.
 */
import { orderNoKey } from "@/lib/mes/rules/order-no-match";
import { companyCore } from "@/lib/mes/rules/name-match";
import { baseOrderNo } from "./order-update";

/** מסמך בחשבשבת שמספר ההזמנה של הלקוח בו הוא המספר שנבדק */
export type HashCheckDoc = {
  typeName: string;
  number: number;
  /** YYYY-MM-DD */
  date: string;
  accountName: string;
  customerPo: string;
  /** אצל אותו לקוח כמו בהזמנה מהמייל. false — אותו מספר אצל לקוח אחר (לא אותה הזמנה, בעלים 12.11) */
  sameCustomer: boolean;
};

/**
 * found — יש בחשבשבת מסמך של אותו לקוח עם המספר · none — אין · unreachable — חשבשבת לא ענתה / לא מחוברת ·
 * no_number — בהזמנה שנקראה אין מספר שאפשר לחפש לפיו
 */
export type HashCheckState = "found" | "none" | "unreachable" | "no_number";

export type HashCheck = {
  /** מתי נבדק (ISO) */
  at: string;
  by: string;
  /** המספרים שנבדקו, כמו שנקראו מהמסמך */
  orderNos: string[];
  state: HashCheckState;
  docs: HashCheckDoc[];
  /** החיפוש החזיר את המקסימום שהסוכן מחזיר ולא נמצא מסמך: ייתכן שלא הכל נבדק */
  capped?: boolean;
  /** למה לא ענתה, או הערה אחרת */
  note?: string;
};

/** כמה מסמכים הסוכן מחזיר בחיפוש (public/hashavshevet/hash-query.ps1: "select top 40") */
export const HASH_SEARCH_CAP = 40;
/** בדיקה ישנה מזה לא נחשבת: ההזמנה יכלה להיפתח בחשבשבת בינתיים */
export const HASH_CHECK_FRESH_MS = 24 * 3_600_000;

/** מפתח ההשוואה של מספר הזמנת לקוח: בלי סימן שנדבק ("1734- חוזר"), בלי קידומת (PO-), בלי פיסוק ואפסים מובילים */
export function hashNoKey(orderNo: string | null | undefined): string {
  const raw = String(orderNo ?? "");
  return orderNoKey(baseOrderNo(raw)) || orderNoKey(raw);
}

/** המספרים שמחפשים לפיהם: מספר ההזמנה, וההזמנה של הלקוח של הלקוח כשהיא מספר אחר. בלי מפתח (קצר מ־3 תווים) — לא מחפשים */
export function checkNumbers(order: { orderNo?: string | null; customerPo?: string | null } | null | undefined): string[] {
  const out: string[] = [];
  const keys = new Set<string>();
  for (const no of [order?.orderNo, order?.customerPo]) {
    const text = String(no ?? "").trim();
    const key = hashNoKey(text);
    if (!key || keys.has(key)) continue;
    keys.add(key);
    out.push(text.slice(0, 60));
  }
  return out;
}

const PREFIX_WORD = /^(?:P|O|PO|NO|NR|ORDER|PURCHASE|NUMBER|הזמנה|הזמנת|רכש|טובין|מס|מספר)$/iu;
const MARK_WORD = /^(?:חוזר|חוזרת|עדכון|מעודכן|מעודכנת|תיקון|מתוקן|מתוקנת|ביטול|מבוטל|מבוטלת|REV|REVISED|REVISION|UPDATE|UPDATED|CANCEL|CANCELLED|CANCELED)$/iu;

/**
 * הטקסט לחיפוש בחשבשבת (הסוכן מחפש ExtraText1 like, ורווח תופס כל פיסוק): חלקי המספר שיש בהם ספרה, ברווחים.
 * "PO-660391" → "660391" (מוצא גם "660391" וגם "PO 660391") · "73/051335" → "73 051335" · "1734- חוזר" → "1734".
 */
export function searchText(orderNo: string): string {
  const parts = String(orderNo ?? "").normalize("NFKC").match(/[0-9A-Za-zא-ת]+/gu) ?? [];
  const kept = parts.filter((p) => !PREFIX_WORD.test(p) && !MARK_WORD.test(p));
  const withDigit = kept.filter((p) => /\d/.test(p));
  return (withDigit.length ? withDigit : kept).join(" ").slice(0, 60);
}

/** המספר מופיע במה שרשום בחשבשבת: אותו מפתח, או כמילה שלמה בתוך טקסט ("סוכנת ב מייל 660391") */
function samePo(stored: string, key: string): boolean {
  if (!key) return false;
  if (hashNoKey(stored) === key) return true;
  if (key.length < 4 || !/\d/.test(key)) return false;
  return String(stored ?? "")
    .split(/[\s,;:()[\]]+/u)
    .some((token) => hashNoKey(token) === key);
}

const plain = (v: string) => String(v ?? "").toLowerCase().replace(/["״'׳.,\s-]+/g, " ").trim();

/** אותו לקוח: מספר הלקוח בחשבשבת שבכרטיס, ואחריו השם (גם חלקי, וגם בלי "בע״מ" ודומיו) */
export function sameAccount(doc: { accountKey?: string; accountName: string }, customer: { name: string; accountKey?: string }): boolean {
  const key = String(customer.accountKey ?? "").trim();
  if (key && String(doc.accountKey ?? "").trim() === key) return true;
  const a = plain(doc.accountName);
  const b = plain(customer.name);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const ca = companyCore(doc.accountName);
  const cb = companyCore(customer.name);
  return Boolean(ca) && ca === cb;
}

export type SearchDoc = { typeName: string; number: number; date: string; accountKey?: string; accountName: string; customerPo: string; cancelled: boolean };

/**
 * המסמכים של המספרים שנבדקו, מתוך מה שהחיפוש החזיר (הוא מחזיר גם מסמך שהמספר הוא המספר שלו עצמו, או חלק משם הלקוח).
 * מבוטל לא נחשב. הלקוח לא זוהה — כל מסמך עם המספר נחשב של אותו לקוח רק כשכולם אצל לקוח אחד.
 */
export function matchDocs(orderNos: string[], docs: SearchDoc[], customer: { name: string; accountKey?: string }): HashCheckDoc[] {
  const keys = orderNos.map(hashNoKey).filter(Boolean);
  const hits = docs.filter((d) => !d.cancelled && keys.some((k) => samePo(d.customerPo, k)));
  const known = Boolean(customer.name.trim() || String(customer.accountKey ?? "").trim());
  const oneOwner = new Set(hits.map((d) => plain(d.accountName))).size === 1;
  const seen = new Set<string>();
  const out: HashCheckDoc[] = [];
  for (const d of hits) {
    const id = `${d.typeName}\u0000${d.number}\u0000${d.accountName}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      typeName: d.typeName.trim(),
      number: d.number,
      date: String(d.date ?? "").slice(0, 10),
      accountName: d.accountName.trim(),
      customerPo: d.customerPo.trim(),
      sameCustomer: known ? sameAccount(d, customer) : oneOwner,
    });
  }
  // של אותו לקוח קודם, והחדש קודם
  return out.sort((a, b) => Number(b.sameCustomer) - Number(a.sameCustomer) || b.date.localeCompare(a.date)).slice(0, 20);
}

export function hashCheckState(docs: HashCheckDoc[]): "found" | "none" {
  return docs.some((d) => d.sameCustomer) ? "found" : "none";
}

/** המסמכים במילים: "הזמנה 22505 · תעודת משלוח 83283" */
export function hashDocsText(docs: HashCheckDoc[], max = 6): string {
  const list = docs.slice(0, max).map((d) => `${d.typeName} ${d.number}`);
  return `${list.join(" · ")}${docs.length > max ? " ועוד" : ""}`;
}

/** הבדיקה במילים, ליומן */
export function hashCheckText(check: HashCheck): string {
  const nos = check.orderNos.join(", ");
  const own = check.docs.filter((d) => d.sameCustomer);
  const other = check.docs.filter((d) => !d.sameCustomer);
  const others = other.length ? ` · אותו מספר אצל לקוח אחר: ${[...new Set(other.map((d) => d.accountName))].slice(0, 3).join(", ")}` : "";
  if (check.state === "found") return `נמצא בחשבשבת להזמנה ${nos}: ${hashDocsText(own)}${others}`;
  if (check.state === "none") return `אין בחשבשבת מסמך להזמנה ${nos}${check.capped ? " (החיפוש החזיר את המקסימום — ייתכן שלא הכל נבדק)" : ""}${others}`;
  if (check.state === "no_number") return "אין מספר הזמנה לחפש לפיו בחשבשבת";
  return `חשבשבת לא ענתה${check.note ? ` (${check.note})` : ""}`;
}

/**
 * מה חוסם פתיחה של הזמנה חדשה בלי אישור מפורש, כשהמפעל מחובר לחשבשבת:
 * missing — לא נבדק · stale — נבדק לפני יותר מיממה · found — יש מסמך בחשבשבת · unreachable — חשבשבת לא ענתה ·
 * capped — לא נמצא, אבל החיפוש נחתך. "" — עובר (אין מסמך, או אין מספר לחפש לפיו).
 */
export type HashGate = "" | "missing" | "stale" | "found" | "unreachable" | "capped";

export function approveGate(check: HashCheck | null | undefined, now: Date = new Date()): HashGate {
  if (!check?.at) return "missing";
  const at = new Date(check.at).getTime();
  if (!Number.isFinite(at) || now.getTime() - at > HASH_CHECK_FRESH_MS) return "stale";
  if (check.state === "found") return "found";
  if (check.state === "unreachable") return "unreachable";
  if (check.state === "none" && check.capped) return "capped";
  return "";
}

/** הסירוב של השרת, במילים. המסך שואל לפני (לפי hashGate שבכרטיס); מי שבכל זאת הגיע לכאן בלי האישור רואה למה */
export function gateRefusal(gate: HashGate, check: HashCheck | null | undefined): string {
  if (gate === "found") return `לא נפתח: ${hashCheckText(check!)}. אם זו בכל זאת הזמנה חדשה — מאשרים במפורש`;
  if (gate === "unreachable") return "לא נפתח: חשבשבת לא ענתה, ולא ידוע אם ההזמנה כבר קיימת שם. בודקים שוב, או מאשרים במפורש לפתוח בלי הבדיקה";
  if (gate === "capped") return "לא נפתח: החיפוש בחשבשבת החזיר את המקסימום ולא כל המסמכים נבדקו. מאשרים במפורש אחרי בדיקה בחשבשבת";
  if (gate === "stale") return "לא נפתח: הבדיקה בחשבשבת ישנה מיממה. בודקים שוב לפני הפתיחה";
  return "לא נפתח: ההזמנה עוד לא נבדקה בחשבשבת (הזמנה / תעודת משלוח / חשבונית עם מספר ההזמנה של הלקוח). בודקים, או מאשרים במפורש לפתוח בלי הבדיקה";
}

/** סיבת הדחייה ככפילות לפי חשבשבת. המילה "כפילות" בה: דחייה כזו לא מלמדת את המסנן "לא הזמנה" */
export function hashDuplicateReason(check: HashCheck): string {
  const own = check.docs.filter((d) => d.sameCustomer);
  return `כפילות: הזמנה ${check.orderNos.join(", ")} כבר בחשבשבת (${hashDocsText(own)})`.slice(0, 300);
}
