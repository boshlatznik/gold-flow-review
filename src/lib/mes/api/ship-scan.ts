/**
 * סריקת משטחים לטיוטת תעודת משלוח (משתמש, 19.10.2026: "המחסנאי סורק במצלמת הטלפון את ברקוד השילוט של משטח
 * שנמצא בממתין למשלוח. כל סריקה נכנסת לטיוטת תעודה. בסיום הוא מאשר, ויוצאת תעודת משלוח אחת על כל מה שנסרק").
 *
 * • המשטח = תת־הפקע שעומדת ב"ממתין למשלוח" (work_orders, הצעד הפעיל ship). הברקוד בשלט = מספר תת־הפקע.
 * • טיוטה לכל הזמנה ולכל משתמש, בשרת (ship_scans, בעלים 9.11: "הזמנות שונות צריכות לייצר מספר טיוטות כמספר ההזמנות, אפילו אם זה אותו לקוח").
 *   משטח בטיוטה — רק באחת (ship_scan_pallets, wo_id ייחודי).
 * • דחיות קשיחות: לא בממתין · כבר נסרק · יצא בתעודה · בטיוטה של מישהו אחר · לא נמצא.
 *   אותה הזמנה, יעד אחר — שואלים פעם אחת (ברירת מחדל: לא לערבב יעדים).
 * • אישור: שורה לכל פקע + מק״ט (rules/ship-scan.foldLines); כמות, קרטונים ומשטחים = מה שנסרק; משקל = קרטונים ×
 *   משקל הקרטון של המק״ט (נשאל פעם אחת ונשמר). התעודה נוצרת ומונפקת באותה דרך כמו תעודה רגילה (issueDeliveryCore).
 * • מנהל אדמיניסטרציה ובעלים מפיקים כל טיוטה גם מהמשרד (בעלים 4.11): אותה סגירה (confirmScanCore), עם מה שנסרק עד עכשיו.
 * • ומסירים ממנה משטח או פריט (removeDraftItem, בעלים 5.11). הסריקה של העובד נשארת פתוחה.
 * • ביטול תעודה (cancelDeliveriesCore) מחזיר את המשטחים לממתין — הקישור delivery_pallets נשאר, התעודה מבוטלת.
 * לא עושה: לא משנה כמות (התיקון בפקע), לא נוגע במספור ובחשבשבת.
 */
import { cleanNoteHide } from "@/lib/mes/rules/packing-list";
import { combIdOf, comboMembers } from "@/lib/mes/rules/scan-code";
import { canonicalJobCode } from "./combo-code";
import { syncNoteMethod } from "./delivery-method";
import { PICKUP_NO_TRUCK } from "@/lib/mes/rules/delivery-method";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { parseSpec } from "@/lib/mes/catalog";
import { canScanPallets } from "@/lib/mes/rules/roles";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { addParts, foreignCardProblem, sharedPalletLines, sharedPalletNo, packParts, packTotals, partsCartons, partsText, partsWeight, shipSeries, type DeliveryLang, type PackPart } from "@/lib/mes/rules/delivery-pack";
import { takeFromPallet } from "@/lib/mes/rules/ship-cartons";
import { captureSnap } from "./movements";
import { jobPerCarton } from "@/lib/mes/rules/carton-count";
import { foldLines, physicalOfDraft, gsmOf, lineWeight, palletCartons, palletIndex, palletParts, parsePalletCode, placeKey, scaledCartonKg, type CartonBase, type FoldedLine, type ScanPallet, draftRest, type DraftRest } from "@/lib/mes/rules/ship-scan";
import { motherNo, samePalletNo } from "@/lib/mes/rules/pallet-merge";
import { MesError, obj, requireMember, requireRole, settle, str, type Member, type Result } from "./core";
import { stockByOrder } from "./stock";
import { directOwnQty } from "./ext-stock";
import { extKeptPallet, extReturnScan, extScanOut, extTakeOffSupplier, type ExtBack, type ExtKept, type ExtReturnReply, type ExtScanReply } from "./ext-route";
import { takeShipNo } from "./numbering";
import { logDeliveryEvent, todayInIsrael } from "./delivery-desk";
import { palletClosureOf } from "./pallet-reopen";
import { mergedPalletOf } from "./pallet-merged";
import { issueDeliveryCore, readDelivery, scanIssueInput, type DeliveryDoc } from "./delivery";
import { wantHashSync } from "@/lib/mes/hash-sync-flag";
import { customerLang } from "@/lib/mes/rules/doc-lang";
import { knownPlaces, pickCustomers, readAddressPick, resolvePick, type AddressPick, type PickedPlace } from "./address-pick";
import type { AutoMailOutcome } from "@/lib/mes/rules/note-mail";

export type ScanRow = ScanPallet & { palletNo: string; jobNo: string };
export type ScanDraft = {
  id: string;
  /** תעודת הטיוטה שנפתחה עם הסריקה הראשונה (רואים אותה במשרד) */
  docId: string;
  docNo: string;
  customer: string;
  /** מספר ההזמנה של הלקוח, מהמשטח הראשון */
  orderNo: string;
  placeLabel: string;
  lang: DeliveryLang;
  pallets: ScanRow[];
  lines: FoldedLine[];
  totals: { lines: number; qty: number; cartons: number; pallets: number };
  /** ספק: מתי נשלחה למשרד לאישור ("" = עוד בסריקה). נשלחה — נעולה עד "החזרה לעריכה" */
  sentAt: string;
  /** טיוטת קרטונים (בעלים 16.11): קרטונים שנלקחו מתוך משטחים בממתין, תעודה אחת לכל הזמנות הלקוח */
  mode: "pallets" | "cartons";
  /** הקרטונים שנסרקו, לפי הסדר: הקוד, המשטח שממנו נלקח, כמות, ו"מיכל N מתוך M" */
  boxes: { id: string; code: string; woId: string; woNo: string; qty: number; boxNo: number; boxCount: number }[];
  /** LOGIX-PARTIAL: לכל הזמנה בטיוטה — מה נשאר פתוח אחריה (כמות ומשטחים בממתין). המחסנאי רואה שזו העמסה חלקית */
  rest: DraftRest[];
};
export type ScanReply =
  /** kept: המשטח נותב לספק "ישר ללקוח" ונלקח כנשאר במפעל בסריקה הזו (בעלים 26.11) */
  | { kind: "added"; draft: ScanDraft; drafts: ScanDraft[]; woNo: string; kept?: ExtKept; /** המשטח חזר מהספק (נסרק במפעל, הבעלים 7.12): כמה ירד מהספק */ backed?: ExtKept; /** מחסן סופרמרקט: משטחים ותיקים יותר של ההזמנה שעוד במחסן (הערה, לא חוסם) */ older?: string[]; /** סומנו בתחנה על אותו משטח וכבר בטיוטה: חוברו למשטח משותף לבד */ mates?: string[] }
  | { kind: "pick"; jobNo: string; pallets: { woId: string; woNo: string; qty: number; state: string }[] }
  | { kind: "place"; draftPlace: string; thisPlace: string; woNo: string }
  /** לקוח עם "נדרשת בחירת כתובת" (הבעלים 30.11): קודם בוחרים כתובת מוכרת (או חדשה, עם עיר); רק אז המשטח נכנס לתעודה */
  | { kind: "addressPick"; customer: string; woNo: string; places: { id: string; label: string; address: string }[] }
  /** משטח שנותב לספק חיצוני: עבר לספק (או כבר היה), או סירוב בקוד (עוד לא נותב / נשאר במפעל) — בלי טיוטת תעודה */
  | ExtScanReply
  /** משטח שחזר מהספק (P3): נרשם על היעד שממנו יצא — חלקי או מלא */
  | ExtReturnReply
  /** המשטח נסגר בתנועת תיקון ידנית ולא בתעודה (CTO 23.11): "נסגר ידנית ב־<תאריך> (התאמת מלאי)", ולמי שרשאי — החזרה לממתין למשלוח */
  | { kind: "fixclosed"; woId: string; woNo: string; closedAt: string; canReopen: boolean; onNotes: string[] };
/**
 * השיוך הקיים של משטח שסורב: תעודה (הונפקה / נחתמה), טיוטת תעודה מהמשרד, או טיוטת סריקה של מחסנאי אחר.
 * pallet = מספר המשטח (wo_no). at = שעת השיוך (חתימה, הנפקה, יצירת הטיוטה, או הכניסה לטיוטת הסריקה). pallets = מספרי המשטחים בטיוטת הסריקה (עד 30), לפתיחה במקום.
 */
export type PalletClaim = { kind: "note" | "officeDraft" | "workerDraft"; pallet: string; deliveryId: string; docNo: string; status: string; holder: string; at: string; pallets: string[] };
/** משטח של טיוטה בסריקה, כמו שהמשרד רואה אותו. problem: למה הוא עוצר את ההפקה ("" = לא עוצר) */
/** loose — קרטונים שנלקחו מתוך משטח, לא משטח בתעודה. cartons — כמה קרטונים נספרו בו (לפירוט המשטח ב־Packing List של טיוטה) */
export type DraftPallet = { woId: string; woNo: string; orderId: string; qty: number; problem: string; cartons?: number; loose?: boolean };
export type ConfirmReply =
  /** autoMail: what the auto mail on issue did; "failed" / "no-address" is shown to the issuer as a warning (audit 10.12 #11) */
  | { kind: "done"; doc?: DeliveryDoc; deliveryId: string; docNo: string; autoMail?: AutoMailOutcome }
  | { kind: "need"; weights: { itemCode: string; description: string }[]; hsCode: boolean };

/** מי סורק: מנהל עם תפקיד אדמיניסטרטיבי (משלוחים), או עובד שמשויך למכונה בתחנת "ממתין למשלוח" */
export function requireScanner(member: Member) {
  if (!canScanPallets(member, member.machines)) throw new MesError("סריקת משטחים — למנהל המחסן (אדמיניסטרציה / ייצור) או לעובד בתחנת ממתין למשלוח");
}

const stageName = (member: Member, id: string) => member.stageNames.find((s) => s.id === id)?.name ?? id;

type PalletDb = {
  id: string;
  ship_no: number | null;
  wo_no: string;
  qty: number;
  status: string;
  sheet_ups: number;
  order_id: string;
  customer: string;
  item_code: string;
  description: string;
  order_no: string;
  /** איזו הזמנה: טיוטה לכל הזמנה. אותו מספר אצל לקוח אחר הוא הזמנה אחרת */
  order_key: string;
  spec: string;
  center_traits: string | null;
  active_center: string | null;
  labeled: number;
  /** סומן נשלח (תיקון ידני / הישנה) — לא נספר במלאי של ההזמנה */
  legacy_shipped: boolean;
  /** המשטח יצא ממכונה של ספק (machines.partner_id), לפי השלט האחרון שהודפס לו. "" = במפעל */
  at_partner: string;
};

export async function palletsWhere(sql: Sql, plantId: string, filter: { woNo?: string; ids?: string[]; jobNo?: string }): Promise<PalletDb[]> {
  const woNo = filter.woNo ?? "";
  const job = filter.jobNo ?? "";
  const ids = JSON.stringify(filter.ids ?? []);
  return sql<PalletDb>`
    select w.id, w.wo_no, w.qty, w.status, w.legacy_shipped, w.sheet_ups, w.order_id, o.customer, o.item_code, o.description, o.order_no, o.spec, o.center_traits,
           o.customer || '|' || coalesce(nullif(lower(trim(o.order_no)), ''), nullif(o.order_code, ''), o.id) as order_key,
           (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as active_center,
           (select count(*)::int from box_labels b where b.work_order_id = w.id and not b.extra) as labeled
           , (select max(sp.ship_no) from pallets sp where sp.dest_wo_id = w.id) as ship_no
           , coalesce((select m.partner_id from pallets sp left join machines m on m.plant_id = sp.plant_id and m.center_id = sp.from_center and m.name = sp.machine_name
                       where sp.dest_wo_id = w.id order by sp.created_at desc limit 1), '') as at_partner
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId}
      and (
        (${woNo} <> '' and upper(replace(w.wo_no, '/מ', '/')) = ${woNo})
        or (${ids} <> '[]' and w.id in (select jsonb_array_elements_text(${ids}::jsonb)))
        or (${job} <> '' and regexp_replace(upper(w.wo_no), '/מ?[0-9]+$', '') = ${job} and w.wo_no <> ${job})
      )
    order by w.wo_no
  `;
}

