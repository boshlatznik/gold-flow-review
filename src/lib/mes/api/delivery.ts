/**
 * תעודות משלוח, חשבשבת ותעודה חתומה.
 *
 * • listShipCandidates: מה מוכן למשלוח: פקעות בשלב 'ממתין למשלוח' או שהסתיימו, פחות מה שכבר נכנס לתעודות.
 * • createDelivery: תעודה ללקוח אחד. שורות של אותה הזמנה מסוכמות לפני בדיקת המלאי, כדי שלא יישלח יותר ממה שיש.
 * • issueDelivery: הנפקה — כאן הכמות יוצאת מהמחסן (תנועות 'issue'), ונבנה קובץ חשבשבת (IMOVEIN). נכשל = נשאר טיוטה.
 * • cancelDelivery: ביטול. טיוטה — בלי סיבה ובלי תנועה (לא יצא כלום מהמחסן). מונפקת שעוד לא נחתמה — עם סיבה,
 *   והכמות חוזרת למחסן דרך תנועות 'return' ביומן המלאי (ראו delivery-desk.ts).
 *
 * טיוטה היא לא פעולה: לא מעדכנת כמות ולא נרשמת ביומן, ונשארת טיוטה עד שמבטלים אותה או מנפיקים אותה.
 * מלאי: כל שורה בתעודה שהונפקה כותבת תנועת 'issue' ב־delivery_stock_moves. הזמינות במחסן להזמנה = מה שמוכן פחות
 * סכום התנועות שלה. כל פעולה (הנפקה, ביטול, משלוח) כותבת שורה ב־delivery_events (מי, מתי, מה).
 * • attachPod / confirmShipped: קליטת התעודה החתומה וסימון 'נשלחה'.
 * • closeShippedJobs: כשכל הכמות שהגיעה למחסן נשלחה, הפקע נסגרת ונרשמת תנועת 'shipped' (שאינה ניתנת לביטול).
 *
 * לא עושה: לא מחשב מלאי בעצמו (stock.ts), ולא מטפל בחיפוש, ייצוא וביטול מרובה (delivery-desk.ts).
 */
import { podUrl, viewUrl } from "@/lib/mes/files/view-url";
import { shipBucket } from "@/lib/mes/rules/supply-mode";
import { canUndoDelivery } from "@/lib/mes/rules/roles";
import { attachAuxToNote, auxOnNotes } from "./aux-items";
import { auxPrice } from "@/lib/mes/rules/aux-item";
import { deliveryMethodOf, type DeliveryMethod } from "@/lib/mes/rules/delivery-method";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { motherNo } from "@/lib/mes/rules/pallet-merge";
import { cleanNoteHide, hashFooterShown, noteFooter, notePalletsOfScan, originCountry, packingLineText, packingLineViews, type NoteHideKey } from "@/lib/mes/rules/packing-list";
import { buildHashMove, EXPORT_FIELDS, palletsInName, tryBuildHashMove, hashDieKey, hashDocNumber, hashOrderRef, internalOrderNo, type HashLine } from "@/lib/mes/hashavshevet";
import { guardNote, hashItemCode, internalOrderOn, NAME_CUT } from "@/lib/mes/rules/hash-guard";
import { hashCardMark } from "@/lib/mes/rules/order-hash-checks";
import { orderCurrency } from "@/lib/mes/rules/order-currency";
import { newSignCode, readSignCode } from "@/lib/mes/rules/sign-code";
import { parseSpec, type OrderSpec } from "@/lib/mes/catalog";
import { type Member, MesError, num, obj, requireManager, requireMember, settle, str, requireRole } from "./core";
import type { Result } from "./core";
import type { ConfirmReply, DraftPallet } from "./ship-scan";
import { takeShipNo } from "./numbering";
import { readyQtyOf, stockByOrder } from "./stock";
import type { JobForOutput } from "@/lib/mes/job-output.server";
import { captureSnap, writeMovement } from "./movements";
import { cancelDeliveriesCore, logDeliveryEvent, todayInIsrael } from "./delivery-desk";
import { wantHashSync } from "@/lib/mes/hash-sync-flag";
import { docDateProblem, docLabel } from "@/lib/mes/rules/delivery-status";
import { jobPerCarton } from "@/lib/mes/rules/carton-count";
import { lateRemainders } from "@/lib/mes/rules/pallet-reopen";
import { addShipPlace } from "./customer-sites";
import { partnerNotePrinter } from "@/lib/mes/partner-printer";
import { SHIP_TO_EVENT } from "@/lib/mes/rules/ship-to-edit";
import type { AutoMailOutcome } from "@/lib/mes/rules/note-mail";
import { noPrice } from "@/lib/mes/rules/price-missing";
import { clean, isNoItemCode } from "@/lib/mes/rules/hash-limits";
import { nameWithPallets, prepareNote } from "@/lib/mes/rules/hash-fit";
import { hashLineDetails } from "@/lib/mes/rules/order-hash";
import { addressOneLine, cleanAddress, cleanPalletNo, foreignCardProblem, INCOTERMS, lineAfterEdit, linkedPalletCounts, noteLineDetails, packedLine, packTotals, shipSeries, type DeliveryLang, type PalletRow } from "@/lib/mes/rules/delivery-pack";

/** משקל קרטון יכול להיות 12.5 ק״ג — לא דרך num (שמעגל למספר שלם) */
function kgOf(raw: unknown): number {
  const kg = Number(raw);
  return Number.isFinite(kg) && kg > 0 ? Math.round(kg * 1000) / 1000 : 0;
}

export type ShipCandidate = {
  /** סוג אספקה: mto = לפי הזמנה, stock = מחסן סופרמרקט (rules/supply-mode.ts) */
  supplyMode: string;
  /** סופרמרקט (0304): ייצור למלאי בלי הזמנה. בתור רק עם משיכה פתוחה (מספר ההזמנה במשיכה) */
  stockBuild?: boolean;
  /** באיזו קבוצה: noted = הופקה, ready = לא הופקה, both = שתיהן, stock = מחסן סופרמרקט (לא מוצגת ברשימה) */
  bucket: string;
  /** כמה תעודות מונפקות פתוחות (לא נחתמו) יש להזמנה */
  issuedNotes: number;
  /** התעודה הפתוחה האחרונה היא טיוטה בלבד */
  draftOnly: boolean;
  /** משיכה פתוחה על ההזמנה (סופרמרקט): תג "משיכה · <אסמכתה>" בשורה (§10) */
  calloff: boolean;
  calloffRef: string;
  /** משטחים פנויים בממתין למשלוח לבחירה בתעודה (LOGIX-PARTIAL): גם של הסופרמרקט שעוד לא נמשכו. שורת סופרמרקט נבחרת דרכם */
  freePallets: number;
  id: string;
  jobNo: string;
  orderNo: string;
  orderCode: string;
  customer: string;
  itemCode: string;
  description: string;
  details: string;
  /** במחסן: מה שהגיע למשלוח פחות מה שיצא */
  qty: number;
  /** כמה אפשר להנפיק: במחסן, ועוד מה שפקע ישנה מחזיקה בתחנות (stock.ts). הדיווח שם מאחר, אז שורה עם 0 במחסן עדיין נשארת */
  limit: number;
  ordered: number;
  /** כמות נותר: מה שעוד לא יצא ללקוח בתעודות (הוזמן פחות מה שכבר יצא) */
  remaining: number;
  /** משטחים שהגיעו למחסן (לתחנת המשלוח) לפקעות של ההזמנה, וכמה יחידות בהם */
  pallets: number;
  palletQty: number;
  /** מהם, משטחים שעוד לא יצאו (בעלים 18.11: "צריך להציג כמות משטחים נותרת בנוסף"): לא בתעודה שהונפקה ולא נסגרו, וכמה יחידות בהם */
  palletsLeft: number;
  palletsLeftQty: number;
  /** יח׳ בקרטון של הפקע: מתוויות המיכל האחרונות, אחרת מהאריזה. 0 = לא ידוע */
  perCarton: number;
  shipAddress: string;
  shipNote: string;
  /** תאריך האספקה המעודכן, והמקורי מהפתיחה; dueWaiting = "ממתין ללא תאריך" */
  dueDate: string;
  dueWaiting: boolean;
  originalDueDate: string;
  deliveryId: string;
  docNo: string;
  deliveryStatus: string;
  /** איסוף עצמי (rules/delivery-method): נשאר בתור, עם תג "ממתינות לאיסוף", ולא נכנס לסידור המשאיות */
  deliveryMethod: DeliveryMethod;
  /** אין מחיר לשורה (rules/price-missing): תיצא לחשבשבת ב־0 אלא אם יש מחיר בהזמנה בחשבשבת (CTO 24.11) */
  noPrice: boolean;
};

export type DeliveryLine = {
  itemCode: string;
  description: string;
  details: string;
  qty: number;
  orderNo: string;
  orderCode: string;
  jobNo: string;
  spec: OrderSpec;
  /** האריזה של השורה: משטחים, יח׳ בקרטון, קרטונים ו"102*320 + 1*230" (\n בין שורות פירוט של משטחים). packByLine false = תעודה מלפני 2.11, שנשארת כמו שהייתה */
  pallets: number;
  perCarton: number;
  cartons: number;
  packSplit: string;
  packByLine: boolean;
  orderId: string;
  /** על איזה משטח השורה ("1", "1-3"). "" = לא נרשם, ומודפס מספר המשטחים */
  palletNo: string;
  cartonKg: number;
  /**
   * המשטחים הפיזיים של השורה, כמו שנסרקו (delivery_pallets), עם הכמות והקרטונים של כל אחד. ריק כשאין פירוט שאפשר לסמוך עליו: תעודה מלפני 2.11, קרטונים בלי משטח,
   * או משטחים שלא מסתכמים לכמות השורה ולמספר המשטחים שלה. ה־Packing List מדפיס מהם "pallet #1 25*2000  pallet #2 25*2000" (בעלים 24.11)
   */
  palletRows: PalletRow[];
};

/** מזהה התעודה לפי הקוד שנסרק (routes/n.$code.tsx), רק בתוך המפעל של מי שמחובר. "" אם לא נמצאה */
export const noteBySignCode = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ code: str(obj(input).code, 200) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string>> => {
    return settle(async () => {
      // ספק: רק תעודה שיצאה אצלו, ונפתחת אצלו החתימה ("supplier:<id>" → /supplier-sign). אחר — "" (דף כללי)
      const member = await requireMember(context.userId, { partner: true });
      const code = readSignCode(data.code);
      if (!code) return "";
      const sql = await getSql();
      if (member.partnerId) {
        const own = await sql<{ id: string }>`select id from deliveries where sign_code = ${code} and plant_id = ${member.plantId} and partner_id = ${member.partnerId}`;
        return own[0] ? `supplier:${own[0].id}` : "";
      }
      const rows = await sql<{ id: string }>`select id from deliveries where sign_code = ${code} and plant_id = ${member.plantId}`;
      return rows[0]?.id ?? "";
    });
  });

export type DeliveryDoc = {
  /** the plant's identity, only on a public note (sign-link publicNote): a page with no session has no bootstrap profile */
  plant?: import("@/lib/mes/rules/plant-profile").PlantDocProfile;
  id: string;
  docNo: string;
  customer: string;
  /** the Ship To the note prints (print_ship_to when the truck goes elsewhere, else ship_address) */
  shipAddress: string;
  /** where the truck goes (ship_address); equals shipAddress unless a route change split them (0367) */
  routeAddress?: string;
  shipNote: string;
  status: string;
  createdAt: string;
  lines: DeliveryLine[];
  hashDoc: string;
  hashPrm: string;
  /** המפעל עובד עם חשבשבת (plantUsesHash). false — מסך התעודה לא מציג שום דבר של חשבשבת */
  hashOn: boolean;
  /** מה עוצר את התעודה לפני השליחה לחשבשבת (rules/hash-guard: שורה בלי מק״ט, תיאור מעל 100 תווים, כרטיס פריט שממתין) ומצב הקליטה */
  hashGuard: string;
  hashStatus: string;
  hashError: string;
  /** לפני השליחה לחשבשבת (טיוטה, או תעודה שעוד לא נשלחה): מה ייעצר ומה יתוקן בדרך. null — כבר נשלחה, או שאינה נשלחת */
  hashPreview: HashPreview | null;
  phone: string;
  taxId: string;
  city: string;
  customerNo: string;
  contact: string;
  /** מקום האספקה: שעות קבלה / תיאום מראש / עם תעודה של הלקוח */
  shipInfo: string;
  /** איסוף עצמי (migration 0297): הועתק מההזמנה בהפקה; נשאר נכון גם אם ההזמנה נערכת אחר כך */
  deliveryMethod: DeliveryMethod;
  /** הקוד שב־QR בתחתית התעודה. "" בתעודה מלפני 4.11 ובטיוטה */
  signCode: string;
  /** נחתמה בטלפון של המשאית: מי, מתי ואיפה */
  podGaps: { item: string; sent: number; received: number; reason: string }[];
  podPhotos: { url: string; kind: string; at: string }[];
  podPhone: { signer: string; at: string; lat: number | null; lng: number | null; accuracy: number | null; typed: boolean; byLink: boolean; /** נחתמה בוואטסאפ (wa-sign): "וואטסאפ ללקוח · •••• 1234" */ whatsapp: string; /** נחתמה בטלפון של מנהל המחסן (api/sign-many), ומי החזיק אותו */ warehouse: string } | null;
  /** POD-UNDO: מנהל יכול להחזיר ל"הונפקה" תעודה שסומנה "נמסרה" בלי חתימה (manual ביד, hash לפי חשבשבת) או שצילום הנייר שלה אושר (paper). ריק = אין כפתור */
  podUndo: "" | "manual" | "hash" | "paper";
  /** מותר לו להחזיר ל"הונפקה" (ביטול קבלה): בעלים ומנהל אדמיניסטרטיבי (rules/roles.ts canUndoDelivery) */
  canUndo: boolean;
  podName: string;
  podMime: string;
  /** כתובת לתצוגה של התעודה החתומה / החתימה ("" אין). Blob — כתובת קצרה; base64 ישן — data URL (מפרט 04) */
  podUrl: string;
  cancelledAt: string;
  cancelledBy: string;
  cancelReason: string;
  /** כבר הודפסה פעם (מקור יצא). הדפסה חוזרת מסומנת "העתק" בלבד */
  printed: boolean;
  /** הכתובת שונתה אחרי ההנפקה (rules/ship-to-edit.ts): המקור שאחרי השינוי מסומן "מקור מתוקן" */
  reissued: boolean;
  /** הונפקה פעם (גם אם בוטלה אחר כך). טיוטה שבוטלה לפני הנפקה — false: מודפסת "טיוטה", לא "מקור" (בעלים 16.11) */
  wasIssued: boolean;
  /** תאריך המסמך (YYYY-MM-DD). ברירת מחדל היום; אפשר להקדים לחודש הקודם */
  docDate: string;
  docDateChangedBy: string;
  docDateChangedAt: string;
  /** he = תעודת משלוח (סדרה M), en = Packing List באנגלית (סדרה P) */
  lang: DeliveryLang;
  /** פירוט האריזה (שתי השפות): משטחים, קרטונים, יח׳ בקרטון, משקל קרטון ומשקל כללי בק״ג. 0 = לא נרשם */
  pallets: number;
  cartons: number;
  perCarton: number;
  cartonKg: number;
  weightKg: number;
  /** לקוח חו״ל: HS CODE ותנאי מכר כפי שנרשמו בתעודה */
  hsCode: string;
  incoterms: string;
  /** שורות סיכום שלא מודפסות בתעודת ייצוא ולא נשלחות לחשבונית (הבעלים 17.12, migration 0379; rules/packing-list NOTE_HIDE). [] = הכול */
  noteHide: NoteHideKey[];
  /** Country of Origin בתעודת ייצוא: מדינת המפעל */
  originCountry: string;
  /** "To:" בתעודה באנגלית — הכתובת הראשית מכרטיס הלקוח */
  billAddress: string;
  billCity: string;
  billPhone: string;
  /** טיוטה שנבנית עכשיו בסריקת משטחים — שם המחסנאי ("" = לא). מנפיקים אותה מהסריקה */
  scanning: string;
  /** המשטחים של טיוטה בסריקה (בעלים 5.11): מה נסרק, ומה עוצר את ההפקה */
  scanPallets: DraftPallet[];
  /** תעודה של ספק חיצוני (בעלים 10.11): מי, מתי נשלחה למשרד ("" = עוד סורק), ובאיזו מדפסת אצלו היא יוצאת. null = תעודה של המפעל */
  partner: { id: string; name: string; sentAt: string; printer: { id: string; name: string } | null } | null;
};

