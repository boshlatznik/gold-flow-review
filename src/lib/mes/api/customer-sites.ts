/**
 * כרטיס לקוח: כתובת למשלוח מסמכים, מיילים לקבלת תעודות משלוח ומקומות אספקה (עד 9) — לכל אחד כתובת, איש קשר, טלפון, שעות קבלה,
 * תיאום מראש (ובכמה שעות), והאם מסופק עם תעודה של הלקוח. בתעודת משלוח בוחרים מקום, והוא ממלא את התעודה.
 *
 * • customerSites: הכרטיס (פרטים ראשיים, כתובת מסמכים, המקומות).
 * • saveCustomerSites: שמירה — המקומות מחליפים את הקודמים (סדר לפי הרשימה).
 * • לקוח חו״ל (סימון מראש): בלי מע״מ בהזמנה, מטבע, תנאי מכר (Incoterms) ו־HS CODE — חובה ללקוח חו״ל.
 * • shipInfoText: השורה לנהג — "שעות קבלה 7:00–14:00 · תיאום 24 שעות לפני · עם תעודה של הלקוח".
 * מנהל מכירות — רק ללקוחות שלו (כמו בשאר הלקוחות).
 */
import { cleanNoteHide, type NoteHideKey } from "@/lib/mes/rules/packing-list";
import { cleanAddress } from "@/lib/mes/rules/delivery-pack";
import { cleanTerms } from "@/lib/mes/rules/payment-terms";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";
import { salesOnly } from "@/lib/mes/rules/roles";
import { CURRENCIES, foreignCardProblem, INCOTERMS } from "@/lib/mes/rules/delivery-pack";
import { placeKey } from "@/lib/mes/rules/ship-scan";
import { cleanCoord } from "@/lib/mes/rules/place-search";
import { mailsProblem, mailsText } from "@/lib/mes/rules/note-mail";

export const MAX_SHIP_LOCATIONS = 9;

export type ShipLocation = {
  id: string;
  label: string;
  address: string;
  contactName: string;
  contactPhone: string;
  hours: string;
  needsCoord: boolean;
  /** כמה שעות לפני ההגעה (כשנדרש תיאום) */
  coordHours: number;
  customerDoc: boolean;
  /** שלב 2 (בעלים 17.11): איך פורקים, רמפה, מגבלת רכב, הערות גישה, זמן פריקה, טלפון לתיאום. חסר בקלט = נשאר כמו שהוא */
  unloadEquipment?: string;
  ramp?: string;
  maxVehicle?: string;
  accessNotes?: string;
  unloadMinutes?: number | null;
  coordPhone?: string;
  /** מקום שנבחר בחיפוש מקום: נשלח לשמירה, ואינו חוזר בקריאה (המיקום נשמר בשרת) */
  lat?: number;
  lng?: number;
};

export type CustomerSites = {
  customerId: string;
  name: string;
  address: string;
  city: string;
  contact: string;
  phone: string;
  docsAddress: string;
  /** מיילים לקבלת תעודות משלוח, מופרדים בפסיק (rules/note-mail) */
  docsEmails: string;
  /** כל תעודה שמונפקת נשלחת לבד למיילים האלה, עם קישור לחתימה (בעלים 16.11, api/note-auto-mail.server) */
  autoMail: boolean;
  /** אופן אספקה כברירת מחדל של הלקוח (api/customer-delivery): pickup / delivery */
  defaultDelivery: "pickup" | "delivery";
  /** לקוח חו״ל: בלי מע״מ, מטבע זר, תנאי מכר; HS CODE חובה */
  foreign: boolean;
  hsCode: string;
  currency: string;
  incoterms: string;
  /** תעודת ייצוא חדשה של הלקוח: שורות סיכום שלא מודפסות (הבעלים 17.12, rules/packing-list NOTE_HIDE). [] = הכול */
  noteHide: NoteHideKey[];
  /** שפת המסמכים שנבחרה בכרטיס: "he" / "en"; ריק — לפי חו״ל */
  docLang: string;
  /** תנאי תשלום (הצעת מחיר לוקחת אותם, אלא אם נבחר אחרת) */
  paymentTerms: string;
  /** לקוח עם הרבה כתובות (הבעלים 30.11): בשיבוץ ובסריקה בוחרים כתובת מוכרת לפני שממשיכים */
  addressPick: boolean;
  locations: ShipLocation[];
};

