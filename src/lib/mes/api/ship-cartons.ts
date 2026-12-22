/**
 * סריקת קרטונים בלי שלט משטח (בעלים 16.11.2026: "אני רוצה לסרוק ארגזים ללא שילוט משטח לתעודת משלוח, מצב זה יסרוק את כל הקרטונים לתעודה אחת.
 * המחסנאי יכנס לסריקת משטחים ויסרוק קרטונים").
 * • סורקים את ה־QR של תווית המיכל (הקוד שלנו, BX…). כל קרטון פעם אחת: ship_scan_boxes.box_id ייחודי, וקרטון שיצא בתעודה רשום ב־delivery_boxes.
 * • הקרטון נלקח ממשטח שכבר בממתין למשלוח (בעלים: "לוקחים כמות מתוך משטח קיים - זה מוריד את הכמות במשטח"). המשטח יורד רק בהנפקה (cutCartons ב־ship-scan).
 * • טיוטת קרטונים אחת למחסנאי, ללקוח אחד, לכל ההזמנות שלו (בעלים: "תעודה אחת לכולן"). קרטון של לקוח אחר נדחה עד שהטיוטה מונפקת או מבוטלת.
 * • ההנפקה, הביטול וההסרה מהמשרד — אותם מסלולים של טיוטת משטחים (confirmScanDraft, cancelScanDraft, removeDraftItem).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { parseSpec } from "@/lib/mes/catalog";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { customerLang } from "@/lib/mes/rules/doc-lang";
import { motherNo } from "@/lib/mes/rules/pallet-merge";
import { parseBoxCode, pickPallet } from "@/lib/mes/rules/ship-cartons";
import { MesError, obj, requireMember, settle, str, type Member, type Result } from "./core";
import { stockByOrder } from "./stock";
import { cardOf, loadDraft, loadDrafts, orderPlace, palletName, requireScanner, SENT_LOCKED, syncDraftDoc, type ScanDraft } from "./ship-scan";

export type CartonReply = { draft: ScanDraft; drafts: ScanDraft[]; text: string };

type BoxDb = { id: string; code: string; qty: number; work_order_id: string; box_no: number; box_count: number; wo_no: string; order_id: string; customer: string; spec: string; active_center: string | null };

const NOT_OURS = "זה לא הקוד של תווית המיכל שלנו. סורקים את ה־QR של התווית (קוד BX…), לא את הברקוד של הלקוח";

async function boxOf(sql: Sql, plantId: string, code: string): Promise<BoxDb | undefined> {
  return (
    await sql<BoxDb>`
      select b.id, b.code, b.qty, b.work_order_id, b.box_no, b.box_count, w.wo_no, w.order_id, o.customer, o.spec,
             (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as active_center
      from box_labels b join work_orders w on w.id = b.work_order_id join orders o on o.id = w.order_id
      where b.plant_id = ${plantId} and b.code = ${code}
    `
  )[0];
}

/** המשטח שממנו לוקחים את הקרטון, או למה אי אפשר */
async function palletFor(sql: Sql, member: Member, box: BoxDb): Promise<{ woId: string; woNo: string } | string> {
  const rooms = await sql<{ id: string; wo_no: string; content: number; in_drafts: number; own_label: boolean; from_job: boolean; came_back: boolean }>`
    select w.id, w.wo_no, (w.qty + coalesce(w.boxed_here, 0))::int as content,
           coalesce((select sum(sb.qty) from ship_scan_boxes sb where sb.wo_id = w.id), 0)::int as in_drafts,
           (w.id = ${box.work_order_id}) as own_label,
           exists (select 1 from pallets p where p.dest_wo_id = w.id and p.source_wo_id = ${box.work_order_id}) as from_job,
           exists (select 1 from delivery_boxes db join deliveries d on d.id = db.delivery_id where db.box_id = ${box.id} and db.wo_id = w.id and d.status = 'cancelled') as came_back
    from work_orders w
    where w.plant_id = ${member.plantId} and w.order_id = ${box.order_id} and w.status = 'released' and w.sheet_ups = 0
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
      and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
      and not exists (select 1 from ship_scan_pallets sp where sp.wo_id = w.id)
      -- מחסן סופרמרקט: קרטונים נלקחים רק ממשטח שעוד לא נאסף למשיכה (משטח שנאסף יוצא שלם), אחרת אותה כמות נספרת פעמיים
      and not exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where cl.plant_id = ${member.plantId} and c.plant_id = ${member.plantId} and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids))))
    order by w.created_at, w.wo_no
  `;
  // קרטון שחזר מתעודה מבוטלת: מהחלק שנחתך בשבילו
  const pick = pickPallet(
    rooms.map((r) => ({ woId: r.id, woNo: r.wo_no, content: Number(r.content), inDrafts: Number(r.in_drafts), ownLabel: r.came_back || r.own_label, fromJob: r.from_job })),
    Number(box.qty),
  );
  if (pick) return { woId: pick.woId, woNo: pick.woNo };
  const job = `פקע ${motherNo(box.wo_no)}`;
  const whole = (await sql<{ user_name: string; wo_no: string }>`
    select s.user_name, w.wo_no from ship_scan_pallets sp join ship_scans s on s.id = sp.scan_id join work_orders w on w.id = sp.wo_id
    where w.order_id = ${box.order_id} and w.plant_id = ${member.plantId} limit 1
  `)[0];
  if (whole) return `${palletName(whole.wo_no)} של הקרטון נסרק שלם בטיוטה של ${whole.user_name || "מחסנאי אחר"}`;
  if (!rooms.length) {
    const at = box.active_center && box.active_center !== "ship" ? member.stageNames.find((s) => s.id === box.active_center)?.name ?? box.active_center : "";
    return at ? `הקרטון עוד לא בממתין למשלוח: ${job} ב${at}` : `ל${job} אין משטח בממתין למשלוח`;
  }
  return `במשטחים של ${job} שבממתין למשלוח לא נשאר מקום לקרטון הזה (${Number(box.qty).toLocaleString("he-IL")} יח׳). בדקו את הקרטונים שכבר נסרקו`;
}