/** יח׳ בקרטון של ההזמנה: תווית המיכל האחרונה של פקעות ההזמנה, אחרת מאפייני האריזה (כמו בתעודה) */
async function perCartonOfOrders(sql: Sql, plantId: string, orderIds: string[]): Promise<Map<string, number>> {
  if (!orderIds.length) return new Map();
  const rows = await sql<{ order_id: string; box_per: number | null; center_traits: string | null }>`
    select o.id as order_id, o.center_traits,
           (select b.units_per_box from box_labels b join work_orders w on w.id = b.work_order_id where w.order_id = o.id and w.plant_id = ${plantId} and b.plant_id = ${plantId} and not b.extra order by b.created_at desc limit 1) as box_per
    from orders o where o.plant_id = ${plantId} and o.id in (select jsonb_array_elements_text(${JSON.stringify(orderIds)}::jsonb))
  `;
  return new Map(rows.map((r) => [r.order_id, jobPerCarton(r.box_per, r.center_traits)]));
}

/** תוויות המיכל של המשטחים, לפי היחידות שעל התווית */
async function labelsOfPallets(sql: Sql, plantId: string, woIds: string[]): Promise<Map<string, PackPart[]>> {
  const out = new Map<string, PackPart[]>();
  if (!woIds.length) return out;
  const rows = await sql<{ work_order_id: string; qty: number; n: number }>`
    select work_order_id, qty, count(*)::int as n from box_labels
    where plant_id = ${plantId} and work_order_id in (select jsonb_array_elements_text(${JSON.stringify(woIds)}::jsonb)) and not extra
    group by work_order_id, qty
  `;
  for (const r of rows) out.set(r.work_order_id, [...(out.get(r.work_order_id) ?? []), { count: Number(r.n), units: Number(r.qty) }]);
  return out;
}

export function orderPlace(spec: ReturnType<typeof parseSpec>, card?: { address: string; city: string } | null) {
  const name = spec.shipToName || "";
  const address = spec.shipAddress || card?.address || "";
  const city = spec.shipToCity || (spec.shipAddress ? "" : card?.city || "");
  return { key: placeKey({ name, address, city }), label: [name, address, city].filter(Boolean).join(", ") || "כתובת הלקוח" };
}

export async function cardOf(sql: Sql, plantId: string, customer: string) {
  return (
    await sql<{ address: string; city: string; contact: string; phone: string; foreign_customer: boolean; hs_code: string; incoterms: string; doc_lang: string; note_hide: string[] | null }>`
      select address, city, contact, phone, foreign_customer, hs_code, incoterms, doc_lang, note_hide from customers where plant_id = ${plantId} and name = ${customer} limit 1
    `
  )[0];
}

/** מה שנערך בטיוטה (updateDeliveryDraft, בעלים 5.11). הסריקה כותבת את השורות מחדש, ומה שהוקלד לא נדרס */
async function lineEditsOf(sql: Sql, plantId: string, docId: string) {
  if (!docId) return new Map<string, { order_id: string; pallet_no: string; carton_kg: string; per_carton: number; per_carton_set: boolean }>();
  const rows = await sql<{ order_id: string; pallet_no: string; carton_kg: string; per_carton: number; per_carton_set: boolean }>`
    select order_id, pallet_no, carton_kg::text as carton_kg, per_carton, per_carton_set from delivery_lines where delivery_id in (select d.id from deliveries d where d.id = ${docId} and d.plant_id = ${plantId})
  `;
  return new Map(rows.map((r) => [r.order_id, r]));
}

/** שורות הסריקה עם מה שנערך: יח׳ בקרטון שהוקלדו מחשבים מחדש קרטונים ופירוט; אחרת — מה שנספר על המשטחים */
function withEdits(lines: FoldedLine[], edits: Awaited<ReturnType<typeof lineEditsOf>>) {
  return lines.map((l) => {
    const edit = edits.get(l.orderId);
    const own = { palletNo: edit?.pallet_no ?? "", cartonKg: Number(edit?.carton_kg) || 0, perCartonSet: Boolean(edit?.per_carton_set) };
    if (!own.perCartonSet) return { ...l, ...own };
    const perCarton = Number(edit!.per_carton);
    const parts = packParts(l.qty, perCarton);
    return { ...l, ...own, perCarton, parts, cartons: partsCartons(parts), split: partsText(parts) };
  });
}

/** הפירוט ידוע: קרטון חלקי שוקל את החלק שלו. אחרת — הקרטונים שנספרו × משקל קרטון */
function scannedWeight(l: { parts: PackPart[]; perCarton: number; cartons: number }, kg: number): number {
  return l.parts.length ? partsWeight(l.parts, l.perCarton, kg) : lineWeight(l.cartons, kg);
}

/** כותרת התעודה מהמשטח הראשון: כתובת ומקבל מההזמנה, אחרת מכרטיס הלקוח */
function headerOf(first: Pick<PalletDb, "spec">, card?: { address: string; city: string; contact: string; phone: string } | null) {
  const spec = parseSpec(first.spec);
  return {
    address: spec.shipAddress || [card?.address, card?.city].filter(Boolean).join(", "),
    note: spec.shipNote,
    contact: spec.shipToContact || card?.contact || "",
    phone: spec.shipToPhone || card?.phone || "",
    info: spec.shipToName || "",
  };
}

async function cancelDraftDoc(sql: Sql, member: Member, docId: string, why: string) {
  await sql`
    update deliveries set status = 'cancelled', cancelled_at = now(), cancelled_by_name = ${member.displayName}, cancel_reason = ${why}
    where id = ${docId} and plant_id = ${member.plantId} and status = 'draft'
  `;
}

/**
 * תעודת הטיוטה של הסריקה (משתמש, 19.10: "תוך כדי סריקה אמורה להיפתח תעודה בטיוטה — רואים אותה גם במשרד").
 * המשטח הראשון פותח תעודה (מספר מהסדרה, כמו טיוטה מהמשרד); כל סריקה / הסרה — השורות והסיכומים מתעדכנים.
 * הטיוטה התרוקנה — התעודה מבוטלת, והסריקה הבאה פותחת חדשה.
 */
export async function syncDraftDoc(member: Member, scanId: string): Promise<void> {
  // היום לפי שעון ישראל — לפני הטרנזקציה (חיבור אחר)
  const today = await todayInIsrael();
  await withTransaction((tx) => writeDraftDoc(tx, member, scanId, today));
}

/** כותב את השורות, בתוך טרנזקציה. הטיוטה נקראת אחרי הנעילה: גם המשרד מסיר ממנה (removeDraftItem), ומי שקרא לפני הנעילה היה מחזיר לשורות את מה שהוסר */
async function writeDraftDoc(tx: Sql, member: Member, scanId: string, today: string): Promise<void> {
  // ההנפקה מהמשרד סוגרת את הסריקה באותה טרנזקציה: מי שמגיע אחריה לא כותב על תעודה שכבר יצאה
  if (!(await tx`select id from ship_scans where id = ${scanId} and plant_id = ${member.plantId} for update`)[0]) return;
  const draft = await loadDraft(tx, member, scanId);
  if (!draft) return;
  if (draft.pallets.length === 0) {
    if (draft.docId) {
      await cancelDraftDoc(tx, member, draft.docId, "טיוטת סריקה התרוקנה");
      await tx`update ship_scans set delivery_id = null where id = ${scanId} and plant_id = ${member.plantId}`;
    }
    return;
  }
  let id = draft.docId;
  if (id && (await tx<{ status: string }>`select status from deliveries where id = ${id} and plant_id = ${member.plantId} for update`)[0]?.status !== "draft") return;
  const lines = withEdits(draft.lines, await lineEditsOf(tx, member.plantId, id)).map((l) => ({ ...l, weightKg: scannedWeight(l, l.cartonKg) }));
  const totals = packTotals(lines);
  if (!id) {
    const first = (await palletsWhere(tx, member.plantId, { ids: [draft.pallets[0]!.woId] }))[0];
    const card = await cardOf(tx, member.plantId, draft.customer);
    const head = headerOf(first ?? { spec: "" }, card);
    const foreign = Boolean(card?.foreign_customer);
    const lang: DeliveryLang = foreign ? "en" : draft.lang;
    id = crypto.randomUUID();
    const docNo = await takeShipNo(tx, member.plantId, shipSeries(lang));
    await tx`
      insert into deliveries (id, plant_id, doc_no, customer, ship_address, ship_note, status, created_by, created_by_name, doc_date,
                              ship_contact, ship_phone, ship_info, lang, pallets, cartons, per_carton, hs_code, incoterms, note_hide)
      values (${id}, ${member.plantId}, ${docNo}, ${draft.customer}, ${head.address}, ${head.note}, ${"draft"}, ${member.userId}, ${member.displayName},
              ${today}::date, ${head.contact}, ${head.phone}, ${head.info}, ${lang}, ${totals.pallets}, ${totals.cartons}, ${totals.perCarton}, ${card?.hs_code ?? ""},
              ${foreign || lang === "en" ? (card?.incoterms ?? "") : ""}, ${lang === "en" ? cleanNoteHide(card?.note_hide) : []}::text[])
    `;
    await tx`update ship_scans set delivery_id = ${id} where id = ${scanId}`;
  } else {
    await tx`update deliveries set pallets = ${totals.pallets}, cartons = ${totals.cartons}, per_carton = ${totals.perCarton}, carton_kg = ${totals.cartonKg}, weight_kg = ${totals.weightKg} where id = ${id} and status = 'draft'`;
  }
  await tx`delete from delivery_lines where delivery_id = ${id}`;
  for (const l of lines) {
    await tx`
      insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no, pallets, pallet_no, carton_kg, per_carton_set, weight_kg, cartons, per_carton, pack_split, pack_by_line)
      values (${crypto.randomUUID()}, ${id}, ${l.orderId}, ${l.itemCode}, ${l.description}, ${l.qty}, ${l.orderNo}, ${l.jobNo}, ${l.pallets}, ${l.palletNo}, ${l.cartonKg}, ${l.perCartonSet}, ${l.weightKg}, ${l.cartons}, ${l.perCarton}, ${l.split}, true)
    `;
  }
  // איסוף עצמי: האופן של התעודה לפי ההזמנות שבה
  await syncNoteMethod(tx, id);
}

/** הטיוטות הפתוחות של מי ששואל: האחרונה שנסרקה ראשונה. טיוטה שהתרוקנה לא מוצגת */
export async function loadDrafts(sql: Sql, member: Member): Promise<ScanDraft[]> {
  const ids = await sql<{ id: string }>`
    select s.id from ship_scans s
    where s.plant_id = ${member.plantId} and s.user_id = ${member.userId}
    order by greatest((select max(p.added_at) from ship_scan_pallets p where p.scan_id = s.id), (select max(b.added_at) from ship_scan_boxes b where b.scan_id = s.id)) desc nulls last, s.created_at desc
  `;
  const out: ScanDraft[] = [];
  for (const { id } of ids) {
    const draft = await loadDraft(sql, member, id);
    if (draft?.pallets.length) out.push(draft);
  }
  return out;
}

