/**
 * קליטת לקוח חדש (בעלים 25.10.2026): איתור ברשם החברות והשותפויות, אזהרה על לקוח שכבר קיים, ושמירת כרטיס מלא —
 * פרטי חברה, אנשי קשר, תנאי תשלום, סוכן, שפת מסמכים, חו״ל, ומקום אספקה ראשון.
 *
 * • registryLookup: חיפוש ברשם לפי ח.פ. / מספר שותפות או שם (עד 6). מספר בלי רשומה — האם ספרת הביקורת תקינה (עוסק מורשה).
 * • findCustomerMatches: לקוחות קיימים עם אותו ח.פ. או שם דומה — עם מספר ההזמנות והאחרונה.
 * • createCustomer: לקוח חדש. שם תפוס או ח.פ. שכבר קיים — נדחה (בוחרים את הקיים). מנהל מכירות שפותח — הוא הסוכן.
 *
 * לא עושה: לא משנה לקוח קיים (כרטיס לקוח — customer-sites.ts) ולא פותח הזמנה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, obj, requireMember, requireRole, settle, str, type Member, type Result } from "./core";
import { assertSalesAgent } from "./sales-agents";
import { salesOnly } from "@/lib/mes/rules/roles";
import { cleanTerms } from "@/lib/mes/rules/payment-terms";
import { CURRENCIES, INCOTERMS } from "@/lib/mes/rules/delivery-pack";
import { mailsText } from "@/lib/mes/rules/note-mail";
import { intakeProblem, MAX_CONTACTS, sameCustomer, validIsraeliId, type IntakeCard, type IntakePlace } from "@/lib/mes/rules/customer-intake";
import { cleanShipLocation, writeShipLocations } from "./customer-sites";
import type { RegistryHit } from "@/lib/mes/company-lookup";

export type RegistryAnswer = {
  hits: RegistryHit[];
  /** חיפוש לפי מספר: האם ספרת הביקורת תקינה (null — חיפוש לפי שם) */
  idValid: boolean | null;
};

export type CustomerMatch = {
  id: string;
  name: string;
  taxId: string;
  city: string;
  reason: "taxId" | "name";
  orders: number;
  lastOrder: string;
  /** מנהל מכירות: לקוח של סוכן אחר — מוצג, אבל לא נבחר */
  mine: boolean;
};

export const registryLookup = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ q: str(obj(input).q, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<RegistryAnswer>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "sales", "admin");
      const q = data.q.trim();
      const compact = q.replace(/[\s-]/g, "");
      const byNumber = /^\d{5,9}$/.test(compact);
      if (q.length < 2) return { hits: [], idValid: null };
      const { registrySearch } = await import("@/lib/mes/company-lookup");
      return { hits: await registrySearch(q), idValid: byNumber ? validIsraeliId(compact) : null };
    });
  });

export const findCustomerMatches = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { name: str(o.name, 120), taxId: str(o.taxId, 20) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<CustomerMatch[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "sales", "admin");
      return matches(member.plantId, data, salesOnly(member) ? member.userId : "");
    });
  });

async function matches(plantId: string, fresh: { name: string; taxId: string }, onlyAgent: string): Promise<CustomerMatch[]> {
  if (!fresh.name.trim() && !fresh.taxId.replace(/\D/g, "")) return [];
  const sql = await getSql();
  const all = await sql<{ id: string; name: string; tax_id: string; city: string; agent_user_id: string | null }>`
    select id, name, tax_id, city, agent_user_id from customers where plant_id = ${plantId}
  `;
  const found = all
    .map((c) => ({ c, reason: sameCustomer(fresh, { name: c.name, taxId: c.tax_id }) }))
    .filter((m): m is { c: (typeof all)[number]; reason: "taxId" | "name" } => Boolean(m.reason))
    .sort((a, b) => Number(b.reason === "taxId") - Number(a.reason === "taxId"))
    .slice(0, 5);
  const out: CustomerMatch[] = [];
  for (const { c, reason } of found) {
    const stat = (await sql<{ n: number; last: string | null }>`
      select count(*)::int as n, max(created_at)::date::text as last from orders where plant_id = ${plantId} and customer = ${c.name}
    `)[0];
    out.push({
      id: c.id,
      name: c.name,
      taxId: c.tax_id,
      city: c.city,
      reason,
      orders: Number(stat?.n ?? 0),
      lastOrder: stat?.last ?? "",
      mine: !onlyAgent || c.agent_user_id === onlyAgent,
    });
  }
  return out;
}

