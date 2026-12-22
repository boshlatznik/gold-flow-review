/**
 * מחיקת לקוח ומיזוג כפילות (בעלים, 1.11.2026). בעלים או אדמיניסטרטיבי בלבד.
 *
 * • customerUsage: מה מחזיק את הלקוח (לפני שמציגים כפתור מחיקה או מיזוג).
 * • deleteCustomer: רק ללקוח בלי היסטוריה. עם היסטוריה — סירוב שאומר מה מחזיק אותו, ולא נמחק כלום.
 * • mergeCustomer: כל ההיסטוריה עוברת לכרטיס שנשאר (rules/customer-refs), שדה ריק בו מתמלא מהכפילות, והכפילות נמחקת.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";
import { CUSTOMER_REFS, MERGE_FILL_TEXT, usesText, type CustomerRef, type CustomerUse } from "@/lib/mes/rules/customer-refs";
import { MAX_SHIP_LOCATIONS } from "./customer-sites";

type CardRow = { id: string; name: string };

async function cardOf(sql: Sql, plantId: string, id: string): Promise<CardRow> {
  const rows = await sql<CardRow>`select id, name from customers where id = ${id} and plant_id = ${plantId}`;
  if (!rows[0]) throw new MesError("הלקוח לא נמצא");
  return rows[0];
}

const refValue = (ref: CustomerRef, card: CardRow) => (ref.column === "customer_id" ? card.id : card.name);

async function usesOf(sql: Sql, plantId: string, card: CardRow, refs: CustomerRef[]): Promise<CustomerUse[]> {
  const uses: CustomerUse[] = [];
  for (const ref of refs) {
    const rows = await sql.query<{ n: number }>(`select count(*)::int as n from ${ref.table} where plant_id = $1 and ${ref.column} = $2`, [plantId, refValue(ref, card)]);
    const count = Number(rows[0]?.n ?? 0);
    if (count > 0) uses.push({ label: ref.label, count });
  }
  return uses;
}

const HISTORY = CUSTOMER_REFS.filter((r) => r.history);

/** הרשימה בלי טבלאות שהמיגרציה שלהן עוד לא רצה (later): המיזוג לא נופל על טבלה שלא קיימת */
async function presentRefs(sql: Sql): Promise<CustomerRef[]> {
  const out: CustomerRef[] = [];
  for (const ref of CUSTOMER_REFS) {
    if (ref.later && !(await sql<{ there: boolean }>`select to_regclass(${`public.${ref.table}`}) is not null as there`)[0]?.there) continue;
    out.push(ref);
  }
  return out;
}
/** decided_by של שורה שנוצרה מכרטיס לקוח (mail/partners.server) */
const AUTO_PARTNER = "כרטיס לקוח";

export const customerUsage = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ name: string; uses: CustomerUse[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const card = await cardOf(sql, member.plantId, data.id);
      return { name: card.name, uses: await usesOf(sql, member.plantId, card, HISTORY) };
    });
  });

export const deleteCustomer = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      return withTransaction(async (sql) => {
        const card = await cardOf(sql, member.plantId, data.id);
        const uses = await usesOf(sql, member.plantId, card, HISTORY);
        if (uses.length) throw new MesError(`אי אפשר למחוק את ${card.name}: יש לו ${usesText(uses)}. אפשר מיזוג אל לקוח אחר`);
        await sql`delete from customer_contacts where plant_id = ${member.plantId} and customer = ${card.name}`;
        // חתימה בוואטסאפ: הקישורים החיים של הלקוח מתבטלים איתו
        await sql`update wa_sign_links set revoked_at = now(), revoked_reason = 'הלקוח נמחק' where plant_id = ${member.plantId} and customer = ${card.name} and revoked_at is null`;
        // ברשימת המיילים: השורה האוטומטית של הכרטיס יוצאת; מה שמנהל קבע נשאר, בלי הקישור ללקוח
        await sql`delete from partners where plant_id = ${member.plantId} and customer_name = ${card.name} and decided_by = ${AUTO_PARTNER}`;
        await sql`update partners set customer_name = '' where plant_id = ${member.plantId} and customer_name = ${card.name}`;
        await sql`delete from customers where id = ${card.id} and plant_id = ${member.plantId}`;
        return card.name;
      });
    });
  });