export const listShipCandidates = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ShipCandidate[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      // סריקה שהתעודה שלה בוטלה / הונפקה ועדיין מחזיקה משטח (26/M00319): נסגרת לפני שסופרים מה פנוי
      await (await import("./ship-scan-heal")).healClosedScans(sql, member.plantId);
      const stock = await stockByOrder(member.plantId, null);
      // הזמנת סופרמרקט עם משיכה פתוחה: בשורת "לא הופקה" רק מה שנאסף (שאר המלאי נשאר בסופרמרקט)
      const collected = await (await import("@/lib/mes/stock-calloff.server")).collectedByOrder(sql, member.plantId, null);
      // מוצג: מה שאפשר להנפיק, או הזמנה שיש לה תעודה פתוחה — רק את אלה קוראים (מפרט 06, Neon egress: היו נקראות כל ההזמנות שיש להן משהו מוכן
      // — אלפי שורות בכל רענון — ורק אחר כך מסוננות). המסנן בסוף נשאר כמו שהיה
      const openDocs = await sql<{ order_id: string }>`
        select distinct l.order_id from delivery_lines l join deliveries d on d.id = l.delivery_id
        where d.plant_id = ${member.plantId} and d.status not in ('shipped', 'cancelled')
      `;
      // תעודה פתוחה מציגה רק הזמנה שהמלאי עוד מכיר (כמו לפני המסנן הזה): פקע שנסגרה בהתאמה מול חשבשבת יוצאת מהרשימה גם כשתעודה שלה עוד לא נחתמה
      const shown = JSON.stringify([...new Set([...[...stock].filter(([, s]) => s.limit > 0).map(([id]) => id), ...openDocs.map((r) => r.order_id).filter((id) => stock.has(id))])]);
      const rows = await sql<{
        id: string;
        job_no: string;
        order_no: string;
        order_code: string;
        customer: string;
        item_code: string;
        description: string;
        lot: string | null;
        qty_ordered: number;
        spec: string;
        due_date: string;
        due_waiting: boolean;
        original_due_date: string | null;
        delivery_id: string | null;
        doc_no: string | null;
        delivery_status: string | null;
        delivery_method: string;
        supply_mode: string;
        issued_notes: number;
        day_to_day: boolean;
        calloff_ref: string | null;
        has_calloff: boolean;
        kind: string;
      }>`
        select o.id, o.job_no, o.order_no, o.order_code, o.customer, o.item_code, o.description, o.lot,
               o.qty_ordered, o.spec, o.due_date::text as due_date, o.due_waiting, o.original_due_date::text as original_due_date, o.delivery_method,
               d.id as delivery_id, d.doc_no, d.status as delivery_status, o.supply_mode, o.kind,
               (select count(distinct d2.id)::int from delivery_lines l2 join deliveries d2 on d2.id = l2.delivery_id where l2.order_id = o.id and d2.status = 'issued') as issued_notes,
               -- מחסן סופרמרקט (rules/supply-mode.ts): יש משטח של ההזמנה בשטח היום־יומי (משיכה פתוחה למשטח עצמו)
               (select string_agg(distinct coalesce(nullif(c.order_no, ''), nullif(c.customer_ref, '')), ', ') from stock_calloff_lines cl2 join stock_calloffs c on c.id = cl2.calloff_id where cl2.order_id = o.id and c.status in ('open', 'noted')) as calloff_ref,
               exists (select 1 from stock_calloff_lines cl3 join stock_calloffs c3 on c3.id = cl3.calloff_id where cl3.order_id = o.id and c3.status in ('open', 'noted')) as has_calloff,
               exists (select 1 from work_orders w where w.order_id = o.id and (o.supply_mode = 'mto' or exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where cl.order_id = o.id and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids)))))) as day_to_day
        from orders o
        left join lateral (
          select d.id, d.doc_no, d.status, d.created_at
          from delivery_lines l
          join deliveries d on d.id = l.delivery_id
          where l.order_id = o.id and d.status not in ('shipped', 'cancelled')
          order by d.created_at desc
          limit 1
        ) d on true
        where o.plant_id = ${member.plantId}
          and o.id in (select jsonb_array_elements_text(${shown}::jsonb))
        order by o.customer, o.job_no
      `;
      // משטחים שהגיעו למחסן: משטח שנוצר בתחנה האחרונה ועבר ל"ממתין למשלוח" (לא הדפסת תווית חוזרת)
      // נותרו: המשטח עוד פתוח (לא נסגר בחתימה / במערכת הישנה) ולא נקשר לתעודה שהונפקה. טיוטת סריקה עוד לא לוקחת אותו, כמו במלאי
      const palletRows = await sql<{ order_id: string; n: number; q: number; left_n: number; left_q: number }>`
        select w.order_id, count(*)::int as n, coalesce(sum(p.qty), 0)::int as q,
               count(*) filter (where pl.left_now)::int as left_n,
               coalesce(sum(p.qty) filter (where pl.left_now), 0)::int as left_q
        from pallets p join work_orders w on w.id = p.source_wo_id
        cross join lateral (
          select coalesce((select x.status from work_orders x where x.id = p.dest_wo_id), '') not in ('done', 'cancelled')
             and not exists (
               select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id
               where dp.wo_id = p.dest_wo_id and d.status not in ('draft', 'cancelled')
             ) as left_now
        ) pl
        where p.plant_id = ${member.plantId} and p.to_center = 'ship' and p.kind = 'split'
          -- גיליון קומבינציה שיצא ישר למחסן: השורה בגיליונות, והכמות בתת־הפקעות של הבנים
          and not exists (select 1 from wo_parts wp where wp.parent_wo_id in (p.dest_wo_id, p.source_wo_id))
          and w.order_id in (select jsonb_array_elements_text(${shown}::jsonb))
        group by w.order_id
      `;
      // משטחים פנויים לבחירה בתעודה (LOGIX-PARTIAL), גם של הסופרמרקט שעוד לא נמשכו
      const freeOf = new Map<string, number>();
      for (const p of await freeOrderPallets(sql, member.plantId, JSON.parse(shown) as string[])) freeOf.set(p.orderId, (freeOf.get(p.orderId) ?? 0) + 1);
      const palletsOf = new Map(palletRows.map((r) => [r.order_id, { n: Number(r.n), q: Number(r.q), leftN: Number(r.left_n), leftQ: Number(r.left_q) }]));
      // יח׳ בקרטון: מתוויות המיכל האחרונות של פקעות ההזמנה, אחרת מהאריזה (כמו בשלט המשטח) — לחישוב הקרטונים בתעודה
      const cartonRows = await sql<{ order_id: string; box_per: number | null; center_traits: string | null }>`
        select o.id as order_id, o.center_traits,
               (select b.units_per_box from box_labels b join work_orders w on w.id = b.work_order_id
                where w.order_id = o.id and not b.extra order by b.created_at desc limit 1) as box_per
        from orders o
        where o.plant_id = ${member.plantId}
          and o.id in (select jsonb_array_elements_text(${shown}::jsonb))
      `;
      const perCartonOfOrder = new Map(cartonRows.map((r) => [r.order_id, jobPerCarton(r.box_per, r.center_traits)]));
      // מוצג: מה שאפשר להנפיק, או הזמנה שיש לה תעודה פתוחה
      // ייצור למלאי בלי הזמנה (0304): לא בתור המשלוחים בכלל, עד שהזמנת לקוח מושכת ממנו (משיכה פתוחה) או שיש עליו תעודה
      return rows.filter((row) => ((stock.get(row.id)?.limit ?? 0) > 0 || row.delivery_id) && (row.kind !== "stock_build" || row.has_calloff || row.delivery_id)).map((row) => {
        const spec = parseSpec(row.spec);
        const own = stock.get(row.id) ?? { ready: 0, taken: 0, limit: 0 };
        const { ready, taken } = own;
        const limit = row.supply_mode === "stock" ? Math.min(own.limit, collected.get(row.id) ?? 0) : own.limit;
        const issuedNotes = Number(row.issued_notes ?? 0);
        return {
          supplyMode: row.supply_mode ?? "mto",
          stockBuild: row.kind === "stock_build",
          // משיכה פתוחה: משטח של ההזמנה נאסף למשיכה פתוחה (stock_calloff_lines.wo_ids); טיוטה לבדה (בלי כמות) נשארת ב"לא הופקה" עם תג
          // LOGIX-PARTIAL (180053): משיכה פתוחה בלי אף משטח שנאסף עדיין היא משיכה פתוחה — השורה ב"לא הופקה" ונבחרת דרך המשטחים, לא נעולה
          bucket: shipBucket({ supplyMode: row.supply_mode ?? "mto", limit: own.limit, issuedNotes, calloffOpen: Boolean(row.day_to_day) || Boolean(row.has_calloff), draftOnly: row.delivery_status === "draft" && issuedNotes === 0 }),
          freePallets: freeOf.get(row.id) ?? 0,
          issuedNotes,
          draftOnly: row.delivery_status === "draft" && issuedNotes === 0,
          calloff: Boolean(row.has_calloff) && row.supply_mode === "stock",
          calloffRef: row.calloff_ref ?? "",
          id: row.id,
          jobNo: row.job_no,
          orderNo: row.order_no,
          orderCode: row.order_code ?? "",
          customer: row.customer,
          itemCode: row.item_code,
          description: row.description,
          details: noteLineDetails(row.lot),
          qty: Math.max(0, ready - taken),
          limit,
          ordered: Number(row.qty_ordered),
          remaining: Math.max(0, Number(row.qty_ordered) - taken),
          pallets: palletsOf.get(row.id)?.n ?? 0,
          palletQty: palletsOf.get(row.id)?.q ?? 0,
          palletsLeft: palletsOf.get(row.id)?.leftN ?? 0,
          palletsLeftQty: palletsOf.get(row.id)?.leftQ ?? 0,
          perCarton: perCartonOfOrder.get(row.id) ?? 0,
          shipAddress: spec.shipAddress,
          shipNote: spec.shipNote,
          dueDate: String(row.due_date ?? "").slice(0, 10),
          dueWaiting: Boolean(row.due_waiting),
          originalDueDate: String(row.original_due_date ?? row.due_date ?? "").slice(0, 10),
          deliveryId: row.delivery_id ?? "",
          docNo: row.doc_no ?? "",
          deliveryStatus: row.delivery_status ?? "",
          deliveryMethod: deliveryMethodOf(row.delivery_method),
          noPrice: noPrice(spec.unitPrice),
        };
      });
    });
  });

export const listDeliveries = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ id: string; docNo: string; customer: string; status: string; createdAt: string; lines: number }[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const rows = await sql<{
        id: string;
        doc_no: string;
        customer: string;
        status: string;
        created_at: string;
        lines: number;
      }>`
        select d.id, d.doc_no, d.customer, d.status, d.created_at::text as created_at,
               (select count(*) from delivery_lines l where l.delivery_id = d.id) as lines
        from deliveries d
        where d.plant_id = ${member.plantId}
        order by d.created_at desc
      `;
      return rows.map((row) => ({
        id: row.id,
        docNo: row.doc_no,
        customer: row.customer,
        status: row.status,
        createdAt: row.created_at,
        lines: Number(row.lines),
      }));
    });
  });

/** מחסן סופרמרקט: תקרת התעודה להזמנת stock = מה שנאסף למשיכות פתוחות. null = הזמנה רגילה, בלי תקרה. ownDeliveryId: המשטחים של התעודה הזו נספרים */
async function stockCap(sql: Sql, plantId: string, orderId: string, ownDeliveryId = ""): Promise<number | null> {
  const mode = (await sql<{ supply_mode: string }>`select supply_mode from orders where id = ${orderId} and plant_id = ${plantId}`)[0]?.supply_mode;
  if (mode !== "stock") return null;
  return (await (await import("@/lib/mes/stock-calloff.server")).collectedByOrder(sql, plantId, [orderId], ownDeliveryId)).get(orderId) ?? 0;
}

/* ───── בחירת משטחים לתעודה (LOGIX-PARTIAL, הבעלים 30.11: "שליחה חלקית של משטחים, גם מתוך מלאי סופרמרקט") ───── */

export type ChosenPallet = { woId: string; woNo: string; qty: number };
export type OrderPallet = ChosenPallet & {
  /** משטח של הזמנת סופרמרקט שכבר נאסף למשיכה פתוחה */
  collected: boolean;
  /** מיקום במחסן (סופרמרקט) */
  place: string;
};

/** משטח שאפשר לשלוח עכשיו בתעודה: בממתין למשלוח, לא בתעודה (גם טיוטה), לא בטיוטת סריקה, לא נלקחו ממנו קרטונים. אותם תנאים כמו linkWaitingPallets, בלי סינון הסופרמרקט */
const FREE_PALLET_SQL = `w.status = 'released' and w.sheet_ups = 0 and (w.qty + coalesce(w.boxed_here, 0)) > 0
  and exists (select 1 from pallets p where p.dest_wo_id = w.id)
  and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
  and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
  and not exists (select 1 from ship_scan_pallets sp where sp.wo_id = w.id)
  and not exists (select 1 from ship_scan_boxes sb where sb.wo_id = w.id)`;

