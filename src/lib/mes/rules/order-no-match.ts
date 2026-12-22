/**
 * מספר הזמנת לקוח שכבר נקלט (בעלים 11.11.2026: "בסיום הקלדת מספר הזמנת לקוח (ומעבר לשדה הבא) המערכת תתריע אם ההזמנה קלוטה").
 *
 * • orderNoKey: מפתח ההשוואה — בלי רווחים וסימנים, בלי הבדל אותיות גדולות/קטנות, בלי קידומת (PO-, P.O., הזמנה, מס׳, #)
 *   ובלי אפסים מובילים. PO-660409 = po 660409 = 0660409 = 660409. מפתח קצר מ־3 תווים לא נבדק.
 * • groupOrderNoMatches: שורות ההזמנות (שורה = פקע) → הזמנה אחת לכל מספר פנימי, עם הפקעות שלה. הזמנה עם כמה שורות היא הזמנה אחת.
 * • orderNoNotice: ההתראה במילים — לא חוסמת. אותו מספר בדיוק נחסם בשמירה כמו קודם (orders.ts openPurchaseOrder), ונאמר.
 *   כמה הזמנות של אותו לקוח עם אותו מספר (הזמנה בחלקים, הזמנה חוזרת) — בניסוח רגוע. לקוח אחר — נאמר שזה כנראה צירוף מקרים.
 */

