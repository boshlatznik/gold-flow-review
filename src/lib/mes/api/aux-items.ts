/**
 * חומרי עזר (בעלים 2.11.2026, SH02): "זה מבלט בו משתמשים לביצוע העבודה ... ויהיו מקטים נוספים שאגדיר אותם כחומרי עזר שלא נכנסים לייצור
 * אלא רק מחוייבים עם האספקה".
 *
 * • הסימון על כרטיס הפריט (items.aux), ומועתק לשורת ההזמנה (orders.aux). שורה כזו נשארת בהזמנה עם המחיר, ולא מגיעה לפתיחה, לשחרור ולרצפה.
 * • attachAuxToNote: בהנפקת התעודה הראשונה של ההזמנה השורה נרשמת עליה (orders.aux_delivery_id), בתוך אותה טרנזקציה. שורה בלי מחיר מחכה למחיר.
 *   hashLinesFor מוסיף אותה לקובץ של אותו מסמך, ולכן החשבונית שאיש ה־IT לשעבר מפיק ממנו כוללת אותה. בתעודה המודפסת ובמלאי היא לא קיימת.
 * • ביטול התעודה (cancelDeliveriesCore) משחרר את השורה לתעודה הבאה.
 * • setItemAux: סימון על כרטיס קיים — בעלים ואדמיניסטרציה. השורות שעוד לא נפתחה להן פקע ולא חויבו הולכות אחריו.
 * • listAuxWaiting / chargeAuxNow: מה שעוד לא חויב, וחיוב בלי תעודה: מסמך לחשבשבת בלי הדפסה (סדרה A), כשאין אספקה שתישא אותו.
 *
 * לא עושה: לא כותב לחשבשבת (hash-sync.server), לא פותח פריט (items.ts, orders.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { tryBuildHashMove } from "@/lib/mes/hashavshevet";
import { wantHashSync } from "@/lib/mes/hash-sync-flag";
import { parseSpec } from "@/lib/mes/catalog";
import { auxJobNo, auxPrice, isAuxJobNo } from "@/lib/mes/rules/aux-item";
import { SIDE_B_MARK } from "@/lib/mes/rules/two-sided";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";
import { takeJobNos, takeShipNo } from "./numbering";

export type AuxCard = { id: string; itemCode: string; description: string; aux: boolean };

/**
 * כרטיס הפריט של מק״ט בשורה, בכל כתיב (אותם כללים כמו upsertItem), אחרי מיזוג — הפריט שנשאר. בלי מק״ט או בלי כרטיס: null.
 */
export async function itemCardFor(sql: Sql, plantId: string, code: string): Promise<AuxCard | null> {
  const typed = code.trim();
  if (!typed || typed === "—") return null;
  const key = typed.toLowerCase().replace(/[^a-z0-9א-ת]/g, "");
  if (!key) return null;
  const bare = key.replace(/^(?:im|pcx)/, "");
  const rows = await sql<{ id: string; item_code: string; description: string; aux: boolean; status: string; merged_into: string | null }>`
    select id, item_code, description, aux, status, merged_into from items
    where plant_id = ${plantId}
      and (lower(item_code) = ${typed.toLowerCase()} or code_key = ${key} or code_key = ${`im${bare}`} or code_key = ${`pcx${bare}`})
    order by (lower(item_code) = ${typed.toLowerCase()}) desc, (status <> 'merged') desc, item_code
    limit 1
  `;
  let row = rows[0];
  if (!row) return null;
  if (row.status === "merged" && row.merged_into) {
    const kept = (await sql<typeof rows extends (infer R)[] ? R : never>`
      select id, item_code, description, aux, status, merged_into from items where id = ${row.merged_into} and plant_id = ${plantId}
    `)[0];
    if (kept) row = kept;
  }
  return { id: row.id, itemCode: row.item_code, description: row.description, aux: Boolean(row.aux) };
}

/** מספר פנימי לשורת חומר עזר, בלי לתפוס מספר פקע: A2600022-1. המשך לשורות שכבר יש בהזמנה */
export async function nextAuxJobNo(sql: Sql, plantId: string, orderCode: string, already = 0): Promise<string> {
  const prefix = auxJobNo(orderCode, 0).replace(/0$/, "");
  const taken = await sql<{ job_no: string }>`select job_no from orders where plant_id = ${plantId} and job_no like ${`${prefix}%`}`;
  const top = taken.reduce((m, r) => Math.max(m, Number(r.job_no.slice(prefix.length)) || 0), 0);
  return auxJobNo(orderCode, top + already + 1);
}