/** קרטון לטיוטת הקרטונים של המחסנאי */
export const scanCarton = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ code: str(obj(input).code, 400) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<CartonReply>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      requireScanner(member);
      return scanCartonCore(member, data);
    });
  });

/** the same scan for the one app's queue (/api/app/action, docs/specs/one-app-bridge.md §5.3) */
export async function scanCartonCore(member: Member, data: { code: string }): Promise<CartonReply> {
  if (member.partnerId) throw new MesError("סריקת קרטונים היא במחסן של המפעל. אצל ספק סורקים משטחים");
  const code = parseBoxCode(data.code);
  if (!code) throw new MesError(NOT_OURS);
  const sql = await getSql();
  const box = await boxOf(sql, member.plantId, code);
  if (!box) throw new MesError("הקרטון לא נמצא במערכת");
  const name = `קרטון ${box.box_no}/${box.box_count} של פקע ${motherNo(box.wo_no)}`;
  const held = (await sql<{ user_id: string; user_name: string }>`
    select s.user_id, s.user_name from ship_scan_boxes sb join ship_scans s on s.id = sb.scan_id where sb.box_id = ${box.id} and sb.plant_id = ${member.plantId} and s.plant_id = ${member.plantId}
  `)[0];
  if (held) throw new MesError(held.user_id === member.userId ? `${name} כבר נסרק` : `${name} בטיוטה של ${held.user_name || "מחסנאי אחר"}`);
  const shipped = (await sql<{ doc_no: string }>`
    select d.doc_no from delivery_boxes db join deliveries d on d.id = db.delivery_id where db.box_id = ${box.id} and db.plant_id = ${member.plantId} and d.plant_id = ${member.plantId} and d.status <> 'cancelled' order by d.created_at desc limit 1
  `)[0];
  if (shipped) throw new MesError(`${name} יצא בתעודה ${docLabel(shipped.doc_no)}`);
  const open = (await sql<{ id: string; customer: string; sent: boolean }>`
    select id, customer, sent_at is not null as sent from ship_scans where plant_id = ${member.plantId} and user_id = ${member.userId} and mode = 'cartons' order by created_at limit 1
  `)[0];
  if (open && open.customer !== box.customer) throw new MesError(`${name} של ${box.customer}, והטיוטה של ${open.customer}. תעודה אחת היא ללקוח אחד: מנפיקים או מבטלים אותה קודם`);
  if (open?.sent) throw new MesError(SENT_LOCKED);
  const pallet = await palletFor(sql, member, box);
  if (typeof pallet === "string") throw new MesError(pallet);
  // הכמות של ההזמנה שעוד לא יצאה, פחות משטחים וקרטונים שכבר בטיוטות
  const stock = await stockByOrder(member.plantId, [box.order_id], sql);
  const inDrafts = (await sql<{ q: number }>`
    select (coalesce((select sum(w.qty + coalesce(w.boxed_here, 0)) from ship_scan_pallets sp join work_orders w on w.id = sp.wo_id where w.order_id = ${box.order_id} and sp.plant_id = ${member.plantId} and w.plant_id = ${member.plantId}), 0)
          + coalesce((select sum(sb.qty) from ship_scan_boxes sb join work_orders w on w.id = sb.wo_id where w.order_id = ${box.order_id} and sb.plant_id = ${member.plantId} and w.plant_id = ${member.plantId}), 0))::int as q
  `)[0];
  if ((stock.get(box.order_id)?.limit ?? 0) - Number(inDrafts?.q ?? 0) < Number(box.qty)) throw new MesError(`${name}: הכמות של ההזמנה כבר יצאה בתעודה`);
  // מחסן סופרמרקט: יש משיכה פתוחה עם כמות שעוד לא נאספה — הקרטונים נסרקים רק עד היתרה שלה: כמות המשיכה פחות מה שנאסף (משטחים ותתי־פקעות) פחות קרטונים שכבר בטיוטות.
  // אין משיכה כזו (LOGIX-PARTIAL, הבעלים 30.11: "גם מתוך מלאי סופרמרקט, גם למחסנאים"): הקרטון מתקבל, ובהנפקה המחסנאי מושך בעצמו (addCutToCalloff → pullForScan).
  // מעבר לכמות ההזמנה עוצרת הבדיקה שלמעלה, כמו לכל הזמנה
  if ((await sql<{ supply_mode: string }>`select supply_mode from orders where id = ${box.order_id} and plant_id = ${member.plantId}`)[0]?.supply_mode === "stock") {
    const { room, open, overshoot } = await (await import("@/lib/mes/stock-calloff.server")).openCalloffRoom(sql, member.plantId, box.order_id);
    if (open > 0 && room <= 0) throw new MesError(`${name}: הזמנת סופרמרקט. אין משיכה פתוחה עם יתרה (יתרה 0). יוצרים משיכה במסך מחסן סופרמרקט`);
    // עיגול לקרטון: קרטון אחד גדול מהיתרה מותר, אבל לא מעבר למה שנשאר מהכמות שהוזמנה בהזמנה
    if (open > 0 && Number(box.qty) - room > overshoot) throw new MesError(`${name}: הזמנת סופרמרקט. הקרטון (${Number(box.qty).toLocaleString("he-IL")} יח׳) גדול מהיתרה (${room.toLocaleString("he-IL")}) ומה שנשאר מהכמות שהוזמנה בהזמנה`);
  }
  let scanId = open?.id ?? "";
  if (!scanId) {
    const card = await cardOf(sql, member.plantId, box.customer);
    const place = orderPlace(parseSpec(box.spec), card);
    const lang = customerLang({ docLang: card?.doc_lang, foreign: card?.foreign_customer });
    const key = `cartons|${box.customer}`;
    await sql`
      insert into ship_scans (id, plant_id, user_id, user_name, customer, place_key, place_label, lang, order_key, partner_id, mode)
      values (${crypto.randomUUID()}, ${member.plantId}, ${member.userId}, ${member.displayName}, ${box.customer}, ${place.key}, ${place.label}, ${lang}, ${key}, '', 'cartons')
      on conflict (plant_id, user_id, order_key) do nothing
    `;
    scanId = (await sql<{ id: string }>`select id from ship_scans where plant_id = ${member.plantId} and user_id = ${member.userId} and order_key = ${key}`)[0]!.id;
  }
  // box_id ייחודי: שני מחסנאים שסורקים את אותו קרטון באותו רגע — רק אחד מצליח
  const took = await sql<{ box_id: string }>`
    insert into ship_scan_boxes (box_id, scan_id, plant_id, wo_id, qty) values (${box.id}, ${scanId}, ${member.plantId}, ${pallet.woId}, ${box.qty})
    on conflict (box_id) do nothing returning box_id
  `;
  if (!took[0]) throw new MesError(`${name} נתפס עכשיו בטיוטה אחרת`);
  await syncDraftDoc(member, scanId);
  const draft = await loadDraft(sql, member, scanId);
  if (!draft) throw new MesError("הטיוטה נסגרה עכשיו במשרד: הקרטון לא נכנס לתעודה. סרקו אותו שוב");
  return { draft, drafts: await loadDrafts(sql, member), text: `${name} · ${Number(box.qty).toLocaleString("he-IL")} יח׳ · מ${palletName(pallet.woNo)}` };
}

/** הוצאת קרטון מהטיוטה: הוא נשאר על המשטח */
export const removeScanCarton = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ boxId: str(obj(input).boxId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ScanDraft[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      requireScanner(member);
      const sql = await getSql();
      const sent = (await sql<{ id: string }>`
        select s.id from ship_scan_boxes b join ship_scans s on s.id = b.scan_id
        where b.box_id = ${data.boxId} and s.plant_id = ${member.plantId} and s.user_id = ${member.userId} and s.sent_at is not null
      `)[0];
      if (sent) throw new MesError(SENT_LOCKED);
      const gone = await sql<{ scan_id: string }>`
        delete from ship_scan_boxes where box_id = ${data.boxId}
          and scan_id in (select id from ship_scans where plant_id = ${member.plantId} and user_id = ${member.userId} and sent_at is null)
        returning scan_id
      `;
      if (gone[0]) await syncDraftDoc(member, gone[0].scan_id);
      return loadDrafts(sql, member);
    });
  });
