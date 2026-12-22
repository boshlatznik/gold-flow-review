/**
 * מה שמסך האישורים מראה על הזמנה שממתינה בתור, מעבר למה שנקרא ממנה (תוכנית קליטת ההזמנות P2, מסך התור):
 *   • הלקוח לפי הכרטיסים — לפי הח.פ. שנקרא, ואחריו לפי השם (גם בכתיב אחר). כך רואים "לקוח לא בכרטיסים" לפני הפתיחה.
 *   • האם ההזמנה כבר נפתחה — אותו מספר הזמנה כבר קיים (גם פקע שהסתיימה, וגם פקע שיובאה מהמערכת הישנה: שתיהן שורות ב־orders).
 *     בביקורת של 18.11 היו 87 מתוך 156 פריטים בתור הזמנות שכבר נקלטו. מייל חדש נבדק בקליטה (mail/order-update.ts);
 *     כאן הבדיקה היא על מה שכבר יושב בתור, בכל טעינה של הדף.
 *   • הקריאה נכשלה — השער ראה פריטים וכמויות, אבל מהמסמך לא נקראה אף שורה (לקוח ב 5327): לא טיוטה ריקה אלא "לא נקראו שורות".
 *
 * טהור: בלי מסד. השאילתה האחת לדף — api/mail.ts (existingForPage).
 */
import { existingCustomerFor } from "@/lib/mes/rules/name-match";
import { baseOrderNo } from "./order-update";

export type InboxCustomer = {
  /** השם שבכרטיס הלקוח. "" — לא נמצא כרטיס */
  name: string;
  taxId: string;
  /** איך זוהה: לפי ח.פ., לפי השם, או לא זוהה */
  by: "taxId" | "name" | "";
};

export type ExistingJob = { jobNo: string; orderCode: string; state: "open" | "release" | "floor" | "done" };

export type ExistingMatch = {
  /** מספר ההזמנה כמו שהוא רשום אצלנו */
  orderNo: string;
  customer: string;
  /** אותו לקוח כמו במסמך (או שהלקוח במסמך לא זוהה והמספר שייך ללקוח אחד) */
  sameCustomer: boolean;
  /** המספר זהה. false — המספר מופיע בתוך מה שרשום אצלנו ("הזמנת טובין 5364") */
  exact: boolean;
  /** אפשר לדחות בלחיצה אחת ככפילות: אותו לקוח, והמספר זהה או שהלקוח במסמך מזוהה */
  canReject: boolean;
  jobs: ExistingJob[];
};

/** שורת הזמנה קיימת, כמו שחוזרת מהשאילתה של הדף */
export type ExistingRow = { orderNo: string; jobNo: string; orderCode: string; customer: string; floor: number; draft: number; anyWo: number };

type Card = { name: string; tax_id: string };
const digits = (v: string | null | undefined) => String(v ?? "").replace(/\D/g, "");

/** הלקוח של ההזמנה לפי הכרטיסים: ח.פ. קודם, אחר כך השם (אותו שם, או אותו לקוח בכתיב אחר — רק כשיש בדיוק אחד) */
export function inboxCustomer(order: { customer?: string | null; taxId?: string | null } | null | undefined, cards: Card[]): InboxCustomer {
  const tax = digits(order?.taxId);
  if (tax.length >= 8) {
    const hit = cards.find((c) => digits(c.tax_id) === tax);
    if (hit) return { name: hit.name, taxId: digits(hit.tax_id), by: "taxId" };
  }
  const name = String(order?.customer ?? "").trim();
  if (name) {
    const hit = cards.find((c) => c.name.trim() === name) ?? existingCustomerFor(name, cards);
    if (hit) return { name: hit.name, taxId: digits(hit.tax_id), by: "name" };
  }
  return { name: "", taxId: "", by: "" };
}

/** מספר ההזמנה להשוואה (בלי סימן שנדבק אליו: "1734- חוזר" = 1734). "" — קצר מדי, לא מחפשים לפיו */
export function orderNoKey(orderNo: string | null | undefined): string {
  const no = baseOrderNo(String(orderNo ?? ""));
  return no.length >= 3 ? no : "";
}