function cardInput(input: unknown): IntakeCard {
  const o = obj(input);
  const ship = obj(o.ship);
  const coord = Math.trunc(Number(ship.coordHours));
  const contacts = (Array.isArray(o.contacts) ? o.contacts : []).map((x) => {
    const c = obj(x);
    return { name: str(c.name, 80), role: str(c.role, 60), phone: str(c.phone, 40), email: str(c.email, 120) };
  });
  return {
    name: str(o.name, 120).replace(/\s+/g, " "),
    taxId: str(o.taxId, 20).replace(/[^\dA-Za-z]/g, ""),
    customerNo: str(o.customerNo, 40),
    address: str(o.address, 160),
    city: str(o.city, 40),
    phone: str(o.phone, 40),
    email: str(o.email, 120),
    ...(typeof o.noteEmails === "string" ? { noteEmails: str(o.noteEmails, 1000) } : {}),
    ...(typeof o.autoMail === "boolean" ? { autoMail: o.autoMail } : {}),
    contacts: contacts.filter((c) => c.name || c.phone || c.email).slice(0, MAX_CONTACTS + 1),
    paymentTerms: cleanTerms(o.paymentTerms),
    agentUserId: str(o.agentUserId, 80),
    docLang: o.docLang === "en" || o.docLang === "he" ? (o.docLang as string) : "",
    foreign: o.foreign === true,
    currency: (CURRENCIES as readonly string[]).includes(str(o.currency, 8)) ? str(o.currency, 8) : "",
    incoterms: (INCOTERMS as readonly string[]).includes(str(o.incoterms, 8)) ? str(o.incoterms, 8) : "",
    hsCode: str(o.hsCode, 40),
    ship: {
      address: str(ship.address, 200),
      hours: str(ship.hours, 80),
      needsCoord: ship.needsCoord === true,
      coordHours: Number.isFinite(coord) && coord > 0 ? Math.min(coord, 720) : 0,
    },
    // הטאבים של מקומות האספקה (הבעלים 15.12). חסר: רק המקום הראשון מתעדכן מ־ship, כמו קודם
    ...(Array.isArray(o.places) ? { places: o.places.slice(0, 20).map(placeInput) } : {}),
  };
}

function placeInput(x: unknown): IntakePlace {
  const l = cleanShipLocation(x);
  return {
    id: l.id,
    label: l.label,
    address: l.address,
    contactName: l.contactName,
    contactPhone: l.contactPhone,
    hours: l.hours,
    needsCoord: l.needsCoord,
    coordHours: l.coordHours,
    customerDoc: l.customerDoc,
    ...(l.unloadEquipment ? { unloadEquipment: l.unloadEquipment } : {}),
    ...(l.ramp ? { ramp: l.ramp } : {}),
    ...(l.at ? { lat: l.at.lat, lng: l.at.lng } : {}),
  };
}

/**
 * כל הטאבים של מקומות האספקה נשמרים (הבעלים 15.12): הראשון — ברירת המחדל; בלי כתובת הוא כתובת החברה ("אם שונה מכתובת החברה"), ובלי איש קשר
 * בלקוח חדש — איש הקשר הראשון. טאב נוסף בלי כתובת לא נשמר. מקום שנמחק מהטאבים נמחק מהכרטיס; פרטי הפריקה שלא נשלחו נשארים.
 */
async function savePlaces(sql: Sql, plantId: string, customerId: string, card: IntakeCard, places: IntakePlace[], fresh: boolean): Promise<void> {
  const lead = card.contacts[0];
  const company = [card.address, card.city].filter(Boolean).join(", ");
  const list = places.map((p, i) => {
    if (i > 0) return p;
    return {
      ...p,
      address: p.address || company,
      label: p.label || "ראשי",
      ...(fresh && !p.contactName && !p.contactPhone ? { contactName: lead?.name ?? "", contactPhone: lead?.phone ?? "" } : {}),
    };
  });
  const kept = list.filter((p) => p.address.trim());
  await writeShipLocations(sql, plantId, customerId, kept.map((p) => cleanShipLocation(p)));
}

/** ייבוא ההתקנה כבר בדק ח.פ. כפול מול כל הלקוחות של החבילה — לא סורקים את הטבלה שוב בכל שורה (20,000 שורות) */
export type CustomerCoreOpts = { customerNo?: string; taxChecked?: boolean };

/**
 * לקוח חדש — הליבה, כדי שאותם כללים יפעלו במסך הקליטה ובייבוא ההתקנה (api/data-import.ts). רצה בתוך העסקה של הקורא.
 * מס׳ הלקוח בחשבשבת לא מוקלד במסך (בעלים 1.11): לקוח חדש — ריק, ומתמלא מחשבשבת. רק הייבוא מעביר מספר מהקובץ.
 */