async function freeOrderPallets(sql: Sql, plantId: string, orderIds: string[]): Promise<(OrderPallet & { orderId: string; stock: boolean })[]> {
  if (!orderIds.length) return [];
  const rows = await sql.query<{ id: string; wo_no: string; order_id: string; qty: number; place: string; stock: boolean; collected: boolean }>(
    `select w.id, w.wo_no, w.order_id, (w.qty + coalesce(w.boxed_here, 0))::int as qty, coalesce(w.fg_location, '') as place, o.supply_mode = 'stock' as stock,
            exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where cl.order_id = o.id and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids)))) as collected
     from work_orders w join orders o on o.id = w.order_id
     where w.plant_id = $1 and w.order_id in (select jsonb_array_elements_text($2::jsonb)) and ${FREE_PALLET_SQL}
     order by w.created_at, w.wo_no`,
    [plantId, JSON.stringify(orderIds)],
  );
  return rows.map((r) => ({ woId: r.id, woNo: r.wo_no, orderId: r.order_id, qty: Number(r.qty), place: r.place, stock: Boolean(r.stock), collected: Boolean(r.collected) }));
}

/**
 * המשטחים שנבחרו לשורה, בתוך הטרנזקציה של יצירת הטיוטה (ההזמנות כבר נעולות): כל אחד חייב להיות פנוי ושל ההזמנה, אחרת שגיאה עם השם.
 * הזמנת סופרמרקט: משטח שעוד לא נאסף למשיכה נמשך כאן (pullForScan, source 'pick', בשם מי שהפיק) — בלי משיכה קודמת מהמסך של הסופרמרקט.
 */
async function takeChosenPallets(tx: Sql, member: Member, orderId: string, woIds: string[]): Promise<ChosenPallet[]> {
  const free = new Map((await freeOrderPallets(tx, member.plantId, [orderId])).map((p) => [p.woId, p]));
  const out: ChosenPallet[] = [];
  for (const woId of woIds) {
    const p = free.get(woId);
    if (!p) {
      const no = (await tx<{ wo_no: string }>`select wo_no from work_orders where id = ${woId} and plant_id = ${member.plantId}`)[0]?.wo_no;
      throw new MesError(no ? `משטח ${no} כבר לא פנוי לתעודה (בתעודה, בסריקה או לא בממתין למשלוח). רעננו ובחרו שוב` : "אחד המשטחים לא נמצא");
    }
    if (p.stock && !p.collected) await (await import("@/lib/mes/stock-calloff.server")).pullForScan(tx, member, { woId: p.woId, woNo: p.woNo, orderId, qty: p.qty, source: "pick" });
    // משטח של ספק חיצוני ("ישר ללקוח") שנמצא אצלנו: יורד מהספק כאן, כמו בסריקה — אחרת stockByOrder סופר אותו "אצל ספק" (הבעלים 9.12, 1003481/3)
    await (await import("./ext-route")).extTakeForNote(tx, member, { id: p.woId, wo_no: p.woNo });
    out.push({ woId: p.woId, woNo: p.woNo, qty: p.qty });
  }
  return out;
}

/** המשטחים הפנויים של ההזמנות שנבחרו למשלוח, לבחירה בטופס התעודה (כולם או חלק) */
export const orderPallets = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ orderIds: Array.isArray(obj(input).orderIds) ? (obj(input).orderIds as unknown[]).map((v) => str(v, 80)).filter(Boolean).slice(0, 50) : [] }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<Record<string, OrderPallet[]>>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const out: Record<string, OrderPallet[]> = {};
      const sql = await getSql();
      await (await import("./ship-scan-heal")).healClosedScans(sql, member.plantId);
      for (const p of await freeOrderPallets(sql, member.plantId, data.orderIds)) (out[p.orderId] ??= []).push({ woId: p.woId, woNo: p.woNo, qty: p.qty, collected: p.collected, place: p.place });
      return out;
    });
  });

export const createDelivery = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const lines = Array.isArray(o.lines)
      ? o.lines.map((item) => {
          const row = obj(item);
          // LOGIX-PARTIAL (הבעלים 30.11): המשטחים שנבחרו לשורה, כולם או חלק. ריק = כמו תמיד (המשטחים הוותיקים עד הכמות, בהנפקה)
          const woIds = Array.isArray(row.woIds) ? [...new Set(row.woIds.map((w) => str(w, 80)).filter(Boolean))].slice(0, 200) : [];
          return { orderId: str(row.orderId, 80), qty: num(row.qty), woIds, pallets: Math.max(0, Math.trunc(num(row.pallets))), palletNo: cleanPalletNo(row.palletNo), perCarton: Math.max(0, Math.trunc(num(row.perCarton))), cartonKg: kgOf(row.cartonKg) };
        })
      : [];
    return {
      lines: lines.filter((line) => line.orderId && (line.qty > 0 || line.woIds.length > 0)),
      shipAddress: cleanAddress(o.shipAddress),
      shipNote: str(o.shipNote, 200),
      docDate: str(o.docDate, 10),
      // מקום אספקה שנבחר מכרטיס הלקוח: איש קשר, טלפון ושורה לנהג
      shipContact: str(o.shipContact, 80),
      shipPhone: str(o.shipPhone, 40),
      shipInfo: str(o.shipInfo, 200),
      // מקום חדש שהוקלד בהפקה: נכנס גם לכרטיס הלקוח
      savePlace: o.savePlace === true,
      placeHours: str(o.placeHours, 80),
      // en = Packing List באנגלית (סדרה P)
      lang: (o.lang === "en" ? "en" : "he") as DeliveryLang,
      // האריזה נרשמת לכל שורה; הקרטונים והמשקל הכללי מחושבים כאן, גם אם נשלח מספר אחר
      pallets: Math.max(0, Math.trunc(num(o.pallets))),
      perCarton: Math.max(0, Math.trunc(num(o.perCarton))),
      cartonKg: kgOf(o.cartonKg),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (data.lines.length === 0) throw new MesError("בחרו לפחות שורה אחת למשלוח");
      const today = await todayInIsrael();
      const docDate = data.docDate || today;
      const dateProblem = docDateProblem(today, docDate);
      if (dateProblem) throw new MesError(dateProblem);
      // אותה פקע פעמיים באותה בקשה: מסכמים, אחרת כל שורה נבדקת לבד מול אותה יתרה ואפשר לשלוח יותר ממה שיש
      const merged = new Map<string, number>();
      const chosenOf = new Map<string, string[]>();
      const packOf = new Map<string, { pallets: number; palletNo: string; perCarton: number; cartonKg: number }>();
      for (const line of data.lines) {
        merged.set(line.orderId, (merged.get(line.orderId) ?? 0) + line.qty);
        if (line.woIds.length) chosenOf.set(line.orderId, [...new Set([...(chosenOf.get(line.orderId) ?? []), ...line.woIds])]);
        // האריזה של השורה; מה שבכותרת — למסך ישן שעוד פתוח בזמן העלאה (משטחים רק כשיש שורה אחת: לא מחלקים ולא מסכמים בין שורות)
        if (!packOf.get(line.orderId)?.perCarton) packOf.set(line.orderId, { pallets: line.pallets || (data.lines.length === 1 ? data.pallets : 0), palletNo: line.palletNo, perCarton: line.perCarton || data.perCarton, cartonKg: line.cartonKg || data.cartonKg });
      }
      // בדיקת המלאי והכתיבה בטרנזקציה אחת, אחרי נעילת ההזמנות (בסדר קבוע).
      // שתי תעודות במקביל על אותה הזמנה: השנייה מחכה, ורואה את הניפוק של הראשונה.
      // מחסן סופרמרקט: תעודה ישירה שננטשה על ההזמנות האלה (מעל שעתיים, בלי תעודה) מתבטלת לפני העסקה (לא בתוכה, כדי שסירוב לא יבטל גם את הניקוי), כדי שלא תנפח את התקרה
      for (const orderId of merged.keys()) await (await import("@/lib/mes/stock-calloff.server")).expireAutoCalloffs(await getSql(), member.plantId, { hours: 2, orderId });
      return withTransaction(async (sql) => {
      const ids = [...merged.keys()].sort();
      await sql`select id from orders where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) order by id for update`;
      // משטחים שנבחרו (LOGIX-PARTIAL): כל אחד עדיין פנוי, של ההזמנה; משטח סופרמרקט שלא במשיכה נמשך כאן (כמו בסריקה); הכמות בשורה = סכום המשטחים
      const chosen = new Map<string, ChosenPallet[]>();
      for (const [orderId, woIds] of chosenOf) {
        const got = await takeChosenPallets(sql, member, orderId, woIds);
        chosen.set(orderId, got);
        merged.set(orderId, got.reduce((n, p) => n + p.qty, 0));
        // המשטחים שנבחרו הם המשטחים של השורה (the owner 1.12, M00317/26): לא מה שהטופס הציע לפני הבחירה
        const pack = packOf.get(orderId);
        if (pack && got.length) pack.pallets = got.length;
      }
      // ספק חיצוני "ישר ללקוח" (הבעלים 9.12, 1003481): שורה בלי סימון — המשטחים שההנפקה תיקח יורדים מהספק לפני הבדיקה
      // רק כשהמלאי לא מספיק בלעדיהם: משטח שלא צריך נשאר כפי שהיה
      let stock = await stockByOrder(member.plantId, ids, sql);
      const short = [...merged].filter(([orderId, qty]) => !chosenOf.has(orderId) && qty > (stock.get(orderId)?.limit ?? 0));
      for (const [orderId, qty] of short) await plantPalletsOffSupplier(sql, member, orderId, qty);
      if (short.length) stock = await stockByOrder(member.plantId, ids, sql);
      const orders = [];
      for (const [orderId, qty] of merged) {
        const line = { orderId, qty };
        const rows = await sql<{
          id: string;
          customer: string;
          item_code: string;
          description: string;
          order_no: string;
          job_no: string;
          spec: string;
          delivery_method: string;
        }>`
          select id, customer, item_code, description, order_no, job_no, spec, delivery_method
          from orders where id = ${line.orderId} and plant_id = ${member.plantId}
        `;
        const order = rows[0];
        if (!order) throw new MesError("אחת ההזמנות לא נמצאה");
        if (line.qty > (stock.get(order.id)?.limit ?? 0)) throw new MesError("הכמות גדולה ממה שיש בפקע");
        // מחסן סופרמרקט: תעודה על הזמנת stock רק עד מה שנאסף למשיכה פתוחה
        const cap = await stockCap(sql, member.plantId, order.id);
        if (cap !== null && line.qty > cap) throw new MesError(`הזמנת סופרמרקט: אפשר להנפיק רק מה שנאסף למשיכה (${cap.toLocaleString("he-IL")} יח׳)`);
        orders.push({ ...order, qty: line.qty });
      }
      const customer = orders[0]?.customer ?? "";
      if (orders.some((order) => order.customer !== customer)) {
        throw new MesError("תעודת משלוח היא ללקוח אחד");
      }
      const spec = parseSpec(orders[0]?.spec);
      // איסוף עצמי (rules/delivery-method): התעודה מקבלת את האופן מההזמנות, ולא מערבבים משלוח ואיסוף בתעודה אחת
      const methods = new Set(orders.map((order) => deliveryMethodOf(order.delivery_method)));
      if (methods.size > 1) throw new MesError("איסוף עצמי ומשלוח לא באותה תעודה — מפיקים כל אחד בנפרד");
      const method = deliveryMethodOf(orders[0]?.delivery_method);
      // לקוח חו״ל: HS CODE חובה (בכרטיס הלקוח). התעודה שומרת את ה־HS ותנאי המכר כפי שהודפסו
      const card = (await sql<{ foreign_customer: boolean; hs_code: string; incoterms: string; note_hide: string[] | null }>`
        select foreign_customer, hs_code, incoterms, note_hide from customers where plant_id = ${member.plantId} and name = ${customer} limit 1
      `)[0];
      const foreign = Boolean(card?.foreign_customer);
      const cardProblem = foreignCardProblem({ foreign, hsCode: card?.hs_code ?? "" });
      if (cardProblem) throw new MesError(`${cardProblem} — משלימים בכרטיס הלקוח (לקוחות → כרטיס) ואז מפיקים`);
      const id = crypto.randomUUID();
      const docNo = await takeShipNo(sql, member.plantId, shipSeries(data.lang));
      const lines = orders.map((order) => {
        const pack = packOf.get(order.id)!;
        const packed = packedLine(order.qty, pack.perCarton, pack.cartonKg);
        return {
          id: crypto.randomUUID(),
          order_id: order.id,
          item_code: order.item_code,
          description: order.description,
          qty: order.qty,
          order_no: order.order_no,
          job_no: order.job_no,
          pallets: pack.pallets,
          pallet_no: pack.palletNo,
          carton_kg: pack.cartonKg,
          per_carton: packed.perCarton,
          cartons: packed.cartons,
          pack_split: packed.split,
          weight_kg: packed.weightKg,
        };
      });
      const totals = packTotals(lines.map((line) => ({ pallets: line.pallets, perCarton: line.per_carton, cartons: line.cartons, cartonKg: packOf.get(line.order_id)!.cartonKg, weightKg: line.weight_kg })));
      const total = lines.reduce((sum, line) => sum + line.qty, 0);
      // פקודה אחת: כותרת ושורות. טיוטה לא מוציאה מהמחסן ולא נרשמת כפעולה — זה קורה בהנפקה
      await sql`
        with d as (
          insert into deliveries (id, plant_id, doc_no, customer, ship_address, ship_note, status, created_by, created_by_name,
                                  doc_date, doc_date_changed_by_name, doc_date_changed_at, ship_contact, ship_phone, ship_info,
                                  lang, pallets, cartons, per_carton, carton_kg, weight_kg, hs_code, incoterms, delivery_method, note_hide)
          values (
            ${id}, ${member.plantId}, ${docNo}, ${customer},
            ${data.shipAddress || spec.shipAddress}, ${data.shipNote || spec.shipNote}, ${"draft"},
            ${member.userId}, ${member.displayName},
            ${docDate}::date, ${docDate === today ? "" : member.displayName}, ${docDate === today ? null : new Date().toISOString()},
            ${data.shipContact}, ${data.shipPhone}, ${data.shipInfo},
            ${data.lang}, ${totals.pallets}, ${totals.cartons}, ${totals.perCarton}, ${totals.cartonKg}, ${totals.weightKg},
            ${card?.hs_code ?? ""}, ${foreign || data.lang === "en" ? (card?.incoterms ?? "") : ""}, ${method},
            ${data.lang === "en" ? cleanNoteHide(card?.note_hide) : []}::text[]
          )
          returning id
        ),
        l as (
          insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no, pallets, pallet_no, carton_kg, per_carton, cartons, pack_split, weight_kg, pack_by_line)
          select x.id, (select id from d), x.order_id, x.item_code, x.description, x.qty, x.order_no, x.job_no, x.pallets, x.pallet_no, x.carton_kg, x.per_carton, x.cartons, x.pack_split, x.weight_kg, true
          from jsonb_to_recordset(${JSON.stringify(lines)}::jsonb)
            as x(id text, order_id text, item_code text, description text, qty int, order_no text, job_no text, pallets int, pallet_no text, carton_kg numeric, per_carton int, cartons int, pack_split text, weight_kg numeric)
          returning id
        )
        select count(*)::int as n from l
      `;
      void total;
      // המשטחים שנבחרו נקשרים כבר לטיוטה: שמורים לה (סריקה ותעודה אחרת לא לוקחות אותם), ובהנפקה linkWaitingPallets לא מוסיף אחרים
      for (const [orderId, list] of chosen) {
        for (const p of list) {
          await sql`
            insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty, cartons)
            values (${id}, ${p.woId}, ${member.plantId}, ${p.woNo}, ${orderId}, ${p.qty}, 0)
          `;
        }
      }
      if (data.savePlace) await addShipPlace(sql, member.plantId, customer, { address: data.shipAddress, contactName: data.shipContact, contactPhone: data.shipPhone, hours: data.placeHours });
      return { id };
      });
    });
  });

