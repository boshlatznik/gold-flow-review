/**
 * התור מול ההזמנות שכבר נפתחו (תוכנית הקליטה T1, 22.11.2026): 192 מ־243 הדחיות הידניות היו "כבר נפתחה", ו־23 מ־35 הפריטים שבתור
 * הם הזמנות שכבר פתוחות ב־GOLD FLOW. הכפילות נבדקה רק כשהפריט נוצר; מי שפתח את ההזמנה ידנית אחר כך — התור לא ידע.
 *
 * ההכרעה לפריט אחד (טהור): אילו הזמנות פתוחות הן אותה הזמנה, ובאיזו ודאות.
 *   sure — אותו מספר (כתיב משותף, order-no.ts) + אותו לקוח (ח.פ. או שם הכרטיס), או אותו מספר + אותו מק״ט;
 *          או התאמה חלשה של המספר ("7051340" מול "73/051340") יחד עם אותו לקוח וגם אותו מק״ט.
 *   weak — אותו מספר בלבד, או התאמה חלשה של המספר עם אותו לקוח: רק טקסט לכרטיס, לא סגירה.
 * הזמנה שבוטלה, והזמנה שכל הפקעות שלה בוטלו, אינן "הזמנה פתוחה" (Custr 0154333 מול פקע מבוטלת).
 * המספר: מה שנקרא מהמסמך; כשהוא ריק — מהנושא, ואחריו מגוף המייל (לקוח ב: "הזמנת טובין:5383" רק בנושא).
 */
import { sameOrderNo } from "@/lib/mes/mail/order-no";

export type OpenRow = {
  jobNo: string;
  orderNo: string;
  orderCode: string;
  customer: string;
  taxId: string;
  itemCode: string;
  /** ההזמנה בוטלה, או שיש לה פקעות וכולן בוטלו */
  dead: boolean;
  /** כל הפקעות של השורה הסתיימו: אולי הזמנה חוזרת באותו מספר — לא נסגר לבד */
  finished?: boolean;
};

export type QueueOrder = { orderNo: string; customer: string; taxId: string; itemCodes: string[] };

export type Reconciled = {
  sure: boolean;
  orderCode: string;
  orderNo: string;
  customer: string;
  jobs: string[];
  /** במה תאם: מספר / לקוח / מק״ט */
  matched: string[];
  /** איזה מספר הושווה, ומאיפה */
  number: string;
  from: "document" | "subject" | "body";
  text: string;
};

const name = (v: string) => String(v ?? "").toLowerCase().replace(/["״'׳.,\s-]+/g, " ").trim();
const tax = (v: string) => String(v ?? "").replace(/\D/g, "").replace(/^0+/, "");
const code = (v: string) => String(v ?? "").toLowerCase().replace(/\s+/g, "");

export function sameParty(a: { customer: string; taxId: string }, b: { customer: string; taxId: string }): boolean {
  if (tax(a.taxId).length >= 7 && tax(a.taxId) === tax(b.taxId)) return true;
  const x = name(a.customer);
  const y = name(b.customer);
  return x.length >= 2 && y.length >= 2 && (x === y || x.includes(y) || y.includes(x));
}

/** הסיבה של הסגירה האוטומטית. מכילה "כפילות": הדחייה לא מלמדת את המסנן "לא הזמנה" */
export const reconcileReason = (orderCode: string, orderNo = "") => `כפילות – נפתח כ-${orderCode || `הזמנה ${orderNo}`} (אוטומטי)`;

type Cand = { rows: OpenRow[]; how: "exact" | "loose"; party: boolean; item: boolean };
const rank = (c: Cand) => (c.how === "exact" ? 4 : 0) + (c.party ? 2 : 0) + (c.item ? 1 : 0);

/** numbers — המספרים שנמצאו בנושא ובגוף (orderNumbers), לפריט שהמסמך שלו בלי מספר */
export function reconcileOne(order: QueueOrder, rows: OpenRow[], numbers: { subject: string[]; body: string[] } = { subject: [], body: [] }): Reconciled | null {
  const own = order.orderNo.trim();
  const tries: { from: Reconciled["from"]; list: string[] }[] = own
    ? [{ from: "document", list: [own] }]
    : [
        { from: "subject", list: numbers.subject },
        { from: "body", list: numbers.body },
      ];
  const live = rows.filter((r) => !r.dead && r.orderNo.trim());
  const codes = new Set(order.itemCodes.map(code).filter((c) => c && c !== "—"));
  for (const t of tries) {
    for (const number of t.list) {
      // כל הזמנה בנפרד: השורות שלה, והאם הלקוח והמק״ט תואמים
      const byOrder = new Map<string, OpenRow[]>();
      for (const r of live) {
        if (!sameOrderNo(number, r.orderNo)) continue;
        const k = `${r.orderCode}|${r.orderNo}|${name(r.customer)}`;
        byOrder.set(k, [...(byOrder.get(k) ?? []), r]);
      }
      let best: Cand | null = null;
      for (const group of byOrder.values()) {
        const cand: Cand = { rows: group, how: sameOrderNo(number, group[0]!.orderNo) as "exact" | "loose", party: sameParty(order, group[0]!), item: group.some((r) => codes.has(code(r.itemCode))) };
        if (!best || rank(cand) > rank(best)) best = cand;
      }
      // התאמה חלשה של המספר בלי אותו לקוח אינה כלום
      if (!best || (best.how === "loose" && !best.party)) continue;
      // הזמנה שכל הפקעות שלה הסתיימו: אולי הזמנה חוזרת באותו מספר — רק טקסט
      const sure = (best.how === "exact" ? best.party || best.item : best.party && best.item) && !best.rows.every((r) => r.finished);
      const first = best.rows[0]!;
      const jobs = [...new Set(best.rows.map((r) => r.jobNo))].sort().slice(0, 12);
      const matched = [best.how === "exact" ? "מספר הזמנה" : "מספר הזמנה (כתיב קרוב)", best.party ? "לקוח" : "", best.item ? "מק״ט" : ""].filter(Boolean);
      const where = t.from === "document" ? "" : t.from === "subject" ? " · המספר מנושא המייל" : " · המספר מגוף המייל";
      const text = `${sure ? "כבר נפתחה" : "אולי כבר נפתחה"}: ${first.orderCode ? `${first.orderCode} · ` : ""}הזמנה ${first.orderNo} · ${first.customer} · ${jobs.length === 1 ? "פקע" : "פקעות"} ${jobs.join(", ")} (תאם: ${matched.join(", ")})${where}`;
      return { sure, orderCode: first.orderCode, orderNo: first.orderNo, customer: first.customer, jobs, matched, number, from: t.from, text: text.slice(0, 500) };
    }
  }
  return null;
}
