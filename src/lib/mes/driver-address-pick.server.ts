/**
 * "נדרשת בחירת כתובת" בטלפון של הנהג (הבעלים 30.11, LOGIX): תחנה של לקוח עם הרבה כתובות, שעוד לא נבחרה לה כתובת, לא נחתמת ולא נמסרת חלקית
 * עד שהנהג בוחר כתובת מוכרת של הלקוח, או מוסיף חדשה עם עיר. הכתובת נקבעת על התעודות של התחנה (כמו "מקום אחר" במשרד),
 * נרשמת בהיסטוריה, וכתובת חדשה נכנסת לכתובות המוכרות של הלקוח פעם אחת.
 */
import type { Sql } from "@/lib/db";
import { knownPlaces, pickCustomers, readAddressPick, resolvePick } from "@/lib/mes/api/address-pick";
import { MesError } from "@/lib/mes/api/core";

export type StopPick = { customer: string; /** התעודות של התחנה שעוד בלי כתובת שנבחרה (נשלחות חזרה ב־pick-stop) */ ids: string[]; places: { id: string; label: string; address: string }[] };
type Device = { id: string; plant_id: string; name: string };

/** תעודות שהוצאו, של לקוח עם הדגל, שעוד לא נבחר להן מקום מהרשימה: תעודה → לקוח */
export async function pickNeeds(sql: Sql, plantId: string, noteIds: string[]): Promise<Map<string, string>> {
  const real = noteIds.filter((id) => id && !id.startsWith("ext:") && !id.startsWith("task:"));
  if (!real.length) return new Map();
  const rows = await sql<{ id: string; customer: string; loc: string | null }>`select id, customer, ship_location_id as loc from deliveries where plant_id = ${plantId} and status = 'issued' and id = any(${real}::text[])`;
  const flagged = await pickCustomers(sql, plantId, rows.map((r) => r.customer));
  return new Map(rows.filter((r) => flagged.has(r.customer) && !r.loc).map((r) => [r.id, r.customer]));
}

/** מה לשלוח עם התחנה: אין (לא נדרש), או הלקוח והכתובות המוכרות לבחירה */
export async function stopPick(sql: Sql, plantId: string, needs: Map<string, string>, noteIds: string[]): Promise<StopPick | null> {
  const open = noteIds.filter((id) => needs.has(id));
  const customer = open.length ? needs.get(open[0]!) : undefined;
  if (!customer) return null;
  return { customer, ids: open, places: await knownPlaces(sql, plantId, customer) };
}

/** חתימה / מסירה חלקית של תעודות שעוד נדרשת להן בחירת כתובת — נדחית עם הודעה לנהג */
export async function assertNoPickNeeded(sql: Sql, plantId: string, noteIds: string[]): Promise<void> {
  const needs = await pickNeeds(sql, plantId, noteIds);
  if (needs.size) throw new MesError(`נדרשת בחירת כתובת ל${[...new Set(needs.values())].join(", ")} לפני החתימה`);
}

/** הנהג בחר כתובת לתחנה: input.ids — התעודות של התחנה (רק של המשאית הזו היום), input.pick — { locationId } או { street, city, contact, phone, note } */
export async function pickStopCore(sql: Sql, device: Device, day: string, ids: string[], rawPick: unknown): Promise<{ address: string; notes: number }> {
  const pick = readAddressPick(rawPick);
  if (!pick) throw new MesError("בוחרים כתובת מהרשימה או כותבים כתובת חדשה");
  const mine = await sql<{ id: string; customer: string }>`
    select d.id, d.customer from truck_assignments a join deliveries d on d.id = a.delivery_id
    where a.device_id = ${device.id} and a.day = ${day}::date and d.plant_id = ${device.plant_id} and d.status = 'issued' and d.id = any(${ids}::text[])
  `;
  if (!mine.length) throw new MesError("התעודות האלה לא בסידור של המשאית");
  const customers = [...new Set(mine.map((m) => m.customer))];
  if (customers.length !== 1) throw new MesError("בתחנה אחת יש לקוח אחד");
  const place = await resolvePick(sql, device.plant_id, customers[0]!, pick);
  const keep = Boolean(place.contact || place.phone || place.note);
  for (const n of mine) {
    await sql`
      update deliveries set print_ship_to = coalesce(print_ship_to, nullif(ship_address, '')), ship_address = ${place.address}, ship_location_id = ${place.locationId || null}, ship_lat = ${place.lat}, ship_lng = ${place.lng}, ship_geo_quality = '',
        ship_contact = case when ${keep} then ${place.contact} else ship_contact end,
        ship_phone = case when ${keep} then ${place.phone} else ship_phone end,
        ship_info = case when ${keep} then ${place.note} else ship_info end
      where id = ${n.id} and status = 'issued'
    `;
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${device.plant_id}, ${n.id}, 'note', ${`הנהג בחר כתובת בתחנה (${device.name}): ${place.address}. הכתובת בתעודה המודפסת לא השתנתה`.slice(0, 500)}, ${`נהג ${device.name}`})
    `;
  }
  return { address: place.address, notes: mine.length };
}