/** קידומות שאינן חלק מהמספר. מילה לטינית נחתכת רק כשאחריה לא באה עוד אות (POLY נשאר) */
const PREFIX = /^(?:(?:P\s*[./]?\s*O\.?|PURCHASE\s*ORDER|ORDER|NUMBER|NO\.?|NR\.?)(?![A-Z])|(?:הזמנת\s*רכש|הזמנה|מספר|מס)(?![א-ת])|[\s#№:;,.\-–—/\\_'׳"״()[\]]+)/u;

export function orderNoKey(text: string): string {
  let s = String(text ?? "").normalize("NFKC").toUpperCase().trim();
  for (let i = 0; i < 8; i++) {
    const next = s.replace(PREFIX, "");
    if (next === s) break;
    s = next;
  }
  const key = s.replace(/[^0-9A-Zא-ת]/gu, "").replace(/^0+(?=[0-9A-Zא-ת])/u, "");
  return key.length >= 3 ? key : "";
}

/** שורת הזמנה מהמסד (פקע אחת) */
export type OrderNoRow = {
  orderCode: string;
  orderNo: string;
  customer: string;
  openedAt: string;
  jobNo: string;
  aux: boolean;
  cancelled: boolean;
  archived: boolean;
};

/** הזמנה שנמצאה. hidden: של לקוח שהסוכן לא רואה — בלי פרטים */
export type OrderNoMatch = {
  orderCode: string;
  orderNo: string;
  customer: string;
  openedAt: string;
  jobNos: string[];
  cancelled: boolean;
  archived: boolean;
  hidden?: boolean;
};

export type OrderNoDraft = { id: string; title: string; customer: string; orderNo: string; updatedAt: string; by: string };

export type OrderNoCheck = { orderNo: string; orders: OrderNoMatch[]; drafts: OrderNoDraft[] };

/** רק מה שהמפתח שלו זהה; שורות של אותה הזמנה (אותו מספר פנימי) — הזמנה אחת. החדשה ראשונה */
export function groupOrderNoMatches(typed: string, rows: OrderNoRow[]): OrderNoMatch[] {
  const key = orderNoKey(typed);
  if (!key) return [];
  const byCode = new Map<string, OrderNoMatch>();
  for (const row of rows) {
    if (orderNoKey(row.orderNo) !== key) continue;
    const id = row.orderCode || `${row.orderNo}\u0000${row.customer}`;
    let hit = byCode.get(id);
    if (!hit) {
      hit = { orderCode: row.orderCode, orderNo: row.orderNo, customer: row.customer, openedAt: row.openedAt, jobNos: [], cancelled: true, archived: true };
      byCode.set(id, hit);
    }
    if (row.openedAt && (!hit.openedAt || row.openedAt < hit.openedAt)) hit.openedAt = row.openedAt;
    if (!row.aux && row.jobNo) hit.jobNos.push(row.jobNo);
    if (!row.cancelled) hit.cancelled = false;
    if (!row.archived) hit.archived = false;
  }
  return [...byCode.values()]
    .map((hit) => ({ ...hit, jobNos: [...new Set(hit.jobNos)].sort() }))
    .sort((a, b) => (a.openedAt < b.openedAt ? 1 : a.openedAt > b.openedAt ? -1 : 0));
}

export type OrderNoNotice = {
  /** warn: כנראה אותה הזמנה; info: לקוח אחר או רק טיוטה */
  tone: "warn" | "info";
  title: string;
  /** שורה מתחת לרשימה: מה יקרה בשמירה / מה לעשות */
  hint: string;
};

const same = (a: string, b: string) => a.trim().replace(/\s+/g, " ") === b.trim().replace(/\s+/g, " ");

/**
 * ההתראה במילים. customer: הלקוח שבטופס (ריק = עוד לא נבחר). drafts: בלי הטיוטה שפתוחה עכשיו.
 * null — אין מה להגיד.
 */
export function orderNoNotice(check: OrderNoCheck, customer: string): OrderNoNotice | null {
  const typed = check.orderNo.trim();
  const orders = check.orders;
  const drafts = check.drafts;
  if (!typed || (!orders.length && !drafts.length)) return null;
  // השמירה חוסמת מספר זהה בדיוק רק אצל אותו לקוח (בעלים 12.11)
  const blockOf = (list: OrderNoMatch[]) =>
    list.some((o) => !o.hidden && o.orderNo.trim() === typed)
      ? `פתיחה באותו מספר בדיוק (${typed}) לאותו לקוח לא תעבור בשמירה. אם זו באמת הזמנה נוספת, מוסיפים למספר סיומת, למשל ${typed}-2.`
      : "";
  if (!orders.length) {
    return {
      tone: "info",
      title: drafts.length === 1 ? `יש טיוטה פתוחה עם מספר ההזמנה ${typed}` : `יש ${drafts.length} טיוטות פתוחות עם מספר ההזמנה ${typed}`,
      hint: 'אולי מישהו כבר התחיל להקליד אותה. הטיוטות בלשונית "טיוטות".',
    };
  }
  const known = Boolean(customer.trim());
  const mine = orders.filter((o) => !o.hidden && (!known || same(o.customer, customer)));
  const others = orders.length - mine.length;
  const blockHint = blockOf(mine);
  const spelled = orders.every((o) => o.orderNo.trim() !== typed) ? ` (נכתב ${orders[0]!.orderNo.trim()})` : "";
  if (!mine.length) {
    const who = orders.length === 1 && !orders[0]!.hidden ? ` (${orders[0]!.customer})` : "";
    return {
      tone: "info",
      title: `המספר ${typed} כבר קיים אצל לקוח אחר${who}${spelled}`,
      hint: "כנראה צירוף מקרים: אפשר להמשיך.",
    };
  }
  const name = known ? customer.trim() : mine[0]!.customer;
  const sameCustomer = known || mine.every((o) => same(o.customer, mine[0]!.customer));
  const plusOthers = others ? ` ועוד ${others === 1 ? "הזמנה אחת" : `${others} הזמנות`} אצל לקוח אחר` : "";
  if (mine.length === 1) {
    return {
      tone: "warn",
      title: mine[0]!.cancelled
        ? `הזמנה ${typed}${sameCustomer ? ` של ${name}` : ""} כבר נקלטה ובוטלה${spelled}${plusOthers}`
        : `הזמנה ${typed}${sameCustomer ? ` של ${name}` : ""} כבר נקלטה${spelled}${plusOthers}`,
      hint: blockHint || "אם זו אותה הזמנה, לא פותחים אותה שוב. אם זו הזמנה אחרת, אפשר להמשיך.",
    };
  }
  return {
    tone: "warn",
    title: `המספר ${typed} כבר מופיע ב־${mine.length} הזמנות${sameCustomer ? ` של ${name}` : ""}${plusOthers}`,
    hint: [
      "זה קורה בהזמנה שנפתחה בחלקים או בהזמנה חוזרת. כדאי להציץ ברשימה לפני שממשיכים.",
      blockHint,
    ].filter(Boolean).join(" "),
  };
}
