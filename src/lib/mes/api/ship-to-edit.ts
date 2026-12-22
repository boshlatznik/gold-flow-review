/**
 * שינוי כתובת המשלוח בתעודה שכבר הונפקה (CTO 26.11, rules/ship-to-edit.ts).
 * אדמיניסטרציה והבעלים בלבד. משנה רק את תמונת הכתובת של התעודה הזו, ורושם בהיסטוריה מי, מתי, לפני ואחרי.
 * לא נוגע בשורות, בכמות, במחיר, בתאריך, במספר המסמך או בסטטוס חשבשבת, ולא מבקש שליחה (wantHashSync) — שום דבר לא יוצא שוב.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { withTransaction } from "@/lib/db";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";
import { logDeliveryEvent } from "./delivery-desk";
import { cleanShipTo, SHIP_TO_EVENT, shipToChangeText, shipToEditProblem } from "@/lib/mes/rules/ship-to-edit";

export const editShipToInput = (input: unknown) => {
  const o = obj(input);
  return { id: str(o.id, 80), ...cleanShipTo({ address: o.address, contact: o.contact, phone: o.phone, info: o.info }) };
};

export const editShipTo = createServerFn({ method: "POST" })
  .validator(editShipToInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ changed: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (!data.address) throw new MesError("חסרה כתובת משלוח");
      return withTransaction(async (sql) => {
        // print_ship_to (0367): כשהמשאית נוסעת למקום אחר מהכתובת המודפסת, כאן מתקנים את המודפסת בלבד; יעד המשאית לא זז
        const doc = (await sql<{ status: string; kind: string; ship_address: string; split: boolean; ship_contact: string; ship_phone: string; ship_info: string }>`
          select status, coalesce(kind, 'note') as kind, coalesce(print_ship_to, ship_address) as ship_address, print_ship_to is not null as split, ship_contact, ship_phone, ship_info
          from deliveries where id = ${data.id} and plant_id = ${member.plantId} for update
        `)[0];
        if (!doc) throw new MesError("תעודת המשלוח לא נמצאה");
        const problem = shipToEditProblem(doc);
        if (problem) throw new MesError(problem);
        const before = { address: doc.ship_address ?? "", contact: doc.ship_contact ?? "", phone: doc.ship_phone ?? "", info: doc.ship_info ?? "" };
        const after = { address: data.address, contact: data.contact, phone: data.phone, info: data.info };
        const text = shipToChangeText(before, after);
        if (!text) return { changed: false };
        // המיקום על המפה היה של הכתובת הקודמת: הסידור יחפש את החדשה מחדש
        if (doc.split)
          await sql`
            update deliveries set print_ship_to = ${after.address}, ship_contact = ${after.contact}, ship_phone = ${after.phone}, ship_info = ${after.info}
            where id = ${data.id} and plant_id = ${member.plantId}
          `;
        else
          await sql`
            update deliveries set ship_address = ${after.address}, ship_contact = ${after.contact}, ship_phone = ${after.phone}, ship_info = ${after.info},
                                  ship_lat = null, ship_lng = null, ship_geo_quality = ''
            where id = ${data.id} and plant_id = ${member.plantId}
          `;
        await logDeliveryEvent(member.plantId, data.id, SHIP_TO_EVENT, text, member.displayName, sql);
        return { changed: true };
      });
    }, "לא הצלחתי לשמור את כתובת המשלוח");
  });
