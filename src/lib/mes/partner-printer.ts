/**
 * מדפסות של ספק חיצוני (בעלים 10.11): משתמש של ספק מדפיס רק במדפסות שחוברו לספק שלו (printers.partner_id, ניהול ← מדפסות).
 * בלי שרת־פונקציה — עזר לקבצי ההדפסה (printer-api, box-api, pallet-api).
 */
import { getSql, type Sql } from "@/lib/db";

/** הספק של המשתמש ("" = משתמש של המפעל) */
export async function partnerOfUser(userId: string): Promise<{ plantId: string; partnerId: string } | null> {
  const sql = await getSql();
  const row = (await sql<{ plant_id: string; partner_id: string }>`select plant_id, partner_id from members where user_id = ${userId}`)[0];
  return row ? { plantId: row.plant_id, partnerId: row.partner_id ?? "" } : null;
}

export async function partnerOwnsPrinter(plantId: string, partnerId: string, printerId: string): Promise<boolean> {
  if (!partnerId || !printerId) return false;
  const sql = await getSql();
  const row = (await sql<{ id: string }>`select id from printers where id = ${printerId} and plant_id = ${plantId} and partner_id = ${partnerId}`)[0];
  return Boolean(row);
}

/** מדפסת התעודות אצל הספק: מדפסת השילוט של המכונה שלו, ואם אין — מדפסת דפים אחרת שחוברה לספק */
export async function partnerNotePrinter(sql: Sql, plantId: string, partnerId: string): Promise<{ id: string; name: string } | null> {
  if (!partnerId) return null;
  const row = (await sql<{ id: string; name: string }>`
    select p.id, p.name from printers p
    where p.plant_id = ${plantId} and p.partner_id = ${partnerId} and p.active = true and p.paper <> 'label'
    order by exists (
      select 1 from machine_printers mp join machines m on m.id = mp.machine_id
      where mp.printer_id = p.id and mp.kind = 'sign' and m.partner_id = ${partnerId}
    ) desc, p.name
    limit 1
  `)[0];
  return row ?? null;
}