/**
 * התעודה הראשונה של ההזמנה (בעלים 2.11: "ראשונה") נושאת את חומרי העזר של ההזמנה שעוד לא חויבו, בכמות שהוזמנה ובמחיר ההזמנה.
 * שורה בלי מחיר לא נרשמת: התעודה יוצאת, והשורה מחכה (listAuxWaiting) עד שיוקלד לה מחיר. נעילת השורות: שתי תעודות במקביל לא מחייבות פעמיים.
 * מחזיר טקסט ליומן התעודה.
 */
export async function attachAuxToNote(sql: Sql, plantId: string, deliveryId: string, customer: string): Promise<string[]> {
  const rows = await sql<{ id: string; item_code: string; qty_ordered: number; spec: string }>`
    select o.id, o.item_code, o.qty_ordered, o.spec from orders o
    where o.plant_id = ${plantId} and o.aux and o.aux_delivery_id is null and o.cancelled_at is null and o.archived_at is null
      and o.customer = ${customer} and coalesce(o.order_code, '') <> ''
      and o.order_code in (
        select oo.order_code from delivery_lines l join orders oo on oo.id = l.order_id
        where l.delivery_id = ${deliveryId} and oo.plant_id = ${plantId} and coalesce(oo.order_code, '') <> ''
      )
    for update of o
  `;
  const priced = rows.filter((r) => auxPrice(parseSpec(r.spec).unitPrice) > 0);
  if (!priced.length) return [];
  await sql`update orders set aux_delivery_id = ${deliveryId} where id in (select jsonb_array_elements_text(${JSON.stringify(priced.map((r) => r.id))}::jsonb))`;
  return priced.map((r) => `${r.item_code} × ${Number(r.qty_ordered).toLocaleString("he-IL")}`);
}

/**
 * שורה שחזרה למסך הפתיחה (הטיוטה שלה ירדה), והכרטיס שלה סומן בינתיים חומר עזר: הולכת אחרי הכרטיס, ולא עוברת שוב לייצור.
 * כמו setItemAux, שלא נוגע בשורה בזמן שיש לה פקע.
 */
export async function auxFollowCard(sql: Sql, plantId: string, orderIds: string[]): Promise<string[]> {
  if (!orderIds.length) return [];
  const rows = await sql<{ id: string; item_code: string }>`
    select o.id, o.item_code from orders o
    where o.plant_id = ${plantId} and o.id in (select jsonb_array_elements_text(${JSON.stringify(orderIds)}::jsonb))
      and not o.aux and coalesce(o.order_code, '') <> ''
      and not exists (select 1 from work_orders w where w.order_id = o.id and w.status <> 'cancelled')
      and not exists (select 1 from wo_parts p where p.order_id = o.id)
      and not exists (select 1 from delivery_lines d where d.order_id = o.id)
  `;
  const moved: string[] = [];
  for (const row of rows) {
    const card = await itemCardFor(sql, plantId, row.item_code);
    if (!card?.aux) continue;
    await sql`update orders set aux = true, item_code = ${card.itemCode} where id = ${row.id}`;
    moved.push(row.id);
  }
  return moved;
}

/** מה חומר עזר של התעודה — לחשבשבת בלבד. התעודה המודפסת והמלאי לא קוראים מכאן */
export type AuxOnNote = { deliveryId: string; orderCode: string; itemCode: string; description: string; qty: number; orderNo: string; spec: string; cardName: string };

export async function auxOnNotes(sql: Sql, plantId: string, deliveryIds: string[]): Promise<AuxOnNote[]> {
  if (!deliveryIds.length) return [];
  const rows = await sql<{ delivery_id: string; order_code: string | null; item_code: string; description: string; qty_ordered: number; order_no: string; spec: string; card_name: string | null }>`
    select o.aux_delivery_id as delivery_id, o.order_code, o.item_code, o.description, o.qty_ordered, o.order_no, o.spec,
           (select i.description from items i where i.plant_id = o.plant_id and i.item_code = o.item_code limit 1) as card_name
    from orders o
    where o.plant_id = ${plantId} and o.aux_delivery_id in (select jsonb_array_elements_text(${JSON.stringify(deliveryIds)}::jsonb))
    order by o.job_no
  `;
  return rows.map((r) => ({
    deliveryId: r.delivery_id,
    orderCode: r.order_code ?? "",
    itemCode: r.item_code,
    description: r.description,
    qty: Number(r.qty_ordered),
    orderNo: r.order_no ?? "",
    spec: r.spec,
    cardName: r.card_name ?? "",
  }));
}

