/**
 * ספקים ולקוחות לקליטת מיילים (טבלאות partners, partner_contacts — migration 0086).
 * • role: customer — לקוח בלבד · supplier — ספק בלבד · both — גם וגם (בודקים כיוון).
 * • מוצאים את השולח לפי כתובת מדויקת של איש קשר, אחר כך לפי הדומיין העסקי, ובמסמך — לפי ח.פ.
 * • הלקוחות מכרטיסי הלקוח נכנסים לרשימה אוטומטית (role customer), עם ח.פ. והדומיין של המייל שבכרטיס.
 * • לומדים: הזמנת רכש שלנו לספק (ח.פ. ספק) — הספק נרשם / לקוח הופך ל"גם וגם"; כל מייל — איש הקשר נספר.
 * תפקיד שהמנהל קבע (decided_by = manager) לא משתנה אוטומטית.
 */
import { getSql } from "@/lib/db";
import { validIsraeliId } from "@/lib/mes/ai/order-score";

export type PartnerRole = "customer" | "supplier" | "both";
export type Partner = { id: string; name: string; role: PartnerRole; taxId: string; domains: string[]; customerName: string; decidedBy: string; note: string; active: boolean };
export type PartnerContact = { id: string; partnerId: string; email: string; name: string; phone: string; mails: number; lastSeen: string };
export type PartnerBook = { partners: Partner[]; contacts: PartnerContact[] };

export const OWN_DOMAIN = "plant.example";
/** דומיינים ציבוריים — לא מזהים חברה */
const PUBLIC_DOMAIN = /^(gmail|googlemail|yahoo|hotmail|outlook|live|walla|icloud|me|bezeqint|netvision|012|013)\./i;

export const ROLE_LABEL: Record<PartnerRole, string> = { customer: "לקוח בלבד", supplier: "ספק בלבד", both: "לקוח וגם ספק" };

export function domainOf(email: string): string {
  const d = (email.split("@")[1] ?? "").trim().toLowerCase();
  return d && !PUBLIC_DOMAIN.test(d) && d !== OWN_DOMAIN ? d : "";
}