/** טיוטה של מי ששואל: זו שביקש, ובלי מזהה האחרונה שנסרקה */
export async function myScan(sql: Sql, member: Member, scanId: string): Promise<{ id: string; delivery_id: string | null; sent: boolean } | undefined> {
  return (
    await sql<{ id: string; delivery_id: string | null; sent: boolean }>`
      select s.id, s.delivery_id, s.sent_at is not null as sent from ship_scans s
      where s.plant_id = ${member.plantId} and s.user_id = ${member.userId} and (${scanId} = '' or s.id = ${scanId})
      order by greatest((select max(p.added_at) from ship_scan_pallets p where p.scan_id = s.id), (select max(b.added_at) from ship_scan_boxes b where b.scan_id = s.id)) desc nulls last, s.created_at desc limit 1
    `
  )[0];
}

/** טיוטה אחת, של מי שסרק אותה */
export async function loadDraft(sql: Sql, member: Member, scanId: string): Promise<ScanDraft | null> {
  const draft = (await sql<{ id: string; customer: string; place_label: string; lang: string; delivery_id: string | null; doc_no: string | null; doc_status: string | null; sent_at: string | null; mode: string }>`
    select s.id, s.customer, s.place_label, s.lang, s.delivery_id, d.doc_no, d.status as doc_status, s.sent_at::text as sent_at, s.mode
    from ship_scans s left join deliveries d on d.id = s.delivery_id
    where s.plant_id = ${member.plantId} and s.id = ${scanId}
  `)[0];
  if (!draft) return null;
  if (draft.delivery_id && draft.doc_status !== "draft") {
    // תעודת הטיוטה בוטלה (או נמחקה) במשרד: גם הסריקה נסגרת, המשטחים חוזרים לממתין (ומשיכה שהסריקה רשמה — יוצאת)
    const held = (await sql<{ wo_id: string }>`select wo_id from ship_scan_pallets where scan_id = ${draft.id}`).map((r) => r.wo_id);
    await sql`delete from ship_scans where id = ${draft.id}`;
    await (await import("@/lib/mes/stock-calloff.server")).releaseScanPulls(sql, member.plantId, held);
    return null;
  }
  const ids = (await sql<{ wo_id: string }>`select wo_id from ship_scan_pallets where scan_id = ${draft.id} order by added_at`).map((r) => r.wo_id);
  // קרטונים שנלקחו מתוך משטחים (סריקת קרטונים): כל משטח הוא שורה "רופפת" עם הקרטונים שנסרקו ממנו, ולא המשטח כולו
  const boxRows = await sql<{ id: string; code: string; wo_id: string; qty: number; box_no: number; box_count: number }>`
    select b.id, b.code, sb.wo_id, sb.qty, b.box_no, b.box_count from ship_scan_boxes sb join box_labels b on b.id = sb.box_id
    where sb.scan_id = ${draft.id} order by sb.added_at, b.box_no
  `;
  const looseIds = [...new Set(boxRows.map((b) => b.wo_id))];
  const rows = ids.length || looseIds.length ? await palletsWhere(sql, member.plantId, { ids: [...ids, ...looseIds] }) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const per = await perCartonOfOrders(sql, member.plantId, [...new Set(rows.map((r) => r.order_id))]);
  const labels = await labelsOfPallets(sql, member.plantId, ids);
  const pallets: ScanRow[] = ids
    .map((id) => byId.get(id))
    .filter((r): r is PalletDb => Boolean(r))
    .map((r) => {
      const perCarton = per.get(r.order_id) ?? 0;
      const parts = palletParts(Number(r.qty), perCarton, labels.get(r.id));
      return {
        woId: r.id,
        woNo: r.wo_no,
        jobNo: motherNo(r.wo_no),
        palletNo: r.ship_no ? String(r.ship_no) : palletIndex(r.wo_no),
        orderId: r.order_id,
        itemCode: r.item_code,
        description: r.description,
        orderNo: r.order_no,
        qty: Number(r.qty),
        cartons: parts.length ? parts.reduce((n, p) => n + p.count, 0) : palletCartons(Number(r.qty), perCarton, Number(r.labeled)),
        perCarton,
        parts,
        split: partsText(parts),
      };
    });
  for (const id of looseIds) {
    const r = byId.get(id);
    if (!r) continue;
    const mine = boxRows.filter((b) => b.wo_id === id);
    const parts = addParts([mine.map((b) => ({ count: 1, units: Number(b.qty) }))]);
    pallets.push({
      woId: r.id,
      woNo: r.wo_no,
      jobNo: motherNo(r.wo_no),
      palletNo: "",
      orderId: r.order_id,
      itemCode: r.item_code,
      description: r.description,
      orderNo: r.order_no,
      qty: mine.reduce((n, b) => n + Number(b.qty), 0),
      cartons: mine.length,
      perCarton: per.get(r.order_id) ?? 0,
      parts,
      split: partsText(parts),
      loose: true,
    });
  }
  // the shared physical pallets (samePalletCore): the draft note's own pallet numbers, a number on two lines or more = one shared pallet
  const folded = foldLines(pallets);
  const edits = await lineEditsOf(sql, member.plantId, draft.delivery_id ?? "");
  const shared = sharedPalletLines(folded.map((l) => ({ palletNo: edits.get(l.orderId)?.pallet_no ?? "" })));
  const lines = folded.map((l, i) => (shared[i] ? { ...l, sharedNo: edits.get(l.orderId)!.pallet_no } : l));
  const rest = await restOfDraft(sql, member.plantId, draft.id, lines);
  return {
    rest,
    id: draft.id,
    docId: draft.delivery_id ?? "",
    docNo: draft.doc_no ?? "",
    customer: draft.customer,
    orderNo: pallets[0]?.orderNo ?? "",
    placeLabel: draft.place_label,
    lang: draft.lang === "en" ? "en" : "he",
    pallets,
    lines,
    totals: {
      lines: lines.length,
      qty: pallets.reduce((n, p) => n + p.qty, 0),
      cartons: pallets.reduce((n, p) => n + p.cartons, 0),
      // physical pallets: two signs on one pallet count once (the owner 13.12)
      pallets: physicalOfDraft(lines),
    },
    sentAt: draft.sent_at ?? "",
    mode: draft.mode === "cartons" ? "cartons" : "pallets",
    boxes: boxRows.map((b) => ({ id: b.id, code: b.code, woId: b.wo_id, woNo: byId.get(b.wo_id)?.wo_no ?? "", qty: Number(b.qty), boxNo: Number(b.box_no), boxCount: Number(b.box_count) })),
  };
}

/** מה נשאר פתוח בכל הזמנה של הטיוטה (draftRest): קריאה אחת לכל ההזמנות שבה */
async function restOfDraft(sql: Sql, plantId: string, scanId: string, lines: FoldedLine[]): Promise<DraftRest[]> {
  const orderIds = [...new Set(lines.map((l) => l.orderId))];
  if (!orderIds.length) return [];
  const rows = await sql<{ id: string; job_no: string; ordered: number; issued: number; waiting_n: number; waiting_q: number }>`
    select o.id, o.job_no, o.qty_ordered::int as ordered,
           coalesce((select sum(m.qty) from delivery_stock_moves m where m.plant_id = o.plant_id and m.order_id = o.id), 0)::int as issued,
           count(w.id)::int as waiting_n,
           (coalesce(sum(w.qty + coalesce(w.boxed_here, 0)), 0)
            - coalesce((select sum(sb.qty) from ship_scan_boxes sb join work_orders bw on bw.id = sb.wo_id where sb.scan_id = ${scanId} and bw.order_id = o.id), 0))::int as waiting_q
    from orders o
    left join work_orders w on w.order_id = o.id and w.plant_id = o.plant_id and w.status = 'released' and w.sheet_ups = 0 and (w.qty + coalesce(w.boxed_here, 0)) > 0
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
      and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
      and not exists (select 1 from ship_scan_pallets sp where sp.wo_id = w.id)
    where o.plant_id = ${plantId} and o.id in (select jsonb_array_elements_text(${JSON.stringify(orderIds)}::jsonb))
    group by o.id, o.job_no, o.qty_ordered
  `;
  return lines
    .filter((l, i, all) => all.findIndex((x) => x.orderId === l.orderId) === i)
    .map((l) => {
      const r = rows.find((x) => x.id === l.orderId);
      const inDraft = lines.filter((x) => x.orderId === l.orderId).reduce((n, x) => n + x.qty, 0);
      return draftRest({ orderId: l.orderId, jobNo: l.jobNo, ordered: Number(r?.ordered ?? 0), issued: Number(r?.issued ?? 0), inDraft, waitingPallets: Number(r?.waiting_n ?? 0), waitingQty: Number(r?.waiting_q ?? 0) });
    });
}