/** הסימון על כרטיס קיים. שורות שעוד לא נפתחה להן פקע ולא חויבו הולכות אחריו; שורה מהמערכת הישנה (בלי הזמנה פנימית) לא */
export const setItemAux = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), aux: o.aux === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ lines: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      return withTransaction(async (sql) => {
        const item = (await sql<{ id: string; item_code: string; code_key: string; aux: boolean; status: string }>`
          select id, item_code, code_key, aux, status from items where id = ${data.id} and plant_id = ${member.plantId} for update
        `)[0];
        if (!item) throw new MesError("הפריט לא נמצא");
        if (item.status === "merged") throw new MesError("הפריט מוזג לפריט אחר — מסמנים את הפריט שנשאר");
        if (Boolean(item.aux) === data.aux) return { lines: 0 };
        await sql`update items set aux = ${data.aux}, updated_at = now() where id = ${item.id}`;
        await sql`
          insert into item_changes (id, plant_id, item_id, by_user, what)
          values (${crypto.randomUUID()}, ${member.plantId}, ${item.id}, ${member.displayName || ""}, ${data.aux ? "סומן חומר עזר: לא נכנס לייצור, מחויב עם האספקה" : "הוסר הסימון חומר עזר"})
        `;
        // אותם כתיבים ש־itemCardFor מקבל: הקידומות, הכתיב בלעדיהן, וכרטיסים שמוזגו לכרטיס הזה
        const merged = await sql<{ code_key: string }>`select code_key from items where plant_id = ${member.plantId} and merged_into = ${item.id}`;
        const keys = [...new Set([item.code_key, ...merged.map((m) => m.code_key)].flatMap((key) => {
          const bare = key.replace(/^(?:im|pcx)/, "");
          return [key, bare, `im${bare}`, `pcx${bare}`];
        }))];
        const found = await sql<{ id: string; job_no: string; item_code: string }>`
          select o.id, o.job_no, o.item_code from orders o
          where o.plant_id = ${member.plantId} and coalesce(o.order_code, '') <> '' and o.aux_delivery_id is null and o.aux <> ${data.aux}
            and regexp_replace(lower(o.item_code), '[^a-z0-9א-ת]', '', 'g') in (select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))
            and not exists (select 1 from work_orders w where w.order_id = o.id and w.status <> 'cancelled')
            and not exists (select 1 from wo_parts p where p.order_id = o.id)
            and not exists (select 1 from delivery_lines d where d.order_id = o.id)
          for update of o
        `;
        // כתיב שיש לו כרטיס נפרד הולך אחרי הכרטיס שלו
        const lines: typeof found = [];
        for (const line of found) {
          if ((await itemCardFor(sql, member.plantId, line.item_code))?.id === item.id) lines.push(line);
        }
        // חוזרת לייצור: צריכה מספר פקע אמיתי
        const needNumber = data.aux ? [] : lines.filter((l) => isAuxJobNo(l.job_no));
        const numbers = needNumber.length ? (await takeJobNos(sql, member.plantId, needNumber.length)).map(String) : [];
        for (const line of lines) {
          const at = needNumber.indexOf(line);
          // חומר עזר בכתיב של הכרטיס: כך נפתח פריט אחד בחשבשבת
          await sql`update orders set aux = ${data.aux}, job_no = ${at >= 0 ? numbers[at]! : line.job_no}, item_code = case when ${data.aux} then ${item.item_code} else item_code end where id = ${line.id}`;
        }
        return { lines: lines.length };
      });
    });
  });

export type AuxWaiting = {
  id: string;
  orderCode: string;
  orderNo: string;
  customer: string;
  itemCode: string;
  description: string;
  qty: number;
  unitPrice: string;
  createdAt: string;
  /** שורות ייצור בהזמנה שעוד לא סופקו במלואן: אפשר לחכות לתעודה. 0 — לא תצא תעודה שתישא את השורה */
  openLines: number;
};