/**
 * עריכת טיוטה לפני ההנפקה (בעלים 5.11: "אין אופציה בהפקת התעודה לבחירת כמות ארגזים משקל ארגז", "אין אפשרות לבחירת כתובת למשלוח"):
 * מקום האספקה, הערת המשלוח, תנאי המכר, ולכל שורה מספר משטח, משטחים, יח׳ בקרטון ומשקל קרטון. הקרטונים מחושבים, גם כאן לא מוקלדים.
 * גם בטיוטה שבסריקה: api/ship-scan שומר את מה שנערך כשהוא כותב את השורות מחדש.
 */
export const updateDeliveryDraft = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const lines = Array.isArray(o.lines)
      ? o.lines.map((item) => {
          const row = obj(item);
          return { orderId: str(row.orderId, 80), pallets: Math.max(0, Math.trunc(num(row.pallets))), palletNo: cleanPalletNo(row.palletNo), perCarton: Math.max(0, Math.trunc(num(row.perCarton))), cartonKg: kgOf(row.cartonKg) };
        })
      : [];
    const incoterms = str(o.incoterms, 8);
    return {
      id: str(o.id, 80),
      shipAddress: cleanAddress(o.shipAddress),
      shipNote: str(o.shipNote, 200),
      shipContact: str(o.shipContact, 80),
      shipPhone: str(o.shipPhone, 40),
      shipInfo: str(o.shipInfo, 200),
      savePlace: o.savePlace === true,
      placeHours: str(o.placeHours, 80),
      incoterms: (INCOTERMS as readonly string[]).includes(incoterms) ? incoterms : "",
      // undefined = לא נשלח (מסך ישן): מה שבתעודה נשאר
      noteHide: o.noteHide === undefined ? undefined : cleanNoteHide(o.noteHide),
      lines,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<true>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      return withTransaction(async (sql) => {
        // נעילת התעודה: סריקה שרצה עכשיו מחכה, ורואה את מה שנשמר
        const doc = (await sql<{ status: string; customer: string; lang: string; incoterms: string }>`
          select status, customer, lang, incoterms from deliveries where id = ${data.id} and plant_id = ${member.plantId} for update
        `)[0];
        if (!doc) throw new MesError("תעודת המשלוח לא נמצאה");
        if (doc.status !== "draft") throw new MesError("התעודה כבר הונפקה: אפשר לשנות רק טיוטה");
        const rows = await sql<{ id: string; order_id: string; qty: number; pallets: number; pallet_no: string; per_carton: number; per_carton_set: boolean; cartons: number; pack_split: string; carton_kg: string; weight_kg: string }>`
          select id, order_id, qty, pallets, pallet_no, per_carton, per_carton_set, cartons, pack_split, carton_kg::text as carton_kg, weight_kg::text as weight_kg
          from delivery_lines where delivery_id = ${data.id}
        `;
        const edits = new Map(data.lines.map((line) => [line.orderId, line]));
        const lines = rows.map((row) => {
          const edit = edits.get(row.order_id);
          const before = { qty: Number(row.qty), perCarton: Number(row.per_carton), cartons: Number(row.cartons), split: row.pack_split ?? "" };
          // שורה שנוספה בסריקה אחרי שהטופס נפתח: נשארת כמו שהיא
          if (!edit) return { id: row.id, pallets: Number(row.pallets), palletNo: row.pallet_no ?? "", cartonKg: Number(row.carton_kg) || 0, perCartonSet: Boolean(row.per_carton_set), perCarton: before.perCarton, cartons: before.cartons, split: before.split, weightKg: Number(row.weight_kg) || 0 };
          const packed = lineAfterEdit(before, edit.perCarton, edit.cartonKg);
          return { id: row.id, pallets: edit.pallets, palletNo: edit.palletNo, cartonKg: edit.cartonKg, perCartonSet: Boolean(row.per_carton_set) || edit.perCarton !== before.perCarton, ...packed };
        });
        for (const line of lines) {
          await sql`
            update delivery_lines set pallets = ${line.pallets}, pallet_no = ${line.palletNo}, carton_kg = ${line.cartonKg}, per_carton = ${line.perCarton}, per_carton_set = ${line.perCartonSet},
                                      cartons = ${line.cartons}, pack_split = ${line.split}, weight_kg = ${line.weightKg}, pack_by_line = true
            where id = ${line.id} and delivery_id = ${data.id}
          `;
        }
        const totals = packTotals(lines);
        await sql`
          update deliveries set ship_address = ${data.shipAddress}, ship_note = ${data.shipNote}, ship_contact = ${data.shipContact}, ship_phone = ${data.shipPhone}, ship_info = ${data.shipInfo},
                                incoterms = ${doc.lang === "en" ? data.incoterms : (doc.incoterms ?? "")},
                                note_hide = coalesce(${doc.lang === "en" && data.noteHide ? data.noteHide : null}::text[], note_hide),
                                pallets = ${totals.pallets}, cartons = ${totals.cartons}, per_carton = ${totals.perCarton}, carton_kg = ${totals.cartonKg}, weight_kg = ${totals.weightKg}
          where id = ${data.id} and plant_id = ${member.plantId}
        `;
        if (data.savePlace) await addShipPlace(sql, member.plantId, doc.customer, { address: data.shipAddress, contactName: data.shipContact, contactPhone: data.shipPhone, hours: data.placeHours });
        await logDeliveryEvent(member.plantId, data.id, "draft_edit", "פרטי הטיוטה עודכנו", member.displayName, sql);
        return true as const;
      });
    });
  });

/**
 * קריאת תעודה מלאה. בלי בדיקת תפקיד: מי שקורא אחראי לה. hashPreview — רק למסך התעודה (getDelivery): עמוד החתימה של הלקוח והסריקה לא
 * מציגים אותו, ולא משלמים על הבדיקה
 */
export async function readDelivery(member: Member, id: string, opts: { hashPreview?: boolean } = {}): Promise<DeliveryDoc> {
  const sql = await getSql();
  const docs = await sql<{
    id: string;
    doc_no: string;
    customer: string;
    ship_address: string;
    print_ship_to: string | null;
    ship_note: string;
    status: string;
    created_at: string;
    hash_doc: string;
    hash_prm: string;
    hash_guard: string;
    hash_status: string;
    hash_error: string;
    hash_sent: boolean;
    pod_name: string;
    pod_mime: string;
    pod_data: string;
    cancelled_at: string | null;
    cancelled_by_name: string;
    cancel_reason: string;
    was_issued: boolean;
    doc_date: string;
    doc_date_changed_by_name: string;
    doc_date_changed_at: string | null;
    ship_contact: string;
    ship_phone: string;
    ship_info: string;
    delivery_method: string;
    lang: string;
    pallets: number;
    cartons: number;
    per_carton: number;
    carton_kg: number | string;
    weight_kg: number | string;
    hs_code: string;
    incoterms: string;
    note_hide: string[] | null;
    plant_country: string | null;
    scanning: string | null;
    sign_code: string | null;
    pod_signer: string;
    pod_gaps: { item: string; sent: number; received: number; reason: string }[];
    pod_photos: { ref: string; kind: string; at: string }[];
    pod_signed_at: string | null;
    pod_lat: number | null;
    pod_lng: number | null;
    pod_accuracy: number | null;
    pod_method: string;
    pod_device_id: string | null;
    shipped_by_name: string;
    partner_id: string;
    partner_name: string | null;
    partner_sent_at: string | null;
  }>`
    select id, doc_no, customer, ship_address, print_ship_to, ship_note, status, created_at::text as created_at, ship_contact, ship_phone, ship_info, delivery_method,
           (select s.user_name from ship_scans s where s.delivery_id = deliveries.id and s.plant_id = ${member.plantId} limit 1) as scanning,
           coalesce(nullif(partner_id, ''), (select s.partner_id from ship_scans s where s.delivery_id = deliveries.id and s.plant_id = ${member.plantId} limit 1), '') as partner_id,
           (select s.sent_at::text from ship_scans s where s.delivery_id = deliveries.id and s.plant_id = ${member.plantId} limit 1) as partner_sent_at,
           (select p.name from partners p where p.plant_id = ${member.plantId} and p.id = coalesce(nullif(deliveries.partner_id, ''), (select s.partner_id from ship_scans s where s.delivery_id = deliveries.id and s.plant_id = ${member.plantId} limit 1))) as partner_name,
           lang, pallets, cartons, per_carton, carton_kg, weight_kg, hs_code, incoterms, note_hide,
           (select p.country from plants p where p.id = deliveries.plant_id) as plant_country,
           hash_doc, hash_prm, hash_guard, hash_status, hash_error, hash_sent_at is not null as hash_sent, sign_code, pod_name, pod_mime, pod_data, pod_gaps, pod_photos, pod_signer, pod_signed_at::text as pod_signed_at, pod_lat, pod_lng, pod_accuracy, pod_method, pod_device_id, shipped_by_name,
           cancelled_at::text as cancelled_at, cancelled_by_name, cancel_reason, issued_at is not null as was_issued,
           doc_date::text as doc_date, doc_date_changed_by_name, doc_date_changed_at::text as doc_date_changed_at
    from deliveries where deliveries.id = ${id} and deliveries.plant_id = ${member.plantId}
  `;
  const doc = docs[0];
  if (!doc) throw new MesError("תעודת המשלוח לא נמצאה");
  const lines = await sql<{
    item_code: string;
    description: string;
    qty: number;
    order_no: string;
    job_no: string;
    spec: string;
    details: string;
    lot: string | null;
    order_code: string;
    pallets: number;
    per_carton: number;
    cartons: number;
    pack_split: string;
    pack_by_line: boolean;
    order_id: string;
    pallet_no: string;
    carton_kg: number | string;
  }>`
    select l.item_code, l.description, l.qty, l.order_no, l.job_no, o.spec, o.details, coalesce(nullif(l.details, ''), o.lot) as lot, o.order_code, l.pallets, l.per_carton, l.cartons, l.pack_split, l.pack_by_line, l.order_id, l.pallet_no, l.carton_kg
    from delivery_lines l
    join orders o on o.id = l.order_id and o.plant_id = ${member.plantId}
    where l.delivery_id = ${doc.id}
    order by l.job_no
  `;
  const cards = await sql<{
    customer_no: string;
    tax_id: string;
    contact: string;
    phone: string;
    city: string;
    address: string;
    incoterms: string;
  }>`
    select customer_no, tax_id, contact, phone, city, address, incoterms
    from customers
    where plant_id = ${member.plantId} and name = ${doc.customer}
    limit 1
  `;
  const card = cards[0];
  const spec = parseSpec(lines[0]?.spec);
  // הודפסה: יש רישום הדפסה, או שהונפקה לפני שהתחלנו לרשום הדפסות (ev-i- הוא רישום ההנפקה שנוצר במיגרציה 0026)
  // אחרי שינוי כתובת בתעודה שהונפקה (rules/ship-to-edit.ts): נספרות רק ההדפסות שאחרי השינוי האחרון, וכך ההדפסה הבאה היא "מקור מתוקן" פעם אחת
  const prints = await sql<{ n: number; reissued: boolean }>`
    with edit as (select max(created_at) as at from delivery_events where delivery_id = ${doc.id} and plant_id = ${member.plantId} and action = ${SHIP_TO_EVENT})
    select count(e.id)::int as n, ((select at from edit) is not null) as reissued
    from (select 1) one
    left join delivery_events e on e.delivery_id = ${doc.id} and e.plant_id = ${member.plantId} and (e.action = 'print' or e.id like 'ev-i-%')
      and e.created_at > coalesce((select at from edit), '-infinity'::timestamptz)
  `;
  // המשטחים הפיזיים שבתעודה (סריקה), בלי קרטונים שנלקחו מתוך משטח: הם לא משטח בתעודה
  const scanned = await sql<{ wo_no: string; order_id: string; qty: number; cartons: number }>`
    select dp.wo_no, dp.order_id, dp.qty, dp.cartons from delivery_pallets dp
    where dp.delivery_id = ${doc.id} and dp.plant_id = ${member.plantId}
      and not exists (select 1 from delivery_boxes b where b.delivery_id = dp.delivery_id and b.wo_id = dp.wo_id and b.plant_id = ${member.plantId})
  `;
  // מסך התעודה במפעל שלא עובד עם חשבשבת (אין מפתח לסוכן ואף תעודה לא יצאה לחשבשבת, גם לא ידנית — מפעל חדש בליבה, הבעלים 9.12.2026):
  // בלי תצוגה מקדימה ובלי כפתורי IMOVEIN, שמדברים על תוכנה שאין לו. במפעל שעובד עם חשבשבת — כמו תמיד
  const hashOn = opts.hashPreview ? await plantUsesHash(sql, member.plantId) : true;
  const hash = hashOn && (doc.status === "issued" || doc.status === "shipped") ? tryBuildHashMove(await hashLinesFor(sql, member.plantId, doc.id), doc.created_at) : null;
  // לפני השליחה: טיוטה, או תעודה שהונפקה ועוד לא נשלחה (CTO 24.11, תוכנית C) — אותה בדיקה ואותם תיקונים של השליחה. ספק לא רואה
  const beforeSend = doc.status === "draft" || ((doc.status === "issued" || doc.status === "shipped") && !doc.hash_sent);
  const hashPreview = opts.hashPreview && hashOn && beforeSend && !member.partnerId ? await hashPreviewOf(sql, member.plantId, doc.id, card?.customer_no ?? "") : null;
  const scanPallets = doc.status === "draft" && doc.scanning ? await (await import("./ship-scan")).draftPalletsOfNote(sql, member, doc.id) : [];
  // delivery_pallets נכתב רק בהנפקה. בטיוטה בסריקה המשטחים הם מה שנסרק לה עכשיו (P00005/26, 24.11: הטיוטה הודפסה בלי "Pallet #1 …" כי לא היו לה שורות כאן)
  const notePallets = scanned.length ? scanned : notePalletsOfScan(scanPallets);
  return {
    id: doc.id,
    docNo: doc.doc_no,
    customer: doc.customer,
    // הבעלים 13.12 (P00015/26): הכתובת המודפסת, כשיעד המשאית שונה ממנה (print_ship_to, 0367). routeAddress — לאן המשאית נוסעת
    shipAddress: doc.print_ship_to ?? (doc.ship_address || spec.shipAddress),
    routeAddress: doc.ship_address || spec.shipAddress,
    shipNote: doc.ship_note || spec.shipNote,
    status: doc.status,
    createdAt: doc.created_at,
    // קובץ חשבשבת נבנה מחדש (מסמך 21, מספר הלקוח של עכשיו) — לא מה שנשמר בהנפקה (ב־29.10 נשמר בטעות כמסמך 4)
    hashDoc: hashOn ? (hash?.doc ?? doc.hash_doc ?? "") : "",
    hashPrm: hashOn ? (hash?.prm ?? doc.hash_prm ?? "") : "",
    hashOn,
    hashGuard: doc.hash_guard ?? "",
    hashStatus: doc.hash_status ?? "",
    hashError: doc.hash_error ?? "",
    hashPreview,
    phone: doc.ship_phone || card?.phone || spec.phone || spec.shipToPhone,
    taxId: card?.tax_id || spec.taxId,
    city: card?.city || spec.city || spec.shipToCity,
    customerNo: card?.customer_no || spec.customerNo,
    contact: doc.ship_contact || card?.contact || spec.shipToContact || spec.contact,
    shipInfo: doc.ship_info ?? "",
    deliveryMethod: deliveryMethodOf(doc.delivery_method),
    signCode: doc.sign_code ?? "",
    wasIssued: Boolean(doc.was_issued),
    podGaps: doc.pod_gaps ?? [],
    podPhotos: (doc.pod_photos ?? []).map((p) => ({ url: viewUrl(p.ref), kind: p.kind, at: p.at })),
    podPhone: doc.pod_device_id || doc.pod_method === 'link' || doc.pod_method === 'whatsapp' || doc.pod_method === 'supplier' || doc.pod_method === 'warehouse' ? { signer: doc.pod_signer, at: doc.pod_signed_at ?? "", lat: doc.pod_lat === null ? null : Number(doc.pod_lat), lng: doc.pod_lng === null ? null : Number(doc.pod_lng), accuracy: doc.pod_accuracy === null ? null : Number(doc.pod_accuracy), typed: doc.pod_method === "typed", byLink: doc.pod_method === 'link' || doc.pod_method === 'whatsapp', whatsapp: doc.pod_method === 'whatsapp' ? doc.shipped_by_name : '', warehouse: doc.pod_method === 'warehouse' ? doc.shipped_by_name || 'המחסן' : '' } : null,
    canUndo: canUndoDelivery(member),
    podUndo: canUndoDelivery(member) && doc.status === "shipped" && !doc.pod_device_id && (doc.pod_method === "manual" || doc.pod_method === "hash" || doc.pod_method === "paper") ? doc.pod_method : "",
    podName: doc.pod_name ?? "",
    podMime: doc.pod_mime ?? "",
    podUrl: podUrl(doc.pod_data ?? "", doc.pod_mime ?? ""),
    cancelledAt: doc.cancelled_at ?? "",
    cancelledBy: doc.cancelled_by_name ?? "",
    cancelReason: doc.cancel_reason ?? "",
    printed: Number(prints[0]?.n ?? 0) > 0,
    reissued: Boolean(prints[0]?.reissued),
    docDate: doc.doc_date,
    docDateChangedBy: doc.doc_date_changed_by_name ?? "",
    docDateChangedAt: doc.doc_date_changed_at ?? "",
    lang: doc.lang === "en" ? "en" : "he",
    scanning: doc.scanning ?? "",
    scanPallets,
    partner: doc.partner_id
      ? { id: doc.partner_id, name: doc.partner_name || "ספק", sentAt: doc.partner_sent_at ?? "", printer: await partnerNotePrinter(sql, member.plantId, doc.partner_id) }
      : null,
    pallets: Number(doc.pallets) || 0,
    cartons: Number(doc.cartons) || 0,
    perCarton: Number(doc.per_carton) || 0,
    cartonKg: Number(doc.carton_kg) || 0,
    weightKg: Number(doc.weight_kg) || 0,
    hsCode: doc.hs_code ?? "",
    // טיוטה שנפתחה בלי תנאי מכר (סריקה, עד 5.11): מה שבכרטיס הלקוח, כמו שייכנס בהנפקה
    incoterms: doc.incoterms || (doc.status === "draft" && doc.lang === "en" ? (card?.incoterms ?? "") : ""),
    noteHide: cleanNoteHide(doc.note_hide),
    originCountry: originCountry(doc.plant_country),
    billAddress: card?.address || "",
    billCity: card?.city || spec.city || "",
    billPhone: card?.phone || spec.phone || "",
    lines: lines.map((line) => ({
      palletRows: palletRowsOf(line, notePallets),
      itemCode: line.item_code,
      description: line.description,
      details: noteLineDetails(line.lot),
      qty: Number(line.qty),
      orderNo: line.order_no,
      orderCode: line.order_code ?? "",
      jobNo: line.job_no,
      spec: parseSpec(line.spec),
      pallets: Number(line.pallets) || 0,
      perCarton: Number(line.per_carton) || 0,
      cartons: Number(line.cartons) || 0,
      packSplit: line.pack_split ?? "",
      packByLine: Boolean(line.pack_by_line),
      orderId: line.order_id,
      palletNo: line.pallet_no ?? "",
      cartonKg: Number(line.carton_kg) || 0,
    })),
  };
}