/** למה המשטח לא יכול להיכנס לטיוטה של המשתמש ("" = יכול) */
async function refusalReason(sql: Sql, member: Member, p: PalletDb, opts: { pull?: boolean; /** המשטח חזר מהספק (ExtBack): עוד "אצל ספק" במלאי עד שהסריקה מורידה אותו מהספק — הכמות שלו מותרת */ backQty?: number } = {}): Promise<Reason | null> {
  const name = palletName(p.wo_no);
  // ספק: רק מה שיצא מהמכונה שלו. בלי פרטים על משטח שאינו שלו
  if (member.partnerId && p.at_partner !== member.partnerId) return other(`${name}: ${NOT_YOURS}`);
  // משטח שנלקח כנשאר במפעל (בעלים 26.11): כבר לא של הספק, גם אם השלט שלו יצא על המכונה שלו
  if (member.partnerId && (await extKeptPallet(sql, member.plantId, p.id))) return other(`${name}: ${NOT_YOURS}`);
  const shipped = (await sql<{ id: string; doc_no: string; status: string; at: string | null; by: string }>`
    select d.id, d.doc_no, d.status, coalesce(d.pod_signed_at, d.shipped_at, d.issued_at, d.created_at)::text as at,
           case when d.status = 'draft' then coalesce(d.created_by_name, '') else coalesce(nullif(d.pod_name, ''), d.issued_by_name, '') end as by
    from delivery_pallets dp join deliveries d on d.id = dp.delivery_id
    where dp.wo_id = ${p.id} and dp.plant_id = ${member.plantId} and d.plant_id = ${member.plantId} and d.status <> 'cancelled' order by d.created_at desc limit 1
  `)[0];
  // טיוטה מהמשרד שבחרה את המשטח (LOGIX-PARTIAL): הוא שמור לה, עוד לא יצא
  if (shipped) {
    const draft = shipped.status === "draft";
    return {
      code: "other",
      text: draft ? `${name} נבחר לטיוטת תעודה ${docLabel(shipped.doc_no)}` : `${name} יצא בתעודה ${docLabel(shipped.doc_no)}`,
      claim: { kind: draft ? "officeDraft" : "note", pallet: p.wo_no, deliveryId: shipped.id, docNo: docLabel(shipped.doc_no), status: shipped.status, holder: shipped.by ?? "", at: isoOf(shipped.at), pallets: [] },
    };
  }
  const held = (await sql<{ user_id: string; user_name: string; scan_id: string; delivery_id: string | null; doc_no: string | null; at: string }>`
    select s.user_id, s.user_name, s.id as scan_id, s.delivery_id, d.doc_no, p.added_at::text as at
    from ship_scan_pallets p join ship_scans s on s.id = p.scan_id left join deliveries d on d.id = s.delivery_id and d.plant_id = ${member.plantId}
    where p.wo_id = ${p.id} and p.plant_id = ${member.plantId} and s.plant_id = ${member.plantId}
  `)[0];
  if (held) {
    if (held.user_id === member.userId) return other(`${name} כבר נסרק`);
    const who = held.user_name || "מחסנאי אחר";
    const inDraft = await sql<{ wo_no: string }>`select w.wo_no from ship_scan_pallets sp join work_orders w on w.id = sp.wo_id where sp.scan_id = ${held.scan_id} and sp.plant_id = ${member.plantId} and w.plant_id = ${member.plantId} order by sp.added_at limit 30`;
    return {
      code: "other",
      text: `${name} בטיוטה פתוחה של ${who}`,
      claim: { kind: "workerDraft", pallet: p.wo_no, deliveryId: held.delivery_id ?? "", docNo: held.doc_no ? docLabel(held.doc_no) : "", status: "draft", holder: who, at: isoOf(held.at), pallets: inDraft.map((r) => r.wo_no) },
    };
  }
  // נלקחו ממנו קרטונים בטיוטה (סריקת קרטונים): המשטח יורד רק כשהיא מונפקת, ועד אז הוא לא נסרק שלם
  const boxes = (await sql<{ n: number; user_name: string }>`
    select count(*)::int as n, min(s.user_name) as user_name from ship_scan_boxes b join ship_scans s on s.id = b.scan_id where b.wo_id = ${p.id} and b.plant_id = ${member.plantId} and s.plant_id = ${member.plantId}
  `)[0];
  if (Number(boxes?.n ?? 0) > 0) return other(`${name}: נלקחו ממנו ${boxes!.n} קרטונים בטיוטה של ${boxes!.user_name || "מחסנאי אחר"}. מנפיקים או מבטלים אותה, ואז סורקים את המשטח`);
  if (Number(p.sheet_ups) > 0) return other(`${name} הוא גיליון קומבינציה — סורקים את המשטחים של כל מק״ט`);
  if (p.active_center !== "ship") {
    if (p.active_center) return other(`${name} עדיין ב${stageName(member, p.active_center)}`);
    // סגור בלי שלב פעיל: קוד קבוע, כדי שהסריקה תדע לבדוק אם נסגר בתיקון ידני (בלי להשוות טקסט)
    return { code: "not-waiting", text: `${name} לא בממתין למשלוח` };
  }
  if (!(Number(p.qty) > 0)) return other(`${name} ריק`);
  // מחסן סופרמרקט (rules/supply-mode.ts, PR B): לא סורקים ולא מעמיסים משטח מהסופרמרקט בלי משיכה פתוחה שהמשטח בה — גם במשרד, לא רק הנהג. מנהל במשרד יוצר משיכה ואז סורק
  const parked = await sql<{ x: number }>`
    select 1 as x from work_orders w join orders o on o.id = w.order_id where w.id = ${p.id} and w.plant_id = ${member.plantId} and o.plant_id = ${member.plantId} and not (o.supply_mode = 'mto' or exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where cl.order_id = o.id and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids)))))
  `;
  // מחסנאי במחסן שלנו (בעלים 29.11.2026: "לאפשר למחסנאים לספק"): המשיכה נרשמת בסריקה עצמה (pullForScan, באותה טרנזקציה עם הטיוטה).
  // גם הטלפון של המשאית (LOGIX-PARTIAL, הבעלים 30.11): הנהג שמעמיס משטח סופרמרקט מושך אותו באותה דרך. ספק חיצוני — כמו קודם: צריך משיכה מהמשרד.
  // "pull" בלי טקסט: ברשימת המשטחים של פקע הוא מוצג כזמין
  if (parked[0]) return opts.pull && !member.partnerId ? { code: "pull", text: "" } : other(`${name}: משטח מחסן סופרמרקט — צריך משיכה מהמשרד`);
  // משטח שיצא אצל ספק: הספק סורק ומוציא את התעודה (בעלים 10.11) — וגם כל מי שסורק במחסן שלנו (בעלים 16.11, 192378/1/1/8 ו־/11:
  // השלט יצא על מכונת הספק וההקמה הייתה במפעל; "צריך לאפשר להוציא תעודות משלוח מהמשרד", ואחר כך "כל מי שסורק במחסן").
  // הספק עצמו נשאר רק עם המשטחים שלו (NOT_YOURS למעלה)
  // הכמות של ההזמנה במחסן (גם אחרי תעודות שהוצאו בלי סריקה), פחות משטחים אחרים שכבר בטיוטות
  const stock = await stockByOrder(member.plantId, [p.order_id], sql);
  const inDrafts = (await sql<{ q: number }>`
    select coalesce(sum(w.qty), 0)::int as q from ship_scan_pallets sp join work_orders w on w.id = sp.wo_id
    where w.order_id = ${p.order_id} and w.plant_id = ${member.plantId} and sp.plant_id = ${member.plantId} and sp.wo_id <> ${p.id}
  `)[0];
  // משטח שממתין בפועל (פעיל בשלב המשלוח) ומסומן legacy_shipped — למשל אחרי החזרה מתיקון ידני, כמו 167405 — לא נספר במלאי של ההזמנה (api/stock.ts מדלגת על הסימון),
  // אבל אף תעודה לא לקחה אותו: הכמות שלו עצמו מותרת לסריקה, כדי שלא יסורב בטעות "הכמות כבר יצאה". המלאי עצמו לא משתנה
  // + ספק שסורק את משטח הפלט של יעד "ישר ללקוח" שלו: המשטח אצלו ולא במלאי שלנו — כמותו נוספת, כדי שהבדיקה לא תסרב לו
  const ownDirect = await directOwnQty(sql, member.plantId, p.id, member.partnerId ?? "");
  const ownLegacy = p.legacy_shipped && p.status === "released" && p.active_center === "ship" ? Number(p.qty) : 0;
  if ((stock.get(p.order_id)?.limit ?? 0) + ownLegacy + ownDirect - Number(inDrafts?.q ?? 0) < Number(p.qty)) return other(`${name}: הכמות של ההזמנה כבר יצאה בתעודה`);
  return null;
}

/** סיבת סירוב: not-waiting = המשטח סגור בלי שלב פעיל (ייתכן שנסגר בתיקון ידני); other = כל סיבה אחרת. claim = השיוך שמחזיק את המשטח */
type Reason = { code: "not-waiting" | "other" | "pull"; text: string; claim?: PalletClaim };
const isoOf = (v: string | null) => (v ? new Date(v).toISOString() : "");
const other = (text: string): Reason => ({ code: "other", text });

/** הטקסט בלבד ("" = אפשר), כמו תמיד */
async function refusal(sql: Sql, member: Member, p: PalletDb, opts: { pull?: boolean } = {}): Promise<string> {
  return (await refusalReason(sql, member, p, opts))?.text ?? "";
}

export const getScanDrafts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ScanDraft[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      requireScanner(member);
      const sql = await getSql();
      const drafts = await loadDrafts(sql, member);
      if (!drafts.some((d) => !d.docId)) return drafts;
      for (const d of drafts) if (!d.docId) await syncDraftDoc(member, d.id);
      return loadDrafts(sql, member);
    });
  });

export const scanPallet = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    // samePlace: המחסנאי אישר להוסיף משטח של יעד אחר לאותה תעודה
    return { code: str(o.code, 80), samePlace: o.samePlace === true, pick: readAddressPick(o.pick) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ScanReply>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      requireScanner(member);
      return scanPalletCore(member, data);
    });
  });

/** סריקת משטח לטיוטה: מהמסך (scanPallet) ומהטלפון של המשאית (driver-load.server, בעלים 16.11) */
/** איסוף עצמי: יש בין ההזמנות אחת כזו (הלקוח אוסף במפעל, לא עולה על משאית) */
async function anyPickup(sql: Sql, plantId: string, orderIds: string[]): Promise<boolean> {
  if (!orderIds.length) return false;
  return (await sql`select 1 from orders where plant_id = ${plantId} and id = any(${orderIds}::text[]) and delivery_method = 'pickup' limit 1`).length > 0;
}

/** forTruck: הסריקה של הנהג בטלפון של המשאית — שם איסוף עצמי לא עולה (במשרד כן סורקים אותו ומפיקים תעודה) */
/**
 * The claim that holds a pallet the scan refused (approved design "הזמנה אחת, שני יעדים"): the screen asks for it only after a refusal,
 * to show who holds the pallet, since when, and a way to open it. Read only; null when the refusal is not a claim (still in packing, …).
 * scanPallet itself keeps refusing with the text, as every caller (driver load, the app's queue, tests) expects.
 */
export const palletClaimOf = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ code: str(obj(input).code, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PalletClaim | null>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      requireScanner(member);
      return palletClaimCore(member, data.code);
    });
  });

export async function palletClaimCore(member: Member, codeText: string): Promise<PalletClaim | null> {
  const parsed = parsePalletCode(codeText);
  if (!parsed || !("woNo" in parsed)) return null;
  const sql = await getSql();
  const code = { woNo: (await mergedPalletOf(sql, member.plantId, parsed.woNo))?.woNo ?? parsed.woNo };
  const p = (await palletsWhere(sql, member.plantId, { woNo: code.woNo }))[0];
  if (!p) return null;
  return (await refusalReason(sql, member, p))?.claim ?? null;
}