/** שורות חומר עזר שעוד לא חויבו. openLines = 0: אין אספקה שתישא אותן — חיוב בלי תעודה */
export const listAuxWaiting = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<AuxWaiting[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const rows = await sql<{ id: string; order_code: string; order_no: string; customer: string; item_code: string; description: string; qty_ordered: number; spec: string; created_at: string; open_lines: number }>`
        select o.id, o.order_code, o.order_no, o.customer, o.item_code, o.description, o.qty_ordered, o.spec, o.created_at::text as created_at,
               (select count(*)::int from orders p
                 where p.plant_id = o.plant_id and p.order_code = o.order_code and not p.aux and p.cancelled_at is null and p.archived_at is null
                   and p.item_code not like ${"%" + SIDE_B_MARK}
                   and coalesce((select sum(m.qty) from delivery_stock_moves m where m.order_id = p.id), 0) < p.qty_ordered) as open_lines
        from orders o
        where o.plant_id = ${member.plantId} and o.aux and o.aux_delivery_id is null and o.cancelled_at is null and o.archived_at is null
          and coalesce(o.order_code, '') <> ''
        order by o.created_at
        limit 300
      `;
      return rows.map((r) => {
        let unitPrice = "";
        try {
          unitPrice = String((JSON.parse(r.spec || "{}") as { unitPrice?: unknown }).unitPrice ?? "");
        } catch {
          unitPrice = "";
        }
        return { id: r.id, orderCode: r.order_code, orderNo: r.order_no ?? "", customer: r.customer, itemCode: r.item_code, description: r.description, qty: Number(r.qty_ordered), unitPrice, createdAt: r.created_at, openLines: Number(r.open_lines) };
      });
    });
  });

/**
 * חיוב בלי תעודה: לכל הזמנה מסמך אחד לחשבשבת (סדרה A), מיד "הונפק" ובלי הדפסה. נכנס לאותו תור של התעודות (hash-export, hash-sync).
 * כל שורה נרשמת עם update … where aux_delivery_id is null: שורה שתעודה תפסה בינתיים לא מחויבת פעמיים.
 */
export const chargeAuxNow = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const list = obj(input).ids;
    return { ids: [...new Set((Array.isArray(list) ? list : []).map((x) => str(x, 80)).filter(Boolean))].slice(0, 100) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ docs: string[]; lines: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (!data.ids.length) throw new MesError("לא נבחרו שורות לחיוב");
      const { hashLinesFor } = await import("./delivery");
      const { logDeliveryEvent } = await import("./delivery-desk");
      const done = await withTransaction(async (sql) => {
        const rows = await sql<{ id: string; order_code: string; customer: string; item_code: string; qty_ordered: number; spec: string }>`
          select id, order_code, customer, item_code, qty_ordered, spec from orders
          where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(data.ids)}::jsonb))
            and aux and aux_delivery_id is null and cancelled_at is null and coalesce(order_code, '') <> ''
          order by order_code, job_no
          for update
        `;
        if (!rows.length) throw new MesError("השורות כבר חויבו או בוטלו");
        const noPrice = rows.filter((r) => !(auxPrice(parseSpec(r.spec).unitPrice) > 0));
        if (noPrice.length) throw new MesError(`${noPrice.map((r) => r.item_code).join(", ")} בלי מחיר: קודם מקלידים מחיר בחלון ההזמנה`);
        const byOrder = new Map<string, typeof rows>();
        for (const r of rows) byOrder.set(r.order_code, [...(byOrder.get(r.order_code) ?? []), r]);
        const docs: string[] = [];
        for (const [, lines] of byOrder) {
          const id = crypto.randomUUID();
          const docNo = await takeShipNo(sql, member.plantId, "A");
          const customer = lines[0]!.customer;
          await sql`
            insert into deliveries (id, plant_id, doc_no, customer, status, kind, issued_at, issued_by_name, created_by, created_by_name)
            values (${id}, ${member.plantId}, ${docNo}, ${customer}, 'issued', 'charge', now(), ${member.displayName}, ${member.userId}, ${member.displayName})
          `;
          await sql`update orders set aux_delivery_id = ${id} where id in (select jsonb_array_elements_text(${JSON.stringify(lines.map((l) => l.id))}::jsonb)) and aux_delivery_id is null`;
          const hash = tryBuildHashMove(await hashLinesFor(sql, member.plantId, id), new Date().toISOString()) ?? { doc: "", prm: "" };
          await sql`update deliveries set hash_doc = ${hash.doc}, hash_prm = ${hash.prm} where id = ${id}`;
          await logDeliveryEvent(member.plantId, id, "issue", `חיוב חומר עזר בלי תעודה: ${lines.map((l) => `${l.item_code} × ${Number(l.qty_ordered).toLocaleString("he-IL")}`).join(", ")} · קובץ חשבשבת נבנה`, member.displayName, sql);
          docs.push(docNo);
        }
        return { docs, lines: rows.length };
      });
      await wantHashSync(member.plantId);
      return done;
    });
  });