/**
 * המשטחים הפיזיים של שורת תעודה (בעלים 24.11). רק כשהפירוט אמין: שורה עם פירוט אריזה (לא תעודה מלפני 2.11), שהמשטחים שנסרקו עבורה מסתכמים בדיוק לכמות
 * שלה, ושמספרם הוא מספר המשטחים שנרשם בה. אחרת [] — וההדפסה נשארת כמו שהייתה, בלי משטח לכל שורה.
 */
function palletRowsOf(line: { order_id: string; job_no: string; qty: number | string; pallets: number; pack_by_line: boolean }, scanned: { wo_no: string; order_id: string; qty: number; cartons: number }[]): PalletRow[] {
  if (!line.pack_by_line) return [];
  const rows = scanned
    .filter((r) => r.order_id === line.order_id && motherNo(r.wo_no) === motherNo(line.job_no))
    .sort((a, b) => a.wo_no.localeCompare(b.wo_no, "en", { numeric: true }))
    .map((r) => ({ woNo: r.wo_no, qty: Number(r.qty), cartons: Number(r.cartons) }));
  if (!rows.length || Math.round(rows.reduce((n, r) => n + r.qty, 0)) !== Math.round(Number(line.qty))) return [];
  if (Number(line.pallets) > 0 && Number(line.pallets) !== rows.length) return [];
  return rows;
}

export const getDelivery = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<DeliveryDoc>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      return readDelivery(member, id, { hashPreview: true });
    });
  });

/** משקלי קרטון ו־HS CODE שהוקלדו בהפקה של טיוטת סריקה */
/**
 * המפעל עובד עם חשבשבת: יש לו מפתח לסוכן בשרת (hash_sync), או שתעודה שלו כבר יצאה לחשבשבת (גם בהורדה ידנית מהלשונית חשבשבת).
 * מפעל חדש בליבה בלבד — לא; אז המסכים לא מציגים דברים של חשבשבת. מפעל שמתחבר — מתחיל לראות אותם מעצמו
 */
export async function plantUsesHash(sql: Sql, plantId: string): Promise<boolean> {
  const rows = await sql<{ on: boolean }>`
    select (exists (select 1 from hash_sync where plant_id = ${plantId} and token_hash <> '')
         or exists (select 1 from deliveries where plant_id = ${plantId} and hash_sent_at is not null)) as on
  `;
  return Boolean(rows[0]?.on);
}

export function scanIssueInput(o: Record<string, unknown>): { weights: Record<string, number>; hsCode: string } {
  const weights: Record<string, number> = {};
  const raw = o.weights && typeof o.weights === "object" ? (o.weights as Record<string, unknown>) : {};
  for (const [item, kg] of Object.entries(raw)) {
    const n = Number(kg);
    if (Number.isFinite(n) && n > 0 && n < 2000) weights[str(item, 80)] = Math.round(n * 1000) / 1000;
  }
  return { weights, hsCode: str(o.hsCode, 40) };
}

/** הונפקה, אבל השליחה האוטומטית במייל לא יצאה (נכשלה / אין כתובת בכרטיס): המנפיק רואה אזהרה */
export type IssueWarning = { kind: "issued"; autoMail: Extract<AutoMailOutcome, "failed" | "no-address"> };

/** תעודת משלוח. ההנפקה גם בונה את קובץ חשבשבת IMOVEIN. לטיוטת סריקה בלי משקל קרטון או HS CODE: מחזירה מה לשאול */
export const issueDelivery = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    if (typeof input === "string") return { id: str(input, 80), weights: {} as Record<string, number>, hsCode: "" };
    const o = obj(input);
    return { id: str(o.id, 80), ...scanIssueInput(o) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<true | IssueWarning | Extract<ConfirmReply, { kind: "need" }>>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      // טיוטה של סריקת משטחים (בעלים 4.11: "לאפשר למנהל אדמיניסטרציה - ולבעלים - להפיק כל תעודה מתוך טיוטות"): אותה סגירה כמו "אשר והפק", עם מה שנסרק עד עכשיו, כי שם נרשם אילו משטחים יצאו
      const sql = await getSql();
      const scan = (await sql<{ id: string }>`select id from ship_scans where delivery_id = ${data.id} and plant_id = ${member.plantId} limit 1`)[0];
      // הונפקה, אבל המייל האוטומטי לא יצא: אזהרה למנפיק (audit 10.12 #11). אחרת true כמו תמיד
      const warn = (autoMail: AutoMailOutcome | undefined): true | IssueWarning => (autoMail === "failed" || autoMail === "no-address" ? { kind: "issued", autoMail } : true);
      if (!scan) return warn((await issueDeliveryCore(member, data.id)).autoMail);
      const { confirmScanCore } = await import("./ship-scan");
      const reply = await confirmScanCore(member, scan.id, data);
      return reply.kind === "done" ? warn(reply.autoMail) : reply;
    });
  });

/**
 * הנפקה = הכמות יוצאת מהמחסן. סטטוס, תנועות ניפוק, קובץ חשבשבת ולוג — יחד או בכלל לא (כשל = נשארת טיוטה).
 * גם תעודה מסריקת משטחים (api/ship-scan) מונפקת כאן — אותה בדיקת מלאי, אותן תנועות, אותו קובץ חשבשבת.
 */
export async function issueDeliveryCore(member: Member, id: string, within?: Sql): Promise<{ issued: boolean; autoMail: AutoMailOutcome }> {
      const issue = async (sql: Sql): Promise<boolean> => {
      const rows = await sql<{ id: string; doc_no: string; customer: string; ship_address: string; ship_note: string; created_at: string; ship_contact: string; ship_phone: string }>`
        update deliveries set status = 'issued', issued_at = now(), issued_by_name = ${member.displayName}, sign_code = ${newSignCode()},
          incoterms = case when coalesce(incoterms, '') = '' and lang = 'en' then coalesce((select c.incoterms from customers c where c.plant_id = deliveries.plant_id and c.name = deliveries.customer limit 1), '') else incoterms end
        where id = ${id} and plant_id = ${member.plantId} and status = 'draft'
        returning id, doc_no, customer, ship_address, ship_note, ship_contact, ship_phone,
                  -- תאריך המסמך (גם אם הוקדם לחודש הקודם) הוא התאריך שנכנס לקובץ חשבשבת
                  (doc_date::text || 'T12:00:00Z') as created_at
      `;
      const doc = rows[0];
      if (!doc) throw new MesError("התעודה כבר הונפקה או לא נמצאה");
      // מחסן סופרמרקט (0304): שורה של הזמנת מלאי מקבלת את מספר הזמנת הלקוח של המשיכה — בתעודה ובקובץ חשבשבת, אף פעם לא של הזמנת המלאי
      await (await import("@/lib/mes/stock-build.server")).applyCalloffNumbers(sql, member.plantId, id);
      // מקום האספקה שבכרטיס, לפי הכתובת: סידור היום לוקח ממנו מיקום ושעות
      await sql`
        update deliveries d set ship_location_id = (
          select l.id from customer_ship_locations l join customers c on c.id = l.customer_id
          where c.plant_id = d.plant_id and c.name = d.customer and lower(regexp_replace(trim(l.address), '[[:space:]]+', ' ', 'g')) = lower(regexp_replace(trim(d.ship_address), '[[:space:]]+', ' ', 'g'))
          order by l.seq limit 1
        ) where d.id = ${id}
      `;
      // הזמנה ששובצה מראש בתכנון השבוע: התעודה לוקחת את היום והמשאית שלה, והשיבוץ המוקדם נמחק
      // פקע שפוצלה לפי משטחים (בעלים 17.11): החלק שהמשטחים שלו בתעודה, עם מקום האספקה שנבחר לו
      const moved = await (await import("@/lib/mes/dispatch.server")).takePlannedPart(sql, member.plantId, id, member.displayName);
      for (const m of moved) await sql`update truck_day_plans set stale = true, status = 'draft', approved_at = null where plant_id = ${member.plantId} and day = ${m.day}::date and device_id = ${m.device_id}`;
      // הטיוטה לא שמרה כמות: בודקים עכשיו מול המחסן (אחרי נעילת ההזמנות, כמו ביצירה)
      const own = await sql<{ id: string; order_id: string; job_no: string; item_code: string; qty: number }>`
        select id, order_id, job_no, item_code, qty from delivery_lines where delivery_id = ${id}
      `;
      const ids = [...new Set(own.map((l) => l.order_id))].sort();
      await sql`select id from orders where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) order by id for update`;
      const want = new Map<string, number>();
      for (const l of own) want.set(l.order_id, (want.get(l.order_id) ?? 0) + Number(l.qty));
      // ספק חיצוני "ישר ללקוח" (הבעלים 9.12, 1003481): המשטחים של התעודה שנמצאים אצלנו יורדים מהספק לפני הבדיקה, כמו בסריקה
      for (const orderId of want.keys()) {
        const linked = await sql<{ id: string; wo_no: string }>`select wo_id as id, wo_no from delivery_pallets where delivery_id = ${id} and plant_id = ${member.plantId} and order_id = ${orderId}`;
        await plantPalletsOffSupplier(sql, member, orderId, 0, linked);
      }
      let stock = await stockByOrder(member.plantId, ids, sql);
      const short = [...want].filter(([orderId, qty]) => qty > (stock.get(orderId)?.limit ?? 0));
      for (const [orderId, qty] of short) {
        const linked = Number((await sql<{ q: number }>`select coalesce(sum(qty), 0)::int as q from delivery_pallets where delivery_id = ${id} and plant_id = ${member.plantId} and order_id = ${orderId}`)[0]?.q ?? 0);
        await plantPalletsOffSupplier(sql, member, orderId, qty - linked);
      }
      if (short.length) stock = await stockByOrder(member.plantId, ids, sql);
      for (const [orderId, qty] of want) {
        const cap = await stockCap(sql, member.plantId, orderId, id);
        if (cap !== null && qty > cap) throw new MesError(`אי אפשר להנפיק: הזמנת סופרמרקט ${own.find((l) => l.order_id === orderId)?.job_no ?? ""}, אפשר להנפיק רק מה שנאסף למשיכה (${cap.toLocaleString("he-IL")} יח׳)`);
        const { available = 0, limit = 0 } = stock.get(orderId) ?? {};
        if (qty > limit) {
          const job = own.find((l) => l.order_id === orderId)?.job_no ?? "";
          const atStations = limit > available ? ` ועוד עד ${(limit - available).toLocaleString("he-IL")} בתחנות` : "";
          throw new MesError(`אי אפשר להנפיק: בפקע ${job} יש במחסן ${available.toLocaleString("he-IL")}${atStations} יח׳ והתעודה מבקשת ${qty.toLocaleString("he-IL")}. עדכנו את הכמות בטיוטה`);
        }
      }
      for (const l of own) {
        await sql`
          insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind, created_by_name)
          values (${`mv-${l.id}`}, ${member.plantId}, ${id}, ${l.id}, ${l.order_id}, ${l.job_no}, ${l.item_code}, ${l.qty}, 'issue', ${member.displayName})
          on conflict (id) do nothing
        `;
      }
      await linkWaitingPallets(sql, member.plantId, id, want);
      // ספק חיצוני "ישר ללקוח" (הבעלים 9.12, 1003481): כל משטח שהתעודה לקחה בלי סימון יורד מהספק עכשיו, פעם אחת (משטח שהספק טיפל בו — לא נוגעים)
      {
        const ext = await import("./ext-route");
        for (const p of await sql<{ id: string; wo_no: string }>`select wo_id as id, wo_no from delivery_pallets where delivery_id = ${id} and plant_id = ${member.plantId}`) {
          try {
            await ext.extTakeForNote(sql, member, p);
          } catch (e) {
            if (!(e instanceof MesError)) throw e;
          }
        }
      }
      // כמה משטחים לכל שורה — מהמשטחים שנקשרו לתעודה עכשיו, לא ממה שהגיע למחסן להזמנה אי פעם (the owner 1.12, M00317/26). לפני קובץ חשבשבת: הפוטר של חו״ל קורא אותו
      await syncLinePallets(sql, member.plantId, id);
      // מחסן סופרמרקט: קישור משיכה ↔ תעודה; המשיכה נשארת פתוחה עד שיצא מה שביקשו (תעודה חלקית לא תוקעת אותה)
      await (await import("@/lib/mes/stock-calloff.server")).recordCalloffNote(sql, member.plantId, id);
      // LOGIX שלב 1 (מתג logix.shadow, כבוי): המשטחים של התעודה עוברים מחלק לתעודה בטבלת השריון, באותה טרנזקציה
      await (await import("@/lib/mes/pallet-reserve.server")).claimPallets(sql, member.plantId, { kind: "note", deliveryId: id }, member.displayName);
      const issuedQty = own.reduce((sum, l) => sum + Number(l.qty), 0);
      // התעודה הראשונה של ההזמנה נושאת את חומרי העזר שלה (בעלים 2.11: "ראשונה"). בחשבשבת בלבד: לא במלאי ולא בתעודה המודפסת
      const charged = await attachAuxToNote(sql, member.plantId, id, doc.customer);
      const hashLines = await hashLinesFor(sql, member.plantId, id);
      // תעודה שהונפקה בלי קובץ חשבשבת לא ניתנת להנפקה מחדש: כשל כאן מבטל את כל הטרנזקציה, והתעודה נשארת טיוטה
      // מחיר יצוא שלא נכנס לשורה 24: התעודה מונפקת, קובץ ריק, והשליחה לחשבשבת נעצרת בבדיקה (hash-guard) עם הסיבה
      const hash = tryBuildHashMove(hashLines, doc.created_at) ?? { doc: "", prm: "" };
      await sql`
        update deliveries set hash_doc = ${hash.doc}, hash_prm = ${hash.prm}
        where id = ${id}
      `;
      await logDeliveryEvent(member.plantId, id, "issue", `הונפקה · ${issuedQty.toLocaleString("he-IL")} יח׳ נופקו מהמחסן · קובץ חשבשבת נבנה${charged.length ? ` · כולל חיוב חומר עזר: ${charged.join(", ")}` : ""}`, member.displayName, sql);
      return true;
      };
      // בתוך טרנזקציה של מי שקרא: השידור לחשבשבת, המייל האוטומטי והוואטסאפ הם שלו, אחריה
      if (within) return { issued: await issue(within), autoMail: "off" };
      const issued = await (await import("@/lib/mes/pallet-reserve.server")).withReserveReview(() => withTransaction(issue));
      // שידור לחשבשבת על פי דרישה (בעלים 1.11): השרת שולח בפנייה הבאה שלו
      if (issued) await wantHashSync(member.plantId);
      // מייל אוטומטי ותור החתימה בוואטסאפ: לא מכשילים את ההנפקה, ולא נכשלים בשקט (note-after-issue.server, audit 10.12 #11 #22)
      const autoMail: AutoMailOutcome = issued ? await (await import("@/lib/mes/api/note-after-issue.server")).afterNoteIssued(member, id) : "off";
      return { issued, autoMail };
}

