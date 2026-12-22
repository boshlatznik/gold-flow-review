/**
 * מי הלקוח של הזמנה שנקלטת (בעלים 18.11, D4): לפי הח.פ. שמודפס על המסמך, לא לפי השולח.
 * רוב ההזמנות מגיעות כ־FW מאיש ה־IT לשעבר / מהמשרד / מסוכנת ב, והשער "זיהה" כלקוח את מה שראה: "Frenkel-CD Ltd" (לוגו),
 * "Gila Bar" (איש קשר), "user20@example.com" (כתובת), "Gold-Letter Ltd" (אנחנו).
 *
 * הסדר:
 *   1. ח.פ. — של הקורא, ואחר כך כל מספר חברה שבטקסט (rules/tax-id) — מול customers.tax_id → השם שבכרטיס.
 *   2. השולח — במייל מועבר השולח המקורי קודם: כתובת המייל שבכרטיס, איש קשר / דומיין ברשימת הספקים והלקוחות
 *      (partners.domains + customer_name — זו מפת הדומיינים; אין טבלה נפרדת), דומיין המייל שבכרטיס (לקוח אחד בלבד).
 *   3. השם שנקרא — לקוח קיים באותו שם, גם בכתיב אחר (existingCustomerFor). רק כשיש בדיוק אחד.
 * אות הזהב וכתובת מייל אינם שם של לקוח לעולם.
 *
 * לא עושה: לא פותח לקוח ולא משנה כרטיס. רשם החברות ללקוח חדש — finishPulled (order-read.server.ts).
 */
import { getSql } from "@/lib/db";
import { isOurCompany } from "@/lib/mes/company-lookup";
import type { PulledOrder } from "@/lib/mes/po-read";
import { existingCustomerFor } from "@/lib/mes/rules/name-match";
import { documentTaxIds, normTaxId, taxIdKey } from "@/lib/mes/rules/tax-id";
import { domainOf, findPartner, isInternal, loadPartners } from "@/lib/mes/mail/partners.server";

export type ResolvedCustomer = {
  /** השם שבכרטיס הלקוח, או "" כשלא זוהה */
  name: string;
  /** הח.פ. שבכרטיס (ספרות) */
  taxId: string;
  by: "taxId" | "sender" | "name" | "";
};
export type ResolveInput = {
  /** טקסט המסמך / גוף המייל / הנושא — מחפשים בו מספרי חברה */
  texts?: (string | null | undefined)[];
  /** הח.פ. שהקורא מילא */
  taxId?: string | null;
  /** מי ששלח את המייל */
  sender?: string | null;
  /** השולחים המקוריים של מייל מועבר (שורות "מאת:" בגוף) — קודמים לשולח */
  forwardedSenders?: string[];
  /** השם שנקרא (מהמסמך / מהשער) */
  name?: string | null;
};

type Card = { name: string; tax_id: string; email: string };
const NONE: ResolvedCustomer = { name: "", taxId: "", by: "" };

async function customerCards(plantId: string): Promise<Card[]> {
  const sql = await getSql();
  return sql<Card>`select name, tax_id, email from customers where plant_id = ${plantId} order by created_at`;
}

const cardTax = (c: Card) => c.tax_id.replace(/\D/g, "");
/** ח.פ. שלנו אינו של לקוח */
const notOurs = (id: string) => (id && !isOurCompany("", id) ? id : "");

function cardByTaxId(cards: Card[], id: string): Card | null {
  const key = taxIdKey(notOurs(id));
  if (key.length < 7) return null;
  return cards.find((c) => taxIdKey(c.tax_id) === key) ?? null;
}

/** כתובת מייל, או אנחנו — לא שם של לקוח */
export function notCustomerName(name: string | null | undefined): boolean {
  const n = String(name ?? "").trim();
  return !n || /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(n) || isOurCompany(n);
}