export async function scanPalletCore(member: Member, data: { code: string; samePlace: boolean; forTruck?: boolean; pick?: AddressPick | null }): Promise<ScanReply> {
  const sql = await getSql();
  // סריקה של מחסנאי אחר שהתעודה שלה כבר בוטלה (26/M00319) לא מסרבת למשטח: נסגרת קודם
  await (await import("./ship-scan-heal")).healClosedScans(sql, member.plantId);
  // הקוד הקצר של איחוד (COMB/0071[/1]) → מספר האיחוד / המשטח שלו, ומשם כמו כל סריקה
  const resolved = combIdOf(data.code) ? await canonicalJobCode(sql, member.plantId, data.code) : data.code;
  let code = resolved !== data.code && /\/\d{1,4}$/.test(resolved) && resolved.includes("+") ? { woNo: samePalletNo(resolved) } : parsePalletCode(resolved);
  if (!code) throw new MesError("לא נמצא משטח");
  // שלט ישן של משטח שאוחד לתוך אחר (1003459/19/26, 14.12): הסריקה הולכת למשטח שאליו אוחד, לא מסורבת כ"נסגרה"
  if ("woNo" in code) code = { woNo: (await mergedPalletOf(sql, member.plantId, code.woNo))?.woNo ?? code.woNo };
  // ספק חיצוני: פקע / משטח שנותב (גם פקע שלמה בלי "/" במספר שלה) עוברת בסריקה לספק שלה, בלי טיוטת תעודה; עוד לא נותבה / נשארת במפעל — סירוב בקוד
  let kept: ExtKept | undefined;
  let back: ExtBack | undefined;
  {
    const exact = (await palletsWhere(sql, member.plantId, { woNo: "woNo" in code ? code.woNo : code.jobNo }))[0];
    // סכמה חסרה (טבלה / עמודה שלא קיימת) לא מפילה את הסריקה הרגילה; כל שגיאה אחרת כן — לא ממשיכים לטיוטת תעודה על משטח שאולי כבר בניתוב
    const ext = exact
      ? await extScanOut(member, { id: exact.id, wo_no: exact.wo_no }).catch((e: unknown) => {
          if (["42P01", "42703"].includes((e as { code?: string })?.code ?? "")) return null;
          throw e;
        })
      : null;
    if (ext) return ext;
    // משטח שהספק סיים וחזר: נרשם על היעד שלו (חלקי / מלא); בלי טיוטת תעודה — הסריקה הבאה שלו למשלוח כרגיל
    if (exact) {
      const ret = await extReturnScan(member, { id: exact.id, wo_no: exact.wo_no, qty: Number(exact.qty) });
      // "ישר ללקוח" בלי רישום של הספק: נשאר במפעל — הסריקה ממשיכה כרגיל לטיוטה, וההודעה מצורפת
      if (ret?.kind === "extKept") kept = ret.kept;
      // רק השלט של הספק, המשטח במפעל (הבעלים 7.12, 1003481): ממשיכים לטיוטה בלי אישור, וההורדה מהספק נעשית באותה טרנזקציה עם הכנסת המשטח
      else if (ret?.kind === "extBack") back = ret.back;
      else if (ret) return ret;
    }
  }
  // מספר פקע לבד: המשטחים של הפקע בממתין, לבחירה (הדרך היחידה בלי ברקוד)
  if ("jobNo" in code) {
    const jobs = comboMembers(code.jobNo);
    const rows = jobs.length
      ? (await Promise.all(jobs.map((jobNo) => palletsWhere(sql, member.plantId, { jobNo })))).flat()
      : await palletsWhere(sql, member.plantId, { jobNo: code.jobNo });
    if (data.forTruck && (await anyPickup(sql, member.plantId, rows.map((r) => r.order_id)))) throw new MesError(PICKUP_NO_TRUCK);
    const pallets = [];
    for (const r of rows) {
      const why = await refusal(sql, member, r, { pull: true });
      pallets.push({ woId: r.id, woNo: r.wo_no, qty: Number(r.qty), state: why });
    }
    const atShip = pallets.filter((p) => !/עדיין ב|לא בממתין|גיליון קומבינציה|ריק/.test(p.state) && !p.state.includes(NOT_YOURS));
    if (!atShip.length) throw new MesError(rows.length ? `לפקע ${code.jobNo} אין משטח בממתין למשלוח` : "לא נמצא משטח");
    return { kind: "pick", jobNo: code.jobNo, pallets: atShip };
  }
  const p = (await palletsWhere(sql, member.plantId, { woNo: code.woNo }))[0];
  if (!p) throw new MesError("לא נמצא משטח");
  if (data.forTruck && (await anyPickup(sql, member.plantId, [p.order_id]))) throw new MesError(PICKUP_NO_TRUCK);
  if (back && back.woNo !== p.wo_no) throw new MesError("לא נמצא משטח");
  const why = await refusalReason(sql, member, p, { pull: true, backQty: back?.qty ?? 0 });
  const pull = why?.code === "pull";
  if (why && !pull) {
    // סגור בתיקון ידני: אומרים את זה במקום "לא בממתין למשלוח", ולאדמין מציעים להחזיר. לפי קוד הסירוב, לא לפי הטקסט
    if (why.code === "not-waiting") {
      const closure = await palletClosureOf(sql, member, p.id);
      if (closure) return { kind: "fixclosed", woId: closure.woId, woNo: closure.woNo, closedAt: closure.closedAt, canReopen: closure.canReopen, onNotes: closure.onNotes };
    }
    throw new MesError(why.text);
  }
  const card = await cardOf(sql, member.plantId, p.customer);
  const place = orderPlace(parseSpec(p.spec), card);
  // הטיוטה של ההזמנה הזו. הזמנה אחרת, גם של אותו לקוח, פותחת טיוטה משלה
  const current = (await sql<{ id: string; place_key: string; place_label: string; sent: boolean; delivery_id: string | null }>`
    select id, place_key, place_label, sent_at is not null as sent, delivery_id from ship_scans where plant_id = ${member.plantId} and user_id = ${member.userId} and order_key = ${p.order_key}
  `)[0];
  if (current?.sent) throw new MesError(SENT_LOCKED);
  // נדרשת בחירת כתובת: עד שנבחרה כתובת מוכרת לתעודת הטיוטה (ship_location_id), שואלים — והמשטח עוד לא נכנס
  const mustPick = (await pickCustomers(sql, member.plantId, [p.customer])).has(p.customer);
  const chosenAlready = Boolean(current?.delivery_id) && Boolean((await sql<{ loc: string | null }>`select ship_location_id as loc from deliveries where id = ${current!.delivery_id} and status = 'draft'`)[0]?.loc);
  let picked: PickedPlace | null = null;
  if (mustPick && !chosenAlready) {
    if (!data.pick) return { kind: "addressPick", customer: p.customer, woNo: p.wo_no, places: await knownPlaces(sql, member.plantId, p.customer) };
    picked = await resolvePick(sql, member.plantId, p.customer, data.pick);
  }
  const empty = !current || Number((await sql<{ n: number }>`select count(*)::int as n from ship_scan_pallets where scan_id = ${current.id}`)[0]?.n ?? 0) === 0;
  if (!empty && current && current.place_key !== place.key && !data.samePlace) {
    return { kind: "place", draftPlace: current.place_label, thisPlace: place.label, woNo: p.wo_no };
  }
  // שפת המסמכים של הלקוח (בכרטיס; לקוח חו״ל — אנגלית)
  const lang: DeliveryLang = customerLang({ docLang: card?.doc_lang, foreign: card?.foreign_customer });
  let scanId = current?.id ?? "";
  if (!current) {
    scanId = crypto.randomUUID();
    await sql`
      insert into ship_scans (id, plant_id, user_id, user_name, customer, place_key, place_label, lang, order_key, partner_id)
      values (${scanId}, ${member.plantId}, ${member.userId}, ${member.displayName}, ${p.customer}, ${place.key}, ${place.label}, ${lang}, ${p.order_key}, ${member.partnerId ?? ""})
      on conflict (plant_id, user_id, order_key) do nothing
    `;
    scanId = (await sql<{ id: string }>`select id from ship_scans where plant_id = ${member.plantId} and user_id = ${member.userId} and order_key = ${p.order_key}`)[0]!.id;
  } else if (empty) {
    // טיוטה ריקה: הסריקה הראשונה קובעת לקוח, יעד ושפה
    await sql`update ship_scans set customer = ${p.customer}, place_key = ${place.key}, place_label = ${place.label}, lang = ${lang} where id = ${scanId}`;
  }
  // wo_id ייחודי: שני מחסנאים שסורקים באותו רגע — רק אחד מצליח
  const insertPallet = (q: Sql) => q<{ wo_id: string }>`
    insert into ship_scan_pallets (wo_id, scan_id, plant_id) values (${p.id}, ${scanId}, ${member.plantId})
    on conflict (wo_id) do nothing returning wo_id
  `;
  let older: string[] = [];
  let backed: ExtKept | undefined;
  if (pull || back) {
    // משטח סופרמרקט בלי משיכה: המשיכה והטיוטה באותה טרנזקציה — אין משטח בטיוטה בלי משיכה, ואין משיכה בלי המשטח.
    // משטח שחזר מהספק (הבעלים 7.12): ההורדה מהספק והטיוטה באותה טרנזקציה — הכמות זזה פעם אחת, ורק אם המשטח באמת נכנס
    older = await withTransaction(async (tx) => {
      // יעד הספק כבר קטן מכמות המשטח (הבעלים 7.12): לוקחים מה שנשאר, ומה שלא ירד מהספק עדיין מותר בבדיקת הכמות — לא חוסמים
      let rest = 0;
      if (back) {
        const took = await extTakeOffSupplier(tx, member, { allocationId: back.allocationId, qty: back.qty, palletWoId: p.id, palletWoNo: p.wo_no, reason: back.reason, action: "reroute_back" });
        if (took) backed = { woNo: p.wo_no, partnerName: took.partnerName, qty: took.took };
        rest = Math.max(0, back.qty - (took?.took ?? 0));
      }
      if (!pull) {
        const again = await refusalReason(tx, member, p, { backQty: rest });
        if (again) throw new MesError(again.text);
        if (!(await insertPallet(tx))[0]) throw new MesError((await refusal(tx, member, p)) || "המשטח נתפס עכשיו בטיוטה אחרת");
        return [];
      }
      const made = await (await import("@/lib/mes/stock-calloff.server")).pullForScan(tx, member, { woId: p.id, woNo: p.wo_no, orderId: p.order_id, qty: Number(p.qty) });
      // עכשיו, כשהמשטח במשיכה: שאר הבדיקות (כמות ההזמנה וכו') כמו לכל משטח
      const again = await refusalReason(tx, member, p);
      if (again) throw new MesError(again.text);
      if (!(await insertPallet(tx))[0]) throw new MesError((await refusal(tx, member, p)) || "המשטח נתפס עכשיו בטיוטה אחרת");
      return made?.older ?? [];
    });
  } else {
    const took = await insertPallet(sql);
    if (!took[0]) throw new MesError((await refusal(sql, member, p)) || "המשטח נתפס עכשיו בטיוטה אחרת");
  }
  await syncDraftDoc(member, scanId);
  if (picked) await applyPickToDraft(sql, member, scanId, picked);
  const mates = await linkStationMates(sql, member, scanId, p.id, p.wo_no);
  const draft = await loadDraft(sql, member, scanId);
  // הסריקה נסגרה בדיוק עכשיו בהנפקה מהמשרד, והמשטח הזה לא בתעודה
  if (!draft) throw new MesError("הטיוטה נסגרה עכשיו במשרד: המשטח לא נכנס לתעודה. סרקו אותו שוב");
  return { kind: "added", draft, drafts: await loadDrafts(sql, member), woNo: p.wo_no, ...(kept ? { kept } : {}), ...(backed ? { backed } : {}), ...(older.length ? { older } : {}), ...(mates.length ? { mates } : {}) };
}

/**
 * The worker marked at the station that this pallet sits with others ("שלט נוסף על אותו משטח" in the station report, the owner 13.12;
 * pallets.group_id, palletMatesOf): when one of them is already in this draft, the two lines get the shared pallet number by themselves,
 * as if the storekeeper pressed the button. A mate of the same item (one line) or on a line of several pallets is left as it is
 * (samePalletCore refuses it); nothing here blocks the scan. Returns the mates linked now.
 */
async function linkStationMates(sql: Sql, member: Member, scanId: string, woId: string, woNo: string): Promise<string[]> {
  const mates = (await (await import("@/lib/mes/pallet-api")).palletMatesOf(sql, member.plantId, [woId])).get(woId) ?? [];
  if (!mates.length) return [];
  const here = new Set(
    (await sql<{ wo_id: string }>`select wo_id from ship_scan_pallets where plant_id = ${member.plantId} and scan_id = ${scanId} and wo_id = any(${mates.map((m) => m.woId)}::text[])`).map((r) => r.wo_id),
  );
  const linked: string[] = [];
  for (const m of mates) {
    if (!here.has(m.woId)) continue;
    try {
      await samePalletCore(member, { woNo: m.woNo, withWoNo: woNo });
      linked.push(m.woNo);
    } catch {
      // the same item, or a line of several pallets: the storekeeper decides on the draft
    }
  }
  return linked;
}