export async function createCustomerCore(sql: Sql, member: Member, data: IntakeCard, opts: CustomerCoreOpts = {}): Promise<{ id: string; name: string }> {
  const customerNo = opts.customerNo ?? "";
  const problem = intakeProblem(data);
  if (problem) throw new MesError(problem);
  const taken = (await sql<{ name: string }>`select name from customers where plant_id = ${member.plantId} and name = ${data.name} limit 1`)[0];
  if (taken) throw new MesError(`כבר יש לקוח בשם „${taken.name}” — בוחרים אותו מהרשימה`);
  if (data.taxId && !data.foreign && !opts.taxChecked) {
    // בשאילתה אחת עם ספרות בלבד — ייבוא של אלפי לקוחות לא טוען את כל הלקוחות בכל שורה
    const twin = (await sql<{ name: string; tax_id: string }>`
      select name, tax_id from customers where plant_id = ${member.plantId} and tax_id <> '' and regexp_replace(tax_id, '[^0-9]', '', 'g') = ${data.taxId} limit 1
    `)[0];
    if (twin) throw new MesError(`כבר יש לקוח עם ח.פ. ${data.taxId}: „${twin.name}” — בוחרים אותו`);
  }
  // מנהל מכירות שפותח לקוח — הוא הסוכן. אחר — הסוכן שנבחר (מנהל עם תפקיד מכירות, או בעלים — כמו בכרטיס הלקוח)
  let agent = salesOnly(member) ? member.userId : "";
  if (!salesOnly(member) && data.agentUserId) {
    await assertSalesAgent(sql, member.plantId, data.agentUserId);
    agent = data.agentUserId;
  }
  const lead = data.contacts[0];
  const id = crypto.randomUUID();
  // מס׳ הלקוח בחשבשבת לא מוקלד (בעלים 1.11): לקוח חדש — ריק, ומתמלא מחשבשבת (הסנכרון בייצוא התעודה, או המשיכה מחשבשבת)
  await sql`
    insert into customers (
      id, plant_id, name, customer_no, tax_id, contact, phone, email, docs_emails, notes_auto_mail, address, city, agent_user_id,
      foreign_customer, hs_code, currency, incoterms, doc_lang, payment_terms, created_by
    ) values (
      ${id}, ${member.plantId}, ${data.name}, ${customerNo}, ${data.taxId}, ${lead?.name ?? ""}, ${data.phone || lead?.phone || ""},
      ${data.email || lead?.email || ""}, ${mailsText(data.noteEmails ?? "")}, ${Boolean(data.autoMail)}, ${data.address}, ${data.city}, ${agent || null},
      ${data.foreign}, ${data.hsCode}, ${data.foreign ? data.currency : ""}, ${data.foreign ? data.incoterms : ""}, ${data.docLang},
      ${data.paymentTerms}, ${member.userId}
    )
  `;
  for (const c of data.contacts.filter((x) => x.name)) {
    await sql`
      insert into customer_contacts (id, plant_id, customer, name, role, email, phone)
      values (${crypto.randomUUID()}, ${member.plantId}, ${data.name}, ${c.name}, ${c.role}, ${c.email}, ${c.phone})
    `;
  }
  if (data.places) {
    await savePlaces(sql, member.plantId, id, data, data.places, true);
    return { id, name: data.name };
  }
  // מקום אספקה ראשון: הכתובת שנרשמה לאספקה, אחרת כתובת החברה
  const shipAddress = data.ship.address || [data.address, data.city].filter(Boolean).join(", ");
  if (shipAddress) {
    await sql`
      insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, contact_name, contact_phone, hours, needs_coord, coord_hours, customer_doc)
      values (${crypto.randomUUID()}, ${member.plantId}, ${id}, 1, 'ראשי', ${shipAddress}, ${lead?.name ?? ""}, ${lead?.phone ?? ""}, ${data.ship.hours},
              ${data.ship.needsCoord}, ${data.ship.needsCoord ? data.ship.coordHours : null}, false)
    `;
  }
  return { id, name: data.name };
}

export const createCustomer = createServerFn({ method: "POST" })
  .validator(cardInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; name: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "sales", "admin");
      return withTransaction((tx) => createCustomerCore(tx, member, data));
    });
  });

/** כרטיס לקוח קיים לעריכה — אותם שדות כמו בקליטה (בעלים 31.10.2026: "לחיצה על לקוח צריכה לתת אפשרות עריכה עם כל המידע שקיים בפתיחת חדש") */
export type CustomerIntakeView = IntakeCard & { id: string };