/** הלקוח לפי הכללים שלמעלה. לא זוהה — name ריק */
export async function resolveCustomer(plantId: string, input: ResolveInput): Promise<ResolvedCustomer> {
  const cards = await customerCards(plantId);
  if (!cards.length) return NONE;
  const found = (c: Card, by: ResolvedCustomer["by"]): ResolvedCustomer => ({ name: c.name, taxId: cardTax(c), by });

  // 1. ח.פ.: של הקורא, ליד תווית במסמך, ואחרון — 9 ספרות תקינות בלי תווית (רק מול כרטיס קיים)
  const ids = documentTaxIds(input.texts ?? []);
  for (const id of [normTaxId(input.taxId), ...ids.labeled, ...ids.loose]) {
    const card = cardByTaxId(cards, id);
    if (card) return found(card, "taxId");
  }

  // 2. השולח: המקורי קודם. כתובות שלנו לא מזהות לקוח
  const senders = [...new Set([...(input.forwardedSenders ?? []), input.sender ?? ""].map((s) => String(s ?? "").trim().toLowerCase()))].filter(
    (s) => s.includes("@") && !isInternal(s),
  );
  if (senders.length) {
    const book = await loadPartners(plantId);
    for (const email of senders) {
      const exact = cards.filter((c) => c.email.trim().toLowerCase() === email);
      if (exact.length === 1) return found(exact[0]!, "sender");
      const partner = findPartner(book, { email });
      if (partner && partner.role !== "supplier" && partner.customerName) {
        const card = cards.find((c) => c.name === partner.customerName);
        if (card) return found(card, "sender");
      }
      const dom = domainOf(email);
      const sameDomain = dom ? cards.filter((c) => c.email.trim().toLowerCase().endsWith(`@${dom}`)) : [];
      if (sameDomain.length === 1) return found(sameDomain[0]!, "sender");
    }
  }

  // 3. השם שנקרא
  const name = String(input.name ?? "").trim();
  if (name && !notCustomerName(name)) {
    const card = cards.find((c) => c.name.trim() === name) ?? existingCustomerFor(name, cards);
    if (card) return found(card, "name");
  }
  return NONE;
}

/**
 * אחרי קריאת קובץ הזמנה, לפני finishPulled: הח.פ. מתוך טקסט המסמך.
 * • הקורא לא מילא ח.פ. — הח.פ. של לקוח קיים שמודפס במסמך; אין כזה — המספר היחיד שליד תווית, ורשם החברות ישלים
 *   (כמה מספרים שונים ואף אחד לא של לקוח קיים: נשאר ריק, לא מנחשים).
 * • הקורא מילא ח.פ. שאינו של לקוח קיים — מוחלף רק בח.פ. של לקוח קיים שמודפס ליד תווית, ורק כשהוא לא המנפיק עצמו
 *   (הראשון במסמך): מנפיק חדש הוא לקוח חדש, לא הלקוח של הח.פ. הבא בעמוד.
 * • "לקוח" שהוא כתובת מייל — נמחק (הכתובת שבכרטיס לקוח מזהה אותו).
 * finishPulled כבר קובע את שם הלקוח לפי הח.פ. (customerByTaxId), ולכן כאן רק הח.פ.
 */
export async function taxIdFromDocument(plantId: string, pulled: PulledOrder, text: string): Promise<PulledOrder> {
  if (pulled.foreign) return pulled;
  let out = pulled;
  const typed = String(out.customer ?? "").trim();
  const cards = await customerCards(plantId);
  if (/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(typed)) {
    const byMail = cards.filter((c) => c.email.trim().toLowerCase() === typed.toLowerCase());
    out = { ...out, customer: byMail.length === 1 ? byMail[0]!.name : "" };
  }
  const mine = notOurs(normTaxId(out.taxId));
  if (mine && cardByTaxId(cards, mine)) return out;
  const ids = documentTaxIds(text);
  if (mine && (ids.labeled[0] === mine || !ids.labeled.length)) return out;
  for (const id of mine ? ids.labeled : [...ids.labeled, ...ids.loose]) {
    const card = cardByTaxId(cards, id);
    if (card) return { ...out, taxId: cardTax(card) };
  }
  // אין כרטיס שמכריע: רק מספר יחיד ליד תווית. כמה מספרים — לא מנחשים מי המנפיק
  return !mine && ids.labeled.length === 1 ? { ...out, taxId: ids.labeled[0]! } : out;
}

/**
 * טיוטה ממייל בלי קובץ, אחרי שהשער מילא את החסר: שם שהוא כתובת מייל או אנחנו — נמחק;
 * לקוח קיים באותו שם בכתיב אחר — מקבל את השם שבכרטיס (והח.פ. שלו, כשחסר).
 */
export async function canonicalCustomer(plantId: string, order: PulledOrder): Promise<PulledOrder> {
  const name = String(order.customer ?? "").trim();
  if (!name) return order;
  if (notCustomerName(name)) return { ...order, customer: "" };
  const hit = await resolveCustomer(plantId, { name });
  return hit.name ? { ...order, customer: hit.name, taxId: order.taxId || hit.taxId } : order;
}