/** הכתובת שנבחרה נקבעת על תעודת הטיוטה (כמו "מקום אחר": כתובת, מקום מהכרטיס, איש קשר, טלפון והערה), ונרשמת בהיסטוריה */
async function applyPickToDraft(sql: Sql, member: Member, scanId: string, place: PickedPlace): Promise<void> {
  const doc = (await sql<{ delivery_id: string | null }>`select delivery_id from ship_scans where id = ${scanId} and plant_id = ${member.plantId}`)[0]?.delivery_id;
  if (!doc) return;
  const keep = Boolean(place.contact || place.phone || place.note);
  const done = await sql<{ id: string }>`
    update deliveries set ship_address = ${place.address}, ship_location_id = ${place.locationId || null}, ship_lat = null, ship_lng = null, ship_geo_quality = '',
      ship_contact = case when ${keep} then ${place.contact} else ship_contact end,
      ship_phone = case when ${keep} then ${place.phone} else ship_phone end,
      ship_info = case when ${keep} then ${place.note} else ship_info end
    where id = ${doc} and plant_id = ${member.plantId} and status = 'draft' returning id
  `;
  if (!done[0]) return;
  await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${member.plantId}, ${doc}, 'note', ${`כתובת האספקה נבחרה בסריקה: ${place.address}`.slice(0, 500)}, ${member.displayName})
  `;
}

/**
 * Two signs on one physical pallet (the owner 2.12, via the CTO: "סריקת שלט ראשון וסימון באפליקציה של שלט נוסף על אותו משטח - בתעודה שני המקטים
 * יסומנו על אותו המשטח"). Nothing new on the note: the two lines get the same number in the draft's own pallet-number field
 * (delivery_lines.pallet_no, as typing it on the draft; the scan keeps it, lineEditsOf), so the note prints "משטח מספר N (משותף)" on both and
 * counts one physical pallet (sharedPalletLines, physicalPallets). Only inside one draft (= one customer and one order key); a line with several
 * pallets is typed by hand on the draft, since the scan can't know which of them holds the second sign. undo: the pallet's line loses the number.
 */
export async function samePalletCore(member: Member, data: { woNo: string; withWoNo?: string; undo?: boolean }): Promise<ScanDraft[]> {
  requireScanner(member);
  const wanted = [data.woNo, ...(data.undo ? [] : [data.withWoNo ?? ""])].map((x) => x.trim()).filter(Boolean);
  if (wanted.length !== (data.undo ? 1 : 2) || new Set(wanted).size !== wanted.length) throw new MesError("סורקים שני שלטים שונים");
  await withTransaction(async (sql) => {
    const rows = await sql<{ scan_id: string; wo_no: string; order_id: string; delivery_id: string | null; sent: boolean }>`
      select sp.scan_id, w.wo_no, w.order_id, s.delivery_id, s.sent_at is not null as sent
      from ship_scan_pallets sp join work_orders w on w.id = sp.wo_id join ship_scans s on s.id = sp.scan_id
      where s.plant_id = ${member.plantId} and s.user_id = ${member.userId} and w.wo_no = any(${wanted}::text[])
    `;
    for (const no of wanted) if (!rows.some((r) => r.wo_no === no)) throw new MesError(`${palletName(no)} לא בטיוטה שלך: סורקים אותו קודם`);
    if (new Set(rows.map((r) => r.scan_id)).size > 1) throw new MesError("שני השלטים בטיוטות שונות (לקוח או הזמנה אחרים). משטח משותף רק באותה תעודה");
    const scanId = rows[0]!.scan_id;
    await sql`select id from ship_scans where id = ${scanId} for update`;
    if (rows[0]!.sent) throw new MesError(SENT_LOCKED);
    const doc = rows[0]!.delivery_id;
    if (!doc || !(await sql`select 1 from deliveries where id = ${doc} and status = 'draft' for update`).length) throw new MesError("התעודה כבר לא טיוטה");
    const orders = [...new Set(rows.map((r) => r.order_id))];
    // the same item is one line: two of its pallets become one at the shipping station ("איחוד משטח"), never here (the owner 13.12: say how)
    if (!data.undo && orders.length === 1) throw new MesError("שני השלטים של אותו פריט: מוציאים אותם מהטיוטה, מאחדים בתחנת ממתין למשלוח (איחוד משטח) וסורקים את המשטח המאוחד");
    const lines = await sql<{ id: string; order_id: string; pallet_no: string }>`select id, order_id, pallet_no from delivery_lines where delivery_id = ${doc}`;
    const lineOf = (orderId: string) => lines.find((l) => l.order_id === orderId);
    const names = wanted.map((n) => palletName(n)).join(" ו־");
    if (data.undo) {
      const line = lineOf(orders[0]!);
      if (!line?.pallet_no) throw new MesError("לשלט הזה אין משטח משותף");
      await sql`update delivery_lines set pallet_no = '' where id = ${line.id}`;
      await sql`
        insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${doc}, 'note', ${`ביטול משטח משותף: ${names} (היה משטח מספר ${line.pallet_no})`.slice(0, 500)}, ${member.displayName})
      `;
      return;
    }
    const counts = await sql<{ order_id: string; n: number }>`
      select w.order_id, count(*)::int as n from ship_scan_pallets sp join work_orders w on w.id = sp.wo_id where sp.scan_id = ${scanId} and w.order_id = any(${orders}::text[]) group by w.order_id
    `;
    if (counts.some((c) => Number(c.n) > 1)) throw new MesError("לשורה יש כמה משטחים בטיוטה: את מספרי המשטחים מקלידים בטיוטה");
    const first = lineOf(rows.find((r) => r.wo_no === wanted[0])!.order_id);
    const second = lineOf(rows.find((r) => r.wo_no === wanted[1])!.order_id);
    if (!first || !second) throw new MesError("השורות של הטיוטה עוד לא נכתבו. סורקים שוב");
    // a sign joining a pallet that already holds others takes that pallet's number, whichever of the two was named first (the owner 14.12:
    // tick one, scan the next): before, the second sign got a new number and left its group
    const base = first.pallet_no.trim() ? first.pallet_no : second.pallet_no;
    const no = sharedPalletNo(base, lines.filter((l) => l.id !== first.id && l.id !== second.id).map((l) => l.pallet_no));
    await sql`update delivery_lines set pallet_no = ${no} where id = any(${[first.id, second.id]}::text[])`;
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${member.plantId}, ${doc}, 'note', ${`שלט נוסף על אותו משטח: ${names} על משטח מספר ${no}`.slice(0, 500)}, ${member.displayName})
    `;
  });
  return loadDrafts(await getSql(), member);
}

/** the screen's button "שלט נוסף על אותו משטח" (and its undo) */
export const samePallet = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woNo: str(o.woNo, 80), withWoNo: str(o.withWoNo, 80), undo: o.undo === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ScanDraft[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      return samePalletCore(member, data);
    });
  });

/** הסרת משטח מהטיוטה — חוזר לממתין */
export const removeScanPallet = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ woId: str(obj(input).woId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ScanDraft[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      requireScanner(member);
      const sql = await getSql();
      const sent = (await sql<{ id: string }>`
        select s.id from ship_scan_pallets p join ship_scans s on s.id = p.scan_id
        where p.wo_id = ${data.woId} and s.plant_id = ${member.plantId} and s.user_id = ${member.userId} and s.sent_at is not null
      `)[0];
      if (sent) throw new MesError(SENT_LOCKED);
      const gone = await sql<{ scan_id: string }>`
        delete from ship_scan_pallets where wo_id = ${data.woId}
          and scan_id in (select id from ship_scans where plant_id = ${member.plantId} and user_id = ${member.userId} and sent_at is null)
        returning scan_id
      `;
      if (gone[0]) await syncDraftDoc(member, gone[0].scan_id);
      // משיכה שהסריקה רשמה למשטח הזה יוצאת איתו (משיכה של המשרד לא משתנה)
      if (gone[0]) await (await import("@/lib/mes/stock-calloff.server")).releaseScanPulls(sql, member.plantId, [data.woId]);
      return loadDrafts(sql, member);
    });
  });

/** ביטול טיוטה — כל המשטחים חוזרים לממתין, תעודת הטיוטה מבוטלת. אין תנועת מלאי */
export const cancelScanDraft = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ scanId: str(obj(input ?? {}).scanId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      requireScanner(member);
      const sql = await getSql();
      const scan = await myScan(sql, member, data.scanId);
      if (!scan) return true;
      if (scan.sent) throw new MesError(SENT_LOCKED);
      if (scan.delivery_id) await cancelDraftDoc(sql, member, scan.delivery_id, "טיוטת סריקה בוטלה");
      const held = (await sql<{ wo_id: string }>`select wo_id from ship_scan_pallets where scan_id = ${scan.id} and plant_id = ${member.plantId}`).map((r) => r.wo_id);
      await sql`delete from ship_scans where id = ${scan.id} and plant_id = ${member.plantId}`;
      await (await import("@/lib/mes/stock-calloff.server")).releaseScanPulls(sql, member.plantId, held);
      return true;
    });
  });

/**
 * אישור והפקה של טיוטה אחת: תעודה על כל מה שנסרק בה, מונפקת מיד. חסר משקל קרטון למק״ט (מעולם לא נשמר) — מחזיר מה לשאול;
 * לקוח חו״ל בלי HS CODE — אותו דבר. השאר — מהפקע ומכרטיס הלקוח, בלי שאלות.
 */
export const confirmScanDraft = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ...scanIssueInput(obj(input)), scanId: str(obj(input).scanId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ConfirmReply>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      requireScanner(member);
      // ספק לא מנפיק: המשרד מאשר, והתעודה יוצאת במדפסת שלו (בעלים 10.11)
      if (member.partnerId) throw new MesError("את התעודה מאשר המשרד: «סיימתי, שלח למשרד»");
      const scan = await myScan(await getSql(), member, data.scanId);
      if (!scan) throw new MesError("אין משטחים בטיוטה");
      const reply = await confirmScanCore(member, scan.id, data);
      if (reply.kind !== "done") return reply;
      // התעודה עצמה, להדפסה למשרד (בעלים 9.11): מי שסורק לא בהכרח רשאי לפתוח תעודות. נפילה כאן לא מבטלת הנפקה שכבר קרתה
      return { ...reply, doc: await readDelivery(member, reply.deliveryId).catch(() => undefined) };
    });
  });