/** "שעות קבלה 7:00–14:00 · תיאום 24 שעות לפני · עם תעודה של הלקוח" */
export function shipInfoText(l: Pick<ShipLocation, "hours" | "needsCoord" | "coordHours" | "customerDoc">): string {
  return [
    l.hours.trim() ? `שעות קבלה ${l.hours.trim()}` : "",
    l.needsCoord ? (l.coordHours > 0 ? `תיאום ${l.coordHours} שעות לפני` : "בתיאום מראש") : "",
    l.customerDoc ? "עם תעודה של הלקוח" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

async function customerRow(plantId: string, member: Awaited<ReturnType<typeof requireMember>>, key: { id?: string; name?: string }) {
  const sql = await getSql();
  const row = (await sql<{ id: string; name: string; address: string; city: string; contact: string; phone: string; docs_address: string; docs_emails: string; notes_auto_mail: boolean; agent_user_id: string | null; foreign_customer: boolean; hs_code: string; currency: string; incoterms: string; doc_lang: string; payment_terms: string; address_pick_required: boolean; default_delivery_method: string; note_hide: string[] | null }>`
    select id, name, address, city, contact, phone, docs_address, docs_emails, notes_auto_mail, agent_user_id, foreign_customer, hs_code, currency, incoterms, doc_lang, payment_terms, address_pick_required, default_delivery_method, note_hide from customers
    where plant_id = ${plantId} and (${key.id ?? ""} <> '' and id = ${key.id ?? ""} or ${key.name ?? ""} <> '' and name = ${key.name ?? ""})
    limit 1
  `)[0];
  if (!row) return null;
  if (salesOnly(member) && row.agent_user_id !== member.userId) throw new MesError("הלקוח הזה שייך לסוכן אחר");
  return row;
}

/**
 * מקום אספקה חדש שהוקלד בהפקת תעודה (בעלים 3.11: "אם לא קיים להכניס חדש") נכנס לכרטיס הלקוח.
 * כתובת שכבר בכרטיס, בכל כתיב, לא נפתחת שוב; כרטיס עם 9 מקומות לא גדל, והתעודה נוצרת בכל מקרה.
 */
export async function addShipPlace(sql: Sql, plantId: string, customer: string, place: { address: string; contactName: string; contactPhone: string; hours: string; label?: string; lat?: number | null; lng?: number | null }): Promise<string> {
  const key = placeKey({ address: place.address });
  if (!key) return "";
  const card = (await sql<{ id: string; address: string; city: string }>`select id, address, city from customers where plant_id = ${plantId} and name = ${customer} limit 1`)[0];
  if (!card) return "";
  const rows = await sql<{ id: string; address: string; seq: number }>`select id, address, seq from customer_ship_locations where customer_id = ${card.id}`;
  // מחזיר את מזהה המקום (הקיים, או החדש); "" כשאין מקום להוסיף או שהכתובת היא כתובת הכרטיס עצמו
  const same = rows.find((r) => placeKey({ address: r.address }) === key);
  if (same) {
    // מקום שכבר ברשימה, בלי מיקום: החיפוש משלים אותו
    if (place.lat != null && place.lng != null) await sql`update customer_ship_locations set lat = ${place.lat}, lng = ${place.lng}, geo_quality = '' where id = ${same.id} and lat is null`;
    return same.id;
  }
  if (rows.length >= MAX_SHIP_LOCATIONS) return "";
  const known = [[card.address, card.city].filter(Boolean).join(", "), card.address];
  if (known.some((address) => placeKey({ address }) === key)) return "";
  const seq = Math.max(0, ...rows.map((r) => Number(r.seq))) + 1;
  const id = crypto.randomUUID();
  await sql`
    insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, contact_name, contact_phone, hours, needs_coord, coord_hours, customer_doc, lat, lng)
    values (${id}, ${plantId}, ${card.id}, ${seq}, ${(place.label ?? "").slice(0, 60)}, ${place.address}, ${place.contactName}, ${place.contactPhone}, ${place.hours}, false, null, false, ${place.lat ?? null}, ${place.lng ?? null})
  `;
  return id;
}

export const customerSites = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), name: str(o.name, 120) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<CustomerSites | null>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const row = await customerRow(member.plantId, member, data);
      if (!row) return null;
      const sql = await getSql();
      const locs = await sql<{ id: string; label: string; address: string; contact_name: string; contact_phone: string; hours: string; needs_coord: boolean; coord_hours: number | null; customer_doc: boolean; unload_equipment: string; has_ramp: string; max_vehicle: string; access_notes: string; unload_minutes: number | null; coord_phone: string }>`
        select id, label, address, contact_name, contact_phone, hours, needs_coord, coord_hours, customer_doc, unload_equipment, has_ramp, max_vehicle, access_notes, unload_minutes, coord_phone
        from customer_ship_locations where customer_id = ${row.id} and plant_id = ${member.plantId} order by seq
      `;
      return {
        customerId: row.id,
        name: row.name,
        address: row.address,
        city: row.city,
        contact: row.contact,
        phone: row.phone,
        docsAddress: row.docs_address,
        docsEmails: row.docs_emails,
        autoMail: Boolean(row.notes_auto_mail),
        defaultDelivery: row.default_delivery_method === "pickup" ? "pickup" : "delivery",
        foreign: Boolean(row.foreign_customer),
        hsCode: row.hs_code ?? "",
        currency: row.currency ?? "",
        incoterms: row.incoterms ?? "",
        noteHide: cleanNoteHide(row.note_hide),
        docLang: row.doc_lang === "en" || row.doc_lang === "he" ? row.doc_lang : "",
        paymentTerms: row.payment_terms ?? "",
        addressPick: Boolean(row.address_pick_required),
        locations: locs.map((l) => ({
          id: l.id,
          label: l.label,
          address: l.address,
          contactName: l.contact_name,
          contactPhone: l.contact_phone,
          hours: l.hours,
          needsCoord: Boolean(l.needs_coord),
          coordHours: Number(l.coord_hours ?? 0),
          customerDoc: Boolean(l.customer_doc),
          unloadEquipment: l.unload_equipment,
          ramp: l.has_ramp,
          maxVehicle: l.max_vehicle,
          accessNotes: l.access_notes,
          unloadMinutes: l.unload_minutes === null ? null : Number(l.unload_minutes),
          coordPhone: l.coord_phone,
        })),
      };
    });
  });