/** כרטיס הלקוח כמו שהמסך מציג אותו — גם הייבוא מתחיל ממנו כשהוא מעדכן לקוח קיים */
export async function loadCustomerCard(sql: Sql, member: Member, id: string): Promise<CustomerIntakeView> {
  const c = (
    await sql<{
      id: string;
      name: string;
      customer_no: string;
      tax_id: string;
      contact: string;
      phone: string;
      email: string;
      docs_emails: string;
      notes_auto_mail: boolean;
      address: string;
      city: string;
      agent_user_id: string | null;
      foreign_customer: boolean;
      hs_code: string;
      currency: string;
      incoterms: string;
      doc_lang: string;
      payment_terms: string;
    }>`
      select id, name, coalesce(customer_no, '') as customer_no, coalesce(tax_id, '') as tax_id, coalesce(contact, '') as contact, coalesce(phone, '') as phone,
             coalesce(email, '') as email, docs_emails, notes_auto_mail, coalesce(address, '') as address, coalesce(city, '') as city, agent_user_id, coalesce(foreign_customer, false) as foreign_customer,
             coalesce(hs_code, '') as hs_code, coalesce(currency, '') as currency, coalesce(incoterms, '') as incoterms, coalesce(doc_lang, '') as doc_lang,
             coalesce(payment_terms, '') as payment_terms
      from customers where plant_id = ${member.plantId} and id = ${id}
    `
  )[0];
  if (!c) throw new MesError("הלקוח לא נמצא");
  if (salesOnly(member) && c.agent_user_id !== member.userId) throw new MesError("זה לקוח של סוכן אחר");
  const people = await sql<{ name: string; role: string; phone: string; email: string }>`
    select name, role, phone, email from customer_contacts where plant_id = ${member.plantId} and customer = ${c.name} and not wa_signer order by created_at, name limit ${MAX_CONTACTS}
  `;
  const locs = await sql<{ id: string; label: string; address: string; contact_name: string; contact_phone: string; hours: string; needs_coord: boolean; coord_hours: number | null; customer_doc: boolean; unload_equipment: string; has_ramp: string }>`
    select id, label, address, contact_name, contact_phone, hours, needs_coord, coord_hours, customer_doc, unload_equipment, has_ramp
    from customer_ship_locations where plant_id = ${member.plantId} and customer_id = ${id} order by seq
  `;
  const ship = locs[0];
  return {
    id: c.id,
    name: c.name,
    taxId: c.tax_id,
    customerNo: c.customer_no,
    address: c.address,
    city: c.city,
    phone: c.phone,
    email: c.email,
    noteEmails: c.docs_emails,
    autoMail: Boolean(c.notes_auto_mail),
    // לקוח ישן בלי אנשי קשר — איש הקשר מהכרטיס
    contacts: people.length ? people : c.contact ? [{ name: c.contact, role: "", phone: c.phone, email: c.email }] : [],
    paymentTerms: c.payment_terms,
    agentUserId: c.agent_user_id ?? "",
    docLang: c.doc_lang,
    foreign: c.foreign_customer,
    currency: c.currency,
    incoterms: c.incoterms,
    hsCode: c.hs_code,
    ship: { address: ship?.address ?? "", hours: ship?.hours ?? "", needsCoord: Boolean(ship?.needs_coord), coordHours: Number(ship?.coord_hours) || 0 },
    places: locs.map((l) => ({
      id: l.id,
      label: l.label,
      address: l.address,
      contactName: l.contact_name,
      contactPhone: l.contact_phone,
      hours: l.hours,
      needsCoord: Boolean(l.needs_coord),
      coordHours: Number(l.coord_hours) || 0,
      customerDoc: Boolean(l.customer_doc),
      unloadEquipment: l.unload_equipment,
      ramp: l.has_ramp,
    })),
  };
}

export const getCustomerIntake = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<CustomerIntakeView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "sales", "admin");
      return loadCustomerCard(await getSql(), member, id);
    });
  });

/**
 * שמירת כרטיס לקוח קיים: אותם כללים כמו בקליטה. השם לא משתנה כאן — ההזמנות, ההצעות ואנשי הקשר קשורים אליו בשם.
 * אנשי הקשר מוחלפים ברשימה שנשמרה. מקומות האספקה: עם places (הטאבים) — כל הרשימה מחליפה את המקומות; בלי (ייבוא) — רק הראשון מתעדכן מ־ship.
 * הליבה רצה בתוך העסקה של הקורא — גם ייבוא ההתקנה מעדכן דרכה.
 */