/** הסגירה וההפקה של טיוטה: מי שסרק ("אשר והפק"), או מנהל אדמיניסטרציה ובעלים מהמשרד (issueDelivery) */
export async function confirmScanCore(member: Member, scanId: string, data: { weights: Record<string, number>; hsCode: string }): Promise<ConfirmReply> {
      const sql = await getSql();
      let draft = await loadDraft(sql, member, scanId);
      if (!draft || draft.pallets.length === 0) throw new MesError("אין משטחים בטיוטה");
      // טיוטה של ספק: מאשרים רק אחרי שהוא סיים ושלח (בעלים 10.11: "כפתור שליחה"), לא באמצע סריקה
      const owner = (await sql<{ partner_id: string }>`select partner_id from ship_scans where id = ${scanId} and plant_id = ${member.plantId}`)[0];
      if (owner?.partner_id && !draft.sentAt) throw new MesError("הספק עוד סורק את הטיוטה הזו. מאשרים אחרי שהוא לוחץ «סיימתי, שלח למשרד»");
      // התעודה נפתחה עם הסריקה הראשונה; טיוטה ישנה בלי תעודה — נפתחת עכשיו
      if (!draft.docId) {
        await syncDraftDoc(member, draft.id);
        draft = (await loadDraft(sql, member, scanId))!;
      }
      // בדיקה אחרונה לפני ההפקה: כל משטח עדיין בממתין, לא יצא, ובטיוטה הזו
      const rows = await palletsWhere(sql, member.plantId, { ids: draft.pallets.map((p) => p.woId) });
      // איסוף עצמי: טיוטה של משאית לא מופקת כתעודה על המשאית. את התעודה מפיקים מהמשרד, והיא לא נכנסת לסידור
      if ((await sql`select 1 from ship_scans where id = ${scanId} and plant_id = ${member.plantId} and device_id is not null`).length && (await anyPickup(sql, member.plantId, rows.map((r) => r.order_id)))) throw new MesError(PICKUP_NO_TRUCK);
      const shippedIn = await shippedNotes(sql, rows.map((r) => r.id));
      for (const r of rows) {
        if (r.active_center !== "ship") throw new MesError(`פקע ${r.wo_no} כבר לא בממתין למשלוח — הסירו אותו מהטיוטה`);
        const shipped = shippedIn.get(r.id);
        if (shipped) throw new MesError(`פקע ${r.wo_no} יצא בתעודה ${docLabel(shipped)} — הסירו אותו מהטיוטה`);
      }
      const card = await cardOf(sql, member.plantId, draft.customer);
      // משקל קרטון לכל מק״ט עם קרטונים: מה שהוקלד עכשיו, מה שנשמר, או מהתעודה האחרונה של אותו מק״ט.
      // נשמר עם יח׳ בקרטון ומשקל הנייר של אז — השתנו, המשקל משתנה באותו יחס (scaledCartonKg)
      const orderOf = new Map(rows.map((r) => [r.order_id, r]));
      const perNow = await perCartonOfOrders(sql, member.plantId, [...orderOf.keys()]);
      const nowOf = (orderId: string) => {
        const r = orderOf.get(orderId);
        return { perCarton: perNow.get(orderId) ?? 0, gsm: r ? gsmOf(r.center_traits, parseSpec(r.spec).gsm) : 0 };
      };
      // מה שנערך בטיוטה נכנס לתעודה: משקל קרטון שהוקלד שם לא נשאל שוב, ונשמר לפעם הבאה כמו שהוקלד כאן
      const edited = withEdits(draft.lines, await lineEditsOf(sql, member.plantId, draft.docId));
      const items = [...new Map(edited.filter((l) => l.cartons > 0).map((l) => [l.itemCode, l])).values()];
      const baseOf = new Map<string, CartonBase>();
      const typed: [string, CartonBase][] = [];
      const missing: { itemCode: string; description: string }[] = [];
      for (const l of items) {
        const kg = data.weights[l.itemCode] || l.cartonKg;
        let base: CartonBase | null = null;
        if (kg) {
          base = { kg, ...nowOf(l.orderId), ...(l.perCartonSet ? { perCarton: l.perCarton } : {}) };
          typed.push([l.itemCode, base]);
        }
        if (!base) {
          const saved = (await sql<{ kg: string; per_carton: number; gsm: string }>`
            select carton_kg::text as kg, per_carton, gsm::text as gsm from pack_weights where plant_id = ${member.plantId} and item_code = ${l.itemCode}
          `)[0];
          if (saved && Number(saved.kg) > 0) base = { kg: Number(saved.kg), perCarton: Number(saved.per_carton), gsm: Number(saved.gsm) };
        }
        if (!base) {
          const last = (await sql<{ kg: string; per_carton: number }>`
            select d.carton_kg::text as kg, d.per_carton from deliveries d join delivery_lines dl on dl.delivery_id = d.id
            where d.plant_id = ${member.plantId} and dl.item_code = ${l.itemCode} and d.carton_kg > 0 and d.status <> 'cancelled'
            order by d.created_at desc limit 1
          `)[0];
          if (last) base = { kg: Number(last.kg), perCarton: Number(last.per_carton), gsm: 0 };
        }
        if (base) baseOf.set(l.itemCode, base);
        else missing.push({ itemCode: l.itemCode, description: l.description });
      }
      const foreign = Boolean(card?.foreign_customer);
      const hsMissing = Boolean(foreignCardProblem({ foreign, hsCode: data.hsCode || card?.hs_code || "" }));
      if (missing.length || hsMissing) return { kind: "need", weights: missing, hsCode: hsMissing };
      // מה שהוקלד נשמר לפעם הבאה
      for (const [itemCode, b] of typed) {
        await sql`
          insert into pack_weights (plant_id, item_code, carton_kg, per_carton, gsm, set_by)
          values (${member.plantId}, ${itemCode}, ${b.kg}, ${b.perCarton}, ${b.gsm}, ${member.displayName})
          on conflict (plant_id, item_code) do update
            set carton_kg = excluded.carton_kg, per_carton = excluded.per_carton, gsm = excluded.gsm, set_at = now(), set_by = excluded.set_by
        `;
      }
      if (foreign && data.hsCode && !card?.hs_code) {
        await sql`update customers set hs_code = ${data.hsCode} where plant_id = ${member.plantId} and name = ${draft.customer}`;
      }
      const lang: DeliveryLang = foreign ? "en" : draft.lang;
      const lines = edited.map((l) => {
        const base = baseOf.get(l.itemCode);
        // מה שהוקלד עכשיו או בטיוטה הוא המשקל; מה שנשמר פעם — לפי היחס של היום
        const kg = data.weights[l.itemCode] || l.cartonKg || (base ? scaledCartonKg(base, nowOf(l.orderId)) : 0);
        return { ...l, kg, weight: scannedWeight(l, kg) };
      });
      const pack = packTotals(lines.map((l) => ({ ...l, cartonKg: l.kg, weightKg: l.weight })));
      const id = draft.docId;
      const docNo = draft.docNo;
      const today = await todayInIsrael();
      // הכל יחד או בכלל לא: אם ההנפקה נכשלה (למשל המלאי השתנה), התעודה נשארת טיוטה והסריקה כמו שהייתה
      // תביעה כפולה בשריון הצל (LOGIX, מתג logix.shadow) נרשמת בתור אחרי הביטול
      await (await import("@/lib/mes/pallet-reserve.server")).withReserveReview(() => withTransaction(async (tx) => {
        // מי שסורק ברגע הזה מחכה, ואחרי הסגירה הסריקה שלו כבר לא קיימת
        const open = (await tx<{ user_id: string; user_name: string; partner_id: string; task_id: string; sent: boolean; device_id: string | null }>`
          select user_id, user_name, partner_id, task_id, sent_at is not null as sent, device_id from ship_scans where id = ${draft!.id} and plant_id = ${member.plantId} for update
        `)[0];
        if (!open) throw new MesError("הטיוטה כבר נסגרה");
        // הספק החזיר לעריכה בדיוק עכשיו
        if (open.partner_id && !open.sent) throw new MesError("הספק החזיר את הטיוטה לעריכה. מאשרים אחרי שהוא שולח שוב");
        const now = (await tx<{ wo_id: string }>`select wo_id from ship_scan_pallets where scan_id = ${draft!.id} and plant_id = ${member.plantId}`).map((r) => r.wo_id).sort();
        if (now.join() !== draft!.pallets.filter((p) => !p.loose).map((p) => p.woId).sort().join()) throw new MesError("נסרק עוד משטח בדיוק עכשיו. בדקו את הטיוטה ונסו שוב");
        const boxesNow = await tx<{ box_id: string; wo_id: string; qty: number }>`select box_id, wo_id, qty from ship_scan_boxes where scan_id = ${draft!.id} and plant_id = ${member.plantId}`;
        if (boxesNow.map((b) => b.box_id).sort().join() !== draft!.boxes.map((b) => b.id).sort().join()) throw new MesError("נסרק עוד קרטון בדיוק עכשיו. בדקו את הטיוטה ונסו שוב");
        // הכתובת, איש הקשר והערת המשלוח נקבעו כשהתעודה נפתחה, ואולי נערכו בטיוטה: לא נכתבים כאן מחדש. תאריך שנבחר בטיוטה נשאר
        await tx`
          update deliveries set
            customer = ${draft!.customer}, doc_date = case when doc_date_changed_at is null then ${today}::date else doc_date end, lang = ${lang},
            pallets = ${pack.pallets}, cartons = ${pack.cartons}, per_carton = ${pack.perCarton},
            carton_kg = ${pack.cartonKg}, weight_kg = ${pack.weightKg},
            hs_code = ${data.hsCode || card?.hs_code || ""}
          where id = ${id} and plant_id = ${member.plantId} and status = 'draft'
        `;
        await tx`delete from delivery_lines where delivery_id = ${id}`;
        for (const l of lines) {
          await tx`
            insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no, pallets, pallet_no, carton_kg, per_carton_set, cartons, weight_kg, per_carton, pack_split, pack_by_line)
            values (${crypto.randomUUID()}, ${id}, ${l.orderId}, ${l.itemCode}, ${l.description}, ${l.qty}, ${l.orderNo}, ${l.jobNo}, ${l.pallets}, ${l.palletNo}, ${l.kg}, ${l.perCartonSet}, ${l.cartons}, ${l.weight}, ${l.perCarton}, ${l.split}, true)
          `;
        }
        await tx`delete from delivery_pallets where delivery_id = ${id}`;
        for (const p of draft!.pallets.filter((x) => !x.loose)) {
          await tx`
            insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty, cartons)
            values (${id}, ${p.woId}, ${member.plantId}, ${p.woNo}, ${p.orderId}, ${p.qty}, ${p.cartons})
          `;
        }
        // קרטונים: נחתכים מהמשטח לתת־פק״ע שיוצאת בתעודה, והמשטח נשאר בממתין עם פחות (בעלים 16.11: "זה מוריד את הכמות במשטח")
        for (const p of draft!.pallets.filter((x) => x.loose)) {
          const mine = boxesNow.filter((b) => b.wo_id === p.woId);
          const take = mine.reduce((n, b) => n + Number(b.qty), 0);
          const out = await cutCartons(tx, member, p.woId, take, mine.length, docLabel(docNo));
          await tx`
            insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty, cartons)
            values (${id}, ${out.id}, ${member.plantId}, ${out.woNo}, ${p.orderId}, ${take}, ${mine.length})
          `;
          for (const b of mine) {
            await tx`
              insert into delivery_boxes (delivery_id, box_id, plant_id, pallet_wo_id, wo_id, qty)
              values (${id}, ${b.box_id}, ${member.plantId}, ${p.woId}, ${out.id}, ${b.qty})
            `;
          }
        }
        if (open.partner_id) await tx`update deliveries set partner_id = ${open.partner_id} where id = ${id}`;
        await issueDeliveryCore(member, id, tx);
        // טיוטה מהטלפון של משאית (בעלים 16.11): התעודה עולה על המשאית הזו להיום, ומופיעה אצל הנהג כתחנה עד שהמשרד מחשב סידור מחדש
        if (open.device_id) {
          // LOGIX 0 באג 6: אותו כותב כמו הלוח והבוט (placeNoteOnDay)
          await (await import("@/lib/mes/note-day.server")).placeNoteOnDay(tx, member, id, today, open.device_id);
          await tx`update truck_day_plans set stale = true where device_id = ${open.device_id} and day = ${today}::date`;
        }
        if (open.task_id) await tx`update tasks set status = 'done', done_at = now(), updated_at = now() where id = ${open.task_id} and plant_id = ${member.plantId} and status <> 'done'`;
        if (open.user_id !== member.userId) await logDeliveryEvent(member.plantId, id, "scan_closed", `הסריקה של ${open.user_name} נסגרה בהנפקה מהמשרד, עם ${draft!.pallets.length.toLocaleString("he-IL")} משטחים`, member.displayName, tx);
        await tx`delete from ship_scans where id = ${draft!.id} and plant_id = ${member.plantId}`;
      }));
      await wantHashSync(member.plantId);
      // מייל אוטומטי ותור החתימה בוואטסאפ: לא מכשילים את ההנפקה, ולא נכשלים בשקט (note-after-issue.server, audit 10.12 #11 #22)
      const autoMail = await (await import("@/lib/mes/api/note-after-issue.server")).afterNoteIssued(member, id);
      return { kind: "done", deliveryId: id, docNo, autoMail };
}

/**
 * קרטונים שנלקחו ממשטח בממתין למשלוח (בעלים 16.11): הכמות שלהם נחתכת מהמשטח לתת־פק״ע חדשה בממתין (245356/3/1),
 * שיוצאת בתעודה כולה. המשטח יורד, קודם במה שקיבל תווית. לקחו את כל המשטח: הוא עצמו יוצא, בלי חיתוך.
 * המלאי של ההזמנה לא משתנה (אותה כמות בשתי פקעות בממתין); התעודה לוקחת אותו בהנפקה כמו תמיד. ביטול התעודה מחזיר את החלק לממתין.
 * התנועה במשטח לא מתבטלת מהשאילתא (NOT_UNDOABLE.cartons): מחזירים בביטול התעודה.
 */