/** המשטחים הפנויים של ההזמנה שתעודה מהמשרד בלי סימון לוקחת, בסדר שהיא לוקחת אותם (linkWaitingPallets) */
async function waitingPalletsOf(sql: Sql, plantId: string, orderId: string): Promise<{ id: string; wo_no: string; qty: number }[]> {
  return sql<{ id: string; wo_no: string; qty: number }>`
    select w.id, w.wo_no, (w.qty + coalesce(w.boxed_here, 0))::int as qty from work_orders w join orders o on o.id = w.order_id
    where w.order_id = ${orderId} and w.plant_id = ${plantId} and w.status = 'released' and w.sheet_ups = 0
      -- מחסן סופרמרקט (rules/supply-mode.ts): רק משטח שנאסף למשיכה פתוחה
      and (o.supply_mode = 'mto' or exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where cl.order_id = o.id and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids)))))
      and exists (select 1 from pallets p where p.dest_wo_id = w.id)
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
      and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
      and not exists (select 1 from ship_scan_pallets sp where sp.wo_id = w.id)
      -- נלקחו ממנו קרטונים בטיוטת קרטונים: המשטח שלם רק אחרי שהיא מונפקת או מבוטלת
      and not exists (select 1 from ship_scan_boxes sb where sb.wo_id = w.id)
    order by w.created_at, w.wo_no
  `;
}

/**
 * ספק חיצוני (הבעלים 9.12, 1003481: גם בלי סימון משטחים — "הכמות גדולה ממה שיש בפקע"): לפני בדיקת המלאי, המשטחים שהתעודה תיקח מורדים מהיעד "ישר ללקוח"
 * של הספק (extTakeForNote), כמו בסריקה. linked: משטחים שכבר קשורים לתעודה (חובה — סירוב עם הסיבה). qty: כמות בלי משטחים קשורים — המשטחים
 * הפנויים לפי הסדר של linkWaitingPallets, שלמים עד הכמות; משטח שהספק טיפל בו מדולג (לא נלקח, נשאר "אצל ספק").
 */
async function plantPalletsOffSupplier(sql: Sql, member: Member, orderId: string, qty: number, linked: { id: string; wo_no: string }[] = []): Promise<void> {
  const ext = await import("./ext-route");
  for (const p of linked) await ext.extTakeForNote(sql, member, p);
  let room = qty;
  if (room <= 0) return;
  for (const p of await waitingPalletsOf(sql, member.plantId, orderId)) {
    const q = Number(p.qty);
    if (q <= 0 || q > room) continue;
    try {
      await ext.extTakeForNote(sql, member, p);
    } catch (e) {
      if (e instanceof MesError) continue;
      throw e;
    }
    room -= q;
  }
}

/**
 * תעודה מהמשרד, בלי סריקה (בעלים 16.11: M00127/26 הונפקה על 192482, ו־192482/1/1 ו־192482/1/2 נשארו "בממתין למשלוח" כאילו במחסן —
 * "לתקן את המצב, את המשטחים, ולתקן את הבאג"): המשטחים של ההזמנה שבממתין למשלוח יוצאים בתעודה, כמו בסריקה (delivery_pallets).
 * משטחים שלמים, לפי הסדר, עד הכמות שבתעודה; משטח שלא נכנס כולו נשאר ממתין. לא משטח שכבר בתעודה אחרת או בטיוטת סריקה.
 * בלי זה המשטח נספר כמלאי, ביטול שלו לא נחסם, וסריקה שלו לא אומרת באיזו תעודה יצא. ביטול התעודה מחזיר אותם לממתין, כמו בסריקה.
 */
async function linkWaitingPallets(sql: Sql, plantId: string, id: string, want: Map<string, number>): Promise<void> {
  for (const [orderId, qty] of want) {
    const linked = Number((await sql<{ q: number }>`select coalesce(sum(qty), 0)::int as q from delivery_pallets where delivery_id = ${id} and plant_id = ${plantId} and order_id = ${orderId}`)[0]?.q ?? 0);
    let room = qty - linked;
    if (room <= 0) continue;
    const pallets = await waitingPalletsOf(sql, plantId, orderId);
    for (const p of pallets) {
      const q = Number(p.qty);
      if (q <= 0 || q > room) continue;
      await sql`
        insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty, cartons)
        values (${id}, ${p.id}, ${plantId}, ${p.wo_no}, ${orderId}, ${q}, 0)
      `;
      room -= q;
    }
  }
}

/**
 * המשטחים של כל שורה בהנפקה (the owner 1.12, M00317/26: שתי שורות הודפסו "3 משטחים" כל אחת). הטופס הציע לשורה את כל המשטחים שהגיעו למחסן להזמנה,
 * גם כאלה שיצאו בתעודה קודמת, והמספר נשמר כך. כאן: המשטחים השונים שנקשרו לתעודה לאותה הזמנה ופקע (linkedPalletCounts), כשהם מסתכמים לכמות השורה.
 * לא ידוע — נשאר מה שנשמר. תעודה מלפני 2.11 (pack_by_line false) לא נוגעים. הכותרת (pallets) רק בתעודה של שורה אחת, כמו packTotals.
 */
async function syncLinePallets(sql: Sql, plantId: string, id: string): Promise<void> {
  const lines = await sql<{ id: string; order_id: string; job_no: string; qty: number; pallets: number; pack_by_line: boolean }>`
    select id, order_id, job_no, qty, pallets, pack_by_line from delivery_lines
    where delivery_id = ${id} and delivery_id in (select id from deliveries where plant_id = ${plantId}) order by id
  `;
  if (!lines.length || !lines.every((l) => l.pack_by_line)) return;
  const linked = await sql<{ wo_no: string; order_id: string; qty: number }>`
    select dp.wo_no, dp.order_id, dp.qty from delivery_pallets dp
    where dp.delivery_id = ${id} and dp.plant_id = ${plantId}
      and not exists (select 1 from delivery_boxes b where b.delivery_id = dp.delivery_id and b.wo_id = dp.wo_id)
  `;
  const counts = linkedPalletCounts(lines, linked);
  for (const [i, line] of lines.entries()) {
    const n = counts[i];
    if (n !== null && n !== undefined && n !== Number(line.pallets)) await sql`update delivery_lines set pallets = ${n} where id = ${line.id}`;
  }
  if (lines.length === 1 && counts[0] != null) await sql`update deliveries set pallets = ${counts[0]} where id = ${id} and plant_id = ${plantId}`;
}

/**
 * ביטול תעודת משלוח: לא מחיקה. הסטטוס 'מבוטלת', נשמרים מי/מתי/למה, והכמות חוזרת למחסן
 * לפי תנועות הניפוק המקוריות של התעודה. כל הבדיקות וההחזרה ב־cancelDeliveriesCore.
 */
export const cancelDelivery = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), reason: str(o.reason, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ docs: number; returned: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      return cancelDeliveriesCore(member, [data.id], data.reason);
    });
  });

/** קליטת התעודה החתומה שחזרה מהלקוח. */
export const attachPod = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      id: str(o.id, 80),
      name: str(o.name, 180),
      mime: str(o.mime, 80),
      data: str(o.data, 6_000_001),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.id || !data.data) throw new MesError("חסר הקובץ החתום");
      if (data.data.length > 6_000_000) throw new MesError("הקובץ החתום גדול מדי. עד כ־4.5MB");
      const sql = await getSql();
      const pod = await import("@/lib/mes/files/pod-store.server");
      // סוג לפי התוכן (PNG / JPEG / WEBP / HEIC / PDF) ותקרת גודל; ההעלאה ל־Blob לפני העדכון, ובכל כשל האובייקט נמחק
      const type = pod.checkPodUpload(data.data);
      const podData = await pod.storePod(member.plantId, data.id, data.data);
      try {
        const rows = await sql<{ id: string }>`
          update deliveries
          set pod_name = ${data.name || "תעודה חתומה"}, pod_mime = ${type.mime}, pod_data = ${podData}
          where id = ${data.id} and plant_id = ${member.plantId} and status = 'issued'
          returning id
        `;
        if (!rows[0]) throw new MesError("אפשר לקלוט תעודה חתומה רק אחרי שהתעודה הונפקה");
        await logDeliveryEvent(member.plantId, data.id, "pod", `נקלטה תעודה חתומה: ${data.name || "קובץ"}`, member.displayName);
      } catch (e) {
        await pod.discardPod([podData]);
        throw e;
      }
      return true;
    });
  });

/**
 * המשטחים של ההזמנה בממתין למשלוח שיושבים בשלמותם על תעודות שלה שנמסרו (status 'shipped'): סך הכמות שלהם בתעודות האלה
 * מכסה את כמות המשטח. תעודה שנמסרה חלקית (מסירה חלקית, LOGIX שלב 3: delivered_qty קטן מהשורה) לא נחשבת — לא ידוע מאיזה משטח
 * חזרה היתרה, אז המשטחים שלה נשארים פתוחים כמו קודם.
 */
async function wholeOnShippedNotes<T extends { id: string; qty: number }>(sql: Sql, plantId: string, orderId: string, open: T[]): Promise<T[]> {
  if (!open.length) return [];
  const rows = await sql<{ wo_id: string; qty: number }>`
    select dp.wo_id, sum(dp.qty)::int as qty
    from delivery_pallets dp join deliveries d on d.id = dp.delivery_id and d.plant_id = dp.plant_id
    where dp.plant_id = ${plantId} and d.status = 'shipped'
      and dp.wo_id in (select jsonb_array_elements_text(${JSON.stringify(open.map((j) => j.id))}::jsonb))
      and not exists (
        select 1 from delivery_lines l
        where l.delivery_id = d.id and l.order_id = ${orderId} and l.delivered_at is not null and coalesce(l.delivered_qty, 0) < l.qty
      )
    group by dp.wo_id
  `;
  const onNotes = new Map(rows.map((r) => [r.wo_id, Number(r.qty)]));
  return open.filter((j) => {
    const q = onNotes.get(j.id);
    return q !== undefined && q >= Number(j.qty);
  });
}

/**
 * אחרי שכל הכמות שהגיעה למחסן נשלחה ונקלטה עליה תעודה חתומה, הפקע סוגרת.
 * בלי זה היא נשארת «ממתינה למשלוח» לנצח: נספרת בתור התחנה, ובסקירה היא מופיעה כאיחור.
 * לפני שהכל יצא (הבעלים 13.12): נסגר כל משטח שיושב בשלמותו על תעודה של ההזמנה שנמסרה (wholeOnShippedNotes), והשאר ממתין.
 */
/**
 * how: how the note was taken in, as afterSigned got it ("סומנה כנמסרה: סופק לפי חשבשבת", "נחתמה בקישור", ...). WO 1003517/1 (the owner 7.12):
 * the closing movement said "תעודה חתומה נקלטה" for a note the Hashavshevet check had only marked delivered, with no signature.
 */