/** מקום אספקה כמו שהגיע מהמסך — אותה בדיקה בחלון "מקומות אספקה" ובכרטיס הלקוח (טאבים, הבעלים 15.12) */
export function cleanShipLocation(x: unknown) {
  const l = obj(x);
  const coord = Math.trunc(Number(l.coordHours));
  return {
    id: str(l.id, 80),
    label: str(l.label, 60),
    address: cleanAddress(l.address),
    contactName: str(l.contactName, 80),
    contactPhone: str(l.contactPhone, 40),
    hours: str(l.hours, 80),
    needsCoord: l.needsCoord === true,
    coordHours: Number.isFinite(coord) && coord > 0 ? Math.min(coord, 720) : 0,
    customerDoc: l.customerDoc === true,
    unloadEquipment: ["forklift", "ramp", "pallet_jack", "unknown"].includes(String(l.unloadEquipment)) ? String(l.unloadEquipment) : null,
    ramp: ["yes", "no", "unknown"].includes(String(l.ramp)) ? String(l.ramp) : null,
    maxVehicle: typeof l.maxVehicle === "string" ? str(l.maxVehicle, 100) : null,
    accessNotes: typeof l.accessNotes === "string" ? str(l.accessNotes, 300) : null,
    unloadMinutes: l.unloadMinutes === undefined ? undefined : Number(l.unloadMinutes) > 0 ? Math.min(240, Math.trunc(Number(l.unloadMinutes))) : null,
    coordPhone: typeof l.coordPhone === "string" ? str(l.coordPhone, 40) : null,
    // מקום שנבחר בחיפוש מקום (הבעלים 3.12): המיקום נשמר עם הכתובת. כתובת שהוקלדה ביד — בלי, והמיקום נקבע אחר כך
    at: cleanCoord(l.lat, l.lng),
  };
}
export type CleanShipLocation = ReturnType<typeof cleanShipLocation>;