export async function updateCustomerCore(sql: Sql, member: Member, id: string, input: IntakeCard, opts: CustomerCoreOpts = {}): Promise<{ id: string; name: string }> {
  const c = (await sql<{ id: string; name: string; agent_user_id: string | null; docs_emails: string; notes_auto_mail: boolean }>`select id, name, agent_user_id, docs_emails, notes_auto_mail from customers where plant_id = ${member.plantId} and id = ${id}`)[0];
  if (!c) throw new MesError("הלקוח לא נמצא");
  if (salesOnly(member) && c.agent_user_id !== member.userId) throw new MesError("זה לקוח של סוכן אחר");
  const card = { ...input, name: c.name };
  const problem = intakeProblem(card);
  if (problem) throw new MesError(problem);
  if (card.taxId && !card.foreign && !opts.taxChecked) {
    const twin = (await sql<{ id: string; name: string; tax_id: string }>`
      select id, name, tax_id from customers where plant_id = ${member.plantId} and tax_id <> '' and id <> ${c.id} and regexp_replace(tax_id, '[^0-9]', '', 'g') = ${card.taxId} limit 1
    `)[0];
    if (twin) throw new MesError(`כבר יש לקוח עם ח.פ. ${card.taxId}: „${twin.name}”`);
  }
  // מנהל מכירות — הלקוח נשאר עליו. אחר — הסוכן שנבחר (מנהל עם תפקיד מכירות), או בלי סוכן
  let agent = salesOnly(member) ? c.agent_user_id : null;
  if (!salesOnly(member) && card.agentUserId) {
    await assertSalesAgent(sql, member.plantId, card.agentUserId);
    agent = card.agentUserId;
  }
  const lead = card.contacts[0];
  await sql`
    update customers set tax_id = ${card.taxId}, contact = ${lead?.name ?? ""}, phone = ${card.phone || lead?.phone || ""},
           email = ${card.email || lead?.email || ""}, docs_emails = ${card.noteEmails === undefined ? c.docs_emails : mailsText(card.noteEmails)}, notes_auto_mail = ${card.autoMail === undefined ? Boolean(c.notes_auto_mail) : card.autoMail}, address = ${card.address}, city = ${card.city}, agent_user_id = ${agent || null},
           foreign_customer = ${card.foreign}, hs_code = ${card.hsCode}, currency = ${card.foreign ? card.currency : ""}, incoterms = ${card.foreign ? card.incoterms : ""},
           doc_lang = ${card.docLang}, payment_terms = ${card.paymentTerms}
    where id = ${c.id}
  `;
  // החותמים בוואטסאפ (wa_signer) מנוהלים בתיבה שלהם (components/wa-sign-card) ונשארים: בלי זה שמירת הכרטיס הייתה מוחקת אותם
  await sql`delete from customer_contacts where plant_id = ${member.plantId} and customer = ${c.name} and not wa_signer`;
  for (const p of card.contacts.filter((x) => x.name)) {
    await sql`
      insert into customer_contacts (id, plant_id, customer, name, role, email, phone)
      values (${crypto.randomUUID()}, ${member.plantId}, ${c.name}, ${p.name}, ${p.role}, ${p.email}, ${p.phone})
    `;
  }
  if (card.places) {
    await savePlaces(sql, member.plantId, c.id, card, card.places, false);
    return { id: c.id, name: c.name };
  }
  const first = (await sql<{ id: string }>`select id from customer_ship_locations where plant_id = ${member.plantId} and customer_id = ${c.id} order by seq limit 1`)[0];
  const shipAddress = card.ship.address || [card.address, card.city].filter(Boolean).join(", ");
  if (first) {
    await sql`
      update customer_ship_locations set lat = case when address = ${shipAddress} then lat end, lng = case when address = ${shipAddress} then lng end, address = ${shipAddress}, hours = ${card.ship.hours}, needs_coord = ${card.ship.needsCoord},
             coord_hours = ${card.ship.needsCoord ? card.ship.coordHours : null}
      where id = ${first.id}
    `;
  } else if (shipAddress) {
    await sql`
      insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, contact_name, contact_phone, hours, needs_coord, coord_hours, customer_doc)
      values (${crypto.randomUUID()}, ${member.plantId}, ${c.id}, 1, 'ראשי', ${shipAddress}, ${lead?.name ?? ""}, ${lead?.phone ?? ""}, ${card.ship.hours},
              ${card.ship.needsCoord}, ${card.ship.needsCoord ? card.ship.coordHours : null}, false)
    `;
  }
  return { id: c.id, name: c.name };
}

export const updateCustomer = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80), card: cardInput(input) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; name: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "sales", "admin");
      return withTransaction((tx) => updateCustomerCore(tx, member, data.id, data.card));
    });
  });