export async function closeShippedJobs(plantId: string, userId: string, deliveryId: string, sql: Sql, how = "תעודה חתומה נקלטה"): Promise<{ woNo: string; createdAt: string }[]> {
  const orders = await sql<{ order_id: string }>`
    select distinct order_id from delivery_lines where delivery_id = ${deliveryId} and delivery_id in (select id from deliveries where plant_id = ${plantId})
  `;
  const skippedAll: { woNo: string; createdAt: string }[] = [];
  const problems = new Set<string>();
  for (const { order_id: orderId } of orders) {
    const found = await sql<JobForOutput & { step_id: string; wo_no: string }>`
      select w.id, w.wo_no, w.legacy_no, w.status, (w.qty + w.boxed_here) as qty, w.qty_in_sheets, w.sheet_cut, o.per_sheet, s.id as step_id,
             (select count(*)::int from wo_parts p where p.parent_wo_id = w.id) as parts
      from work_orders w
      join orders o on o.id = w.order_id
      join route_steps s on s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active'
      where w.order_id = ${orderId} and w.plant_id = ${plantId} and w.status = 'released' and w.sheet_ups = 0
    `;
    // סגירת יתרה לא סוגרת משטח שנוצר אחרי התעודה האחרונה של ההזמנה (rules/pallet-reopen.ts, CTO 23.11): מדלגים עליו ורושמים
    const made = await sql<{ id: string; created_at: string }>`
      select p.dest_wo_id as id, max(p.created_at)::text as created_at from pallets p
      where p.plant_id = ${plantId} and p.dest_wo_id in (select jsonb_array_elements_text(${JSON.stringify(found.map((j) => j.id))}::jsonb)) group by p.dest_wo_id
    `;
    const lastNote = (
      await sql<{ at: string | null }>`
        select max(d.issued_at)::text as at from deliveries d join delivery_lines l on l.delivery_id = d.id
        where l.order_id = ${orderId} and d.plant_id = ${plantId} and d.status <> 'cancelled' and coalesce(d.kind, 'note') <> 'charge'
      `
    )[0]?.at ?? null;
    const createdOf = new Map(made.map((m) => [m.id, m.created_at]));
    const late = lateRemainders(found.filter((j) => createdOf.has(j.id)).map((j) => ({ woId: j.id, woNo: j.wo_no, createdAt: createdOf.get(j.id)! })), lastNote);
    const skip = new Set(late.skipped.map((p) => p.woId));
    const open = found.filter((j) => !skip.has(j.id));
    for (const p of late.skipped) skippedAll.push({ woNo: p.woNo, createdAt: p.createdAt });
    // תאריך שלא ניתן לקרוא: לא סוגרים את המשטחים האלה, והסיבה נרשמת על התעודה לבדיקה ידנית
    if (late.problem) problems.add(late.problem === "last-note-date" ? "תאריך התעודה האחרונה של ההזמנה לא תקין" : "יש משטח בלי תאריך יצירה תקין");
    if (open.length === 0) continue;
    const shipped = await sql<{ qty: number }>`
      -- מסירה חלקית (LOGIX שלב 3): נשלח = מה שנמסר; היתרה חזרה למלאי והפקע נשארת פתוחה איתה
      select coalesce(sum(case when l.delivered_at is not null then l.delivered_qty else l.qty end), 0)::int as qty
      from delivery_lines l join deliveries d on d.id = l.delivery_id
      where l.order_id = ${orderId} and d.plant_id = ${plantId} and d.status = 'shipped'
    `;
    // פקע מהישנה: מה שיוצר, ולא מה שנפתח. אחרת היא לא נסגרת אף פעם (190814: נפתחה ל־111,000, יוצרו 86,630)
    const readyOf = await readyQtyOf(sql, open);
    const waiting = open.reduce((sum, row) => sum + (readyOf.get(row.id)?.upTo ?? 0), 0);
    // «נשלח» כולל את מה שכבר ירד מפקעות בנות שנסגרו. סוגרים רק כשכל מה שממתין כאן כבר יצא.
    const doneKids = await sql<{ qty: number }>`
      select coalesce(sum(w.qty), 0)::int as qty from work_orders w
      where w.order_id = ${orderId} and w.plant_id = ${plantId} and w.status = 'done' and w.sheet_ups = 0
        and not exists (select 1 from route_steps s where s.work_order_id = w.id and s.status in ('active', 'pending'))
    `;
    // עוד לא הכל יצא: נסגר רק משטח שיושב בשלמותו על תעודה של ההזמנה שנמסרה. בלי זה משטח שיצא נשאר «ממתין למשלוח» כל עוד משטח
    // אחר של אותה הזמנה מחכה (הבעלים 13.12, ההתאמה מול חשבשבת: 106 משטחים על תעודות שנמסרו נשארו פתוחים שבועות)
    const all = Number(shipped[0]?.qty ?? 0) >= waiting + Number(doneKids[0]?.qty ?? 0);
    const toClose = all ? open : await wholeOnShippedNotes(sql, plantId, orderId, open);
    for (const wo of toClose) {
      const snap = await captureSnap(plantId, wo.id, sql);
      await sql`update route_steps set status = 'done' where id = ${wo.step_id} and status = 'active'`;
      await sql`update work_orders set status = 'done' where id = ${wo.id} and status = 'released'`;
      await writeMovement(plantId, wo.id, userId, "shipped", `נשלחה ללקוח · ${how}`.slice(0, 300), snap, sql);
    }
  }
  if (skippedAll.length) await logDeliveryEvent(plantId, deliveryId, "ship", `לא נסגרו (${problems.size ? `${[...problems].join("; ")} — לבדיקה ידנית` : "נוצרו אחרי התעודה האחרונה של ההזמנה"}): ${skippedAll.map((p) => p.woNo).join(", ")}`.slice(0, 480), "מערכת", sql);
  return skippedAll;
}

/** העבודה נשלחה בפועל רק אחרי שחזרה תעודה חתומה. */
export const confirmShipped = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      // סימון "נשלחה", הלוג וסגירת הפקעות — יחד או בכלל לא
      return withTransaction(async (sql) => {
        const rows = await sql<{ id: string }>`
          update deliveries
          set status = 'shipped', shipped_at = now(), shipped_by_name = ${member.displayName}
          where id = ${id} and plant_id = ${member.plantId} and status = 'issued' and pod_name <> ''
          returning id
        `;
        if (!rows[0]) throw new MesError("קודם קולטים את התעודה החתומה");
        await logDeliveryEvent(member.plantId, id, "ship", "סומנה כנשלחה · נמסרה ללקוח", member.displayName, sql);
        await closeShippedJobs(member.plantId, member.userId, id, sql);
        await (await import("@/lib/mes/stock-calloff.server")).syncShippedCalloffs(sql, member.plantId);
        await (await import("@/lib/mes/pallet-reserve.server")).claimPallets(sql, member.plantId, { kind: "delivered", deliveryIds: [id] }, member.displayName);
        return true;
      });
    });
  });

/**
 * קליטת תעודה חתומה — פעולה אחת: הקובץ (סריקה / צילום / PDF) נשמר, התעודה מסומנת "נשלחה" (נמסרה ללקוח),
 * ונרשמת תנועה בפקעות של ההזמנות בתעודה. כשכל הכמות שבמחסן יצאה, הפקע נסגרת ויוצאת מ"ממתין למשלוח"
 * (closeShippedJobs, אותה לוגיקה כמו קודם). משלוח חלקי: הפקע נשארת עם היתרה, והתנועה מתעדת מה נמסר.
 *
 * עדכון הסטטוס + הקובץ + הלוג בפקודה אחת: לחיצה כפולה או שתי קליטות במקביל לא קולטות פעמיים.
 */
export const receiveSignedNote = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      id: str(o.id, 80),
      name: str(o.name, 180),
      mime: str(o.mime, 80),
      data: str(o.data, 6_000_001),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ closedJobs: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.id || !data.data) throw new MesError("חסר הקובץ של התעודה החתומה");
      if (data.data.length > 6_000_000) throw new MesError("הקובץ גדול מדי (עד כ־4.5MB). צלמו שוב או שמרו PDF קטן יותר");
      const fileName = data.name || "תעודה חתומה";
      // העלאה ל־Blob לפני העסקה (לא מחזיקים נעילות בזמן העלאה). כשל בעסקה משאיר קובץ יתום ב־Blob: זול, ואין שורה יתומה
      const pod = await import("@/lib/mes/files/pod-store.server");
      const type = pod.checkPodUpload(data.data); // סוג לפי התוכן, לא לפי מה שהדפדפן הצהיר; תקרת גודל
      const podData = await pod.storePod(member.plantId, data.id, data.data);
      // הקובץ, הסטטוס, הלוג, התנועות בפקעות וסגירת הפקעות — פעולה אחת. כשל באמצע = התעודה נשארת "הונפקה" בלי קובץ, והאובייקט שהועלה נמחק
      try {
      return await withTransaction(async (sql) => {
      const rows = await sql<{ id: string; doc_no: string }>`
        with upd as (
          update deliveries
          set pod_name = ${fileName}, pod_mime = ${type.mime}, pod_data = ${podData},
              status = 'shipped', shipped_at = now(), shipped_by_name = ${member.displayName}
          where id = ${data.id} and plant_id = ${member.plantId} and status = 'issued' and pod_name = ''
          returning id, doc_no
        ),
        ev as (
          insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
          select ${crypto.randomUUID()}, ${member.plantId}, upd.id, 'ship',
                 ${`נקלטה תעודה חתומה (${fileName}) · נמסרה ללקוח`}, ${member.displayName}
          from upd
        )
        select id, doc_no from upd
      `;
      const doc = rows[0];
      if (!doc) {
        const now = await sql<{ status: string; pod_name: string }>`
          select status, pod_name from deliveries where id = ${data.id} and plant_id = ${member.plantId}
        `;
        const cur = now[0];
        if (!cur) throw new MesError("תעודת המשלוח לא נמצאה");
        if (cur.status === "cancelled") throw new MesError("התעודה מבוטלת. אי אפשר לקלוט עליה תעודה חתומה");
        if (cur.status === "draft") throw new MesError("קודם מנפיקים ומדפיסים את התעודה, ורק אחרי שהלקוח חותם קולטים אותה");
        throw new MesError(`כבר נקלטה תעודה חתומה (${cur.pod_name || "קובץ"}) והתעודה סומנה כנשלחה`);
      }
      return { closedJobs: (await afterSigned(member.plantId, member.userId, doc, "תעודה חתומה נקלטה", sql)).woNos };
      });
      } catch (e) {
        await pod.discardPod([podData]);
        throw e;
      }
    });
  });

/**
 * מה שקורה אחרי שתעודה נחתמה, מהמשרד או מהטלפון: תנועה בפקעות, וסגירה של פקע שכל הכמות שלה יצאה.
 * נעילת ההזמנות: שתי חתימות באותו רגע על שתי תעודות של אותה הזמנה לא מפספסות את הסגירה.
 */
export async function afterSigned(plantId: string, userId: string, doc: { id: string; doc_no: string }, how: string, sql: Sql, byName = ""): Promise<{ ids: string[]; woNos: string[] }> {
      const label = docLabel(doc.doc_no);
      // מחסן סופרמרקט: התעודה נחתמה (shipped); משיכה שכל התעודות שלה נחתמו הופכת ל-shipped. בכל מסלולי החתימה והסגירה, לא בקריאת המסך
      await (await import("@/lib/mes/stock-calloff.server")).syncShippedCalloffs(sql, plantId);
      const ids = await sql<{ order_id: string }>`select distinct order_id from delivery_lines where delivery_id = ${doc.id} and delivery_id in (select id from deliveries where plant_id = ${plantId})`;
      await sql`select id from orders where plant_id = ${plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(ids.map((i) => i.order_id).sort())}::jsonb)) order by id for update`;
      // מסירה חלקית שהנהג רשם (LOGIX שלב 3): היתרה חוזרת למלאי לפני התנועות והסגירה. בלי רישום כזה (המתג כבוי) — לא עושה כלום
      await (await import("@/lib/mes/logix-partial.server")).applyPartial(sql, plantId, userId, byName || how.slice(0, 80), doc.id);
      // נמסר = מה שנמסר בפועל כשהוחלה מסירה חלקית (delivered_at), אחרת כל השורה — כמו תמיד
      const lines = await sql<{ order_id: string; qty: number; job_no: string }>`
        select order_id, sum(case when delivered_at is not null then delivered_qty else qty end)::int as qty, min(job_no) as job_no from delivery_lines
        where delivery_id = ${doc.id} and delivery_id in (select id from deliveries where plant_id = ${plantId}) group by order_id
      `;
      for (const line of lines) {
        const open = await sql<{ id: string }>`
          select w.id from work_orders w
          join route_steps s on s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active'
          where w.order_id = ${line.order_id} and w.plant_id = ${plantId} and w.status = 'released' and w.sheet_ups = 0
        `;
        for (const wo of open) {
          const snap = await captureSnap(plantId, wo.id, sql);
          await writeMovement(
            plantId,
            wo.id,
            userId,
            "delivered",
            `${how} · ${label} · ${Number(line.qty).toLocaleString("he-IL")} יח׳ נמסרו ללקוח`,
            snap,
            sql,
          );
        }
      }
      const before = await sql<{ wo_no: string; id: string }>`
        select w.id, w.wo_no from work_orders w
        where w.plant_id = ${plantId} and w.status = 'released'
          and w.order_id in (select order_id from delivery_lines where delivery_id = ${doc.id})
      `;
      await closeShippedJobs(plantId, userId, doc.id, sql, how);
      const after = await sql<{ id: string }>`
        select id from work_orders where plant_id = ${plantId} and status = 'done'
          and id in (select jsonb_array_elements_text(${JSON.stringify(before.map((b) => b.id))}::jsonb))
      `;
      const closed = new Set(after.map((a) => a.id));
      // LOGIX שלב 1, צל: התעודה נמסרה, תביעת התעודה על המשטחים משתחררת. מתג כבוי: קריאה אחת של המתג ותו לא
      await (await import("@/lib/mes/pallet-reserve.server")).claimPallets(sql, plantId, { kind: "delivered", deliveryIds: [doc.id] }, byName || how.slice(0, 80));
      return { ids: [...closed], woNos: before.filter((b) => closed.has(b.id)).map((b) => b.wo_no) };
}

/**
 * מה יקרה בשליחה לחשבשבת, לפני שהיא קורית (CTO 24.11.2026, תוכנית C: "detected early"): אותם תיקונים (rules/hash-fit) ואותה בדיקה
 * (rules/hash-guard) של הריצה, על הנתונים כמו שהם עכשיו. hold — מה שיעצור את התעודה; fixed — מה שיתוקן בדרך, עם הערה. מחיר 0 לא כאן: יש
 * לו סימון משלו על השורה (PriceMissingNote), ובשליחה המחיר נלקח קודם מההזמנה בחשבשבת. חשבון / כרטיס פריט חדשים — הערה בלבד: הסוכן מחפש
 * את הלקוח לפי השם ופותח מה שחסר לפני התעודה. "מוכר בחשבשבת" לפריט: מהקטלוג הישן (origin ריק), או שכבר היה בתעודה שנקלטה
 */