/**
 * הרשימה מחליפה את המקומות של הלקוח, בסדר שלה (הראשון = ברירת המחדל). רץ בתוך העסקה של הקורא.
 * מקום שנשאר שומר את המזהה (תעודות מצביעות עליו) ואת המיקום על המפה; כתובת שהשתנתה מאפסת את המיקום. מקום שלא ברשימה נמחק.
 */
export async function writeShipLocations(sql: Sql, plantId: string, customerId: string, locations: CleanShipLocation[]): Promise<void> {
  const kept = new Set((await sql<{ id: string }>`select id from customer_ship_locations where customer_id = ${customerId} and plant_id = ${plantId}`).map((r) => r.id));
  const staying = locations.filter((l) => kept.has(l.id)).map((l) => l.id);
  await sql`delete from customer_ship_locations where customer_id = ${customerId} and plant_id = ${plantId} and id not in (select jsonb_array_elements_text(${JSON.stringify(staying)}::jsonb))`;
  for (let i = 0; i < locations.length; i++) {
    const l = locations[i]!;
    if (kept.has(l.id)) {
      await sql`
        update customer_ship_locations set seq = ${i + 1}, label = ${l.label},
          lat = case when address = ${l.address} then lat else ${l.at?.lat ?? null}::float8 end, lng = case when address = ${l.address} then lng else ${l.at?.lng ?? null}::float8 end, geo_quality = case when address = ${l.address} then geo_quality else '' end,
          address = ${l.address}, contact_name = ${l.contactName}, contact_phone = ${l.contactPhone}, hours = ${l.hours}, needs_coord = ${l.needsCoord}, coord_hours = ${l.needsCoord ? l.coordHours : null}, customer_doc = ${l.customerDoc},
          unload_equipment = coalesce(${l.unloadEquipment}, unload_equipment), has_ramp = coalesce(${l.ramp}, has_ramp), max_vehicle = coalesce(${l.maxVehicle}, max_vehicle),
          access_notes = coalesce(${l.accessNotes}, access_notes), coord_phone = coalesce(${l.coordPhone}, coord_phone),
          unload_minutes = case when ${l.unloadMinutes === undefined} then unload_minutes else ${l.unloadMinutes ?? null}::int end
        where id = ${l.id} and plant_id = ${plantId}
      `;
      continue;
    }
    await sql`
      insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, contact_name, contact_phone, hours, needs_coord, coord_hours, customer_doc, unload_equipment, has_ramp, max_vehicle, access_notes, unload_minutes, coord_phone, lat, lng)
      values (${crypto.randomUUID()}, ${plantId}, ${customerId}, ${i + 1}, ${l.label}, ${l.address}, ${l.contactName}, ${l.contactPhone}, ${l.hours},
              ${l.needsCoord}, ${l.needsCoord ? l.coordHours : null}, ${l.customerDoc}, ${l.unloadEquipment ?? "unknown"}, ${l.ramp ?? "unknown"}, ${l.maxVehicle ?? ""}, ${l.accessNotes ?? ""}, ${l.unloadMinutes ?? null}, ${l.coordPhone ?? ""}, ${l.at?.lat ?? null}, ${l.at?.lng ?? null})
    `;
  }
}

