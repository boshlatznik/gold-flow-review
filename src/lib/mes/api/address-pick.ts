/**
 * לקוח עם הרבה כתובות (הבעלים 30.11, "נדרשת בחירת כתובת"): בשיבוץ משלוח ובסריקת משטח בוחרים כתובת מוכרת, או כתובת חדשה (עיר חובה) שנכנסת לרשימה.
 * עזרים משותפים לשיבוץ ("מקום אחר"), לסריקה במחסן ולסריקה בטלפון של הנהג. הכתובת נקבעת באותו מסלול של "מקום אחר".
 */
import type { Sql } from "@/lib/db";
import { MesError } from "./core";
import { newPlaceAddress } from "@/lib/mes/rules/place-new";
import { cleanCoord } from "@/lib/mes/rules/place-search";

/** מה נבחר: מקום מהרשימה, או מקום חדש בשדות נפרדים */
/** מקום חדש יכול להגיע מחיפוש מקום (שם, מיקום), ואז הוא נשמר עם השם והמיקום. keep=false: רק במסמך, בלי להכניס לרשימת המקומות */
export type AddressPick = { locationId: string } | { street: string; city: string; contact: string; phone: string; note: string; label?: string; lat?: number; lng?: number; keep?: boolean };
export type PickedPlace = { address: string; locationId: string; contact: string; phone: string; note: string; lat: number | null; lng: number | null };

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** קלט מהלקוח (מסך / טלפון). לא נבחר כלום: null */
export function readAddressPick(raw: unknown): AddressPick | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const locationId = clean(o.locationId, 80);
  if (locationId) return { locationId };
  if (o.street === undefined && o.city === undefined) return null;
  const at = cleanCoord(o.lat, o.lng);
  return {
    street: clean(o.street, 200), city: clean(o.city, 80), contact: clean(o.contact, 120), phone: clean(o.phone, 40).replace(/[^0-9+\-\s()]/g, "").trim(), note: clean(o.note, 300),
    ...(clean(o.label, 60) ? { label: clean(o.label, 60) } : {}), ...(at ?? {}), ...(o.keep === false ? { keep: false } : {}),
  };
}

/** הלקוחות שבהם נדרשת בחירת כתובת, מתוך הרשימה (לפי שם, במפעל) */
export async function pickCustomers(sql: Sql, plantId: string, customers: string[]): Promise<Set<string>> {
  if (!customers.length) return new Set();
  const rows = await sql<{ name: string }>`select name from customers where plant_id = ${plantId} and address_pick_required and name = any(${[...new Set(customers)]}::text[])`;
  return new Set(rows.map((r) => r.name));
}

/** המקומות המוכרים של הלקוח, לבחירה */
export async function knownPlaces(sql: Sql, plantId: string, customer: string): Promise<{ id: string; label: string; address: string }[]> {
  return sql<{ id: string; label: string; address: string }>`
    select l.id, coalesce(l.label, '') as label, l.address from customer_ship_locations l join customers c on c.id = l.customer_id
    where c.plant_id = ${plantId} and c.name = ${customer} order by l.seq
  `;
}

/**
 * הופך בחירה לכתובת: מקום מוכר (של המפעל הזה בלבד), או מקום חדש — עיר חובה — שנכנס לרשימת הלקוח פעם אחת.
 * כרטיס מלא (9): הכתובת נשמרת רק במסמך, locationId ריק.
 */
export async function resolvePick(sql: Sql, plantId: string, customer: string, pick: AddressPick): Promise<PickedPlace> {
  if ("locationId" in pick) {
    const loc = (
      await sql<{ address: string; contact_name: string; contact_phone: string }>`
        select l.address, l.contact_name, l.contact_phone from customer_ship_locations l join customers c on c.id = l.customer_id
        where l.id = ${pick.locationId} and c.plant_id = ${plantId} and c.name = ${customer}
      `
    )[0];
    if (!loc) throw new MesError("המקום לא נמצא בכרטיס הלקוח");
    return { address: loc.address, locationId: pick.locationId, contact: loc.contact_name ?? "", phone: loc.contact_phone ?? "", note: "", lat: null, lng: null };
  }
  // "אל תשמור ברשימה": אפשר בלי עיר (מקום שגוגל מצא בלי עיר), אבל לא בלי רחוב. כתובת שנשמרת לרשימה — עיר חובה
  const made = pick.keep === false && pick.street.trim() ? { address: [pick.street, pick.city].map((v) => v.replace(/\s+/g, " ").trim()).filter(Boolean).join(", "), problem: "" } : newPlaceAddress(pick.street, pick.city);
  if (made.problem) throw new MesError(made.problem);
  const at = cleanCoord(pick.lat, pick.lng);
  const lat = at?.lat ?? null;
  const lng = at?.lng ?? null;
  // "אל תשמור ברשימה": המקום רק במסמך הזה
  if (pick.keep === false) return { address: made.address, locationId: "", contact: pick.contact, phone: pick.phone, note: pick.note, lat, lng };
  const { addShipPlace } = await import("./customer-sites");
  const locationId = await addShipPlace(sql, plantId, customer, { address: made.address, contactName: pick.contact, contactPhone: pick.phone, hours: "", label: pick.label, lat, lng });
  return { address: made.address, locationId, contact: pick.contact, phone: pick.phone, note: pick.note, lat, lng };
}