export function isInternal(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${OWN_DOMAIN}`);
}

const splitDomains = (s: string) => s.split(/[\s,;]+/).map((d) => d.trim().toLowerCase()).filter(Boolean);

/** ח.פ. תקינים (לא שלנו) שמופיעים בטקסט — מועמדים למנפיק המסמך */
export function taxIdsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of String(text ?? "").matchAll(/(?<!\d)(\d{9})(?!\d)/g)) if (validIsraeliId(m[1]!)) out.add(m[1]!);
  return [...out];
}

/** מי זה — לפי כתובת, דומיין, ואחר כך ח.פ. במסמכים. null — לא ברשימה */
export function findPartner(book: PartnerBook, who: { email?: string; taxIds?: string[] }): Partner | null {
  const email = (who.email ?? "").trim().toLowerCase();
  if (email) {
    const c = book.contacts.find((x) => x.email === email);
    const byContact = c ? book.partners.find((p) => p.id === c.partnerId) : undefined;
    if (byContact) return byContact;
    const dom = domainOf(email);
    if (dom) {
      const hits = book.partners.filter((p) => p.domains.includes(dom));
      if (hits.length === 1) return hits[0]!;
    }
  }
  for (const tax of who.taxIds ?? []) {
    const hit = book.partners.find((p) => p.taxId === tax);
    if (hit) return hit;
  }
  return null;
}

/**
 * הרשימה של המפעל. לקוחות מהכרטיסים שעוד לא ברשימה — נכנסים כ"לקוח בלבד".
 * בלי all — רק פעילים: למיון מיילים, מושבת הוא שולח לא מוכר. all — גם מושבתים (מסך הרשימה, זיהוי כפילות).
 */
export async function loadPartners(plantId: string, opts: { all?: boolean } = {}): Promise<PartnerBook> {
  const sql = await getSql();
  await sql`
    insert into partners (id, plant_id, name, role, tax_id, domains, customer_name, decided_by)
    select md5(c.plant_id || ':' || c.name), c.plant_id, c.name, 'customer', regexp_replace(c.tax_id, '[^0-9]', '', 'g'),
           case when c.email like '%@%' then lower(split_part(c.email, '@', 2)) else '' end, c.name, 'כרטיס לקוח'
    from customers c
    where c.plant_id = ${plantId}
      and not exists (select 1 from partners p where p.plant_id = c.plant_id and (p.customer_name = c.name or (c.tax_id <> '' and p.tax_id = regexp_replace(c.tax_id, '[^0-9]', '', 'g'))))
    on conflict (id) do nothing
  `;
  const partners = await sql<{ id: string; name: string; role: PartnerRole; tax_id: string; domains: string; customer_name: string; decided_by: string; note: string; active: boolean }>`
    select id, name, role, tax_id, domains, customer_name, decided_by, note, active from partners
    where plant_id = ${plantId} and (active or ${Boolean(opts.all)})
    order by name
  `;
  const contacts = await sql<{ id: string; partner_id: string; email: string; name: string; phone: string; mails: number; last_seen: string | null }>`
    select id, partner_id, email, name, phone, mails, last_seen::text as last_seen from partner_contacts where plant_id = ${plantId} order by last_seen desc nulls last
  `;
  return {
    partners: partners.map((p) => ({
      id: p.id,
      name: p.name,
      role: p.role,
      taxId: p.tax_id,
      // דומיין ציבורי (gmail…) בכרטיס לא מזהה חברה
      domains: splitDomains(p.domains).filter((d) => !PUBLIC_DOMAIN.test(d) && d !== OWN_DOMAIN),
      customerName: p.customer_name,
      decidedBy: p.decided_by,
      note: p.note,
      active: p.active,
    })),
    contacts: contacts.map((c) => ({ id: c.id, partnerId: c.partner_id, email: c.email, name: c.name, phone: c.phone, mails: Number(c.mails), lastSeen: c.last_seen ?? "" })),
  };
}

/** תפקיד חדש מול הקיים: לקוח + ספק = גם וגם. המנהל קבע — לא משנים */
export function mergeRole(current: PartnerRole, seen: PartnerRole): PartnerRole {
  if (current === seen || current === "both") return current;
  return "both";
}

/**
 * ראינו את החברה בתפקיד (למשל הזמנת רכש שלנו אליה = ספק). קיימת — התפקיד מתעדכן (אלא אם המנהל קבע); חדשה — נוצרת.
 * מחזיר את השותף.
 */
export async function notePartner(plantId: string, seen: { name: string; taxId?: string; domain?: string; role: PartnerRole; by: string }): Promise<Partner | null> {
  const sql = await getSql();
  const tax = (seen.taxId ?? "").replace(/\D/g, "");
  const name = seen.name.trim().slice(0, 120) || (tax ? `ח.פ. ${tax}` : "");
  if (!name) return null;
  // גם מושבת: לא נפתחת לו שורה חדשה, והוא נשאר מושבת
  const book = await loadPartners(plantId, { all: true });
  const found =
    (tax && book.partners.find((p) => p.taxId === tax)) ||
    (seen.domain && book.partners.find((p) => p.domains.includes(seen.domain!))) ||
    book.partners.find((p) => p.name === name);
  if (found) {
    const role = found.decidedBy === "manager" ? found.role : mergeRole(found.role, seen.role);
    const domains = seen.domain && !found.domains.includes(seen.domain) ? [...found.domains, seen.domain].join(",") : found.domains.join(",");
    await sql`
      update partners set role = ${role}, tax_id = case when tax_id = '' then ${tax} else tax_id end, domains = ${domains},
        decided_by = case when decided_by = 'manager' then decided_by else ${seen.by} end, updated_at = now()
      where id = ${found.id} and plant_id = ${plantId}
    `;
    return { ...found, role, taxId: found.taxId || tax, domains: splitDomains(domains) };
  }
  const id = crypto.randomUUID();
  await sql`
    insert into partners (id, plant_id, name, role, tax_id, domains, decided_by)
    values (${id}, ${plantId}, ${name}, ${seen.role}, ${tax}, ${seen.domain ?? ""}, ${seen.by})
  `;
  return { id, name, role: seen.role, taxId: tax, domains: seen.domain ? [seen.domain] : [], customerName: "", decidedBy: seen.by, note: "", active: true };
}

/** איש קשר שהתכתב איתנו: נספר ונקשר לשותף (כתובות שלנו — לא) */
export async function noteContact(plantId: string, partnerId: string, contact: { email: string; name?: string }): Promise<void> {
  const email = contact.email.trim().toLowerCase();
  if (!email.includes("@") || isInternal(email)) return;
  const sql = await getSql();
  await sql`
    insert into partner_contacts (id, plant_id, partner_id, email, name, mails, last_seen)
    values (${crypto.randomUUID()}, ${plantId}, ${partnerId}, ${email}, ${(contact.name ?? "").slice(0, 80)}, 1, now())
    on conflict (plant_id, email) do update set mails = partner_contacts.mails + 1, last_seen = now(),
      name = case when partner_contacts.name = '' then excluded.name else partner_contacts.name end
  `;
}

/** שם הספק בהזמנת רכש שלנו (חשבשבת): השם שאחרי "מזהה NNNN", עד "בע"מ" — או "" */
export function supplierNameInOurPo(text: string): string {
  const t = String(text ?? "").replace(/\s+/g, " ");
  const m = /מזהה\s+\d+\s+(.{2,80}?(?:בע["״]מ|בעמ|שותפות\s+\S+|ltd\.?))/i.exec(t) ?? /מזהה\s+\d+\s+([^\d]{2,40}?)\s+(?:ת\.ד\.|\d)/.exec(t);
  return (m?.[1] ?? "").trim();
}

/** ח.פ. הספק בהזמנת רכש שלנו ("ח.פ. ספק: 519000046") */
export function supplierTaxInOurPo(text: string): string {
  return /ח\.?\s*פ\.?\s*ספק\s*:?\s*(\d{9})/.exec(String(text ?? "").replace(/\s+/g, " "))?.[1] ?? "";
}

/** שם לחיפוש בטקסט: בלי בע"מ, בלי סימני פיסוק, רווחים אחידים */
function nameCore(s: string): string {
  return String(s ?? "")
    .replace(/בע["״']?מ|בעמ|ltd\.?|inc\.?/gi, " ")
    .replace(/[()"'״׳.,\-–]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * שותף ששמו מופיע במסמך או בגוף המייל (כשהשולח לא מזהה — למשל מ־gmail). שם קצר / כללי לא נחשב:
 * לפחות שתי מילים, או 8 תווים. כמה התאמות — הארוכה (הספציפית) ביותר. לא אות הזהב.
 */
export function partnerByName(book: PartnerBook, texts: string[]): Partner | null {
  const hay = ` ${nameCore(texts.join(" "))} `;
  let best: { p: Partner; len: number } | null = null;
  for (const p of book.partners) {
    const core = nameCore(p.name);
    if (!core || /אות הזהב|gold letter/.test(core)) continue;
    if (core.split(" ").length < 2 && core.length < 8) continue;
    if (!hay.includes(` ${core} `)) continue;
    if (!best || core.length > best.len) best = { p, len: core.length };
  }
  return best?.p ?? null;
}