export const saveCustomerSites = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const list = Array.isArray(o.locations) ? o.locations : [];
    return {
      customerId: str(o.customerId, 80),
      docsAddress: str(o.docsAddress, 200),
      // חסר (לשונית שנפתחה לפני העדכון): הכתובות נשארות כמו שהן
      docsEmails: typeof o.docsEmails === "string" ? str(o.docsEmails, 1000) : null,
      // חסר (לשונית ישנה): נשאר כמו שהוא
      autoMail: typeof o.autoMail === "boolean" ? o.autoMail : null,
      foreign: o.foreign === true,
      hsCode: str(o.hsCode, 40),
      currency: (CURRENCIES as readonly string[]).includes(str(o.currency, 8)) ? str(o.currency, 8) : "",
      incoterms: (INCOTERMS as readonly string[]).includes(str(o.incoterms, 8)) ? str(o.incoterms, 8) : "",
      docLang: o.docLang === "en" || o.docLang === "he" ? (o.docLang as string) : "",
      paymentTerms: cleanTerms(o.paymentTerms),
      // חסר (לשונית ישנה): נשאר כמו שהוא
      addressPick: typeof o.addressPick === "boolean" ? o.addressPick : null,
      // חסר (לשונית ישנה): נשאר כמו שהוא
      noteHide: o.noteHide === undefined ? null : cleanNoteHide(o.noteHide),
      locations: list.map(cleanShipLocation),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const row = await customerRow(member.plantId, member, { id: data.customerId });
      if (!row) throw new MesError("הלקוח לא נמצא");
      // מקום בלי כתובת — לא נשמר (שורה ריקה בטופס)
      const locations = data.locations.filter((l) => l.address);
      if (locations.length > MAX_SHIP_LOCATIONS) throw new MesError(`עד ${MAX_SHIP_LOCATIONS} מקומות אספקה ללקוח`);
      if (locations.some((l) => l.needsCoord && !l.coordHours)) throw new MesError("במקום שנדרש בו תיאום — רושמים כמה שעות לפני ההגעה");
      const foreignProblem = foreignCardProblem({ foreign: data.foreign, hsCode: data.hsCode });
      if (foreignProblem) throw new MesError(foreignProblem);
      const mailProblem = data.docsEmails === null ? "" : mailsProblem(data.docsEmails);
      if (mailProblem) throw new MesError(`מיילים לתעודות משלוח: ${mailProblem}`);
      const autoMail = data.autoMail === null ? Boolean(row.notes_auto_mail) : data.autoMail;
      const mailsNow = data.docsEmails === null ? row.docs_emails : data.docsEmails;
      if (autoMail && !mailsNow.trim()) throw new MesError("שליחה אוטומטית: חסר מייל לקבלת תעודות משלוח");
      await withTransaction(async (sql) => {
        await sql`
          update customers set docs_address = ${data.docsAddress}, docs_emails = ${data.docsEmails === null ? row.docs_emails : mailsText(data.docsEmails)}, foreign_customer = ${data.foreign}, hs_code = ${data.hsCode},
                               currency = ${data.foreign ? data.currency : ""}, incoterms = ${data.foreign ? data.incoterms : ""}, doc_lang = ${data.docLang},
                               payment_terms = ${data.paymentTerms}, notes_auto_mail = ${autoMail}, address_pick_required = ${data.addressPick === null ? Boolean(row.address_pick_required) : data.addressPick},
                               note_hide = coalesce(${data.noteHide}::text[], note_hide)
          where id = ${row.id} and plant_id = ${member.plantId}
        `;
        await writeShipLocations(sql, member.plantId, row.id, locations);
      });
      return true;
    });
  });