export const mergeCustomer = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { fromId: str(o.fromId, 80), intoId: str(o.intoId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ from: string; into: string; moved: CustomerUse[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (data.fromId === data.intoId) throw new MesError("בוחרים לקוח אחר למיזוג");
      return withTransaction(async (sql) => {
        const plantId = member.plantId;
        const from = await cardOf(sql, plantId, data.fromId);
        const into = await cardOf(sql, plantId, data.intoId);
        const refs = await presentRefs(sql);
        const moved = await usesOf(sql, plantId, from, refs);
        const places = await sql<{ from_n: number; into_n: number }>`
          select count(*) filter (where customer_id = ${from.id})::int as from_n, count(*) filter (where customer_id = ${into.id})::int as into_n
          from customer_ship_locations where plant_id = ${plantId}
        `;
        const fromPlaces = Number(places[0]?.from_n ?? 0);
        const intoPlaces = Number(places[0]?.into_n ?? 0);
        if (fromPlaces + intoPlaces > MAX_SHIP_LOCATIONS) throw new MesError(`יחד יש להם ${fromPlaces + intoPlaces} מקומות אספקה, ובכרטיס עד ${MAX_SHIP_LOCATIONS}. קודם מוחקים מקומות מיותרים`);
        // ברשימת המיילים: אם ללקוח שנשאר כבר יש שורה, אנשי הקשר של השורה האוטומטית של הכפילות עוברים אליה והיא יוצאת
        const keeper = (await sql<{ id: string }>`select id from partners where plant_id = ${plantId} and customer_name = ${into.name} limit 1`)[0];
        if (keeper) {
          await sql`
            update partner_contacts set partner_id = ${keeper.id}
            where plant_id = ${plantId} and partner_id in (select id from partners where plant_id = ${plantId} and customer_name = ${from.name} and decided_by = ${AUTO_PARTNER})
          `;
          await sql`delete from partners where plant_id = ${plantId} and customer_name = ${from.name} and decided_by = ${AUTO_PARTNER}`;
        } else {
          await sql`update partners set name = ${into.name} where plant_id = ${plantId} and customer_name = ${from.name} and decided_by = ${AUTO_PARTNER}`;
        }
        // מקומות האספקה של הכפילות — אחרי אלה של הכרטיס שנשאר
        await sql`update customer_ship_locations set seq = seq + ${intoPlaces}, customer_id = ${into.id} where customer_id = ${from.id} and plant_id = ${plantId}`;
        for (const ref of refs.filter((r) => r.table !== "customer_ship_locations")) {
          if (ref.unique?.length) {
            // לשניהם שורה לאותו מפתח: נשארת של הכרטיס שנשאר
            const same = ref.unique.map((c) => `k.${c} = d.${c}`).join(" and ");
            await sql.query(
              `delete from ${ref.table} d where d.plant_id = $2 and d.${ref.column} = $3
                 and exists (select 1 from ${ref.table} k where k.plant_id = $2 and k.${ref.column} = $1 and ${same})`,
              [refValue(ref, into), plantId, refValue(ref, from)],
            );
          }
          await sql.query(`update ${ref.table} set ${ref.column} = $1 where plant_id = $2 and ${ref.column} = $3`, [refValue(ref, into), plantId, refValue(ref, from)]);
        }
        const fill = MERGE_FILL_TEXT.map((c) => `${c} = case when into_card.${c} = '' then from_card.${c} else into_card.${c} end`).join(", ");
        await sql.query(
          `update customers as into_card set ${fill},
             agent_user_id = coalesce(into_card.agent_user_id, from_card.agent_user_id),
             hash_agent_no = coalesce(into_card.hash_agent_no, from_card.hash_agent_no),
             foreign_customer = into_card.foreign_customer or from_card.foreign_customer
           from customers as from_card
           where into_card.id = $1 and from_card.id = $2 and into_card.plant_id = $3 and from_card.plant_id = $3`,
          [into.id, from.id, plantId],
        );
        await sql`delete from customers where id = ${from.id} and plant_id = ${plantId}`;
        return { from: from.name, into: into.name, moved };
      });
    });
  });