async function cutCartons(tx: Sql, member: Member, palletId: string, take: number, count: number, label: string): Promise<{ id: string; woNo: string }> {
  const w = (await tx<{ id: string; wo_no: string; order_id: string; qty: number; boxed_here: number; gross_qty: number; job_type: string; comb_code: string; sheet_cut: number | null; cut_step_id: string | null; after_route: string | null; customer: string; order_no: string; item_code: string; description: string }>`
    select w.id, w.wo_no, w.order_id, w.qty, w.boxed_here, w.gross_qty, w.job_type, w.comb_code, w.sheet_cut, w.cut_step_id, w.after_route,
           o.customer, o.order_no, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description
    from work_orders w join orders o on o.id = w.order_id
    where w.id = ${palletId} and w.plant_id = ${member.plantId} and w.status = 'released'
    for update of w
  `)[0];
  if (!w) throw new MesError("המשטח של הקרטונים כבר לא בממתין למשלוח. בדקו את הטיוטה");
  const content = Number(w.qty) + Number(w.boxed_here || 0);
  if (take > content) throw new MesError(`ב${palletName(w.wo_no)} נשארו ${content.toLocaleString("he-IL")} יח׳, פחות מהקרטונים שנסרקו ממנו. בדקו את הטיוטה`);
  if (take === content) {
    // כל הקרטונים של משטח סופרמרקט: המשטח עצמו יוצא, ולכן הוא נכנס למשיכה (LOGIX-PARTIAL: בלי משיכה מהמשרד, המחסנאי מושך)
    if ((await tx<{ supply_mode: string }>`select supply_mode from orders where id = ${w.order_id}`)[0]?.supply_mode === "stock") {
      await (await import("@/lib/mes/stock-calloff.server")).pullForScan(tx, member, { woId: w.id, woNo: w.wo_no, orderId: w.order_id, qty: content });
    }
    return { id: w.id, woNo: w.wo_no };
  }
  const kids = await tx<{ wo_no: string }>`select wo_no from work_orders where plant_id = ${member.plantId} and wo_no like ${`${w.wo_no}/%`}`;
  const childNo = (no: string) => (no.startsWith(w.wo_no + "/") ? no.slice(w.wo_no.length + 1) : "");
  const n = Math.max(0, ...kids.map((k) => (/^[0-9]+$/.test(childNo(k.wo_no)) ? Number(childNo(k.wo_no)) : 0))) + 1;
  const cutNo = `${w.wo_no}/${n}`;
  const cutId = crypto.randomUUID();
  const snap = await captureSnap(member.plantId, w.id, tx);
  const after = takeFromPallet(Number(w.qty), Number(w.boxed_here || 0), take);
  await tx`update work_orders set qty = ${after.qty}, boxed_here = ${after.boxedHere} where id = ${w.id}`;
  await tx`
    insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, sheet_ups, comb_code, qty_in_sheets, sheet_cut, cut_step_id, after_route)
    values (${cutId}, ${member.plantId}, ${cutNo}, ${w.order_id}, ${take}, ${take}, ${w.job_type}, ${w.wo_no}, 'released', ${member.userId}, 0, ${w.comb_code}, false, ${w.sheet_cut}, ${w.cut_step_id}, ${w.after_route ?? ""})
  `;
  await tx`
    insert into route_steps (id, work_order_id, seq, center_id, status, split, rework, cut_mult)
    values (${crypto.randomUUID()}, ${cutId}, 1, 'ship', 'active', false, false, false)
  `;
  await tx`
    insert into pallets (id, plant_id, source_wo_id, dest_wo_id, pallet_no, qty, from_center, to_center, kind, copies, with_logo, operator_name, machine_name, printer_name, customer, order_no, item_code, description, wo_no, dest_wo_no, own_qty)
    values (${crypto.randomUUID()}, ${member.plantId}, ${w.id}, ${cutId}, ${String(n)}, ${take}, 'ship', 'ship', 'split', 0, false, ${member.displayName}, '', '', ${w.customer}, ${w.order_no}, ${w.item_code}, ${w.description}, ${w.wo_no}, ${cutNo}, 0)
  `;
  // מחסן סופרמרקט: התת־פקע שנחתכה נרשמת במשיכה הפתוחה של ההזמנה, וממקמת אותה באותו מקום במחסן
  if ((await tx<{ supply_mode: string }>`select supply_mode from orders where id = ${w.order_id}`)[0]?.supply_mode === "stock") {
    await (await import("@/lib/mes/stock-calloff.server")).addCutToCalloff(tx, member, w.order_id, { woId: cutId, woNo: cutNo, qty: take });
    await tx`update work_orders set fg_location = (select fg_location from work_orders where id = ${w.id}) where id = ${cutId}`;
  }
  const summary = `${count.toLocaleString("he-IL")} קרטונים (${take.toLocaleString("he-IL")} יח׳) נלקחו מהמשטח לתעודה ${label} · ${cutNo} · במשטח נשארו ${(content - take).toLocaleString("he-IL")}`;
  await tx`
    insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
    values (${crypto.randomUUID()}, ${member.plantId}, ${w.id}, 'cartons', ${summary}, ${member.userId}, ${JSON.stringify(snap)})
  `;
  return { id: cutId, woNo: cutNo };
}

/** באיזו תעודה כבר יצא כל משטח */
export async function shippedNotes(sql: Sql, woIds: string[]): Promise<Map<string, string>> {
  if (!woIds.length) return new Map();
  const rows = await sql<{ wo_id: string; doc_no: string }>`
    select dp.wo_id, d.doc_no from delivery_pallets dp join deliveries d on d.id = dp.delivery_id
    where dp.wo_id in (select jsonb_array_elements_text(${JSON.stringify(woIds)}::jsonb)) and d.status <> 'cancelled'
  `;
  return new Map(rows.map((r) => [r.wo_id, r.doc_no]));
}

/** המשטחים של טיוטה בסריקה, לתעודה במשרד (getDelivery), עם מה שעוצר כל אחד מלצאת */
export async function draftPalletsOfNote(sql: Sql, member: Member, deliveryId: string): Promise<DraftPallet[]> {
  const scan = (await sql<{ id: string }>`select id from ship_scans where delivery_id = ${deliveryId} and plant_id = ${member.plantId} limit 1`)[0];
  if (!scan) return [];
  const draft = await loadDraft(sql, member, scan.id);
  if (!draft) return [];
  const ids = draft.pallets.map((p) => p.woId);
  const center = new Map((await palletsWhere(sql, member.plantId, { ids })).map((r) => [r.id, r.active_center]));
  const shippedIn = await shippedNotes(sql, ids);
  return draft.pallets.map((p) => {
    const shipped = shippedIn.get(p.woId);
    const problem = shipped ? `יצא בתעודה ${docLabel(shipped)}` : center.get(p.woId) !== "ship" ? "כבר לא בממתין למשלוח" : "";
    return { woId: p.woId, woNo: p.woNo, orderId: p.orderId, qty: p.qty, problem, cartons: p.cartons, loose: Boolean(p.loose) };
  });
}

/** ספק שסורק משטח שלא יצא אצלו */
export const NOT_YOURS = "המשטח הזה לא יצא אצלכם";
/** טיוטה שנשלחה למשרד נעולה */
export const SENT_LOCKED = "הטיוטה נשלחה למשרד ונעולה עד האישור. כדי לשנות: «החזרה לעריכה»";

const LAST_ITEM = "זה מה שנשאר בטיוטה. כדי לוותר עליה כולה: ביטול תעודה";

/**
 * הסרה מטיוטה במשרד (בעלים 5.11, M00022/26: "צריך לאפשר לאדמיניסטרציה עריכה (לדוגמא הסרה של פריט מהתעודה)"): משטח אחד (woId), או פריט שלם (orderId).
 * בטיוטה בסריקה המשטח חוזר להיות פנוי והשורות נכתבות מחדש. הכל תחת הנעילה של הסריקה, אז סריקה או הנפקה באותו רגע מחכות ורואות את התוצאה.
 * הסריקה של העובד נשארת פתוחה. מה שנשאר אחרון לא מוסר: לביטול יש כפתור משלו, עם סיבה.
 */
export const removeDraftItem = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), woId: str(o.woId, 80), orderId: str(o.orderId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<true>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const today = await todayInIsrael();
      return withTransaction(async (tx) => {
        const scan = (await tx<{ id: string }>`select id from ship_scans where delivery_id = ${data.id} and plant_id = ${member.plantId} for update`)[0];
        const doc = (await tx<{ status: string }>`select status from deliveries where id = ${data.id} and plant_id = ${member.plantId} for update`)[0];
        if (!doc) throw new MesError("תעודת המשלוח לא נמצאה");
        if (doc.status !== "draft") throw new MesError("התעודה כבר הונפקה: אפשר לשנות רק טיוטה");
        let what: string;
        if (scan) {
          const held = await tx<{ wo_id: string; wo_no: string; order_id: string; item_code: string }>`
            select p.wo_id, w.wo_no, w.order_id, o.item_code from ship_scan_pallets p join work_orders w on w.id = p.wo_id join orders o on o.id = w.order_id where p.scan_id = ${scan.id}
            union
            select b.wo_id, w.wo_no, w.order_id, o.item_code from ship_scan_boxes b join work_orders w on w.id = b.wo_id join orders o on o.id = w.order_id where b.scan_id = ${scan.id}
          `;
          const gone = held.filter((p) => (data.woId ? p.wo_id === data.woId : p.order_id === data.orderId));
          if (!gone.length) throw new MesError(data.woId ? "המשטח כבר לא בטיוטה" : "הפריט כבר לא בטיוטה");
          if (gone.length === held.length) throw new MesError(LAST_ITEM);
          await tx`delete from ship_scan_pallets where scan_id = ${scan.id} and wo_id in (select jsonb_array_elements_text(${JSON.stringify(gone.map((p) => p.wo_id))}::jsonb))`;
          await tx`delete from ship_scan_boxes where scan_id = ${scan.id} and wo_id in (select jsonb_array_elements_text(${JSON.stringify(gone.map((p) => p.wo_id))}::jsonb))`;
          await (await import("@/lib/mes/stock-calloff.server")).releaseScanPulls(tx, member.plantId, gone.map((p) => p.wo_id));
          await writeDraftDoc(tx, member, scan.id, today);
          what = data.woId ? `משטח ${gone[0]!.wo_no} הוסר מהטיוטה` : `פריט ${gone[0]!.item_code} הוסר מהטיוטה, עם ${gone.map((p) => p.wo_no).join(", ")}`;
        } else {
          const rows = await tx<{ order_id: string; item_code: string; pallets: number; per_carton: number; cartons: number; carton_kg: string; weight_kg: string }>`
            select order_id, item_code, pallets, per_carton, cartons, carton_kg::text as carton_kg, weight_kg::text as weight_kg from delivery_lines where delivery_id = ${data.id}
          `;
          const gone = rows.filter((l) => l.order_id === data.orderId);
          if (!gone.length) throw new MesError("הפריט כבר לא בטיוטה");
          const rest = rows.filter((l) => l.order_id !== data.orderId);
          if (!rest.length) throw new MesError(LAST_ITEM);
          await tx`delete from delivery_lines where delivery_id = ${data.id} and order_id = ${data.orderId}`;
          // משטחים שנבחרו לשורה הזו (LOGIX-PARTIAL) חוזרים להיות פנויים, ומה שנמשך בשבילם יוצא מהמשיכה
          const freed = await tx<{ wo_id: string }>`delete from delivery_pallets where delivery_id = ${data.id} and order_id = ${data.orderId} returning wo_id`;
          await (await import("@/lib/mes/stock-calloff.server")).releaseScanPulls(tx, member.plantId, freed.map((f) => f.wo_id));
          const totals = packTotals(rest.map((l) => ({ pallets: Number(l.pallets), perCarton: Number(l.per_carton), cartons: Number(l.cartons), cartonKg: Number(l.carton_kg) || 0, weightKg: Number(l.weight_kg) || 0 })));
          await tx`
            update deliveries set pallets = ${totals.pallets}, cartons = ${totals.cartons}, per_carton = ${totals.perCarton}, carton_kg = ${totals.cartonKg}, weight_kg = ${totals.weightKg}
            where id = ${data.id} and plant_id = ${member.plantId}
          `;
          what = `פריט ${gone[0]!.item_code} הוסר מהטיוטה`;
        }
        await logDeliveryEvent(member.plantId, data.id, "draft_edit", what, member.displayName, tx);
        return true as const;
      });
    });
  });

/** לתצוגה: "245356/3" → "פקע 245356 משטח 3" */
export function palletName(woNo: string): string {
  const no = palletIndex(woNo);
  return no ? `פקע ${motherNo(woNo)} · משטח ${no}` : `פקע ${samePalletNo(woNo)}`;
}