const plain = (v: string) => String(v ?? "").toLowerCase().replace(/["״'׳.,\s-]+/g, " ").trim();
/** אותו לקוח, גם כשהשם נכתב חלקית ("לקוח ד" = "לקוח ד בע״מ") — כמו בבדיקת הכפילות */
function sameCustomer(a: string, b: string): boolean {
  const x = plain(a);
  const y = plain(b);
  return Boolean(x) && Boolean(y) && (x === y || x.includes(y) || y.includes(x));
}

/** המספר מופיע כמילה שלמה בתוך מה שרשום ("הזמנת טובין:5364 - לקוח ב"), לא כחלק ממספר אחר (15364, 5364/1) */
function hasToken(stored: string, no: string): boolean {
  if (no.length < 4 || !/\d/.test(no)) return false;
  return String(stored ?? "")
    .split(/[\s,;:()[\]]+/)
    .some((token) => baseOrderNo(token) === no);
}

const stateOf = (r: ExistingRow): ExistingJob["state"] => (Number(r.floor) ? "floor" : Number(r.draft) ? "release" : Number(r.anyWo) === 0 ? "open" : "done");

/**
 * ההזמנה הקיימת של מה שממתין בתור, או null. rows — שורות ההזמנות שהמספר שלהן דומה (לא מבוטלות, לא חומר עזר).
 * אותו מספר אצל לקוח אחר אינו אותה הזמנה (בעלים 12.11), אבל מוצג כדי שיראו אותו: sameCustomer = false, בלי דחייה בלחיצה.
 */
export function existingFor(order: { orderNo?: string | null; customer?: string | null } | null | undefined, rows: ExistingRow[]): ExistingMatch | null {
  const no = orderNoKey(order?.orderNo);
  if (!no) return null;
  const exactRows = rows.filter((r) => baseOrderNo(r.orderNo) === no);
  const exact = exactRows.length > 0;
  const pool = exact ? exactRows : rows.filter((r) => hasToken(r.orderNo, no));
  if (!pool.length) return null;
  const customer = String(order?.customer ?? "").trim();
  const own = customer ? pool.filter((r) => sameCustomer(r.customer, customer)) : [];
  const owners = [...new Set(pool.map((r) => plain(r.customer)))];
  // הלקוח במסמך לא זוהה: רק כשהמספר שייך ללקוח אחד, ורק כשהמספר זהה
  const same = customer ? own.length > 0 : owners.length === 1 && exact;
  const chosen = own.length ? own : pool;
  const first = chosen[0]!;
  const mine = chosen.filter((r) => plain(r.customer) === plain(first.customer));
  const jobs: ExistingJob[] = [];
  for (const r of mine) if (!jobs.some((j) => j.jobNo === r.jobNo)) jobs.push({ jobNo: r.jobNo, orderCode: r.orderCode, state: stateOf(r) });
  return { orderNo: first.orderNo, customer: first.customer, sameCustomer: same, exact, canReject: same && (exact || Boolean(customer)), jobs: jobs.slice(0, 12) };
}

/** סיבת הדחייה של "כבר נפתחה" בלחיצה אחת. המילה "כפילות" בה: דחייה כזו לא מלמדת את המסנן "לא הזמנה" */
export function duplicateReason(match: Pick<ExistingMatch, "orderNo" | "jobs">): string {
  const jobs = match.jobs.map((j) => j.jobNo).filter(Boolean);
  const code = match.jobs.find((j) => j.orderCode)?.orderCode ?? "";
  return `כפילות: הזמנה ${match.orderNo} כבר נפתחה${jobs.length ? ` (פקע ${jobs.slice(0, 6).join(", ")}${jobs.length > 6 ? " ועוד" : ""})` : ""}${code ? ` · פנימית ${code}` : ""}`.slice(0, 300);
}

type GateItem = { item?: string; qty?: string };
/**
 * הקריאה נכשלה: הזמנה חדשה שהשער ראה בה פריטים, והטיוטה בלי אף שורה. מחזיר את מה שהשער ראה (להצגה), או null.
 */
export function readFailed(kind: string, payload: { order?: { lines?: unknown[] } | null; gate?: { items?: GateItem[] } | null } | null | undefined): { item: string; qty: string }[] | null {
  if (kind !== "new_order") return null;
  const seen = (payload?.gate?.items ?? []).map((i) => ({ item: String(i?.item ?? "").trim(), qty: String(i?.qty ?? "").trim() })).filter((i) => i.item || i.qty);
  if (!seen.length) return null;
  return (payload?.order?.lines?.length ?? 0) > 0 ? null : seen.slice(0, 8);
}