export type HashPreview = { hold: string[]; fixed: string[]; newAccount: boolean; newItems: string[] };

export async function hashPreviewOf(sql: Sql, plantId: string, id: string, customerNo: string): Promise<HashPreview> {
  const prepared = prepareNote(await hashLinesFor(sql, plantId, id));
  const key = customerNo.trim() || "new";
  const guard = guardNote(prepared.lines.map((l) => ({ ...l, customerKey: key })), {});
  const codes = [...new Set(prepared.lines.map((l) => clean(l.itemCode)).filter((c) => !isNoItemCode(c)))];
  const known = codes.length
    ? await sql<{ code: string }>`
        select x.code from jsonb_array_elements_text(${JSON.stringify(codes)}::jsonb) as x(code)
        where exists (select 1 from items i where i.plant_id = ${plantId} and i.item_code = x.code and i.origin = '')
           or exists (
             select 1 from delivery_lines dl join deliveries d on d.id = dl.delivery_id
             where d.plant_id = ${plantId} and d.hash_status = 'imported' and dl.item_code = x.code
           )
      `
    : [];
  const have = new Set(known.map((k) => k.code));
  // תיאור מעל 100 נכתב בקובץ ב־100 התווים הראשונים (CTO 25.11): זו אזהרת הבדיקה (NAME_CUT), לא תיקון של prepareNote — וגם היא "יתוקן בשליחה"
  const cut = guard.warn.filter((w) => w.startsWith(NAME_CUT));
  return { hold: guard.hard ?? [], fixed: [...prepared.fixed, ...cut], newAccount: !customerNo.trim(), newItems: codes.filter((c) => !have.has(c)) };
}

/**
 * שורות קובץ חשבשבת של תעודה, מהנתונים כמו שהם עכשיו: מסמך 21 (תעודת משלוח סוכן) או 135 ללקוח חו״ל, מספר הלקוח מהכרטיס (= מפתח החשבון בחשבשבת),
 * מחיר ההזמנה ותאריך התעודה. בהנפקה ובייצוא לחשבשבת (api/hash-export) — אותו קובץ.
 */
/** הסימון מפתיחת ההזמנה לשורת הקובץ: { hashCard } רק כשיש */
const hashCardOf = (v: unknown): Pick<HashLine, "hashCard"> => {
  const mark = hashCardMark(v);
  return mark ? { hashCard: mark } : {};
};

export async function hashLinesFor(sql: Sql, plantId: string, id: string): Promise<HashLine[]> {
  const doc = (
    await sql<{ doc_no: string; customer: string; ship_address: string; ship_note: string; ship_contact: string; ship_phone: string; weight_kg: number | string | null; incoterms: string | null; note_hide: string[] | null; created_at: string }>`
      select doc_no, customer, coalesce(print_ship_to, ship_address) as ship_address, ship_note, ship_contact, ship_phone, weight_kg, incoterms, note_hide, (doc_date::text || 'T12:00:00Z') as created_at
      from deliveries where id = ${id} and plant_id = ${plantId}
    `
  )[0];
  if (!doc) return [];
  const lines = await sql<{
    item_code: string;
    line_code: string;
    description: string;
    qty: number;
    delivered_zero: boolean;
    order_no: string;
    job_no: string;
    spec: string;
    order_code: string | null;
    order_id: string;
    note_qty: number;
    pallets: number;
    per_carton: number;
    cartons: number;
    pack_by_line: boolean;
    pallet_no: string | null;
    pack_split: string | null;
    lot: string | null;
  }>`
    -- מסירה חלקית שהוחלה בחתימה (LOGIX שלב 3, delivered_at): לחשבשבת עובר מה שנמסר. בלי מסירה חלקית — qty, כמו תמיד.
    -- שורת תעודה בלי מק״ט ("—" נשמר בהזמנה בלי מק״ט): המק״ט של שורת ההזמנה עכשיו — מי שמשלים אותו בחלון ההזמנה משחרר את התעודה (CTO 24.11)
    select (case when btrim(l.item_code) in ('', '—') then o.item_code else l.item_code end) as item_code, l.item_code as line_code,
           l.description, (case when l.delivered_at is not null then l.delivered_qty else l.qty end) as qty,
           (l.delivered_at is not null and coalesce(l.delivered_qty, 0) = 0) as delivered_zero,
           l.order_no, l.job_no, o.spec, o.order_code,
           l.order_id, l.qty as note_qty, l.pallets, l.per_carton, l.cartons, l.pack_by_line, l.pallet_no, l.pack_split,
           -- "פרטים" של השורה כמו בתעודה (readDelivery): מה שנכתב בשורת התעודה, אחרת "פרטים" של שורת ההזמנה — לעמודת "פרטים" בחשבשבת (the owner 25.11)
           coalesce(nullif(l.details, ''), o.lot) as lot
    from delivery_lines l
    join orders o on o.id = l.order_id
    where l.delivery_id = ${id}
    order by l.job_no
  `;
  // חומר עזר שחויב בתעודה הזו: שורה נוספת באותו מסמך בחשבשבת, בלי מפתח חליפי (המבלט שייך למוצר, לא ל־SH02)
  const auxes = await auxOnNotes(sql, plantId, [id]);
  const cards = await sql<{
    customer_no: string;
    contact: string;
    phone: string;
    email: string;
    address: string;
    city: string;
    foreign_customer: boolean;
    currency: string;
  }>`
    select customer_no, contact, phone, email, address, city, foreign_customer, currency
    from customers
    where plant_id = ${plantId} and name = ${doc.customer}
    limit 1
  `;
  const card = cards[0];
  // לקוח חו״ל לפי הכרטיס, גם בפקע מהמערכת הישנה שבהזמנה שלה אין סימון. כל התעודה מאותו סוג: PRM אחד לקובץ
  const foreign = Boolean(card?.foreign_customer) || lines.some((line) => parseSpec(line.spec).foreign === "כן") || auxes.some((a) => parseSpec(a.spec).foreign === "כן");
  // תעודת חו״ל בלבד: המשקל הכולל (Stock.ExtraText2, כמו בתעודה 80310) ו־Ship To (רק כשהדגל דולק). תעודה מקומית: כלום, והקובץ שלה לא משתנה
  const weightKg = Number(doc.weight_kg);
  let weight = foreign && Number.isFinite(weightKg) && weightKg > 0 ? String(Math.round(weightKg * 1000) / 1000) : "";
  // Inco Terms של התעודה (מהכרטיס כשהונפקה, ניתן לשינוי בתעודה; כמו ב־Packing List) → Stock.ExtraText3, כדי שיעבור לחשבונית (the owner 26.11). חו״ל בלבד
  const incoterms = foreign ? (doc.incoterms ?? "").trim() : "";
  // הפוטר של כל התעודה, כמו שמודפס ב־Packing List (rules/packing-list.ts): סך קרטונים, יח׳ בקרטון משותפות, ומספר המשטחים השונים. תעודת חו״ל בלבד
  let footer: HashLine["footer"];
  // שם השורה בתעודת יצוא (the owner 8.12, חשבונית 10353): התיאור + מה שה־Packing List מדפיס מתחתיו (packingLineViews, אותו מנסח), רק בתעודה מ־PALLET_NAME_FROM
  let packText: string[] = [];
  if (foreign && lines.length) {
    const scanned = await sql<{ wo_no: string; order_id: string; qty: number; cartons: number }>`
      select dp.wo_no, dp.order_id, dp.qty, dp.cartons from delivery_pallets dp
      where dp.delivery_id = ${id} and not exists (select 1 from delivery_boxes b where b.delivery_id = dp.delivery_id and b.wo_id = dp.wo_id)
    `;
    const packIn = lines.map((l) => ({
      qty: Number(l.note_qty),
      perCarton: Number(l.per_carton) || 0,
      cartons: Number(l.cartons) || 0,
      pallets: Number(l.pallets) || 0,
      palletNo: l.pallet_no ?? "",
      packSplit: l.pack_split ?? "",
      packByLine: Boolean(l.pack_by_line),
      palletRows: palletRowsOf({ order_id: l.order_id, job_no: l.job_no, qty: l.note_qty, pallets: Number(l.pallets) || 0, pack_by_line: Boolean(l.pack_by_line) }, scanned),
    }));
    footer = noteFooter(packIn);
    if (palletsInName(doc.created_at)) {
      packText = packingLineViews(packIn, 0).map(packingLineText);
      // "Quant. per box" ריק כשיש בתעודה יותר מפריט אחד או יותר מכמות אחת בקרטון (the owner 8.12, אפשרות ב׳). פריט אחד בכמות אחת — הערך כמו היום
      const items = new Set(lines.map((l) => hashItemCode(l.item_code).trim().toLowerCase())).size;
      const perCartons = new Set(lines.map((l) => Math.round(Number(l.per_carton) || 0))).size;
      if (footer.boxes > 0 && (items > 1 || perCartons > 1)) footer = { ...footer, perBox: 0, perBoxBlank: true };
    }
  }
  // מה שסומן "לא להציג" בתעודת הייצוא (הבעלים 17.12, note_hide) לא נשלח גם לחשבונית: התעודה והחשבונית מתאימות
  const hide = cleanNoteHide(doc.note_hide);
  if (hide.length && footer) ({ footer, weight } = hashFooterShown(footer, weight, hide));
  else if (hide.includes("weight")) weight = "";
  // כתובת בכמה שורות (24.11): לקובץ חשבשבת בשורה אחת, מופרדת בפסיק — שום \n לא מגיע לקובץ ברוחב קבוע
  const shipTo = foreign && EXPORT_FIELDS.shipTo ? addressOneLine(doc.ship_address) : "";
  // "מס' הזמנה פנימי" (שורה 51): מספר הפקע, רק כשהמתג דולק — בלעדיו הקובץ באורך שהקליטה האוטומטית מכירה (hash-guard internalOrderOn)
  const internal = internalOrderOn();
  const moves = lines.map((line, index) => {
    const spec = parseSpec(line.spec);
    const price = Number(spec.unitPrice);
    const named = nameWithPallets(line.description, packText[index] ?? "");
    const nameRemark = named.remark ? [`${named.remark} (${line.item_code.trim()}, פקע ${line.job_no})`] : [];
    const lineCodeRemark = line.line_code !== line.item_code && !isNoItemCode(hashItemCode(line.item_code)) ? [`מק״ט ${line.item_code.trim()} מההזמנה (פקע ${line.job_no}): בשורת התעודה לא היה מק״ט`] : [];
    return {
      customerKey: card?.customer_no || doc.customer,
      customerName: doc.customer,
      address: addressOneLine(doc.ship_address || card?.address || ""),
      city: card?.city || "",
      phone: doc.ship_phone || card?.phone || "",
      email: card?.email || "",
      contact: doc.ship_contact || card?.contact || "",
      docNo: hashDocNumber(doc.doc_no),
      // הזמנת הלקוח של השורה (כמו בתעודה: מספר ההזמנה, אחרת poRef) — במלואה ל"הזמנת לקוח:", ומספר בלבד לאסמכתא 2
      orderRef: hashOrderRef(line.order_no || spec.poRef),
      customerOrder: line.order_no || spec.poRef || "",
      date: doc.created_at,
      details: `תעודת משלוח ${doc.doc_no}${doc.ship_note ? ` ${doc.ship_note}` : ""}`,
      itemCode: hashItemCode(line.item_code),
      // המבלט מתיאור הפריט כמפתח חליפי — כמו המפתחות של איש ה־IT לשעבר בחשבשבת (Dot165931)
      altKey: hashDieKey(line.description),
      itemName: named.name,
      // כרטיס פריט חדש נפתח בשם הפריט, בלי פירוט המשטחים של התעודה הזו
      ...(named.name !== line.description ? { cardName: line.description } : {}),
      qty: Number(line.qty),
      price: Number.isFinite(price) ? price : 0,
      currency: orderCurrency({ foreign: foreign ? "כן" : "", currency: spec.currency || card?.currency }),
      foreign,
      jobNo: line.job_no,
      // מה שנקבע בפתיחת ההזמנה לעמודת "פרטים" בחשבשבת (עד 20, the owner 16.12), כל עוד הפרטים לא השתנו; אחרת הפרטים (hash-fit חותך ומעיר)
      lineDetails: hashLineDetails(noteLineDetails(line.lot), spec),
      ...(internal ? { internalOrder: internalOrderNo(line.job_no) } : {}),
      lineNo: index + 1,
      weight,
      incoterms,
      shipTo,
      footer,
      // "לא לפתוח כרטיס" מפתיחת ההזמנה: שלב הכרטיסים מכבד אותו (hash-sync.server.ts). רק כשיש סימון — שורה בלי סימון נשארת כמו שהייתה
      ...hashCardOf(spec.hashCard),
      ...(lineCodeRemark.length || nameRemark.length ? { remarks: [...lineCodeRemark, ...nameRemark] } : {}),
      ...(line.delivered_zero ? { deliveredZero: true } : {}),
      // 0 שהוקלד הוא מחיר (CTO 24.11, M00199); ריק — חסר מחיר
      ...(!(price > 0) ? { priceMissing: noPrice(spec.unitPrice) } : {}),
    };
  });
  const auxMoves = auxes.map((aux, index) => {
    const spec = parseSpec(aux.spec);
    const price = auxPrice(spec.unitPrice);
    // הזמנת הלקוח והפקע — של שורת הייצור מאותה הזמנה באותה תעודה: כך השורות מתאימות זו לזו בחשבונית
    const sibling = lines.find((line) => line.order_code && line.order_code === aux.orderCode);
    const orderNo = sibling?.order_no || aux.orderNo || spec.poRef || "";
    return {
      customerKey: card?.customer_no || doc.customer,
      customerName: doc.customer,
      address: addressOneLine(doc.ship_address || card?.address || ""),
      city: card?.city || "",
      phone: doc.ship_phone || card?.phone || "",
      email: card?.email || "",
      contact: doc.ship_contact || card?.contact || "",
      docNo: hashDocNumber(doc.doc_no),
      orderRef: hashOrderRef(orderNo),
      customerOrder: orderNo,
      date: doc.created_at,
      details: lines.length ? `תעודת משלוח ${doc.doc_no}${doc.ship_note ? ` ${doc.ship_note}` : ""}` : `חיוב חומר עזר ${doc.doc_no}`,
      itemCode: hashItemCode(aux.itemCode),
      altKey: "",
      itemName: aux.description,
      cardName: aux.cardName || aux.description,
      qty: aux.qty,
      price: Number.isFinite(price) ? price : 0,
      currency: orderCurrency({ foreign: foreign ? "כן" : "", currency: spec.currency || card?.currency }),
      foreign,
      jobNo: sibling?.job_no ?? "",
      ...(internal ? { internalOrder: internalOrderNo(sibling?.job_no) } : {}),
      lineNo: lines.length + index + 1,
      weight,
      incoterms,
      shipTo,
      footer,
      aux: true,
      ...hashCardOf(spec.hashCard),
    };
  });
  return [...moves, ...auxMoves];
}
